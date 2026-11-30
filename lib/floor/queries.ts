// Floor Control — the four read feeds behind /floor. SELECT-only. Sequential
// awaits, never prisma.$transaction (CORE §3). Catalog is never touched here
// (the feeds are order-level aggregates); no sku id resolution, so the §13
// id-space landmine is not in play.
//
// THE SPLIT (design §3 / §6.4, the rule that governs everything):
//   - Left rail  = bills NOT yet released to the floor AND with no dispatch
//                  DECISION made. A bill enrichment successfully slotted is,
//                  by construction, already at pending_picking (enrichment's
//                  auto-done advanced it) with dispatchStatus="dispatch" — so
//                  it can never satisfy the rail predicate. No bill is in both.
//   - Floor      = released bills (dispatchStatus="dispatch") that are not yet
//                  pick_checked, plus today's checked. Floor's OWN carry-over
//                  scope — NOT lib/picking/queue.ts's WHERE.

import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { getHideExclusion } from "@/lib/hide/visibility";
import { inScope } from "./scope";
import { parseCancelNote } from "./off-floor";
import { asCiSource, asCiStatus, type CiSource } from "@/lib/ci/types";
import { getISTDayRange } from "@/lib/dates";
import { sortFloorRows, compareCancelledRows, compareHoldRows } from "@/lib/floor/sort";
import { resolveFloorDisplayDate } from "@/lib/floor/format";
import { tintPhaseOf } from "@/lib/floor/tint-phase";
import { getOpenTintPauses, isPausedTintCandidate } from "@/lib/floor/tint-pause";
import {
  STAGE_LADDER,
  PICKING_OPEN_STAGES,
  PICKING_ACTIVE_STAGES,
  SUPPORT_DONE_OUTPUT,
  PICK_ASSIGNED,
  PICK_DONE,
  PICK_CHECKED,
  DISPATCHED,
  NOT_CHALLAN_LINKED,
} from "@/lib/workflow-stages";
// Rule 2's oil-paint definition lives in the ENGINE, not here and not in the
// database — grouping.ts is pure (no prisma, no clock), so importing it into a
// server module is one-directional and safe.
import { buildOilSkuSet } from "@/lib/picking/grouping";
// Compile-required only — FloorBoardRow extends PickingQueueRow, which gained
// `releasableToday`. Pure and clock-free (the day is passed in), so importing
// it into this server module is one-directional and safe, exactly like
// grouping.ts above. Floor renders no early-release action; see the field.
import { isReleasableToday } from "@/lib/picking/release-window";
// Same map the picking queue uses, for the same reason: FloorBoardRow extends
// PickingQueueRow, so this board must fill `smuCode` too. One owner for the
// name→code rule (lib/import-upsert/types.ts), two callers.
import { SMU_CODE_BY_NAME } from "@/lib/import-upsert/types";
// Same-SO detection — OWNED BY PICKING (lib/picking/duplicate-so.ts), imported
// here exactly as assign/unassign and the sort rule objects are. One owner per
// behaviour: a second copy of "what counts as a duplicate" is how the phone and
// the desk would come to flag different bills.
import { getDuplicateGroups, getDuplicateSoNumbers } from "@/lib/picking/duplicate-so";
// TINT vs BASE — also OWNED BY PICKING, and imported for the same reason. Floor
// renders the word on four of its own surfaces (the board table, Hold,
// Cancelled and the detail panel), and a second copy of "was this colour
// actually mixed" is how the desk and the phone would label one bill two ways.
import { getColourWorkByOrder } from "@/lib/picking/colour-work-query";
// WHICH TRIPS A DAY'S DESK IS ABOUT — owned by lib/trips/live-trips.ts and
// shared with getTripsForDate, the feed behind the rail. The board's trip arm
// below must never spell this rule out for itself: the one day it did, the two
// spellings disagreed and every carried draft's stops rendered empty. Pure, no
// prisma, no clock, so importing it here is one-directional and safe — the same
// argument grouping.ts and release-window.ts carry above.
import { liveTripsOnDeskWhere } from "@/lib/trips/live-trips";
import { HAS_ROW_OFF_TRIP_WHERE, onTripsWhere } from "@/lib/order-invoices/trip-read";
import { computeDropKey } from "@/lib/trips/drop-key";
import { isGiftBill } from "@/lib/orders/gift";
import { dealerDisplayName } from "@/lib/orders/dealer-name";
import {
  deskShipToName,
  effectiveArea,
  effectiveDropInput,
  effectiveShipTo,
  isRedirected,
  isTypedShipTo,
  type PartShipToCols,
} from "@/lib/ship-to/effective";
import { loadOwnPartShipTos, loadShopCounts } from "@/lib/order-invoices/part-ship-to-read";
import { copyCountsForBills } from "@/lib/ship-to/copies-server";
import {
  HOLD_LOG_NOTES,
  HOLD_SOURCE_BY_NOTE,
  TELEPHONIC_HOLD_NOTE,
  heldByLabel,
  type HeldSinceSource,
  type HoldSourceLabel,
} from "./hold-log";
import type {
  FloorScope,
  FloorBoardRow,
  FloorBoardResult,
  FloorHoldRow,
  FloorCancelledRow,
  CiSourceLabel,
  FloorPicker,
  FloorWaitingSkus,
  FloorOilSkus,
  FloorSalesOfficerSource,
} from "./types";
// Whose bill it is — the mail-order name rule (displaySoName + the Telecaller
// mailboxes), shared with the challan's module. The customer-master cascade is
// Floor's OWN copy (./sales-officer) in the challan's arm order: it also reads
// the master's id + "displayName", which the challan must never show (owner,
// 2026-10-10). Free-text names go through the alias dictionary.
import { mailOrderSalesOfficer } from "@/lib/customers/sales-officer";
import { FLOOR_SO_CASCADE_SELECT, floorSoCascade, masterShownName } from "./sales-officer";
import { resolveSoNames } from "@/lib/sales-officer/resolve";
// Pure (no prisma, no clock) — the one owner of "which division is this bill".
import { divisionOf } from "./division-blocks";
// One invoice, several OBDs (2026-10-08) — pure, no prisma.
import { buildPartnerMap, partnersOf, type InvoicePartner } from "./invoice-pairs";
import {
  addedInvoiceNosOf,
  narrowToHeld,
  narrowToInvoiceIds,
  type FloorInvoiceRow,
  type InvoiceRowFacts,
  type InvoiceShipTo,
} from "./invoice-rows";
import { loadSplitInvoiceRows } from "@/lib/order-invoices/invoice-load";
import { INVOICE_SOURCE } from "@/lib/order-invoices/source";

const MS_PER_DAY = 24 * 60 * 60 * 1000;
const IST_OFFSET_MS = 5.5 * 60 * 60 * 1000;

// Pre-release stages (rank < 60 = before pending_picking). DERIVED from the
// ladder, never hand-written, so a new pre-picking stage joins automatically.
// order_created (10) is included for safety though import never writes it
// (route.ts:1102 creates orders at pending_support / pending_tint_assignment).
/**
 * The stages FLOOR HISTORY reads — the live picking set PLUS `dispatched`.
 *
 * 🔴 IT EXISTS SO THE SHARED ARRAY IS NEVER EDITED. `PICKING_ACTIVE_STAGES` is
 * owned by lib/workflow-stages.ts and is read by lib/picking/queue.ts:448 as
 * well as here. Adding `dispatched` to it would put shipped bills back on a
 * LIVE board, which is the one thing this whole change must not do. Spreading it
 * and adding the stage AT THIS CALL SITE keeps the widening where it belongs.
 *
 * 🔴 HISTORY IS A RECORD, NOT A WORKING LIST, and that is the whole distinction.
 * A bill that shipped still HAPPENED on the day it was promised or checked, so a
 * past day that omits it is lying by omission — which it has been doing for
 * 4,137 rows as of 2026-09-11 (a dated count), because every reader was taught to look for
 * `pick_checked` alone. The live board (`floorLiveBaseWhere`) is deliberately
 * NOT widened and must never be.
 *
 * ⚠ ORDER IS NOT SIGNIFICANT — it feeds a Prisma `in`, not a sort.
 */
const FLOOR_HISTORY_STAGES: string[] = [...PICKING_ACTIVE_STAGES, DISPATCHED];

const RAIL_STAGES: string[] = STAGE_LADDER
  .filter((d) => d.rank !== null && d.rank < 60)
  .map((d) => d.stage);

// tintPhaseOf and the three tint-room stage names moved UNCHANGED to
// lib/floor/tint-phase.ts (2026-10-05) so Billing's Print tab shares the one
// implementation. Imported above.

/**
 * The UN-SLOTTED arm — bills the dispatch engine could not schedule.
 *
 * 🔴 THIS IS getFloorRail's OWN PREDICATE, EXPORTED SO IT IS NEVER RETYPED.
 * As of 2026-09-10 it is used in THREE places and all three must be the same
 * set: the rail feed (which still exists), the board's second arm, and the
 * live-sync marker's second arm. A second copy is how the board and the marker
 * come to watch different sets, which is the drift FLOOR §5 exists to prevent.
 *
 * Pure — no hide-exclusion, no scope, no clock. Callers AND-merge the hide
 * themselves, exactly as they do for `floorLiveBaseWhere`.
 */
export function floorUnslottedWhere(): Prisma.ordersWhereInput {
  return { workflowStage: { in: RAIL_STAGES }, dispatchStatus: null, isRemoved: false };
}

/**
 * The CARRIED-FORWARD POOL — checked, released to the floor, and still on no
 * truck, whatever day it was checked (2026-09-11).
 *
 * 🔴 WHY THE BOARD NEEDED A THIRD ARM. `floorLiveBaseWhere`'s checked branch is
 * fenced on `pick_assignments.checkedAt` within TODAY, which is right for a
 * board that reports a day's work and wrong for a board that plans loads. A bill
 * checked on Tuesday with no truck on Friday is exactly the work the planner has
 * to see, and it was invisible to everyone: 40 bills on the day this shipped,
 * the oldest checked three days earlier. Unfinished work carries forward; only
 * finished work is filed by day.
 *
 * 🔴 `tripDropId: null` IS WHAT BOUNDS THIS ARM, and it is the whole reason the
 * arm is safe. Without it the predicate is "every pick_checked bill ever
 * finished" — 2,604 rows against a board showing 44 on 2026-09-10
 * (code-discovery-2026-09-10-noslot-backlog.md §A). With it, the arm is exactly
 * the not-on-a-truck pile, which is small and self-emptying: a bill leaves the
 * moment it gets a trip sticker. (Since Phase 5 commit 2 the term is
 * HAS_ROW_OFF_TRIP_WHERE — "an invoice on no trip" = `tripDropId: null` OR the
 * v27.69 orders."partlyOnTrip" flag; its first branch is still
 * this `tripDropId: null`, see the arm body.)
 *
 * 🔴 `dispatchStatus: 'dispatch'` IS PINNED, NOT LOOSENED. That term is the
 * difference between 44 rows and 2,604 and it stays exactly as the other two
 * arms carry it. A HELD bill is therefore NOT here, deliberately — hold is
 * genuine working state (owner ruling 2026-09-10), a held bill belongs on the
 * Hold tab, and 3 of the 82 in the pile are held.
 *
 * ⚠ A COMPLETE SET OF TERMS, like its two siblings. That is what makes the union
 * in `floorBoardWhere` safe: no arm can be widened by another, because none of
 * them relies on a term the others supply.
 *
 * ⚠ IT OVERLAPS ARM 1 ON PURPOSE, and that costs nothing. A bill checked TODAY
 * with no truck matches both this and `floorLiveBaseWhere`'s checked branch; an
 * `OR` returns it once. Writing this arm to exclude today would be a second
 * date fence to keep in step with the first, for no gain.
 */
export function floorCarriedPoolWhere(): Prisma.ordersWhereInput {
  return {
    dispatchStatus: "dispatch",
    workflowStage: PICK_CHECKED,
    isRemoved: false,
    // "HAS AN INVOICE ON NO TRIP" (Phase 5 commit 2, 2026-10-15) — was
    // `tripDropId: null` ("the whole OBD is on no trip"). From Phase 5 one
    // invoice of a split OBD can ride while the others still need a truck;
    // those must stay in the pool. The term is `tripDropId IS NULL OR
    // "partlyOnTrip"` (v27.69) — both columns on orders, both derived and
    // written only by lib/order-invoices/trip-link.ts; no order_invoices read,
    // the plan stays the old one. Still bounded: an OBD leaves the moment its
    // LAST invoice gets a trip sticker.
    ...HAS_ROW_OFF_TRIP_WHERE,
  };
}

/**
 * BILLS ON A LIVE TRIP — checked whenever, still on a truck that has not gone
 * (2026-09-13).
 *
 * 🔴 WHY A FOURTH ARM WAS NEEDED. A bill checked on an EARLIER day that is now
 * ON a trip matched nothing at all: arm 1's checked branch fences on today, arm
 * 2 wants no dispatch decision at all, and arm 3 requires `tripDropId: null` —
 * which is precisely what a bill on a trip is not. So it was absent from the
 * board's row set, and the trip desk, which looks each stop's bills up IN that
 * row set, found none and printed "N bills finished — off today's live board":
 * a sentence asserting a fact the code had never established. Live case,
 * 2026-09-12: trip L-260912-01 stop 1 (OBD 9109437142, checked 2026-09-11) drew
 * that line while stops 2 and 3, checked that morning, drew their rows.
 *
 * ⚠ THIS GAP IS OLDER THAN THE CARRIED POOL AND 36a39ba7 DID NOT CAUSE IT.
 * Rebuilding the pre-36a39ba7 two-arm board shows the same bill missing. That
 * commit closed the NOT-on-a-trip half of this one class and left this half
 * standing, which is the only reason it reads as a regression.
 *
 * 🔴 `tripDropId: { not: null }` IS REDUNDANT AND LOAD-BEARING. DO NOT DELETE
 * IT. A row whose FK is null has no `tripDrop`, so the relation filter below
 * already implies the term and it changes not one row — measured, both forms
 * return the same 142 rows with zero on either side. What it changes is the
 * PLAN. Every other arm is driven by `workflowStage`, so Postgres covers the
 * whole OR with a bitmap union over `orders_workflowStage_idx`. This arm has no
 * stage term (deliberately — see below), so with no indexed column of its own
 * the planner abandons the union and sequentially scans `orders`:
 *
 *     relation filter alone           Seq Scan on orders, 12,020 rows  23.72 ms
 *     + tripDropId: { not: null }     BitmapOr preserved                2.33 ms
 *
 * The redundant term hands it `orders_tripDropId_idx` and the bitmap union
 * survives. It looks pointless. It is worth 21 ms on every board load and on
 * every 15s marker probe, which share this predicate.
 *
 * ⚠ NO `workflowStage` TERM, ON PURPOSE. Fencing this arm on stage restores the
 * plan just as well (2.33 ms, identical rows today) and was rejected on
 * meaning, not on cost: trip membership is not gated by stage — a trip can
 * legitimately hold a bill at `pending_support` or `dispatched`, as
 * trip-band.tsx's own header says — so a stage list would rebuild the exact
 * class of hole this arm exists to close, and the next bill to fall through it
 * would arrive looking like a brand-new bug.
 *
 * ⚠ A COMPLETE SET OF TERMS, like its three siblings — that is what makes the
 * union in `floorBoardWhere` safe. `dispatchStatus: "dispatch"` is PINNED
 * exactly as arms 1 and 3 carry it and is NOT loosened; dropping that term is
 * the documented way to put every finished bill ever onto a 40-row board. It
 * costs nothing today (every bill on a live trip carries `dispatch` — measured,
 * the unpinned variant returns the identical 142 rows); it is what keeps that
 * true tomorrow.
 *
 * 🔴 WHICH TRIPS COUNT IS NOT DECIDED HERE, AND THAT IS THE POINT.
 * `liveTripsOnDeskWhere` (lib/trips/live-trips.ts) owns it, and
 * `getTripsForDate` — the feed behind the rail — derives from the SAME module.
 * Neither carries a copy.
 *
 * This arm shipped for one day with its own spelling, `tripDate >= today`,
 * while the rail's feed said "dated today OR an open draft of any age". That
 * gap WAS this bug in its second form: on the morning of 2026-09-13 every trip
 * on the rail was a draft carried from 2026-09-12 — 22 trips, 105 bills — so
 * the arm matched NONE of them and 86 of 88 stops came up empty. The same
 * comparison made a day earlier could not see it, because every trip that day
 * was dated that day and the two spellings happened to agree. Hand-syncing two
 * rules is how you get a bug that is invisible on the day you check it.
 *
 * ⚠ A CARRIED DRAFT HAS NO DATE FLOOR, and that is a characteristic rather than
 * a hole. An open draft is on the rail where somebody can see it, and confirming
 * or cancelling it removes it; it is bounded by attention, exactly as the
 * carried pool in `floorCarriedPoolWhere` is. A guard by date would instead hide
 * the bills of a draft the planner can still act on, which is the failure this
 * whole arm exists to stop.
 *
 * `todayDateOnly` is passed in (UTC-midnight, the `@db.Date` shape that
 * `trips.tripDate` is stored in) so this stays pure and clock-free, the same
 * contract `floorLiveBaseWhere` keeps.
 */
