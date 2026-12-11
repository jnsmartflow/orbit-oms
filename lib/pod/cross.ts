// lib/pod/cross.ts — the Cross / IGT tab (step 4, 2026-12-11): three PLAIN
// lists, one press each — Received (Sent) or Pending. No PDF / courier steps,
// no depot names, no "whom to contact" (those come later).
//
//   FROM TRANSPORTER  every ELIGIBLE invoice row on an I or C trip (not Hand,
//                     not cancelled, tripDate ≥ pod.startFrom) — WHATEVER the
//                     bill-to type, unresolved included (step 4 e1: nothing on
//                     an I / C trip may fall outside the lists). caseType
//                     xd_transporter. Grouped by trip.
//   SEND TO DEPOT     bill_acks at send_pdf (xd_our_tempo) / send_courier
//                     (other_depot) — already Received in Check bills.
//                     Grouped "Cross / IGT dealer" / "OBD bill".
//   HAND BILLS        eligible rows whose order has handAt ≥ pod.startFrom (IST)
//                     and that sit on NO trip or on a Hand trip (a hand-marked
//                     bill on a truck belongs to that truck's list). caseType
//                     hand_or_no_trip. Live 2026-12-11: every hand bill rides a
//                     Hand trip.
// Received / Sent items stay for POD_LIST_KEEP_MS, then leave the list (a
// search still finds them, all time). Oldest first.
//
// 🔴 GET WRITES NOTHING. Transporter / hand rows are made by the FIRST Received
// press (applyListPress, lib/pod/state.ts). Never touches orders,
// order_invoices, order_status_logs, a stage or a hold. Sequential awaits;
// the ack row first, then its events (lib/pod/events.ts never throws).
// 🔴 SERVER-ONLY.

import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { PLACEHOLDER_ROUTE_IDS, formatRouteLabel, rankRouteName } from "@/lib/trips/route-label";
import { writeAckEvents, type AckEventInput } from "./events";
import { ELIGIBLE_ROW_WHERE } from "./queries";
import { getPodStartFrom, startFromDate, startFromInstant } from "./settings";
import { buildSnapshots, SNAPSHOT_ROW_SELECT, type AckSnapshot } from "./snapshot";
import { applyListPress, caseForSection, listAnswerOf, type ListSection } from "./state";
import {
  POD_CASE,
  POD_LIST_KEEP_MS,
  POD_STATUS,
  POD_TRANSPORTER_TRIP_TYPES,
  type PodCase,
  type PodStatus,
} from "./vocab";
import type {
  PodCrossBoard,
  PodErrorCode,
  PodListGroup,
  PodListItem,
  PodListPressBody,
  PodListPressResult,
} from "./types";

const SEARCH_LIMIT = 200;

// ── WHEREs ──────────────────────────────────────────────────────────────────

/** trips WHERE for the transporter list (dated). */
function transporterTripWhere(startFrom: string): Prisma.tripsWhereInput {
  return {
    typeCode: { in: [...POD_TRANSPORTER_TRIP_TYPES] },
    isHand: false,
    status: { not: "cancelled" },
    tripDate: { gte: startFromDate(startFrom) },
  };
}

/** order_invoices WHERE for one list's rows (no ack-state term). */
function sectionRowWhere(section: "transporter" | "hand", startFrom: string): Prisma.order_invoicesWhereInput {
  if (section === "transporter") {
    return { ...ELIGIBLE_ROW_WHERE, tripDrop: { trip: transporterTripWhere(startFrom) } };
  }
  return {
    AND: [
      ELIGIBLE_ROW_WHERE,
      { order: { handAt: { gte: startFromInstant(startFrom) } } },
      {
        OR: [
          { tripDropId: null },
          { tripDrop: { trip: { isHand: true, status: { not: "cancelled" }, tripDate: { gte: startFromDate(startFrom) } } } },
        ],
      },
    ],
  };
}

/** The ack-state term: no row yet, or this list's row still showing. */
function showingAckWhere(caseTypes: PodCase[], since: Date | null): Prisma.order_invoicesWhereInput {
  return {
    OR: [
      { billAck: { is: null } },
      {
        billAck: {
          is: {
            caseType: { in: caseTypes },
            ...(since ? { OR: [{ status: { not: POD_STATUS.DONE } }, { doneAt: { gte: since } }] } : {}),
          },
        },
      },
    ],
  };
}

const LIST_ACK_SELECT = {
  id: true,
  status: true,
  caseType: true,
  billToName: true,
  invoiceNo: true,
  invoiceDate: true,
  obdNumber: true,
  updatedAt: true,
} satisfies Prisma.bill_acksSelect;

