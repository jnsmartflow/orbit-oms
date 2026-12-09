// lib/import-upsert/types.ts
//
// Public types + module-wide constants for the OBD upsert utility. Imported
// by every other file in this folder and re-exported from lib/import-upsert.ts.

import type { Prisma } from "@prisma/client";

// ─── Public types ─────────────────────────────────────────────────────────

export type ImportSource = "auto-import" | "manual-template" | "manual-sap";

export interface ObdLineInput {
  lineId:            number;
  skuCodeRaw:        string;
  skuDescriptionRaw: string | null;
  batchCode:         string | null;
  unitQty:           number;
  volumeLine:        number | null;
  /** Optional so existing constructors (auto-import, manual-template) don't
   *  need to be touched. Parser supplies values; others omit → undefined →
   *  NULL on DB insert. Schema column is nullable. */
  netWeight?:        number | null;
  totalWeight?:      number | null;
  isTinting:         boolean;
  article:           number | null;
  articleTag:        string | null;
}

export interface ObdInput {
  obdNumber:           string;
  /** SAP Division code; resolveSmuFromDivision() converts to {smu,smuCode}. */
  division:            string | null;
  sapStatus:           string | null;
  materialType:        string | null;
  natureOfTransaction: string | null;
  warehouse:           string | null;
  obdEmailDate:        Date | null;
  /** "HH:mm" IST. */
  obdEmailTime:        string | null;
  totalUnitQty:        number | null;
  grossWeight:         number | null;
  volume:              number | null;
  billToCustomerId:    string | null;
  billToCustomerName:  string | null;
  shipToCustomerId:    string | null;
  shipToCustomerName:  string | null;
  invoiceNo:           string | null;
  invoiceDate:         Date | null;
  soNumber:            string | null;
  lines:               ObdLineInput[];
}

export type AppliedChangeType =
  | "obd_created"
  | "header_patched"
  | "header_overwritten"
  | "line_added"
  | "line_patched"
  | "line_removed"
  | "line_restored";

export interface AppliedChange {
  type:      AppliedChangeType;
  field?:    string;
  lineId?:   number;
  oldValue?: unknown;
  newValue?: unknown;
  note:      string;
}

export type EffectType =
  | "mail-order-enrichment"
  | "challan-create"
  | "query-summary-rebuild"
  | "customer-resolved"
  | "order-type-mismatch";

export interface DownstreamEffect {
  type:    EffectType;
  orderId: number;
  payload: Record<string, unknown>;
}

export type UpsertOutcome = "created" | "patched" | "unchanged" | "errored";

export interface UpsertResult {
  obdNumber: string;
  outcome:   UpsertOutcome;
  orderId:   number | null;
  applied:   AppliedChange[];
  effects:   DownstreamEffect[];
  errors:    string[];
  /** True when this result was produced by a `dryRun: true` invocation. */
  dryRun:    boolean;
}

/**
 * Options for upsertObd. Default `{}` matches the original (write) behaviour.
 *
 * - dryRun: when true, all DB writes are skipped. The result still contains
 *   the full `applied[]` and `effects[]` plan as if writes had occurred.
 *   For created OBDs, `orderId` is null in the dryRun result (no row to
 *   reference yet). Audit log writes are also skipped.
 *
 * - preloaded: when provided, upsertObd skips its three internal reads
 *   (orders.findUnique, import_raw_summary.findFirst, import_raw_line_items.findMany)
 *   and the customer resolution lookup. Allows the caller to bulk-load
 *   state up-front and amortise round-trips across many OBDs.
 *   When omitted, upsertObd performs the reads itself per-OBD.
 *   All four fields are required when `preloaded` is provided.
 */
export interface UpsertOptions {
  dryRun?: boolean;
  preloaded?: {
    order:      ExistingOrder | null;
    summary:    ExistingSummary | null;
    lines:      ExistingLine[];
    customerId: number | null;
  };
  /**
   * The OBD paste (2026-10-15, v27.68): set orders.isObdImport = true — in the
   * create data on a new bill, and once on an existing one (patched OR
   * unchanged). STICKY: nothing anywhere writes it back to false. Every other
   * caller omits it and never touches the column.
   */
  markObdImport?: boolean;
}