/**
 * A PAST DAY'S TRIPS, BY TRIP (slice 10, 2026-09-15) — every bill on a trip
 * dated `dayDateOnly`, whatever day it was checked, promised or picked.
 *
 * 🔴 WHY HISTORY NEEDS IT. History's own arms pick bills by DAY: promised for D,
 * or checked on D. A bill on D's trip that was checked on D-1 matched neither,
 * so it was absent from the history payload, and its stop — which looks its
 * bills up in that payload — printed "not on today's board". The message was
 * wrong because the DATA was wrong (owner): a trip's bills are its bills
 * whatever day they were checked. So the History board unions this in, and
 * every stop on a History trip finds its rows.
 *
 * ⚠ A COMPLETE SET OF TERMS, NO STAGE AND NO dispatchStatus PIN, deliberately —
 * the same reasoning `floorTripBillsWhere` above gives for its own arm: trip
 * membership is not gated by stage, and a HELD bill on a trip is still on that
 * trip. It cannot flood the day: it is bounded by trips dated D, and a cancelled
 * trip holds no bills (cancel detaches them) and is excluded by name anyway.
 *
 * ⚠ HISTORY ONLY. The live board's trip arm is `floorTripBillsWhere`; this one
 * never reaches the marker, which is live-only (FLOOR §5).
 *
 * `tripDropId: { not: null }` is kept for the same query-plan reason as in
 * `floorTripBillsWhere`: it hands Postgres `orders_tripDropId_idx`.
 */
export function floorHistoryTripBillsWhere(dayDateOnly: Date): Prisma.ordersWhereInput {
  return {
    isRemoved: false,
    // "On ANY trip" — exact on orders while trip-link.ts is the only writer, and
    // it is the index term (see above).
    tripDropId: { not: null },
    // "On a trip dated D" — THROUGH THE INVOICE ROWS (v27.66 readers B): from
    // Phase 5 one OBD's rows can sit on different trips, and orders."tripDropId"
    // names only the lowest-seq row's. History only — not in the marker.
    ...onTripsWhere({ tripDate: dayDateOnly, status: { not: "cancelled" } }),
  };
}

export function floorTripBillsWhere(todayDateOnly: Date): Prisma.ordersWhereInput {
  return {
    dispatchStatus: "dispatch",
    isRemoved: false,
    // Redundant by meaning, load-bearing by plan. Read the header before touching.
    tripDropId: { not: null },
    // The shared rule, never a local spelling of it.
    //
    // ANY INVOICE OF THE OBD ON A LIVE TRIP (Phase 5 commit 2, 2026-10-15),
    // in two branches that together are exact:
    //   1. the OLD term — the derived stop (the LOWEST-seq row that has one,
    //      lib/order-invoices/trip-link.ts) is on a live trip. Every unsplit
    //      OBD, and every split one whose live-trip invoice is that row.
    //   2. a SPLIT-ONLY row branch — some row with seq > 1 on a live trip. Any
    //      live-trip row that is not the lowest-seq one with a stop has seq > 1,
    //      so 1 ∪ 2 = "some row on a live trip".
    // 🔴 WHY NOT onTripsWhere ALONE: measured 2026-10-15 on the Floor marker it
    // merge-joined every order_invoices row (60 ms vs 34 ms, lost
    // orders_tripDropId_idx). Branch 2's seq > 1 filter rides
    // order_invoices_tripDropId_idx as a bitmap (~1 ms). Keep both branches.
    // The `tripDropId: { not: null }` above stays: exact by meaning (some row
    // on a stop ⇔ the derived stop is non-null) and the index term.
    OR: [
      { tripDrop: { trip: liveTripsOnDeskWhere(todayDateOnly) } },
      { invoices: { some: { seq: { gt: 1 }, tripDropId: { not: null }, tripDrop: { trip: liveTripsOnDeskWhere(todayDateOnly) } } } },
    ],
  };
}

// RAIL_SUGGESTIONS_ENABLED WAS HERE AND WENT WITH THE RAIL (2026-09-13). It was
// the kill switch for the render-time slot suggestion on a rail card, and there
// are no rail cards. `lib/floor/suggest.ts` is left in place, unimported and
// unchanged (CORE §3 — nothing is deleted): the slot-suggestion RULE it holds is
// worth keeping if a future surface asks the same question, and it is pure, so
// it costs nothing sitting there. CLAUDE_FLOOR §8 documents the layer as LIVE
// and is now out of date on that point.

// Rule 2 — the oil-paint (10K warehouse) bundler, a TRIAL. The single kill
// switch for its own feature, and the last one of this shape left in the file.
//
// FALSE REMOVES RULE 2 COMPLETELY. No catalog fetch happens (the extra await
// below is inside the branch, so the flag costs a query, not just an if), and
// `oilSkus` ships as an EMPTY ARRAY — which yields zero groups from
// buildOilGroups by construction, since no bill can reach a 50% oil share
// against an empty set. The FIELD still exists on FloorBoardResult either way,
// so no caller's type changes with the flag and no branch is needed downstream.
//
// Rule 1 (buildPickGroups) is untouched by this in both directions: it never
// sees the oil data, runs FIRST over the whole waiting pool, and always wins a
// contested bill. Flipping this line cannot change a single Rule 1 group.
//
// ⚠ The reason a kill switch is warranted here and not for Rule 1: Rule 2's
// bundles are deterministic per load but NOT stable across loads — the full
// argument is above buildOilGroups in lib/picking/grouping.ts. Read it before
// deciding this flag's fate.
const RULE2_ENABLED = true;

// Shared dealer projection — route/area/delivery-type/key-customer all come
// from the effective dealer's AREA (design §D3 / matches lib/picking/queue.ts).
// The AREA half, on its own since step 7A (2026-10-20): a typed ship-to's
// picked area (orders.shipToAreaId) is read with the SAME select, so a typed
// bill's route / bay / type / area come out in exactly the dealer's shape.
const FLOOR_AREA_SELECT = {
  name: true,
  // `bayNumber` rides the relation already being selected (2026-08-21) — no
  // new query, no new join. FloorBoardRow extends PickingQueueRow, which now
  // carries the field, so it has to be fetched here too.
  // `id` added 2026-09-19 for the By route cards (FloorBoardRow.routeId).
  primaryRoute: { select: { id: true, name: true, bayNumber: true } },
  deliveryType: { select: { name: true } },
} as const;
type FloorArea = Prisma.area_masterGetPayload<{ select: typeof FLOOR_AREA_SELECT }>;

export const FLOOR_DEALER_SELECT = {
  id: true,
  customerName: true,
  isKeyCustomer: true,
  area: { select: FLOOR_AREA_SELECT },
} as const;
type FloorDealer = Prisma.delivery_point_masterGetPayload<{ select: typeof FLOOR_DEALER_SELECT }>;

/**
 * TYPED SHIP-TO areas (v27.73, step 7A) — ONE batched read of the picked areas
 * of the typed bills in `orders`, and NO read when none is typed (the normal
 * case). Never an include: that would cost every board load up to three extra
 * statements for a column almost always null.
 */
async function typedAreasById(
  orders: Array<{ shipToText: string | null; shipToAreaId: number | null }>,
): Promise<Map<number, FloorArea>> {
  const ids = Array.from(
    new Set(orders.filter((o) => isTypedShipTo(o) && o.shipToAreaId !== null).map((o) => o.shipToAreaId as number)),
  );
  if (ids.length === 0) return new Map();
  const rows = await prisma.area_master.findMany({ where: { id: { in: ids } }, select: { id: true, ...FLOOR_AREA_SELECT } });
  return new Map(rows.map(({ id, ...a }) => [id, a]));
}

/**
 * Where one Floor bill goes — the board, Hold and Cancelled all ask THIS
 * (lib/ship-to/effective.ts holds the rules):
 *   dealer       the effective dealer (redirect ?? customer) — key customer,
 *                dealerInMaster; for a typed bill that is the bill-to dealer
 *   area         the typed area when typed, else the dealer's → route / bay /
 *                type / scope (routing follows the typed area — owner, 2026-10-20)
 *   dealerName   the typed text ("As per challan" included) or the dealer —
 *                the row / block TITLE, so a typed bill draws exactly like a
 *                dealer redirect (ShipToBlockHeader, owner check 2026-10-20)
 *   isShipToOverride   dealer id OR typed text — never the bare flag
 *   shipToOverrideName the redirect target's name, or the typed text — the
 *                "{dealer} → {target}" line
 *
 * PER-PART SHIP-TO (v27.81, plan §D.1): the SAME function builds a PART of a
 * split OBD — pass the part's own columns (null / omitted = the OBD's, rule 1)
 * and the master rows of the parts' own dealers. It reads the four ship-to
 * columns ONLY through effectiveShipTo, so an inheriting part (every part
 * today) gets exactly the OBD row's values. A part's own dealer redirect names
 * that dealer; a reset (FALSE) or a typed part falls back to the bill's own
 * customer as the dealer, exactly as an OBD with no redirect does.
 */
function floorShipTo(
  order: {
    shipToOverride?: boolean | null;
    shipToText: string | null;
    shipToAreaId: number | null;
    shipToOverrideCustomerId: number | null;
    shipToCustomerName: string | null;
    customer: FloorDealer | null;
    shipToOverrideCustomer: FloorDealer | null;
  },
  typedAreas: Map<number, FloorArea>,
  part: PartShipToCols | null = null,
  partDealers: ReadonlyMap<number, FloorDealer> = new Map(),
) {
  const eff = effectiveShipTo(
    {
      shipToOverride: order.shipToOverride ?? null,
      shipToOverrideCustomerId: order.shipToOverrideCustomerId,
      shipToText: order.shipToText,
      shipToAreaId: order.shipToAreaId,
    },
    part,
  );
  // The redirect target's master row: the OBD's relation while inheriting,
  // else the part's own dealer (none for a reset or a typed part).
  const target = !eff.own
    ? order.shipToOverrideCustomer
    : eff.shipToOverrideCustomerId !== null
      ? (partDealers.get(eff.shipToOverrideCustomerId) ?? null)
      : null;
  const dealer = target ?? order.customer;
  const typed = isTypedShipTo(eff);
  const area = effectiveArea(
    eff,
    eff.shipToAreaId !== null ? (typedAreas.get(eff.shipToAreaId) ?? null) : null,
    dealer?.area ?? null,
  );
  return {
    own: eff.own,
    dealer,
    area,
    deliveryType: area?.deliveryType?.name ?? null,
    dealerName: deskShipToName(eff, { effectiveDealer: dealer?.customerName, sap: order.shipToCustomerName }),
    isShipToOverride: isRedirected(eff),
    shipToOverrideName: typed ? (eff.shipToText as string) : (target?.customerName ?? null),
  };
}

/** The order facts floorShipTo and the part's stop key read. */
type FloorShipOrder = Parameters<typeof floorShipTo>[0] & {
  id: number;
  customerId: number | null;
  shipToCustomerId: string;
};

/**
 * PER-PART SHIP-TO (v27.81, plan §D.1) — the split OBDs' invoice rows with
 * each row's InvoiceShipTo, built by floorShipTo over the row's own columns.
 * Reads: ONE for the rows with their OWN ship-to (loadOwnPartShipTos; none
 * when no OBD is split); then, only when a part has one, its dealers' master
 * rows and any typed area not already loaded. With every part inheriting —
 * all live data — the first read returns nothing and every row gets the OBD
 * row's own values (own = false). SELECT-only, sequential.
 */
async function withPartShipTo(
  orders: readonly FloorShipOrder[],
  facts: ReadonlyMap<number, InvoiceRowFacts[]>,
  typedAreas: Map<number, FloorArea>,
): Promise<Map<number, FloorInvoiceRow[]>> {
  const out = new Map<number, FloorInvoiceRow[]>();
  if (facts.size === 0) return out;
  const own = await loadOwnPartShipTos(Array.from(facts.keys()));
  const ownCols = Array.from(own.values());
  const dealerIds = Array.from(
    new Set(ownCols.map((p) => p.shipToOverrideCustomerId).filter((id): id is number => id !== null)),
  );
  const partDealers = new Map<number, FloorDealer>(
    dealerIds.length > 0
      ? (
          await prisma.delivery_point_master.findMany({ where: { id: { in: dealerIds } }, select: FLOOR_DEALER_SELECT })
        ).map((d) => [d.id, d] as [number, FloorDealer])
      : [],
  );
  const areaIds = Array.from(
    new Set(
      ownCols
        .filter((p) => isTypedShipTo(p) && p.shipToAreaId !== null && !typedAreas.has(p.shipToAreaId))
        .map((p) => p.shipToAreaId as number),
    ),
  );
  const areas = new Map(typedAreas);
  if (areaIds.length > 0) {
    for (const { id, ...a } of await prisma.area_master.findMany({ where: { id: { in: areaIds } }, select: { id: true, ...FLOOR_AREA_SELECT } })) {
      areas.set(id, a);
    }
  }
  const byId = new Map(orders.map((o) => [o.id, o]));
  facts.forEach((rows, orderId) => {
    const order = byId.get(orderId);
    if (!order) return;
    out.set(
      orderId,
      rows.map((r) => {
        return { ...r, shipTo: floorInvoiceShipTo(order, areas, own.get(r.id) ?? null, partDealers) };
      }),
    );
  });
  return out;
}

/** One invoice row's InvoiceShipTo — floorShipTo over the part's own columns
 *  (null = inherits), plus the part's stop key. Exported for the read-only
 *  dry run; withPartShipTo above is its one caller in the app. */
export function floorInvoiceShipTo(
  order: FloorShipOrder,
  typedAreas: Map<number, FloorArea>,
  part: PartShipToCols | null,
  partDealers: ReadonlyMap<number, FloorDealer>,
): InvoiceShipTo {
  const s = floorShipTo(order, typedAreas, part, partDealers);
  return {
    own: s.own,
    dealerName: s.dealerName,
    isShipToOverride: s.isShipToOverride,
    shipToOverrideName: s.shipToOverrideName,
    area: s.area?.name ?? null,
    deliveryType: s.deliveryType,
    stopKey: computeDropKey(effectiveDropInput(order, part)),
  };
}

/** Rule 6 — { shopCount } when an OBD's parts go to 2+ shops (distinct part
 *  stop keys), else nothing, so every payload today keeps its exact keys. */
function shopCountField(rows: readonly FloorInvoiceRow[] | undefined): { shopCount?: number } {
  const n = new Set((rows ?? []).map((r) => r.shipTo.stopKey)).size;
  return n > 1 ? { shopCount: n } : {};
}

// ── Date helpers (IST, UTC-midnight anchored — same basis as picking/queue) ──

// Exported 2026-10-01 for the Tint Manager's marker (Base arm, floorBoardWhere
// needs today in the trips.tripDate @db.Date shape). Body unchanged.
export function getISTTodayDateOnly(): Date {
  const istNow = new Date(Date.now() + IST_OFFSET_MS);
  return new Date(Date.UTC(istNow.getUTCFullYear(), istNow.getUTCMonth(), istNow.getUTCDate()));
}

const DATE_STR_RE = /^\d{4}-\d{2}-\d{2}$/;

/** Parse "YYYY-MM-DD" to a UTC-midnight Date (the @db.Date shape). Throws on a
 *  malformed or impossible calendar date so the route can surface a 400 rather
 *  than silently answer for the wrong day (mirrors picking's resolveTargetDate). */
export function parseFloorDate(dateStr: string): Date {
  if (!DATE_STR_RE.test(dateStr)) throw new Error(`Invalid date "${dateStr}" — expected YYYY-MM-DD`);
  const [y, m, d] = dateStr.split("-").map(Number);
  const dateOnly = new Date(Date.UTC(y, m - 1, d));
  if (dateOnly.toISOString().slice(0, 10) !== dateStr) throw new Error(`Invalid calendar date "${dateStr}"`);
  return dateOnly;
}



