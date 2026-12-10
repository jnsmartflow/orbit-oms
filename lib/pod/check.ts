// lib/pod/check.ts — Save on Check bills (From Driver, and Edit from Done).
//
// Per answer, SEQUENTIALLY (never prisma.$transaction):
//   1. lib/pod/state.ts applyPress decides the move (pure);
//   2. the bill_acks row is written FIRST, guarded on its updatedAt, so two
//      phones saving the same paper cannot both win — the loser is reported as
//      a conflict, never silently overwritten;
//   3. the ride (trip_ack_items) is closed ('checked') or, for an edit to
//      "with driver" of a closed ride, reopened — only if the paper has no
//      other live ride (gate D8);
//   4. ONE bill_ack_events row — failure caught and logged, never fails the press.
// An answer that changes nothing on an already-answered paper writes nothing.
//
// 🔴 NEVER touches orders, order_invoices, order_status_logs, a stage or a
// hold. 🔴 SERVER-ONLY.

import { prisma } from "@/lib/prisma";
import { writeAckEvents } from "./events";
import { ACK_SELECT, OUR_TRIP_WHERE, papersForAcks, type AckRow } from "./queries";
import { applyPress, isOpenForCheck, type AckState, type Press } from "./state";
import {
  POD_REMARK_MAX,
  POD_RIDE_CLOSE,
  POD_SORT_FILE,
  POD_STATUS,
  isPodReason,
  type PodCase,
  type PodReason,
  type PodSortFile,
  type PodStatus,
} from "./vocab";
import type { PodCheckAnswer, PodCheckResult, PodPaperKind } from "./types";

/** Validates the request body. Null = invalid. PURE. */
export function parseCheckBody(body: unknown): PodCheckAnswer[] | null {
  if (typeof body !== "object" || body === null) return null;
  const answers = (body as { answers?: unknown }).answers;
  if (!Array.isArray(answers) || answers.length === 0 || answers.length > 500) return null;
  const out: PodCheckAnswer[] = [];
  const seen = new Set<string>();
  for (const raw of answers) {
    if (typeof raw !== "object" || raw === null) return null;
    const a = raw as Record<string, unknown>;
    const ackId = a.ackId;
    if (typeof ackId !== "number" || !Number.isSafeInteger(ackId) || ackId <= 0) return null;
    if (a.kind !== "delivery" && a.kind !== "ride") return null;
    const key = `${a.kind}:${ackId}`;
    if (seen.has(key)) return null;
    seen.add(key);
    if (a.result === "received") {
      out.push({ ackId, kind: a.kind, result: "received" });
    } else if (a.result === "not_received") {
      if (!isPodReason(a.reason)) return null;
      const remark = typeof a.remark === "string" ? a.remark.trim().slice(0, POD_REMARK_MAX) : null;
      out.push({ ackId, kind: a.kind, result: "not_received", reason: a.reason, remark: remark || null });
    } else {
      return null;
    }
  }
  return out;
}

function stateOf(a: AckRow): AckState {
  return {
    status: a.status as PodStatus,
    caseType: a.caseType as PodCase,
    needsBillToSign: a.needsBillToSign,
    reason: a.reason as PodReason | null,
    remark: a.remark,
    sortFile: a.sortFile as PodSortFile | null,
  };
}

export type CheckOutcome =
  | { ok: true; result: PodCheckResult }
  | { ok: false; status: number; code: "NOT_OUR_TRIP"; message: string };

