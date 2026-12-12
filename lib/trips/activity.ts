// lib/trips/activity.ts
//
// THE TRIP'S STORY. One row per action, one writer, one vocabulary.
//
// 🔴 WHY IT EXISTS. Before this, a trip remembered four moments — created,
// released, dispatched, cancelled — each a pair of columns on `trips`, each
// written once. Everything in between was invisible: who swapped the van, when
// a bill joined the load, how often the slot moved, who edited the note. The
// only trace an edit left was `updatedAt`, which says something changed without
// saying what, and is overwritten by the next edit.
//
// 🔴 AND ONE ERASURE THIS FIXES OUTRIGHT. Cancelling a trip sets `tripDropId`
// to null on every bill, so after a cancel there was NO record of which bills
// were ever on it. 49 cancelled trips are in that state and nothing here
// backfills them — see `logTripCancelled`, which captures the OBD numbers
// BEFORE the detach loop runs.
//
// ⚠ THE STAMPS ON `trips` STAY. releasedAt/releasedById and the rest are
// untouched, nothing was migrated off them, and this table does not replace
// them. It records the story BETWEEN them.
//
// ⚠ ONE ROW PER PRESS, NEVER PER BILL. Attaching 40 bills writes ONE row
// carrying 40 ids. The reasoning is the one bills/route.ts already gives for
// writing no `order_status_logs` rows on that path: a row per bill buries the
// events somebody actually reads back.
//
// ⚠ NEVER THROWS INTO THE CALLER. See `writeActivity` — a logging failure must
// not turn a successful cancel into a 500. The action already happened; losing
// the note about it is bad, losing the caller's answer is worse.
//
// Sequential awaits, never prisma.$transaction (CORE §3).

import { isVehicleSize, VEHICLE_SIZE_LABEL } from "./vehicle-size";
import { formatIstDayTime, formatIstTime, formatRupees, istDateAndTime } from "./diesel-dispatch";
import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { redeliveryReasonLabel } from "@/lib/trips/redelivery-reasons";
import { loadPartText, withLoadPart } from "@/lib/order-invoices/load-plan";

// ─────────────────────────────────────────────────────────────────────────────
// THE VOCABULARY
//
// 🔴 IMPORT THESE, NEVER RETYPE THE LITERAL (CORE §3's status-string rule). A
// hand-typed action passes every type check and is refused by
// chk_trip_activity_action at the database — the right failure, but the constant
// is why it never gets that far.
// ─────────────────────────────────────────────────────────────────────────────

export const TRIP_CREATED = "created";
export const TRIP_BILLS_ADDED = "bills_added";
export const TRIP_BILLS_REMOVED = "bills_removed";
export const TRIP_VEHICLE_CHANGED = "vehicle_changed";
export const TRIP_DETAILS_CHANGED = "details_changed";
export const TRIP_CANCELLED_ACTION = "cancelled";

/**
 * The trip's NUMBER changed without anybody cancelling it at that moment
 * (slice 5, 2026-09-15).
 *
 * ⚠ WRITTEN BY SQL, NOT BY THIS FILE. Its only writer is the one-off migration
 * that renamed every already-cancelled trip to <number>-C, run in the Supabase
 * SQL Editor as user 1 and saying so in its summary. A cancel from the app today
 * renames the trip inside its own `cancelled` row — which is why there is no
 * logTripRenamed below, and why reusing `cancelled` for the migration would have
 * read as a second cancel. The constant exists so the vocabulary stays complete
 * and chk_trip_activity_action has a TypeScript twin.
 */
export const TRIP_RENAMED = "renamed";

/**
 * Show to floor, and its take-back (slice 8, 2026-09-15). With desk control on,
 * a trip's WAITING bills reach the supervisor's Assign tab only once the trip is
 * shown. Written by POST /api/floor/trips/[id]/show and — for `shown` only — by
 * turning desk control on, which shows every trip already holding a waiting
 * bill so nothing leaves the supervisor's screen (lib/trips/show.ts).
 */
export const TRIP_SHOWN = "shown";
export const TRIP_TAKEN_BACK = "taken_back";

/**
 * Send to billing and its take-back (slice 9, 2026-09-15). The planner's Send
 * to billing puts the trip on the Billing screen's Print tab.
 *
 * ⚠ `invoices_copied` IS HISTORICAL — NOTHING WRITES IT SINCE BILLING PRINT
 * v2 (Schema v27.56, 2026-10-05). Slice 9 copied a trip's INVOICE numbers as
 * one set; each row's `detail.invoiceNos` was the record of what was taken.
 * v2 copies OBD numbers PER BILL into trip_bill_copies (one row per trip +
 * bill) with a `bills_copied` row, and a finished trip gets `billing_done`
 * (below). The old rows were backfilled into trip_bill_copies as kind
 * 'backfill'. They stay — never rewrite or delete them — and so do the constant
 * and its CHECK value. Slice 9's "never a partial set" was REMOVED by v2 on
 * purpose (owner, 2026-10-05); do not restore it.
 */
export const TRIP_SENT_TO_BILLING = "sent_to_billing";
export const TRIP_TAKEN_BACK_FROM_BILLING = "taken_back_from_billing";
export const TRIP_INVOICES_COPIED = "invoices_copied";

/**
 * Billing Print v2 (2026-10-05, Schema v27.56). Written by lib/billing/print.ts
 * (copyTripBills, markTripBillingDone) through the two loggers below.
 *   bills_copied — billing copied one or more bills' OBD numbers on this trip
 *                  (bulk / single / review); the trip_bill_copies rows are the
 *                  per-bill record, this row is the trip's history line.
 *   billing_done — billing pressed "Done — all copied" (trips.billingDoneAt).
 */
export const TRIP_BILLS_COPIED = "bills_copied";
export const TRIP_BILLING_DONE = "billing_done";