// `inScope` MOVED to lib/floor/scope.ts (2026-08-09) — same function, byte for
// byte. It now has a second consumer: the client board re-derives each scope's
// view from one unscoped fetch instead of refetching per chip click, and a
// second copy of this predicate is exactly the drift that would break it. The
// server's use below is unchanged; every route still honours `?scope=`.

// ── Floor LIVE where — shared by the board and the live-sync marker ──────────
// ONE encoding of "what is on the floor right now", so the marker
// (app/api/floor/marker) can never watch a different set than getFloorBoard's
// live branch renders — the exact drift the Picking §10 landmine warns about.
// Delivery-type scope is applied CLIENT-side (getFloorBoard filters in JS), so
// it is deliberately absent here: the marker watches all scopes, a superset of
// any single scope (safe direction — marker ⊇ queue).

/** The status/stage predicate for the live floor board (no hide, no scope).
 *  Two arms:
 *   1. everything still OPEN (pending_picking / pick_assigned / pick_done),
 *      ANY dispatch date — the carry-over arm (design §4.2). Unchanged.
 *   2. everything the floor CHECKED TODAY, whatever day it was due — fenced on
 *      `pick_assignments.checkedAt` within today's IST range, NOT on
 *      `dispatchTargetDate`. Keying the checked arm on the promise day made a
 *      carried-over bill (due earlier, checked today) fail BOTH arms and vanish
 *      at the instant of completion. A bill must never disappear when finished.
 *  `todayRange` is passed in (getISTDayRange, lib/dates) so this stays pure. */
export function floorLiveBaseWhere(todayRange: { start: Date; end: Date }): Prisma.ordersWhereInput {
  return {
    dispatchStatus: "dispatch",
    isRemoved: false,
    OR: [
      { workflowStage: { in: PICKING_OPEN_STAGES } },
      // Checked today — OR Direct Loaded today (v27.52): a Direct Loaded bill
      // has no pick_assignments row, so its "finished today" fact is
      // orders.directLoadedAt, same IST window. Mirrors lib/picking/queue.ts.
      {
        workflowStage: PICK_CHECKED,
        OR: [
          { pickAssignment: { checkedAt: { gte: todayRange.start, lt: todayRange.end } } },
          { directLoadedAt: { gte: todayRange.start, lt: todayRange.end } },
        ],
      },
    ],
  };
}

/**
 * THE BOARD'S FULL PREDICATE (2026-09-10) — the live set OR the un-slotted set.
 *
 * 🔴 A DELIBERATE UNION OF TWO NAMED PREDICATES, NEVER A REMOVED TERM.
 * The obvious way to put un-slotted bills on the board is to drop
 * `dispatchStatus: 'dispatch'` from `floorLiveBaseWhere`. That is WRONG and it
 * was measured: it admits every `pick_checked` bill ever finished, because the
 * only thing keeping those off the board is the second arm's checked-today
 * fence. On 2026-09-10 that was **2,545 finished bills onto a board showing 40**
 * (code-discovery-2026-09-10-noslot-backlog.md §A). Sixty times the real
 * content, all of it work that is done.
 *
 * The union cannot do that: each arm carries its own complete set of terms, so
 * neither can be widened by the other. Arm 1 is byte-identical to what shipped;
 * arm 2 is the rail's own predicate; arm 3 is the carried-forward pool.
 *
 * ── THIRD ARM ADDED 2026-09-11 ────────────────────────────────────────────
 * `floorCarriedPoolWhere` — checked, no truck, any check date. Read its own
 * header for why it is bounded and why `dispatchStatus` is still pinned. It was
 * added the SAME way arm 2 was: a new named function unioned in, never a term
 * taken out of an existing one. That is the standing rule this comment exists to
 * enforce, and following it twice is what keeps it true.
 *
 * ── FOURTH ARM ADDED 2026-09-13 ───────────────────────────────────────────
 * `floorTripBillsWhere` — on a live trip, checked whenever. Arm 3 covers the
 * bills NOT on a truck; this one covers the bills that ARE, which fell between
 * every arm and left the trip desk printing a claim it could not support. Added
 * the same way again: a new named function unioned in, `dispatchStatus` pinned
 * exactly as its siblings pin it, not one term removed from anything. Three for
 * three. Read that function's header before editing it — one of its terms is
 * redundant by meaning and load-bearing by query plan, and deleting it as dead
 * weight turns this whole OR into a sequential scan.
 *
 * 🔴 THE MARKER USES THIS TOO (getFloorLiveMarkerWhere below), and that is why
 * widening happens HERE and nowhere else. Board and marker share one predicate
 * on purpose — let them drift and the board silently stops refreshing when an
 * invisible row changes (FLOOR §5, and the PICKING §10 landmine it comes from).
 * Adding an arm to this function widens both in the same edit, by construction;
 * there is no second place to remember.
 */
export function floorBoardWhere(
  todayRange: { start: Date; end: Date },
  // The same day as `todayRange`, in the UTC-midnight `@db.Date` shape that
  // `trips.tripDate` is stored in. Passed in beside the range rather than
  // derived here so this function stays pure and clock-free, and so both
  // callers below are visibly handing it ONE day.
  todayDateOnly: Date,
): Prisma.ordersWhereInput {
  return {
    OR: [
      floorLiveBaseWhere(todayRange),
      floorUnslottedWhere(),
      floorCarriedPoolWhere(),
      floorTripBillsWhere(todayDateOnly),
    ],
  };
}

/** The full live WHERE (base AND the admin hide-exclusion) — what the marker
 *  aggregates over. Uses getISTDayRange() (today), the SAME helper the board
 *  passes, so the two predicates can never drift. Sequential await, never
 *  $transaction (CORE §3). */
export async function getFloorLiveMarkerWhere(): Promise<Prisma.ordersWhereInput> {
  const hide = await getHideExclusion();
  // 🔴 THE SAME UNION THE BOARD RENDERS. Was floorLiveBaseWhere alone until
  // 2026-09-10; widening the board without widening this would have left the
  // marker blind to every un-slotted bill — a new one would arrive and no
  // screen would refresh, which is exactly the failure FLOOR §5 pairs these
  // two functions to prevent.
  // Both arguments are TODAY, read from the one clock a line apart, exactly as
  // getFloorBoard's live branch reads them. Widening happens inside
  // floorBoardWhere, so the marker gained the fourth arm in the same edit the
  // board did and there is still no second place to remember.
  return { AND: [floorBoardWhere(getISTDayRange(), getISTTodayDateOnly()), hide] };
}

// ── Shared per-obd lookups ───────────────────────────────────────────────────

/** Bill-to dealer name per OBD, from import_raw_summary (latest row wins). Used
 *  for the "billed to {dealer}" sub-line on site bills (design §7.5 / §6.2).
 *
 *  ⚠ NOW EXPORTED (2026-09-18) — it was module-private while Floor was its only
 *  caller, though the note at the end of the rail section already claimed it was
 *  exported. `lib/picking/tint-workload.ts` shows the same "billed to {dealer}"
 *  line on the Tinting section's bills, and one mechanical read of the same
 *  column beats a second copy of it. The body is untouched. */
export async function billToByObd(obdNumbers: string[]): Promise<Map<string, string | null>> {
  const map = new Map<string, string | null>();
  if (obdNumbers.length === 0) return map;
  const rows = await prisma.import_raw_summary.findMany({
    where: { obdNumber: { in: obdNumbers } },
    select: { obdNumber: true, billToCustomerName: true },
    orderBy: { createdAt: "desc" },
  });
  for (const r of rows) {
    if (!map.has(r.obdNumber)) map.set(r.obdNumber, r.billToCustomerName);
  }
  return map;
}

/**
 * ONE FLOOR ROW PER INVOICE — the DATA (Add invoices Phase 4 commit 1,
 * 2026-10-13; replaced getAddedInvoiceNos, Phase 2's "+n" read). orderId → the
 * OBD's invoice rows (lib/floor/invoice-rows.ts FloorInvoiceRow: number, date,
 * tins, litres, kg + exact flag, stale), for SPLIT OBDs only — an unsplit OBD is
 * absent and its board row carries [].
 *
 * THE extra read is ONE findMany keyed `orderId IN (board ids)` AND seq > 1
 * (order_invoices_orderId_seq_key, index-only) — the same read the "+n" chip
 * made. Only when it finds a split OBD do two more follow, both keyed on those
 * few OBDs: their rows with lines, and their ACTIVE raw lines (litres, line kg),
 * then SAP's learned kg per tin for those lines' SKUs (kg rule 2,
 * lib/order-invoices/kg-per-unit.ts).
 * No predicate term anywhere — floorBoardWhere and getFloorLiveMarkerWhere are
 * untouched (FLOOR §3/§5/§10). SELECT-only.
 *
 * `kgByOrder` = each OBD's header kg (the board row's own weightKg source).
 */
export async function getBoardInvoiceRows(
  orders: Array<{ id: number; obdNumber: string }>,
  kgByOrder: ReadonlyMap<number, number | null>,
): Promise<Map<number, InvoiceRowFacts[]>> {
  // v27.81: FACTS only — getFloorBoard adds each row's ship-to (withPartShipTo).
  // Phase 5 commit 1 (2026-10-13): the read moved to lib/order-invoices/
  // invoice-load.ts so the board and every trip total share it; each row now
  // also carries its own trip stop.
  return loadSplitInvoiceRows(orders, kgByOrder);
}

/**
 * How many SAP invoices each OBD carries — order_invoices rows; 1 (absent from
 * the map) = unsplit. For the On hold and Cancel & CI tabs, where a split OBD
 * stays ONE row and says "n invoices" (Add invoices Phase 4). ONE groupBy keyed
 * `orderId IN (…)` AND seq > 1 (order_invoices_orderId_seq_key), skipped when
 * the list is empty. SELECT-only.
 *
 * SPLIT LOAD (2026-10-24): counts SAP PAPERS — a 'load' row is a truck part of
 * a paper that is already counted, so it is left out. A bill split only by
 * load is 1 here (absent), like an unsplit one; no other count moves.
 */
export async function getInvoiceCounts(orderIds: number[]): Promise<Map<number, number>> {
  const map = new Map<number, number>();
  if (orderIds.length === 0) return map;
  const groups = await prisma.order_invoices.groupBy({
    by: ["orderId"],
    where: { orderId: { in: orderIds }, seq: { gt: 1 }, source: { not: INVOICE_SOURCE.LOAD } },
    _count: { _all: true },
  });
  for (const g of groups) map.set(g.orderId, g._count._all + 1);
  return map;
}

/**
 * EVERY bill on each of these invoices, with its place NOW (2026-10-08) —
 * lib/floor/invoice-pairs.ts. THE ONE READ for invoice partners, shared by the
 * full board (getFloorBoard) and the live feed's by-id patch (lib/floor/rows.ts),
 * so a patched row and a full load can never disagree.
 *
 * ONE findMany keyed `invoiceNo IN (…)` (orders_invoiceNo_idx), skipped when
 * the list is empty. REMOVED bills are read (place "removed"); HIDDEN ones are
 * not — `hide` is AND-ed on, as every Floor read does.
 *
 * Every asked-for invoice gets a key, [] when nothing visible is left on it, so
 * a caller spreading the answer to other rows clears a stale list rather than
 * skipping it. Groups INCLUDE every bill — callers drop self (`partnersOf`).
 * SELECT-only.
 */
export async function getInvoicePartnerMap(
  invoiceNos: Array<string | null>,
  hide: Prisma.ordersWhereInput,
): Promise<Map<string, InvoicePartner[]>> {
  const wanted = Array.from(new Set(invoiceNos.filter((n): n is string => n !== null)));
  if (wanted.length === 0) return new Map();
  const rows = await prisma.orders.findMany({
    where: { AND: [{ invoiceNo: { in: wanted } }, hide] },
    select: { id: true, obdNumber: true, invoiceNo: true, workflowStage: true, dispatchStatus: true, isRemoved: true },
  });
  const map = buildPartnerMap(rows);
  for (const inv of wanted) if (!map.has(inv)) map.set(inv, []);
  return map;
}

/**
 * FLOOR'S SAME-SO ANSWER (2026-10-08, owner) — Picking's flagged groups
 * (getDuplicateGroups, lib/picking/duplicate-so.ts, UNCHANGED and still the
 * owner of the twin rule) MINUS every SO whose twins are all ONE invoice's OBDs.
 *
 * WHY. SAP splits one SO into two OBDs and bills both on one invoice; each is
 * then the other's "twin", and Floor wore the Same-SO tag on 17 of the 21 live
 * invoice pairs. The pair is drawn together now, so that tag says nothing.
 *
 * WHY PER SO IS EXACT. The owner rule is per ROW: "hide the flag when EVERY
 * other OBD sharing its SO is also an invoice partner". That holds for a row
 * iff every twin carries the row's own (non-null) invoiceNo — i.e. iff ALL the
 * SO's twins carry ONE invoice number. That is a fact about the SO, so it rides
 * the existing per-SO `hasDuplicateSo` / soFlags path (lib/floor/rows.ts →
 * applySoFlags) with no new field and no new live-feed step. A twin with no
 * invoice, or on a different invoice, keeps the flag on every row of the SO.
 *
 * Picking's red flag and the Tint Manager Base feed are untouched: they call
 * getDuplicateSoNumbers directly. One extra bounded read (the flagged groups'
 * ids only), skipped when nothing is flagged. SELECT-only.
 */
export async function getFloorDuplicateSoNumbers(soNumbers: (string | null)[]): Promise<Set<string>> {
  const groups = await getDuplicateGroups(soNumbers);
  if (groups.size === 0) return new Set();
  const ids = Array.from(new Set(Array.from(groups.values()).flat()));
  const twins = await prisma.orders.findMany({ where: { id: { in: ids } }, select: { id: true, invoiceNo: true } });
  const invoiceById = new Map(twins.map((t) => [t.id, t.invoiceNo] as const));
  const out = new Set<string>();
  groups.forEach((twinIds, so) => {
    const invoices = new Set(twinIds.map((id) => invoiceById.get(id) ?? null));
    const oneInvoice = invoices.size === 1 && !invoices.has(null);
    if (!oneInvoice) out.add(so);
  });
  return out;
}

export interface FloorSalesOfficer {
  /** As SHOWN: the master's "displayName" (else its name) when the person is
   *  known; else the free text as today (displaySoName), or "Telecaller". */
  name: string;
  source: FloorSalesOfficerSource;
  /** The master's phone when the person is known (any source); a matched
   *  ship-to contact keeps its own phone first. Null otherwise. */
  phone: string | null;
  /** sales_officer_master.id when the person is known (master arm or an alias
   *  match); null for unmatched free text and the Telecaller label. */
  salesOfficerId: number | null;
  /** The text the name came from — the mail order's soName, the master's full
   *  name, or the contact's name. SEARCH ONLY: matched beside `name`, never shown. */
  rawName: string | null;
}

/** Divisions whose SO comes from CUSTOMER MASTER — the person the delivery
 *  challan prints. Every other bill takes its mail order's SO. */
const MASTER_SO_DIVISIONS = new Set(["74", "77"]);

/**
 * WHOSE BILL IT IS — the Sales Officer per order (2026-10-06, owner rules),
 * keyed by `orders.id`. Chosen BY DIVISION (`divisionOf`, off `orders.smu`):
 *
 *   74 Decorative Projects / 77 Retail Offtake → CUSTOMER MASTER: the
 *     challan's cascade, in the challan's arm order (Floor's copy,
 *     floorSoCascade in ./sales-officer), on the SHIP-TO point,
 *     `shipToOverrideCustomerId ?? customerId` — the redirect wins, exactly as
 *     the challan resolves it.
 *   every other bill → the MAIL ORDER: `orders.soNumber = mo_orders.soNumber`,
 *     newest `createdAt` wins (the rule applyMailOrderEnrichment uses); a
 *     depot mailbox reads "Telecaller".
 *
 * SHORT NAMES (2026-10-10). A known person shows the master's "displayName"
 * (else its full name) and the master's phone: a master arm directly, and a
 * free-text name (the mail order's soName, an arm-c contact) when the alias
 * dictionary matches it (lib/sales-officer/resolve.ts). An unmatched name is
 * shown as before, through displaySoName. 🔴 The delivery challan does NOT
 * take short names (owner) — it keeps its own cascade and full name.
 *
 * At most THREE reads, each keyed `IN (…)`/`unnest` and skipped when its list
 * is empty — mo_orders, delivery_point_master, then ONE alias-resolver call
 * over every free-text name. The same post-fetch shape as billToByObd above. SELECT-only, no predicate
 * term, no `orders.update`, so the board and the live marker stay on the one
 * shared `floorBoardWhere` (FLOOR §3/§5/§10). The mo_orders read is served by
 * `mo_orders_soNumber_idx` (Schema v27.59); before that index it scanned the
 * whole table on every board load.
 *
 * ⚠ An SO change (a re-punched mail order, a master edit) does not bump
 * `orders.updatedAt`, so the 15s marker does not see it; the 30s whole-desk
 * refetch picks it up. Do not add a write to make it faster (FLOOR §10).
 */
