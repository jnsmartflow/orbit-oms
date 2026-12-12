// lib/sap-parser/types.ts
//
// Public types for the SAP OBT XLSX parser. Imported by the rest of the
// lib/sap-parser/* files and re-exported from index.ts.

import type { ObdInput } from "../import-upsert/types";

// ─── Public types ─────────────────────────────────────────────────────────

export interface ParseOptions {
  /**
   * The date the operator picked at upload. Stamped on every parsed OBD's
   * `obdEmailDate` field — the SAP file itself has no email-date column.
   */
  fallbackObdEmailDate: Date;
  /**
   * Optional sheet-name override. Defaults to the first sheet in the
   * workbook (matches typical SAP exports which only contain "Sheet1").
   */
  sheetName?: string;
}

export interface ParseResult {
  obds:     ObdInput[];
  skipped:  SkippedRow[];
  warnings: Warning[];
  fileStats: {
    /** Count of data rows in the sheet (excludes the header row). */
    totalRows:         number;
    /** Count of distinct Delivery values seen — includes skipped ones. */
    uniqueDeliveries:  number;
    /** Length of `obds[]`. */
    createdObds:       number;
    /** Length of `skipped[]`. */
    skippedDeliveries: number;
  };
}

export interface SkippedRow {
  delivery:   string;
  reason:
    | "non-LF return"
    | "all-lines-ZZRE"
    | "no-valid-lines"
    | "non-LF row"
    | "parent item superseded by batch sub-items"
    | "other depot shipping point";
  rowNumbers: number[];
}

export type WarningKind =
  | "negative-or-zero-item"
  | "missing-material"
  | "non-numeric-qty"
  | "unknown-item-category"
  | "mixed-zzre-line"
  | "duplicate-delivery-header"
  | "row-parse-failed"
  | "zinr-article-tag-pending"
  | "foreign-shipping-point"
  | "stats-mismatch";

export interface Warning {
  /** Optional — some warnings (stats-mismatch) are file-level. */
  delivery?:  string;
  kind:       WarningKind;
  message:    string;
  rowNumbers: number[];
}

// ─── Internal types — exported for cross-file use within lib/sap-parser ───

/**
 * One parsed XLSX row reduced to the load-bearing columns. Built by
 * read-sheet.ts; consumed by group-rows.ts and apply-rules.ts.
 */
export interface RawSapRow {
  /** 1-indexed row number in the source file (header is row 1, data starts at 2). */
  rowNumber:           number;
  delivery:            string;
  warehouse:           string | null; // Shipping Point/Receiving Pt
  division:            string | null; // raw code
  soldToParty:         string | null;
  soldToName:          string | null;
  shipToParty:         string | null;
  shipToName:          string | null;
  referenceDoc:        string | null; // SAP Reference Document → soNumber
  deliveryType:        string | null;
  itemCategory:        string | null;
  item:                number;        // parsed integer; 0 if unparseable
  material:            string | null;
  description:         string | null;
  deliveryQuantity:    number | null;
  volume:              number | null;
  netWeight:           number | null;
  totalWeight:         number | null;
  batch:               string | null; // per-row Batch number
}

/**
 * Item categories the parser recognises. Anything outside this set is
 * still emitted as a line but logged as `unknown-item-category`.
 */
export const KNOWN_ITEM_CATEGORIES = ["TAN", "Z007", "ZKL3", "ZINR", "ZZRE"] as const;
export type KnownItemCategory = typeof KNOWN_ITEM_CATEGORIES[number];

/** VL06G's normal (non-tint) sales line, 2026-12-12. Known only when
 *  acceptVl06g is on; Z007 is still the one tint category. */
export const VL06G_NORMAL_ITEM_CATEGORY = "ZZTN";

/**
 * Surat depot's SAP shipping points: IN53 on VL06F bills, 2A61 on VL06G bills
 * (2026-12-12). Auto-import stores "Surat Depot" in the same field and never
 * passes through this parser.
 */
export const DEPOT_SHIPPING_POINTS: readonly string[] = ["IN53", "2A61"];

/**
 * Delivery types that are sales: LF (VL06F) and ZZLF (VL06G, 2026-12-12).
 * Everything else, e.g. the ZLR return, is dropped.
 */
export const SALES_DELIVERY_TYPES: readonly string[] = ["LF", "ZZLF"];

/** Before VL06G. Still the rule for the ODB paste (acceptVl06g: false). */
export const SALES_DELIVERY_TYPES_VL06F: readonly string[] = ["LF"];

// ─── Errors (named classes, instanceof-checkable by callers) ──────────────

export class FileParseError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "FileParseError";
  }
}

export class FileFormatError extends Error {
  constructor(message: string, public readonly missingColumns: number[] = []) {
    super(message);
    this.name = "FileFormatError";
  }
}