/**
 * Re-deliveries (2026-10-03, Schema v27.53) — a bill that came back undelivered
 * put on THIS trip as attempt 2, 3 … (lib/trips/redelivery.ts). The
 * `trip_redeliveries` row is DELETED on remove, so the `redelivery_removed`
 * row's detail is the only record that it was ever planned: it carries the
 * same per-bill facts as the add. One row per press, every bill listed.
 */
export const TRIP_REDELIVERY_ADDED = "redelivery_added";
export const TRIP_REDELIVERY_REMOVED = "redelivery_removed";

/**
 * ⚠ BOTH ARE STILL WRITTEN, AND THIS NOTE WAS WRONG TWICE BEFORE.
 *
 * `dispatched` — Mark dispatched STAYS (the owner dropped slice 4 on
 * 2026-09-15: recording the truck leaving is out of this rebuild's scope).
 * `released` — POST /api/floor/trips/[id]/confirm still writes it, but has no
 * caller on the floor screen since slice 6: a vehicle now moves a trip out of
 * draft inside the create and PATCH routes, which record it as
 * `confirmed: true` in their own rows' detail rather than as a `released` row.
 * The slice 6 migration's rows also use `released`.
 *
 * 🔴 THE ACTIONS STAY IN THIS LIST AFTERWARDS, and must stay in the CHECK too.
 * Rows written today outlive their writers, and a log that stops explaining its
 * own old rows is worse than one carrying two retired verbs. Do NOT remove
 * these constants when the routes go — delete the call sites only.
 */
export const TRIP_RELEASED = "released";
export const TRIP_DISPATCHED = "dispatched";

/**
 * Ship-to on a trip bill, and stop refresh (2026-10-24, Schema v27.75 —
 * sql/2026-10-24-trip-activity-ship-to-refresh.sql).
 *   ship_to_changed — a bill on this trip had its ship-to changed and moved to
 *                     the new shop's stop on the same trip
 *                     (lib/trips/ship-to-on-trip.ts, logTripShipToChanged).
 *   stops_refreshed — the trip's stops re-read from master (button or
 *                     automatic). No writer yet — it comes with Refresh stops.
 */
export const TRIP_SHIP_TO_CHANGED = "ship_to_changed";
export const TRIP_STOPS_REFRESHED = "stops_refreshed";

/**
 * POD Tracker ack-only papers riding this trip (2026-12-09, Schema v27.84 —
 * sql/2026-12-09-bill-ack-tracker.sql STEP 4; the live CHECK has both).
 *   ack_items_added   — signed-copy papers put on the trip (trip_ack_items)
 *   ack_items_removed — papers taken off it (trip cancelled, bill-to left, by hand)
 * Writer: logTripAckItems below, called by lib/pod/rides.ts (POD step 5,
 * 2026-12-12 — the bills route and the cancel route).
 */
export const TRIP_ACK_ITEMS_ADDED = "ack_items_added";
export const TRIP_ACK_ITEMS_REMOVED = "ack_items_removed";

/** Every value `chk_trip_activity_action` admits. The CHECK is the backstop. */
export const TRIP_ACTIONS = [
  TRIP_CREATED,
  TRIP_BILLS_ADDED,
  TRIP_BILLS_REMOVED,
  TRIP_VEHICLE_CHANGED,
  TRIP_DETAILS_CHANGED,
  TRIP_CANCELLED_ACTION,
  TRIP_RENAMED,
  TRIP_SHOWN,
  TRIP_TAKEN_BACK,
  TRIP_SENT_TO_BILLING,
  TRIP_TAKEN_BACK_FROM_BILLING,
  TRIP_INVOICES_COPIED,
  TRIP_RELEASED,
  TRIP_DISPATCHED,
  TRIP_REDELIVERY_ADDED,
  TRIP_REDELIVERY_REMOVED,
  TRIP_BILLS_COPIED,
  TRIP_BILLING_DONE,
  TRIP_SHIP_TO_CHANGED,
  TRIP_STOPS_REFRESHED,
  TRIP_ACK_ITEMS_ADDED,
  TRIP_ACK_ITEMS_REMOVED,
] as const;

export type TripAction = (typeof TRIP_ACTIONS)[number];

// ─────────────────────────────────────────────────────────────────────────────
// THE WRITER
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Write one activity row.
 *
 * 🔴 SWALLOWS ITS OWN FAILURE, DELIBERATELY. Every caller has already performed
 * the real write — the trip exists, the bills moved, the vehicle changed. If
 * this insert fails, the honest outcome is a trip with a gap in its history, not
 * a 500 on an action that succeeded. The failure is logged to the server console
 * where it is visible, and the caller is never told, because there is nothing
 * the caller could usefully do about it.
 *
 * ⚠ THE ONE EXCEPTION IS A MISSING TABLE, and it will look exactly like this:
 * every call failing with P2021. Slice 2's SQL creates `trip_activity`; deploy
 * the code AFTER running it, not before.
 */
async function writeActivity(opts: {
  tripId: number;
  action: TripAction;
  actorId: number;
  summary: string;
  detail?: Prisma.InputJsonValue;
}): Promise<void> {
  try {
    // PAST-DAY EDITS (D1, 2026-10-24): `detail.pastDay = true` when the trip is
    // dated before today (IST). Read HERE from the trip row, never from a
    // client flag, so every action and every caller gets the same answer. No
    // new action and no ALTER — existing actions with one more fact in detail.
    const trip = await prisma.trips.findUnique({ where: { id: opts.tripId }, select: { tripDate: true } });
    const pastDay = trip !== null && trip.tripDate.getTime() < istTodayDateOnly().getTime();
    const detail = pastDay ? withPastDay(opts.detail) : opts.detail;
    await prisma.trip_activity.create({
      data: {
        tripId: opts.tripId,
        action: opts.action,
        actorId: opts.actorId,
        summary: opts.summary,
        ...(detail !== undefined ? { detail } : {}),
      },
    });
  } catch (err) {
    console.error(
      `[trip-activity] could not log ${opts.action} on trip ${opts.tripId}:`,
      err instanceof Error ? err.message : err,
    );
  }
}

