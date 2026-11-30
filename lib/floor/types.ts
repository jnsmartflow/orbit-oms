// Floor Control — data-layer row/card shapes for the four feeds.
// Reuses Picking's PickingQueueRow for the floor board (so lib/picking/sort.ts's
// spine applies unchanged) and its SortRule; the rail/hold/cancelled feeds have
// their own shapes. No component or DB code here — pure types.

import type { PickingQueueRow, SortRule } from "@/lib/picking/types";
import type { ColourWork } from "@/lib/picking/colour-work";
import type { HeldSinceSource, HoldSourceLabel } from "./hold-log";
import type { InvoicePartner } from "./invoice-pairs";
import type { FloorInvoiceRow } from "./invoice-rows";

export type { SortRule };

// Delivery-type scope (design §5.1). "All" means no filter.
// "IGT / Cross" (owner, 2026-09-29) is ONE tab covering TWO delivery types —
// it replaced the "IGT" tab. A scope key is therefore NOT always a type name:
// read the types a tab covers from `scopeTypes` (lib/floor/scope.ts), never by
// comparing a type name to the key.
export type FloorScope = "All" | "Local" | "Upcountry" | "IGT / Cross";

// Render-time slot suggestion — what the left-rail Release button offers.
// Null (elsewhere) means the UI shows grey "Set slot".
export interface SlotSuggestion {
  windowTime: string; // "10:30" | "12:30" | "16:00" | "18:00"
  targetDate: string; // ISO date-only, e.g. "2026-07-27"
  ruleId: string;     // engine rule id (audit/debug)
}

// Tint state for a rail card's strip (design §6.3). null on non-tint bills.
export type TintStage = "waiting" | "assigned" | "mixing" | "ready";

/** Where a bill's Sales Officer came from (FloorBoardRow.salesOfficerSource):
 *  `mail` = the mail order's soName · `telecaller` = a depot mailbox sent it ·
 *  `master` = customer master (divisions 74 / 77, the challan's cascade). */
export type FloorSalesOfficerSource = "mail" | "telecaller" | "master";
export interface TintState {
  stage: TintStage;
  shadesDone: number;         // non-cancelled splits at tinting_done
  shadesTotal: number;        // non-cancelled splits
  operatorName: string | null;
  // TRUE when the order has ANY order_splits rows at all, counted BEFORE the
  // cancelled filter. Do NOT infer "full OBD" from shadesTotal === 0: an order
  // whose splits were ALL cancelled also reports 0 and would be misread as a
  // full OBD — sending it down the whole-order completion path, where it has no
  // tint_assignments row to anchor to.
  hasSplits: boolean;
  // Whole-order tint completion — tint_assignments.completedAt (latest row when
  // an order has more than one). null means either not finished yet, or a SPLIT
  // order, whose completion lives per-split on order_splits.completedAt with no
  // single whole-order moment (out of v1 scope).
  //
  // ISO string, not Date, for the same reason obdDateTime is: FloorRailCard is
  // the /api/floor/board PAYLOAD type, and JSON serialises a Date to an ISO
  // string in transit — so a Date here would promise the client something it
  // never receives. getFloorRail keeps the real Date internally for the engine
  // call and serialises only on the way onto this object.
  completedAt: string | null; // ISO
}

// Party + flags block shared by the rail / hold / cancelled rows.
export interface FloorPartyFields {
  /** Hand — the dealer collects (orders.handAt set, 2026-09-24). Never a
   *  dispatchStatus value; drives the ✋ HAND chip (UI in build step 6b). */
  isHand: boolean;
  /** SAMPLE — orders.sampleAt set (2026-10-24, v27.77). Drives the SAMPLE pill. */
  isSample: boolean;
  /** An ORB order (orders.isChallanOrder, 2026-10-07) — drives the CHALLAN pill. */
  isChallanOrder: boolean;
  /** An OBD import (orders.isObdImport, v27.68) — drives the OBD pill + filter flag. */
  isObdImport: boolean;
  dealerName: string;         // effective ship-to (shipToOverrideCustomer ?? customer)
  billToName: string | null;  // bill-to dealer (import_raw_summary.billToCustomerName)
  isShipToOverride: boolean;
  smu: string | null;         // for the site-vs-shop rule (design §7.5)
  route: string | null;
  area: string | null;
  deliveryType: string | null;
  isKeyCustomer: boolean;
  priorityLevel: number;
  isTint: boolean;
  /**
   * TINT / BASE / say nothing — lib/picking/colour-work.ts owns the rule.
   *
   * ⚠ NOT `isTint`. That flag is `orderType === "tint"` and stays true on a bill
   * the Tint Manager closed as "Base — No Tint", so it calls a stock-colour bill
   * tinted. Anything a human READS comes from this field; `isTint` remains the
   * answer to "did it go through the tint rail", which the filters still ask.
   */
  colourWork: ColourWork | null;
  volumeLitres: number | null;
  articleTag: string | null;
  obdDateTime: string | null; // ISO
}

// Left rail card — "needs your decision".
export interface FloorRailCard extends FloorPartyFields {
  orderId: number;
  obdNumber: string;
  workflowStage: string;
  // The card headline is the ORIGINAL ship-to (orders.customer), and the
  // ship line is the override target (shipToOverrideCustomer) — distinct from
  // FloorPartyFields.dealerName, which is the EFFECTIVE dealer (override ??
  // customer) and would lose the original name on a redirect (04-card-spec §4).
  customerName: string | null;
  shipToOverrideName: string | null;
  // True when obdDateTime (above, on FloorPartyFields) is the EMAIL clock
  // (orders.orderDateTime) rather than SAP's own punch clock
  // (orders.obdEmailDate) — see lib/floor/format.ts resolveFloorDisplayDate().
  isEmailTime: boolean;
  ageDays: number;            // days since arrival (carried-over tag); 0 = today
  // True when two or more live orders carry this bill's soNumber AND Billing has
  // not approved the group (an active All OK covering every current twin,
  // 2026-09-27). Same field and same rule as PickingQueueRow.hasDuplicateSo —
  // Picking owns the rule (lib/picking/duplicate-so.ts), Billing only decides.
  // ⚠ This card type belonged to the decision rail, retired 2026-09-13 (FLOOR
  // §9c); no feed builds it now. FloorBoardRow inherits the field from the
  // picking row. A BOOLEAN ONLY: `soNumber` stays off this payload by design.
  hasDuplicateSo: boolean;
  tint: TintState | null;
  suggestion: SlotSuggestion | null;
  // A human pre-set slot on a still-un-released bill (design §4.16 / §6.3 tint
  // pre-set) — displayed on the Slot button. null when none.
  presetWindowTime: string | null;
  presetTargetDate: string | null;
}