export async function salesOfficerByOrder(
  orders: Array<{
    id: number;
    smu: string | null;
    soNumber: string | null;
    customerId: number | null;
    shipToOverrideCustomerId: number | null;
  }>,
): Promise<Map<number, FloorSalesOfficer>> {
  const result = new Map<number, FloorSalesOfficer>();
  if (orders.length === 0) return result;

  const isMasterDivision = (smu: string | null) =>
    MASTER_SO_DIVISIONS.has(divisionOf({ smuCode: smu !== null ? (SMU_CODE_BY_NAME[smu] ?? null) : null }));

  const masterOrders = orders.filter((o) => isMasterDivision(o.smu));
  // 🔴 NO CUSTOMER-MASTER FALLBACK for these bills — owner decision 2026-10-06.
  // A non-74/77 bill with no mail order shows "—"; do not "fix" it with master.
  const mailOrders = orders.filter((o) => !isMasterDivision(o.smu));

  // ── Mail order — newest per SO ───────────────────────────────────────────
  const soNumbers = Array.from(
    new Set(mailOrders.map((o) => o.soNumber).filter((s): s is string => s !== null && s !== "")),
  );
  const soNameBySo = new Map<string, string>();
  if (soNumbers.length > 0) {
    const mos = await prisma.mo_orders.findMany({
      where: { soNumber: { in: soNumbers } },
      select: { soNumber: true, soName: true },
      orderBy: { createdAt: "desc" },
    });
    for (const m of mos) {
      if (m.soNumber && !soNameBySo.has(m.soNumber)) soNameBySo.set(m.soNumber, m.soName);
    }
  }
  // Free text waiting for the ONE resolver call below, per order.
  const pendingMail: Array<{ orderId: number; raw: string; fallback: string }> = [];
  const pendingContact: Array<{ orderId: number; raw: string; phone: string | null }> = [];
  for (const o of mailOrders) {
    const raw = o.soNumber ? soNameBySo.get(o.soNumber) : undefined;
    const so = mailOrderSalesOfficer(raw);
    if (!so || raw === undefined) continue;
    // Telecaller first, unchanged — a depot mailbox is never a person.
    if (so.source === "telecaller") {
      result.set(o.id, { name: so.name, source: "telecaller", phone: null, salesOfficerId: null, rawName: raw });
    } else {
      pendingMail.push({ orderId: o.id, raw, fallback: so.name });
    }
  }

  // ── Customer master — the challan's cascade on the ship-to ───────────────
  const pointIdOf = (o: (typeof orders)[number]) => o.shipToOverrideCustomerId ?? o.customerId;
  const pointIds = Array.from(
    new Set(masterOrders.map(pointIdOf).filter((id): id is number => id !== null)),
  );
  if (pointIds.length > 0) {
    const points = await prisma.delivery_point_master.findMany({
      where: { id: { in: pointIds } },
      select: { id: true, ...FLOOR_SO_CASCADE_SELECT },
    });
    const pointById = new Map(points.map((p) => [p.id, p]));
    for (const o of masterOrders) {
      const pid = pointIdOf(o);
      const hit = pid !== null ? floorSoCascade(pointById.get(pid)) : null;
      if (hit?.kind === "master") {
        result.set(o.id, {
          name: masterShownName(hit.master),
          source: "master",
          phone: hit.master.phone,
          salesOfficerId: hit.master.id,
          rawName: hit.master.name,
        });
      } else if (hit?.kind === "contact") {
        pendingContact.push({ orderId: o.id, raw: hit.name, phone: hit.phone });
      }
    }
  }

  // ── Free text → the person — ONE batched alias read ──────────────────────
  const known = await resolveSoNames([...pendingMail.map((p) => p.raw), ...pendingContact.map((p) => p.raw)]);
  for (const p of pendingMail) {
    const m = known.get(p.raw);
    result.set(
      p.orderId,
      m
        ? { name: m.displayName, source: "mail", phone: m.phone, salesOfficerId: m.salesOfficerId, rawName: p.raw }
        : { name: p.fallback, source: "mail", phone: null, salesOfficerId: null, rawName: p.raw },
    );
  }
  for (const p of pendingContact) {
    const m = known.get(p.raw);
    result.set(
      p.orderId,
      m
        ? { name: m.displayName, source: "master", phone: p.phone ?? m.phone, salesOfficerId: m.salesOfficerId, rawName: p.raw }
        : { name: p.raw, source: "master", phone: p.phone, salesOfficerId: null, rawName: p.raw },
    );
  }

  return result;
}

/** Distinct ACTIVE `skuCodeRaw` per OBD — the By-group view's raw material.
 *  Same shape as billToByObd above (one `obdNumber: { in: [...] }` read, keyed
 *  back by OBD), for the same reason: there is no FK from `orders` to its line
 *  items, only the plain `obdNumber` string on `import_raw_line_items`.
 *
 *  ⚠ `skuCodeRaw` ONLY — the SAP code, never `skuId`, never a `sku_master`
 *  lookup (CORE §13: the two catalog tables share no id space, so an id-based
 *  comparison would bundle unrelated products with total confidence). No
 *  catalog join happens here at all; the codes are compared to each other, so
 *  an unmastered code is just as usable as a mastered one.
 *
 *  `lineStatus: 'active'` matches app/api/picking/order/[orderId]/route.ts —
 *  removed lines are not on the bill and must not create shared material.
 *  Unlike that route, this deliberately does NOT filter `rowStatus` either: a
 *  parse-rejected row is still a tin the picker will be holding.
 *
 *  Each list is de-duplicated and sorted (locale "en") so the payload is
 *  byte-stable between loads — lib/picking/grouping.ts is deterministic by
 *  contract and cannot be if its input reshuffles. Sequential await, never
 *  $transaction (CORE §3); SELECT-only, no `orders.update` anywhere near it
 *  (FLOOR §10 — the live marker keys on MAX(orders.updatedAt)). */
async function skusByObd(obdNumbers: string[]): Promise<Map<string, string[]>> {
  const map = new Map<string, string[]>();
  if (obdNumbers.length === 0) return map;

  const rows = await prisma.import_raw_line_items.findMany({
    where: { obdNumber: { in: obdNumbers }, lineStatus: "active" },
    select: { obdNumber: true, skuCodeRaw: true },
  });

  const sets = new Map<string, Set<string>>();
  for (const r of rows) {
    const set = sets.get(r.obdNumber) ?? new Set<string>();
    set.add(r.skuCodeRaw);
    sets.set(r.obdNumber, set);
  }
  for (const [obd, set] of Array.from(sets.entries())) {
    map.set(obd, Array.from(set).sort((a, b) => a.localeCompare(b, "en")));
  }
  return map;
}

/** Rule 2's raw material — each waiting bill's OIL-PAINT subset.
 *
 *  ONE extra sequential await (never `prisma.$transaction`, CORE §3) against
 *  `sku_master_v2`, keyed on `material IN (the codes skusByObd already
 *  returned)`. SELECT-only; no `orders.update` anywhere near it (FLOOR §10 —
 *  the live marker keys on MAX(orders.updatedAt), so a second write would fire
 *  a false "changed" on every board). It adds no term to `floorLiveBaseWhere`
 *  and nothing to `getFloorLiveMarkerWhere`: like `waitingSkus`, this is a
 *  post-fetch enrichment of rows the board predicate already returned, so the
 *  board and the marker stay on the ONE shared predicate (FLOOR §3/§5).
 *
 *  ⚠ MATCHED ON `material` === `skuCodeRaw` ONLY — never `skuId`, never old
 *  `sku_master` (CORE §13: the two catalog tables assign different ids to the
 *  same code, zero overlap, so an id join would put unrelated products in the
 *  same warehouse area with total confidence).
 *
 *  ⚠ An unmatched code simply never appears in the result set, so it can never
 *  be classified oil — unknown stays OUTSIDE, which is the safe direction and
 *  the same one the zero-SKU guard takes. ~24% of live codes are uncatalogued.
 *
 *  Order mirrors `waiting` exactly (which is the board's row order), keeping the
 *  payload byte-stable between loads — grouping.ts's determinism contract. */
async function oilSkusByOrder(waiting: FloorWaitingSkus[]): Promise<FloorOilSkus[]> {
  const codes = new Set<string>();
  for (const entry of waiting) {
    for (const code of entry.skus) codes.add(code);
  }
  // No waiting bill has a line — nothing to classify, and no reason to ask.
  if (codes.size === 0) return [];

  const rows = await prisma.sku_master_v2.findMany({
    where: { material: { in: Array.from(codes) } },
    select: { material: true, category: true, paintType: true },
  });

  const oil = buildOilSkuSet(rows);
  return waiting.map((entry) => ({
    orderId: entry.orderId,
    skus: entry.skus.filter((code) => oil.has(code)),
  }));
}

// ── 0. PICKERS — active roster + current load, for the assignment bar ────────

/** Active picker-role users with their current "on hand" count (bills at
 *  pick_assigned). Read-only; drives the assign-bar dropdown (design §7.8).
 *  Two sequential reads, never $transaction (CORE §3). */
export async function getFloorPickers(): Promise<FloorPicker[]> {
  const pickers = await prisma.users.findMany({
    where: { role: { name: "picker" }, isActive: true },
    select: { id: true, name: true },
    orderBy: { name: "asc" },
  });
  if (pickers.length === 0) return [];

  const loads = await prisma.pick_assignments.groupBy({
    by: ["pickerId"],
    where: { order: { workflowStage: PICK_ASSIGNED, isRemoved: false } },
    _count: { _all: true },
  });
  const loadById = new Map(loads.map((l) => [l.pickerId, l._count._all]));

  return pickers.map((p) => ({ id: p.id, name: p.name, onHand: loadById.get(p.id) ?? 0 }));
}

// ── 1. RAIL — REMOVED 2026-09-13 ─────────────────────────────────────────────
//
// `getFloorRail` and its `buildTintState` helper lived here. They built one
// FloorRailCard per undecided bill — dealer, route, litres, age, same-SO flag,
// tint state and a slot suggestion — and nothing had rendered any of it since
// 2026-09-10, when the trip desk replaced the board. `TripDesk` is never passed
// a rail prop, and FloorRail / RailCard / TintStrip were imported by no live
// file. Measured cost of building a payload with no reader: 772 ms and 25 of the
// board call's 84 statements, roughly 28% of a request on a page that is
// latency-bound rather than query-bound.
//
// 🔴 `floorUnslottedWhere` IS STILL HERE AND IS STILL LIVE. It was the rail's
// predicate AND it is arm 2 of `floorBoardWhere`, and only the first use went.
// Those bills are on the board as ROWS and always were — that is exactly what
// the trip desk's own header says happened to them. REMOVING A FETCH IS NOT
// REMOVING AN ARM, and anyone tidying the "unused rail predicate" next would
// drop five live bills off the screen. Row counts were taken either side of this
// change and did not move.
//
// What the tint strip used to say now lives in the three tint PILLS
// (status-pill.tsx) and the rail's In-tinting line (trip-rail.tsx), both built
// from board rows this feed is not needed for. The orphaned components moved to
// archive/2026-09-floor-rail/ with `git mv`, so their history follows them.
//
// Still exported and still used by the board: `floorUnslottedWhere` (above),
// `billToByObd`, `skusByObd`, `getFloorPickers`.

// ── 2. FLOOR — the live board (+ history mode) ───────────────────────────────

const FLOOR_BOARD_INCLUDE = {
  customer: { select: FLOOR_DEALER_SELECT },
  shipToOverrideCustomer: { select: FLOOR_DEALER_SELECT },
  dispatchWindow: { select: { id: true, windowTime: true, sortOrder: true } },
  querySnapshot: { select: { articleTag: true, totalVolume: true, totalWeight: true } },
  pickEarlyReleasedBy: { select: { name: true } },
  // Direct Loading (v27.52) — who pressed it, for the pill / panel / card line.
  directLoadedBy: { select: { name: true } },
  // The DC column (2026-10-09) — the delivery challan, two columns. 1:1 on the
  // UNIQUE delivery_challans.orderId, so one extra statement on that index.
  challan: { select: { challanNumber: true, isVoided: true } },
  // ⚠ THE ONLY TINT READ ON THIS QUERY, AND IT IS ONE COLUMN. Measured before
  // it was added: +1 statement, 0.05 ms server-side, wall-clock delta below the
  // noise floor (interleaved n=8, alternating lead: -46 ms). `splitId: null` +
  // latest-first + take 1 is the WHOLE-ORDER completion, the same boundary the
  // detail panel draws. Operator, start and shade progress stay OFF this query
  // — they are on the panel and on the Tinting tab's own route.
  //
  // + `id`, `status`, `lastPausedAt` (2026-10-28) — the SAME row, so still one
  // statement: they feed `tintPause` (lib/floor/tint-pause.ts), whose own pause
  // event read runs only when a row is paused.
  tintAssignments: {
    where: { splitId: null },
    orderBy: { createdAt: "desc" },
    take: 1,
    select: { id: true, completedAt: true, status: true, lastPausedAt: true },
  },
  pickAssignment: {
    select: {
      pickerId: true,
      assignedAt: true,
      pickedAt: true,
      checkedAt: true,
      // Article no. (2026-10-06) — data only; Floor UI comes later.
      articleCount: true,
      checkedBy: { select: { name: true } },
      picker: { select: { name: true } },
      assignedBy: { select: { name: true } },
    },
  },
} as const;

