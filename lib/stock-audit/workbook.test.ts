// lib/stock-audit/workbook.test.ts — npx tsx --test lib/stock-audit/workbook.test.ts
//
// The XLS shape (v27.82): 8 columns, the original 5 unchanged and in place,
// then Sound / Leaky / Damaged pcs as NUMBER cells. Still one row per SKU.

import test from "node:test";
import assert from "node:assert/strict";
import * as XLSX from "xlsx";
import { buildStockAuditWorkbook, type StockAuditLineRow } from "./workbook";

function read(buf: ArrayBuffer, sheet = 0): XLSX.WorkSheet {
  const wb = XLSX.read(new Uint8Array(buf), { type: "array", cellNF: true }); // cellNF: keep each cell's number format (.z)
  return wb.Sheets[wb.SheetNames[sheet]];
}

/**
 * What Excel shows for a date cell read back from the written file — rendered
 * HERE from the stored serial (Excel's epoch 1899-12-30, UTC arithmetic only),
 * after asserting it is a NUMBER cell with one of the two date formats. Not
 * SheetJS's own .w: its formatter cannot parse "dd.mm.yyyy" (reads the dot as
 * fractional seconds) though Excel can. Throws on a text cell.
 */
function shown(cell: XLSX.CellObject | undefined): string {
  assert.ok(cell, "cell missing");
  assert.equal(cell.t, "n", "a date is a NUMBER cell with a date format, never text");
  assert.ok(cell.z === "dd.mm.yyyy" || cell.z === "dd.mm.yyyy hh:mm", `format ${String(cell.z)}`);
  const serial = cell.v as number;
  const d = new Date(Date.UTC(1899, 11, 30) + Math.round(serial * 1440) * 60_000);
  const p = (n: number): string => String(n).padStart(2, "0");
  const day = `${p(d.getUTCDate())}.${p(d.getUTCMonth() + 1)}.${d.getUTCFullYear()}`;
  return cell.z === "dd.mm.yyyy" ? day : `${day} ${p(d.getUTCHours())}:${p(d.getUTCMinutes())}`;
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
    mfgMonth: null, mfgYear: null, expiryMonth: null, expiryYear: null, batchCode: null,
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
  assert.deepEqual(head, ["SKU", "Description", "Pack", "Qty", "Condition", "Mfg", "Expiry", "Batch code", "Counted by", "Counted at"]);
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

test("sheet 2 cells: SKU text, Qty number, labels, dates as DATE cells, blanks EMPTY, IST counted-at with createdAt fallback", () => {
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
  assert.deepEqual([ws["E2"].v, ws["I2"].v], ["Leaky", "Ravi"]);
  assert.equal(shown(ws["F2"]), "15.06.2026");
  assert.equal(shown(ws["G2"]), "15.07.2029");
  assert.equal(shown(ws["J2"]), "02.12.2026 09:05"); // 03:35Z = 09:05 IST
  // Row 3: description, pack, condition, mfg, expiry, batch blank → no cell at all.
  for (const ref of ["B3", "C3", "E3", "F3", "G3", "H3"]) assert.equal(ws[ref], undefined, ref);
  assert.equal(shown(ws["J3"]), "02.12.2026 00:10"); // createdAt fallback, 18:40Z = 00:10 IST next day
});

test("sheet 2 has only the rows it is given — getLineRows passes live lines only", () => {
  const ws = read(buildStockAuditWorkbook([], [LR(1, "A"), LR(2, "B")]), 1);
  assert.equal((XLSX.utils.sheet_to_json(ws, { header: 1 }) as unknown[][]).length, 3);
});

// ── v27.83 batch code ───────────────────────────────────────────────────────

test("v27.83: sheet 1 is byte-for-byte the same shape — batch codes never reach it", () => {
  const reg = [{ material: "01033071", description: "X", pack: "1L", qty: 20, lines: 2, soundQty: 20, leakyQty: 0, damagedQty: 0 }];
  const a = read(buildStockAuditWorkbook(reg, [LR(1, "01033071")]));
  const b = read(buildStockAuditWorkbook(reg, [LR(1, "01033071", { batchCode: "0801" })]));
  const rowsA = XLSX.utils.sheet_to_json(a, { header: 1 });
  assert.deepEqual(XLSX.utils.sheet_to_json(b, { header: 1 }), rowsA);
  assert.deepEqual(rowsA, [
    ["SKU", "Description", "Pack", "Total pcs", "Lines", "Sound pcs", "Leaky pcs", "Damaged pcs"],
    ["01033071", "X", "1L", 20, 2, 20, 0, 0],
  ]);
  assert.equal(a["!ref"], "A1:H2");
});

test("v27.83: Lines has Batch code right after Expiry as a TEXT cell; blank = empty cell; sort unchanged", () => {
  const ws = read(
    buildStockAuditWorkbook(
      [],
      [
        LR(2, "A", { batchCode: null }),
        LR(1, "A", { batchCode: "0801", mfgMonth: 1, mfgYear: 2026 }),
      ],
    ),
    1,
  );
  const head = (XLSX.utils.sheet_to_json(ws, { header: 1 }) as unknown[][])[0];
  assert.equal(head.indexOf("Batch code"), head.indexOf("Expiry") + 1);
  // Row 2 is id 1 (mfg set sorts first), row 3 is id 2 (no mfg → last).
  assert.equal(ws["D2"].v, 1);
  assert.equal(ws["H2"].t, "s");
  assert.equal(ws["H2"].v, "0801"); // leading zero kept
  assert.equal(ws["H3"], undefined); // null → no cell
  assert.equal(ws["I2"].v, "Ravi");
});

// ── 2026-12-04 real Excel dates on the Lines sheet ──────────────────────────
// Verified 2026-12-04 under TZ=UTC, TZ=Asia/Kolkata and TZ=America/Los_Angeles
// (TZ=... npx tsx --test lib/stock-audit/workbook.test.ts): the serials never move.

test("2026-12-04: Mfg / Expiry are DATE cells on the 15th, format dd.mm.yyyy; NULL stays an empty cell", () => {
  const ws = read(
    buildStockAuditWorkbook(
      [],
      [
        LR(1, "A", { mfgMonth: 7, mfgYear: 2026, expiryMonth: 1, expiryYear: 2030 }),
        LR(2, "B", { mfgMonth: 12, mfgYear: 2025 }), // no expiry
        LR(3, "C"), // neither
      ],
    ),
    1,
  );
  assert.equal(ws["F2"].z, "dd.mm.yyyy");
  assert.equal(ws["F2"].v, 46218); // 15.07.2026 as Excel's own serial — fixed, not computed here
  assert.equal(shown(ws["F2"]), "15.07.2026");
  assert.equal(shown(ws["G2"]), "15.01.2030");
  assert.equal(shown(ws["F3"]), "15.12.2025");
  assert.equal(ws["G3"], undefined);
  assert.equal(ws["F4"], undefined);
  assert.equal(ws["G4"], undefined);
  // whole-day serials — no time part, so no zone can push them across midnight
  for (const ref of ["F2", "G2", "F3"]) assert.equal(Number.isInteger(ws[ref].v), true, ref);
});

test("2026-12-04: Counted at is a DATE-TIME cell showing the IST wall clock, format dd.mm.yyyy hh:mm", () => {
  const ws = read(
    buildStockAuditWorkbook([], [LR(1, "A", { countedAt: "2026-12-04T10:11:00.000Z" })]), // 15:41 IST
    1,
  );
  assert.equal(ws["J2"].t, "n");
  assert.equal(ws["J2"].z, "dd.mm.yyyy hh:mm");
  assert.equal(shown(ws["J2"]), "04.12.2026 15:41");
  assert.ok(Math.abs(ws["J2"].v - (46360 + (15 * 60 + 41) / 1440)) < 1e-9); // 04.12.2026 = serial 46360
});

test("2026-12-04: Lines headers and order unchanged; Batch code stays TEXT; sheet 1 unchanged", () => {
  const reg = [{ material: "01033071", description: "X", pack: "1L", qty: 20, lines: 1, soundQty: 20, leakyQty: 0, damagedQty: 0 }];
  const wb = XLSX.read(
    new Uint8Array(buildStockAuditWorkbook(reg, [LR(1, "01033071", { batchCode: "0801", mfgMonth: 7, mfgYear: 2026 })])),
    { type: "array" },
  );
  assert.deepEqual(XLSX.utils.sheet_to_json(wb.Sheets["Stock count"], { header: 1 }), [
    ["SKU", "Description", "Pack", "Total pcs", "Lines", "Sound pcs", "Leaky pcs", "Damaged pcs"],
    ["01033071", "X", "1L", 20, 1, 20, 0, 0],
  ]);
  const lines = wb.Sheets["Lines"];
  const head = (XLSX.utils.sheet_to_json(lines, { header: 1 }) as unknown[][])[0];
  assert.deepEqual(head, ["SKU", "Description", "Pack", "Qty", "Condition", "Mfg", "Expiry", "Batch code", "Counted by", "Counted at"]);
  assert.equal(lines["H2"].t, "s");
  assert.equal(lines["H2"].v, "0801");
});
