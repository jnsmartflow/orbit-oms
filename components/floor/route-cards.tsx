"use client";

// Floor Control — BY ROUTE AS CARDS (2026-09-19, design:
// docs/mockups/floor-trips/route-cards.html).
//
// The pool's By route view on a tab that HAS CLUBS (Local; Upcountry once its
// clubs are seeded, sql/2026-09-24-route-clubs-upcountry.sql). Two kinds of card:
//   club    one per CLUB, in the club's fixed order — never re-sorted; a club
//           with no bills at all is not drawn, nor is a member with none (2026-09-24);
//   other   ONE "Other routes" card, always last: every route of the tab in
//           no club, plus the route-less bills, one line each — lines by
//           kilos, "No route" always the last line. Display-only: nothing is
//           written for it (owner, 2026-09-19).
// All the same size, in one grid — see "The layout" below.
// A tab with no clubs (All, IGT / Cross) keeps the old route rows
// (ByRoute in trip-desk.tsx) — this component is not rendered there.
//
// 🔴 DISPLAY ONLY. Nothing here writes, and nothing here decides what the pool
// is: every row arrives already filtered by trip-desk.tsx (due half, on no
// trip, not in the tint room — `isPoolRow`). The card counts exactly what the
// pool holds, so the bar and the table under it always agree (owner). Held
// bills are not in the pool at all (every board arm pins dispatchStatus), so
// there is no held segment here and no held count.
// Was: pick_done shown blue with 'being picked' until 2026-09-22; now its own yellow segment. Do not revert.
//
// ⚠ THE ONE REACH ACROSS THE TAB FILTER. A club member whose route has no area
// on this tab (Kamrej on Local) takes its bills from the tab its areas ARE on
// (`reachFrom`, worked out by lib/floor/route-clubs.ts) and its line says which,
// in grey. Only club members reach, and only that way; every other card is
// built from this tab's rows alone (owner, 2026-09-19).
//
// ONLY CARDS WITH BILLS (owner, 2026-09-24) — due or upcoming. A club, or Other
// routes, with nothing at all is not drawn; one with only upcoming bills reads "Upcoming only".
//
// CLICK A CARD (owner, 2026-09-24) and the grid collapses into a row of CHIPS,
// one per card, with that card's bills full width below — one FloorTable per
// route. ONE card is open at a time; another chip switches straight to it; the
// open chip, its ✕, or Esc goes back to the grid. One card only still gets the
// chip row (one chip), so every tab looks the same. WHICH card is open is
// floor-page's state (it owns the floor's one Esc listener, FLOOR §4.6).
// Was: several panels open under the grid, every card holding a tick kept open
// (commit 4b, 2026-09-19) — replaced by the chips, do not bring it back beside
// them. Ticks survive a switch: the bottom bar still carries them.

import { useEffect, useState, type ReactNode } from "react";
import {
  countByStatus,
  formatLitres,
  formatWeightKg,
  rowStatus,
  sumLitres,
  sumWeightKg,
  TINT_PAUSED_SEGMENT,
  tintPausedCount,
} from "./status-pill";
import { FloorTable, shipMarkers, type FloorTableVariant } from "./floor-table";
import { DivisionBand, ShipToBlockHeader } from "./ship-to-blocks";
import { billedToOf, buildDivisionBands } from "@/lib/floor/division-blocks";
import { DIRECT_SEGMENT, NEEDS_CHECK_SEGMENT } from "./progress-bar";
import { Mail, Truck } from "lucide-react";
import { fmtDateTime } from "./bill-ref-cells";
import { formatDateIST } from "@/lib/floor/format";
import { keepPairsAdjacent, sortFloorRows } from "@/lib/floor/sort";
import type { FloorDeskKey } from "@/lib/floor/selection";
import type { FloorBoardRow, FloorRouteClub, FloorScope } from "@/lib/floor/types";
import { rowsInScope, scopeTypes } from "@/lib/floor/scope";

// ── The placeholder routes (lib/trips/route-label.ts PLACEHOLDER_ROUTE_IDS) ──
// route_master rows that name no place. Split here by what the owner decided
// for THIS view (2026-09-19):
//   20 "No Route" — folded into the "No route" card with bills whose area has
//                   no route at all; the two used to be separate groups that
//                   differed only by a capital letter.
//   25 "TEST R"   — hidden. Inactive, with no area (read 2026-09-19), so no
//                   bill can reach it today; if one ever did, it would not be
//                   on a card.
const NO_ROUTE_IDS: readonly number[] = [20];
const HIDDEN_ROUTE_IDS: readonly number[] = [25];
const NO_ROUTE_LABEL = "No route";
/** The display-only card that gathers every unclubbed route (see RouteCardModel). */
const OTHER_ROUTES_LABEL = "Other routes";

// ── The bar ─────────────────────────────────────────────────────────────────
// The trip bar's colours (trip-bar.tsx) plus the tint pink. The colour IS the
// status — no words, no chips (owner). No held segment: see above.
export const SEGMENTS = [
  { key: "done", color: "#2eb862" },
  // Direct Loading (2026-10-03) — directly after the green done (owner).
  { key: "direct", color: DIRECT_SEGMENT },
  { key: "needsCheck", color: NEEDS_CHECK_SEGMENT },
  { key: "picking", color: "#5b8ded" },
  { key: "waiting", color: "#d3d3dd" },
  { key: "tint", color: "#f9a8d4" },
  // Tint paused (2026-10-28) — right after tint, carved OUT of it. The pill's
  // own orange (TINT_PAUSED_SEGMENT, status-pill.tsx).
  { key: "tintPaused", color: TINT_PAUSED_SEGMENT },
] as const;
type BarKey = (typeof SEGMENTS)[number]["key"];

/**
 * The six segments, from `countByStatus` — the one owner of "what state is
 * this row in" (status-pill.tsx). Every one of its buckets lands in exactly one
 * segment, so the segments always fill the bar:
 *   done       = done + dispatched (dispatched is 0 on a live board) — NOT
 *                Direct Loaded bills, which are their own bucket
 *   direct     = Direct Loaded (2026-10-03) — pick_checked with no picker
 *   needsCheck = picked, not checked (pick_done) — yellow since 2026-09-22
 *   picking    = with picker
 *   waiting    = waiting + tint done (the same rung: on the floor, nobody has it)
 *   tint       = tinting, plus the two tint-room states (never in the pool — they
 *                are the Tinting tab's — counted anyway so nothing falls through)
 *                MINUS the paused ones (2026-10-28)
 *   tintPaused = tinting bills whose operator paused them (tintPausedCount, a
 *                sub-count of `tinting`) — so tint + tintPaused is the old tint
 *                and the segments still sum to the row count
 */
export function barCounts(rows: FloorBoardRow[]): Record<BarKey, number> {
  const c = countByStatus(rows);
  const paused = tintPausedCount(rows);
  return {
    done: c.done + c.dispatched,
    direct: c.direct,
    needsCheck: c.needsCheck,
    picking: c.withPicker,
    waiting: c.waiting + c.tintDone,
    tint: c.tinting - paused + c.tintAssigned + c.tintPending,
    tintPaused: paused,
  };
}

