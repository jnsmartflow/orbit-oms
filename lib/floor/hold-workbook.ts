// lib/floor/hold-workbook.ts
//
// The On hold tab's Export XLS (2026-10-30, owner; mockup
// docs/mockups/floor-hold/hold-dealer-groups.html "Export XLS — preview").
// Read by app/api/floor/hold/export/route.ts and nothing else.
//
// 🔴 SERVER-ONLY. `xlsx` is a ~900KB CommonJS bundle webpack cannot tree-shake
// out of a module a client component imports (CLAUDE_MRN, lib/mrn/workbook.ts).
// Never import this file from components/.
//
// THE SAME LIST AS THE SCREEN. The rows are getFloorHold's (with floorExtras —
// stopKey + SO + smuCode), filtered by the SAME Today rule and grouped and
// ordered by the SAME division view the tab uses (lib/floor/hold-groups.ts
// isHeldToday, lib/floor/hold-divisions.ts buildHoldDivisions), so the file and
// the screen cannot disagree about which bills are "today", which division a
// bill is in, or which dealer comes first.
//
// Two sheets (BY DIVISION since 2026-11-30, owner; mockup
// docs/mockups/floor-hold/hold-by-division.html Frames 2 + 3 — grouping, totals
// and order from lib/floor/hold-divisions.ts, the SAME view the tab draws):
//   Summary  title · "Net on hold" line · one line per division · a Division
//            table (Bills · Litres · KG · % of litres + Net total) · then
//            Division · Bill to · Ship to · Total bills · Total litres · Total
//            KG, one row per dealer group, a subtotal per division and a Net
//            total. Divisions and dealers by litres, highest first.
//            "Bills" = OBDs everywhere (owner 2026-11-30; it counted a split
//            OBD's held invoices before). A subtotal is the division's OWN
//            figures, so a split OBD at two shops is one bill there even though
//            it is a row in both shops' groups.
//   Details  one row per bill (OBD), in screen order, with Division (the
//            bill's own code — a 76 says 76 though it sits in Other) and
//            Division name after OBD no; an AutoFilter on the header row.
//
// ⚠ NO BOLD AND NO FROZEN HEADER. This build of `xlsx` (0.18.5, community)
// writes neither cell styles nor pane splits — a `!freeze` key would look like
// a working feature while doing nothing (lib/mrn/workbook.ts, lib/ci/workbook.ts
// record the same). It DOES write number formats, so dates are real Excel dates
// shown dd-mm-yyyy.
//
// Litres / KG follow the screen's load rule (lib/orders/gift.ts): a GIFT is 0 L
// / 0 kg; a missing weight is a blank KG cell, never 0.

import * as XLSX from "xlsx";
import { isHeldToday } from "@/lib/floor/hold-groups";
import { buildHoldDivisions, divisionLabel, divisionTitle, groupLitres } from "@/lib/floor/hold-divisions";
import { loadKg, loadLitres } from "@/lib/orders/gift";
import { formatArticleTag } from "@/lib/floor/format";
import type { FloorHoldRow } from "@/lib/floor/types";

export type HoldExportView = "all" | "today";

const DATE_FMT = "dd-mm-yyyy";

/** The IST calendar day of an instant, as [y, m, d]. */
function istYmd(iso: string): [number, number, number] {
  const [y, m, d] = new Date(iso).toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" }).split("-").map(Number);
  return [y, m, d];
}

/** An Excel date serial for the IST day of `iso` (no time part), or null. */
function excelDate(iso: string | null): number | null {
  if (!iso) return null;
  const [y, m, d] = istYmd(iso);
  return (Date.UTC(y, m - 1, d) - Date.UTC(1899, 11, 30)) / 86_400_000;
}

/** dd-mm-yyyy (IST) as TEXT — the approximate held date, and the file name. */
export function istDateText(iso: string | Date): string {
  const [y, m, d] = istYmd(typeof iso === "string" ? iso : iso.toISOString());
  return `${String(d).padStart(2, "0")}-${String(m).padStart(2, "0")}-${y}`;
}