export async function getFloorBoard(
  // `hideExclusion` — OPTIONAL pre-computed admin hide-exclusion; omitted, this
  // reads it itself and behaves exactly as before. See getFloorRail above.
  opts: {
    mode?: "live" | "history";
    date?: string;
    scope?: FloorScope;
    hideExclusion?: Prisma.ordersWhereInput;
    // LIVE FEED 7a (2026-09-30): restrict the SAME query to these order ids —
    // lib/floor/rows.ts. Every row still goes through the one include tree,
    // enrichment and mapping below, so a patched row cannot differ from a full
    // load (scripts/parity-floor-rows.ts proves it). Omitted → the full feed,
    // whose `where` is exactly what it was before this option existed. With it,
    // the whole-set extras (`windows` counts, `total`, `waitingSkus`, `oilSkus`)
    // describe only the subset and must not be used — the rows endpoint returns
    // rows only.
    onlyIds?: number[];
    // OPTIONAL extra filter AND-ed onto the SAME query (2026-10-01, the Tint
    // Manager's Base tab — code-discovery-2026-10-01-tint-manager-base-tab.md
    // §A). The predicate stays Floor's own; this only narrows it. Omitted → the
    // where is byte-identical to before (scripts/parity-floor-rows.ts). Like
    // onlyIds, the whole-set extras describe the subset and the two SKU reads
    // are skipped.
    extraWhere?: Prisma.ordersWhereInput;
    // TRIP RE-DELIVERIES (2026-10-03): build rows for these order ids WHATEVER
    // their stage — the board predicate is REPLACED by `id IN (…) AND not
    // removed` (hide still applied). A re-delivered bill has already gone out
    // (pick_checked / dispatched on an earlier trip), so no board arm admits it,
    // yet the opened trip draws it in its stop table with the same FloorTable
    // row (lib/trips/queries.ts getTripDetail). Same include tree, enrichment
    // and mapping — no second row builder. Omitted → the where is byte-identical
    // to before. NEVER pass it for the board or the marker. Like onlyIds, the
    // whole-set extras describe the subset and the two SKU reads are skipped.
    anyStageIds?: number[];
    // INVOICE PARTNERS (2026-10-08): true skips the one extra read below and
    // leaves every row's `invoicePartners` as []. ONLY the Tint Manager Base
    // feed passes it (lib/tint/base-feed.ts) — it never reads the field.
    // Omitted → the lookup runs, so every other caller is unchanged.
    skipInvoicePartners?: boolean;
  } = {},
): Promise<FloorBoardResult> {
  const mode = opts.mode ?? "live";
  const scope = opts.scope ?? "All";
  const hide = opts.hideExclusion ?? (await getHideExclusion());
  const todayDateOnly = getISTTodayDateOnly();

  // History anchors on the viewed day; live anchors on today.
  const anchorDate = mode === "history" && opts.date ? parseFloorDate(opts.date) : todayDateOnly;
  const anchorMs = anchorDate.getTime();
  const anchorIso = anchorDate.toISOString().slice(0, 10);
  // The anchor day as an IST [start, end) INSTANT window — history's checked arm
  // below. Same helper, same half-open shape as the live arm's range (:611);
  // `checkedAt` is a timestamp and cannot be compared to a @db.Date value. Pure
  // and cheap, so it is computed for both modes and simply unused by live.
  const anchorRange = getISTDayRange(anchorIso);

  // Floor's OWN scope filter — NOT buildPickingWhere().
  const base: Prisma.ordersWhereInput =
    mode === "history"
      ? {
          // 🔴 SLICE 10 (2026-09-15): THE DAY'S RECORD, OR THE DAY'S TRIPS' BILLS.
          // The first member is History's original day-based predicate, byte
          // for byte. The second pulls every bill on a trip dated D BY TRIP, so a
          // History stop finds all of its bills — see floorHistoryTripBillsWhere.
          // Unioned, never merged: each member keeps its own complete terms.
          OR: [
            {
          // What HAPPENED on that day (design §4.4): read-only in the UI, any
          // active stage. Excludes legacy 'closed' (PICKING_ACTIVE_STAGES omits
          // it — workflow-stages.ts). TWO date anchors under one OR:
          //
          //   (a) PROMISED for D — `dispatchTargetDate = D`. The original and
          //       only arm until 2026-08-25.
          //   (b) CHECKED on D — `pick_checked` whose
          //       `pick_assignments.checkedAt` falls inside D's IST day,
          //       whatever day it was promised for.
          //
          // ⚠ WHY (b) EXISTS. Anchoring history on the promise day alone left a
          // finished bill reachable on NO screen at all. OBD 9109086370 (order
          // 13532) was promised for 2026-08-25 and checked at 18:34 IST on
          // 2026-08-24: the live board dropped it (its checked arm fences on
          // checkedAt within TODAY, and the check was yesterday), 24-Aug history
          // dropped it (promised for the 25th), and 25-Aug history — which would
          // have matched — is unreachable because the stepper clamps at
          // yesterday (components/floor/floor-page.tsx). The floor finished the
          // work and then could not see that it had.
          //
          // This is the SAME promise-vs-completion anchor class as the
          // 2026-08-02 picking fix (lib/picking/queue.ts, commit e37cbe74) and
          // Floor's own live checked arm (floorLiveBaseWhere, above): a bill's
          // COMPLETION belongs to the day it was completed, not to the day it
          // was owed. The rule is now applied to history as well as live.
          //
          // A bill matching both arms appears ONCE (one row, one OR match). A
          // bill finished early appears under its promise day AND its check day
          // — two different days, deliberately: both statements are true, and
          // the day's record must not lie by omission in either direction.
          // OWNER DECISION 2026-08-25, not an accident of the predicate.
          //
          // The range comes from getISTDayRange(anchorIso) — the SAME helper the
          // live arm's range comes from (:611 passes it with no argument for
          // "today"; this passes the viewed day). One owner for "what is an IST
          // day", never a second hand-rolled offset calculation.
          // ⚠ `dispatchStatus: "dispatch"` IS UNTOUCHED. 238 of the dispatched
          // rows carry a NULL status and stay invisible here because of it —
          // deliberately. That term is a known landmine (dropping it admits
          // every finished bill ever, measured at 2,604 against 44) and the
          // rows it excludes are ones nothing ever dispatched properly.
          dispatchStatus: "dispatch",
          isRemoved: false,
          // WIDENED 2026-09-11 — see FLOOR_HISTORY_STAGES above. This top-level
          // gate is the one that actually mattered: arm (b) alone could name
          // `dispatched` all it liked and this clause would still have excluded
          // the row before the OR was reached. It is also the ONLY thing letting
          // arm (a) find a shipped bill by its promise date, which is the larger
          // half of the population (as of 2026-09-11: 2,935 of 4,137 carried a
          // promise date, against 710 that carried a checkedAt).
          workflowStage: { in: FLOOR_HISTORY_STAGES },
          OR: [
            { dispatchTargetDate: anchorDate },
            {
              // Both terminal stages. A dispatched bill passed through checking
              // on its way out, so its `checkedAt` is as true a record of the
              // day's work as a pick_checked bill's — the stage it ended at does
              // not change the day it was finished on.
              workflowStage: { in: [PICK_CHECKED, DISPATCHED] },
              // ... or Direct Loaded on D (v27.52) — no assignment row, so
              // the day it was finished is orders.directLoadedAt.
              OR: [
                { pickAssignment: { checkedAt: { gte: anchorRange.start, lt: anchorRange.end } } },
                { directLoadedAt: { gte: anchorRange.start, lt: anchorRange.end } },
              ],
            },
          ],
            },
            floorHistoryTripBillsWhere(anchorDate),
          ],
        }
      : // Live: everything still open, whatever day it was due (carry-over —
        // design §4.2; this was Floor's fix over the picking desktop board's
        // `rolling` scope, which was removed with that board on 2026-07-28,
        // so Floor is now the only surface with a carry-over arm), PLUS everything
        // CHECKED TODAY whatever day it was due (fenced on checkedAt, not the
        // promise day — so a completed carry-over never vanishes). Future-dated
        // not-yet-checked rides along, separated by `zone` = upcoming per row.
        // Shared with the live-sync marker via floorBoardWhere() (both pass
        // getISTDayRange) so the two can never drift.
        //
        // 🔴 floorBoardWhere, NOT floorLiveBaseWhere (2026-09-10). It is the
        // UNION of the live set and the un-slotted set — the bills the decision
        // rail used to hold now appear here, marked "no slot", and putting one
        // on a trip is what releases it. Read that function's header before
        // touching this: the union is deliberate and the obvious shortcut
        // (dropping the dispatchStatus term) puts 2,545 finished bills on a
        // board that shows 40.
        //
        // 🔴 FOUR ARMS SINCE 2026-09-13. The fourth is `floorTripBillsWhere` —
        // bills on a live trip, checked whenever — which is why a stop on the
        // trip desk can no longer come up empty and claim its bills are
        // finished. `todayDateOnly` above is the same day `getISTDayRange()`
        // names; both are handed over rather than re-derived inside.
        floorBoardWhere(getISTDayRange(), todayDateOnly);

  const boardTerms: Prisma.ordersWhereInput[] = opts.anyStageIds
    ? [{ id: { in: opts.anyStageIds }, isRemoved: false }, hide]
    : opts.onlyIds
      ? [base, hide, { id: { in: opts.onlyIds } }]
      : [base, hide];
  if (opts.extraWhere) boardTerms.push(opts.extraWhere);
  const orders = await prisma.orders.findMany({
    where: { AND: boardTerms },
    include: FLOOR_BOARD_INCLUDE,
  });

  const activeWindows = await prisma.dispatch_slot_master.findMany({
    where: { isActive: true },
    orderBy: { sortOrder: "asc" },
    select: { id: true, windowTime: true, sortOrder: true },
  });

  const billTo = await billToByObd(orders.map((o) => o.obdNumber));

  // Whose bill it is (2026-10-06) — at most two batched reads, post-fetch, no
  // predicate touched. See salesOfficerByOrder above for the division rule.
  const salesOfficers = await salesOfficerByOrder(orders);

  // Same-SO detection — the rule is Picking's (lib/picking/duplicate-so.ts),
  // and since 2026-09-27 it honours Billing's decisions: an SO whose every live
  // twin is in an active All OK set is not flagged; a pick-deleted bill is
  // cancelled and no longer counts. Bounded reads, sequential awaits,
  // post-fetch: floorBoardWhere() and getFloorLiveMarkerWhere() are untouched,
  // so board and marker stay on the ONE shared predicate (FLOOR §3/§5); the
  // marker folds the decisions clock into `latest`.
  //
  // FLOOR'S NARROWING (2026-10-08): an SO whose twins are all one invoice's
  // OBDs is not flagged here — getFloorDuplicateSoNumbers. The Tint Manager
  // Base feed (skipInvoicePartners) keeps Picking's plain answer.
  const duplicateSoNumbers = opts.skipInvoicePartners
    ? await getDuplicateSoNumbers(orders.map((o) => o.soNumber))
    : await getFloorDuplicateSoNumbers(orders.map((o) => o.soNumber));

  // ── One invoice, several OBDs (2026-10-08) ───────────────────────────────
  // The other bills on each row's invoice, and where each one is now
  // (lib/floor/invoice-pairs.ts). Same post-fetch contract as the two lookups
  // above: ONE read keyed `invoiceNo IN (…)` (orders_invoiceNo_idx), skipped
  // when no row has an invoice, NO predicate term — floorBoardWhere and
  // getFloorLiveMarkerWhere are untouched, so board and marker still watch one
  // set (FLOOR §3/§5/§10). SELECT-only.
  //
  // Keyed on the invoice, never on "the other rows in this result": an
  // `onlyIds` row patch (lib/floor/rows.ts) must get the same answer a full
  // load does.
  //
  // REMOVED partners ARE read (place "removed") — the invoice still names that
  // OBD, and "1 of 2, the other removed" is the truth the planner needs. HIDDEN
  // ones are NOT: `hide` is AND-ed on, the same rule every Floor read and the
  // search apply — a hidden bill does not exist on Floor.
  const partnerMap = opts.skipInvoicePartners
    ? new Map<string, InvoicePartner[]>()
    : await getInvoicePartnerMap(orders.map((o) => o.invoiceNo), hide);

  // ── Add invoices: the invoice rows (Phase 4 commit 1, 2026-10-13) ─────────
  // A split OBD's invoices (number, date, tins, litres, kg) — same post-fetch
  // contract: ONE read keyed `orderId IN (…)` (the (orderId, seq) unique leads
  // with orderId), two more only for the split OBDs it finds, NO predicate term,
  // SELECT-only. Keyed on the row's OWN order, so an `onlyIds` patch
  // (lib/floor/rows.ts) gets exactly what a full load does; the live feed's
  // order_invoices / order_invoice_lines triggers (parent "orderId") are what
  // make the feed fetch that patch. Skipped with the partners for the Tint
  // Manager Base feed, which never reads it.
  const invoiceFactMap = opts.skipInvoicePartners
    ? new Map<number, InvoiceRowFacts[]>()
    : await getBoardInvoiceRows(
        orders,
        new Map(orders.map((o) => [o.id, o.querySnapshot?.totalWeight ?? null])),
      );

  // TINT vs BASE — same post-fetch contract as the line above: batched once for
  // the page, and NO predicate touched, so board and marker stay on the one
  // shared `floorLiveBaseWhere`. Costs nothing on a board with no
  // project-division tint bill on it (the helper returns before querying).
  const colourWorkByOrder = await getColourWorkByOrder(
    orders.map((o) => ({ orderId: o.id, smu: o.smu, orderType: o.orderType, manualTintEntry: o.manualTintEntry })),
  );

  // TINT PAUSED (2026-10-28) — same post-fetch contract. The candidates come off
  // the row already fetched (stage + latest whole-OBD assignment status); the
  // pause event read runs only when one is paused, which is ONE query for the page.
  const pausedAssignmentIds: number[] = [];
  for (const o of orders) {
    const ta = o.tintAssignments[0];
    if (ta && isPausedTintCandidate(o.workflowStage, ta.status)) pausedAssignmentIds.push(ta.id);
  }
  const openPauseByAssignment = await getOpenTintPauses(pausedAssignmentIds);

  // ── The bill's TRIP (2026-09-09) ─────────────────────────────────────────
  //
  // TWO batched reads, both keyed on an `id IN (…)` list — drops first, then the
  // trips those drops belong to. NEVER an include chain: lib/picking/queue.ts
  // :537-554 records the measurement that settled this house rule, an include
  // tree issuing EIGHTEEN SQL statements for a 72-row board because Prisma
  // neither dedupes two chains to one table nor skips a chain for the rows whose
  // FK is null. Here MOST rows have a null `tripDropId`, so an include would pay
  // for every one of them.
  //
  // ⚠ A POST-FETCH ENRICHMENT, exactly like `billTo` and `duplicateSoNumbers`
  // above. It adds NO term to `base`, nothing to `floorLiveBaseWhere()` and
  // nothing to `getFloorLiveMarkerWhere()`, so the board and the live marker
  // stay on the ONE shared predicate (FLOOR §3/§5 — re-declaring the WHERE in
  // either place is the drift the PICKING §10 landmine warns about).
  //
  // ⚠ SELECT-ONLY. No `orders.update` anywhere near this: the marker keys on
  // MAX(orders.updatedAt) and a second write fires a false "changed" on every
  // board (FLOOR §10).
  //
  // 🔴 THIS IS THE BOARD'S VIEW OF A TRIP AND IT IS NOT THE TRIP LIST. The
  // By-trip BANDS read GET /api/floor/trips, never these fields — a trip whose
  // bills are all finished has left the board's live predicate, so bands built
  // by filtering board rows would render empty and the progress bar would lie.
  // What these fields are for is the opposite direction: putting a trip TAG on a
  // row that is on screen.
  //
  // ⚠ THE LABEL READS orders."tripDropId" (v27.66 readers B), and that is exact:
  // the question is "which stop is this OBD on", whose answer is the derived
  // stop (the lowest-seq invoice row's), which lib/order-invoices/trip-link.ts —
  // the only writer — stores right there. Phase 4 gives each invoice row its
  // own Floor row and label.
  const tripDropIds = Array.from(
    new Set(orders.map((o) => o.tripDropId).filter((id): id is number => id !== null)),
  );
  const tripDrops =
    tripDropIds.length > 0
      ? await prisma.trip_drops.findMany({
          where: { id: { in: tripDropIds } },
          select: { id: true, tripId: true },
        })
      : [];
  const tripIds = Array.from(new Set(tripDrops.map((d) => d.tripId)));
  const tripRows =
    tripIds.length > 0
      ? await prisma.trips.findMany({
          where: { id: { in: tripIds } },
          // `shownAt` rides the same read (slice 8) — the per-trip visibility flag
          // the row's isAwaitingShow below is derived from. No extra query.
          select: { id: true, tripNumber: true, status: true, shownAt: true },
        })
      : [];
  const tripById = new Map(tripRows.map((t) => [t.id, t]));
  // drop id → the trip it belongs to, resolved once for the whole page.
  const tripByDropId = new Map(
    tripDrops.map((d) => [d.id, tripById.get(d.tripId) ?? null]),
  );
  // ── SHOWN, THROUGH THE INVOICE ROWS (v27.66 readers B) ─────────────────────
  // The picking gate shows a waiting bill when ANY of its invoice rows sits on
  // a shown trip (lib/picking/visibility-gate.ts waitingBranchWhere);
  // isAwaitingShow below is its mirror, so it reads the same rows. Asked only
  // for the WAITING bills on a trip — a handful — and skipped when there are none.
  const waitingOnTripIds = orders
    .filter((o) => o.workflowStage === SUPPORT_DONE_OUTPUT && o.dispatchStatus === "dispatch" && o.tripDropId !== null)
    .map((o) => o.id);
  const onShownTrip = new Set(
    waitingOnTripIds.length > 0
      ? (
          await prisma.order_invoices.findMany({
            where: { orderId: { in: waitingOnTripIds }, tripDrop: { trip: { shownAt: { not: null } } } },
            select: { orderId: true },
          })
        ).map((r) => r.orderId)
      : [],
  );

  // TYPED SHIP-TO (step 7A) — the picked areas, and the challan copies each
  // typed bill shows (the violet 📎 in the DC column). Both skip all reads when
  // no bill on the page is typed.
  const typedAreas = await typedAreasById(orders);
  const copyCounts = await copyCountsForBills(orders);
  // v27.81 — each split OBD's invoice rows with their own ship-to.
  const invoiceRowMap = await withPartShipTo(orders, invoiceFactMap, typedAreas);

  let rows: FloorBoardRow[] = [];
  for (const order of orders) {
    const ship = floorShipTo(order, typedAreas);
    const { dealer, area, deliveryType } = ship;
    if (!inScope(deliveryType, scope)) continue;

    const targetDate = order.dispatchTargetDate;
    const noDispatchDate = targetDate === null;
    const isEarlyReleased = order.pickEarlyReleasedAt !== null;
    const zone: "due" | "upcoming" =
      !noDispatchDate && targetDate.getTime() > anchorMs && !isEarlyReleased ? "upcoming" : "due";
    const ageDays = noDispatchDate
      ? null
      : Math.max(0, Math.floor((anchorMs - targetDate.getTime()) / MS_PER_DAY));
    // Hoisted out of the row literal below so the release-window rule is fed
    // the SAME slice the row itself carries — one string, two consumers (the
    // identical hoist lib/picking/queue.ts makes, for the identical reason).
    const dispatchTargetIso = targetDate ? targetDate.toISOString().slice(0, 10) : null;

    const displayDate = resolveFloorDisplayDate(order.orderDateTime, order.obdEmailDate);

    rows.push({
      orderId: order.id,
      obdNumber: order.obdNumber,
      dealerName: ship.dealerName,
      // ⚠ COMPILE-REQUIRED ONLY — NOT a Floor feature (2026-08-31).
      // `FloorBoardRow extends PickingQueueRow`, and Picking added
      // `dealerInMaster` alongside its SAP-name fallback (lib/picking/queue.ts).
      // A required field on the base interface has to be filled here or this
      // file does not build — this is the ONE construction site tsc named.
      // (It briefly also fed a Picking card chip; that chip was removed
      // 2026-09-01 and its sole consumer is now lib/picking/search.ts.)
      //
      // 🔴 FLOOR NOW READS IT (2026-09-29). `dealerName` above falls back to
      // SAP's own name (dealerDisplayName, owner decision 2026-09-29 — Picking's
      // chain), so the name no longer says whether the dealer is in master. This
      // flag does: lib/floor/search.ts matches the word "unmatched" off it, never
      // off the name. Hold and Cancelled rows carry the same flag.
      //
      // Same expression as Picking's, so the flag cannot mean two things: it is
      // "did the effective dealer FK resolve", never `orders.customerMissing`.
      dealerInMaster: dealer != null,
      isShipToOverride: ship.isShipToOverride,
      // The ship-to PAIR — the ORIGINAL and the redirect target, kept apart from
      // `dealerName` above (the EFFECTIVE dealer, which IS the override on a
      // redirect and so cannot carry the original). Same two fields the rail has
      // always emitted (getFloorRail, above), so the desk table and the rail card
      // can describe a redirect the same way instead of the table printing a
      // nameless caption (FLOOR §8b).
      //
      // FREE: `customer` and `shipToOverrideCustomer` are ALREADY in
      // FLOOR_BOARD_INCLUDE, both with FLOOR_DEALER_SELECT, which selects
      // `customerName` — `dealer` on the line above is built from exactly these
      // two. No extra findMany, no extra await, and above all no write: the
      // live-sync marker keys on MAX(orders.updatedAt) (FLOOR §5/§10).
      customerName: order.customer?.customerName ?? null,
      shipToOverrideName: ship.shipToOverrideName,
      windowId: order.dispatchWindow?.id ?? null,
      windowTime: order.dispatchWindow?.windowTime ?? null,
      windowSortOrder: order.dispatchWindow?.sortOrder ?? null,
      deliveryType,
      route: area?.primaryRoute?.name ?? null,
      // Inherited from PickingQueueRow (2026-08-21) — FloorBoardRow extends it,
      // so this board has to FILL the field even though it renders nothing with
      // it today. Same rule and same source as Picking's own: `area.primaryRoute`
      // ONLY, never delivery_point_master.primaryRouteId (stale, never read), so
      // the bay can never describe a different route than `route` above.
      // Same shape as `smuCode` below, for the same reason.
      bayNumber: area?.primaryRoute?.bayNumber ?? null,
      area: area?.name ?? null,
      priorityLevel: order.priorityLevel,
      isKeyCustomer: dealer?.isKeyCustomer ?? false,
      articleTag: order.querySnapshot?.articleTag ?? null,
      volumeLitres: order.querySnapshot?.totalVolume ?? null,
      weightKg: order.querySnapshot?.totalWeight ?? null,
      isTint: order.orderType === "tint",
      // TINT / BASE / nothing. Map lookup only — the batch ran once above.
      // ⚠ A DIFFERENT QUESTION FROM `tintPhase` BELOW: phase says where the
      // bill is with the tint room, this says whether a colour was ever mixed.
      // A bypassed bill reads phase "done" and colourWork "base".
      colourWork: colourWorkByOrder.get(order.id) ?? null,
      // Which of the three tint pills this row wears, or null for a plain order.
      // Derived HERE and only here — see tintPhaseOf (lib/floor/tint-phase.ts) and the field's own
      // contract on FloorBoardRow. No extra query: `orderType` and
      // `workflowStage` are already on the fetched row.
      // A "Base — No Tint" bill (colour rule says base) carries NO tint phase
      // (2026-10-02): it was never mixed, so it must not read "Tint done" just
      // because orderType is "tint". Same rule as the TINT/BASE badge
      // (colourWork, resolveColourWork); every other bill is unchanged.
      tintPhase: colourWorkByOrder.get(order.id) === "base" ? null : tintPhaseOf(order.orderType, order.workflowStage),
      // ISO for the wire, like every other date here. Null when the tint room
      // has not finished — the pill then renders no time rather than a
      // borrowed one (see the field on FloorBoardRow).
      tintCompletedAt: order.tintAssignments[0]?.completedAt?.toISOString() ?? null,
      // The open pause, or null — the batch above (lib/floor/tint-pause.ts).
      // A candidate with no open event (none live 2026-10-28) reads as not paused.
      tintPause:
        order.tintAssignments[0] && isPausedTintCandidate(order.workflowStage, order.tintAssignments[0].status)
          ? openPauseByAssignment.get(order.tintAssignments[0].id) ?? null
          : null,
      // Floor does not render product families — skip the catalog join; empties
      // are honest "not computed / not applicable" for this board.
      families: [],
      unresolvedLineCount: 0,
      obdDateTime: displayDate.obdDateTime?.toISOString() ?? null,
      isEmailTime: displayDate.isEmailTime,
      isAssigned: order.workflowStage === PICK_ASSIGNED,
      isDone: order.workflowStage === PICK_DONE,
      // 🔴 TRUE FOR A DISPATCHED BILL TOO. It passed through checking on its way
      // out — a bill cannot ship without being checked — so a history row that
      // reported `isChecked: false` would render a shipped bill as unchecked,
      // which is the opposite of what happened. `isDispatched` below carries the
      // finer fact for the surfaces that want it.
      isChecked: order.workflowStage === PICK_CHECKED || order.workflowStage === DISPATCHED,
      isDispatched: order.workflowStage === DISPATCHED,
      // SAP GIFTS — out of every L/kg total, still a bill and a stop. The
      // board query is an `include`, so the scalar is already loaded.
      isGift: isGiftBill(order.materialType),
      assignedAt: order.pickAssignment?.assignedAt?.toISOString() ?? null,
      pickedAt: order.pickAssignment?.pickedAt?.toISOString() ?? null,
      checkedAt: order.pickAssignment?.checkedAt?.toISOString() ?? null,
      checkedByName: order.pickAssignment?.checkedBy?.name ?? null,
      // NULL stays null, never 0.
      articleCount: order.pickAssignment?.articleCount ?? null,
      pickerId: order.pickAssignment?.pickerId ?? null,
      assignedToName: order.pickAssignment?.picker?.name ?? null,
      assignedByName: order.pickAssignment?.assignedBy?.name ?? null,
      // Direct Loading (v27.52) — orders.directLoadedAt/By. rowStatus() reads
      // directLoadedAt to tell a Direct Loaded bill from a checked one.
      directLoadedAt: order.directLoadedAt?.toISOString() ?? null,
      directLoadedByName: order.directLoadedBy?.name ?? null,
      zone,
      noDispatchDate,
      ageDays,
      dispatchTargetDate: dispatchTargetIso,
      isEarlyReleased,
      // Inherited from PickingQueueRow (2026-09-07) — FloorBoardRow extends it,
      // so this board has to FILL the field. Same shape as `bayNumber` and
      // `smuCode` below: filled honestly rather than stubbed, because a shared
      // field that means two things is worse than one nobody reads.
      //
      // 🔴 FLOOR OFFERS NO EARLY RELEASE AND NOTHING HERE CHANGED. Floor's own
      // Release is the unrelated FLOOR_RELEASABLE_STAGES path (pending_support
      // → pending_picking, FLOOR §4.2); its Upcoming strip is read-only
      // (upcoming-strip.tsx). Nothing on Floor reads this field today.
      //
      // Anchored on `anchorIso` — the SAME resolved day `anchorMs` above feeds
      // `zone`/`ageDays`, so in history mode it answers "was it releasable on
      // day D", exactly as those two already do, and no second clock is read.
      releasableToday: isReleasableToday(dispatchTargetIso, anchorIso),
      earlyReleasedByName: order.pickEarlyReleasedBy?.name ?? null,
      // Inherited from PickingQueueRow (2026-08-19) — derived from `order.smu`
      // in memory, no column and no extra query, exactly as lib/picking/queue.ts
      // does it. Floor renders no SmuBadge today; the field is filled because
      // the shared interface requires it, and because Floor's own site marker
      // already keys on the same SMU set (floor-table.tsx shipMarkers).
      smuCode: order.smu !== null ? (SMU_CODE_BY_NAME[order.smu] ?? null) : null,
      // Inherited from PickingQueueRow — same rule, same shared function, so a
      // bill flagged on the phone is flagged on the desk. Boolean only.
      hasDuplicateSo: order.soNumber !== null && duplicateSoNumbers.has(order.soNumber),
      // Floor-only extras.
      smu: order.smu,
      billToName: billTo.get(order.obdNumber) ?? null,
      // SAP's invoice facts — NOT orders.invoicedAt, which is Billing's own
      // mark-done decision (CORE §7.3). Both ride FLOOR_BOARD_INCLUDE for free:
      // that is an `include`, not a `select`, so every `orders` scalar is
      // already on the fetched row — same "comes free" argument as the ship-to
      // pair above. No extra findMany, no extra await, and no write (FLOOR
      // §5/§10 — the live marker keys on MAX(orders.updatedAt), so a second
      // write would fire a false "changed" on every board).
      invoiceNo: order.invoiceNo ?? null,
      // The other bills on this invoice — map lookup only; the read ran once above.
      invoicePartners: partnersOf(partnerMap, order.invoiceNo, order.id),
      // Add invoices — map lookup only; the read ran once above. The "+n" chip
      // reads addedInvoiceNos until commit 2 draws one row per invoice.
      invoiceRows: invoiceRowMap.get(order.id) ?? [],
      addedInvoiceNos: addedInvoiceNosOf(invoiceRowMap.get(order.id) ?? []),
      // v27.81 rule 6 — "2 shops" (absent below 2: every row today).
      ...shopCountField(invoiceRowMap.get(order.id)),
      // SEARCH ONLY — never displayed (owner decision 2026-09-29; FloorBoardRow).
      soNumber: order.soNumber ?? null,
      // Whose bill it is — map lookup only; the reads ran once above.
      salesOfficerName: salesOfficers.get(order.id)?.name ?? null,
      salesOfficerSource: salesOfficers.get(order.id)?.source ?? null,
      salesOfficerPhone: salesOfficers.get(order.id)?.phone ?? null,
      salesOfficerRawName: salesOfficers.get(order.id)?.rawName ?? null,
      // ISO for the wire, like every other date on this payload. The column is
      // date-only in practice (all values 00:00:00 UTC, verified live
      // 2026-08-31) — formatting is the renderer's job, not this feed's.
      invoiceDate: order.invoiceDate ? order.invoiceDate.toISOString() : null,
      // The DC column (2026-10-09) — from the include above.
      challanNumber: order.challan?.challanNumber ?? null,
      challanVoided: order.challan?.isVoided ?? false,
      // ⚠ `pickVisibleAt` WAS ON THIS PAYLOAD UNTIL SLICE 8 (2026-09-15). Visibility
      // is decided per TRIP now — see `isAwaitingShow` below — and nothing reads
      // the per-bill column.
      // The bill's trip (2026-09-09) — resolved through the batched maps above,
      // never a relation. All three are null on a bill that is on no trip, which
      // is the normal state for most of the board.
      //
      // `tripDropId` is the pointer the At-desk pool keys on (null = at the
      // desk); `tripNumber` and `tripStatus` are what the row's trip TAG reads.
      // A dangling pointer — a drop deleted between the two reads — yields nulls
      // for the pair rather than throwing, and the row simply shows no tag.
      // By route cards (2026-09-19). Both off data this query already holds — no
      // extra read. `routeId` is the route `route` above names; `stopKey` is the
      // trip module's own stop identity, so a card's "N stops" counts exactly
      // what trip_drops would (FloorBoardRow).
      routeId: area?.primaryRoute?.id ?? null,
      // Hand — the dealer collects (2026-09-24). A scalar the include already brings.
      isHand: order.handAt !== null,
      isSample: order.sampleAt !== null,
      // CHALLAN pill (2026-10-07) — a scalar the `include` already brings.
      isChallanOrder: order.isChallanOrder,
      // OBD pill (2026-10-16) — a scalar the `include` already brings.
      isObdImport: order.isObdImport,
      stopKey: computeDropKey(order),
      // Typed ship-to challan copies this bill shows (step 7A) — the DC column's violet 📎.
      shipToCopyCount: copyCounts.get(order.id) ?? 0,
      shipToCode: order.shipToCustomerId,
      tripDropId: order.tripDropId,
      tripNumber:
        order.tripDropId !== null ? (tripByDropId.get(order.tripDropId)?.tripNumber ?? null) : null,
      tripId: order.tripDropId !== null ? (tripByDropId.get(order.tripDropId)?.id ?? null) : null,
      tripStatus:
        order.tripDropId !== null ? (tripByDropId.get(order.tripDropId)?.status ?? null) : null,
      // ── SHOW TO FLOOR, PER TRIP (slice 8, 2026-09-15) ──────────────────────
      // `isAwaitingShow` is THE held-back fact, decided here because only the
      // server has the stage and the dispatch status: a WAITING bill
      // (pending_picking, dispatch — WAITING_FOR_PICKER) that is on NO trip, or
      // on a trip that has NOT been shown. Exactly the bills the supervisor's
      // Assign tab leaves out when desk control is on (waitingBranchWhere,
      // lib/picking/visibility-gate.ts — this is its mirror; change both or
      // neither). Since 2026-09-21 a bill on no trip is held back too (owner).
      // The client pairs it with the switch (status-pill.tsx isHeldBack).
      // Since v27.66 (readers B) "shown" is read through the invoice rows —
      // onShownTrip above, the gate's own "any row on a shown trip" rule.
      isAwaitingShow:
        order.workflowStage === SUPPORT_DONE_OUTPUT &&
        order.dispatchStatus === "dispatch" &&
        !onShownTrip.has(order.id),
    });
  }

  // Spine sort (reused, never copied), MINUS byAssigned via FLOOR_SPINE so
  // Assigned/Done rows hold their place. Cast back — sort returns the same objects.
  rows = sortFloorRows(rows);

  const dueRows = rows.filter((r) => r.zone !== "upcoming");
  const windows = activeWindows.map((w) => ({
    id: w.id,
    windowTime: w.windowTime,
    sortOrder: w.sortOrder,
    count: dueRows.filter((r) => r.windowId === w.id).length,
  }));

  // ── By-group candidates — the WAITING bills' distinct SKUs ────────────────
  //
  // A post-fetch enrichment of rows the predicate above ALREADY returned: it
  // adds no term to `floorLiveBaseWhere` and nothing to
  // `getFloorLiveMarkerWhere`, so the board and the live marker stay on the ONE
  // shared predicate (FLOOR §3/§5 — re-declaring the WHERE in either place is
  // the drift the Picking §10 landmine warns about). One extra sequential
  // await, SELECT-only, no `orders.update` (FLOOR §10).
  //
  // WAITING ONLY, and due-zone only. Only a waiting bill can be handed to a
  // picker as part of a bundle; fetching lines for Assigned/Done/checked rows
  // would be a payload with no reader. Measured 2026-08-17: the heaviest day in
  // the preceding fortnight (2026-08-06, 205 bills at every stage) totals 1,044
  // (bill, SKU) pairs ≈ 17 KB of JSON — the waiting slice is a fraction of it.
  //
  // The waiting predicate is INLINED rather than imported from
  // components/floor/status-pill.tsx, which owns `rowStatus()` — that file is
  // "use client" and importing it here would drag React into a server module.
  // The two must stay in step: waiting = at `pending_picking`, i.e. none of the
  // three later stage flags set.
  //
  // Computed in HISTORY mode too, deliberately: a past day has waiting rows
  // (bills that were never picked), the data is equally true for them, and a
  // mode branch here would leave a future caller with a silently empty array
  // instead of an answer.
  // 7a: the by-id path (opts.onlyIds) skips these two reads — no Floor reader
  // uses them (FLOOR §10b "dead payload") and they would describe a subset.
  const subset = opts.onlyIds !== undefined || opts.extraWhere !== undefined || opts.anyStageIds !== undefined;
  const waitingRows = subset
    ? []
    : rows.filter((r) => r.zone !== "upcoming" && !r.isAssigned && !r.isDone && !r.isChecked);
  const waitingSkuMap = subset ? new Map<string, string[]>() : await skusByObd(waitingRows.map((r) => r.obdNumber));
  // Emitted in `rows` order, which is FLOOR_SPINE-sorted and obdNumber-tie-
  // broken above — so this array is byte-stable across loads, which is what
  // lib/picking/grouping.ts's determinism contract rests on. A bill with no
  // active lines gets an EMPTY array, never a missing entry: grouping.ts drops
  // those candidates explicitly (the empty set is a subset of everything), and
  // it can only do that if it is told they exist.
  const waitingSkus: FloorWaitingSkus[] = waitingRows.map((r) => ({
    orderId: r.orderId,
    skus: waitingSkuMap.get(r.obdNumber) ?? [],
  }));

  // Rule 2's oil-paint subset — one more sequential await, and ONLY when the
  // trial is on. With the flag false this is a bare `[]`: no query is issued at
  // all, and buildOilGroups against an empty set produces no groups, so the
  // feature is gone rather than merely hidden. The field is always present, so
  // no caller's type moves with the flag.
  const oilSkus: FloorOilSkus[] = RULE2_ENABLED && !subset ? await oilSkusByOrder(waitingSkus) : [];

  return { mode, date: anchorIso, rows, windows, total: dueRows.length, waitingSkus, oilSkus };
}

