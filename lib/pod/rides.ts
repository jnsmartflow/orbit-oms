// lib/pod/rides.ts — ack-only papers onto / off our trips (POD step 5, 2026-12-12).
//
// A paper marked Not received (resend) or still waiting for the bill-to
// dealer's sign (bill_to_sign) rides the bill-to dealer's NEXT L / U trip as an
// "ack only" paper: a trip_ack_items row (tripId only — never a drop). The
// phone (steps 3-4) already shows, gives and checks rides; this file makes and
// closes them. The pure rules are lib/pod/ride-match.ts.
//
// CALLERS (no other writer):
//   app/api/floor/trips/[id]/bills/route.ts  add → { add }, remove → { left },
//                                             move → { add: target, left: [source] }
//   app/api/floor/trips/[id]/cancel/route.ts closeRidesOnCancel
//
// THE SWITCH (Smart Flow, gate e2): ADDING obeys app_settings pod.tripAutoAdd
// (read ONCE per call). CLOSING always runs — with no live ride it is a no-op,
// and a ride made while the switch was on must still leave a trip its dealer
// left or that was cancelled. Closing never changes a paper's status: it goes
// back to waiting and a later trip picks it up.
//
// WRITE ORDER (sequential awaits, never prisma.$transaction): trip_ack_items
// first, then one bill_ack_events row per paper, then ONE trip_activity row per
// trip per call. 🔴 NEVER THROWS — a failure is logged and swallowed: the bill
// add / move / remove / cancel it hangs off has already happened and must not
// fail because of a paper (rule 9). 🔴 Never touches orders, order_invoices,
// trip_drops, order_status_logs, a stage, a hold, counts, litres, kg, isReady,
// the pick gate, Show to floor or Send to billing (rule 6).
// 🔴 SERVER-ONLY.

import { prisma } from "@/lib/prisma";
import { loadBillToByObd } from "@/lib/reports/bill-facts";
import { logTripAckItems } from "@/lib/trips/activity";
import { resolveBillToCodes } from "./bill-to";
import { writeAckEvents } from "./events";
import { papersToAdd, isRideTrip, ridesToClose, RIDE_WAITING_STATUSES, type BillToKey, type RideCandidate } from "./ride-match";
import { getPodStartFrom, getPodTripAutoAdd, startFromDate } from "./settings";
import { POD_CHECK_EVENTS, POD_EVENT, POD_RIDE_CLOSE, type PodStatus } from "./vocab";

type CloseReason = typeof POD_RIDE_CLOSE.BILL_TO_LEFT_TRIP | typeof POD_RIDE_CLOSE.TRIP_CANCELLED;

/**
 * The bill-to keys of the bills now on a trip. Held rows count (gate e6: a hold
 * happens on Floor and fires no hook; counting it keeps add and remove
 * consistent). Removed and cancelled OBDs do not.
 */
async function billToKeysOnTrip(tripId: number): Promise<BillToKey[]> {
  const rows = await prisma.order_invoices.findMany({
    where: {
      tripDrop: { tripId },
      order: { isRemoved: false, workflowStage: { not: "cancelled" } },
    },
    select: { order: { select: { obdNumber: true } } },
  });
  const obds = Array.from(new Set(rows.map((r) => r.order.obdNumber)));
  if (obds.length === 0) return [];
  const raw = await loadBillToByObd(obds);
  const parties = await resolveBillToCodes(Array.from(raw.values()).map((b) => b.code));
  const keys: BillToKey[] = [];
  for (const b of Array.from(raw.values())) {
    const code = b.code?.trim() || null;
    if (code === null) continue;
    keys.push({ id: parties.get(code)?.id ?? null, code });
  }
  return keys;
}

// ── add ─────────────────────────────────────────────────────────────────────

