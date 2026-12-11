// lib/pod/queries.ts — every READ the POD Tracker phone makes.
//
// THE TABS (owner, step 3):
//   To Driver   our L / U trips (not cancelled, not Hand, tripDate ≥
//               pod.startFrom) with something still to hand over: an eligible
//               invoice row with no bill_acks row yet, or a live ack-only ride
//               not yet given. A bill added after handover brings its trip
//               back here, and the press creates only the missing rows.
//   From Driver trips with a paper still OPEN: a delivery paper at to_check /
//               with_driver on its own trip with no live ride elsewhere, or a
//               live ride that was given.
//   Done        trips checked in the last 7 days with nothing open (search
//               reaches all time).
// "Given" is not a trip column — it is read from the rows (gate D7).
//
// ELIGIBLE invoice row: on a stop of the trip, not held, its OBD not removed
// and not cancelled (gate D6). Ack papers never enter a trip reader (§5 risk 3)
// — this module reads its own tables and the rows; it never touches orders'
// stage / hold and never writes anything.
//
// READ-ONLY. Sequential awaits. 🔴 SERVER-ONLY.

import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { PLACEHOLDER_ROUTE_IDS, formatRouteLabel, rankRouteName } from "@/lib/trips/route-label";
import { buildSnapshots, SNAPSHOT_ROW_SELECT, type AckSnapshot } from "./snapshot";
import { getPodStartFrom, startFromDate } from "./settings";
import { isOpenForCheck, isSignPaper } from "./state";
import {
  POD_CHECK_EVENTS,
  POD_EVENT,
  POD_OUR_TRIP_TYPES,
  POD_RIDE_CLOSE,
  POD_SORT_FILE,
  POD_STATUS,
  POD_TRANSPORTER_TRIP_TYPES,
  type PodCase,
  type PodReason,
  type PodSortFile,
  type PodStatus,
} from "./vocab";
import type { PodBoard, PodPaper, PodTripCard, PodTripDetail, PodTripKind } from "./types";

const DONE_WINDOW_DAYS = 7;
const SEARCH_LIMIT = 50;
const CANCELLED_STAGE = "cancelled";

/** order_invoices WHERE: a row that gets a signed-copy paper. */
export const ELIGIBLE_ROW_WHERE: Prisma.order_invoicesWhereInput = {
  isHeld: false,
  order: { isRemoved: false, workflowStage: { not: CANCELLED_STAGE } },
};

/** trips WHERE: our own L / U trucks this step handles (no date term). */
export const OUR_TRIP_WHERE: Prisma.tripsWhereInput = {
  typeCode: { in: [...POD_OUR_TRIP_TYPES] },
  isHand: false,
  status: { not: "cancelled" },
};

const OPEN_DELIVERY_STATUSES: PodStatus[] = [POD_STATUS.TO_CHECK, POD_STATUS.WITH_DRIVER];

const TRIP_SELECT = {
  id: true,
  tripNumber: true,
  tripDate: true,
  typeCode: true,
  isHand: true,
  status: true,
  driverName: true,
  adhocVehicleNo: true,
  vehicle: { select: { vehicleNo: true } },
  deliveryType: { select: { name: true } },
  drops: { select: { dropSeq: true, routeName: true } },
} satisfies Prisma.tripsSelect;

type TripRow = Prisma.tripsGetPayload<{ select: typeof TRIP_SELECT }>;

export function tripKindOf(t: { isHand: boolean; typeCode: string }): PodTripKind {
  if (t.isHand) return "hand";
  return (POD_TRANSPORTER_TRIP_TYPES as readonly string[]).includes(t.typeCode) ? "transporter" : "our";
}

function ymd(d: Date): string {
  return d.toISOString().slice(0, 10);
}

async function placeholderRouteNames(): Promise<Set<string>> {
  const rows = await prisma.route_master.findMany({
    where: { id: { in: [...PLACEHOLDER_ROUTE_IDS] } },
    select: { name: true },
  });
  return new Set(rows.map((r) => r.name));
}

