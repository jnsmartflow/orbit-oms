// lib/pod/bill-to.ts — SAP bill-to CODES → the customer master row, BATCHED.
//
// The same ladder as lib/customers/saturn-codes.ts resolveSaturnCode (which is
// one query per code — fine for one lookup, wrong for a trip's bills):
//   1. delivery_point_master."customerCode" = code   (the NEW 8-digit code)
//   2. else "saturnCustomerCode" = code               (the OLD code — bills
//      imported before the 2026-12-06 switch carry it)
//   3. a matched row that is INACTIVE → customer_dedupe_map ("oldId" →
//      "keepId") → the surviving ACTIVE row. With no survivor, the inactive row
//      itself is kept: it is still the party that was billed, and its type is
//      still its type. (resolveSaturnCode answers null there, because a lookup
//      for an ORDER must not land on an inactive dealer; a snapshot of WHO WAS
//      BILLED has no such risk.)
// Four queries at most, whatever the number of codes.
//
// 🔴 customer_dedupe_map is a live table NOT in schema.prisma — a parameterised
// $queryRaw, never a model. READ-ONLY. 🔴 SERVER-ONLY.

import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { groupTypeFor } from "./classify";
import type { PodGroupType } from "./vocab";

export interface ResolvedParty {
  id: number;
  customerCode: string;
  saturnCustomerCode: string | null;
  customerName: string;
  groupType: PodGroupType | null;
}

const PARTY_SELECT = {
  id: true,
  customerCode: true,
  saturnCustomerCode: true,
  customerName: true,
  isActive: true,
  dispatchDeliveryType: { select: { name: true } },
  area: { select: { deliveryType: { select: { name: true } } } },
} satisfies Prisma.delivery_point_masterSelect;

type PartyRow = Prisma.delivery_point_masterGetPayload<{ select: typeof PARTY_SELECT }>;

function toParty(r: PartyRow): ResolvedParty {
  return {
    id: r.id,
    customerCode: r.customerCode,
    saturnCustomerCode: r.saturnCustomerCode,
    customerName: r.customerName,
    groupType: groupTypeFor(r.dispatchDeliveryType?.name ?? null, r.area.deliveryType.name),
  };
}

/** Master rows by id (ship-to points), with the same fields. */
export async function loadPartiesById(ids: number[]): Promise<Map<number, ResolvedParty>> {
  const uniq = Array.from(new Set(ids));
  if (uniq.length === 0) return new Map();
  const rows = await prisma.delivery_point_master.findMany({ where: { id: { in: uniq } }, select: PARTY_SELECT });
  return new Map(rows.map((r) => [r.id, toParty(r)]));
}

/** code → resolved party. Codes that match nothing are absent from the map. */
export async function resolveBillToCodes(rawCodes: Array<string | null | undefined>): Promise<Map<string, ResolvedParty>> {
  const codes = Array.from(
    new Set(rawCodes.map((c) => c?.trim() ?? "").filter((c) => c !== "")),
  );
  const out = new Map<string, PartyRow>();
  if (codes.length === 0) return new Map();

  const byNew = await prisma.delivery_point_master.findMany({
    where: { customerCode: { in: codes } },
    select: PARTY_SELECT,
  });
  for (const r of byNew) out.set(r.customerCode, r);

  const missing = codes.filter((c) => !out.has(c));
  if (missing.length > 0) {
    const byOld = await prisma.delivery_point_master.findMany({
      where: { saturnCustomerCode: { in: missing } },
      select: PARTY_SELECT,
    });
    for (const r of byOld) if (r.saturnCustomerCode) out.set(r.saturnCustomerCode, r);
  }

  const inactiveIds = Array.from(new Set(Array.from(out.values()).filter((r) => !r.isActive).map((r) => r.id)));
  if (inactiveIds.length > 0) {
    const pairs = await prisma.$queryRaw<{ oldId: number; keepId: number }[]>`
      SELECT "oldId", "keepId" FROM customer_dedupe_map WHERE "oldId" IN (${Prisma.join(inactiveIds)})`;
    const keepIds = Array.from(new Set(pairs.map((p) => p.keepId)));
    const keeps = keepIds.length
      ? await prisma.delivery_point_master.findMany({ where: { id: { in: keepIds }, isActive: true }, select: PARTY_SELECT })
      : [];
    const keepById = new Map(keeps.map((k) => [k.id, k]));
    const keepOf = new Map<number, PartyRow>();
    for (const p of pairs) {
      const k = keepById.get(p.keepId);
      if (k) keepOf.set(p.oldId, k);
    }
    Array.from(out.entries()).forEach(([code, r]) => {
      const k = keepOf.get(r.id);
      if (!r.isActive && k) out.set(code, k);
    });
  }

  return new Map(Array.from(out.entries()).map(([code, r]) => [code, toParty(r)]));
}