async function addRides(tripId: number, actorId: number): Promise<void> {
  const trip = await prisma.trips.findUnique({
    where: { id: tripId },
    select: { id: true, createdAt: true, typeCode: true, isHand: true, status: true, tripDate: true },
  });
  if (!trip) return;
  const startFrom = await getPodStartFrom();
  if (!isRideTrip(trip, startFrom ? startFromDate(startFrom) : null)) return;

  const keys = await billToKeysOnTrip(tripId);
  if (keys.length === 0) return;
  const ids = Array.from(new Set(keys.map((k) => k.id).filter((x): x is number => x !== null)));
  const codes = Array.from(new Set(keys.map((k) => k.code).filter((x): x is string => x !== null)));

  // A coarse pre-filter; papersToAdd makes the exact call.
  const acks = await prisma.bill_acks.findMany({
    where: {
      status: { in: [...RIDE_WAITING_STATUSES] },
      rides: { none: { removedAt: null } },
      OR: [
        ...(ids.length ? [{ billToCustomerId: { in: ids } }] : []),
        ...(codes.length ? [{ billToCode: { in: codes } }] : []),
      ],
    },
    select: { id: true, status: true, billToCustomerId: true, billToCode: true, deliveryTripId: true, checkedAt: true, invoiceNo: true, obdNumber: true },
  });
  if (acks.length === 0) return;

  // When each paper's CURRENT status was set: its latest check event (ride and
  // given events copy the status, so they never count — gate e3).
  const events = await prisma.bill_ack_events.findMany({
    where: { ackId: { in: acks.map((a) => a.id) }, action: { in: [...POD_CHECK_EVENTS] } },
    select: { ackId: true, toStatus: true, createdAt: true },
    orderBy: { createdAt: "desc" },
  });
  const latest = new Map<number, { toStatus: string; createdAt: Date }>();
  for (const e of events) if (!latest.has(e.ackId)) latest.set(e.ackId, e);

  const candidates: RideCandidate[] = acks.map((a) => {
    const e = latest.get(a.id);
    return {
      ackId: a.id,
      status: a.status as PodStatus,
      billTo: { id: a.billToCustomerId, code: a.billToCode },
      deliveryTripId: a.deliveryTripId,
      hasLiveRide: false,
      // An event that set a DIFFERENT status than the current one cannot date it.
      lastSetAt: e && e.toStatus === a.status ? e.createdAt : null,
      checkedAt: e ? null : a.checkedAt,
    };
  });
  const toAdd = papersToAdd(candidates, trip, keys);
  if (toAdd.length === 0) return;

  // 1. The rides. The partial unique (ackId WHERE removedAt IS NULL) turns a
  //    race with another press into a skip (rule 10).
  //    Every paper in toAdd had NO live ride a moment ago, so the live rides
  //    on this trip for them now are the ones just made (a paper another press
  //    put on a DIFFERENT trip in between is simply not here).
  await prisma.trip_ack_items.createMany({
    data: toAdd.map((ackId) => ({ tripId, ackId, addedById: actorId })),
    skipDuplicates: true,
  });
  const made = await prisma.trip_ack_items.findMany({
    where: { tripId, ackId: { in: toAdd }, removedAt: null },
    select: { id: true, ackId: true },
  });
  if (made.length === 0) return;

  // 2. History per paper, 3. one trip line.
  const byId = new Map(acks.map((a) => [a.id, a]));
  await writeAckEvents(
    made.map((m) => {
      const a = byId.get(m.ackId);
      const s = (a?.status ?? "resend") as PodStatus;
      return { ackId: m.ackId, action: POD_EVENT.RIDE_ADDED, fromStatus: s, toStatus: s, tripId, actorId, detail: { rideId: m.id } };
    }),
  );
  await logTripAckItems({
    tripId,
    actorId,
    direction: "add",
    ackIds: made.map((m) => m.ackId),
    invoiceNos: made.map((m) => byId.get(m.ackId)?.invoiceNo ?? byId.get(m.ackId)?.obdNumber ?? ""),
  });
}

// ── close ───────────────────────────────────────────────────────────────────

async function closeRides(tripId: number, actorId: number, reason: CloseReason): Promise<void> {
  const live = await prisma.trip_ack_items.findMany({
    where: { tripId, removedAt: null },
    select: { id: true, ackId: true, ack: { select: { status: true, billToCustomerId: true, billToCode: true, invoiceNo: true, obdNumber: true } } },
  });
  if (live.length === 0) return;

  let closeIds: number[];
  if (reason === POD_RIDE_CLOSE.TRIP_CANCELLED) {
    closeIds = live.map((r) => r.id);
  } else {
    const keys = await billToKeysOnTrip(tripId);
    closeIds = ridesToClose(
      live.map((r) => ({ rideId: r.id, billTo: { id: r.ack.billToCustomerId, code: r.ack.billToCode } })),
      keys,
    );
  }
  if (closeIds.length === 0) return;

  const now = new Date();
  const closed: typeof live = [];
  for (const r of live.filter((x) => closeIds.includes(x.id))) {
    const res = await prisma.trip_ack_items.updateMany({
      where: { id: r.id, removedAt: null },
      data: { removedAt: now, removedById: actorId, removedReason: reason },
    });
    if (res.count > 0) closed.push(r);
  }
  if (closed.length === 0) return;

  await writeAckEvents(
    closed.map((r) => {
      const s = r.ack.status as PodStatus;
      return { ackId: r.ackId, action: POD_EVENT.RIDE_REMOVED, fromStatus: s, toStatus: s, tripId, actorId, detail: { rideId: r.id, reason } };
    }),
  );
  await logTripAckItems({
    tripId,
    actorId,
    direction: "remove",
    ackIds: closed.map((r) => r.ackId),
    invoiceNos: closed.map((r) => r.ack.invoiceNo ?? r.ack.obdNumber),
    reason,
  });
}

// ── entry points ────────────────────────────────────────────────────────────

/**
 * After a bills-route press that changed something. `left` = trips bills came
 * OFF (remove: this trip; move: the source) — rides whose dealer left close.
 * `add` = the trip bills went ON — waiting papers of its dealers join, only
 * when pod.tripAutoAdd is on. Closing runs first, so a move's source is tidy
 * before its paper can ride the target. Never throws.
 */
export async function runAckRideHooks(opts: { add?: number; left?: number[]; actorId: number }): Promise<void> {
  try {
    for (const tripId of opts.left ?? []) await closeRides(tripId, opts.actorId, POD_RIDE_CLOSE.BILL_TO_LEFT_TRIP);
    if (opts.add !== undefined && (await getPodTripAutoAdd())) await addRides(opts.add, opts.actorId);
  } catch (err) {
    console.error("[pod] ack ride hook failed — the bills press itself succeeded", { opts, err });
  }
}

/** After a trip is cancelled: every live ride closes ('trip_cancelled'). Never throws. */
export async function closeRidesOnCancel(tripId: number, actorId: number): Promise<void> {
  try {
    await closeRides(tripId, actorId, POD_RIDE_CLOSE.TRIP_CANCELLED);
  } catch (err) {
    console.error("[pod] ack ride close on cancel failed — the cancel itself succeeded", { tripId, err });
  }
}