const LIST_ROW_SELECT = {
  ...SNAPSHOT_ROW_SELECT,
  tripDrop: {
    select: {
      trip: {
        select: {
          id: true,
          tripNumber: true,
          tripDate: true,
          transporter: { select: { name: true } },
          drops: { select: { dropSeq: true, routeName: true } },
        },
      },
    },
  },
  billAck: { select: LIST_ACK_SELECT },
} satisfies Prisma.order_invoicesSelect;

type ListRow = Prisma.order_invoicesGetPayload<{ select: typeof LIST_ROW_SELECT }>;

// ── items ───────────────────────────────────────────────────────────────────

function itemFromRow(section: "transporter" | "hand", r: ListRow, snap: AckSnapshot | undefined): PodListItem {
  const a = r.billAck;
  const invoiceDate = a?.invoiceDate ?? snap?.invoiceDate ?? r.invoiceDate ?? r.order.invoiceDate;
  return {
    key: `oi${r.id}`,
    section,
    orderInvoiceId: r.id,
    ackId: a?.id ?? null,
    billToName: a?.billToName ?? snap?.billToName ?? "(Unknown dealer)",
    billDate: invoiceDate ? invoiceDate.toISOString() : null,
    invoiceNo: a?.invoiceNo ?? snap?.invoiceNo ?? r.invoiceNo ?? r.order.invoiceNo,
    obdNumber: r.order.obdNumber,
    tripNumber: r.tripDrop?.trip.tripNumber ?? null,
    answer: listAnswerOf((a?.status as PodStatus | undefined) ?? null),
  };
}

function matches(item: PodListItem, q: string): boolean {
  const t = q.toLowerCase();
  return [item.invoiceNo, item.obdNumber, item.billToName, item.tripNumber].some((v) => v?.toLowerCase().includes(t));
}

const byBillDate = (a: PodListItem, b: PodListItem) =>
  (a.billDate ?? "").localeCompare(b.billDate ?? "") || (a.invoiceNo ?? a.obdNumber).localeCompare(b.invoiceNo ?? b.obdNumber);

/** Rows of one list, as items. `q` = all time (no 1-day cut), filtered. */
async function listRows(section: "transporter" | "hand", startFrom: string, q: string): Promise<{ rows: ListRow[]; items: PodListItem[] }> {
  const since = q ? null : new Date(Date.now() - POD_LIST_KEEP_MS);
  const rows = await prisma.order_invoices.findMany({
    where: { AND: [sectionRowWhere(section, startFrom), showingAckWhere(caseForSection(section), since)] },
    select: LIST_ROW_SELECT,
  });
  // Names for rows with no ack yet (read-only preview; nothing written).
  const snaps = await buildSnapshots(rows.filter((r) => r.billAck === null));
  const snapByRow = new Map(snaps.map((s) => [s.orderInvoiceId, s]));
  let items = rows.map((r) => itemFromRow(section, r, snapByRow.get(r.id)));
  if (q) items = items.filter((i) => matches(i, q)).slice(0, SEARCH_LIMIT);
  return { rows, items };
}

interface SendAck {
  id: number;
  orderInvoiceId: number;
  billToName: string | null;
  invoiceDate: Date | null;
  invoiceNo: string | null;
  obdNumber: string;
  deliveryTrip: { tripNumber: string } | null;
}

function sendItem(a: SendAck, status: PodStatus): PodListItem {
  return {
    key: `ack${a.id}`,
    section: "send",
    orderInvoiceId: a.orderInvoiceId,
    ackId: a.id,
    billToName: a.billToName ?? "(Unknown dealer)",
    billDate: a.invoiceDate ? a.invoiceDate.toISOString() : null,
    invoiceNo: a.invoiceNo,
    obdNumber: a.obdNumber,
    tripNumber: a.deliveryTrip?.tripNumber ?? null,
    answer: listAnswerOf(status),
  };
}

async function placeholderNames(): Promise<Set<string>> {
  const rows = await prisma.route_master.findMany({ where: { id: { in: [...PLACEHOLDER_ROUTE_IDS] } }, select: { name: true } });
  return new Set(rows.map((r) => r.name));
}

// ── the board ───────────────────────────────────────────────────────────────