// Floor board row — extends the picking row so the spine sort applies as-is.
// Floor-only extras added on top (smu + bill-to for the §7.5 marker).
export interface FloorBoardRow extends PickingQueueRow {
  /**
   * The bill has LEFT THE DEPOT — workflowStage `dispatched`, rank 100.
   *
   * 🔴 ONLY A HISTORY ROW IS EVER TRUE HERE. The live board predicate
   * (`floorLiveBaseWhere`) does not admit rank 100 and must never be widened to;
   * only `FLOOR_HISTORY_STAGES` does. A true value on a live row would mean the
   * live predicate has been widened and a shipped bill is back on the floor.
   *
   * ⚠ FLOOR’S `isChecked` IS WIDER THAN PICKING’S, AND THIS IS WHY. The inherited
   * field is documented on PickingQueueRow as "True at exactly PICK_CHECKED",
   * and lib/picking/queue.ts still sets it that way. getFloorBoard sets it true
   * for `dispatched` as well, because a shipped bill WAS checked and a history
   * row reporting otherwise would show finished work as untouched. The two
   * payloads therefore answer "isChecked" slightly differently on purpose; this
   * field is what lets a Floor surface tell the two apart when it needs to.
   *
   * ⚠ DECLARED HERE, NOT ON PickingQueueRow — the same boundary `smu`,
   * `billToName`, the ship-to pair and `tripDropId` sit on (FLOOR §1: Floor is a
   * CALLER of Picking; widen the Floor type, never the Picking one).
   */
  isDispatched: boolean;
  /**
   * SAP material type GIFTS (lib/orders/gift.ts, owner 2026-09-22). A gift's
   * litres and kilos are placeholders: `sumLitres` / `sumWeightKg` leave it out
   * of every total and the row wears a GIFT pill. It still counts as a bill and
   * as a stop. Floor-only, like `isDispatched` — never on PickingQueueRow.
   */
  isGift: boolean;
  /**
   * WHERE THIS BILL IS IN THE TINT ROOM — `null` on every plain order
   * (2026-09-13).
   *
   * 🔴 ONE EXPLICIT PHASE, NOT TWO MORE BOOLEANS, AND THE REASON IS A BUG THAT
   * HAS BITTEN THREE TIMES. `lib/workflow-stages.ts` warns that a new stage is
   * `false` on every existing boolean, so an inline `!isAssigned && !isDone`
   * silently reads it as "still waiting" — which is exactly what happened to
   * `pick_done`, then `pick_checked`, then `dispatched`. A pair of
   * `isTintPending` / `isTinting` flags would rebuild that trap for the fourth
   * time: add a tint stage tomorrow and it reads as a plain waiting bill again.
   * A single named phase cannot do that — an unmapped stage produces an
   * unmapped VALUE, which is visible, rather than a false, which is not.
   *
   * The four values, derived server-side from `orders.workflowStage` in the
   * row builder (lib/floor/queries.ts) and nowhere else:
   *   "pending"  — pending_tint_assignment. Nobody has been given the shades.
   *   "assigned" — tint_assigned. An operator has it and has not started.
   *   "tinting"  — tinting_in_progress. On the mixer. A PAUSED job lives here
   *                too: pause/resume write the assignment row and never the
   *                order's stage (CLAUDE_TINT §5), so the stage cannot tell a
   *                paused job from a running one and this value must not claim
   *                to. The pause is carried SEPARATELY on `tintPause` below,
   *                which turns the pill into "Tint paused"; this phase stays
   *                "tinting" so Billing Print and the Cancel form's stage
   *                mapping (both keyed on it) are unchanged.
   *                2026-10-28: paused now has its own pill — do not revert to plain Tinting.
   *   "done"     — a tint bill past all four tint stages. NOT "it was tinted"
   *                — it is "the tint room has no more claim on it", which is the
   *                question the floor is asking.
   *
   * ⚠ "assigned" SPLIT OUT OF "tinting" ON 2026-09-14. The two were merged, so
   * a bill sitting untouched in an operator's queue rendered the same pill as
   * one actually on the mixer — the board claimed work was happening when it
   * may not have been. Same shape of lie as the grey "Waiting" this whole enum
   * was introduced to fix, one level down.
   *
   * ⚠ IT DOES NOT SAY WHOSE HANDS THE BILL IS IN. A tint bill with a picker is
   * `tintPhase: "done"` AND `isAssigned: true`, and `rowStatus` reads the
   * picking booleans FIRST — so the pill says "With picker", not "Tint done".
   * The phase is the tint room's answer; the booleans are the floor's, and the
   * floor's outranks it once a picker has the bill.
   *
   * ⚠ DECLARED HERE, NOT ON PickingQueueRow — the same boundary `isDispatched`
   * above, `smu`, `billToName` and `tripDropId` sit on. Widening the shared
   * interface would force every Picking construction site to fill a field that
   * screen has no use for (FLOOR §1: Floor is a CALLER of Picking).
   */
  tintPhase: "pending" | "assigned" | "tinting" | "done" | null;
  /**
   * When the tint room finished with it — `tint_assignments.completedAt`, the
   * LATEST whole-order row (2026-09-14). Null on a plain order, and on a tint
   * bill nobody has finished.
   *
   * 🔴 THE ONE TINT FIELD THE BOARD PAYS FOR, and it was measured before it was
   * added. The board query reads `tint_assignments` for this and nothing else:
   * ONE extra statement (20 on the orders fetch, 60 on the whole call), whose
   * own EXPLAIN ANALYZE is 0.05 ms, and whose wall-clock delta is below the
   * measurement floor on this link — interleaved n=8, alternating lead, it came
   * out at -46 ms, i.e. indistinguishable. Prisma emits a separate SELECT for a
   * relation rather than a SQL JOIN, so the board's own query plan is
   * byte-identical either way.
   *
   * ⚠ EVERYTHING ELSE ABOUT THE TINT ROOM STAYS OFF THIS ROW — except the
   * pause (`tintPause` below, 2026-10-28), whose `status` + `lastPausedAt`
   * ride on this same select at no extra statement. Operator, start and shade
   * progress are on the detail panel, which pays a round trip on click, and the
   * operator name is on the Tinting tab's own tab-scoped route. This field is
   * here only because a pill with no time beside three pills that have one
   * reads as broken.
   *
   * ⚠ NO FALLBACK. When it is null the pill renders no time. `order_status_logs`
   * records the stage change out of `tinting_in_progress` and could stand in,
   * but it is a transition log rather than the completion stamp, and a
   * plausible-looking wrong clock is worse than none. Live check 2026-09-14:
   * 976 of 976 finished whole-order assignments carry the real value, so the
   * null case is rare by construction rather than by hope.
   */
  tintCompletedAt: string | null;
  /**
   * The operator's CURRENT pause on this bill — null unless the bill is at
   * `tinting_in_progress` AND its latest whole-OBD assignment is
   * TINT_STATUS_PAUSED (2026-10-28). Turns the solid pink Tinting pill into the
   * amber "Tint paused" one; the status itself stays `tinting`, so every count
   * and bar is unchanged.
   *
   * The pause is the assignment's OPEN `tint_pause_events` row (resumedAt null,
   * newest pausedAt) — the same row resume/route.ts closes. Read in ONE batched
   * query after the board fetch, and only when some row is paused.
   *
   * 🔴 THE STAGE CHECK IS THE POINT. A leftover `paused` assignment sits on a
   * long-dispatched bill; only `tinting_in_progress` lets a pause through.
   */
  tintPause: FloorTintPause | null;
  smu: string | null;
  billToName: string | null;
  // The ship-to PAIR, mirroring FloorRailCard above: `customerName` is the
  // ORIGINAL ship-to (orders.customer) and `shipToOverrideName` is the redirect
  // target (shipToOverrideCustomer). Both are distinct from
  // PickingQueueRow.dealerName, which is the EFFECTIVE dealer (override ??
  // customer) and therefore loses the original name on a redirect — the table
  // could only print a nameless "→ ship-to changed" caption without these
  // (CLAUDE_FLOOR §8b: "the ship-to original→redirect name pair is missing on
  // the floor table (rail already has it)").
  //
  // ⚠ DECLARED HERE, NOT ON PickingQueueRow. lib/picking/types.ts is owned by
  // CLAUDE_PICKING §3 and Floor is a CALLER only (FLOOR §1 ownership boundary) —
  // widen the Floor type, never the Picking one. Same reason `smu` and
  // `billToName` above live here.
  //
  // Both come free: getFloorBoard's include already selects `customerName` on
  // BOTH relations via FLOOR_DEALER_SELECT, so filling them adds no query and no
  // await (FLOOR §5/§10 — the live marker keys on MAX(orders.updatedAt)).
  //
  // Nullable on purpose: an unmatched bill has no `customer` row at all, and the
  // table falls back to its old caption rather than printing a blank arrow.
  customerName: string | null;
  shipToOverrideName: string | null;
  // True when obdDateTime (on PickingQueueRow) is the EMAIL clock
  // (orders.orderDateTime) rather than SAP's own punch clock
  // (orders.obdEmailDate) — see lib/floor/format.ts resolveFloorDisplayDate().
  isEmailTime: boolean;
  // SAP's own invoice facts (orders.invoiceNo / orders.invoiceDate), distinct
  // from orders.invoicedAt — which is Billing's "I marked this done" decision,
  // not a SAP fact (CORE §7.3). Blank until SAP stamps the bill: verified live
  // 2026-08-31, 65 of the 74 rows on the board carried one and every single one
  // of those was at pick_checked — nothing still open had an invoice yet.
  //
  // ⚠ ALSO FREE, same as the ship-to pair above: getFloorBoard uses `include`,
  // not `select`, so every `orders` scalar is already on the fetched row. No
  // extra query, no extra await, and above all no write (FLOOR §5/§10 — the
  // live marker keys on MAX(orders.updatedAt)).
  //
  // ⚠ DECLARED HERE, NOT ON PickingQueueRow — same boundary as `smu`,
  // `billToName` and the ship-to pair above (FLOOR §1: Floor is a CALLER of
  // Picking; widen the Floor type, never the Picking one).
  invoiceNo: string | null;
  // ISO string, serialised like every other date on this payload (a Date would
  // promise the client something JSON never delivers). DATE-ONLY IN PRACTICE:
  // every non-null value in `orders` is 00:00:00 UTC (verified live 2026-08-31,
  // 6,962 rows, zero exceptions), so an IST render lands on the same calendar
  // day and there is no midnight-rollover class here.
  invoiceDate: string | null;
  // The DELIVERY CHALLAN (delivery_challans, Tint-owned) — NOT a challan ORDER
  // (isChallanOrder / the "Challan" tab). Drives the DC column (2026-10-09):
  // 📎 prints it, "—" when null. One include on the board query (1:1, unique
  // orderId). Voided = faded 📎; in practice only removed orders carry a voided
  // challan and the board never shows those, so this is defensive.
  challanNumber: string | null;
  challanVoided: boolean;
  /**
   * orders.soNumber — 🔴 FOR SEARCH ONLY, NEVER DISPLAYED (owner decision
   * 2026-09-29). It rides the row so lib/floor/search.ts can match an SO; no
   * Floor table or panel renders it (the detail panel fetches its own SO).
   * Already on the fetched row — getFloorBoard reads it for the same-SO check.
   *
   * ⚠ DECLARED HERE, NOT ON PickingQueueRow. That interface says `soNumber`
   * must stay off the Picking payload, and that rule is Picking's — Floor
   * widens its own type (FLOOR §1).
   */
  soNumber: string | null;
  /**
   * WHOSE BILL IT IS — the Sales Officer (2026-10-06, owner rules). Chosen BY
   * DIVISION (`divisionOf`): 74 / 77 → customer master, the cascade the
   * delivery challan prints; every other bill → its mail order's `soName`
   * ONLY (newest per SO), depot mailboxes shown as "Telecaller". Resolved by
   * `salesOfficerByOrder` (lib/floor/queries.ts). A known person shows the
   * master's "displayName" (2026-10-10, alias dictionary); unmatched free text
   * shows as before. Null = not found ("—").
   */
  salesOfficerName: string | null;
  salesOfficerSource: FloorSalesOfficerSource | null;
  /** The master's phone when the person is known — for the detail panel. */
  salesOfficerPhone: string | null;
  /** SEARCH ONLY — the text the SO name came from (mail order soName, master
   *  full name, contact name), so "Jha" still finds a bill shown as "Roopesh". */
  salesOfficerRawName: string | null;
  // ── Show to floor, PER TRIP (slice 8, 2026-09-15) ─────────────────────────
  // `pickVisibleAt` (the per-bill handover stamp) was here until slice 8 and is
  // gone: the desk shows the supervisor one TRUCK at a time now.
  //
  // TRUE for a WAITING bill (pending_picking, dispatch) on a trip that has NOT
  // been shown — exactly what the supervisor's Assign tab leaves out while desk
  // control is on. Computed server-side (lib/floor/queries.ts), because the row
  // carries neither the stage nor the dispatch status. A bill on no trip is never
  // awaiting a show. `isHeldBack()` in components/floor/status-pill.tsx is the
  // ONE reader; the pill and the header count both ask it.
  //
  // ⚠ DECLARED HERE, NOT ON PickingQueueRow — same boundary as `smu`,
  // `billToName`, the ship-to pair and the invoice pair above (FLOOR §1).
  isAwaitingShow: boolean;
  // ── The bill's TRIP (2026-09-09) ─────────────────────────────────────────
  //
  // `tripDropId` is the ONE pointer on `orders`; the trip itself is reached
  // through `trip_drops.tripId`, and there is deliberately no `tripId` column
  // on the order (trip-schema draft §C4 — two pointers can disagree and nothing
  // would catch it). getFloorBoard resolves the pair with TWO batched findMany
  // calls, never an include chain.
  //
  // NULL on all three = the bill is on no trip. On the board that means it sits
  // in the At-desk pool.
  //
  // ⚠ THESE ARE FOR THE ROW'S TAG, NOT FOR BUILDING THE TRIP BANDS. The By-trip
  // view reads GET /api/floor/trips, because a trip whose bills are all finished
  // is no longer in `floorLiveBaseWhere`'s set — bands filtered off board rows
  // would render empty and their progress bars would lie. Two different
  // questions: "which trip is this row on" (here) and "what trips exist today"
  // (the route).
  //
  // ⚠ DECLARED HERE, NOT ON PickingQueueRow — same boundary as `smu`,
  // `billToName`, the ship-to pair, the invoice pair and `isAwaitingShow` above
  // (FLOOR §1: Floor is a CALLER of Picking; widen the Floor type, never the
  // Picking one).
  tripDropId: number | null;
  tripNumber: string | null;
  /** The trip's id, beside its number (2026-10-24) — the detail panel's ship-to
   *  posts to /api/floor/trips/[id]/ship-to. Optional: only the board's own
   *  row builder sets it. */
  tripId?: number | null;
  /** draft | released | loading | dispatched | cancelled — chk_trips_status. */
  tripStatus: string | null;
  // ── Route id + stop key, for the By route cards (2026-09-19) ─────────────
  //
  // `routeId` is the id of the SAME route `route` names — `area.primaryRoute`
  // of the effective ship-to, never delivery_point_master.primaryRouteId (the
  // `bayNumber` rule above). NULL exactly when `route` is null. The cards match
  // routes to clubs BY ID (route_club_members.routeId), never by name, so a
  // renamed route cannot silently fall out of its club.
  routeId: number | null;
  /** Hand — the dealer collects (orders.handAt set, 2026-09-24). Left out of
   *  route-card and pool totals and the load plan; planned on a Hand trip. */
  isHand: boolean;
  /** SAMPLE — orders.sampleAt set (2026-10-24, v27.77). Drives the SAMPLE pill. */
  isSample: boolean;
  // `stopKey` is the bill's STOP: `computeDropKey` (lib/trips/drop-key.ts), the
  // one definition of "which customer does this bill go to" that trip_drops is
  // built on. A route card's "N stops" is the count of distinct keys, so a pool
  // card and the trip those bills later join can never count stops differently.
  //
  // ⚠ OPAQUE. Compare it for equality only — never parse the `c:`/`s:` prefix
  // or read an id out of it (drop-key.ts explains the two id spaces). A typed
  // ship-to (v27.73) is a `t:` stop of its own — never the dealer's.
  stopKey: string;
  /** Active typed-ship-to challan copies this bill shows — its own + the SO's
   *  Billing copies still visible on it (lib/ship-to/copies-server.ts
   *  copyCountsForBills). 0 on every non-typed bill. The DC column's violet 📎. */
  shipToCopyCount: number;
  /** SAP's ship-to customer code (`orders.shipToCustomerId`), as SAP sent it.
   *  Display only — the All tab's Missing customer card (2026-10-02). */
  shipToCode: string;
  /**
   * THE OTHER BILLS ON THIS BILL'S INVOICE (2026-10-08) — SAP can cover two or
   * more OBDs with one `invoiceNo`. Self excluded, OBD ascending; [] when the
   * bill has no invoice or is the only bill on it. Each carries its place NOW
   * (lib/floor/invoice-pairs.ts — "live" means "on the board": the client finds
   * the loaded row for its tab). Removed partners are included (place
   * "removed"); partners an admin Hide rule hides are left out, as every Floor
   * read leaves them out.
   *
   * ⚠ NOT relative to the viewed day: a History row gets today's places. History
   * reads only the COUNT ("k of n"), never the places.
   * ⚠ [] also when the caller skipped the lookup (`skipInvoicePartners`, the
   * Tint Manager Base feed) — that feed never reads it.
   */
  invoicePartners: InvoicePartner[];
  /**
   * ADD INVOICES (2026-10-10, Schema v27.63) — the invoice numbers typed by
   * hand for THIS OBD (order_invoices seq 2..n, in seq order). [] = unsplit.
   * `invoiceNo` above stays SAP's (seq 1). The table shows "+n" beside it.
   * Phase 2 is record-only: the row is still ONE row per OBD.
   * Since Phase 4 commit 1 it is DERIVED from `invoiceRows` (addedInvoiceNosOf);
   * commit 2 replaces the "+n" chip with one drawn row per invoice.
   * ⚠ [] also when the caller skipped the lookup (`skipInvoicePartners`).
   */
  addedInvoiceNos: string[];
  /**
   * ONE FLOOR ROW PER INVOICE (Phase 4, 2026-10-13) — a SPLIT OBD's invoices,
   * seq order: number, date, tins, litres, kg (+ exact flag), stale
   * (lib/floor/invoice-rows.ts). [] = unsplit. The DATA stays one row per OBD
   * (selection, live-merge, sort, search key on the OBD); only the drawing
   * expands (drawRowsOf). ⚠ [] also when the caller skipped the lookup
   * (`skipInvoicePartners`, the Tint Manager Base feed).
   */
  invoiceRows: FloorInvoiceRow[];
  /**
   * EVERY invoice of a split OBD, set ONLY on a row narrowed to a place or to
   * the ticked invoices (lib/floor/invoice-rows.ts narrowToPlace /
   * narrowToInvoiceIds, P5-3) — `invoiceRows` then holds just the ones in it.
   * Undefined on every board row the server sends. Read for the OBD-wide k/n
   * and for where the rest are (the amber bar's chip).
   */
  invoiceRowsAll?: FloorInvoiceRow[];
  // ⚠ `totalArticle` was added here on 2026-08-11 for the By-picker card and
  // REMOVED the same day, superseded: the card now shows a typed breakdown
  // ("18 D · 14 C") built from `articleTag` via formatArticleBreakdown()
  // (lib/floor/format.ts), which a single integer cannot express. Nothing read
  // the number once the breakdown landed, and a payload field with no reader is
  // the `orders.mailMatched` shape CORE §7.3 flags. Re-add it — one extra key
  // in the querySnapshot select — if a caller ever wants to sort or total by it.
  /**
   * CLIENT-ONLY MARK (2026-10-03): set by the trip panel on a re-delivery row it
   * draws inside a stop table (trip-desk.tsx, from TripDetail redeliveries).
   * The server never sets it. When present the row is selected by `rd:<id>`
   * (lib/floor/selection.ts deskKeyOf), wears the RE-DEL chip, hides its trip
   * tag, and offers no ⚡ and no detail panel — its orderId belongs to the
   * bill's FIRST trip and must not reach any bill action.
   */
  redelivery?: { id: number; attemptNo: number } | null;
}