/**
 * A bill's SAP invoice numbers: a split OBD (drawn per invoice) → its HELD
 * invoices' numbers; any other OBD → orders.invoiceNo, or none (ODB /
 * no-invoice bill).
 */
function invoicesOf(row: FloorHoldRow): { numbers: string[] } {
  if (row.invoiceRows.length > 0) {
    return { numbers: row.invoiceRows.map((i) => i.invoiceNo).filter((n): n is string => !!n) };
  }
  return { numbers: row.invoiceNo ? [row.invoiceNo] : [] };
}

const SUMMARY_WIDTHS = [30, 34, 34, 12, 13, 13];

const DETAIL_COLUMNS = [
  { header: "Invoice date", width: 12 },
  { header: "Invoice no", width: 24 },
  { header: "OBD date", width: 11 },
  { header: "OBD no", width: 13 },
  { header: "Division", width: 9 },
  { header: "Division name", width: 20 },
  { header: "Bill to", width: 30 },
  { header: "Ship to", width: 30 },
  { header: "SO", width: 18 },
  { header: "Area", width: 16 },
  { header: "Route", width: 16 },
  { header: "Litres", width: 9 },
  { header: "KG", width: 9 },
  { header: "Article", width: 16 },
  { header: "Held since", width: 12 },
  { header: "Held by", width: 18 },
];
/** Details columns that hold a date serial (0-based). */
const DETAIL_DATE_COLS = [0, 2, 14];

type Cell = string | number | null;

/** Litres to one decimal, as a number (float sums leak, status-pill formatLitres). */
const round1 = (n: number) => Math.round(n * 10) / 10;

function sheetOf(rows: Cell[][], widths: number[], dateCols: number[] = []): XLSX.WorkSheet {
  const ws = XLSX.utils.aoa_to_sheet(rows.map((r) => r.map((c) => (c === null ? "" : c))));
  ws["!cols"] = widths.map((wch) => ({ wch }));
  // A date column's NUMBER cells (header and "~" text skipped) get the date format.
  for (let r = 1; r < rows.length; r++) {
    for (const c of dateCols) {
      const cell = ws[XLSX.utils.encode_cell({ r, c })];
      if (cell && cell.t === "n") cell.z = DATE_FMT;
    }
  }
  return ws;
}

export function holdExportFilename(view: HoldExportView, now: Date): string {
  return `OnHold_${view === "today" ? "Today" : "All"}_${istDateText(now)}.xlsx`;
}

/** "30 Nov 2026" (IST) — the Summary title. */
function istLongDate(now: Date): string {
  return now.toLocaleDateString("en-GB", { timeZone: "Asia/Kolkata", day: "numeric", month: "short", year: "numeric" });
}

const thousands = (n: number) => Math.round(n).toLocaleString("en-US");
/** "131,812 kg", "+" when some bill has no weight. */
const kgLine = (kg: number, unknown: number) => `${thousands(kg)}${unknown > 0 ? "+" : ""} kg`;
const billsWord = (n: number) => `${n} ${n === 1 ? "bill" : "bills"}`;

/** A dealer group's KG — known weights only (a missing one is left out). */
function groupKg(rows: readonly FloorHoldRow[]): number {
  return rows.reduce((s, r) => s + (loadKg(r.weightKg, r.isGift) ?? 0), 0);
}

