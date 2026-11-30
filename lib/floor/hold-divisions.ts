// Floor Control — the On hold tab BY DIVISION (2026-11-30, owner; mockup
// docs/mockups/floor-hold/hold-by-division.html).
//
// PURE. No Prisma, no I/O, no React. Read by components/floor/hold-tab.tsx +
// hold-stats.tsx (the screen) AND lib/floor/hold-workbook.ts (Export XLS), so
// the screen and the file cannot disagree about a division, a total or an order.
//
// THE DIVISION is the Floor tab's own rule — divisionOf (division-blocks.ts):
// 70 · 74 · 77 each their own; 76, 10 ("Deco") and null all in "Other
// divisions". It reads row.smuCode, which getFloorHold fills from orders.smu
// through SMU_CODE_BY_NAME (floorExtras only).
//
// COUNTS AND TOTALS (owner, 2026-11-30):
//   · "bills" = OBDs. A division's / the total's figures are summed over the
//     UN-EXPANDED rows, so a split OBD going to two shops (expandHoldByShop puts
//     it in both dealer groups) is one bill and its litres are counted once.
//   · litres / kg follow the floor's load rule (lib/orders/gift.ts): a gift is
//     0, a missing kg makes the kg a lower bound (kgUnknown > 0).
//   · a dealer group's figures are its own rows (each copy narrowed to that
//     shop's parts), exactly what DealerHeader prints.
//
// ORDER: divisions by litres, highest first; inside a division the dealer
// groups by litres, highest first. A tie keeps groupHoldByDealer's order
// (newest hold first), then the division band order 70 → 77 → 74 → Other, so
// nothing flickers between refreshes. Rows inside a dealer group are unchanged.

import { DIVISION_NAME, DIVISION_ORDER, divisionOf, type DivisionKey } from "@/lib/floor/division-blocks";
import { groupHoldByDealer, type HoldDealerGroup } from "@/lib/floor/hold-groups";
import { SMU_CODE_BY_NAME } from "@/lib/import-upsert/types";
import { loadKg, loadLitres } from "@/lib/orders/gift";
import type { FloorHoldRow } from "@/lib/floor/types";

export type HoldDivisionKey = DivisionKey;

/** The band a held bill sits in — the Floor tab's divisionOf, unchanged. */
export function holdDivisionKey(row: Pick<FloorHoldRow, "smuCode">): HoldDivisionKey {
  return divisionOf({ smuCode: row.smuCode ?? null });
}

export interface HoldTotals {
  /** OBDs — never invoice rows, never per-shop copies. */
  obds: number;
  litres: number;
  kg: number;
  /** Bills with no weight — the kg is then a lower bound. */
  kgUnknown: number;
}

export interface HoldDivision extends HoldTotals {
  key: HoldDivisionKey;
  name: string;
  /** Share of the total litres, 0–100 (0 when the total is 0). The TRUE share. */
  pct: number;
  /** The division's bills, un-expanded (one per OBD). */
  rows: FloorHoldRow[];
  /** Dealer groups, highest litres first. */
  groups: HoldDealerGroup[];
}

export interface HoldDivisionView {
  divisions: HoldDivision[];
  total: HoldTotals;
}

type LoadRow = Pick<FloorHoldRow, "volumeLitres" | "weightKg" | "isGift">;

function totalsOf(rows: readonly LoadRow[]): HoldTotals {
  let litres = 0;
  let kg = 0;
  let kgUnknown = 0;
  for (const r of rows) {
    litres += loadLitres(r.volumeLitres, r.isGift);
    const k = loadKg(r.weightKg, r.isGift);
    if (k === null) kgUnknown++;
    else kg += k;
  }
  return { obds: rows.length, litres, kg, kgUnknown };
}

/** A dealer group's litres — its own (per-shop narrowed) rows. */
export function groupLitres(group: HoldDealerGroup): number {
  return group.rows.reduce((s, r) => s + loadLitres(r.volumeLitres, r.isGift), 0);
}

export function buildHoldDivisions(rows: readonly FloorHoldRow[]): HoldDivisionView {
  const total = totalsOf(rows);
  const divisions: HoldDivision[] = [];
  for (const key of DIVISION_ORDER) {
    const inDiv = rows.filter((r) => holdDivisionKey(r) === key);
    if (inDiv.length === 0) continue;
    const t = totalsOf(inDiv);
    // Array.prototype.sort is stable: equal litres keep the newest-hold order.
    const groups = groupHoldByDealer(inDiv)
      .map((g) => ({ g, l: groupLitres(g) }))
      .sort((a, b) => b.l - a.l)
      .map((x) => x.g);
    divisions.push({
      ...t,
      key,
      name: DIVISION_NAME[key],
      pct: total.litres > 0 ? (t.litres / total.litres) * 100 : 0,
      rows: inDiv,
      groups,
    });
  }
  // Stable: equal litres keep DIVISION_ORDER.
  divisions.sort((a, b) => b.litres - a.litres);
  return { divisions, total };
}

/**
 * Bar segment widths in %, one per division, in the same order: proportional
 * to litres, but never under `min` (so each division's figures fit under its
 * own colour), summing to 100. Total litres 0 (or every division at the
 * minimum) → equal widths. Never NaN.
 */
export function segmentWidths(divisions: ReadonlyArray<Pick<HoldDivision, "litres">>, min = 18): number[] {
  const n = divisions.length;
  if (n === 0) return [];
  const equal = () => divisions.map(() => 100 / n);
  const total = divisions.reduce((s, d) => s + Math.max(0, d.litres), 0);
  if (total <= 0 || n * min >= 100) return equal();
  const fixed = divisions.map(() => false);
  let widths = equal();
  // Each pass can only pin MORE segments to the minimum, so n passes settle it.
  for (let pass = 0; pass <= n; pass++) {
    const free = 100 - fixed.filter(Boolean).length * min;
    const rest = divisions.reduce((s, d, i) => s + (fixed[i] ? 0 : Math.max(0, d.litres)), 0);
    const loose = fixed.filter((f) => !f).length;
    widths = divisions.map((d, i) =>
      fixed[i] ? min : rest > 0 ? (Math.max(0, d.litres) / rest) * free : free / loose,
    );
    let changed = false;
    widths.forEach((w, i) => {
      if (!fixed[i] && w < min) {
        fixed[i] = true;
        changed = true;
      }
    });
    if (!changed) break;
  }
  return widths;
}

/** SMU name by code — the inverse of SMU_CODE_BY_NAME (70 / 74 / 76 / 77 / 10). */
const SMU_NAME_BY_CODE: Record<string, string> = Object.fromEntries(
  Object.entries(SMU_CODE_BY_NAME).map(([name, code]) => [code, name]),
);

/**
 * The Details sheet's Division / Division name for a bill — its OWN code, not
 * the band (a 76 bill says 76 · Distributor although it sits in Other):
 * 70 / 74 / 76 / 77 → the SMU name; 10 → "Deco (unmapped)" (CLAUDE_PICKING's
 * parked division); null → blank code, "No division".
 */
export function divisionLabel(smuCode: string | null | undefined): { code: string; name: string } {
  if (!smuCode) return { code: "", name: "No division" };
  if (smuCode === "10") return { code: "10", name: "Deco (unmapped)" };
  return { code: smuCode, name: SMU_NAME_BY_CODE[smuCode] ?? "Unknown division" };
}

/** "70 · Deco Retail", or "Other divisions" — a band's label as text. */
export function divisionTitle(key: HoldDivisionKey): string {
  return key === "other" ? DIVISION_NAME.other : `${key} · ${DIVISION_NAME[key]}`;
}