// ── Route clubs (2026-09-19) ─────────────────────────────────────────────────
// Routes that share one truck on a light day, shown as one card on By route.
// Read from route_clubs / route_club_members (lib/floor/route-clubs.ts) and
// carried on GET /api/floor/board as the sibling key `routeClubs`.
//
// ⚠ A CLUB BELONGS TO ONE DELIVERY TYPE, and a route is in at most one club per
// type (enforced in the database). Club membership says nothing about where a
// route's AREAS are: Kamrej has no Local area and still sits in a Local club.

export interface FloorRouteClubMember {
  routeId: number;
  /** route_master.name as it reads today. Display only — match on `routeId`. */
  routeName: string;
  /** 1 = the main route, 2 = the sub. Members arrive in this order. */
  sortOrder: number;
  /**
   * The ONE other delivery type this route's bills are drawn from, or null.
   *
   * Non-null only when the route has NO area of the club's own type — so none of
   * its bills can ever be on the club's tab — and its areas are all in one other
   * type (Kamrej in the Local club: "Upcountry"). The card then shows that
   * type's pool bills for this route, and labels the line with this name.
   * Null for every route with an area on the club's tab: those show that tab's
   * bills only (owner, 2026-09-19). Worked out by getRouteClubs from
   * area_master, never configured by hand.
   */
  reachFrom: string | null;
}