// ── 3. HOLD ──────────────────────────────────────────────────────────────────

/**
 * The On hold tab's predicate — every held bill, all dates (a pure open state).
 * ONE definition, imported by getFloorHold below and by the tab counts
 * (lib/floor/counts.ts), so the count and the tab can never describe different
 * sets (FLOOR §10: never re-declare a predicate). The hide exclusion is AND-ed
 * on by each caller, exactly as the feed does.
 */
export function floorHoldWhere(): Prisma.ordersWhereInput {
  // 🔴 A SAP bill linked to a challan order ('challan_linked', Challan orders
  // slice 2, 2026-10-06) is never on the Hold tab, even if an SO-keyed writer
  // ever held it — it belongs to the Challan orders screen alone (design D9).
  // The same term reaches every reader of this predicate: the tab, its count
  // (lib/floor/counts.ts), the Freight Trips pool and marker, and the Tint
  // Manager's hold arm. workflowStage is NOT NULL, so no null arm (CORE §13).
  //
  // ARM 2 — PER INVOICE (Add invoices 6.1, 2026-10-19): a SPLIT OBD (it has a
  // seq > 1 row) with at least one HELD invoice row is on the tab too, whatever
  // its own status ('dispatch' while only partly held). Never a cancelled one.
  // 🔴 SPLIT ONLY, by the seq > 1 term: an unsplit row's "isHeld" drifted after
  // the v27.66 back-fill and is never read — orders."dispatchStatus" stays the
  // truth there. The held term rides the partial index order_invoices_held_idx.
  // Arm 1 is byte-for-byte what it was, so every unsplit answer is unchanged.
  return {
    isRemoved: false,
    ...NOT_CHALLAN_LINKED,
    OR: [
      { dispatchStatus: "hold" },
      {
        workflowStage: { not: "cancelled" },
        // 6.3 — a held invoice with its own CI is on the Cancel & CI tab, not here.
        AND: [
          { invoices: { some: { isHeld: true, ciReturns: { none: { isVoided: false } } } } },
          { invoices: { some: { seq: { gt: 1 } } } },
        ],
      },
    ],
  };
}