/**
 * The Direct Loaded bills among `rows` (2026-10-03) — asked of rowStatus(), the
 * one owner of "what state is this row in", never re-derived from the fields.
 * They stay IN the counted rows (they ride a truck — unlike Hand); this only
 * picks them out for the card's "N Direct Loading · kg — load from stock" line.
 */
export function directRows(rows: FloorBoardRow[]): FloorBoardRow[] {
  return rows.filter((r) => rowStatus(r) === "direct");
}

export function StatusBar({ rows, className = "" }: { rows: FloorBoardRow[]; className?: string }) {
  if (rows.length === 0) return null;
  const counts = barCounts(rows);
  return (
    <span className={`flex h-1 w-full gap-[1.5px] overflow-hidden rounded-[2px] bg-[#f1f1f6] ${className}`}>
      {SEGMENTS.map((s) =>
        counts[s.key] > 0 ? (
          <span key={s.key} className="h-full" style={{ flexGrow: counts[s.key], flexBasis: 0, background: s.color }} />
        ) : null,
      )}
    </span>
  );
}

// ── Figures ─────────────────────────────────────────────────────────────────

/** Distinct stops — `stopKey` is the trip module's own stop identity. */
export function stopCount(rows: FloorBoardRow[]): number {
  return new Set(rows.map((r) => r.stopKey)).size;
}

/**
 * "2,807" — or "2,807+" when a bill has no weight, the same honest "+" the add
 * hint uses (floor-page.tsx). "—" when no bill on the card has a weight at all.
 *
 * WHOLE KILOS (the design): a card is read across the room to judge a truck,
 * and a tenth of a kilo is noise there. `formatWeightKg` still decides whether
 * there is a weight at all, so the two can never disagree about "—". Display
 * only — nothing rounded here is fed back into arithmetic.
 */
