// lib/stock-audit/line-write.ts — turns a counter's POST / PATCH body into the
// exact columns a stock_audit_lines row gets. Shared by
// app/api/stock-count/audits/[id]/lines (POST) and
// app/api/stock-count/lines/[lineId] (PATCH), so the two cannot drift.
//
// ⚠️ MATERIAL ONLY — the line stores the SAP code as typed (trimmed,
// upper-cased) and a SNAPSHOT of description + pack. Never a sku_master /
// sku_master_v2 row id: the two tables give the same code different ids
// (CORE §13, the id-space landmine). There is no FK to the catalog.
//
// BODY (v27.79, Smart Flow 2026-11-03): { material, qty, notInCatalog? }.
// ONE number, always pieces — no calculator, no mode, no working. The qty is
// validated here with calc.ts validateQty (whole number, 1…int4 max) and saved
// exactly as typed; chk_stock_audit_lines_qty ("qty" > 0) is the database's
// copy of the same rule. Any other key in the body is ignored.
//
// Not in catalog: refused with 400 NOT_IN_CATALOG unless the body carries
// notInCatalog: true (the phone asks the counter to confirm first) — then
// inCatalog = false and description / pack are NULL (Smart Flow, 2026-11-02).

//
// LABEL FIELDS (v27.82, 2026-12-02): condition, mfgMonth/Year,
// expiryMonth/Year — all optional, validated by lib/stock-audit/line-fields.ts.
// `mode` decides what an ABSENT key means: "create" (POST) → NULL; "patch"
// (PATCH) → the key is left out of the data, so the stored value stays and an
// edit that sends only the qty never touches them. Present as null → cleared.
// material and qty stay REQUIRED in both modes (the phone always sends both).
//
// BATCH CODE (v27.83, 2026-12-03): the sixth label field, same absent / null
// rules. Trimmed + UPPER-cased, blank → NULL, > 30 chars → 400 INVALID
// (field "batchCode"). The normaliser is line-fields.ts normaliseBatchCode,
// reached only through parseLineFields below — this function is the server's
// one door for it; no route touches batchCode itself.

import type { NextResponse } from "next/server";
import { validateQty } from "./calc";
import { saError } from "./gate";
import { parseLineFields, type LineFields, type StoredDates } from "./line-fields";
import { normaliseMaterial, resolveCatalogMaterial } from "./queries";

export interface LineWriteData extends LineFields {
  material: string;
  inCatalog: boolean;
  skuDescription: string | null;
  skuPack: string | null;
  qty: number;
}

export type LineWrite = { ok: true; data: LineWriteData } | { ok: false; response: NextResponse };

export async function prepareLineWrite(
  body: Record<string, unknown>,
  mode: "create" | "patch",
  /** PATCH only — the line's current mfg / expiry, for the expiry-after-mfg rule. */
  stored?: StoredDates,
): Promise<LineWrite> {
  const material = normaliseMaterial(body.material);
  if (material === null) {
    return {
      ok: false,
      response: saError(400, "INVALID", "Enter a SKU code (letters, digits and '-', up to 40)", {
        fields: [{ field: "material", message: "Enter a SKU code" }],
      }),
    };
  }

  const v = validateQty(body.qty);
  if (!v.ok) {
    return {
      ok: false,
      response: saError(400, "INVALID", v.message, { fields: [{ field: "qty", message: v.message }] }),
    };
  }

  if (body.notInCatalog !== undefined && typeof body.notInCatalog !== "boolean") {
    return { ok: false, response: saError(400, "INVALID", "notInCatalog must be true or false") };
  }

  const fields = parseLineFields(body, mode, new Date(), stored);
  if (!fields.ok) {
    return {
      ok: false,
      response: saError(400, "INVALID", fields.message, { fields: [{ field: fields.field, message: fields.message }] }),
    };
  }

  const catalog = await resolveCatalogMaterial(material);
  if (catalog === null && body.notInCatalog !== true) {
    return {
      ok: false,
      response: saError(400, "NOT_IN_CATALOG", `${material} is not in the SKU catalog — confirm to count it anyway`),
    };
  }

  return {
    ok: true,
    data: {
      material,
      inCatalog: catalog !== null,
      skuDescription: catalog?.description ?? null,
      skuPack: catalog?.pack ?? null,
      qty: v.qty,
      ...fields.data,
    },
  };
}