function blankCard(t: TripRow, placeholders: ReadonlySet<string>): PodTripCard {
  const rank = rankRouteName(
    t.drops.map((d) => ({ name: d.routeName, order: d.dropSeq, hasBills: true })),
    placeholders,
  );
  return {
    tripId: t.id,
    tripKind: tripKindOf(t),
    tripNumber: t.tripNumber,
    tripDate: ymd(t.tripDate),
    typeCode: t.typeCode,
    deliveryTypeName: t.deliveryType.name,
    routeLabel: formatRouteLabel(rank),
    driverName: t.driverName?.trim() || null,
    vehicleNo: t.vehicle?.vehicleNo ?? (t.adhocVehicleNo?.trim() || null),
    billCount: 0,
    ackCount: 0,
    toCheckCount: 0,
    withDriverCount: 0,
    givenAt: null,
    givenBy: null,
    checkedAt: null,
    checkedBy: null,
    editCount: 0,
  };
}

// ── open papers (From Driver) ───────────────────────────────────────────────

interface OpenCounts {
  toCheck: number;
  withDriver: number;
}

/** tripId → open papers on it. Optionally limited to some trips. */
async function openPapersByTrip(tripIds?: number[]): Promise<Map<number, OpenCounts>> {
  const out = new Map<number, OpenCounts>();
  const bump = (tripId: number, status: string) => {
    const c = out.get(tripId) ?? { toCheck: 0, withDriver: 0 };
    if (status === POD_STATUS.WITH_DRIVER) c.withDriver += 1;
    else c.toCheck += 1;
    out.set(tripId, c);
  };

  const delivery = await prisma.bill_acks.findMany({
    where: {
      status: { in: OPEN_DELIVERY_STATUSES },
      deliveryTripId: tripIds ? { in: tripIds } : { not: null },
      rides: { none: { removedAt: null } },
    },
    select: { deliveryTripId: true, status: true },
  });
  for (const a of delivery) if (a.deliveryTripId !== null) bump(a.deliveryTripId, a.status);

  const rides = await prisma.trip_ack_items.findMany({
    where: {
      removedAt: null,
      givenToDriverAt: { not: null },
      ...(tripIds ? { tripId: { in: tripIds } } : {}),
    },
    select: { tripId: true, ack: { select: { status: true } } },
  });
  for (const r of rides) bump(r.tripId, r.ack.status);
  return out;
}

// ── stamps (Done) ───────────────────────────────────────────────────────────

async function stampsByTrip(tripIds: number[]): Promise<Map<number, Pick<PodTripCard, "givenAt" | "givenBy" | "checkedAt" | "checkedBy" | "editCount">>> {
  const out = new Map<number, Pick<PodTripCard, "givenAt" | "givenBy" | "checkedAt" | "checkedBy" | "editCount">>();
  if (tripIds.length === 0) return out;
  const events = await prisma.bill_ack_events.findMany({
    where: { tripId: { in: tripIds }, action: { in: [POD_EVENT.GIVEN_TO_DRIVER, ...POD_CHECK_EVENTS] } },
    select: { tripId: true, action: true, createdAt: true, actor: { select: { name: true } } },
    orderBy: { createdAt: "asc" },
  });
  for (const e of events) {
    if (e.tripId === null) continue;
    const s = out.get(e.tripId) ?? { givenAt: null, givenBy: null, checkedAt: null, checkedBy: null, editCount: 0 };
    if (e.action === POD_EVENT.GIVEN_TO_DRIVER) {
      if (s.givenAt === null) {
        s.givenAt = e.createdAt.toISOString();
        s.givenBy = e.actor?.name ?? null;
      }
    } else {
      s.checkedAt = e.createdAt.toISOString();
      s.checkedBy = e.actor?.name ?? null;
      if (e.action === POD_EVENT.EDITED) s.editCount += 1;
    }
    out.set(e.tripId, s);
  }
  return out;
}

// ── counts per trip ─────────────────────────────────────────────────────────

async function paperCountsByTrip(tripIds: number[]): Promise<Map<number, { bills: number; acks: number }>> {
  const out = new Map<number, { bills: number; acks: number }>();
  if (tripIds.length === 0) return out;
  const rows = await prisma.order_invoices.findMany({
    where: { ...ELIGIBLE_ROW_WHERE, tripDrop: { tripId: { in: tripIds } } },
    select: { tripDrop: { select: { tripId: true } } },
  });
  for (const r of rows) {
    if (!r.tripDrop) continue;
    const c = out.get(r.tripDrop.tripId) ?? { bills: 0, acks: 0 };
    c.bills += 1;
    out.set(r.tripDrop.tripId, c);
  }
  const rides = await prisma.trip_ack_items.findMany({
    where: { tripId: { in: tripIds }, removedAt: null },
    select: { tripId: true },
  });
  for (const r of rides) {
    const c = out.get(r.tripId) ?? { bills: 0, acks: 0 };
    c.acks += 1;
    out.set(r.tripId, c);
  }
  return out;
}

