// lib/stock-audit/workbook.test.ts — npx tsx --test lib/stock-audit/workbook.test.ts
//
// The XLS shape (v27.82): 8 columns, the original 5 unchanged and in place,
// then Sound / Leaky / Damaged pcs as NUMBER cells. Still one row per SKU.

import test from "node:test";
import assert from "node:assert/strict";
import * as XLSX from "xlsx";
import { buildStockAuditWorkbook, type StockAuditLineRow } from "./workbook";

function read(buf: ArrayBuffer, sheet = 0): XLSX.WorkSheet {
  const wb = XLSX.read(new Uint8Array(buf), { type: "array" });
  return wb.Sheets[wb.SheetNames[sheet]];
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

// ── Sheet 2 "Lines" (count sequence, 2026-12-02) ───────────────────────────

function LR(id: number, material: string, over: Partial<StockAuditLineRow> = {}): StockAuditLineRow {
  return {
    id, material, description: `D ${material}`, pack: "1L", qty: id, condition: null,
    mfgMonth: null, mfgYear: null, expiryMonth: null, expiryYear: null,
    countedByName: "Ravi", countedAt: "2026-12-02T04:00:00.000Z", createdAt: "2026-12-02T04:00:00.000Z", ...over,
  };
}

test("two sheets; sheet 1 is still the same 8 columns when line rows are given", () => {
  const buf = buildStockAuditWorkbook(
    [{ material: "A", description: "x", pack: "1L", qty: 1, lines: 1, soundQty: 1, leakyQty: 0, damagedQty: 0 }],
    [LR(1, "A")],
  );
  const wb = XLSX.read(new Uint8Array(buf), { type: "array" });
  assert.deepEqual(wb.SheetNames, ["Stock count", "Lines"]);
  const head1 = (XLSX.utils.sheet_to_json(wb.Sheets["Stock count"], { header: 1 }) as unknown[][])[0];
  assert.deepEqual(head1, ["SKU", "Description", "Pack", "Total pcs", "Lines", "Sound pcs", "Leaky pcs", "Damaged pcs"]);
});

test("sheet 2 columns, and no sequence column", () => {
  const ws = read(buildStockAuditWorkbook([], []), 1);
  const head = (XLSX.utils.sheet_to_json(ws, { header: 1 }) as unknown[][])[0];
  assert.deepEqual(head, ["SKU", "Description", "Pack", "Qty", "Condition", "Mfg", "Expiry", "Counted by", "Counted at"]);
});

test("sheet 2 sort: SKU, then mfg ASC with blank LAST, then counted at", () => {
  const ws = read(
    buildStockAuditWorkbook(
      [],
      [
        LR(1, "B", { mfgMonth: 6, mfgYear: 2026 }),
        LR(2, "A"), // no mfg → last within A
        LR(3, "A", { mfgMonth: 1, mfgYear: 2026, countedAt: "2026-12-02T05:00:00.000Z" }),
        LR(4, "A", { mfgMonth: 1, mfgYear: 2026, countedAt: "2026-12-02T04:30:00.000Z" }),
        LR(5, "A", { mfgMonth: 11, mfgYear: 2025 }),
      ],
    ),
    1,
  );
  const rows = XLSX.utils.sheet_to_json(ws, { header: 1 }) as unknown[][];
  // Qty is the id here, so the Qty column reads the order back.
  assert.deepEqual(rows.slice(1).map((r) => r[3]), [5, 4, 3, 2, 1]);
});

test("sheet 2 cells: SKU text, Qty number, labels as text, blanks EMPTY, IST counted-at with createdAt fallback", () => {
  const ws = read(
    buildStockAuditWorkbook(
      [],
      [
        LR(7, "01033071", {
          condition: "leaky", mfgMonth: 6, mfgYear: 2026, expiryMonth: 7, expiryYear: 2029,
          countedAt: "2026-12-02T03:35:00.000Z",
        }),
        LR(8, "01033072", { description: null, pack: null, countedAt: null, createdAt: "2026-12-01T18:40:00.000Z" }),
      ],
    ),
    1,
  );
  assert.equal(ws["A2"].t, "s");
  assert.equal(ws["A2"].v, "01033071");
  assert.equal(ws["D2"].t, "n");
  assert.deepEqual([ws["E2"].v, ws["F2"].v, ws["G2"].v, ws["H2"].v], ["Leaky", "Jun 2026", "Jul 2029", "Ravi"]);
  assert.equal(ws["I2"].v, "02.12.2026 09:05"); // 03:35Z = 09:05 IST
  // Row 3: description, pack, condition, mfg, expiry blank → no cell at all.
  for (const ref of ["B3", "C3", "E3", "F3", "G3"]) assert.equal(ws[ref], undefined, ref);
  assert.equal(ws["I3"].v, "02.12.2026 00:10"); // createdAt fallback, 18:40Z = 00:10 IST next day
});

test("sheet 2 has only the rows it is given — getLineRows passes live lines only", () => {
  const ws = read(buildStockAuditWorkbook([], [LR(1, "A"), LR(2, "B")]), 1);
  assert.equal((XLSX.utils.sheet_to_json(ws, { header: 1 }) as unknown[][]).length, 3);
});