export async function getCrossBoard(rawQ: string): Promise<PodCrossBoard> {
  const q = rawQ.trim();
  const startFrom = await getPodStartFrom();
  let transporter: PodListGroup[] = [];
  let hand: PodListGroup[] = [];

  if (startFrom !== null) {
    // 1. From transporter — grouped by trip, oldest trip first.
    const t = await listRows("transporter", startFrom, q);
    const placeholders = await placeholderNames();
    const tripOf = new Map(t.rows.map((r) => [r.id, r.tripDrop?.trip ?? null]));
    const groups = new Map<number, { trip: NonNullable<ListRow["tripDrop"]>["trip"]; items: PodListItem[] }>();
    for (const item of t.items) {
      const trip = tripOf.get(item.orderInvoiceId);
      if (!trip) continue;
      const g = groups.get(trip.id) ?? { trip, items: [] };
      g.items.push(item);
      groups.set(trip.id, g);
    }
    transporter = Array.from(groups.values())
      .sort((a, b) => a.trip.tripDate.getTime() - b.trip.tripDate.getTime() || a.trip.tripNumber.localeCompare(b.trip.tripNumber))
      .map(({ trip, items }) => {
        const route = formatRouteLabel(
          rankRouteName(trip.drops.map((d) => ({ name: d.routeName, order: d.dropSeq, hasBills: true })), placeholders),
        );
        return {
          key: `trip${trip.id}`,
          title: route ? `${trip.tripNumber} · ${route}` : trip.tripNumber,
          subtitle: trip.transporter?.name ?? null,
          items: items.sort(byBillDate),
        };
      });

    // 3. Hand bills — one group.
    const h = await listRows("hand", startFrom, q);
    if (h.items.length > 0) hand = [{ key: "hand", title: "Hand bills", subtitle: null, items: h.items.sort(byBillDate) }];
  }

  // 2. Send to depot.
  const since = new Date(Date.now() - POD_LIST_KEEP_MS);
  const sendAcks = await prisma.bill_acks.findMany({
    where: {
      caseType: { in: caseForSection("send") },
      OR: [
        { status: { in: [POD_STATUS.SEND_PDF, POD_STATUS.SEND_COURIER] } },
        { status: POD_STATUS.DONE, courierSentAt: q ? { not: null } : { gte: since } },
      ],
    },
    select: { ...LIST_ACK_SELECT, orderInvoiceId: true, deliveryTrip: { select: { tripNumber: true } } },
  });
  const caseOf = new Map(sendAcks.map((a) => [a.id, a.caseType]));
  let sendItems = sendAcks.map((a) => sendItem(a, a.status as PodStatus));
  if (q) sendItems = sendItems.filter((i) => matches(i, q)).slice(0, SEARCH_LIMIT);
  const sendGroup = (key: string, title: string, caseType: PodCase): PodListGroup => ({
    key,
    title,
    subtitle: null,
    items: sendItems.filter((i) => caseOf.get(i.ackId as number) === caseType).sort(byBillDate),
  });
  const send = [
    sendGroup("send-xd", "Cross / IGT dealer", POD_CASE.XD_OUR_TEMPO),
    sendGroup("send-obd", "OBD bill", POD_CASE.OTHER_DEPOT),
  ].filter((g) => g.items.length > 0);

  const pendingCount = [...transporter, ...send, ...hand].reduce(
    (n, g) => n + g.items.filter((i) => i.answer === "pending").length,
    0,
  );
  return { startFrom, transporter, send, hand, pendingCount };
}

// ── the press ───────────────────────────────────────────────────────────────

/** Validates the body. Null = invalid. PURE. */
export function parseListPressBody(body: unknown): PodListPressBody | null {
  if (typeof body !== "object" || body === null) return null;
  const b = body as Record<string, unknown>;
  const section = b.section;
  if (section !== "transporter" && section !== "hand" && section !== "send") return null;
  if (b.result !== "received" && b.result !== "pending") return null;
  const id = section === "send" ? b.ackId : b.orderInvoiceId;
  if (typeof id !== "number" || !Number.isSafeInteger(id) || id <= 0) return null;
  return section === "send"
    ? { section, ackId: id, result: b.result }
    : { section, orderInvoiceId: id, result: b.result };
}

export type ListPressOutcome =
  | { ok: true; result: PodListPressResult }
  | { ok: false; status: number; code: PodErrorCode; message: string };

const fail = (status: number, code: PodErrorCode, message: string): ListPressOutcome => ({ ok: false, status, code, message });

export async function pressListItem(userId: number, body: PodListPressBody): Promise<ListPressOutcome> {
  if (body.section === "send") return pressSend(userId, body.ackId as number, body.result);
  return pressRow(userId, body.section, body.orderInvoiceId as number, body.result, true);
}