export function buildHoldWorkbook(
  rows: readonly FloorHoldRow[],
  view: HoldExportView,
  now: Date,
  scope = "All",
): ArrayBuffer {
  const shown = view === "today" ? rows.filter((r) => isHeldToday(r, now)) : rows;
  // BY DIVISION (2026-11-30) — the tab's own view: divisions by litres, dealer
  // groups by litres inside each, "bills" = OBDs over UN-EXPANDED rows.
  const { divisions, total } = buildHoldDivisions(shown);

  // ── Summary ──
  // ⚠ No bold / font size in xlsx 0.18.5 (header above) — the "Net on hold"
  // line is plain text in row 2, accepted by the owner.
  const label = `${view === "today" ? "Today" : "All"}${scope !== "All" ? ` · ${scope}` : ""}`;
  const summary: Cell[][] = [
    [`On hold — ${istLongDate(now)} (${label})`],
    [`Net on hold: ${thousands(total.litres)} L · ${billsWord(total.obds)} · ${kgLine(total.kg, total.kgUnknown)}`],
    [divisions.map((d) => `${divisionTitle(d.key)}: ${billsWord(d.obds)} · ${thousands(d.litres)} L`).join("  |  ")],
    [],
    ["Division", "Bills", "Litres", "KG", "% of litres"],
  ];
  const pctRows: number[] = [];
  for (const d of divisions) {
    pctRows.push(summary.length);
    summary.push([divisionTitle(d.key), d.obds, round1(d.litres), round1(d.kg), total.litres > 0 ? d.litres / total.litres : 0]);
  }
  pctRows.push(summary.length);
  summary.push(["Net total", total.obds, round1(total.litres), round1(total.kg), total.litres > 0 ? 1 : 0]);
  summary.push([]);
  summary.push(["Division", "Bill to", "Ship to", "Total bills", "Total litres", "Total KG"]);
  for (const d of divisions) {
    const code = d.key === "other" ? "Other" : d.key;
    for (const g of d.groups) {
      // More than one bill-to under one ship-to → all of them, first-seen order.
      const billTo = Array.from(new Set(g.rows.map((r) => r.billToName).filter((n): n is string => !!n))).join(", ");
      summary.push([code, billTo || null, g.name, g.rows.length, round1(groupLitres(g)), round1(groupKg(g.rows))]);
    }
    // The division's OWN figures (un-expanded) — a split OBD at two shops is one bill.
    summary.push([`${divisionTitle(d.key)} total`, null, null, d.obds, round1(d.litres), round1(d.kg)]);
  }
  summary.push(["Net total", null, null, total.obds, round1(total.litres), round1(total.kg)]);

  // ── Details ── (screen order: division → dealer group → bill)
  const details: Cell[][] = [DETAIL_COLUMNS.map((c) => c.header)];
  for (const d of divisions) {
    for (const g of d.groups) {
      for (const r of g.rows) {
        const inv = invoicesOf(r);
        const invoiceDate = r.invoiceDate ?? r.invoiceRows.find((i) => i.invoiceDate)?.invoiceDate ?? null;
        const kg = loadKg(r.weightKg, r.isGift);
        const div = divisionLabel(r.smuCode);
        const held =
          r.heldSinceSource === "unknown" || !r.heldSince
            ? null
            : r.heldSinceSource === "approx"
              ? `~ ${istDateText(r.heldSince)}`
              : excelDate(r.heldSince);
        details.push([
          inv.numbers.length > 0 ? excelDate(invoiceDate) : null,
          inv.numbers.join(", ") || null,
          excelDate(r.obdDateTime),
          r.obdNumber,
          div.code || null,
          div.name,
          r.billToName,
          r.dealerName,
          r.salesOfficerName ?? null,
          r.area,
          r.route,
          round1(loadLitres(r.volumeLitres, r.isGift)),
          kg === null ? null : round1(kg),
          r.articleTag ? formatArticleTag(r.articleTag) : null,
          held,
          r.heldByName,
        ]);
      }
    }
  }

  const summarySheet = sheetOf(summary, SUMMARY_WIDTHS);
  for (const r of pctRows) {
    const cell = summarySheet[XLSX.utils.encode_cell({ r, c: 4 })];
    if (cell && cell.t === "n") cell.z = "0.0%";
  }
  const detailSheet = sheetOf(details, DETAIL_COLUMNS.map((c) => c.width), DETAIL_DATE_COLS);
  // AutoFilter on the header row (0.18.5 writes it) — Division can be filtered.
  detailSheet["!autofilter"] = {
    ref: XLSX.utils.encode_range({ s: { r: 0, c: 0 }, e: { r: details.length - 1, c: DETAIL_COLUMNS.length - 1 } }),
  };

  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, summarySheet, "Summary");
  XLSX.utils.book_append_sheet(wb, detailSheet, "Details");
  // `array`: a plain ArrayBuffer is a BodyInit (lib/mrn/workbook.ts).
  return XLSX.write(wb, { type: "array", bookType: "xlsx" }) as ArrayBuffer;
}