export interface FloorRouteClub {
  id: number;
  /** delivery_type_master.name — the same string a row's `deliveryType` holds. */
  deliveryType: string;
  /** The card heading, e.g. "Adajan + Olpad". */
  name: string;
  /** The card's fixed place for its delivery type, 1 = leftmost. */
  sortOrder: number;
  members: FloorRouteClubMember[];
}

export interface FloorWindowCount {
  id: number;
  windowTime: string;
  sortOrder: number;
  count: number; // due-zone rows in this window
}

// Active picker + current load, for the assignment bar's dropdown (design §7.8:
// "Ramesh - 3 on hand, Dinesh - free"). `onHand` = bills the picker is actively
// picking now (workflowStage === pick_assigned).
export interface FloorPicker {
  id: number;
  name: string;
  onHand: number;
}

export interface FloorBoardResult {
  mode: "live" | "history";
  date: string; // anchor day (today for live; the viewed day for history)
  rows: FloorBoardRow[];
  windows: FloorWindowCount[];
  total: number; // due-zone rows (excludes upcoming)
  // By-group candidates — one entry per WAITING due-zone row (see below). A
  // SIBLING key, deliberately not a field on FloorBoardRow: only waiting bills
  // can be bundled, so hanging the array off every row would ship an empty
  // array on Assigned/Done/checked rows for no reader — the exact shape the
  // removed `totalArticle` field was (FloorBoardRow above).
  waitingSkus: FloorWaitingSkus[];
  // Rule 2 (oil-paint bundling) candidates — a SIBLING of waitingSkus, same
  // shape, same order, narrowed by scopeBoard the same way. EMPTY ARRAY when
  // RULE2_ENABLED is false (lib/floor/queries.ts): the field always exists so
  // no caller's type changes with the flag, and an empty array yields zero
  // groups from buildOilGroups by construction — nothing qualifies at a 0%
  // oil share. See the notes on FloorOilSkus below.
  oilSkus: FloorOilSkus[];
}