export async function getFloorHold(
  scope: FloorScope = "All",
  // OPTIONAL pre-computed hide-exclusion — see getFloorRail above. /api/floor/hold
  // is a single-call path today and passes nothing, so it is unchanged; the
  // parameter exists so a future caller that also needs the board cannot
  // accidentally reintroduce a second read.
  hideExclusion?: Prisma.ordersWhereInput,
  // LIVE FEED 7a — restrict the SAME query to these ids (lib/floor/rows.ts);
  // omitted → the full feed, unchanged.
  onlyIds?: number[],
  // OPTIONAL extra filter AND-ed onto the held set (2026-10-01, Tint Manager
  // tabs build step 7): the Tint Manager's Hold tab passes { orderType: "tint" }.
  // Floor passes nothing, so its query is byte-for-byte what it was.
  extraWhere?: Prisma.ordersWhereInput,
  // OPTIONAL (2026-10-30) — Floor's On hold tab only: also fill stopKey and the
  // SO (FloorHoldRow's three optional fields). stopKey costs no read (the
  // order's own scalars); the SO is the board's salesOfficerByOrder, batched.
  // Freight Trips and the Tint Manager pass nothing, so their rows and reads
  // are unchanged.
  opts: { floorExtras?: boolean } = {},
): Promise<FloorHoldRow[]> {
  const hide = hideExclusion ?? (await getHideExclusion());
  const holdTerms: Prisma.ordersWhereInput[] = onlyIds ? [floorHoldWhere(), hide, { id: { in: onlyIds } }] : [floorHoldWhere(), hide];
  if (extraWhere) holdTerms.push(extraWhere);
  const orders = await prisma.orders.findMany({
    where: { AND: holdTerms },
    include: {
      customer: { select: FLOOR_DEALER_SELECT },
      shipToOverrideCustomer: { select: FLOOR_DEALER_SELECT },
      // totalWeight added 2026-10-02 for the shared Hold table's Kg column.
      querySnapshot: { select: { articleTag: true, totalVolume: true, totalWeight: true } },
    },
  });

  const billTo = await billToByObd(orders.map((o) => o.obdNumber));

  // "Held since" = the hold EVENT's wall-clock time, not orders.heldAt (which is
  // the arrival date — see lib/floor/hold-log.ts). Identified by NOTE, never by a
  // sentinel toStage. Latest hold log per order wins, so a re-held bill reports
  // its most recent hold rather than a stale first one.
  // The SAME read also carries the note and the person (2026-10-02) for the
  // table's Held from / Held by — no extra query.
  const heldIds = orders.map((o) => o.id);
  const holdLogs =
    heldIds.length > 0
      ? await prisma.order_status_logs.findMany({
          where: { orderId: { in: heldIds }, note: { in: HOLD_LOG_NOTES } },
          orderBy: { createdAt: "desc" },
          select: {
            orderId: true,
            createdAt: true,
            note: true,
            changedById: true,
            changedBy: { select: { name: true } },
          },
        })
      : [];
  const latestHoldLog = new Map<number, (typeof holdLogs)[number]>();
  for (const log of holdLogs) {
    if (!latestHoldLog.has(log.orderId)) latestHoldLog.set(log.orderId, log);
  }

  // HELD FROM, the two cases the note alone cannot settle (2026-10-02). Each read
  // runs ONLY when it has ids to ask about; sequential awaits, read-only.
  //
  // (1) The telephonic note is written for a 'hold' tag AND for a 'ci' tag that
  //     fell back to a hold (lib/billing/telephonic-apply.ts). The tag says which.
  //     Joined by so_tag_matches.orderId — the bill's own id, never the SO text.
  const telephonicIds = Array.from(latestHoldLog.values())
    .filter((l) => l.note === TELEPHONIC_HOLD_NOTE)
    .map((l) => l.orderId);
  const ciTagIds = new Set<number>();
  if (telephonicIds.length > 0) {
    const matches = await prisma.so_tag_matches.findMany({
      where: { orderId: { in: telephonicIds } },
      select: { orderId: true, soTag: { select: { tag: true } } },
    });
    for (const m of matches) if (m.soTag.tag === "ci") ciTagIds.add(m.orderId);
  }
  // (2) No hold log at all: the enrichment holds before 2026-10-01 wrote none.
  //     The SO's NEWEST mail order (the one enrichment reads) on Hold → auto.
  //     mo_orders.dispatchStatus is capitalised ("Hold"), orders' is lowercase.
  const noLogSos = Array.from(
    new Set(
      orders
        .filter((o) => !latestHoldLog.has(o.id) && o.soNumber)
        .map((o) => o.soNumber as string),
    ),
  );
  const moHoldBySo = new Map<string, boolean>();
  if (noLogSos.length > 0) {
    const mos = await prisma.mo_orders.findMany({
      where: { soNumber: { in: noLogSos } },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      select: { soNumber: true, dispatchStatus: true },
    });
    for (const m of mos) {
      if (m.soNumber && !moHoldBySo.has(m.soNumber)) {
        moHoldBySo.set(m.soNumber, (m.dispatchStatus ?? "").toLowerCase() === "hold");
      }
    }
  }

  // TINT vs BASE — the Hold table wears the same word as the board (this feed's
  // rows are their own type, so it fills the field itself). Batched once,
  // predicate untouched, sequential await.
  const colourWorkByOrder = await getColourWorkByOrder(
    orders.map((o) => ({ orderId: o.id, smu: o.smu, orderType: o.orderType, manualTintEntry: o.manualTintEntry })),
  );

  // Add invoices Phase 4 — "n invoices" on a split OBD's one row.
  const invoiceCounts = await getInvoiceCounts(orders.map((o) => o.id));
  // 6.1 — a SPLIT OBD's invoices (one index-only read when none is split), and
  // the names of whoever held them. Its row carries the HELD ones (one drawn
  // row per held invoice, components/floor/hold-table.tsx); unsplit: [].
  const splitFacts = await loadSplitInvoiceRows(
    orders,
    new Map(orders.map((o) => [o.id, o.querySnapshot?.totalWeight ?? null] as const)),
  );
  const rowHolderIds = Array.from(
    new Set(
      Array.from(splitFacts.values())
        .flat()
        .map((r) => r.heldById)
        .filter((id): id is number => typeof id === "number"),
    ),
  );
  const rowHolders =
    rowHolderIds.length > 0
      ? await prisma.users.findMany({ where: { id: { in: rowHolderIds } }, select: { id: true, name: true } })
      : [];
  const rowHolderName = new Map(rowHolders.map((u) => [u.id, u.name]));

  // Typed ship-to areas (step 7A) — no read when none is typed.
  const typedAreas = await typedAreasById(orders);
  // v27.81 — each split OBD's invoice rows with their own ship-to.
  const splitRows = await withPartShipTo(orders, splitFacts, typedAreas);

  // Floor's On hold tab only (opts.floorExtras): whose bill it is — the
  // board's own helper, the same rule and the same batched reads.
  const salesOfficers = opts.floorExtras ? await salesOfficerByOrder(orders) : null;

  const rows: FloorHoldRow[] = [];
  for (const order of orders) {
    const ship = floorShipTo(order, typedAreas);
    const { dealer, area, deliveryType } = ship;
    if (!inScope(deliveryType, scope)) continue;

    // Fallback ladder. A bill with no hold log at all is almost always an
    // ENRICHMENT hold from before 2026-10-01 (app/api/import/obd/route.ts stamped
    // heldAt but wrote no order_status_logs row until e1da66f0), applied at import — so the
    // arrival date is a genuinely close approximation, not a guess. It is still
    // tagged `approx` and rendered with a "~" so it can never silently read as a
    // recorded "held today". Neither available → `unknown`, its own trailing band.
    const holdLog = latestHoldLog.get(order.id) ?? null;
    const logAt = holdLog?.createdAt ?? null;
    const heldSinceSource: HeldSinceSource = logAt ? "log" : order.heldAt ? "approx" : "unknown";
    const heldSince = (logAt ?? order.heldAt)?.toISOString() ?? null;

    // Held from / held by — lib/floor/hold-log.ts owns the labels and the
    // "System" rule; this only picks the inputs.
    const logNote = holdLog?.note ?? null;
    let heldFrom: HoldSourceLabel;
    if (logNote !== null) {
      heldFrom =
        logNote === TELEPHONIC_HOLD_NOTE && ciTagIds.has(order.id)
          ? "Billing · CI"
          : (HOLD_SOURCE_BY_NOTE[logNote] ?? "Unknown");
    } else {
      heldFrom = order.soNumber && moHoldBySo.get(order.soNumber) ? "Auto (mail order)" : "Unknown";
    }
    // Held by — THE display rule, in one place (owner 2026-10-02): the person
    // when known; "System" whenever the hold is automatic (heldByLabel's import
    // notes, OR a mail-order hold with no log row — the pre-2026-10-01 ones);
    // null ("—" on screen) only when nothing is known.
    const heldByName =
      heldByLabel(logNote, holdLog?.changedById ?? null, holdLog?.changedBy?.name ?? null) ??
      (heldFrom === "Auto (mail order)" ? "System" : null);
    const weight = order.querySnapshot?.totalWeight ?? null;

    // 6.1 — a split OBD: its held invoices, each with its holder's name. Its
    // "held since" / "held by" are the LATEST held invoice's own (the row's
    // wall-clock heldAt), and "held from" is Floor while only partly held (only
    // holdRows holds part of an OBD). No held row at all (an OBD held before
    // 6.1 whose rows were never mirrored) → drawn as one OBD row, as before.
    const all = (splitRows.get(order.id) ?? []).map((r) => ({
      ...r,
      heldByName: r.heldById !== null && r.heldById !== undefined ? rowHolderName.get(r.heldById) ?? null : null,
    }));
    const heldInv = all.filter((r) => r.isHeld === true);
    const latestHeld = heldInv
      .filter((r) => r.heldAt)
      .sort((a, b) => (b.heldAt as string).localeCompare(a.heldAt as string))[0];
    const perInvoice = heldInv.length > 0;
    const partly = perInvoice && order.dispatchStatus !== "hold";

    const holdRow: FloorHoldRow = {
      orderId: order.id,
      obdNumber: order.obdNumber,
      isHand: order.handAt !== null,
      isSample: order.sampleAt !== null,
      // CHALLAN pill (2026-10-07) — a scalar the `include` already brings.
      isChallanOrder: order.isChallanOrder,
      // OBD pill (2026-10-16) — a scalar the `include` already brings.
      isObdImport: order.isObdImport,
      dealerName: ship.dealerName,
      billToName: billTo.get(order.obdNumber) ?? null,
      isShipToOverride: ship.isShipToOverride,
      smu: order.smu,
      route: area?.primaryRoute?.name ?? null,
      area: area?.name ?? null,
      deliveryType,
      isKeyCustomer: dealer?.isKeyCustomer ?? false,
      priorityLevel: order.priorityLevel,
      isTint: order.orderType === "tint",
      colourWork: colourWorkByOrder.get(order.id) ?? null,
      volumeLitres: order.querySnapshot?.totalVolume ?? null,
      articleTag: order.querySnapshot?.articleTag ?? null,
      obdDateTime: (order.obdEmailDate ?? order.orderDateTime)?.toISOString() ?? null,
      heldAt: order.heldAt?.toISOString() ?? null,
      heldSince: latestHeld ? (latestHeld.heldAt as string) : heldSince,
      heldSinceSource: latestHeld ? "log" : heldSinceSource,
      // Search-only (2026-09-29): scalars the `include` already brought.
      invoiceNo: order.invoiceNo ?? null,
      soNumber: order.soNumber ?? null,
      dealerInMaster: dealer != null,
      // The shared Hold table (2026-10-02) — all from rows already read.
      invoiceDate: order.invoiceDate ? order.invoiceDate.toISOString() : null,
      weightKg: weight !== null && weight > 0 ? weight : null,
      isGift: isGiftBill(order.materialType),
      heldFrom: partly ? "Floor" : heldFrom,
      heldById: latestHeld ? (latestHeld.heldById ?? null) : (holdLog?.changedById ?? null),
      heldByName: latestHeld ? latestHeld.heldByName : heldByName,
      invoiceCount: invoiceCounts.get(order.id) ?? 1,
      invoiceRows: perInvoice ? all : [],
      // v27.81 rule 6 — "2 shops" over ALL its invoices (absent below 2).
      ...shopCountField(splitRows.get(order.id)),
      ...(salesOfficers
        ? {
            stopKey: computeDropKey(order),
            salesOfficerName: salesOfficers.get(order.id)?.name ?? null,
            salesOfficerSource: salesOfficers.get(order.id)?.source ?? null,
            // Hold by division (2026-11-30) — no read: order.smu is already here.
            smuCode: order.smu !== null ? (SMU_CODE_BY_NAME[order.smu] ?? null) : null,
          }
        : {}),
    };
    // Narrowed to the HELD invoices: their litres / kg, every invoice kept in
    // invoiceRowsAll for "k/n" and the away chip. The same object when all are held.
    rows.push(perInvoice ? narrowToHeld(holdRow) : holdRow);
  }

  // Recent first by default (design §8) — on heldSince, the real hold moment.
  // Unknown-held rows sink last (the tab bands them separately anyway).
  // The comparator lives in lib/floor/sort.ts (2026-09-30) so the live-merge
  // re-sort after a row patch uses the SAME rule — identical logic, moved.
  rows.sort(compareHoldRows);

  return rows;
}

