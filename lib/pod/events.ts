// lib/pod/events.ts — the one writer of bill_ack_events (INSERT-ONLY history).
//
// 🔴 SWALLOWS ITS OWN FAILURE, DELIBERATELY — the writeActivity rule
// (lib/trips/activity.ts). The ack row is already written when this runs; a
// failed history insert must never turn a successful press into a 500. The
// failure is logged where it is visible.
// 🔴 SERVER-ONLY.

import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import type { PodEvent, PodReason, PodStatus } from "./vocab";

export interface AckEventInput {
  ackId: number;
  action: PodEvent;
  fromStatus: PodStatus | null;
  toStatus: PodStatus;
  reason?: PodReason | null;
  remark?: string | null;
  tripId: number | null;
  /** null = automatic. */
  actorId: number | null;
  detail?: Prisma.InputJsonValue;
}

/** One INSERT for all of them. Never throws. */
export async function writeAckEvents(rows: AckEventInput[]): Promise<void> {
  if (rows.length === 0) return;
  try {
    await prisma.bill_ack_events.createMany({
      data: rows.map((r) => ({
        ackId: r.ackId,
        action: r.action,
        fromStatus: r.fromStatus,
        toStatus: r.toStatus,
        reason: r.reason ?? null,
        remark: r.remark ?? null,
        tripId: r.tripId,
        actorId: r.actorId,
        detail: r.detail,
      })),
    });
  } catch (err) {
    console.error("[pod] bill_ack_events insert failed — the press itself succeeded", { count: rows.length, err });
  }
}