// ── By-group (pick bundling) ─────────────────────────────────────────────────
// Nothing here is stored. The engine (lib/picking/grouping.ts) is recomputed on
// every board load; there is no table and no column behind any of it.

/** One waiting bill's distinct SAP codes, as they ride /api/floor/board.
 *
 *  `skus` is DISTINCT and sorted (locale "en") at the source, so the payload is
 *  byte-stable between loads — grouping.ts is deterministic by contract and
 *  cannot be if its input reshuffles.
 *
 *  ⚠ These are `import_raw_line_items.skuCodeRaw` values — the SAP code, the
 *  stable natural key. NEVER a `skuId` and never anything read out of
 *  `sku_master` (CORE §13 id-space landmine).
 *
 *  An EMPTY array is a real answer (a bill with no `lineStatus='active'` lines),
 *  never an omission — grouping.ts drops those candidates explicitly, and the
 *  comment there says why that guard is load-bearing. */
export interface FloorWaitingSkus {
  orderId: number;
  skus: string[];
}

/** One waiting bill's OIL-PAINT subset — the same codes as its FloorWaitingSkus
 *  entry, filtered to those that resolve to a 10K-warehouse family in
 *  `sku_master_v2` (lib/picking/grouping.ts owns the rule: GLOSS · PROMISE ENAMEL
 *  · SATIN+oil · PRIMER+oil).
 *
 *  ⚠ Resolved on `sku_master_v2.material` === `import_raw_line_items.skuCodeRaw`
 *  — never a `skuId`, never old `sku_master` (CORE §13 id-space landmine).
 *
 *  ⚠ An UNCATALOGUED or blank code is absent from `skus` here, which is the
 *  point: unknown must never count as inside the oil end. A bill can therefore
 *  have a long `FloorWaitingSkus.skus` and an empty one here, and that is a real
 *  answer — it simply will not qualify for Rule 2.
 *
 *  Emitted in the SAME order as waitingSkus (which is the board's own row order)
 *  so the payload is byte-stable between loads — grouping.ts is deterministic by
 *  contract and cannot be if its input reshuffles. */
export interface FloorOilSkus {
  orderId: number;
  skus: string[];
}

