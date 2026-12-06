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
