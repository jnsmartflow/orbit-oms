// lib/pod/give.ts — "Given to driver" for one trip (the To Driver tab).
//
// WHAT IT WRITES, IN ORDER (sequential awaits, never prisma.$transaction):
//   1. one bill_acks row per ELIGIBLE invoice row on the trip that has none
//      yet (UNIQUE orderInvoiceId; createMany skipDuplicates, so a second phone
//      pressing at the same moment cannot double them) — status to_check,
//      deliveryTripId = the trip, the snapshots from lib/pod/snapshot.ts;
//   2. givenToDriverAt / ById on every live ack-only ride on the trip not yet
//      given;
//   3. the history: 'created' + 'given_to_driver' per new row, and
//      'given_to_driver' per ride — lib/pod/events.ts, which never throws.
// Refused when the tracker has not started or the trip is before
// pod.startFrom (decision 5): no row is ever made for such a trip.
//
// 🔴 NEVER touches orders, order_invoices, order_status_logs, a stage or a
// hold — and never an orders.update (the live-marker rule, CORE §3).
// 🔴 SERVER-ONLY.

import { prisma } from "@/lib/prisma";
import { writeAckEvents, type AckEventInput } from "./events";
import { ELIGIBLE_ROW_WHERE, OUR_TRIP_WHERE } from "./queries";
import { getPodStartFrom, startFromDate } from "./settings";
import { buildSnapshots, SNAPSHOT_ROW_SELECT } from "./snapshot";
import { POD_EVENT, POD_STATUS, type PodStatus } from "./vocab";
import type { PodErrorCode, PodGiveResult } from "./types";

export type GiveOutcome =
  | { ok: true; result: PodGiveResult }
  | { ok: false; status: number; code: PodErrorCode; message: string };

export async function giveTripToDriver(tripId: number, userId: number): Promise<GiveOutcome> {
  const trip = await prisma.trips.findFirst({
    where: { id: tripId, ...OUR_TRIP_WHERE },
    select: { id: true, tripDate: true },
  });
  if (!trip) return { ok: false, status: 404, code: "NOT_OUR_TRIP", message: "Not a Local / Upcountry trip" };

  const startFrom = await getPodStartFrom();
  if (startFrom === null) return { ok: false, status: 409, code: "NOT_STARTED", message: "POD Tracker has not started" };
  if (trip.tripDate.getTime() < startFromDate(startFrom).getTime()) {
    return { ok: false, status: 409, code: "BEFORE_START", message: `Trips before ${startFrom} are not tracked` };
  }

  // 1. New paper rows.
  const rows = await prisma.order_invoices.findMany({
    where: { ...ELIGIBLE_ROW_WHERE, tripDrop: { tripId }, billAck: { is: null } },
    select: SNAPSHOT_ROW_SELECT,
  });
  const snaps = await buildSnapshots(rows);
  if (snaps.length > 0) {
    await prisma.bill_acks.createMany({
      data: snaps.map((s) => ({
        orderInvoiceId: s.orderInvoiceId,
        orderId: s.orderId,
        obdNumber: s.obdNumber,
        invoiceNo: s.invoiceNo,
        invoiceDate: s.invoiceDate,
        soNumber: s.soNumber,
        billToCode: s.billToCode,
        billToName: s.billToName,
        billToCustomerId: s.billToCustomerId,
        shipToCode: s.shipToCode,
        shipToName: s.shipToName,
        needsBillToSign: s.needsBillToSign,
        caseType: s.caseType,
        groupType: s.groupType,
        depotCode: s.depotCode,
        deliveryTripId: tripId,
        status: POD_STATUS.TO_CHECK,
        createdById: userId,
      })),
      skipDuplicates: true,
    });
  }
  // The rows THIS press made: ours, on these invoice rows, with no history yet
  // (a row another phone made a moment earlier already carries its 'created').
  const created = snaps.length
    ? await prisma.bill_acks.findMany({
        where: {
          orderInvoiceId: { in: snaps.map((s) => s.orderInvoiceId) },
          deliveryTripId: tripId,
          createdById: userId,
          events: { none: {} },
        },
        select: { id: true },
      })
    : [];

  // 2. Rides to hand over.
  const rides = await prisma.trip_ack_items.findMany({
    where: { tripId, removedAt: null, givenToDriverAt: null },
    select: { id: true, ackId: true, ack: { select: { status: true } } },
  });
  let ridesGiven = 0;
  if (rides.length > 0) {
    const res = await prisma.trip_ack_items.updateMany({
      where: { id: { in: rides.map((r) => r.id) }, removedAt: null, givenToDriverAt: null },
      data: { givenToDriverAt: new Date(), givenToDriverById: userId },
    });
    ridesGiven = res.count;
  }

  if (created.length === 0 && ridesGiven === 0) {
    return { ok: false, status: 409, code: "NOTHING_TO_GIVE", message: "Nothing left to hand over on this trip" };
  }

  // 3. History.
  const events: AckEventInput[] = [];
  for (const a of created) {
    events.push({ ackId: a.id, action: POD_EVENT.CREATED, fromStatus: null, toStatus: POD_STATUS.TO_CHECK, tripId, actorId: userId });
    events.push({ ackId: a.id, action: POD_EVENT.GIVEN_TO_DRIVER, fromStatus: POD_STATUS.TO_CHECK, toStatus: POD_STATUS.TO_CHECK, tripId, actorId: userId, detail: { kind: "delivery" } });
  }
  if (ridesGiven > 0) {
    for (const r of rides) {
      const s = r.ack.status as PodStatus;
      events.push({ ackId: r.ackId, action: POD_EVENT.GIVEN_TO_DRIVER, fromStatus: s, toStatus: s, tripId, actorId: userId, detail: { kind: "ride", rideId: r.id } });
    }
  }
  await writeAckEvents(events);

  return { ok: true, result: { created: created.length, ridesGiven } };
}