async function cardsFor(tripIds: number[], placeholders: ReadonlySet<string>): Promise<PodTripCard[]> {
  if (tripIds.length === 0) return [];
  const trips = await prisma.trips.findMany({
    where: { id: { in: tripIds } },
    select: TRIP_SELECT,
    orderBy: [{ tripDate: "desc" }, { tripNumber: "asc" }],
  });
  const counts = await paperCountsByTrip(tripIds);
  return trips.map((t) => {
    const c = blankCard(t, placeholders);
    const n = counts.get(t.id);
    c.billCount = n?.bills ?? 0;
    c.ackCount = n?.acks ?? 0;
    return c;
  });
}

// ── the board ───────────────────────────────────────────────────────────────

export async function getPodBoard(): Promise<PodBoard> {
  const startFrom = await getPodStartFrom();
  const placeholders = await placeholderRouteNames();

  // To Driver — only once the tracker has started.
  let toDriver: PodTripCard[] = [];
  if (startFrom !== null) {
    const pending = await prisma.trips.findMany({
      where: {
        AND: [
          OUR_TRIP_WHERE,
          { tripDate: { gte: startFromDate(startFrom) } },
          {
            OR: [
              { drops: { some: { orderInvoices: { some: { ...ELIGIBLE_ROW_WHERE, billAck: { is: null } } } } } },
              { ackItems: { some: { removedAt: null, givenToDriverAt: null } } },
            ],
          },
        ],
      },
      select: { id: true },
    });
    toDriver = await cardsFor(pending.map((t) => t.id), placeholders);
  }

  // From Driver — every trip with an open paper.
  const open = await openPapersByTrip();
  const fromDriver = await cardsFor(Array.from(open.keys()), placeholders);
  for (const c of fromDriver) {
    const o = open.get(c.tripId);
    c.toCheckCount = o?.toCheck ?? 0;
    c.withDriverCount = o?.withDriver ?? 0;
  }

  // Done — our L / U trips checked in the last 7 days, nothing open. I / C and
  // Hand trips carry list presses (Cross / IGT tab) but no Check bills — they are
  // reached through the Done SEARCH, which sends them to that tab (step 4 e4).
  const since = new Date(Date.now() - DONE_WINDOW_DAYS * 24 * 60 * 60 * 1000);
  const recent = await prisma.bill_ack_events.findMany({
    where: { action: { in: [...POD_CHECK_EVENTS] }, trip: OUR_TRIP_WHERE, createdAt: { gte: since } },
    select: { tripId: true },
    distinct: ["tripId"],
  });
  const doneIds = recent.map((e) => e.tripId).filter((id): id is number => id !== null && !open.has(id));
  const done = await cardsFor(doneIds, placeholders);
  const stamps = await stampsByTrip(doneIds);
  for (const c of done) Object.assign(c, stamps.get(c.tripId) ?? {});
  done.sort((a, b) => (b.checkedAt ?? "").localeCompare(a.checkedAt ?? ""));

  return { startFrom, toDriver, fromDriver, done };
}

/** Done search — bill no / OBD / dealer / trip number, all time. */
export async function searchPodDone(q: string): Promise<PodTripCard[]> {
  const term = q.trim();
  if (term === "") return [];
  const contains = { contains: term, mode: "insensitive" as const };
  const ackMatch: Prisma.bill_acksWhereInput = {
    OR: [{ invoiceNo: contains }, { obdNumber: contains }, { billToName: contains }, { shipToName: contains }],
  };
  const trips = await prisma.trips.findMany({
    where: {
      AND: [
        { billAckEvents: { some: { action: { in: [...POD_CHECK_EVENTS, POD_EVENT.COURIER_SENT] } } } },
        {
          OR: [
            { tripNumber: contains },
            { billAcksDelivered: { some: ackMatch } },
            { ackItems: { some: { ack: ackMatch } } },
          ],
        },
      ],
    },
    select: { id: true },
    orderBy: { tripDate: "desc" },
    take: SEARCH_LIMIT,
  });
  const ids = trips.map((t) => t.id);
  const open = await openPapersByTrip(ids);
  const placeholders = await placeholderRouteNames();
  const cards = await cardsFor(ids.filter((id) => !open.has(id)), placeholders);
  const stamps = await stampsByTrip(cards.map((c) => c.tripId));
  for (const c of cards) Object.assign(c, stamps.get(c.tripId) ?? {});
  return cards;
}

