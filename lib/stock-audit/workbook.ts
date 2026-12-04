// lib/stock-audit/workbook.ts
//
// The .xlsx behind the stock audit desk's Export: one row per SKU — SKU,
// Description, Pack, Total pcs, Lines, then (v27.82, appended so the first
// five never move) Sound pcs, Leaky pcs, Damaged pcs as NUMBER cells. Total
// pcs stays the full count; NULL-condition lines (pre-v27.82) are in Total
// only, so the three can sum to less (lib/stock-audit/summary.ts). Read by
// app/api/stock-audit/audits/[id]/export/route.ts and nothing else.
//
// SHEET 2 "Lines" (count sequence, 2026-12-02): one row per LIVE line —
// SKU · Description · Pack · Qty · Condition · Mfg · Expiry · Counted by ·
// Counted at. Sorted SKU, then mfg (year + month ASC, blank last), then counted
// at (lib/stock-audit/sequence.ts compareSeq — countedAt, else createdAt, then
// id). A blank is an EMPTY cell (null in the array → no cell). No sequence
// number here, by the owner's spec. Sheet 1 is untouched by it.
// v27.83 (2026-12-03): "Batch code" right after Expiry — a TEXT cell (the code
// is a JS string, so "0801" keeps its leading zero; never Number() it), an
// EMPTY cell when null. Sort unchanged. Sheet 1 unchanged.
// 2026-12-04 (owner): Mfg / Expiry / Counted at are REAL Excel dates — number
// cells holding a serial, formatted "dd.mm.yyyy" / "dd.mm.yyyy hh:mm" — not
// text. Built from the stored integers / the IST wall clock by plain UTC
// arithmetic, never through the host's zone, so an IST box and a UTC box write
// the same serial. (SheetJS 0.18.5 converts a t:"d" cell with the host's zone
// offset on write — the shift this avoids; same method as
// lib/reports/nts-trips-workbook.ts.) Mfg / Expiry use day 15, as MRN.
//
// ═══════════════════════════════════════════════════════════════════════════
// 🔴 SERVER-ONLY, AND THAT IS STRUCTURAL — NOT A STYLE PREFERENCE.
// ═══════════════════════════════════════════════════════════════════════════
// `xlsx` is a ~900KB CommonJS bundle with side effects, so webpack cannot
// tree-shake it out of any module a CLIENT component imports. lib/stock-audit/
// types.ts, status.ts and calc.ts are imported by the phone screen, so this
// builder may never move into any of them and none of them may ever import
// this file. Copied from lib/ci/workbook.ts, which carries the same warning.
//
// lib/stock-audit/queries.ts imports `StockAuditRegisterRow` from here with
// `import type`, which TypeScript erases entirely (isolatedModules). A plain
// `import` would pull the spreadsheet library into every stock-audit route.
//
// ⚠ `xlsx` 0.18.5 — the version already in the stack (lib/ci/workbook.ts,
// lib/mrn/workbook.ts). Do not introduce a second library.
//
// (SKUs here are the SAP `material` as stored on the line — never a catalog
// row id; CORE §13, the id-space landmine.)

import * as XLSX from "xlsx";
import { compareSeq } from "./sequence";

/** One SKU as the export needs it — produced by getRegisterRows (queries.ts).
 *  Not in types.ts: it never crosses the wire as JSON. */
export interface StockAuditRegisterRow {
  material: string;
  description: string | null;
  pack: string | null;
  /** Sum of the live lines' qty (always pieces) — the "Total pcs" column. */
  qty: number;
  lines: number;
  /** v27.82 — pieces per condition (NULL-condition lines are in qty only). */
  soundQty: number;
  leakyQty: number;
  damagedQty: number;
}

const COLUMNS: { header: string; width: number }[] = [
  { header: "SKU", width: 14 },
  { header: "Description", width: 48 },
  { header: "Pack", width: 10 },
  { header: "Total pcs", width: 12 },
  { header: "Lines", width: 8 },
  // v27.82 — appended; the five above keep their places.
  { header: "Sound pcs", width: 11 },
  { header: "Leaky pcs", width: 11 },
  { header: "Damaged pcs", width: 13 },
];

const SHEET_NAME = "Stock count";

/** One live line for the "Lines" sheet — produced by getLineRows (queries.ts). */
export interface StockAuditLineRow {
  id: number;
  material: string;
  description: string | null;
  pack: string | null;
  qty: number;
  condition: "sound" | "leaky" | "damaged" | null;
  mfgMonth: number | null;
  mfgYear: number | null;
  expiryMonth: number | null;
  expiryYear: number | null;
  /** v27.83 — trimmed, upper-cased; null when none was typed. */
  batchCode: string | null;
  countedByName: string;
  /** ISO; null on lines saved before v27.80 (createdAt stands in). */
  countedAt: string | null;
  createdAt: string;
}

const LINE_COLUMNS: { header: string; width: number }[] = [
  { header: "SKU", width: 14 },
  { header: "Description", width: 44 },
  { header: "Pack", width: 10 },
  { header: "Qty", width: 8 },
  { header: "Condition", width: 11 },
  { header: "Mfg", width: 10 },
  { header: "Expiry", width: 10 },
  { header: "Batch code", width: 14 },
  { header: "Counted by", width: 20 },
  { header: "Counted at", width: 17 },
];