// Hold tab row (design §8).
export interface FloorHoldRow extends FloorPartyFields {
  orderId: number;
  obdNumber: string;
  // `heldAt` is the raw column — the bill's ARRIVAL date, not the moment it was
  // held (CLAUDE_SUPPORT §4.9). Kept on the row for reference; the Hold tab's
  // age banding reads `heldSince` instead.
  heldAt: string | null; // ISO
  // Wall-clock "on hold since", derived on the read side from the hold event's
  // order_status_logs.createdAt — see lib/floor/hold-log.ts for why.
  heldSince: string | null; // ISO
  heldSinceSource: HeldSinceSource;
  // ── Search-only fields (2026-09-29) — lib/floor/search.ts reads them; the
  // Hold tab renders none of them. SO by owner decision 2026-09-29.
  invoiceNo: string | null;
  soNumber: string | null;
  /** Did the effective dealer resolve in delivery_point_master? Drives the
   *  synthetic "unmatched" search term, as on Picking. */
  dealerInMaster: boolean;
  // ── The shared Hold table's columns (2026-10-02, components/floor/hold-table.tsx).
  // ADDITIVE: the Tint Manager's TintHoldRow inherits them and ignores them.
  /** orders.invoiceDate, ISO — date-only in practice (see FloorBoardRow.invoiceDate). */
  invoiceDate: string | null;
  /** querySnapshot.totalWeight; 0 is a MISSING weight (status-pill formatWeightKg), so null. */
  weightKg: number | null;
  /** materialType = GIFTS (lib/orders/gift.ts) — 0 L / 0 kg in every total and cell. */
  isGift: boolean;
  /** Who put it on hold — lib/floor/hold-log.ts HOLD_SOURCE_BY_NOTE + the two reads in getFloorHold. */
  heldFrom: HoldSourceLabel;
  /** The latest hold log's changedById; null with no hold log. */
  heldById: number | null;
  /** Set in getFloorHold (876acb50): the person when known; "System" whenever the hold
   *  is automatic — user 1 on an import note (heldByLabel) OR heldFrom "Auto (mail
   *  order)", logged or not; null ("—") only when nothing is known. */
  heldByName: string | null;
  /** How many SAP invoices the OBD carries (order_invoices rows; 1 = unsplit).
   *  An OBD drawn as one row says "n invoices". Per-invoice hold shipped in 6.1:
   *  the held invoices come in invoiceRows, below, one drawn row each. (Said
   *  "per-invoice hold is Phase 6" until 2026-10-24.) */
  invoiceCount: number;
  /** 6.1 (2026-10-19) — a SPLIT OBD with held invoices: the HELD ones (seq
   *  order, each with heldAt / heldByName), one drawn row each on the On hold
   *  tab (drawRowsOf). [] = drawn as one OBD row (unsplit, or a split OBD held
   *  whole before 6.1). volumeLitres / weightKg are theirs when only some are
   *  held (narrowToHeld). */
  invoiceRows: FloorInvoiceRow[];
  /** Every invoice of the OBD when invoiceRows is narrowed — k/n, the away chip. */
  invoiceRowsAll?: FloorInvoiceRow[];
  /** PER-PART SHIP-TO (v27.81, owner rule 6): how many shops the OBD's parts
   *  go to — PRESENT ONLY WHEN 2 OR MORE (getFloorHold). The Hold table and
   *  the hold PDF say "2 shops"; the freight pool rides the same field. */
  shopCount?: number;
  // ── Floor's On hold tab ONLY (2026-10-30, dealer groups) — set by
  // getFloorHold's `floorExtras` option, which only /api/floor/hold and the
  // live row patches (lib/floor/rows.ts) pass. ABSENT for Freight Trips and the
  // Tint Manager, so their payloads are unchanged.
  /** computeDropKey (lib/trips/drop-key.ts) — the dealer group's key. Equality only. */
  stopKey?: string;
  /** salesOfficerByOrder (lib/floor/queries.ts) — the board's SO, as shown. */
  salesOfficerName?: string | null;
  salesOfficerSource?: FloorSalesOfficerSource | null;
  /** The division code (2026-11-30, hold by division) — orders.smu through
   *  SMU_CODE_BY_NAME, in memory, the board's own rule (queries.ts smuCode).
   *  null = no SMU or a name not in the map. lib/floor/hold-divisions.ts reads it. */
  smuCode?: string | null;
}

/** Cancel & CI source chip. auto_bill_only is Billing (mail-order CI mark) or
 *  Telephonic; floor → Floor; auto_finding → Auto; manual → Manual. */
export type CiSourceLabel = "Floor" | "Billing" | "Telephonic" | "Auto" | "Manual";

// Cancel & CI tab row (2026-09-22; was the Cancelled tab, design §9). TODAY
// only (IST). Two kinds in one list — getFloorCancelled builds both:
//   "ci"     — a ci_returns row raised today, ANY source (widened 2026-09-24),
//              on a bill that is cancelled.
//              Reason / remark / CI no. / by·when come from the CI.
//   "cancel" — a cancelled order whose latest cancel log is today, with no
//              floor CI. Reason / remark are split out of the log note
//              (parseCancelNote), by·when come from that log.
// ⚠ Restore is offered on "cancel" rows ONLY — the actions route refuses a
// bill with a live CI anyway ("… is with billing").
export interface FloorCancelledRow extends FloorPartyFields {
  orderId: number;
  obdNumber: string;
  action: "cancel" | "ci";
  /** Live-first: orders.invoiceNo, then the CI's snapshot (CLAUDE_CI §5). */
  invoiceNo: string | null;
  /** orders.soNumber — SEARCH ONLY, never displayed (owner decision 2026-09-29). */
  soNumber: string | null;
  /** Did the effective dealer resolve in delivery_point_master? Search's
   *  synthetic "unmatched" term reads it; nothing renders it. */
  dealerInMaster: boolean;
  /** The ship-to PAIR, as FloorBoardRow carries it — original and redirect. */
  customerName: string | null;
  shipToOverrideName: string | null;
  /** querySnapshot.totalWeight — the board's own kg source. */
  weightKg: number | null;
  reason: string | null;
  remark: string | null;
  /** CI rows only. */
  ciNumber: string | null;
  /** CI rows only: submitted / returned_to_floor → with_billing; closed → closed. */
  ciStatus: "with_billing" | "closed" | null;
  /** CI rows only: who raised it (2026-09-24, every source is listed now). */
  ciSourceLabel: CiSourceLabel | null;
  /** Who cancelled / raised it, and when (ISO). */
  byName: string | null;
  at: string | null;
  /** How many SAP invoices the OBD carries (1 = unsplit) — "n invoices" on the
   *  ONE row a split OBD keeps here (Add invoices Phase 4). */
  invoiceCount: number;
  /** PER-PART SHIP-TO (v27.81, rule 6): cancel is per OBD, so the row keeps
   *  the OBD's ship-to and says "2 shops" — PRESENT ONLY WHEN 2 OR MORE. */
  shopCount?: number;
  /** 6.3 (2026-10-19) — a SPLIT OBD with PER-INVOICE CIs (not cancelled): its
   *  CI'd invoices (narrowed; every one in invoiceRowsAll) and one line each,
   *  drawn one row per invoice (cancelled-tab.tsx). Absent on every other row. */
  invoiceRows?: FloorInvoiceRow[];
  invoiceRowsAll?: FloorInvoiceRow[];
  invoiceCis?: Array<{
    invoiceRowId: number;
    ciNumber: string | null;
    ciStatus: "with_billing" | "closed";
    ciSourceLabel: CiSourceLabel | null;
    reason: string | null;
    remark: string | null;
    byName: string | null;
    at: string | null;
  }>;
}

// ── Floor search — GET /api/floor/search (2026-10-06, owner) ─────────────────
// ONE full OBD / invoice / SO number → every bill it names (an invoice can name
// two), each with the Floor tab it belongs on. Precedence, first match wins:
//   cancel_ci — cancelled, or carries a live CI (status <> 'draft', not voided)
//   hold      — dispatchStatus = 'hold'
//   tinting   — a tint bill still waiting for / assigned to an operator
//   trip      — on a non-cancelled Orbit trip
//   floor     — anything else
// The server's word is a STARTING POINT for the live tabs: the page re-checks
// the loaded rows (a bill can move between the answer and the jump).
export type FloorSearchTarget = "floor" | "tinting" | "hold" | "cancel_ci" | "trip";