// ─── Internal types (re-exported within the subfolder, not from the barrel) ─

export interface ExistingOrder {
  id:                 number;
  customerId:         number | null;
  shipToCustomerName: string | null;
  customerMissing:    boolean;
  orderType:          string;
  workflowStage:      string;
  slotId:             number | null;
  invoiceNo:          string | null;
  invoiceDate:        Date | null;
  soNumber:           string | null;
  obdEmailDate:       Date | null;
  orderDateTime:      Date | null;
  smu:                string | null;
  sapStatus:          string | null;
  materialType:       string | null;
  natureOfTransaction:string | null;
  warehouse:          string | null;
  totalUnitQty:       number | null;
  grossWeight:        number | null;
  volume:             number | null;
}

export interface ExistingLine {
  id:           number;
  rawSummaryId: number;
  lineId:       number;
  skuCodeRaw:   string;
  unitQty:      number;
  volumeLine:   number | null;
  isTinting:    boolean;
  lineStatus:   string;
}

export interface ExistingSummary {
  id:           number;
  obdEmailTime: string | null;
  smuCode:      string | null;
}

export interface HeaderPatchEntry {
  field:    string;
  oldValue: unknown;
  newValue: unknown;
  type:     "header_patched" | "header_overwritten";
}

export interface HeaderPatchPlan {
  orderUpdate:      Prisma.ordersUpdateInput;
  summaryUpdate:    Prisma.import_raw_summaryUpdateInput;
  entries:          HeaderPatchEntry[];
  customerResolved: boolean;
}

export interface LinePatchEntry {
  existingId:    number;
  lineId:        number;
  updates:       Prisma.import_raw_line_itemsUpdateInput;
  fieldChanges:  Array<{ field: string; oldValue: unknown; newValue: unknown }>;
}

export interface SplitLineCascade {
  rawLineItemId:     number;
  lineStatus?:       string;
  removedAt?:        Date | null;
  removedReason?:    string | null;
  lastSeenInBatchId?: number;
}

export interface LinePatchPlan {
  adds:          ObdLineInput[];
  patches:       LinePatchEntry[];
  restores:      Array<{ existingId: number; lineId: number }>;
  removes:       Array<{ existingId: number; lineId: number; sku: string }>;
  splitCascades: SplitLineCascade[];
}

// ─── Constants ────────────────────────────────────────────────────────────

/**
 * SAP "Division" code → human-readable SMU label & code stored on the order.
 * Unknown divisions yield { smu: null, smuCode: null }.
 *
 * TWO CODES PER NAME, ON PURPOSE. The numeric rows (70/74/76/77) are what
 * bills carried before 2026-12-08; the letter rows (RE/PJ/DT/OF) are what
 * Breakwalls sends from 2026-12-08. Both resolve to the same SMU name, so
 * everything downstream (which reads `orders.smu`) treats them alike. Each
 * letter row keeps its own letter as `smuCode` — stored as sent.
 *
 * "IC" (Inter Company Sales) is deliberately NOT mapped: its link to the old
 * "10"/"Deco" division is unknown. An IC bill keeps the name Breakwalls sends
 * (smuNameFromCode) and gets no challan, no tint, no dispatch-slot rule.
 *
 * History: until 2026-12-09 only numeric codes were mapped; Breakwalls switched
 * to RE/PJ/DT/OF on 2026-12-08. Do not remove the numeric rows — old bills still
 * carry them.
 */
