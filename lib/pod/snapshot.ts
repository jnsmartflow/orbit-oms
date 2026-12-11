// lib/pod/snapshot.ts — the facts a bill_acks row is born with, for a batch of
// order_invoices rows on one trip. Used by "Given to driver" (lib/pod/give.ts)
// to write them, and by the Open trip preview to show them before they exist.
//
//   bill-to   loadBillToByObd (lib/reports/bill-facts.ts — import_raw_summary,
//             latest row per OBD) → resolveBillToCodes (lib/pod/bill-to.ts).
//             NEVER orders.customerId (decision 2).
//   ship-to   effectiveShipTo (lib/ship-to/effective.ts) per invoice PART:
//             typed site → its text, no code · dealer redirect → that dealer ·
//             plain → orders.customerId's master row, else SAP's code / name.
//   facts     lib/pod/classify.ts (pure).
// READ-ONLY. Sequential awaits. 🔴 SERVER-ONLY.

import type { Prisma } from "@prisma/client";
import { loadBillToByObd } from "@/lib/reports/bill-facts";
import { effectiveShipTo, isTypedShipTo } from "@/lib/ship-to/effective";
import { dealerDisplayName } from "@/lib/orders/dealer-name";
import { caseTypeFor, isOtherDepotBill, needsBillToSignFor } from "./classify";
import { loadPartiesById, resolveBillToCodes } from "./bill-to";
import type { PodCase, PodGroupType } from "./vocab";

/** The order_invoices select the builder needs. */
export const SNAPSHOT_ROW_SELECT = {
  id: true,
  orderId: true,
  invoiceNo: true,
  invoiceDate: true,
  shipToOverride: true,
  shipToOverrideCustomerId: true,
  shipToText: true,
  shipToAreaId: true,
  order: {
    select: {
      obdNumber: true,
      soNumber: true,
      invoiceNo: true,
      invoiceDate: true,
      customerId: true,
      shipToCustomerId: true,
      shipToCustomerName: true,
      shipToOverride: true,
      shipToOverrideCustomerId: true,
      shipToText: true,
      shipToAreaId: true,
      isObdImport: true,
      warehouse: true,
    },
  },
} satisfies Prisma.order_invoicesSelect;

export type SnapshotRow = Prisma.order_invoicesGetPayload<{ select: typeof SNAPSHOT_ROW_SELECT }>;

export interface AckSnapshot {
  orderInvoiceId: number;
  orderId: number;
  obdNumber: string;
  invoiceNo: string | null;
  invoiceDate: Date | null;
  soNumber: string | null;
  billToCode: string | null;
  billToName: string | null;
  billToCustomerId: number | null;
  shipToCode: string | null;
  shipToName: string | null;
  needsBillToSign: boolean;
  caseType: PodCase;
  groupType: PodGroupType | null;
  depotCode: string | null;
}

/** opts.caseType — the Cross / IGT tab lists fix the case by list, not by bill-to (step 4). */
export async function buildSnapshots(rows: SnapshotRow[], opts: { caseType?: PodCase } = {}): Promise<AckSnapshot[]> {
  if (rows.length === 0) return [];

  const billToByObd = await loadBillToByObd(Array.from(new Set(rows.map((r) => r.order.obdNumber))));
  const billToParties = await resolveBillToCodes(Array.from(billToByObd.values()).map((b) => b.code));

  // Ship-to master rows: every dealer redirect and every plain bill's customer.
  const shipIds: number[] = [];
  for (const r of rows) {
    const eff = effectiveShipTo(r.order, r);
    if (eff.shipToOverrideCustomerId !== null) shipIds.push(eff.shipToOverrideCustomerId);
    if (r.order.customerId !== null) shipIds.push(r.order.customerId);
  }
  const shipParties = await loadPartiesById(shipIds);

  return rows.map((r) => {
    const o = r.order;
    const bt = billToByObd.get(o.obdNumber) ?? { code: null, name: null };
    const btCode = bt.code?.trim() || null;
    const btParty = btCode ? billToParties.get(btCode) ?? null : null;

    const eff = effectiveShipTo(o, r);
    const typed = isTypedShipTo(eff);
    let shipToCode: string | null;
    let shipToName: string | null;
    let shipKey: { id: number | null; codes: Array<string | null> };
    if (typed) {
      shipToCode = null;
      shipToName = eff.shipToText;
      shipKey = { id: null, codes: [] };
    } else if (eff.shipToOverrideCustomerId !== null) {
      const p = shipParties.get(eff.shipToOverrideCustomerId) ?? null;
      shipToCode = p?.customerCode ?? null;
      shipToName = p?.customerName ?? null;
      shipKey = { id: eff.shipToOverrideCustomerId, codes: [p?.customerCode ?? null, p?.saturnCustomerCode ?? null] };
    } else {
      const p = o.customerId !== null ? shipParties.get(o.customerId) ?? null : null;
      shipToCode = p?.customerCode ?? (o.shipToCustomerId.trim() || null);
      shipToName = dealerDisplayName(p?.customerName ?? null, o.shipToCustomerName);
      shipKey = { id: p ? p.id : null, codes: [o.shipToCustomerId, p?.customerCode ?? null, p?.saturnCustomerCode ?? null] };
    }

    const groupType = btParty?.groupType ?? null;
    const otherDepot = isOtherDepotBill(o);
    return {
      orderInvoiceId: r.id,
      orderId: r.orderId,
      obdNumber: o.obdNumber,
      invoiceNo: r.invoiceNo ?? o.invoiceNo,
      invoiceDate: r.invoiceDate ?? o.invoiceDate,
      soNumber: o.soNumber,
      billToCode: btCode,
      billToName: btParty?.customerName ?? (bt.name?.trim() || null),
      billToCustomerId: btParty?.id ?? null,
      shipToCode,
      shipToName,
      needsBillToSign: needsBillToSignFor({
        billTo: { id: btParty?.id ?? null, codes: [btCode, btParty?.customerCode ?? null, btParty?.saturnCustomerCode ?? null] },
        shipTo: shipKey,
        shipToTyped: typed,
      }),
      caseType: opts.caseType ?? caseTypeFor({ isObdImport: o.isObdImport, warehouse: o.warehouse, groupType }),
      groupType,
      depotCode: otherDepot ? o.warehouse?.trim() ?? null : null,
    };
  });
}