/** Today in IST as UTC midnight — the `trips.tripDate` @db.Date shape. */
function istTodayDateOnly(): Date {
  const istNow = new Date(Date.now() + 5.5 * 60 * 60 * 1000);
  return new Date(Date.UTC(istNow.getUTCFullYear(), istNow.getUTCMonth(), istNow.getUTCDate()));
}

/** `detail` plus `pastDay: true`. Every writer below passes an object (or
 *  nothing); anything else is left as it was rather than reshaped. */
function withPastDay(detail: Prisma.InputJsonValue | undefined): Prisma.InputJsonValue | undefined {
  if (detail === undefined) return { pastDay: true };
  if (detail === null || typeof detail !== "object" || Array.isArray(detail)) return detail;
  return { ...(detail as Prisma.InputJsonObject), pastDay: true };
}

/** "2 ack papers" / "1 ack paper". */
function ackPapers(n: number): string {
  return `${n} ack paper${n === 1 ? "" : "s"}`;
}

/** "3 bills" / "1 bill" — the count phrase every summary below shares. */
function bills(n: number): string {
  return `${n} bill${n === 1 ? "" : "s"}`;
}

// ─────────────────────────────────────────────────────────────────────────────
// ONE FUNCTION PER ACTION
//
// The summary is written HERE and nowhere else, so the panel, the short line and
// any future export all read the same sentence. A caller supplies facts, never
// wording.
// ─────────────────────────────────────────────────────────────────────────────

/** A trip was built. Its number and vehicle are the facts worth keeping. */
export async function logTripCreated(opts: {
  tripId: number;
  actorId: number;
  tripNumber: string;
  tripDate: string;
  vehicleLabel: string | null;
  windowLabel: string | null;
  /**
   * Cancelled trips that once held this number, newest cancel first
   * (slice 5, 2026-09-15 — findPreviousHolders, lib/trips/number.ts).
   *
   * 🔴 THE PAPER SAFEGUARD. A cancelled trip gives its number back, and a sheet
   * printed for it carries the same number as this trip. One clause here makes
   * that traceable: whoever finds two sheets reading L-260915-03 can open this
   * trip and read which cancelled trip held the number first. Empty or absent
   * on a number used for the first time, and then the summary says nothing.
   */
  reusedFrom?: string[];
  /**
   * True when the trip was created with a vehicle and therefore born out of
   * draft (slice 6). A FACT IN `detail`, never a word in the summary — the
   * Draft / Confirmed vocabulary is off the screen.
   */
  confirmed?: boolean;
}): Promise<void> {
  const where = opts.vehicleLabel ? ` · ${opts.vehicleLabel}` : " · no vehicle yet";
  const when = opts.windowLabel ? ` · ${opts.windowLabel}` : " · no slot yet";
  const reusedFrom = opts.reusedFrom ?? [];
  const reused =
    reusedFrom.length > 0 ? ` · number reused, previously held by ${reusedFrom.join(", ")}` : "";
  await writeActivity({
    tripId: opts.tripId,
    action: TRIP_CREATED,
    actorId: opts.actorId,
    summary: `Trip ${opts.tripNumber} created${where}${when}${reused}`,
    detail: {
      tripNumber: opts.tripNumber,
      tripDate: opts.tripDate,
      vehicleLabel: opts.vehicleLabel,
      windowLabel: opts.windowLabel,
      ...(reusedFrom.length > 0 ? { reusedFrom } : {}),
      ...(opts.confirmed ? { confirmed: true } : {}),
    },
  });
}

/**
 * Bills joined or left the trip. ONE row per press.
 *
 * ⚠ `orderIds` IS WHAT ACTUALLY MOVED, not what was asked for. A bill the route
 * skipped (already on this stop) or refused (on another trip) is not in it, and
 * must not be — the log is a record of what happened.
 *
 * A MOVE BETWEEN TRIPS (2026-10-17) passes `movedWith` — the OTHER trip — and
 * writes the SAME two actions: `bills_removed` on the source, `bills_added` on
 * the target, worded as a move and naming the other trip in the detail
 * (`movedTo` / `movedFrom`). No new action, so chk_trip_activity_action needs no
 * ALTER, and the readers keyed on `bills_added` + `detail.orderIds`
 * (lib/tint/base-feed.ts — "joined this trip today") see a move-in exactly as an
 * add, which is what it is for them.
 */
/**
 * POD Tracker ack-only papers put on / taken off this trip (lib/pod/rides.ts).
 * ONE row per trip per call, never one per paper. A paper is not a bill — the
 * summary says "ack paper" so nobody reads it as a load change.
 *   reason  bill_to_left_trip — the dealer's last bill left the trip
 *           trip_cancelled    — the trip was cancelled
 */
export async function logTripAckItems(opts: {
  tripId: number;
  actorId: number;
  direction: "add" | "remove";
  ackIds: number[];
  invoiceNos: string[];
  reason?: "bill_to_left_trip" | "trip_cancelled";
}): Promise<void> {
  const n = opts.ackIds.length;
  if (n === 0) return;
  const added = opts.direction === "add";
  const why =
    opts.reason === "bill_to_left_trip" ? " (dealer left the trip)" : opts.reason === "trip_cancelled" ? " (trip cancelled)" : "";
  await writeActivity({
    tripId: opts.tripId,
    action: added ? TRIP_ACK_ITEMS_ADDED : TRIP_ACK_ITEMS_REMOVED,
    actorId: opts.actorId,
    summary: `${added ? "+" : "−"}${ackPapers(n)}${why}`,
    detail: { ackIds: opts.ackIds, invoiceNos: opts.invoiceNos, ...(opts.reason ? { reason: opts.reason } : {}) },
  });
}

