// lib/stock-audit/workbook.test.ts — npx tsx --test lib/stock-audit/workbook.test.ts
//
// The XLS shape (v27.82): 8 columns, the original 5 unchanged and in place,
// then Sound / Leaky / Damaged pcs as NUMBER cells. Still one row per SKU.

import test from "node:test";
import assert from "node:assert/strict";
import * as XLSX from "xlsx";
import { buildStockAuditWorkbook } from "./workbook";

function read(buf: ArrayBuffer): XLSX.WorkSheet {
  const wb = XLSX.read(new Uint8Array(buf), { type: "array" });
  return wb.Sheets[wb.SheetNames[0]];
}

test("8 columns; the first five unchanged; then the three condition columns", () => {
  const ws = read(buildStockAuditWorkbook([]));
  const head = (XLSX.utils.sheet_to_json(ws, { header: 1 }) as unknown[][])[0];
  assert.deepEqual(head, ["SKU", "Description", "Pack", "Total pcs", "Lines", "Sound pcs", "Leaky pcs", "Damaged pcs"]);
});

test("one row per SKU; the condition pcs are NUMBER cells; SKU stays text", () => {
  const ws = read(
    buildStockAuditWorkbook([
      { material: "01033071", description: "X", pack: "1L", qty: 20, lines: 3, soundQty: 12, leakyQty: 3, damagedQty: 0 },
      { material: "B2", description: null, pack: null, qty: 5, lines: 1, soundQty: 0, leakyQty: 0, damagedQty: 0 },
    ]),
  );
  const rows = XLSX.utils.sheet_to_json(ws, { header: 1 }) as unknown[][];
  assert.equal(rows.length, 3); // header + 2 SKUs
  assert.equal(ws["A2"].t, "s");
  assert.equal(ws["A2"].v, "01033071"); // leading zero kept
  for (const ref of ["D2", "E2", "F2", "G2", "H2"]) assert.equal(ws[ref].t, "n", ref);
  assert.deepEqual([ws["F2"].v, ws["G2"].v, ws["H2"].v], [12, 3, 0]);
});