export async function saveTripCheck(tripId: number, userId: number, answers: PodCheckAnswer[]): Promise<CheckOutcome> {
  const trip = await prisma.trips.findFirst({ where: { id: tripId, ...OUR_TRIP_WHERE }, select: { id: true } });
  if (!trip) return { ok: false, status: 404, code: "NOT_OUR_TRIP", message: "Not a Local / Upcountry trip" };

  const ids = Array.from(new Set(answers.map((a) => a.ackId)));
  const acks = await prisma.bill_acks.findMany({
    where: { id: { in: ids } },
    select: { ...ACK_SELECT, updatedAt: true },
  });
  const byId = new Map(acks.map((a) => [a.id, a]));

  let saved = 0;
  let unchanged = 0;
  const conflicts: PodCheckResult["conflicts"] = [];
  const sortShipTo: number[] = [];
  const sortResend: number[] = [];
  const kindOf = new Map<number, PodPaperKind>();
  const now = new Date();

  for (const ans of answers) {
    const a = byId.get(ans.ackId);
    if (!a) {
      conflicts.push({ ackId: ans.ackId, message: "Paper not found" });
      continue;
    }
    const liveRide = a.rides.find((r) => r.removedAt === null) ?? null;

    // Which ride on THIS trip (for kind 'ride'): the live one, else the latest a check here closed.
    let ride: (typeof a.rides)[number] | null = null;
    if (ans.kind === "delivery") {
      if (a.deliveryTripId !== tripId) {
        conflicts.push({ ackId: a.id, message: "Not delivered on this trip" });
        continue;
      }
      if (liveRide !== null) {
        conflicts.push({ ackId: a.id, message: "This paper is on a later trip — check it there" });
        continue;
      }
    } else {
      const here = a.rides
        .filter((r) => r.tripId === tripId && (r.removedAt === null || r.removedReason === POD_RIDE_CLOSE.CHECKED))
        .sort((x, y) => y.addedAt.getTime() - x.addedAt.getTime());
      ride = here.find((r) => r.removedAt === null) ?? here[0] ?? null;
      if (!ride) {
        conflicts.push({ ackId: a.id, message: "Not on this trip" });
        continue;
      }
      if (ride.removedAt === null && ride.givenToDriverAt === null) {
        conflicts.push({ ackId: a.id, message: "Not given to the driver yet" });
        continue;
      }
    }
    const rideLive = ride !== null && ride.removedAt === null;
    const open = isOpenForCheck({ status: a.status as PodStatus }, ans.kind, { hasLiveRide: liveRide !== null, rideLive });
    const press: Press =
      ans.result === "received"
        ? { result: "received" }
        : { result: "not_received", reason: ans.reason as PodReason, remark: ans.remark ?? null };
    const t = applyPress(stateOf(a), ans.kind, press, { open, rideLive });

    if (t.noop) {
      unchanged += 1;
      continue;
    }
    if (t.reopenRide && liveRide !== null) {
      conflicts.push({ ackId: a.id, message: "This paper is already on another trip" });
      continue;
    }

    // 2. The ack row — guarded on updatedAt.
    const res = await prisma.bill_acks.updateMany({
      where: { id: a.id, updatedAt: a.updatedAt },
      data: {
        status: t.set.status,
        reason: t.set.reason,
        remark: t.set.remark,
        ...(t.set.sortFile !== undefined ? { sortFile: t.set.sortFile } : {}),
        checkedAt: now,
        checkedById: userId,
        ...(t.stampBillToSigned ? { billToSignedAt: now, billToSignedById: userId } : {}),
        ...(t.stampDone ? { doneAt: now, doneById: userId } : {}),
        ...(t.clearDone ? { doneAt: null, doneById: null } : {}),
        updatedAt: now,
      },
    });
    if (res.count === 0) {
      conflicts.push({ ackId: a.id, message: "Changed on another phone — reopen and try again" });
      continue;
    }

    // 3. The ride.
    if (ride !== null && t.closeRide) {
      await prisma.trip_ack_items.updateMany({
        where: { id: ride.id, removedAt: null },
        data: { removedAt: now, removedById: userId, removedReason: POD_RIDE_CLOSE.CHECKED },
      });
    } else if (ride !== null && t.reopenRide) {
      await prisma.trip_ack_items.updateMany({
        where: { id: ride.id, removedReason: POD_RIDE_CLOSE.CHECKED },
        data: { removedAt: null, removedById: null, removedReason: null },
      });
    }

    // 4. History.
    await writeAckEvents([
      {
        ackId: a.id,
        action: t.event,
        fromStatus: a.status as PodStatus,
        toStatus: t.toStatus,
        reason: t.set.reason,
        remark: t.set.remark,
        tripId,
        actorId: userId,
        detail: {
          kind: ans.kind,
          press: ans.result,
          ...(ride !== null ? { rideId: ride.id, rideClosed: t.closeRide, rideReopened: t.reopenRide } : {}),
        },
      },
    ]);

    saved += 1;
    kindOf.set(a.id, ans.kind);
    const nextSort = t.set.sortFile === undefined ? a.sortFile : t.set.sortFile;
    if (t.toStatus === POD_STATUS.BILL_TO_SIGN && nextSort === POD_SORT_FILE.SHIP_TO) sortShipTo.push(a.id);
    if (t.toStatus === POD_STATUS.RESEND) sortResend.push(a.id);
  }

  const me = await prisma.users.findUnique({ where: { id: userId }, select: { name: true } });
  return {
    ok: true,
    result: {
      saved,
      unchanged,
      conflicts,
      sortShipTo: await papersForAcks(sortShipTo, kindOf, tripId),
      sortResend: await papersForAcks(sortResend, kindOf, tripId),
      checkedBy: me?.name ?? "",
      checkedAt: now.toISOString(),
    },
  };
}