// ── one trip ────────────────────────────────────────────────────────────────

const ACK_SELECT = {
  id: true,
  orderInvoiceId: true,
  obdNumber: true,
  invoiceNo: true,
  invoiceDate: true,
  billToName: true,
  shipToName: true,
  needsBillToSign: true,
  caseType: true,
  status: true,
  reason: true,
  remark: true,
  sortFile: true,
  deliveryTripId: true,
  rides: { select: { id: true, tripId: true, removedAt: true, removedReason: true, givenToDriverAt: true, addedAt: true } },
} satisfies Prisma.bill_acksSelect;

export type AckRow = Prisma.bill_acksGetPayload<{ select: typeof ACK_SELECT }>;
export { ACK_SELECT };

function answeredOf(status: string, reason: string | null): "received" | "not_received" | null {
  if (status === POD_STATUS.TO_CHECK) return null;
  if (status === POD_STATUS.WITH_DRIVER || status === POD_STATUS.RESEND || reason !== null) return "not_received";
  return "received";
}

function paperFromAck(a: AckRow, kind: "delivery" | "ride", tripId: number): PodPaper {
  const liveRide = a.rides.find((r) => r.removedAt === null) ?? null;
  let open: boolean;
  if (kind === "ride") {
    const ride = liveRide && liveRide.tripId === tripId ? liveRide : null;
    open = isOpenForCheck({ status: a.status as PodStatus }, "ride", { hasLiveRide: liveRide !== null, rideLive: ride !== null });
  } else {
    open = isOpenForCheck({ status: a.status as PodStatus }, "delivery", { hasLiveRide: liveRide !== null });
  }
  const signPaper = kind === "ride" && isSignPaper({ status: a.status as PodStatus, sortFile: a.sortFile as PodSortFile | null });
  const resend = kind === "ride" && !signPaper;
  return {
    ackId: a.id,
    orderInvoiceId: a.orderInvoiceId,
    kind,
    billToName: a.billToName ?? "(Unknown dealer)",
    billDate: a.invoiceDate ? a.invoiceDate.toISOString() : null,
    invoiceNo: a.invoiceNo,
    obdNumber: a.obdNumber,
    shipToName: a.shipToName,
    needsBillToSign: a.needsBillToSign,
    caseType: a.caseType as PodCase,
    status: a.status as PodStatus,
    reason: a.reason as PodReason | null,
    remark: a.remark,
    sortFile: a.sortFile as PodSortFile | null,
    signPaper,
    // Nth time it goes out: the delivery itself was the 1st, each ride one more.
    resendTimes: resend ? a.rides.length + 1 : null,
    open,
    onLaterTrip: kind === "delivery" && liveRide !== null,
    answered: open ? null : answeredOf(a.status, a.reason),
  };
}

function paperFromSnapshot(s: AckSnapshot): PodPaper {
  return {
    ackId: null,
    orderInvoiceId: s.orderInvoiceId,
    kind: "delivery",
    billToName: s.billToName ?? "(Unknown dealer)",
    billDate: s.invoiceDate ? s.invoiceDate.toISOString() : null,
    invoiceNo: s.invoiceNo,
    obdNumber: s.obdNumber,
    shipToName: s.shipToName,
    needsBillToSign: s.needsBillToSign,
    caseType: s.caseType,
    status: null,
    reason: null,
    remark: null,
    sortFile: null,
    signPaper: false,
    resendTimes: null,
    open: false,
    onLaterTrip: false,
    answered: null,
  };
}

