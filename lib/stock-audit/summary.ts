// lib/stock-audit/summary.ts — THE one place stock-count lines are summed per
// SKU (v27.82 desk side, 2026-12-02). Called only by lib/stock-audit/queries.ts:
// getAuditDetail (the desk's SKU summary + its totals row) and getRegisterRows
// (the XLS). No screen and no workbook re-adds anything.
//
// 🔴 PURE — no Prisma, no React, no xlsx (tested in summary.test.ts).
//
// THE SPLIT: Total pcs is the FULL physical count — every live line, whatever
// its condition, NULL included. Sound / Leaky / Damaged pcs are the lines with
// that condition. NULL-condition lines (every line saved before v27.82 — the
// whole of SA-0001…SA-0003) count in Total ONLY, so
//     soundQty + leakyQty + damagedQty + (NULL lines' qty) === qty
// always, and the three can sum to LESS than Total on an old audit. That gap
// is the unlabelled stock, not an error.
//
// Callers pass LIVE lines only (isRemoved false), oldest first, so the latest
// non-null description / pack snapshot names the row (the rule getAuditDetail
// and getRegisterRows already used).

export interface SummaryInputLine {
  material: string;
  inCatalog: boolean;
  skuDescription: string | null;
  skuPack: string | null;
  qty: number;
  condition: string | null;
}

export interface ConditionSplit {
  soundQty: number;
  leakyQty: number;
  damagedQty: number;
}

export interface SkuAggregate extends ConditionSplit {
  material: string;
  description: string | null;
  pack: string | null;
  inCatalog: boolean;
  /** Every live line's qty — all conditions AND NULL. */
  qty: number;
  lines: number;
}

export interface SummaryTotals extends ConditionSplit {
  qty: number;
  lines: number;
}

function addCondition(row: ConditionSplit, condition: string | null, qty: number): void {
  if (condition === "sound") row.soundQty += qty;
  else if (condition === "leaky") row.leakyQty += qty;
  else if (condition === "damaged") row.damagedQty += qty;
  // NULL (or anything chk_sal_condition would never allow): Total only.
}

/** One row per SKU, sorted by material. */
export function summariseBySku(lines: readonly SummaryInputLine[]): SkuAggregate[] {
  const map = new Map<string, SkuAggregate>();
  for (const l of lines) {
    let row = map.get(l.material);
    if (!row) {
      row = {
        material: l.material,
        description: l.skuDescription,
        pack: l.skuPack,
        inCatalog: l.inCatalog,
        qty: 0,
        lines: 0,
        soundQty: 0,
        leakyQty: 0,
        damagedQty: 0,
      };
      map.set(l.material, row);
    } else {
      if (l.skuDescription !== null) row.description = l.skuDescription;
      if (l.skuPack !== null) row.pack = l.skuPack;
      row.inCatalog = row.inCatalog || l.inCatalog;
    }
    row.qty += l.qty;
    row.lines += 1;
    addCondition(row, l.condition, l.qty);
  }
  return Array.from(map.values()).sort((a, b) => a.material.localeCompare(b.material));
}

/** The totals row — every column summed over the rows given (the shown set). */
export function sumRows(rows: readonly (ConditionSplit & { qty: number; lines: number })[]): SummaryTotals {
  const t: SummaryTotals = { qty: 0, lines: 0, soundQty: 0, leakyQty: 0, damagedQty: 0 };
  for (const r of rows) {
    t.qty += r.qty;
    t.lines += r.lines;
    t.soundQty += r.soundQty;
    t.leakyQty += r.leakyQty;
    t.damagedQty += r.damagedQty;
  }
  return t;
}