export async function logTripBills(opts: {
  tripId: number;
  actorId: number;
  direction: "add" | "remove";
  orderIds: number[];
  obdNumbers: string[];
  movedWith?: { tripId: number; tripNumber: string };
  /**
   * WHY the bills left, when it was not a planner's remove (2026-10-24): a
   * bill pulled into tinting by hand (lib/tint/manual-pull.ts) comes off its
   * trip from the Tint Manager. Same action (`bills_removed`, no CHECK change);
   * the summary says it and `detail.reason` carries the key. Remove only.
   */
  reason?: "pulled_into_tint";
}): Promise<void> {
  if (opts.orderIds.length === 0) return; // nothing happened, nothing to say
  const added = opts.direction === "add";
  const moved = opts.movedWith;
  const pulled = !added && opts.reason === "pulled_into_tint";
  await writeActivity({
    tripId: opts.tripId,
    action: added ? TRIP_BILLS_ADDED : TRIP_BILLS_REMOVED,
    actorId: opts.actorId,
    summary: moved
      ? `${bills(opts.orderIds.length)} ${added ? "moved in from" : "moved to"} ${moved.tripNumber}`
      : pulled
        ? `${bills(opts.orderIds.length)} pulled into tinting — off the trip`
        : `${bills(opts.orderIds.length)} ${added ? "added to" : "removed from"} the trip`,
    detail: {
      orderIds: opts.orderIds,
      obdNumbers: opts.obdNumbers,
      ...(pulled ? { reason: "pulled_into_tint", obd: opts.obdNumbers[0] ?? null } : {}),
      ...(moved
        ? added
          ? { movedFrom: { tripId: moved.tripId, tripNumber: moved.tripNumber } }
          : { movedTo: { tripId: moved.tripId, tripNumber: moved.tripNumber } }
        : {}),
    },
  });
}

/**
 * A bill on this trip changed ship-to and moved stop (2026-10-24). ONE row per
 * save. The summary names SHOPS, never stop numbers — stops renumber when one
 * closes, and "stop 3" read a week later points at somebody else.
 */
export async function logTripShipToChanged(opts: {
  tripId: number;
  actorId: number;
  orderId: number;
  obdNumber: string;
  newShop: string;
  oldShop: string | null;
  fromDropId: number | null;
  toDropId: number;
  oldStopClosed: boolean;
  /** PER-PART SHIP-TO (v27.81, 2026-11-19): set when ONE part of a split OBD
   *  changed (its order_invoices.id + its label, e.g. "I536233980 part 2 of 2").
   *  Omitted → today's whole-bill row, byte for byte. No new action type. */
  orderInvoiceId?: number;
  partLabel?: string;
}): Promise<void> {
  const was = opts.oldShop !== null && opts.oldShop !== opts.newShop ? ` (was ${opts.oldShop})` : "";
  const who = opts.partLabel !== undefined ? `${opts.obdNumber} ${opts.partLabel}` : opts.obdNumber;
  await writeActivity({
    tripId: opts.tripId,
    action: TRIP_SHIP_TO_CHANGED,
    actorId: opts.actorId,
    summary: `Ship-to changed: ${who} → ${opts.newShop}${was}`,
    detail: {
      orderIds: [opts.orderId],
      obdNumbers: [opts.obdNumber],
      fromDropId: opts.fromDropId,
      toDropId: opts.toDropId,
      oldStopClosed: opts.oldStopClosed,
      ...(opts.orderInvoiceId !== undefined ? { orderInvoiceId: opts.orderInvoiceId, partLabel: opts.partLabel ?? null } : {}),
    },
  });
}

/**
 * The van changed, or was set for the first time.
 *
 * ⚠ BOTH SIDES ARE RECORDED. "Changed the vehicle" answers nothing a month
 * later; "GJ05AB1234 → GJ05XY9999" answers it completely, and section 9 of the
 * discovery report names the missing before-value as the specific gap.
 */
export async function logTripVehicleChanged(opts: {
  tripId: number;
  actorId: number;
  from: string | null;
  to: string | null;
  /**
   * The transporter the new vehicle brought with it, when that CHANGED the
   * trip's transporter (2026-09-14).
   *
   * 🔴 PICKING A MASTER VEHICLE DEFAULTS THE TRANSPORTER FROM IT (PATCH, owner
   * decision 7). Before this, that change was saved and never logged, so the
   * header's transporter could move with no row saying so — a silent change to
   * a field the header displays, which is the exact thing this table exists to
   * stop. Same `field: "transporterId"` shape as details_changed, so a reader
   * looking for transporter moves finds both.
   */
  transporter?: TripDetailChange;
  /**
   * True when THIS vehicle change moved the trip out of draft (slice 6,
   * 2026-09-15). Owner's wording rule: `confirmed: true` in this row's detail,
   * and NO separate "confirmed" line in the history.
   */
  confirmed?: boolean;
}): Promise<void> {
  const from = opts.from ?? "none";
  const to = opts.to ?? "none";
  const vehicleClause =
    opts.from === null
      ? `Vehicle set to ${to}`
      : opts.to === null
        ? `Vehicle ${from} removed`
        : `Vehicle changed ${from} → ${to}`;
  const summary = opts.transporter
    ? `${vehicleClause} · ${detailClause(opts.transporter)}`
    : vehicleClause;
  await writeActivity({
    tripId: opts.tripId,
    action: TRIP_VEHICLE_CHANGED,
    actorId: opts.actorId,
    summary,
    detail: {
      from: opts.from,
      to: opts.to,
      ...(opts.transporter
        ? {
            transporter: {
              field: opts.transporter.field,
              from: opts.transporter.from,
              to: opts.transporter.to,
            },
          }
        : {}),
      ...(opts.confirmed ? { confirmed: true } : {}),
    },
  });
}

/** The PATCH fields `details_changed` covers. The vehicle has its own action. */
export type TripDetailField =
  | "dispatchWindowId"
  | "transporterId"
  | "note"
  | "transporterTripNo"
  | "vehicleSize"
  // Schema v27.54 (2026-10-04): rupees as a number; the manual time as ISO.
  | "dieselAmount"
  | "manualDispatchAt";

export interface TripDetailChange {
  field: TripDetailField;
  /** Raw column values — ids for the two FKs. These go into `detail` untouched. */
  from: string | number | null;
  to: string | number | null;
  /**
   * The resulting value as the trip header prints it — the slot's `windowTime`,
   * the transporter's `name`. Resolved by the caller through
   * loadSlotAndTransporterNames (lib/trips/queries.ts), the header's own
   * resolver. Summary wording only; NEVER written into `detail`.
   */
  toLabel?: string | null;
}