export const DIVISION_TO_SMU: Record<string, { smu: string; smuCode: string }> = {
  "70": { smu: "Deco Retail",         smuCode: "70" },
  "74": { smu: "Decorative Projects", smuCode: "74" },
  "76": { smu: "Distributor",         smuCode: "76" },
  "77": { smu: "Retail Offtake",      smuCode: "77" },
  "RE": { smu: "Deco Retail",         smuCode: "RE" },
  "PJ": { smu: "Decorative Projects", smuCode: "PJ" },
  "DT": { smu: "Distributor",         smuCode: "DT" },
  "OF": { smu: "Retail Offtake",      smuCode: "OF" },
};

/**
 * SMU label → SAP code. The INVERSE of DIVISION_TO_SMU above, for readers that
 * hold only the resolved name.
 *
 * ⚠ KEEP THIS DIRECTLY BESIDE DIVISION_TO_SMU. The two must never be edited
 * independently — a division added above without its entry here silently
 * yields `null` for every consumer of the reverse direction.
 *
 * ⚠ THIS MAP STAYS NUMERIC ON PURPOSE. Since 2026-12-08 the forward map has
 * two codes per name (numeric for old bills, RE/PJ/DT/OF for new ones); this
 * reverse map keeps ONE numeric code per name. The picking SMU badge, Floor
 * division bands, CI's division and PROJECT_SMU_CODES all compare against
 * "70"/"74"/"76"/"77", so a PJ bill must still read back as "74" here. Do not
 * add the letter codes. (The 2026-08-19 bijection note below describes the
 * data before the letter codes existed.)
 *
 * History: until 2026-12-09 only numeric codes were mapped; Breakwalls switched
 * to RE/PJ/DT/OF on 2026-12-08. Do not remove the numeric rows — old bills still
 * carry them.
 *
 * WHY A REVERSE MAP RATHER THAN A COLUMN. `orders` carries the SMU *name*
 * (`orders.smu`) and nothing else — there is no `smuCode` column on it, and
 * the numeric code stops at `import_raw_summary.smuCode` (the importer writes
 * both there, but only the name onto the order; lib/import-upsert.ts lines
 * ~183 vs ~217). Deriving the code from the name is sound because the
 * relationship is a verified BIJECTION: a read-only SELECT over all 11,238
 * `import_raw_summary` rows on 2026-08-19 returned exactly six distinct
 * (smu, smuCode) pairs — one per entry below plus the all-null row — with zero
 * many-to-one or many-to-many cases, and zero rows where `orders.smu` and
 * `import_raw_summary.smu` disagreed.
 *
 * "Deco"/"10" is the odd one out and is deliberately included: it is NOT in
 * DIVISION_TO_SMU (so `resolveSmuFromDivision("10")` returns nulls), yet 18
 * live orders carry the name. They came in through the legacy XLS path, which
 * copies `summary.smu` verbatim instead of resolving through the map — see
 * app/api/import/obd/route.ts's `smu: summary.smu` create. CLAUDE_CORE.md §618
 * records the division itself as parked/un-mapped. Listing it here makes the
 * reverse lookup total over what production actually holds, WITHOUT implying
 * the forward map should learn it — that is an import decision, not a display
 * one, and adding "10" above would change what the importer writes.
 */
export const SMU_CODE_BY_NAME: Record<string, string> = {
  "Deco Retail":         "70",
  "Decorative Projects": "74",
  "Distributor":         "76",
  "Retail Offtake":      "77",
  "Deco":                "10",
};

/**
 * Per-source authority over line items. Authoritative sources may overwrite
 * qty/volume on existing lines and soft-remove lines absent from the incoming
 * set. Non-authoritative sources may only fill NULL fields and add new lines.
 */
export const LINE_AUTHORITY: Record<ImportSource, boolean> = {
  "auto-import":     false,
  "manual-template": false,
  "manual-sap":      true,
};

/**
 * SMU labels eligible for auto delivery-challan creation. Mirrors the value
 * used in app/api/import/obd/route.ts and app/api/admin/fix-challans/route.ts.
 */
export const CHALLAN_ELIGIBLE_SMU: ReadonlyArray<string> = [
  "Retail Offtake",
  "Decorative Projects",
];
