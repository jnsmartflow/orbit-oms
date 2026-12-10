// lib/pod/classify.ts — the three facts a bill_acks row is born with, decided
// from facts the caller has ALREADY loaded. PURE: no Prisma, no clock.
// Tested in lib/pod/state.test.ts.
//
// Owner's decisions (2026-12-09 / step 3):
//   · Bill-to = import_raw_summary.billToCustomerId, NEVER orders.customerId
//     (that is the ship-to). Resolved to a master row by lib/pod/bill-to.ts.
//   · Group = the BILL-TO's type: COALESCE(dispatchDeliveryTypeId, area type).
//   · Case: other_depot is checked FIRST (isObdImport AND warehouse <> IN53);
//     then Cross / IGT bill-to on our L/U trip → xd_our_tempo; Local /
//     Upcountry → local_driver. A bill-to not found in master → local_driver
//     (it rides our own truck; step-3 gate D5).
//   · needsBillToSign = the effective ship-to differs from the bill-to, by
//     CODE (or master row id), NEVER by name.

import {
  POD_CASE,
  POD_GROUP_TYPES,
  POD_HOME_WAREHOUSE,
  type PodCase,
  type PodGroupType,
} from "./vocab";

/** COALESCE(customer's dispatch type, area type) → one of the four names, or null. */
export function groupTypeFor(dispatchTypeName: string | null | undefined, areaTypeName: string | null | undefined): PodGroupType | null {
  const name = (dispatchTypeName ?? areaTypeName ?? "").trim();
  return (POD_GROUP_TYPES as readonly string[]).includes(name) ? (name as PodGroupType) : null;
}

/** Is this bill billed by ANOTHER depot (the ODB card, a foreign shipping point)? */
export function isOtherDepotBill(o: { isObdImport: boolean; warehouse: string | null }): boolean {
  const w = o.warehouse?.trim() ?? "";
  return o.isObdImport && w !== "" && w !== POD_HOME_WAREHOUSE;
}

/** The case of a bill riding OUR L / U trip (the only trips step 3 handles). */
export function caseTypeFor(args: {
  isObdImport: boolean;
  warehouse: string | null;
  groupType: PodGroupType | null;
}): PodCase {
  if (isOtherDepotBill(args)) return POD_CASE.OTHER_DEPOT;
  if (args.groupType === "Cross" || args.groupType === "IGT") return POD_CASE.XD_OUR_TEMPO;
  return POD_CASE.LOCAL_DRIVER;
}

/** One party, as far as it could be resolved. */
export interface PartyKey {
  /** delivery_point_master.id when resolved, else null. */
  id: number | null;
  /** EVERY code it is known by: the raw SAP code, and the master row's new
   *  customerCode and old saturnCustomerCode when resolved. Blanks ignored. */
  codes: ReadonlyArray<string | null | undefined>;
}

function codeSet(codes: PartyKey["codes"]): Set<string> {
  const out = new Set<string>();
  for (const c of codes) {
    const t = c?.trim();
    if (t) out.add(t);
  }
  return out;
}

/**
 * Does the paper also need the BILL-TO dealer's sign?
 *   · a TYPED ship-to (a site name, "As per challan") is never the bill-to → true
 *   · the same master row → same party
 *   · any CODE in common → same party. Each side carries its old AND new code
 *     (the 2026-12-06 switch), so an old-code bill never reads as "different"
 *     just because one side was resolved, and a folded duplicate row that kept
 *     its code still matches
 *   · both resolved to DIFFERENT rows with no code in common → different
 *   · otherwise: different only when both sides have a code; a side with no
 *     code at all → false (no evidence they differ — never a name)
 */
export function needsBillToSignFor(args: { billTo: PartyKey; shipTo: PartyKey; shipToTyped: boolean }): boolean {
  if (args.shipToTyped) return true;
  if (args.billTo.id !== null && args.billTo.id === args.shipTo.id) return false;
  const a = codeSet(args.billTo.codes);
  const b = codeSet(args.shipTo.codes);
  for (const c of Array.from(a)) if (b.has(c)) return false;
  if (args.billTo.id !== null && args.shipTo.id !== null) return true;
  return a.size > 0 && b.size > 0;
}