/**
 * One field's clause, in the words the floor uses — never the column name.
 * Reads the same way vehicle_changed does: "Vehicle set to GJ05AB1234".
 *
 * ⚠ AN UNRESOLVED ID STILL SAYS SOMETHING TRUE. A slot or transporter row that
 * cannot be found (deactivated, deleted) falls back to "#12" rather than
 * dropping the clause or printing the column name back.
 */
function detailClause(c: TripDetailChange): string {
  const shown = c.toLabel ?? (c.to !== null ? `#${c.to}` : null);
  switch (c.field) {
    case "dispatchWindowId":
      return shown === null ? "Slot cleared" : `Slot set to ${shown}`;
    case "transporterId":
      return shown === null ? "Transporter cleared" : `Transporter set to ${shown}`;
    case "note":
      return c.to === null ? "Note cleared" : "Note updated";
    case "transporterTripNo":
      return c.to === null ? "Transporter trip no cleared" : `Transporter trip no set to ${c.to}`;
    case "vehicleSize":
      return c.to === null ? "Vehicle size cleared" : `Vehicle size set to ${isVehicleSize(c.to) ? VEHICLE_SIZE_LABEL[c.to] : c.to}`;
    case "dieselAmount": {
      // "Diesel ₹0 → ₹1,250" — a blank before reads as ₹0 (Smart Flow wording).
      if (c.to === null) return "Diesel cleared";
      const from = typeof c.from === "number" ? c.from : 0;
      return `Diesel ${formatRupees(from)} → ${formatRupees(Number(c.to))}`;
    }
    case "manualDispatchAt": {
      // IST. "set to 4 Oct, 6:40 pm" the first time; "changed 6:40 pm → 7:10 pm"
      // after, with the day on both sides when the day moved too.
      if (c.to === null) return "Manual dispatch time cleared";
      const to = String(c.to);
      if (c.from === null) return `Manual dispatch time set to ${formatIstDayTime(to)}`;
      const from = String(c.from);
      const sameDay = istDateAndTime(from).date === istDateAndTime(to).date;
      return sameDay
        ? `Manual dispatch time changed ${formatIstTime(from)} → ${formatIstTime(to)}`
        : `Manual dispatch time changed ${formatIstDayTime(from)} → ${formatIstDayTime(to)}`;
    }
  }
}

/**
 * Any other edit through PATCH — the slot, the transporter, the note, the
 * transporter's own trip number.
 *
 * 🔴 IT EXISTS SO A SLOT CHANGE IS NOT INVISIBLE. Logging only the vehicle
 * would have left four of PATCH's six fields unrecorded, which is most of the
 * gap this table was built to close.
 *
 * ⚠ SUMMARY IN FLOOR WORDS, DETAIL IN COLUMN NAMES (2026-09-14). The first
 * cut printed "Updated transporterId", which nobody on the floor can read. The
 * summary now names each field and its new value; `detail.changes` still
 * carries `{ field, from, to }` with the raw column names and ids, exactly as
 * before — the labels are wording, and wording is not a fact worth storing twice.
 */
export async function logTripDetailsChanged(opts: {
  tripId: number;
  actorId: number;
  changes: TripDetailChange[];
}): Promise<void> {
  if (opts.changes.length === 0) return;
  const summary = opts.changes.map(detailClause).join(" · ");
  const rawChanges = opts.changes.map(({ field, from, to }) => ({ field, from, to }));
  await writeActivity({
    tripId: opts.tripId,
    action: TRIP_DETAILS_CHANGED,
    actorId: opts.actorId,
    summary,
    detail: { changes: rawChanges },
  });
}

/**
 * The trip was called off.
 *
 * 🔴 THE BILL LIST IS THE WHOLE POINT OF THIS ROW. Cancel sets `tripDropId` to
 * null on every bill, and once that runs there is no way to ask which bills were
 * on the trip — the drop rows survive but hold nothing. CALL THIS BEFORE THE
 * DETACH LOOP, with the list the route has already read, and never after.
 *
 * ⚠ IT IS CALLED EVEN WHEN THE TRIP CARRIED NOTHING. An empty load being called
 * off is still a thing that happened, and `obdNumbers: []` says so precisely.
 *
 * 🔴 BOTH NAMES, BECAUSE CANCELLING RENAMES THE TRIP (slice 5, 2026-09-15).
 * "Trip L-260914-03 cancelled, now L-260914-03-C, 2 bills detached". The panel
 * already prints who and when from `actorId` and `createdAt`, so the summary
 * does not repeat them. `detail.was` / `detail.now` carry the two names as
 * facts; `detail.tripNumber` keeps its pre-slice-5 meaning — the number the
 * trip had when it was cancelled — so old and new rows read the same key.
 */