export function kgText(rows: Array<Pick<FloorBoardRow, "weightKg" | "isGift">>): string {
  const w = sumWeightKg(rows);
  if (formatWeightKg(w.kg) === null) return "—";
  return `${Math.round(w.kg).toLocaleString("en-US")}${w.unknown > 0 ? "+" : ""}`;
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

// ── The model ───────────────────────────────────────────────────────────────
//
// Built ONCE, by trip-desk.tsx, and handed to <RouteCards>. TripDesk needs it
// too: to open the card that holds the planner's ticked bills it has to know
// which card each bill is on, and a second copy of these rules would be two
// answers to one question.

export interface RouteLine {
  key: string;
  name: string;
  /** Bills due today or overdue — the ONLY bills any card number counts. */
  rows: FloorBoardRow[];
  /**
   * Bills promised for a later date (2026-09-19). Listed in the open panel,
   * after today's, and NEVER counted on the card: the kilos a planner loads
   * today's truck against must not include Sunday's bills (owner).
   */
  upcoming: FloorBoardRow[];
  /**
   * HAND bills — the dealer collects (2026-09-24, design §4). NEVER counted in
   * kg / L / stops (they ride no truck); listed in the open panel with their
   * chip so the planner can find them, and summed on the card face as
   * "+N Hand · X kg — not counted". Taken out of `rows` and `upcoming` both.
   */
  hand: FloorBoardRow[];
  /** The other tab this line's bills come from (Kamrej: "Upcountry"), or null. */
  reachLabel: string | null;
}

export interface RouteCard {
  /** Stable across reloads: `club:<id>`, or `other` for the Other routes card. */
  key: string;
  kind: "club" | "other";
  name: string;
  /** Club: its members, main first. Other routes: by kilos, No route last. */
  lines: RouteLine[];
  /** Every DUE bill on the card — the lines' rows together. What it counts. */
  rows: FloorBoardRow[];
  /** Every upcoming bill on the card — listed when open, never counted. */
  upcoming: FloorBoardRow[];
  /** Every Hand bill on the card — listed when open, never counted (see RouteLine.hand). */
  hand: FloorBoardRow[];
}

export interface RouteCardModel {
  /** First, the tab's clubs in their fixed order, empty ones included. */
  clubCards: RouteCard[];
  /**
   * Then ONE "Other routes" card (owner, 2026-09-19): every route of the tab
   * that is in no club and has bills, plus the route-less bills, one LINE each.
   * Always the last card. Null when there is nothing unclubbed at all.
   *
   * ⚠ DISPLAY-ONLY GROUPING. It is not a club and nothing is written for it:
   * the routes on it are simply the ones in no route_club_members row (Q53D
   * today; Parvat joined Ghod Dod + Udhana on 2026-10-06). It is built here,
   * from the rows, every render.
   */
  otherCard: RouteCard | null;
}

/**
 * Due today or overdue — the row's OWN `zone`, computed server-side by the one
 * expression the board shares (lib/floor/queries.ts), never a date compare
 * here: a null date is due, and a bill released early stays due.
 */
const isDue = (r: FloorBoardRow) => r.zone !== "upcoming";

/** A line of Other routes: its route id, or the one shared "No route" key. */
function otherLineKey(r: FloorBoardRow): string {
  return r.routeId === null || NO_ROUTE_IDS.includes(r.routeId) ? "none" : `r:${r.routeId}`;
}

/** Every card in board order: the clubs, then Other routes when there is one. */
function allCards(model: RouteCardModel): RouteCard[] {
  return model.otherCard ? [...model.clubCards, model.otherCard] : model.clubCards;
}

/**
 * Is this club on this tab? By the TYPES the tab covers (`scopeTypes`), never
 * `c.deliveryType === scope` — the "IGT / Cross" tab covers two types and its
 * key is not a type name (lib/floor/scope.ts), so that compare never matched
 * it (2026-10-02). Local and Upcountry cover one type each: unchanged. All has
 * no list (null) and draws no cards.
 */
function clubOnTab(c: FloorRouteClub, scope: FloorScope): boolean {
  return scopeTypes(scope)?.includes(c.deliveryType) ?? false;
}

/** Does this tab draw cards at all? Only when it has at least one club. */
export function tabHasClubs(clubs: FloorRouteClub[], scope: FloorScope): boolean {
  return clubs.some((c) => clubOnTab(c, scope));
}

/**
 * The cards for one tab.
 *
 * @param rows      the tab's pool rows, BOTH halves — due and upcoming. Split
 *                  here by the row's own `zone` (never a date compare): due
 *                  rows are counted, upcoming ones only listed (2026-09-19).
 * @param reachRows pool rows from EVERY tab, both halves, same filters — read
 *                  only for a club member with `reachFrom`, and only its rows
 *                  of that one other type.
 */
export function buildRouteCards(
  scope: FloorScope,
  clubs: FloorRouteClub[],
  rows: FloorBoardRow[],
  reachRows: FloorBoardRow[],
): RouteCardModel {
  const tabClubs = clubs
    .filter((c) => clubOnTab(c, scope))
    .sort((a, b) => a.sortOrder - b.sortOrder);
  const clubRouteIds = new Set(tabClubs.flatMap((c) => c.members.map((m) => m.routeId)));

  // The clubs, in sortOrder, members main first.
  const clubCards: RouteCard[] = tabClubs.map((c) => {
    const lines: RouteLine[] = [...c.members]
      .sort((a, b) => a.sortOrder - b.sortOrder)
      .map((m) => {
        const all =
          m.reachFrom === null
            ? rows.filter((r) => r.routeId === m.routeId)
            : reachRows.filter((r) => r.routeId === m.routeId && r.deliveryType === m.reachFrom);
        // Hand bills out of the counted halves FIRST (2026-09-24).
        const trucked = all.filter((r) => !r.isHand);
        return {
          key: `r:${m.routeId}`,
          name: m.routeName,
          rows: trucked.filter(isDue),
          upcoming: trucked.filter((r) => !isDue(r)),
          hand: all.filter((r) => r.isHand),
          reachLabel: m.reachFrom,
        };
      })
      // A member with no bills at all — due, upcoming or Hand — gets no line
      // (owner, 2026-09-24): "Olpad · No bills" is noise on the card.
      .filter((l) => l.rows.length > 0 || l.upcoming.length > 0 || l.hand.length > 0);
    return {
      key: `club:${c.id}`,
      kind: "club",
      name: c.name,
      lines,
      rows: lines.flatMap((l) => l.rows),
      upcoming: lines.flatMap((l) => l.upcoming),
      hand: lines.flatMap((l) => l.hand),
    };
  });

  // OTHER ROUTES — every route of this tab in no club, plus the route-less
  // bills, one line each on ONE card. A route whose only bills are upcoming
  // still gets its line (it reads "Upcoming only" and its bills open with the card);
  // upcoming bills with no route land on the "No route" line.
  const others = new Map<string, RouteLine>();
  for (const r of rows) {
    if (r.routeId !== null && (clubRouteIds.has(r.routeId) || HIDDEN_ROUTE_IDS.includes(r.routeId))) continue;
    const key = otherLineKey(r);
    const line = others.get(key) ?? {
      key,
      name: key === "none" ? NO_ROUTE_LABEL : r.route ?? NO_ROUTE_LABEL,
      rows: [],
      upcoming: [],
      hand: [],
      reachLabel: null,
    };
    (r.isHand ? line.hand : isDue(r) ? line.rows : line.upcoming).push(r);
    others.set(key, line);
  }
  // Lines by kilos due, highest first (owner, 2026-09-19); name breaks a tie so
  // the order never flickers between refreshes. "No route" is ALWAYS the last.
  const dueKg = (l: RouteLine) => sumWeightKg(l.rows).kg;
  const otherLines = Array.from(others.values()).sort((a, b) => {
    if (a.key === "none") return 1;
    if (b.key === "none") return -1;
    return dueKg(b) - dueKg(a) || a.name.localeCompare(b.name);
  });
  const otherCard: RouteCard | null =
    otherLines.length === 0
      ? null
      : {
          key: "other",
          kind: "other",
          name: OTHER_ROUTES_LABEL,
          lines: otherLines,
          rows: otherLines.flatMap((l) => l.rows),
          upcoming: otherLines.flatMap((l) => l.upcoming),
          hand: otherLines.flatMap((l) => l.hand),
        };

  return { clubCards, otherCard };
}

/**
 * The cards that are DRAWN, in board order (clubs, then Other routes): only
 * those with ANY bill, upcoming included (owner, 2026-09-24). A card whose
 * bills are all upcoming reads "Upcoming only" in place of its kilos.
 */
export function shownCards(model: RouteCardModel): RouteCard[] {
  return allCards(model).filter((c) => c.rows.length > 0 || c.upcoming.length > 0 || c.hand.length > 0);
}

// ── The board ───────────────────────────────────────────────────────────────

// FLOOR_SPINE, imported and never re-implemented (FLOOR §3) — the same sort
// every other floor table uses, so a bill sits in the same order as in Flat.
const sort = (rows: FloorBoardRow[]) => sortFloorRows(rows);

/**
 * Upcoming bills by due date, earliest first (owner). FLOOR_SPINE first, then a
 * STABLE sort on the date, so bills due the same day keep the spine's order.
 * `dispatchTargetDate` is the row's "YYYY-MM-DD" string, so text order is date
 * order; an upcoming row always has one (a null date is never upcoming).
 * THEN keepPairsAdjacent (2026-10-08): OBDs sharing an invoice stay together,
 * at the earliest-dated member's place.
 */
const sortUpcoming = (rows: FloorBoardRow[]) =>
  keepPairsAdjacent(sort(rows).sort((a, b) => (a.dispatchTargetDate ?? "").localeCompare(b.dispatchTargetDate ?? "")));

/** What each route's FloorTable needs beyond its rows — trip-desk's LeafProps. */
interface LeafWiring {
  selection?: ReadonlySet<FloorDeskKey>;
  onToggleRow?: (id: number) => void;
  /** Per-invoice ticks on a split OBD (P5-3) — spread into each FloorTable. */
  onToggleInvoice?: (invoiceRowId: number) => void;
  onToggleAll?: (rows: FloorBoardRow[]) => void;
  onMarkUrgent?: (id: number) => void;
  onOpenDetail: (id: number, invoiceSeq?: number) => void;
  gateOn: boolean;
}

// ── The layout (2026-09-19, owner; open state 2026-09-24) ───────────────────
//
// CLOSED: ONE GRID OF EQUAL CARDS that flow in order — clubs first by
// sortOrder, then the one Other routes card, always last (buildRouteCards) —
// only the cards with bills due (`shownCards`).
// Columns by screen width: 4 at ≥1470px, 3 at 1100–1469px, 2 below.
//
// ⚠ 1470, NOT 1400 (owner, 2026-09-19). Four equal columns at 1440px leave a
// card ~215px of text, and "Kamrej · Upcountry · 3 stops · 1,174 kg" needs
// 225px (measured in Chrome with the app's font) — the name was cut to
// "Ka…". From 1470px it fits whole.
//
// Every row uses the same track list, so the columns line up down the page,
// and a short last row leaves its cells empty rather than stretching its cards.
//
// OPEN: the grid gives way to a wrapping row of chips (one per shown card, same
// order) and the open card's bills full width under it — one chip when only
// one card is shown, never a different layout.
//
// ⚠ NOTHING COUNTS CARDS BY HAND. A new club or a new route with bills takes
// the next slot; see RouteCards for how every card gets the same height.

const FOUR_MIN = 1470;
const THREE_MIN = 1100;

function columnsFor(width: number): number {
  return width >= FOUR_MIN ? 4 : width >= THREE_MIN ? 3 : 2;
}

/**
 * Cards per row for the current window, following resizes. `matchMedia` change
 * events, never a key listener (floor-page owns the floor's only one).
 *
 * Starts at 4 — the desk runs at ~1920px — until the first effect reads the
 * real window; TripDesk only renders in the browser, so that read lands before
 * anyone can click.
 */
export function useCardColumns(): number {
  const [cols, setCols] = useState(4);
  useEffect(() => {
    const four = window.matchMedia(`(min-width: ${FOUR_MIN}px)`);
    const three = window.matchMedia(`(min-width: ${THREE_MIN}px)`);
    const read = () => setCols(columnsFor(window.innerWidth));
    read();
    four.addEventListener("change", read);
    three.addEventListener("change", read);
    return () => {
      four.removeEventListener("change", read);
      three.removeEventListener("change", read);
    };
  }, []);
  return cols;
}

function chunk<T>(items: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

export function RouteCards({
  model,
  columns,
  openKey,
  onOpenCard,
  empty,
  nowMs,
  anchorIso,
  variant,
  leaf,
}: {
  model: RouteCardModel;
  /** Cards per row — TripDesk passes `useCardColumns()`. */
  columns: number;
  /** The open card's key, or null for the grid (floor-page `openRouteCard`). */
  openKey: string | null;
  /** Open a card, switch to another, or null to go back to the grid. */
  onOpenCard: (key: string | null) => void;
  /** What to show when no card has a bill due — the pool's own empty state. */
  empty: ReactNode;
  nowMs: number;
  anchorIso: string;
  variant: FloorTableVariant;
  /** Forwarded unchanged to each route's FloorTable. No selection in History. */
  leaf: LeafWiring;
}) {
  const cards = shownCards(model);
  if (cards.length === 0) return <>{empty}</>;

  // A key that names no shown card (its last due bill went onto a trip) is the
  // grid — TripDesk also clears it, this just never renders a stale one.
  const open = cards.find((c) => c.key === openKey) ?? null;

  if (open !== null) {
    return (
      <div className="px-3.5 py-3.5">
        {/* The chip row ALWAYS, even for one card (owner, 2026-09-24) — Local
            and Upcountry look the same. Was: a "← Back to cards" button and the
            name when only one card was drawn. */}
        <div className="flex flex-wrap items-center gap-2.5">
          {cards.map((c) => (
            <Chip
              key={c.key}
              card={c}
              isOpen={c.key === open.key}
              onClick={() => onOpenCard(c.key === open.key ? null : c.key)}
            />
          ))}
          <EscHint />
        </div>
        <OpenPanel card={open} nowMs={nowMs} anchorIso={anchorIso} variant={variant} leaf={leaf} />
      </div>
    );
  }

  // 🔴 EVERY CARD THE SAME HEIGHT, ACROSS THE WHOLE BOARD (owner). The height
  // is the shown card with the MOST route lines — worked out from the data,
  // never a pixel number: every card is the same head plus `lineSlots`
  // equal-height line slots, so they come out identical.
  const lineSlots = Math.max(1, ...cards.map((c) => c.lines.length));
  // The "+N Hand" line is ONE slot every card carries when ANY card has Hand
  // bills (invisible on the rest), so every card on the board stays one height.
  const handSlot = cards.some((c) => c.hand.length > 0);
  // Same one-slot rule for the "N Direct Loading" line (2026-10-03).
  const directSlot = cards.some((c) => directRows(c.rows).length > 0);
  const tracks = `repeat(${columns}, minmax(0, 1fr))`;

  return (
    <div className="px-3.5 py-3.5">
      {chunk(cards, columns).map((row, i) => (
        <div key={i} className={`grid items-stretch gap-3 ${i === 0 ? "" : "mt-3"}`} style={{ gridTemplateColumns: tracks }}>
          {row.map((c) => (
            <CardButton
              key={c.key}
              card={c}
              lineSlots={lineSlots}
              handSlot={handSlot}
              directSlot={directSlot}
              onOpen={() => onOpenCard(c.key)}
            />
          ))}
        </div>
      ))}
    </div>
  );
}

/** Right end of the chip row. Esc itself is floor-page's (FLOOR §4.6). */
function EscHint() {
  return <span className="ml-auto whitespace-nowrap pl-3 text-[12px] text-[#96969f]">Esc to go back to cards</span>;
}

// ── The chips (2026-09-24, owner) ───────────────────────────────────────────
//
// A box, not a pill: ~190px, two lines — the card's name, then "744 kg · 5
// stops" (due bills only, like the card). The open one is brand-filled with a
// ✕; clicking it (✕ included — the ✕ is part of the one button) goes back to
// the grid. Any other chip switches straight to its card.

function Chip({ card, isOpen, onClick }: { card: RouteCard; isOpen: boolean; onClick: () => void }) {
  const cls = isOpen
    ? "border-brand-600 bg-brand-600 text-white"
    : "border-[#e7e7ee] bg-white text-[#1a1a22] hover:border-[#cfcfda]";
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={isOpen}
      className={`flex w-[190px] items-center gap-2 rounded-[14px] border px-5 py-3 text-left ${cls}`}
    >
      <span className="block min-w-0 flex-1">
        <span className="block truncate text-[15px] font-semibold">{card.name}</span>
        <span className={`block whitespace-nowrap text-[13px] tabular-nums ${isOpen ? "text-white/80" : "text-[#96969f]"}`}>
          {card.rows.length === 0
            ? "Upcoming only"
            : `${kgText(card.rows)} kg · ${plural(stopCount(card.rows), "stop", "stops")}`}
        </span>
      </span>
      {isOpen && (
        <span className="shrink-0 text-[15px] leading-none" aria-label="Close">
          &#x2715;
        </span>
      )}
    </button>
  );
}

// ── The cards ───────────────────────────────────────────────────────────────
//
// 🔴 THE CARD IS THE BUTTON (owner): no "Take both", no chevron. Click opens
// the bills of every route on it, and the grid becomes the chip row.
//
// ONE SHAPE FOR EVERY CARD, club or Other routes (owner, 2026-09-19): the
// head — name, big kilos, "N stops · L" — then one line per route with its
// bar. A one-route club has one line.
//
// ⚠ EQUAL HEIGHT IS BUILT, THEN STRETCHED. Each card is:
//     head  (always three rows: name, big figure, summary)
//     its route lines  (each reserving its bar's height, bar or not)
//     spacer lines  (lineSlots − its own lines; invisible)
// so every card has the same parts at the same sizes, across the whole board.
// The route lines start directly under the head, so the rows line up across
// cards, and the spare slots sit at the bottom. The grid row also stretches
// every card (`items-stretch` + `h-full`) to the tallest in its row, which
// absorbs any sub-pixel difference the slots leave.
// 2026-10-06: spacers moved from above the lines to below them; before this,
// short cards showed their routes pushed to the bottom. Do not revert.
//
// ⚠ A real <button>, so Tab and Enter/Space work with no key listener of ours:
// the floor has ONE window-level key listener and it is floor-page's (FLOOR
// §4.6). Its content is spans only — a <p> or <div> is not valid in a button.
//
// ⚠ TEXT NEVER WRAPS (owner). Every line is `whitespace-nowrap`; if a line
// ever outgrows its card, the route NAME gives way with an ellipsis and the
// numbers stay whole.

const CARD =
  "block h-full w-full min-w-0 cursor-pointer rounded-[11px] border border-[#e7e7ee] bg-white text-left hover:border-[#cfcfda]";
const LINE = "block border-t border-[#f1f1f6] px-3.5 pb-3 pt-[11px]";

function CardButton({
  card,
  lineSlots,
  handSlot,
  directSlot,
  onOpen,
}: {
  card: RouteCard;
  lineSlots: number;
  /** Some card on the board has Hand bills — reserve the "+N Hand" line. */
  handSlot: boolean;
  /** Some card on the board has Direct Loaded bills — reserve that line too. */
  directSlot: boolean;
  onOpen: () => void;
}) {
  const direct = directRows(card.rows);
  const spacers = Math.max(0, lineSlots - card.lines.length);
  // Nothing due, only later bills (owner, 2026-09-24): no kilos — the figures
  // count due bills only — just "Upcoming only", small and grey. A card whose
  // only bills are Hand reads "Hand only" instead.
  const upcomingOnly = card.rows.length === 0;
  const nothingDueLabel = card.upcoming.length > 0 ? "Upcoming only" : "Hand only";

  return (
    <button type="button" className={CARD} onClick={onOpen}>
      <span className="block px-3.5 pb-3 pt-3.5">
        <span className="mb-1 block truncate text-[13px] font-semibold text-[#61616d]">{card.name}</span>
        {/* The row keeps the big figure's 26px line box either way (its strut),
            so an "Upcoming only" card stays the board's one height. */}
        <span className="block whitespace-nowrap text-[26px] font-extrabold leading-[1.05] tracking-[-0.03em] tabular-nums text-[#1a1a22]">
          {upcomingOnly ? (
            <small className="text-[13px] font-medium tracking-normal text-[#96969f]">{nothingDueLabel}</small>
          ) : (
            <>
              {kgText(card.rows)}
              <small className="ml-[3px] text-[13px] font-semibold tracking-normal text-[#96969f]">kg</small>
            </>
          )}
        </span>
        <span className="mt-[5px] block whitespace-nowrap text-[12.5px] tabular-nums text-[#96969f]">
          {upcomingOnly ? (
            card.upcoming.length > 0 ? (
              <>{plural(stopCount(card.upcoming), "stop", "stops")} due later</>
            ) : (
              <>&nbsp;</>
            )
          ) : (
            <>
              {plural(stopCount(card.rows), "stop", "stops")} &middot; {formatLitres(sumLitres(card.rows))} L
            </>
          )}
        </span>
        {/* HAND (2026-09-24) — the dealer collects, so these bills ride no truck
            and are NOT in the kilos above. One line, data.brown (Hand's
            identity, UI §2.1). Invisible on a card with none, so the board
            keeps one card height. */}
        {handSlot && (
          <span
            className={`mt-[3px] block whitespace-nowrap text-[11.5px] font-semibold tabular-nums text-data-brown ${
              card.hand.length > 0 ? "" : "invisible"
            }`}
            aria-hidden={card.hand.length === 0}
          >
            +{card.hand.length} Hand &middot; {kgText(card.hand)} kg — not counted
          </span>
        )}
        {/* DIRECT LOADING (2026-10-03) — bills the supervisor sent straight to
            the truck: nobody picks them in the bay, they load from stock. They
            ARE in the kilos above (they ride this truck — unlike Hand); this
            line only names how much of the load comes off the shelf. Normal
            ink text + the truck, never brand. Same invisible-slot rule as Hand
            so every card keeps one height. */}
        {directSlot && (
          <span
            className={`mt-[3px] flex items-center gap-1 whitespace-nowrap text-[11.5px] font-semibold tabular-nums text-ink-900 ${
              direct.length > 0 ? "" : "invisible"
            }`}
            aria-hidden={direct.length === 0}
          >
            <Truck size={12} strokeWidth={2.4} className="shrink-0" />
            {direct.length} Direct Loading &middot; {kgText(direct)} kg — load from stock
          </span>
        )}
      </span>
      {card.lines.map((l) => (
        <span key={l.key} className={LINE}>
          <RouteLineBody line={l} />
        </span>
      ))}
      {Array.from({ length: spacers }, (_, i) => (
        <span key={`spacer:${i}`} className={`${LINE} invisible`} aria-hidden>
          <RouteLineBody line={{ key: "", name: "·", rows: [], upcoming: [], hand: [], reachLabel: null }} />
        </span>
      ))}
    </button>
  );
}

/**
 * One route line: name (+ the grey reach label), stops, kilos right, and the
 * bar under it. A route with only later bills says "Upcoming only" and KEEPS
 * the bar's space, empty — every line slot is one height, which is what lets
 * every card on the board come out the same height. A route with no bills at
 * all has no line (buildRouteCards).
 */
function RouteLineBody({ line: l }: { line: RouteLine }) {
  return (
    <>
      <span className="mb-2 flex items-baseline gap-2 whitespace-nowrap">
        <span className="min-w-0 truncate text-[14.5px] font-semibold text-[#1a1a22]">{l.name}</span>
        {l.reachLabel && <span className="shrink-0 text-[11px] text-[#96969f]">{l.reachLabel}</span>}
        {l.rows.length > 0 ? (
          <>
            <span className="shrink-0 text-[12px] tabular-nums text-[#96969f]">
              {plural(stopCount(l.rows), "stop", "stops")}
            </span>
            <span className="ml-auto shrink-0 text-[14px] font-bold tabular-nums text-[#1a1a22]">
              {kgText(l.rows)}
              <small className="ml-0.5 text-[11px] font-medium text-[#96969f]">kg</small>
            </span>
          </>
        ) : (
          <span className="shrink-0 text-[12px] text-[#96969f]">
            {l.upcoming.length > 0 ? "Upcoming only" : "Hand only"}
          </span>
        )}
      </span>
      {l.rows.length > 0 ? <StatusBar rows={l.rows} /> : <span className="block h-1" aria-hidden />}
    </>
  );
}

// ── The open panel ──────────────────────────────────────────────────────────
//
// One section per route with bills, main first: a small heading (name, the
// grey reach label, stops, kilos), then that route's bills — since 2026-10-06
// the due ones in DIVISION BANDS of SHIP-TO BLOCKS (RouteSectionBody below);
// the notes on one-table-per-route and Area that follow now describe the
// Hand + upcoming list only.
//
// ⚠ ONE FloorTable PER ROUTE, never one merged table: it keeps `toggleAll` per
// group — the contract lib/floor/selection.ts documents — and it is the
// pattern the trip panel's stops already use. Every FloorTable shares one
// colgroup, so the columns line up across sections.
//
// ⚠ AREA, NOT ROUTE (`showArea`, owner): every bill in a section is on the
// route its heading names.
//
// A route with nothing at all gets no section. A route whose only bills are
// upcoming DOES — its heading says "Upcoming only" (nothing due) and its table
// lists them.
//
// ⚠ ONE TABLE PER ROUTE, TODAY'S FIRST, THEN UPCOMING BY DATE — and no
// "Upcoming" divider (owner, 2026-09-19): the blue date in each row's Due
// cell is the explanation. So they go in as plain `rows`, NOT through
// FloorTable's `upcomingRows`, which is what draws the divider. The heading
// counts today's bills only, like the card.

function OpenPanel({
  card,
  nowMs,
  anchorIso,
  variant,
  leaf,
}: {
  card: RouteCard;
  nowMs: number;
  anchorIso: string;
  variant: FloorTableVariant;
  leaf: LeafWiring;
}) {
  const sections = card.lines.filter((l) => l.rows.length > 0 || l.upcoming.length > 0 || l.hand.length > 0);
  return (
    // ROUTE > BAND > BLOCK > ROW (owner, 2026-10-06): each route is its own
    // card, 24px apart, with the loudest heading on the panel.
    <div className="mt-3 flex flex-col gap-6">
      {sections.map((l) => (
        <div key={l.key} className="overflow-hidden rounded-[11px] border border-[#e7e7ee] bg-white">
          <div className="flex flex-wrap items-baseline gap-2.5 border-b border-[#e7e7ee] bg-[#fafafc] px-5 py-4">
            <span className="text-[20px] font-semibold text-[#1a1a22]">{l.name}</span>
            {l.reachLabel && <span className="text-[13px] text-[#96969f]">{l.reachLabel}</span>}
            <span className="text-[15px] tabular-nums text-[#96969f]">
              {l.rows.length > 0 ? (
                <>
                  {plural(stopCount(l.rows), "stop", "stops")} &middot; {kgText(l.rows)} kg
                </>
              ) : l.upcoming.length > 0 ? (
                "Upcoming only"
              ) : (
                "Hand only"
              )}
              {l.hand.length > 0 && (
                <span className="ml-[9px] font-semibold text-data-brown">
                  +{l.hand.length} Hand · {kgText(l.hand)} kg — not counted
                </span>
              )}
            </span>
          </div>
          <RouteSectionBody line={l} nowMs={nowMs} anchorIso={anchorIso} variant={variant} leaf={leaf} />
        </div>
      ))}
    </div>
  );
}

/** The site rule's one owner, asked — never re-derived (floor-table.tsx). */
const isSiteRow = (r: FloorBoardRow) => shipMarkers(r).isSite;

/**
 * One route section's bills (2026-10-06, owner; design:
 * docs/mockups/floor-trips/floor-division-blocks-final.html).
 *
 *   the DUE bills  → ONE column header, then DIVISION BANDS (70 → 77 → 74 →
 *                    Other), each holding one SHIP-TO BLOCK per stop, A–Z — a
 *                    block is a trip-style stop header over its own 7-column
 *                    table (`shipToBlock`, no header of its own: `part="body"`).
 *                    The single header is `part="head"` on the SAME arm, so the
 *                    columns line up down the section; its tick covers every due
 *                    bill in the section, as the route's table tick did.
 *   Hand + upcoming → TODAY'S LIST, unchanged: one FloorTable with Area, Hand
 *                    first, then upcoming by date (D8 — they never enter a band).
 *
 * The route heading above (OpenPanel) and its stop count are untouched.
 */
function RouteSectionBody({
  line: l,
  nowMs,
  anchorIso,
  variant,
  leaf,
}: {
  line: RouteLine;
  nowMs: number;
  anchorIso: string;
  variant: FloorTableVariant;
  leaf: LeafWiring;
}) {
  const bands = buildDivisionBands(l.rows, isSiteRow);
  const rest = [...sort(l.hand), ...sortUpcoming(l.upcoming)];
  const billedToFor = (r: FloorBoardRow) => billedToOf(r, isSiteRow(r));
  return (
    <>
      {bands.length > 0 && (
        <>
          <FloorTable
            rows={bands.flatMap((b) => b.rows)}
            nowMs={nowMs}
            anchorIso={anchorIso}
            variant={variant}
            shipToBlock
            part="head"
            {...leaf}
          />
          {bands.map((band, i) => (
            <div key={band.key}>
              <DivisionBand band={band} first={i === 0} />
              {band.blocks.map((block) => (
                <div key={block.key}>
                  <ShipToBlockHeader block={block} selection={leaf.selection} onToggleAll={leaf.onToggleAll} />
                  <FloorTable
                    rows={block.rows}
                    nowMs={nowMs}
                    anchorIso={anchorIso}
                    variant={variant}
                    shipToBlock
                    part="body"
                    billedToFor={block.billedToPerRow ? billedToFor : undefined}
                    {...leaf}
                  />
                </div>
              ))}
            </div>
          ))}
        </>
      )}
      {/* Hand bills still LIST here, each with its ✋ HAND chip — the planner
          needs to find them for a Hand trip — then the upcoming ones by date.
          The table they have always been in, minus the due bills above. */}
      {rest.length > 0 && (
        <div className={bands.length > 0 ? "mt-4 border-t border-[#e7e7ee]" : ""}>
          <FloorTable rows={rest} nowMs={nowMs} anchorIso={anchorIso} variant={variant} showArea {...leaf} />
        </div>
      )}
    </>
  );
}

// ════════════════════════════════════════════════════════════════════════════
// THE ALL TAB — FOUR CARDS (2026-10-02, owner; design:
// docs/mockups/floor-trips/floor-all-tab-final.html)
//
// Local · Upcountry · IGT / Cross · Missing customer, side by side, equal
// height. Replaces the All tab's long route list (ByRoute) on By route ONLY;
// the three typed tabs keep their own cards above, untouched.
//
// 🔴 NOTHING HERE RE-DERIVES A CARD. Each type card is `buildRouteCards` for
// that tab — the same clubs, order, reach and Hand exclusion the tab itself
// draws — so a number here is the number the tab shows when clicked through.
//
//   type card  header: dot(s), name, kg, stops + litres, StatusRing. Body: one
//              row per club (`clubCards`, empty ones INCLUDED — greyed "No
//              bills", not clickable), then Other routes when it has bills.
//              Header click → that tab, cards grid; row click → that tab with
//              that card open (TripDesk's `onOpenTab`).
//   missing    every pool bill with NO delivery type — on no typed tab, so
//              nothing else on the screen lists it. Always drawn: amber with
//              bills, green "All clear" without. Row click → the detail panel.
//
// HAND bills are left out of every number (kg, stops, litres, ring, bars),
// exactly as the tab cards leave them out — they ride no truck.

/** The three typed tabs, in card order. */
const ALL_TYPE_TABS: Array<Exclude<FloorScope, "All">> = ["Local", "Upcountry", "IGT / Cross"];

/** Each tab's delivery-type dot(s) — the data.* palette (tailwind.config.ts). */
const TAB_DOTS: Record<Exclude<FloorScope, "All">, string[]> = {
  Local: ["bg-data-blue"],
  Upcountry: ["bg-data-orange"],
  "IGT / Cross": ["bg-data-teal", "bg-data-rose"],
};

/** One fixed row height, so rows line up across the four cards (64px). */
const ALL_ROW = "flex h-16 w-full flex-col justify-center px-6 text-left";

const ALL_CARD = "flex min-w-0 flex-col overflow-hidden rounded-[14px] border bg-white";

/**
 * The header ring — the same five SEGMENTS as StatusBar, around a bill count.
 * New (2026-10-02); nothing else on the floor draws a ring.
 */
export function StatusRing({ rows, label }: { rows: FloorBoardRow[]; label: number }) {
  const R = 23;
  const C = 2 * Math.PI * R;
  const counts = barCounts(rows);
  const n = rows.length;
  const parts = n === 0 ? [] : SEGMENTS.filter((s) => counts[s.key] > 0);
  let offset = 0;
  return (
    <span className="relative h-16 w-16 shrink-0" aria-hidden>
      <svg width="64" height="64" viewBox="0 0 54 54" className="-rotate-90">
        <circle r={R} cx="27" cy="27" fill="none" stroke="#f1f1f6" strokeWidth="4.5" />
        {parts.map((s) => {
          const len = (counts[s.key] / n) * C;
          // A hairline between segments, never on a lone one (it would read as a break).
          const gap = parts.length > 1 && len > 3 ? 1.4 : 0;
          const el = (
            <circle
              key={s.key}
              r={R}
              cx="27"
              cy="27"
              fill="none"
              stroke={s.color}
              strokeWidth="4.5"
              strokeDasharray={`${Math.max(len - gap, 0.5)} ${C - len + gap}`}
              strokeDashoffset={-offset}
            />
          );
          offset += len;
          return el;
        })}
      </svg>
      <span className="absolute inset-0 flex flex-col items-center justify-center leading-none">
        <span className="text-[17px] font-bold tabular-nums text-[#1a1a22]">{label}</span>
        <span className="mt-[3px] text-[10px] font-medium text-[#96969f]">bills</span>
      </span>
    </span>
  );
}

/** The header's figures over the bills it counts (due, not Hand). */
function AllHeadFigures({ rows }: { rows: FloorBoardRow[] }) {
  return (
    <>
      <span className="mt-2 block whitespace-nowrap text-[30px] font-bold leading-none tracking-[-0.025em] tabular-nums text-[#1a1a22]">
        {kgText(rows)}
        <small className="ml-1 text-[13px] font-medium tracking-normal text-[#96969f]">kg</small>
      </span>
      <span className="mt-2.5 flex gap-4 whitespace-nowrap text-[12px] tabular-nums text-[#6b7280]">
        <span>
          <b className="font-semibold text-[#374151]">{stopCount(rows)}</b> stops
        </span>
        <span>
          <b className="font-semibold text-[#374151]">{formatLitres(sumLitres(rows))}</b> L
        </span>
      </span>
    </>
  );
}

/**
 * The All tab's name for a row (owner, 2026-10-03). A club keeps its name. The
 * Other routes row names what is IN it today, from its lines — the same route
 * names its member lines use, "No route" included: "Q53D", "Q53D + No route",
 * "Q53D + 2 more" (Parvat left it for Ghod Dod + Udhana on 2026-10-06 — club
 * membership is data). Lines exist only for routes with bills, so the name
 * always describes today's bills. The typed tabs' card keeps "Other routes".
 */
function allRowName(card: RouteCard): string {
  if (card.kind !== "other") return card.name;
  const names = card.lines.map((l) => l.name);
  if (names.length === 0) return card.name;
  if (names.length === 1) return names[0];
  if (names.length === 2) return `${names[0]} + ${names[1]}`;
  return `${names[0]} + ${names.length - 1} more`;
}

/** A club (or Other routes) row on a type card. */
function AllClubRow({ card, onOpen }: { card: RouteCard; onOpen: () => void }) {
  const name = allRowName(card);
  const empty = card.rows.length === 0 && card.upcoming.length === 0 && card.hand.length === 0;
  if (empty) {
    return (
      <div className={`${ALL_ROW} cursor-default`}>
        <span className="flex items-baseline gap-2 whitespace-nowrap">
          <span className="min-w-0 truncate text-[13px] font-medium text-[#c4c7cf]">{name}</span>
          <span className="ml-auto text-[13px] font-medium text-[#c4c7cf]">No bills</span>
        </span>
        <span className="mt-2.5 block h-1 rounded-[2px] bg-[#f1f1f6]" aria-hidden />
      </div>
    );
  }
  // Nothing due — the same words today's card uses (CardButton).
  const nothingDue = card.rows.length === 0;
  return (
    <button type="button" className={`${ALL_ROW} cursor-pointer hover:bg-[#fafafc]`} onClick={onOpen}>
      <span className="flex w-full items-baseline gap-2 whitespace-nowrap">
        <span className="min-w-0 truncate text-[13px] font-semibold text-[#1a1a22]">{name}</span>
        {nothingDue ? (
          <span className="ml-auto text-[12px] text-[#96969f]">{card.upcoming.length > 0 ? "Upcoming only" : "Hand only"}</span>
        ) : (
          <>
            <span className="shrink-0 text-[12px] tabular-nums text-[#96969f]">{plural(stopCount(card.rows), "stop", "stops")}</span>
            <span className="ml-auto shrink-0 text-[13px] font-semibold tabular-nums text-[#1a1a22]">
              {kgText(card.rows)}
              <small className="ml-0.5 text-[11.5px] font-normal text-[#96969f]">kg</small>
            </span>
          </>
        )}
      </span>
      {nothingDue ? <span className="mt-2.5 block h-1 w-full" aria-hidden /> : <StatusBar rows={card.rows} className="mt-2.5" />}
    </button>
  );
}

function AllTypeCard({
  tab,
  model,
  onOpenTab,
}: {
  tab: Exclude<FloorScope, "All">;
  model: RouteCardModel;
  onOpenTab: (tab: Exclude<FloorScope, "All">, cardKey: string | null) => void;
}) {
  // Every club, empty ones too; Other routes only when it has a bill.
  const shownOther = model.otherCard !== null && shownCards({ clubCards: [], otherCard: model.otherCard }).length > 0;
  const rowCards: RouteCard[] = shownOther && model.otherCard ? [...model.clubCards, model.otherCard] : model.clubCards;
  const due = rowCards.flatMap((c) => c.rows);
  return (
    <section className={`${ALL_CARD} border-[#ecedf1]`}>
      <button
        type="button"
        title={`Open ${tab}`}
        className="flex items-center gap-4 border-b border-[#ecedf1] px-6 py-[22px] text-left hover:bg-[#fafafc]"
        onClick={() => onOpenTab(tab, null)}
      >
        <span className="min-w-0 flex-1">
          <span className="flex items-center gap-2 text-[13px] font-semibold text-[#374151]">
            <span className="inline-flex gap-[3px]">
              {TAB_DOTS[tab].map((d) => (
                <span key={d} className={`h-2 w-2 rounded-full ${d}`} />
              ))}
            </span>
            {tab}
          </span>
          <AllHeadFigures rows={due} />
        </span>
        <StatusRing rows={due} label={due.length} />
      </button>
      <div className="flex flex-1 flex-col py-1.5 [&>*+*]:shadow-[inset_0_1px_0_#f3f4f7]">
        {rowCards.map((c) => (
          <AllClubRow key={c.key} card={c} onOpen={() => onOpenTab(tab, c.key)} />
        ))}
      </div>
    </section>
  );
}

/** The tiny uppercase key over a value — the detail panel's Cell label look. */
const MISSING_KEY = "text-[9.5px] font-semibold uppercase tracking-[0.05em] text-ink-400";

/**
 * One Missing customer row (2026-10-10, design:
 * docs/mockups/floor-trips/missing-customer-rows.html, `rowG`). Its own auto
 * height — NOT `ALL_ROW`, whose fixed 64px keeps the three type cards' rows
 * aligned. Ship-to + kg, then "Bill to", then two documents side by side: OBD
 * (number, then its date + time — the Floor table's clock and ✉ mark, as
 * ObdDateLine draws them) and Invoice (number, then its date). No invoice →
 * that column is blank, never a dash (InvoiceLines' rule). Layout only: every
 * field was already on the board row.
 */
function MissingCustomerRow({ row: r, onOpen }: { row: FloorBoardRow; onOpen: () => void }) {
  const billTo = r.billToName?.trim() || null;
  const obdIso = r.obdDateTime instanceof Date ? r.obdDateTime.toISOString() : r.obdDateTime;
  return (
    // Between bills: a SOLID ink-200 line, a step darker than the dashed ink-100
    // one inside the row, so two bills never read as one block (owner, 2026-10-10).
    <button
      type="button"
      className="block w-full cursor-pointer border-t border-ink-200 px-4 py-4 text-left first:border-t-0 hover:bg-ink-25"
      onClick={onOpen}
    >
      <span className="flex items-baseline justify-between gap-2">
        <span className="min-w-0 truncate text-[13px] font-semibold text-ink-900">{r.dealerName}</span>
        <span className="shrink-0 text-[13px] font-semibold tabular-nums text-ink-900">
          {kgText([r])}
          <small className="ml-0.5 text-[11.5px] font-normal text-ink-400">kg</small>
        </span>
      </span>
      {/* "Fix area" (customer on file, area gives no type) keeps its tag here,
          at the right of the bill-to line; "Customer missing" is the card's
          own title, so rows no longer repeat it. */}
      {(billTo || r.dealerInMaster) && (
        <span className="mt-0.5 flex items-baseline gap-2">
          <span className="min-w-0 truncate text-[11.5px] text-ink-400">
            {billTo && (
              <>
                Bill to <b className="font-semibold text-ink-600">{billTo}</b>
              </>
            )}
          </span>
          {r.dealerInMaster && <span className="ml-auto shrink-0 text-[11px] font-semibold text-warn-text">Fix area</span>}
        </span>
      )}
      <span className="mt-2 grid grid-cols-2 gap-x-3 border-t border-dashed border-ink-100 pt-2">
        <span className="block min-w-0">
          <span className={`block ${MISSING_KEY}`}>OBD</span>
          <span className="mt-0.5 block truncate text-[12px] font-semibold tabular-nums text-ink-900">{r.obdNumber}</span>
          <span className="mt-[5px] flex items-center gap-1 whitespace-nowrap text-[11px] tabular-nums text-ink-400">
            {fmtDateTime(obdIso)}
            {r.isEmailTime && (
              <span title="Email time" className="inline-flex shrink-0">
                <Mail size={9.5} />
              </span>
            )}
          </span>
        </span>
        <span className="block min-w-0">
          <span className={`block ${MISSING_KEY}`}>Invoice</span>
          {r.invoiceNo && (
            <span className="mt-0.5 block truncate text-[12px] font-semibold tabular-nums text-ink-900">{r.invoiceNo}</span>
          )}
          {r.invoiceDate && (
            <span className="mt-[5px] block truncate text-[11px] tabular-nums text-ink-400">{formatDateIST(r.invoiceDate)}</span>
          )}
        </span>
      </span>
    </button>
  );
}

/**
 * MISSING CUSTOMER — every pool bill with no delivery type. Its customer is
 * not in delivery_point_master ("Customer missing", `dealerInMaster` false),
 * or it is and its area gives no delivery type ("Fix area"). Nothing here is
 * ever hidden: Hand bills are listed too, only left out of the figures.
 */
function MissingCustomerCard({ rows, onOpenDetail }: { rows: FloorBoardRow[]; onOpenDetail: (orderId: number) => void }) {
  const counted = rows.filter((r) => !r.isHand);
  const title = (dot: string) => (
    <span className="flex items-center gap-2 text-[13px] font-semibold text-[#374151]">
      <span className={`h-2 w-2 rounded-full ${dot}`} />
      Missing customer
    </span>
  );
  if (rows.length === 0) {
    return (
      <section className={`${ALL_CARD} border-[#ecedf1]`}>
        <div className="flex items-center gap-4 border-b border-[#ecedf1] px-6 py-[22px]">
          <span className="min-w-0 flex-1">
            {title("bg-[#9ca3af]")}
            <span className="mt-2 block text-[30px] font-bold leading-none tracking-[-0.025em] tabular-nums text-[#1a1a22]">
              0<small className="ml-1 text-[13px] font-medium tracking-normal text-[#96969f]">bills</small>
            </span>
            <span className="mt-2.5 block text-[12px] text-[#6b7280]">Every bill has a customer and an area</span>
          </span>
          <StatusRing rows={[]} label={0} />
        </div>
        <div className="flex flex-1 flex-col items-center justify-center gap-2.5 px-6 py-8 text-center">
          <span className="flex h-11 w-11 items-center justify-center rounded-full bg-[#ecfdf3] text-[18px] font-bold text-[#15803d]">
            ✓
          </span>
          <strong className="text-[13.5px] font-semibold text-[#15803d]">All clear</strong>
          <span className="max-w-[210px] text-[12px] leading-normal text-[#9ca3af]">
            A bill shows up here when its customer is not on file or its area has no delivery type.
          </span>
        </div>
      </section>
    );
  }
  return (
    <section className={`${ALL_CARD} border-[#fce7b2]`}>
      <div className="flex items-center gap-4 border-b border-[#fce7b2] bg-[#fffbeb] px-6 py-[22px]">
        <span className="min-w-0 flex-1">
          {title("bg-[#b45309]")}
          <AllHeadFigures rows={counted} />
        </span>
        <StatusRing rows={counted} label={rows.length} />
      </div>
      {/* The line between rows is MissingCustomerRow's own border-t. */}
      <div className="flex flex-1 flex-col py-1.5">
        {sort(rows).map((r) => (
          <MissingCustomerRow key={r.orderId} row={r} onOpen={() => onOpenDetail(r.orderId)} />
        ))}
      </div>
    </section>
  );
}

/**
 * The All tab's By route view. `rows` is the pool, both halves, unscoped;
 * `reachRows` the rows the typed tabs hand buildRouteCards for reach.
 */
export function AllRouteCards({
  rows,
  clubs,
  reachRows,
  onOpenTab,
  onOpenDetail,
}: {
  rows: FloorBoardRow[];
  clubs: FloorRouteClub[];
  reachRows: FloorBoardRow[];
  onOpenTab: (tab: Exclude<FloorScope, "All">, cardKey: string | null) => void;
  onOpenDetail: (orderId: number) => void;
}) {
  return (
    <div className="grid grid-cols-2 items-stretch gap-5 px-3.5 py-3.5 min-[1280px]:grid-cols-4">
      {ALL_TYPE_TABS.map((tab) => (
        <AllTypeCard
          key={tab}
          tab={tab}
          model={buildRouteCards(tab, clubs, rowsInScope(rows, tab), reachRows)}
          onOpenTab={onOpenTab}
        />
      ))}
      <MissingCustomerCard rows={rows.filter((r) => r.deliveryType === null)} onOpenDetail={onOpenDetail} />
    </div>
  );
}