async function pressRow(
  userId: number,
  section: "transporter" | "hand",
  orderInvoiceId: number,
  result: "received" | "pending",
  mayRetry: boolean,
): Promise<ListPressOutcome> {
  const startFrom = await getPodStartFrom();
  if (startFrom === null) return fail(409, "NOT_STARTED", "POD Tracker has not started");

  // Re-derive the list rule on the server — the phone's word is not enough.
  const row = await prisma.order_invoices.findFirst({
    where: { AND: [{ id: orderInvoiceId }, sectionRowWhere(section, startFrom)] },
    select: LIST_ROW_SELECT,
  });
  if (!row) return fail(404, "NOT_ON_LIST", "This bill is not on this list");

  const a = row.billAck;
  const caseType = caseForSection(section)[0];
  const t = applyListPress(
    section,
    a ? { status: a.status as PodStatus, caseType: a.caseType as PodCase } : null,
    result,
  );
  if (t.invalid) return fail(409, "NOT_ON_LIST", "This bill is tracked on another list");
  const tripId = row.tripDrop?.trip.id ?? null;
  const now = new Date();

  if (t.noop) {
    const snap = a ? undefined : (await buildSnapshots([row], { caseType }))[0];
    return { ok: true, result: { item: itemFromRow(section, row, snap), changed: false } };
  }

  let ackId: number;
  const fromStatus = (a?.status as PodStatus | undefined) ?? null;
  if (t.create) {
    const [s] = await buildSnapshots([row], { caseType });
    const made = await prisma.bill_acks.createMany({
      data: [
        {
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
          caseType,
          groupType: s.groupType,
          depotCode: s.depotCode,
          deliveryTripId: tripId,
          status: t.toStatus as PodStatus,
          checkedAt: now,
          checkedById: userId,
          doneAt: now,
          doneById: userId,
          createdById: userId,
        },
      ],
      skipDuplicates: true,
    });
    if (made.count === 0) {
      // Another phone made it a moment ago — press again against that row.
      if (mayRetry) return pressRow(userId, section, orderInvoiceId, result, false);
      return fail(409, "CONFLICT", "Changed on another phone — try again");
    }
    const created = await prisma.bill_acks.findUnique({ where: { orderInvoiceId }, select: { id: true } });
    if (!created) return fail(409, "CONFLICT", "Changed on another phone — try again");
    ackId = created.id;
  } else {
    const ack = a as NonNullable<typeof a>;
    const res = await prisma.bill_acks.updateMany({
      where: { id: ack.id, updatedAt: ack.updatedAt },
      data: {
        status: t.toStatus as PodStatus,
        checkedAt: now,
        checkedById: userId,
        ...(t.stampDone ? { doneAt: now, doneById: userId } : {}),
        ...(t.clearDone ? { doneAt: null, doneById: null } : {}),
        updatedAt: now,
      },
    });
    if (res.count === 0) return fail(409, "CONFLICT", "Changed on another phone — try again");
    ackId = ack.id;
  }

  // A new row is born at done: both 'created' and 'received' read none → done.
  const events: AckEventInput[] = t.events.map((action) => ({
    ackId,
    action,
    fromStatus,
    toStatus: t.toStatus as PodStatus,
    tripId,
    actorId: userId,
    detail: { list: section, press: result },
  }));
  await writeAckEvents(events);

  const fresh = await prisma.order_invoices.findUnique({ where: { id: orderInvoiceId }, select: LIST_ROW_SELECT });
  return { ok: true, result: { item: itemFromRow(section, fresh ?? row, undefined), changed: true } };
}

async function pressSend(userId: number, ackId: number, result: "received" | "pending"): Promise<ListPressOutcome> {
  const a = await prisma.bill_acks.findUnique({
    where: { id: ackId },
    select: { ...LIST_ACK_SELECT, orderInvoiceId: true, deliveryTripId: true, deliveryTrip: { select: { tripNumber: true } } },
  });
  if (!a) return fail(404, "NOT_ON_LIST", "This bill is not on this list");
  const section: ListSection = "send";
  const t = applyListPress(section, { status: a.status as PodStatus, caseType: a.caseType as PodCase }, result);
  if (t.invalid) return fail(409, "NOT_ON_LIST", "This bill is not on this list");

  const item = (status: PodStatus): PodListItem => sendItem(a, status);
  if (t.noop) return { ok: true, result: { item: item(a.status as PodStatus), changed: false } };

  const now = new Date();
  const res = await prisma.bill_acks.updateMany({
    where: { id: a.id, updatedAt: a.updatedAt },
    data: {
      status: t.toStatus as PodStatus,
      ...(t.stampSent ? { courierSentAt: now, courierSentById: userId } : {}),
      ...(t.clearSent ? { courierSentAt: null, courierSentById: null } : {}),
      ...(t.stampDone ? { doneAt: now, doneById: userId } : {}),
      ...(t.clearDone ? { doneAt: null, doneById: null } : {}),
      updatedAt: now,
    },
  });
  if (res.count === 0) return fail(409, "CONFLICT", "Changed on another phone — try again");

  await writeAckEvents(
    t.events.map((action) => ({
      ackId: a.id,
      action,
      fromStatus: a.status as PodStatus,
      toStatus: t.toStatus as PodStatus,
      tripId: a.deliveryTripId,
      actorId: userId,
      detail: { list: "send", press: result },
    })),
  );
  return { ok: true, result: { item: item(t.toStatus as PodStatus), changed: true } };
}

