// lib/sap-parser/vl06g.ts
//
// Value clean-up for SAP VL06G rows (2026-12-12). Same 19 columns as VL06F,
// different VALUES. Runs on the flat rows BEFORE groupRows, so bucketing, the
// existing-order lookup, the preload maps and upsertObd all see one spelling of
// a number. Pure: returns new rows, never mutates the input.
//
// Used by the SAP .xlsx and the normal SAP paste. NOT by the ODB paste, and
// auto-import never reaches this package.

import { SALES_DELIVERY_TYPES, type RawSapRow } from "./types";

const SAP_NUMBER_LENGTH = 10;

/**
 * SAP's screen prints Delivery and Reference Document without the leading zero
 * (513227566); auto-import stored all 10 digits (0513227566). Pads a purely
 * numeric value shorter than 10 digits; anything else is returned unchanged.
 */
export function padSapNumber(value: string): string {
  return /^\d{1,9}$/.test(value) ? value.padStart(SAP_NUMBER_LENGTH, "0") : value;
}

/** "Â" + non-breaking space (and any stray one) → a space; runs of spaces → one. */
export function cleanSapDescription(value: string | null): string | null {
  if (value === null) return null;
  const s = value.replace(/\u00C2?\u00A0/g, " ").replace(/ {2,}/g, " ").trim();
  return s === "" ? null : s;
}

export function normaliseVl06gRows(rows: RawSapRow[]): RawSapRow[] {
  return rows.map((r) => ({
    ...r,
    // 🔴 Returns (ZLR …) keep their raw number: rule D.1 in group-rows.ts finds
    // them by delivery.length < 10, so padding 84002298 would hide it from D.1.
    delivery:     SALES_DELIVERY_TYPES.includes(r.deliveryType ?? "") ? padSapNumber(r.delivery) : r.delivery,
    referenceDoc: r.referenceDoc === null ? null : padSapNumber(r.referenceDoc),
    description:  cleanSapDescription(r.description),
  }));
}