export interface FloorSearchHit {
  orderId: number;
  obdNumber: string;
  invoiceNo: string | null;
  /** Which invoice of the OBD the typed number named (order_invoices seq —
   *  1 = SAP's, 2..n = typed by hand); null when it named the OBD or SO.
   *  Add invoices Phase 4: the panel opens that invoice (commit 3). */
  matchedInvoiceSeq: number | null;
  soNumber: string | null;
  dealer: string;
  workflowStage: string;
  dispatchStatus: string | null;
  target: FloorSearchTarget;
  trip: { id: number; number: string; date: string; status: string; onLiveDesk: boolean } | null;
  cis: Array<{ id: number; ciNumber: string | null; status: string }>;
  /** target "cancel_ci" only — the Cancel & CI tab's own row, any date. */
  cancelRow: FloorCancelledRow | null;
  /** SPLIT LOAD (Phase 4 batch 4) — the invoice number named TWO OR MORE rows
   *  of the OBD (the truck parts of one invoice): each part, seq order, with
   *  its place ("part k of n" via loadGroupsOf) and where it is. ABSENT on
   *  every other hit, so an unsplit or Add-invoices hit is byte-identical. */
  parts?: FloorSearchPart[];
  /** CLIENT ONLY — set by partHitsOf (lib/floor/search.ts) on a hit that
   *  stands for ONE part in the short list; never sent by the server. */
  part?: FloorSearchPart;
}

/** One truck part a search named (FloorSearchHit.parts). */
export interface FloorSearchPart {
  /** order_invoices.id / seq. */
  id: number;
  seq: number;
  /** Its place in its load group — loadGroupsOf. */
  k: number;
  n: number;
  invoiceNo: string;
  /** Where THIS part is: the hit's own precedence, per part. */
  target: FloorSearchTarget;
  trip: FloorSearchHit["trip"];
}

// ── Detail panel (design §10) ────────────────────────────────────────────────
// Which surface the panel was opened FROM — drives the context-primary action
// and which list Prev/Next walks (design §10.3 / §10.5).
//
// ⚠ `"history"` is READ-ONLY and is the ONLY source that is (2026-08-25). It is
// the same bill `"floor"` describes, opened from a PAST day, so every action
// that would write must be absent — not disabled — because a write from a
// history panel edits a day the depot has already closed and invoiced.
//
// The suppression works by DEFAULT rather than by enumeration, which is the
// reason this is a new member of this union instead of a separate `readOnly`
// prop: every gate in detail-panel.tsx is written as `source === "floor"` /
// `=== "rail"` / `=== "hold"` / `=== "cancelled"`, so a NEW member matches none
// of them and each action disappears on its own. Only gates phrased as a
// NEGATION (`source !== "cancelled"`) and controls that are ungated had to be
// touched — see `readOnly` in detail-panel.tsx, which is the one derived
// boolean, mirroring `interactive` in floor-table.tsx. Do not add a third
// read-only concept; extend this union.
export type FloorDetailSource = "rail" | "floor" | "hold" | "cancelled" | "history";

// One line item on the Items tab. Pack resolves via sku_master_v2 on
// material === skuCodeRaw (CORE §13); raw-text fallback preserved. Gift lines
// are OUT OF SCOPE — no gift tag, no gift-excluded totals.
export interface FloorDetailLine {
  id: number;
  sku: string;
  name: string | null;   // sku_master_v2.description ?? raw SAP description
  pack: string | null;   // formatPack(...) ?? null (blank stays blank)
  qty: number;
  litres: number;        // import_raw_line_items.volumeLine, 0 when null
  isTint: boolean;
}

// One Activity-tab entry. Real rows come from order_status_logs; the single
// synthetic entry (auto-slot) is flagged so the component labels it as coming
// from enrichment (design §10.4 — the engine writes no log).
export interface FloorActivityEntry {
  at: string | null;     // ISO; null on the synthetic enrichment line (no log ts)
  /** The invoices this entry is about (order_invoices ids) — a STRUCTURED
   *  field, never read off the note (lib/floor/detail-scope.ts
   *  activityForInvoice). From order_status_logs."orderInvoiceIds" (v27.72;
   *  writer lib/order-invoices/hold.ts). Absent / empty = OBD-wide, shown on
   *  every invoice. */
  orderInvoiceIds?: number[];
  note: string | null;
  fromStage: string | null;
  toStage: string | null;
  actorName: string | null;
  synthetic?: boolean;   // true = derived (auto-slot), not a real log row
}

// The whole detail payload for one order — header + Details groups + Items +
// Activity, in ONE GET (app/api/floor/order/[orderId]).
/**
 * The Tint block on the detail panel — what the archived rail strip used to show,
 * plus the two timestamps the pill has no room for.
 *
 * ⚠ THE WHOLE-ORDER ASSIGNMENT, latest first. An order reassigned to a second
 * operator leaves its earlier row behind, and the most recent one describes the
 * bill. Split-level assignments (`splitId` not null) are excluded — a split
 * order's completion lives per split and has no single whole-order moment, the
 * same v1 boundary the retired rail strip drew.
 */
export interface FloorDetailTint {
  /** tint_assignments.assignedTo.name — null when nobody has it yet. */
  operatorName: string | null;
  /**
   * The ASSIGNMENT's status, not the order's stage: `assigned`,
   * `tinting_in_progress`, `paused`, `tinting_done`, `skipped`, `cancelled`.
   * A plain String column with no CHECK — CORE §3's status-string rule applies,
   * so read it, never retype a literal to compare against it.
   */
  status: string | null;
  /** tint_assignments.createdAt — when the operator was given it. */
  assignedAt: string | null;
  /** tint_assignments.startedAt — when mixing began. Null until Start. */
  startedAt: string | null;
  /** tint_assignments.completedAt — when it finished. Null until done. */
  completedAt: string | null;
  /** Non-cancelled `order_splits` at `tinting_done`, over the non-cancelled total.
   *  Both 0 on a full (non-split) OBD — see `hasSplits`. */
  shadesDone: number;
  shadesTotal: number;
  /** TRUE when the order has ANY split rows, counted BEFORE the cancelled
   *  filter. Do NOT infer "full OBD" from shadesTotal === 0: an order whose
   *  splits were all cancelled also reports 0. The same trap the retired
   *  TintState carried this flag for. */
  hasSplits: boolean;
  /** tint_assignments.lastPausedAt — set by pause, nulled by resume. */
  lastPausedAt: string | null;
  /** The OPEN pause (2026-10-28) — same rule and shape as FloorBoardRow.tintPause.
   *  Null unless the bill is at tinting_in_progress and the assignment is paused. */
  pause: FloorTintPause | null;
}

/**
 * One operator pause, as Floor shows it (2026-10-28) — the assignment's OPEN
 * `tint_pause_events` row (resumedAt null, newest pausedAt). `reason` is the
 * raw value; render it through humaniseReason (lib/tint/pause-reasons.ts).
 */