/** Papers for a set of ack ids, as `kind` on `tripId` — the Sort screen. */
export async function papersForAcks(ackIds: number[], kindOf: Map<number, "delivery" | "ride">, tripId: number): Promise<PodPaper[]> {
  if (ackIds.length === 0) return [];
  const acks = await prisma.bill_acks.findMany({ where: { id: { in: ackIds } }, select: ACK_SELECT });
  const byId = new Map(acks.map((a) => [a.id, a]));
  return ackIds
    .map((id) => byId.get(id))
    .filter((a): a is AckRow => a !== undefined)
    .map((a) => paperFromAck(a, kindOf.get(a.id) ?? "delivery", tripId));
}

const byDealerThenNo = (a: PodPaper, b: PodPaper) =>
  a.billToName.localeCompare(b.billToName) || (a.invoiceNo ?? a.obdNumber).localeCompare(b.invoiceNo ?? b.obdNumber);

export async function getPodTripDetail(tripId: number): Promise<PodTripDetail | null> {
  const trip = await prisma.trips.findFirst({ where: { id: tripId, ...OUR_TRIP_WHERE }, select: TRIP_SELECT });
  if (!trip) return null;
  const placeholders = await placeholderRouteNames();
  const startFrom = await getPodStartFrom();
  const started = startFrom !== null && trip.tripDate.getTime() >= startFromDate(startFrom).getTime();

  // Delivery papers: every eligible row on the trip — with its ack row, or a preview.
  const rows = await prisma.order_invoices.findMany({
    where: { ...ELIGIBLE_ROW_WHERE, tripDrop: { tripId } },
    select: { ...SNAPSHOT_ROW_SELECT, billAck: { select: ACK_SELECT } },
    orderBy: [{ orderId: "asc" }, { seq: "asc" }],
  });
  // Acks delivered on this trip whose row has since left it (or was held) still belong here.
  const orphanAcks = await prisma.bill_acks.findMany({
    where: { deliveryTripId: tripId, orderInvoiceId: { notIn: rows.map((r) => r.id) } },
    select: ACK_SELECT,
  });
  const withoutAck = rows.filter((r) => r.billAck === null);
  const previews = await buildSnapshots(withoutAck);
  const delivery: PodPaper[] = [
    ...rows.filter((r) => r.billAck !== null).map((r) => paperFromAck(r.billAck as AckRow, "delivery", tripId)),
    ...orphanAcks.map((a) => paperFromAck(a, "delivery", tripId)),
    ...previews.map(paperFromSnapshot),
  ].sort(byDealerThenNo);

  // Rides on this trip: live ones, plus ones a check here closed (for an edit).
  const items = await prisma.trip_ack_items.findMany({
    where: {
      tripId,
      OR: [{ removedAt: null }, { removedReason: POD_RIDE_CLOSE.CHECKED }],
    },
    select: { ackId: true, removedAt: true, givenToDriverAt: true, addedAt: true },
    orderBy: { addedAt: "desc" },
  });
  const latestByAck = new Map<number, (typeof items)[number]>();
  for (const it of items) if (!latestByAck.has(it.ackId)) latestByAck.set(it.ackId, it);
  const rideAcks = latestByAck.size
    ? await prisma.bill_acks.findMany({ where: { id: { in: Array.from(latestByAck.keys()) } }, select: ACK_SELECT })
    : [];
  const rides = rideAcks.map((a) => paperFromAck(a, "ride", tripId)).sort(byDealerThenNo);

  const notGiven = new Set(
    Array.from(latestByAck.values())
      .filter((it) => it.removedAt === null && it.givenToDriverAt === null)
      .map((it) => it.ackId),
  );
  const pull = rides.filter((p) => p.ackId !== null && notGiven.has(p.ackId));

  const card = blankCard(trip, placeholders);
  card.billCount = rows.length;
  card.ackCount = Array.from(latestByAck.values()).filter((it) => it.removedAt === null).length;
  const open = (await openPapersByTrip([tripId])).get(tripId);
  card.toCheckCount = open?.toCheck ?? 0;
  card.withDriverCount = open?.withDriver ?? 0;
  Object.assign(card, (await stampsByTrip([tripId])).get(tripId) ?? {});

  return {
    trip: card,
    delivery,
    rides,
    pullResend: pull.filter((p) => p.sortFile === POD_SORT_FILE.RESEND || !p.signPaper),
    pullShipTo: pull.filter((p) => p.signPaper),
    canGive: started && (withoutAck.length > 0 || notGiven.size > 0),
    started,
  };
}
