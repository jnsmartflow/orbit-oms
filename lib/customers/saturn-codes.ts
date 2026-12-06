import { prisma } from "@/lib/prisma";

// JSW customer-code switch (2026-12-06) — the OLD code for each customer, for
// the order-page dealer lists (/api/order/data, /api/place-order/data, the
// /so-lab catalogue).
//
// 🔴 WHY A SECOND READ AND NOT A JOIN. Those lists are built from
// mo_customer_keywords, which has NO old-code column. The old code lives on
// delivery_point_master."saturnCustomerCode", keyed by the same (new)
// customerCode. ONE findMany over the ~2,300 rows that have one — never one
// query per customer — and the keyword query beside it stays byte-identical.
//
// Display and search only. The old code must never reach an order email:
// billing pastes the email's code into SAP, and SAP wants the new one.

/** new customerCode → old (Saturn) code, for every customer that has one. */
export async function loadSaturnByCode(): Promise<Map<string, string>> {
  const rows = await prisma.delivery_point_master.findMany({
    where:  { saturnCustomerCode: { not: null } },
    select: { customerCode: true, saturnCustomerCode: true },
  });
  const map = new Map<string, string>();
  for (const r of rows) {
    if (r.saturnCustomerCode) map.set(r.customerCode, r.saturnCustomerCode);
  }
  return map;
}

/**
 * The same, but a failure answers an EMPTY map instead of throwing — for the
 * two public order routes, whose own error path is "200 with empty arrays".
 * A display aid must never take the whole order page down with it.
 */
export async function loadSaturnByCodeSafe(label: string): Promise<Map<string, string>> {
  try {
    return await loadSaturnByCode();
  } catch (err) {
    console.error(`[${label}] saturn-code lookup failed — lists go out without old codes`, err);
    return new Map();
  }
}

// ── Old code → the live dealer (lookups) ───────────────────────────────────

export interface ResolvedDealer {
  id: number;
  customerCode: string;   // always the NEW code
  customerName: string;
}

/**
 * An OLD (Saturn) code → the ACTIVE dealer it now belongs to, or null.
 *
 *   1. delivery_point_master."saturnCustomerCode" = code (partial unique →
 *      one row max). Active → that row.
 *   2. Inactive → a duplicate shop code the owner folded into another row
 *      (2026-12-06). customer_dedupe_map ("oldId" → "keepId") names the row
 *      that survives; resolve to it, if it is active. e.g. 768119 (81049305,
 *      inactive) → 81042472 Delight Paints.
 *
 * 🔴 customer_dedupe_map is a live table NOT in schema.prisma — read with a
 * parameterised $queryRaw, never a model. Lookup only: the old code is never
 * returned, and nothing is written.
 */
export async function resolveSaturnCode(code: string): Promise<ResolvedDealer | null> {
  const c = code.trim();
  if (c === "") return null;
  const row = await prisma.delivery_point_master.findFirst({
    where:  { saturnCustomerCode: c },
    select: { id: true, customerCode: true, customerName: true, isActive: true },
  });
  if (!row) return null;
  if (row.isActive) return { id: row.id, customerCode: row.customerCode, customerName: row.customerName };

  const map = await prisma.$queryRaw<{ keepId: number }[]>`
    SELECT "keepId" FROM customer_dedupe_map WHERE "oldId" = ${row.id} LIMIT 1`;
  const keepId = map[0]?.keepId;
  if (keepId == null) return null;
  const keep = await prisma.delivery_point_master.findFirst({
    where:  { id: keepId, isActive: true },
    select: { id: true, customerCode: true, customerName: true },
  });
  return keep ?? null;
}

// ── Inactive safety net ────────────────────────────────────────────────────

/**
 * Codes of every INACTIVE master row (a handful). Load ONCE per request and
 * test with .has(): an inactive customer is never listed on an order page,
 * never matched by a mail order. A code with no master row is not in the set,
 * so it behaves exactly as before.
 */
export async function loadInactiveCodes(): Promise<Set<string>> {
  const rows = await prisma.delivery_point_master.findMany({
    where:  { isActive: false },
    select: { customerCode: true },
  });
  return new Set(rows.map((r) => r.customerCode));
}

/** The same, but a failure answers an EMPTY set (lists behave as before) — for the public order routes. */
export async function loadInactiveCodesSafe(label: string): Promise<Set<string>> {
  try {
    return await loadInactiveCodes();
  } catch (err) {
    console.error(`[${label}] inactive-code lookup failed — lists go out unfiltered`, err);
    return new Set();
  }
}