const LINE_SHEET_NAME = "Lines";

const CONDITION_TEXT = { sound: "Sound", leaky: "Leaky", damaged: "Damaged" } as const;

const DATE_FORMAT = "dd.mm.yyyy";
const DATE_TIME_FORMAT = "dd.mm.yyyy hh:mm";
const IST_MS = 5.5 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;
/** Excel's day 0 (1899-12-30, the 1900 leap-year bug included). */
const EXCEL_EPOCH_MS = Date.UTC(1899, 11, 30);

/** Month + year → the Excel serial of the 15th of that month, or null. Pure UTC arithmetic. */
export function monthYearSerial(m: number | null, y: number | null): number | null {
  if (m === null || y === null || m < 1 || m > 12) return null;
  // Day 15 is a filler — only month+year is stored. Owner ruling 2026-12-04, matches MRN. Do not change to 01.
  return Math.round((Date.UTC(y, m - 1, 15) - EXCEL_EPOCH_MS) / DAY_MS);
}

/** An instant → the Excel serial of its IST wall-clock day + time, to the minute. */
export function countedAtSerial(iso: string): number {
  const s = new Date(new Date(iso).getTime() + IST_MS); // getUTC* on this = the IST wall clock
  const day = Math.round((Date.UTC(s.getUTCFullYear(), s.getUTCMonth(), s.getUTCDate()) - EXCEL_EPOCH_MS) / DAY_MS);
  return day + (s.getUTCHours() * 60 + s.getUTCMinutes()) / 1440;
}

/** A number cell with a date format — what Excel itself stores for a date. null → no cell. */
const dateCell = (v: number | null, z: string): XLSX.CellObject | null => (v === null ? null : { t: "n", v, z });

/** SKU, then mfg (year + month ASC, blank LAST), then count order. */
export function sortLineRows(rows: readonly StockAuditLineRow[]): StockAuditLineRow[] {
  const mfg = (r: StockAuditLineRow): number =>
    r.mfgMonth !== null && r.mfgYear !== null ? r.mfgYear * 12 + r.mfgMonth : Number.POSITIVE_INFINITY;
  return [...rows].sort((a, b) => {
    const m = a.material.localeCompare(b.material);
    if (m !== 0) return m;
    const ma = mfg(a);
    const mb = mfg(b);
    if (ma !== mb) return ma < mb ? -1 : 1;
    return compareSeq(
      { id: a.id, countedAt: a.countedAt, createdAt: a.createdAt, isRemoved: false },
      { id: b.id, countedAt: b.countedAt, createdAt: b.createdAt, isRemoved: false },
    );
  });
}

type Cell = string | number | XLSX.CellObject | null;

/**
 * Build the workbook. An EMPTY audit is a header-only workbook, not an error
 * (the CI rule): "nothing counted yet" is an answer, and the file shape stays
 * the same either way.
 */
export function buildStockAuditWorkbook(
  rows: readonly StockAuditRegisterRow[],
  lineRows: readonly StockAuditLineRow[] = [],
): ArrayBuffer {
  const sheet: Cell[][] = [COLUMNS.map((c) => c.header)];
  for (const r of rows) {
    // material is a JS string, so aoa_to_sheet writes a TEXT cell — a
    // digits-only code keeps its leading zero (01033071). Never Number() it.
    sheet.push([r.material, r.description, r.pack, r.qty, r.lines, r.soundQty, r.leakyQty, r.damagedQty]);
  }
  const ws = XLSX.utils.aoa_to_sheet(sheet);
  ws["!cols"] = COLUMNS.map((c) => ({ wch: c.width }));
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, SHEET_NAME);

  // Sheet 2 — one row per live line. null → no cell (an EMPTY cell, not "").
  const lines: Cell[][] = [LINE_COLUMNS.map((c) => c.header)];
  for (const r of sortLineRows(lineRows)) {
    lines.push([
      r.material, // text — leading zeros kept
      r.description,
      r.pack,
      r.qty,
      r.condition ? CONDITION_TEXT[r.condition] : null,
      dateCell(monthYearSerial(r.mfgMonth, r.mfgYear), DATE_FORMAT),
      dateCell(monthYearSerial(r.expiryMonth, r.expiryYear), DATE_FORMAT),
      r.batchCode, // text — leading zeros kept; null → empty cell
      r.countedByName,
      dateCell(countedAtSerial(r.countedAt ?? r.createdAt), DATE_TIME_FORMAT),
    ]);
  }
  const ws2 = XLSX.utils.aoa_to_sheet(lines);
  ws2["!cols"] = LINE_COLUMNS.map((c) => ({ wch: c.width }));
  XLSX.utils.book_append_sheet(wb, ws2, LINE_SHEET_NAME);
  // `array`, not `buffer`: a plain ArrayBuffer IS a BodyInit; a Node Buffer is not.
  return XLSX.write(wb, { type: "array", bookType: "xlsx" }) as ArrayBuffer;
}