export async function logTripCancelled(opts: {
  tripId: number;
  actorId: number;
  /** The number the trip carried until this cancel. */
  tripNumber: string;
  /** The number it carries from now on — `<tripNumber>-C`, `-C2` … */
  renamedTo: string;
  orderIds: number[];
  obdNumbers: string[];
  reason?: string | null;
  /**
   * Re-deliveries planned on the trip (2026-10-03). Their rows are KEPT (plan
   * rev 5 §2 #6) — listed here so the cancel record names them, kept apart from
   * `orderIds` because those bills were never detached (they were never this
   * trip's bills).
   */
  redeliveries?: Array<{ orderId: number; obd: string; invoiceNo?: string | null; orderInvoiceId?: number; part?: { k: number; n: number } }>;
}): Promise<void> {
  const carried =
    opts.orderIds.length === 0
      ? "it carried no bills"
      : `${bills(opts.orderIds.length)} detached`;
  const redel = opts.redeliveries ?? [];
  const redelTail =
    redel.length > 0 ? `, ${redel.length} re-deliver${redel.length === 1 ? "y" : "ies"} kept as the record` : "";
  const why = opts.reason ? ` — ${opts.reason}` : "";
  await writeActivity({
    tripId: opts.tripId,
    action: TRIP_CANCELLED_ACTION,
    actorId: opts.actorId,
    summary: `Trip ${opts.tripNumber} cancelled, now ${opts.renamedTo}, ${carried}${redelTail}${why}`,
    detail: {
      was: opts.tripNumber,
      now: opts.renamedTo,
      tripNumber: opts.tripNumber,
      orderIds: opts.orderIds,
      obdNumbers: opts.obdNumbers,
      reason: opts.reason ?? null,
      ...(redel.length > 0
        ? {
            redeliveryOrderIds: redel.map((r) => r.orderId),
            redeliveryObdNumbers: redel.map((r) => r.obd),
            // P5-5 — parallel, only when a split bill's invoice is among them.
            ...(redel.some((r) => r.invoiceNo !== undefined)
              ? { redeliveryInvoiceNos: redel.map((r) => r.invoiceNo ?? null) }
              : {}),
            // F11 — parallel, only when a load PART is among them (set on parts only).
            ...(redel.some((r) => r.part !== undefined)
              ? {
                  redeliveryInvoiceRowIds: redel.map((r) => r.orderInvoiceId ?? null),
                  redeliveryParts: redel.map((r) => r.part ?? null),
                }
              : {}),
          }
        : {}),
    },
  });
}

/**
 * The trip was shown to the floor (slice 8).
 *
 * `via` records WHICH press did it: the planner's own Show to floor, or turning
 * desk control on. The second is HISTORY ONLY since 2026-09-21: turning desk
 * control on used to show every trip already holding a waiting bill (the
 * no-cliff rule), and the owner removed that. Nothing writes
 * `"desk_control_on"` any more; the value stays in the type because existing
 * `trip_activity` rows carry it.
 */
export async function logTripShown(opts: {
  tripId: number;
  actorId: number;
  tripNumber: string;
  /** Waiting bills on the trip at that moment — what the supervisor now sees. */
  waitingCount: number;
  via: "button" | "desk_control_on";
}): Promise<void> {
  const tail =
    opts.via === "desk_control_on"
      ? " — shown automatically when desk control was turned on, so nothing left the floor's screen"
      : "";
  await writeActivity({
    tripId: opts.tripId,
    action: TRIP_SHOWN,
    actorId: opts.actorId,
    summary: `Trip ${opts.tripNumber} shown to the floor, ${bills(opts.waitingCount)} waiting${tail}`,
    detail: { waitingCount: opts.waitingCount, via: opts.via },
  });
}

/**
 * The trip was taken back from the floor (slice 8).
 *
 * ⚠ ONLY ITS STILL-WAITING BILLS LEAVE THE SUPERVISOR'S SCREEN. A bill already
 * with a picker, picked or checked is never gated (lib/picking/queue.ts, the
 * locked rule), so it stays exactly where it is — and the row names both counts
 * so a reader can see that nothing was pulled out of anybody's hands.
 */
export async function logTripTakenBack(opts: {
  tripId: number;
  actorId: number;
  tripNumber: string;
  /** Waiting bills that are now hidden from the Assign tab again. */
  hiddenCount: number;
  /** Bills already with a picker or further on — unaffected. */
  stayedCount: number;
}): Promise<void> {
  const stayed = opts.stayedCount > 0 ? `, ${bills(opts.stayedCount)} already with pickers stay` : "";
  await writeActivity({
    tripId: opts.tripId,
    action: TRIP_TAKEN_BACK,
    actorId: opts.actorId,
    summary: `Trip ${opts.tripNumber} taken back from the floor, ${bills(opts.hiddenCount)} waiting hidden again${stayed}`,
    detail: { hiddenCount: opts.hiddenCount, stayedCount: opts.stayedCount },
  });
}

/**
 * The planner sent the trip to billing (slice 9). The counts are the trip as
 * billing will first see it — how many of its bills already carry an invoice
 * number — so a later "why was nothing copyable" has its answer here.
 */
export async function logTripSentToBilling(opts: {
  tripId: number;
  actorId: number;
  tripNumber: string;
  /** Bills on the trip that are not on hold — the ones billing will copy. */
  billCount: number;
  /** Of those, how many already carry an invoice number. */
  invoicedCount: number;
}): Promise<void> {
  await writeActivity({
    tripId: opts.tripId,
    action: TRIP_SENT_TO_BILLING,
    actorId: opts.actorId,
    summary: `Trip ${opts.tripNumber} sent to billing, ${opts.invoicedCount} of ${bills(opts.billCount)} invoiced`,
    detail: { billCount: opts.billCount, invoicedCount: opts.invoicedCount },
  });
}

/**
 * The planner took the trip back from billing (slice 9). Since Print v2
 * (2026-10-05) a take-back is ALWAYS allowed on a sent, live trip, whatever
 * billing has copied or marked done (lib/trips/billing.ts) — so this row CAN
 * sit after `bills_copied` / `billing_done` rows on the same trip. The copy rows
 * and the Done stamp stay as the record of work that happened.
 */
export async function logTripTakenBackFromBilling(opts: {
  tripId: number;
  actorId: number;
  tripNumber: string;
}): Promise<void> {
  await writeActivity({
    tripId: opts.tripId,
    action: TRIP_TAKEN_BACK_FROM_BILLING,
    actorId: opts.actorId,
    summary: `Trip ${opts.tripNumber} taken back from billing`,
    detail: {},
  });
}

/**
 * HISTORICAL — NO CALLER SINCE BILLING PRINT v2 (2026-10-05). Kept so the old
 * rows stay explained. Billing copied the trip's invoice numbers (slice 9).
 *
 * 🔴 `invoiceNos` IS EXACTLY WHAT THIS PRESS PUT ON THE CLIPBOARD — distinct,
 * in table order. On a first copy that is every number on the trip; on a copy
 * after new bills arrived it is ONLY the new ones. The union across rows is
 * what slice 9's lib/billing/print.ts subtracted to find "new since copy". A re-copy of a
 * finished trip writes no row at all.
 */
