// lib/stock-audit/summary.test.ts — npx tsx --test lib/stock-audit/summary.test.ts
//
// The one per-SKU summer (v27.82): Total = every live line; Sound / Leaky /
// Damaged split; NULL-condition lines in Total only. Pure.

import test from "node:test";
import assert from "node:assert/strict";
import { sumRows, summariseBySku, type SummaryInputLine } from "./summary";

function line(material: string, qty: number, condition: string | null, extra: Partial<SummaryInputLine> = {}): SummaryInputLine {
  return { material, inCatalog: true, skuDescription: `D ${material}`, skuPack: "1L", qty, condition, ...extra };
}

test("splits one SKU's pieces by condition", () => {
  const [r] = summariseBySku([line("A1", 10, "sound"), line("A1", 3, "leaky"), line("A1", 2, "damaged"), line("A1", 5, "sound")]);
  assert.equal(r.qty, 20);
  assert.equal(r.lines, 4);
  assert.deepEqual([r.soundQty, r.leakyQty, r.damagedQty], [15, 3, 2]);
});

test("NULL condition (pre-v27.82 lines) counts in Total only", () => {
  const [r] = summariseBySku([line("B1", 7, null), line("B1", 4, null)]);
  assert.equal(r.qty, 11);
  assert.deepEqual([r.soundQty, r.leakyQty, r.damagedQty], [0, 0, 0]);
});

test("Sound + Leaky + Damaged + NULL = Total, per SKU, on a mixed audit", () => {
  const input = [
    line("C2", 9, null), line("C1", 6, "sound"), line("C2", 1, "damaged"), line("C1", 4, null),
    line("C3", 8, "leaky"), line("C1", 2, "leaky"), line("C3", 5, "sound"),
  ];
  const rows = summariseBySku(input);
  assert.deepEqual(rows.map((r) => r.material), ["C1", "C2", "C3"]); // sorted
  for (const r of rows) {
    const nullQty = input.filter((l) => l.material === r.material && l.condition === null).reduce((s, l) => s + l.qty, 0);
    assert.equal(r.soundQty + r.leakyQty + r.damagedQty + nullQty, r.qty, r.material);
  }
});

test("latest non-null snapshot names the row; inCatalog is OR", () => {
  const [r] = summariseBySku([
    line("D1", 1, "sound", { skuDescription: "OLD", inCatalog: false }),
    line("D1", 1, "sound", { skuDescription: null, skuPack: null }),
    line("D1", 1, "sound", { skuDescription: "NEW" }),
  ]);
  assert.equal(r.description, "NEW");
  assert.equal(r.pack, "1L");
  assert.equal(r.inCatalog, true);
});

test("sumRows: the totals row sums every column", () => {
  const rows = summariseBySku([line("E1", 10, "sound"), line("E2", 3, "leaky"), line("E2", 4, null), line("E3", 2, "damaged")]);
  assert.deepEqual(sumRows(rows), { qty: 19, lines: 4, soundQty: 10, leakyQty: 3, damagedQty: 2 });
  assert.deepEqual(sumRows([]), { qty: 0, lines: 0, soundQty: 0, leakyQty: 0, damagedQty: 0 });
});