export interface FloorTintPause {
  /** tint_pause_events.pauseReason — raw, e.g. "lunch_break". */
  reason: string;
  /** tint_pause_events.pauseRemark — null when the operator typed none. */
  remark: string | null;
  /** The operator who paused it (tint_pause_events.operatorId → users.name). */
  by: string | null;
  /** tint_pause_events.pausedAt, ISO (UTC). */
  at: string;
}

/** One invoice row of a split OBD in the detail payload (FloorDetail.parts). */
export interface FloorDetailPart {
  /** order_invoices.id / seq. */
  rowId: number;
  seq: number;
  /** true = the part's OWN ship-to; false = it inherits the bill's (every part today). */
  own: boolean;
  /** FloorDetail's own fields, for THIS part — equal to the bill's when it inherits. */
  shipToName: string;
  shipToCode: string | null;
  isShipToOverride: boolean;
  shipToText: string | null;
  typedAreaName: string | null;
  typedAreaDeliveryType: string | null;
  area: string | null;
  deliveryType: string | null;
  /** Copies this part shows: its own, plus the bill's (own + Billing) ONLY
   *  while it inherits. */
  copyCount: number;
}

export interface FloorDetail {
  orderId: number;
  obdNumber: string;
  obdDateTime: string | null;
  orderType: string;
  workflowStage: string;
  dispatchStatus: string | null;

  // Header / effective ship-to
  shipToName: string;          // effective dealer (override ?? customer)
  shipToCode: string | null;
  isShipToOverride: boolean;
  isKeyCustomer: boolean;
  priorityLevel: number;
  isTint: boolean;
  /** An ORB order (orders.isChallanOrder, 2026-10-07) — the CHALLAN pill in the header. */
  isChallanOrder: boolean;
  /** SAMPLE (orders.sampleAt set, 2026-10-24, v27.77) — the SAMPLE pill in the
   *  header AND the Mark / Remove Sample toggle. On the payload (unlike isHand,
   *  which the panel takes from its row) because the Tint Manager's panel reads
   *  this same payload and its targets carry no row flag for it. */
  isSample: boolean;
  /** An OBD import (orders.isObdImport, v27.68) — drives the OBD pill + filter flag. */
  isObdImport: boolean;
  /** TINT / BASE / nothing — the same field, and the same warning, as
   *  FloorPartyFields above. The panel's Details tab reads THIS, not `isTint`. */
  colourWork: ColourWork | null;
  isSite: boolean;             // Retail Offtake / Decorative Projects, not overridden

  /**
   * THE TINT ROOM'S OWN FACTS — null on a plain order, and on a tint order that
   * has never been assigned (2026-09-14).
   *
   * 🔴 THIS IS WHY THE BOARD ROW DOES NOT CARRY THEM. Operator, start and finish
   * all live on `tint_assignments`, which the board query reads only narrowly —
   * `completedAt`, `status` and `lastPausedAt` of the latest whole-OBD row, plus
   * one batched pause-event read when something is paused. The rail feed that
   * read the rest was deleted on 2026-09-13 for costing 772 ms and 25 statements
   * per call on a payload nothing rendered. Reading it here costs ONE round
   * trip, ON CLICK — not on every board load and not on every 30-second poll.
   * The pill says which state; the panel says who, when and how far.
   *
   * ⚠ `status` IS THE ASSIGNMENT'S, NOT THE ORDER'S. Pause and resume write the
   * assignment row and never the order's stage (CLAUDE_TINT §5), so
   * `workflowStage` cannot tell a paused job from a running one. This field and
   * the board row's `tintPause` can.
   * 2026-10-28: paused now has its own pill — do not revert to plain Tinting.
   */
  tint: FloorDetailTint | null;

  // Picking status (for the floor-source header pill + Details picker line)
  isAssigned: boolean;
  isDone: boolean;
  isChecked: boolean;
  /**
   * Shipped — workflowStage `dispatched` (2026-09-11).
   *
   * Mirrors FloorBoardRow.isDispatched so the detail panel can label a history
   * row correctly. The route sets `isChecked` true for a dispatched bill as
   * well (it was checked on its way out), so every reader must test THIS first
   * or a shipped bill reads as "Done".
   */
  isDispatched: boolean;
  pickerName: string | null;
  checkedByName: string | null;
  /** Direct Loading (v27.52) — orders.directLoadedAt / directLoadedBy.name.
   *  Set on a pick_checked bill the supervisor loaded from stock with no
   *  picker; the panel header reads it before the generic Done. */
  directLoadedAt: string | null;
  directLoadedByName: string | null;

  // Details — Parties
  billToName: string | null;
  billToCode: string | null;
  overrideName: string | null; // shipToOverrideCustomer.customerName (when set)
  overrideCode: string | null;
  customerName: string | null; // the resolved ship-to customer (pre-override)
  customerCode: string | null;

  /**
   * TYPED SHIP-TO (v27.73, 2026-10-19) — a typed name or "As per challan" with
   * its own area, no dealer id. `shipToName` above still names the dealer
   * (step 7 moves its readers); the detail panel shows these instead.
   */
  shipToText: string | null;
  shipToAreaId: number | null;
  typedAreaName: string | null;
  typedAreaDeliveryType: string | null;
  /** The bill's own dealer's area — the ship-to modal's default area. */
  customerAreaId: number | null;
  /** Active challan copies this bill shows: its own + the SO's Billing copies
   *  still visible by the one rule (lib/ship-to/copies-server.ts). Since
   *  v27.81 "its own" = the OBD's own (orderInvoiceId NULL); a part's own
   *  copies are counted on the part (parts[].copyCount). */
  shipToCopyCount: number;
  /**
   * PER-PART SHIP-TO (v27.81, plan §D.1) — each invoice row of a SPLIT OBD
   * (2+ rows), seq order, with its EFFECTIVE ship-to; [] on an unsplit bill.
   * The panel scoped to a part shows that part's ship-to when it has its own.
   */
  parts: FloorDetailPart[];

  // Details — Reference
  soNumber: string | null;
  /** Whose bill it is — same resolver and meaning as FloorBoardRow's three. */
  salesOfficerName: string | null;
  salesOfficerSource: FloorSalesOfficerSource | null;
  salesOfficerPhone: string | null;
  invoiceNo: string | null;
  invoiceDate: string | null;

  // Details — Classification
  deliveryType: string | null;
  smu: string | null;
  route: string | null;
  area: string | null;

  // Details — Planning
  dispatchTargetDate: string | null; // YYYY-MM-DD
  dispatchWindowTime: string | null;
  dispatchWindowId: number | null;
  materialType: string | null;

  // Auto-slot provenance (the Activity synthetic line, design §10.4)
  dispatchSlotSource: string | null;
  dispatchSlotRuleId: string | null;

  lines: FloorDetailLine[];
  totalLitres: number;
  activity: FloorActivityEntry[];
}