export async function logTripInvoicesCopied(opts: {
  tripId: number;
  actorId: number;
  tripNumber: string;
  invoiceNos: string[];
  /** Bills behind those numbers — more than the numbers when bills share one. */
  billCount: number;
  kind: "first" | "new_since";
}): Promise<void> {
  const n = opts.invoiceNos.length;
  const nos = `${n} ${opts.kind === "new_since" ? "new " : ""}invoice no${n === 1 ? "" : "s"}`;
  const shared = opts.billCount !== n ? ` (${bills(opts.billCount)})` : "";
  await writeActivity({
    tripId: opts.tripId,
    action: TRIP_INVOICES_COPIED,
    actorId: opts.actorId,
    summary: `Billing copied ${nos}${shared} for trip ${opts.tripNumber}`,
    detail: { invoiceNos: opts.invoiceNos, billCount: opts.billCount, kind: opts.kind },
  });
}

/**
 * Billing copied bills on the Print tab (Print v2, 2026-10-05).
 * The trip_bill_copies rows are the per-bill record; this is the trip's history
 * line. `orderIds` / `obdNumbers` are the bills that LANDED in this press — a
 * bill someone else had already copied is not in them.
 *
 * `kind: "invoice"` is "Copy inv" (v27.61, 2026-10-07): the clipboard carried
 * INVOICE numbers, and `invoiceNos` (distinct) joins the detail. Same action on
 * purpose — chk_trip_activity_action is unchanged, and the 2026-10-05 PART C
 * backfill reads only `invoices_copied` rows (any `bills_copied` row just marks
 * the trip as touched by the new code).
 */
export async function logTripBillsCopied(opts: {
  tripId: number;
  actorId: number;
  tripNumber: string;
  orderIds: number[];
  obdNumbers: string[];
  kind: "bulk" | "single" | "review" | "invoice";
  /** `invoice` only: the distinct invoice numbers that went on the clipboard. */
  invoiceNos?: string[];
}): Promise<void> {
  const n = opts.obdNumbers.length;
  const inv = opts.invoiceNos?.length ?? 0;
  const what =
    opts.kind === "review"
      ? `marked ${opts.obdNumbers[0] ?? "a bill"} done (pick finding)`
      : opts.kind === "invoice"
        ? `copied ${inv} invoice no${inv === 1 ? "" : "s"}${inv !== n ? ` (${bills(n)})` : ""}`
        : `copied ${n === 1 ? `OBD ${opts.obdNumbers[0]}` : `${n} OBDs`}`;
  await writeActivity({
    tripId: opts.tripId,
    action: TRIP_BILLS_COPIED,
    actorId: opts.actorId,
    summary: `Billing ${what} for trip ${opts.tripNumber}`,
    detail:
      opts.kind === "invoice"
        ? { orderIds: opts.orderIds, obdNumbers: opts.obdNumbers, kind: opts.kind, invoiceNos: opts.invoiceNos ?? [] }
        : { orderIds: opts.orderIds, obdNumbers: opts.obdNumbers, kind: opts.kind },
  });
}

/** Billing pressed "Done — all copied" on the Print tab (Print v2, 2026-10-05). */
export async function logTripBillingDone(opts: {
  tripId: number;
  actorId: number;
  tripNumber: string;
  copiedCount: number;
}): Promise<void> {
  await writeActivity({
    tripId: opts.tripId,
    action: TRIP_BILLING_DONE,
    actorId: opts.actorId,
    summary: `Billing done for trip ${opts.tripNumber} — ${bills(opts.copiedCount)} copied`,
    detail: { copiedCount: opts.copiedCount },
  });
}

/**
 * The trip was confirmed — Confirm plan, draft → released.
 *
 * 🔴 NO LONGER A TEMPORARY WRITER (slice 3, 2026-09-14). Slice 2 wrote this
 * from POST /api/floor/trips/[id]/release and marked it to vanish with that
 * route. The route went; the press did not. Its caller is now
 * POST /api/floor/trips/[id]/confirm, a trips-only write, which lives until
 * slice 6 retires the Draft / Confirmed words. See TRIP_RELEASED.
 *
 * ⚠ `detail` HAS TWO SHAPES IN THE TABLE. Rows written by the old release
 * route carry `{ releasedCount, alreadyFinishedCount }` and read "confirmed,
 * N bills already finished — no bill changed". Rows written from here carry
 * `{ billCount }`. Both are true of their moment; neither is rewritten.
 */
export async function logTripReleased(opts: {
  tripId: number;
  actorId: number;
  tripNumber: string;
  /** Bills on the trip at the moment it was confirmed. Nothing was written to them. */
  billCount: number;
}): Promise<void> {
  await writeActivity({
    tripId: opts.tripId,
    action: TRIP_RELEASED,
    actorId: opts.actorId,
    summary: `Trip ${opts.tripNumber} confirmed with ${bills(opts.billCount)}`,
    detail: { billCount: opts.billCount },
  });
}

/**
 * Bills were marked dispatched from this trip.
 *
 * ⚠ TEMPORARY WRITER — slice 4 deletes Mark dispatched. See TRIP_DISPATCHED.
 *
 * ⚠ ONE ROW PER PRESS, and the press is re-runnable through the day, so a trip
 * legitimately carries several of these. That is the record working: four bills
 * at 11:00 and six more at 15:00 is two rows, which is what happened.
 */
export async function logTripDispatched(opts: {
  tripId: number;
  actorId: number;
  tripNumber: string;
  orderIds: number[];
  obdNumbers: string[];
  closed: boolean;
}): Promise<void> {
  if (opts.orderIds.length === 0) return; // a press that moved nothing
  const tail = opts.closed ? " — trip closed" : "";
  await writeActivity({
    tripId: opts.tripId,
    action: TRIP_DISPATCHED,
    actorId: opts.actorId,
    summary: `${bills(opts.orderIds.length)} marked dispatched${tail}`,
    detail: { orderIds: opts.orderIds, obdNumbers: opts.obdNumbers, closed: opts.closed },
  });
}