// ── 4. CANCEL & CI (today only — was "Cancelled", design §9) ─────────────────
//
// 2026-09-22: TWO kinds of row, one list, newest first (FloorCancelledRow):
//   a) "ci"     — ci_returns raised today, ANY source (widened 2026-09-24 from
//                 'floor' only), not voided, not a draft, createdAt in today
//                 (IST), and ONLY where the bill is cancelled. createdAt, NOT
//                 closedAt: a CI billing closes today stays on the list,
//                 reading "Closed by billing". Each carries a source chip.
//   b) "cancel" — orders still at `cancelled` whose latest cancel log is today,
//                 EXCLUDING any order that has a row in (a) — a floor CI also
//                 cancels its bill (app/api/floor/ci/route.ts), and that bill
//                 is one CI row, not a CI row plus a cancel row.
//
// 🔴 TODAY IS IN SQL NOW. The old feed loaded EVERY cancelled order ever and
// filtered to today in JS; both reads here are fenced by getISTDayRange(), and
// the orders read is by id.
//
// SELECT-only, sequential awaits, never prisma.$transaction (CORE §3). The hide
// exclusion is AND-merged into the orders read, so a hidden bill drops out of
// both kinds.

/** The Cancel & CI tab's source chip (design §3.7). auto_bill_only splits by
 *  who asked for it: a mail order's CI mark (Billing) or the Telephonic tab. */
function ciSourceLabelOf(source: CiSource, fromMailOrder: boolean): CiSourceLabel {
  switch (source) {
    case "floor":
      return "Floor";
    case "auto_finding":
      return "Auto";
    case "auto_bill_only":
      return fromMailOrder ? "Billing" : "Telephonic";
    case "manual":
      return "Manual";
  }
}

export async function getFloorCancelled(
  scope: FloorScope = "All",
  // OPTIONAL pre-computed hide-exclusion — see getFloorHold above. Same story:
  // /api/floor/cancelled passes nothing and is unchanged.
  hideExclusion?: Prisma.ordersWhereInput,
  // LIVE FEED 7a — restrict BOTH membership reads (today's CIs, today's cancel
  // logs) to these order ids (lib/floor/rows.ts). Every later step is per order,
  // so the rows are exactly the full feed's rows for those ids. Omitted → the
  // full feed, unchanged.
  onlyIds?: number[],
  // OPTIONAL extra filter AND-ed onto the orders read (2026-10-01, tabs build
  // step 7) — the Tint Manager's CI tab passes { orderType: "tint" }. Floor
  // passes nothing, so its rows are exactly what they were.
  extraWhere?: Prisma.ordersWhereInput,
  // OPTIONAL IST day "YYYY-MM-DD" (2026-10-02, the Tint Manager's history): the
  // same feed for a PAST day. Omitted → today, exactly as before (Floor passes nothing).
  date?: string,
  // OPTIONAL (2026-10-06, Floor search): ANY DATE, for these `onlyIds` only —
  // the search jumps to a bill cancelled or returned weeks ago and needs it in
  // THIS row shape. Honoured ONLY together with `onlyIds` (never a whole-history
  // read). It drops the day fence from both reads, lists a live CI on a bill
  // that is NOT cancelled (the search's "has a live CI" rule), and gives a
  // cancelled bill with no cancel log a cancel row of its own (by · when from
  // the order's updatedAt — the nearest fact there is). Omitted → unchanged.
  anyDate?: boolean,
): Promise<FloorCancelledRow[]> {
  const hide = hideExclusion ?? (await getHideExclusion());
  const today = getISTDayRange(date);
  const idFilter = onlyIds ? { orderId: { in: onlyIds } } : {};
  const allDates = anyDate === true && onlyIds !== undefined;
  const dayFence = allDates ? {} : { createdAt: { gte: today.start, lt: today.end } };

  // ── a) Today's CIs on CANCELLED bills — EVERY source ─────────────────────
  // Widened 2026-09-24 (design web-update-2026-09-24-billing-mo-actions.md §3.7,
  // re-gate R5): was `source: 'floor'` only. Now any source, but ONLY where the
  // bill itself is cancelled — a floor CI, a billing / Telephonic bill-only CI
  // (the import cancels those bills), or a hand-raised one on a bill later
  // cancelled. An auto-finding CI on a bill that still ships is NOT listed.
  const cis = await prisma.ci_returns.findMany({
    where: {
      ...idFilter,
      isVoided: false,
      status: { not: "draft" },
      ...dayFence,
      order: allDates ? { isRemoved: false } : { workflowStage: "cancelled", isRemoved: false },
    },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    select: {
      orderId: true,
      ciNumber: true,
      status: true,
      source: true,
      invoiceNo: true,
      reasonLabel: true,
      reasonRemark: true,
      createdAt: true,
      supervisor: { select: { name: true } },
    },
  });
  // One per bill — the newest. Every raiser refuses a second live CI, so this
  // only matters if billing voided one and another was raised.
  const ciByOrder = new Map<number, (typeof cis)[number]>();
  for (const c of cis) if (!ciByOrder.has(c.orderId)) ciByOrder.set(c.orderId, c);

  // ── a2) PER-INVOICE CIs (Add invoices 6.3, 2026-10-19) ───────────────────
  // A CI on ONE invoice of a SPLIT OBD (orderInvoiceId set, the OBD has a seq > 1
  // row) does not cancel the OBD, so (a) — cancelled bills only — never sees it.
  // Today's, not voided, not a draft, the OBD not cancelled. Drawn as the OBD's
  // row with ONE line PER CI'd INVOICE (components/floor/cancelled-tab.tsx).
  // An OBD (a) already lists keeps (a)'s row. Unsplit: never matches.
  const invCis = await prisma.ci_returns.findMany({
    where: {
      ...idFilter,
      isVoided: false,
      status: { not: "draft" },
      ...dayFence,
      orderInvoiceId: { not: null },
      order: { isRemoved: false, workflowStage: { not: "cancelled" }, invoices: { some: { seq: { gt: 1 } } } },
    },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    select: {
      orderId: true,
      orderInvoiceId: true,
      ciNumber: true,
      status: true,
      source: true,
      reasonLabel: true,
      reasonRemark: true,
      createdAt: true,
      supervisor: { select: { name: true } },
    },
  });
  const invCisByOrder = new Map<number, (typeof invCis)[number][]>();
  for (const c of invCis) {
    if (ciByOrder.has(c.orderId)) continue;
    const list = invCisByOrder.get(c.orderId) ?? [];
    list.push(c);
    invCisByOrder.set(c.orderId, list);
  }

  // auto_bill_only is shared by two raisers: Billing (a mail order's CI mark —
  // the matching tag has fromMailOrder) and Telephonic. ONE batched read tells
  // them apart: the match rows for these bills, with their tag's flag.
  const billOnlyOrderIds = Array.from(ciByOrder.values())
    .filter((c) => asCiSource(c.source) === "auto_bill_only")
    .map((c) => c.orderId);
  const fromMailOrderByOrder = new Set<number>();
  if (billOnlyOrderIds.length > 0) {
    const tagMatches = await prisma.so_tag_matches.findMany({
      where: { orderId: { in: billOnlyOrderIds }, soTag: { fromMailOrder: true } },
      select: { orderId: true },
    });
    for (const m of tagMatches) fromMailOrderByOrder.add(m.orderId);
  }

  // ── b) Today's cancel logs ───────────────────────────────────────────────
  // "Latest cancel log is today" ⇔ "there is a cancel log today": a later
  // one could only be later today. Newest first, so the first per order wins.
  const logs = await prisma.order_status_logs.findMany({
    where: { ...idFilter, toStage: "cancelled", ...dayFence },
    orderBy: { createdAt: "desc" },
    select: { orderId: true, createdAt: true, note: true, changedBy: { select: { name: true } } },
  });
  const cancelByOrder = new Map<number, { createdAt: Date; note: string | null; name: string | null }>();
  for (const l of logs) {
    if (ciByOrder.has(l.orderId) || cancelByOrder.has(l.orderId)) continue;
    cancelByOrder.set(l.orderId, { createdAt: l.createdAt, note: l.note, name: l.changedBy?.name ?? null });
  }

  // ── The orders behind both, in one read ──────────────────────────────────
  // Any date: every asked-for id is read, so a cancelled bill with no cancel log
  // still gets its row (the no-log fallback below).
  const ids = allDates
    ? Array.from(new Set(onlyIds ?? []))
    : Array.from(
        new Set([...Array.from(ciByOrder.keys()), ...Array.from(cancelByOrder.keys()), ...Array.from(invCisByOrder.keys())]),
      );
  if (ids.length === 0) return [];
  const orders = await prisma.orders.findMany({
    where: { AND: extraWhere ? [{ id: { in: ids }, isRemoved: false }, hide, extraWhere] : [{ id: { in: ids }, isRemoved: false }, hide] },
    include: {
      customer: { select: FLOOR_DEALER_SELECT },
      shipToOverrideCustomer: { select: FLOOR_DEALER_SELECT },
      // totalWeight is the board's own kg source (getFloorBoard's `weightKg`).
      querySnapshot: { select: { articleTag: true, totalVolume: true, totalWeight: true } },
    },
  });

  // TINT vs BASE — see the Hold feed above. A cancelled bill keeps whatever was
  // true of it: the record should read the same after cancellation as before.
  const colourWorkByOrder = await getColourWorkByOrder(
    orders.map((o) => ({ orderId: o.id, smu: o.smu, orderType: o.orderType, manualTintEntry: o.manualTintEntry })),
  );
  const billTo = await billToByObd(orders.map((o) => o.obdNumber));
  // Add invoices Phase 4 — "n invoices" on a split OBD's one row.
  const invoiceCounts = await getInvoiceCounts(orders.map((o) => o.id));
  // 6.3 — the invoices of the OBDs with a per-invoice CI (no read when none).
  const ciSplitOrders = orders.filter((o) => invCisByOrder.has(o.id));
  const ciSplitFacts =
    ciSplitOrders.length > 0
      ? await loadSplitInvoiceRows(
          ciSplitOrders,
          new Map(ciSplitOrders.map((o) => [o.id, o.querySnapshot?.totalWeight ?? null] as const)),
        )
      : new Map<number, InvoiceRowFacts[]>();

  // Typed ship-to areas (step 7A) — no read when none is typed.
  const typedAreas = await typedAreasById(orders);
  // v27.81 — the CI'd split OBDs' invoice rows with their own ship-to, and the
  // "2 shops" count of every cancelled row (cancel is per OBD: the row keeps
  // the OBD's ship-to, plan §D.2). ONE read for the count; none on an empty list.
  const ciSplitRows = await withPartShipTo(orders, ciSplitFacts, typedAreas);
  const shopCounts = await loadShopCounts(orders);

  const rows: FloorCancelledRow[] = [];
  for (const order of orders) {
    const ci = ciByOrder.get(order.id) ?? null;
    let cancel = ci === null ? cancelByOrder.get(order.id) ?? null : null;
    if (cancel === null && ci === null && allDates && order.workflowStage === "cancelled") {
      cancel = { createdAt: order.updatedAt, note: null, name: null };
    }
    // 6.3 — the OBD's per-invoice CIs (only when (a) has no row for it).
    const invList = ci === null ? invCisByOrder.get(order.id) ?? [] : [];
    // A cancel row is a bill that is STILL cancelled — one cancelled and then
    // restored today has a log today but is back on the board.
    if (cancel !== null && order.workflowStage !== "cancelled") cancel = null;
    if (ci === null && cancel === null && invList.length === 0) continue;

    const ship = floorShipTo(order, typedAreas);
    const { dealer, area, deliveryType } = ship;
    if (!inScope(deliveryType, scope)) continue;

    const party = {
      orderId: order.id,
      obdNumber: order.obdNumber,
      isHand: order.handAt !== null,
      isSample: order.sampleAt !== null,
      // CHALLAN pill (2026-10-07) — a scalar the `include` already brings.
      isChallanOrder: order.isChallanOrder,
      // OBD pill (2026-10-16) — a scalar the `include` already brings.
      isObdImport: order.isObdImport,
      dealerName: ship.dealerName,
      billToName: billTo.get(order.obdNumber) ?? null,
      isShipToOverride: ship.isShipToOverride,
      // The ship-to PAIR, exactly as getFloorBoard fills it.
      customerName: order.customer?.customerName ?? null,
      shipToOverrideName: ship.shipToOverrideName,
      smu: order.smu,
      route: area?.primaryRoute?.name ?? null,
      area: area?.name ?? null,
      deliveryType,
      isKeyCustomer: dealer?.isKeyCustomer ?? false,
      priorityLevel: order.priorityLevel,
      isTint: order.orderType === "tint",
      colourWork: colourWorkByOrder.get(order.id) ?? null,
      volumeLitres: order.querySnapshot?.totalVolume ?? null,
      weightKg: order.querySnapshot?.totalWeight ?? null,
      articleTag: order.querySnapshot?.articleTag ?? null,
      // The tab's own display-date rule, unchanged.
      obdDateTime: (order.obdEmailDate ?? order.orderDateTime)?.toISOString() ?? null,
      // Search-only (2026-09-29) — never displayed.
      soNumber: order.soNumber ?? null,
      dealerInMaster: dealer != null,
      invoiceCount: invoiceCounts.get(order.id) ?? 1,
      ...((shopCounts.get(order.id) ?? 1) > 1 ? { shopCount: shopCounts.get(order.id) } : {}),
    };

    if (ci !== null) {
      rows.push({
        ...party,
        action: "ci",
        // 🔴 LIVE FIRST, the CI's snapshot as the fallback — never the reverse
        // (CLAUDE_CI §5; the same rule toBoardRow applies on /ci).
        invoiceNo: order.invoiceNo ?? ci.invoiceNo,
        reason: ci.reasonLabel,
        remark: ci.reasonRemark,
        ciNumber: ci.ciNumber,
        // submitted / returned_to_floor → with billing; closed → closed.
        ciStatus: asCiStatus(ci.status) === "closed" ? "closed" : "with_billing",
        ciSourceLabel: ciSourceLabelOf(asCiSource(ci.source), fromMailOrderByOrder.has(order.id)),
        byName: ci.supervisor?.name ?? null,
        at: ci.createdAt.toISOString(),
      });
    } else if (invList.length > 0) {
      // 6.3 — ONE line per CI'd invoice: newest CI per invoice row.
      const all = ciSplitRows.get(order.id) ?? [];
      const byRow = new Map<number, (typeof invList)[number]>();
      for (const c of invList) if (c.orderInvoiceId !== null && !byRow.has(c.orderInvoiceId)) byRow.set(c.orderInvoiceId, c);
      const ciRows = all.filter((r) => byRow.has(r.id));
      const lineOf = (c: (typeof invList)[number]) => ({
        ciNumber: c.ciNumber,
        ciStatus: (asCiStatus(c.status) === "closed" ? "closed" : "with_billing") as "closed" | "with_billing",
        ciSourceLabel: ciSourceLabelOf(asCiSource(c.source), false),
        reason: c.reasonLabel,
        remark: c.reasonRemark,
        byName: c.supervisor?.name ?? null,
        at: c.createdAt.toISOString(),
      });
      const first = invList[0];
      const head = lineOf(first);
      const firstRow = all.find((r) => r.id === first.orderInvoiceId) ?? null;
      const withInvoices = {
        ...party,
        action: "ci" as const,
        invoiceNo: firstRow?.invoiceNo ?? order.invoiceNo,
        ...head,
        invoiceRows: all,
        invoiceCis: ciRows.map((r) => ({ invoiceRowId: r.id, ...lineOf(byRow.get(r.id)!) })),
      };
      // Narrowed to the CI'd invoices: their litres / kg, every invoice kept
      // in invoiceRowsAll for "k/n".
      rows.push(narrowToInvoiceIds(withInvoices, ciRows.map((r) => r.id)));
    } else if (cancel !== null) {
      const { reason, remark } = parseCancelNote(cancel.note);
      rows.push({
        ...party,
        action: "cancel",
        invoiceNo: order.invoiceNo,
        reason,
        remark,
        ciNumber: null,
        ciStatus: null,
        ciSourceLabel: null,
        byName: cancel.name,
        at: cancel.createdAt.toISOString(),
      });
    }
  }

  // Shared with the live-merge re-sort (lib/floor/sort.ts) — identical logic, moved.
  rows.sort(compareCancelledRows);
  return rows;
}