/** One re-delivered bill as the log records it — enough to read back after the row is deleted. */
export interface RedeliveryLogItem {
  orderId: number;
  obd: string;
  attemptNo: number;
  /** site_closed | wrong_dispatch — lib/trips/redelivery.ts REDELIVERY_REASONS. */
  reason: string;
  /** P5-5 — the invoice of a SPLIT bill this row re-delivers. Absent on an
   *  unsplit bill (its row IS the bill), so their text and detail are unchanged. */
  invoiceNo?: string | null;
  /** F11 (Split load phase 4 batch 5) — a truck PART of a load group: its
   *  invoice row and its place. Set ONLY on a load part, so an unsplit or
   *  Add-invoices item's text and detail are unchanged. */
  orderInvoiceId?: number;
  part?: { k: number; n: number };
}

/** "9110345576 · I536233980 part 2 of 2 (attempt 2, Site closed)" — one item of
 *  a re-delivery log line. PURE (lib/order-invoices/part-labels.test.ts). */
export function redeliveryItemText(i: RedeliveryLogItem): string {
  const inv = i.invoiceNo ? ` · ${withLoadPart(i.invoiceNo, i.part)}` : i.part ? ` · ${loadPartText(i.part.k, i.part.n)}` : "";
  return `${i.obd}${inv} (attempt ${i.attemptNo}, ${redeliveryReasonLabel(i.reason)})`;
}

/** One item of a re-delivery log's detail — the added keys only when present. PURE. */
export function redeliveryItemDetail(i: RedeliveryLogItem): Prisma.InputJsonObject {
  return {
    orderId: i.orderId,
    obd: i.obd,
    attemptNo: i.attemptNo,
    reason: i.reason,
    ...(i.invoiceNo !== undefined ? { invoiceNo: i.invoiceNo } : {}),
    ...(i.orderInvoiceId !== undefined ? { orderInvoiceId: i.orderInvoiceId } : {}),
    ...(i.part !== undefined ? { part: i.part } : {}),
  };
}

/**
 * Re-deliveries were put on the trip (2026-10-03). ONE row per press, every
 * bill that was actually added — a refused bill is not in it.
 */
export async function logTripRedeliveryAdded(opts: {
  tripId: number;
  actorId: number;
  items: RedeliveryLogItem[];
  note?: string | null;
  confirmedReturn?: boolean;
}): Promise<void> {
  if (opts.items.length === 0) return; // nothing happened, nothing to say
  const n = opts.items.length;
  await writeActivity({
    tripId: opts.tripId,
    action: TRIP_REDELIVERY_ADDED,
    actorId: opts.actorId,
    summary: `${n} re-deliver${n === 1 ? "y" : "ies"} added — ${opts.items
      .map(redeliveryItemText)
      .join(", ")}${opts.confirmedReturn ? " · truck came back confirmed" : ""}`,
    detail: {
      items: opts.items.map(redeliveryItemDetail),
      orderIds: opts.items.map((i) => i.orderId),
      obdNumbers: opts.items.map((i) => i.obd),
      note: opts.note ?? null,
      confirmedReturn: opts.confirmedReturn === true,
    },
  });
}

/**
 * Re-deliveries were taken off the trip (2026-10-03). The rows are DELETED, so
 * this detail is the only record they existed — same per-bill facts as the add.
 */
export async function logTripRedeliveryRemoved(opts: {
  tripId: number;
  actorId: number;
  items: RedeliveryLogItem[];
}): Promise<void> {
  if (opts.items.length === 0) return;
  const n = opts.items.length;
  await writeActivity({
    tripId: opts.tripId,
    action: TRIP_REDELIVERY_REMOVED,
    actorId: opts.actorId,
    summary: `${n} re-deliver${n === 1 ? "y" : "ies"} removed — ${opts.items
      .map(redeliveryItemText)
      .join(", ")}`,
    detail: {
      items: opts.items.map(redeliveryItemDetail),
      orderIds: opts.items.map((i) => i.orderId),
      obdNumbers: opts.items.map((i) => i.obd),
    },
  });
}

// ─────────────────────────────────────────────────────────────────────────────
// THE READER
// ─────────────────────────────────────────────────────────────────────────────

export interface TripActivityRow {
  id: number;
  action: string;
  actorId: number;
  actorName: string | null;
  summary: string;
  detail: unknown;
  createdAt: string;
}

/**
 * One trip's history, OLDEST FIRST — the order it happened in, which is the
 * order a person reads a story.
 *
 * ⚠ TWO QUERIES, NOT AN INCLUDE. `users` is resolved by a batched second read
 * for the same reason lib/picking/queue.ts:537-554 does it: Prisma issues a
 * separate SELECT per relation, and on a 20-row history that is 20 round trips
 * against a pooled connection in Mumbai.
 *
 * ⚠ NOT ON THE BOARD PATH. This is called by getTripDetail, which runs when a
 * planner opens ONE trip — never by the board feed, whose statement count is
 * fought over every week.
 */
export async function getTripActivity(tripId: number): Promise<TripActivityRow[]> {
  const rows = await prisma.trip_activity.findMany({
    where: { tripId },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    select: {
      id: true,
      action: true,
      actorId: true,
      summary: true,
      detail: true,
      createdAt: true,
    },
  });
  if (rows.length === 0) return [];

  const actorIds = Array.from(new Set(rows.map((r) => r.actorId)));
  const users = await prisma.users.findMany({
    where: { id: { in: actorIds } },
    select: { id: true, name: true },
  });
  const nameById = new Map(users.map((u) => [u.id, u.name]));

  return rows.map((r) => ({
    id: r.id,
    action: r.action,
    actorId: r.actorId,
    actorName: nameById.get(r.actorId) ?? null,
    summary: r.summary,
    detail: r.detail,
    createdAt: r.createdAt.toISOString(),
  }));
}
