import { NextResponse } from "next/server";
import { createHmac, timingSafeEqual } from "crypto";
import type { Session } from "next-auth";
import { Prisma } from "@prisma/client";
import * as XLSX from "xlsx";
import { auth } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { checkAnyPermission } from "@/lib/permissions";
import { SUPPORT_DONE_OUTPUT } from "@/lib/workflow-stages";
import { IMPORT_TEMPLATES } from "@/lib/import-templates";
import type { ImportTemplateId } from "@/lib/import-templates";
import type {
  ImportLinePreview,
  ImportObdPreview,
  ImportPreviewResponse,
  ImportConfirmBody,
  ImportConfirmResponse,
  PasteUnresolvedCustomer,
} from "@/lib/import-types";
import { upsertObd, resolveSmuFromDivision } from "@/lib/import-upsert";
import { createSapInvoiceRowsForObds, syncSapInvoiceRow } from "@/lib/order-invoices/sap-row";
import { resolveArrivalSlotId } from "@/lib/slots/slot-ruler";
import { resolveLegacySlot } from "@/lib/dispatch/legacy-slot";
import { evaluateDispatchSlot } from "@/lib/dispatch/dispatch-engine";
import { resolveArrivalClocks } from "@/lib/dispatch/punch-clock";
import type {
  ExistingLine,
  ExistingOrder,
  ExistingSummary,
  ObdInput,
} from "@/lib/import-upsert";
import { parseSapFile, FileFormatError, FileParseError } from "@/lib/sap-parser";
import { parseSapPaste } from "@/lib/sap-paste";
import { resolvePasteCustomerNames, type KeptName } from "@/lib/sap-paste/resolve-names";
import {
  appendRowError,
  detectQtyMismatch,
  qtyMismatchNote,
  toEmptyPayloadAnomaly,
  toHeaderOnlyAnomaly,
  toQtyMismatchAnomaly,
  writeImportAnomalies,
} from "@/lib/import-qty-guard";
import type { ImportAnomaly, QtyMismatch } from "@/lib/import-qty-guard";
import { computeArticleInfo, loadPackCatalog, rollupArticleTagsBySku } from "@/lib/article-tag";
import { headerKgLessStickers, headerLitresLessStickers, isStickerLine, isStickerOnly, loadLines, STICKER_TAG } from "@/lib/orders/sticker";
import type { ArticleRollup, PackCatalog } from "@/lib/article-tag";
import { applySoTagHolds } from "@/lib/billing/telephonic-apply";
import { catchChallanObds } from "@/lib/challan-orders/reconcile";
import { CHALLAN_ELIGIBLE_SMU } from "@/lib/import-upsert/types";
import { smuNameFromCode } from "@/lib/import-upsert/smu-name";
import { isTintingLine } from "@/lib/import-upsert/tinting";
import { CHALLAN_CHECK_FAILED_STATUS, finalBatchStatus } from "@/lib/challan-orders/check-failed";
import { CHALLAN_LINKED, NOT_CHALLAN_LINKED } from "@/lib/workflow-stages";
import { BILLING_CI_HOLD_NOTE, MAIL_ORDER_AUTO_HOLD_NOTE, MAIL_ORDER_BILLING_HOLD_NOTE } from "@/lib/floor/hold-log";
import { mirrorObdHoldSafe } from "@/lib/order-invoices/hold";

export const dynamic = "force-dynamic";

// ── Private row-shape types (XLS → typed objects) ─────────────────────────────

interface RawHeaderRow {
  "OBD Number"?:            unknown;
  "Status"?:                unknown;
  "SMU"?:                   unknown;
  "SMU Code"?:              unknown;
  "MaterialType"?:          unknown;
  "NatureOfTransaction"?:   unknown;
  "Warehouse"?:             unknown;
  "OBD Email Date"?:        unknown;
  "OBD Email Time"?:        unknown;
  "UnitQty"?:               unknown;
  "GrossWeight"?:           unknown;
  "Volume"?:                unknown;
  "Bill To Customer Id"?:   unknown;
  "Bill To Customer Name"?: unknown;
  "ShipToCustomerId"?:      unknown;
  "Ship To Customer Name"?: unknown;
  "InvoiceNo"?:             unknown;
  "InvoiceDate"?:           unknown;
  "SONum"?:                 unknown;
  [key: string]:            unknown;
}

interface RawLineRow {
  "obd_number"?:      unknown;
  "sku_codes"?:       unknown;
  "sku_description"?: unknown;
  "unit_qty"?:        unknown;
  "volume_line"?:     unknown;
  "Tinting"?:         unknown;
  [key: string]:      unknown;
}

// ── XLSX helpers ──────────────────────────────────────────────────────────────

function parseSheet<T>(workbook: XLSX.WorkBook, sheetName: string): T[] {
  const sheet = workbook.Sheets[sheetName];
  if (!sheet) throw new Error(`Sheet "${sheetName}" not found in file`);
  return XLSX.utils.sheet_to_json<T>(sheet, { raw: true, defval: null });
}

function toStr(v: unknown): string {
  if (v === null || v === undefined) return "";
  return String(v).trim();
}

function toNum(v: unknown): number | null {
  if (v === null || v === undefined) return null;
  const n = typeof v === "number" ? v : parseFloat(String(v));
  return isNaN(n) ? null : n;
}

function toInt(v: unknown): number | null {
  if (v === null || v === undefined) return null;
  const n = typeof v === "number" ? Math.round(v) : parseInt(String(v), 10);
  return isNaN(n) ? null : n;
}

function parseDateCell(v: unknown): Date | null {
  if (v instanceof Date) return isNaN(v.getTime()) ? null : v;
  if (typeof v === "number") {
    const info = XLSX.SSF.parse_date_code(v);
    if (info) return new Date(info.y, info.m - 1, info.d, info.H, info.M, info.S);
    return null;
  }
  if (typeof v === "string" && v.trim()) {
    const d = new Date(v.trim());
    return isNaN(d.getTime()) ? null : d;
  }
  return null;
}

function parseTimeCell(v: unknown): string | null {
  if (v instanceof Date) {
    const h = String(v.getHours()).padStart(2, "0");
    const m = String(v.getMinutes()).padStart(2, "0");
    return `${h}:${m}`;
  }
  if (typeof v === "number") {
    // Excel time fraction: 0–1 represents 0:00–23:59
    const totalMin = Math.round(v * 24 * 60);
    const h = Math.floor(totalMin / 60) % 24;
    const m = totalMin % 60;
    return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`;
  }
  if (typeof v === "string") {
    const s = v.trim();
    if (/^\d{1,2}:\d{2}/.test(s)) return s.slice(0, 5);
  }
  return null;
}

function parseBooleanCell(value: unknown): boolean {
  if (typeof value === "boolean") return value;
  if (typeof value === "number")  return value === 1;
  if (typeof value === "string")  return value.toLowerCase() === "true" || value === "1";
  return false;
}

// ── Slot resolution ───────────────────────────────────────────────────────────

// The rule lives in lib/dispatch/legacy-slot.ts since 2026-10-07 (one owner,
// shared with the challan-order create). This name stays so the call sites here
// are unchanged.
function resolveSlot(
  emailTime: string | null,
): { dispatchSlot: string; slotId: number } {
  return resolveLegacySlot(emailTime);
}

// ── Merge IST email time into date ───────────────────────────────────────────

function mergeEmailDateTime(emailDate: Date | null, emailTime: string | null): Date | null {
  if (!emailDate || !emailTime) return emailDate;
  const [h, m] = emailTime.split(":").map(Number);
  // Source time is IST (UTC+5:30) — convert to UTC for storage
  const istMinutes = h * 60 + m;
  const utcMinutes = istMinutes - 330; // subtract 5h30m
  const utcH = Math.floor(((utcMinutes % 1440) + 1440) % 1440 / 60);
  const utcM = ((utcMinutes % 60) + 60) % 60;
  const dt = new Date(emailDate);
  dt.setUTCHours(utcH, utcM, 0, 0);
  // If IST time was before 05:30 (e.g. 01:00 IST = previous day 19:30 UTC)
  if (utcMinutes < 0) dt.setUTCDate(dt.getUTCDate() - 1);
  return dt;
}

// ── batchRef generation ───────────────────────────────────────────────────────

async function generateBatchRef(): Promise<string> {
  const now     = new Date();
  const y       = now.getFullYear();
  const mo      = String(now.getMonth() + 1).padStart(2, "0");
  const d       = String(now.getDate()).padStart(2, "0");
  const dateStr = `${y}${mo}${d}`;
  const prefix  = `BATCH-${dateStr}-`;

  // Find highest existing sequence number for today.
  // Using LIKE on batchRef directly (not date-window) so we don't
  // miss batches with createdAt in odd timezones or backdated test data.
  const latest = await prisma.import_batches.findFirst({
    where:   { batchRef: { startsWith: prefix } },
    orderBy: { batchRef: "desc" },
    select:  { batchRef: true },
  });

  let nextSeq = 1;
  if (latest) {
    const tail   = latest.batchRef.slice(prefix.length); // e.g. "047"
    const parsed = parseInt(tail, 10);
    if (!Number.isNaN(parsed)) {
      nextSeq = parsed + 1;
    }
  }

  return `${prefix}${String(nextSeq).padStart(3, "0")}`;
}

/**
 * Create an import_batches row, retrying on P2002 (unique-constraint
 * violation on batchRef) up to maxRetries times. Each retry regenerates
 * a fresh batchRef via generateBatchRef. Used at all three import-path
 * entry points so the same hardening applies to manual-template,
 * manual-sap, and auto-import.
 */
async function createBatchWithRetry(
  data:        Prisma.import_batchesCreateInput,
  maxRetries = 3,
): Promise<{ id: number; batchRef: string }> {
  let lastErr: unknown = null;
  for (let attempt = 0; attempt < maxRetries; attempt++) {
    try {
      const batch = await prisma.import_batches.create({ data });
      return { id: batch.id, batchRef: batch.batchRef };
    } catch (err) {
      const isP2002 =
        err instanceof Prisma.PrismaClientKnownRequestError &&
        err.code === "P2002";
      if (!isP2002 || attempt === maxRetries - 1) {
        lastErr = err;
        break;
      }
      // Collision — regenerate batchRef and retry.
      data = { ...data, batchRef: await generateBatchRef() };
    }
  }
  throw lastErr;
}

// ── Mail-order enrichment hook ────────────────────────────────────────────────

async function applyMailOrderEnrichment(soNumbers: (string | null)[]): Promise<void> {
  const unique = Array.from(new Set(soNumbers.filter(Boolean))) as string[];
  if (unique.length === 0) return;

  // Dispatch engine — windowTime ("10:30" etc.) → dispatch_slot_master.id.
  // Loaded once for this batch; no hardcoded ids.
  const activeWindows = await prisma.dispatch_slot_master.findMany({
    where: { isActive: true },
    select: { id: true, windowTime: true },
  });
  const windowIdByTime = new Map(activeWindows.map((w) => [w.windowTime, w.id]));

  for (const soNum of unique) {
    const mailOrder = await prisma.mo_orders.findFirst({
      where: { soNumber: soNum },
      orderBy: { createdAt: "desc" },
    });
    if (!mailOrder) continue;

    // 🔴 BILL-ONLY (CI) — keyed on the SO, NOT on the newest mail order
    // (design web-update-2026-09-24-billing-mo-actions.md §3.4, re-gate R2).
    // If ANY mail order on this SO is marked CI by billing, the bill must never
    // be moved toward picking here: no status, slot or priority is carried, the
    // engine does not run, nothing auto-advances — and the bill is HELD below as
    // a safety net, so a missing tag or a failed hook can never let the
    // no-mail-order fallback release it with no CI. The tag hook
    // (lib/billing/telephonic-apply.ts), which runs right after this, raises the
    // CI and its cancel clears the hold. Served by the partial index
    // mo_orders_billOnly_soNumber_idx.
    const billOnlyMark = await prisma.mo_orders.findFirst({
      where: { soNumber: soNum, billOnlyAt: { not: null } },
      select: { billOnlyById: true },
    });
    const billOnly = billOnlyMark !== null;

    const updateData: Record<string, unknown> = { mailMatched: true };

    if (mailOrder.dispatchStatus && !billOnly) {
      const loweredStatus = mailOrder.dispatchStatus.toLowerCase();
      updateData.dispatchStatus = loweredStatus;
      // heldAt set per-order below — updateMany can't apply per-row values
    }

    if (mailOrder.dispatchPriority && !billOnly) {
      updateData.priorityLevel = mailOrder.dispatchPriority === "Urgent" ? 1 : 3;
    }

    const remarkParts = [
      mailOrder.deliveryRemarks,
      mailOrder.remarks,
      mailOrder.billRemarks,
    ].filter(Boolean);
    if (remarkParts.length > 0) {
      updateData.remarks = remarkParts.join(" | ");
    }

    // Ship-to is NOT in updateData — it is carried by its own guarded write
    // right after the updateMany below, so a set ship-to is never overwritten.
    if (mailOrder.slotToOverride) {
      updateData.slotToOverride = true;
    }

    // Slot INTENT carry (Phase 2, 2026-07-30) — the operator's dispatch-slot
    // DECISION, taken on the mail order before any OBD existed.
    //
    // ⚠ POSITION IS LOAD-BEARING: this lands in `updateData`, which is written
    // by the updateMany BELOW (:313) — i.e. BEFORE the dispatch-engine loop
    // that starts at :318. The engine then reads dispatchSlotSource back and
    // skips these rows at its manual guard (:344), so a human's pick is never
    // overridden by the rules engine. Moving this after the engine loop, or
    // dropping dispatchSlotSource, silently hands the slot back to the engine.
    //
    // Both fields required together — a target date with no window is not a
    // slot, and would leave orders in a half-set state the engine would not fix
    // (the guard keys on dispatchSlotSource, not on the date).
    //
    // Same shape Floor's own change-slot action writes
    // (app/api/floor/actions/route.ts:111), so the target state is proven.
    if (mailOrder.dispatchTargetDate && mailOrder.dispatchWindowId && !billOnly) {
      updateData.dispatchTargetDate = mailOrder.dispatchTargetDate;
      updateData.dispatchWindowId = mailOrder.dispatchWindowId;
      updateData.dispatchSlotSource = "manual";
    }

    // Order date/time enrichment: use mail order receivedAt as the true order time
    if (mailOrder.receivedAt) {
      updateData.orderDateTime = mailOrder.receivedAt;

      // Recalculate slotId from mail order received time (IST)
      // Skip for tint orders — their slot is assigned at tinting completion
      const matchingOrder = await prisma.orders.findFirst({
        where: { soNumber: soNum },
        select: { orderType: true },
      });
      if (matchingOrder?.orderType !== "tint") {
        const istDate = new Date(mailOrder.receivedAt.toLocaleString("en-US", { timeZone: "Asia/Kolkata" }));
        const h = istDate.getHours();
        const m = istDate.getMinutes();
        const timeStr = `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`;
        const { slotId } = resolveSlot(timeStr);
        updateData.slotId = slotId;
        updateData.originalSlotId = slotId;
      }

      // arrivalSlotId: received-vs-punch same-IST-day rule.
      // Same day → slot from receivedAt (order arrived and was punched today).
      // Different day (carried over) → slot from punchedAt.
      // punchedAt null → fall back to receivedAt.
      const receivedIST = mailOrder.receivedAt.toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" });
      const punchedIST  = mailOrder.punchedAt?.toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" }) ?? null;
      const arrivalBase = (punchedIST === null || receivedIST === punchedIST)
        ? mailOrder.receivedAt
        : mailOrder.punchedAt!;
      updateData.arrivalSlotId = resolveArrivalSlotId(arrivalBase);
    }

    if (Object.keys(updateData).length === 0) continue;

    // F1 (2026-10-01) — the status each bill had BEFORE the updateMany below,
    // read with the SAME where-clause, so the hold loop further down logs only a
    // real transition into 'hold' (a bill already held gets no second row).
    // Read only when this run carries a status (6.1: any status, not only a
    // hold — the invoice-row mirror below needs who WAS held); the updateMany
    // itself is unchanged, and the hold loop still reads it for a hold only.
    const priorStatus =
      typeof updateData.dispatchStatus === "string"
        ? new Map(
            (
              await prisma.orders.findMany({
                // challan_linked joins the notIn (2026-10-07, Challan orders slice 6 §B):
                // a bill linked to a challan is never written by this SO-keyed path.
                where: { soNumber: soNum, isRemoved: false, workflowStage: { notIn: ["cancelled", CHALLAN_LINKED] } },
                select: { id: true, dispatchStatus: true, workflowStage: true },
              })
            ).map((o) => [o.id, o]),
          )
        : null;

    // 🔴 Never a cancelled or removed bill (2026-09-27, build step 5b). Without
    // this a later import on the same SO re-wrote dispatchStatus onto a bill
    // already cancelled (Floor cancel, Raise CI, Billing Pick delete) — and a
    // Hold mail order put it back on Floor's Hold tab, whose feed checks the
    // hold alone (lib/floor/queries.ts getFloorHold).
    // 🔴 challan_linked joins the notIn (2026-10-07, Challan orders slice 6 §B): a bill
    // linked to a challan order is never released, held or re-stamped by its mail order.
    // ONE workflowStage key — a spread NOT_CHALLAN_LINKED would OVERWRITE the cancelled
    // term. NOT NULL column — no null arm (CORE §13).
    await prisma.orders.updateMany({
      where: { soNumber: soNum, isRemoved: false, workflowStage: { notIn: ["cancelled", CHALLAN_LINKED] } },
      data: updateData,
    });
    // 6.1 — the invoice rows follow the carried status (lib/order-invoices/hold.ts,
    // never throws): a carried HOLD holds every row of every bill it wrote; any
    // other status RELEASES only the bills that were held before (a partly-held
    // split OBD stays 'dispatch' and keeps its held invoices).
    if (updateData.dispatchStatus === "hold") {
      await mirrorObdHoldSafe(
        { soNumber: soNum, isRemoved: false, workflowStage: { notIn: ["cancelled", CHALLAN_LINKED] } },
        true,
        mailOrder.heldById ?? null,
      );
    } else if (priorStatus !== null) {
      const wasHeld = Array.from(priorStatus.values()).filter((o) => o.dispatchStatus === "hold").map((o) => o.id);
      if (wasHeld.length > 0) await mirrorObdHoldSafe({ id: { in: wasHeld } }, false);
    }

    // Ship-to carry (2026-09-29) — the billing ✎ pencil's choice on the mail
    // order reaches bills imported later. FILL-ONLY: a bill that already has a
    // shipToOverrideCustomerId (e.g. set on Floor) is never overwritten. Ingest
    // no longer sets these, so only a pencil write (or a legacy row) gets here.
    //
    // 🔴 TYPED SHIP-TO (v27.73, 2026-10-19). A mail order with shipToText
    // carries text + area, flag true, no dealer. FILL-ONLY BOTH WAYS: a bill
    // that already has a dealer redirect OR a typed name is never overwritten,
    // whichever kind the mail order holds — so a typed mail order never
    // replaces Floor's dealer pick on a bill, and a dealer mail order never
    // replaces a typed name. (CHECK chk_orders_ship_to_text_area: the area
    // always rides with the text.)
    if (mailOrder.shipToText != null && mailOrder.shipToAreaId != null) {
      await prisma.orders.updateMany({
        where: {
          soNumber: soNum,
          isRemoved: false,
          workflowStage: { notIn: ["cancelled", CHALLAN_LINKED] }, // slice 6 §B
          shipToOverrideCustomerId: null,
          shipToText: null,
        },
        data: { shipToOverride: true, shipToText: mailOrder.shipToText, shipToAreaId: mailOrder.shipToAreaId },
      });
    } else if (mailOrder.shipToOverride || mailOrder.shipToOverrideCustomerId != null) {
      await prisma.orders.updateMany({
        where: {
          soNumber: soNum,
          isRemoved: false,
          workflowStage: { notIn: ["cancelled", CHALLAN_LINKED] }, // slice 6 §B
          shipToOverrideCustomerId: null,
          shipToText: null,
        },
        data:
          mailOrder.shipToOverrideCustomerId != null
            ? { shipToOverride: true, shipToOverrideCustomerId: mailOrder.shipToOverrideCustomerId }
            : { shipToOverride: true },
      });
    }

    if (billOnly) {
      // ── Safety-net hold for a CI-marked SO (design §3.4) ──────────────────
      // ONLY bills with no status yet that are not cancelled or dispatched —
      // exactly the set the fallback would otherwise release. A bill Floor has
      // released (status set), or one an earlier import already CI'd and
      // cancelled, is never re-held by a later enrichment of the same SO.
      // ONE orders.update + ONE log per bill; heldAt = the arrival date, as
      // every hold path writes it (CLAUDE_FLOOR.md §4.5).
      const toHold = await prisma.orders.findMany({
        where: {
          soNumber: soNum,
          isRemoved: false,
          dispatchStatus: null,
          // + challan_linked (slice 6 §B): a linked bill is never held here.
          workflowStage: { notIn: ["cancelled", "dispatched", CHALLAN_LINKED] },
        },
        select: { id: true, obdEmailDate: true, workflowStage: true },
      });
      for (const ord of toHold) {
        await prisma.orders.update({
          where: { id: ord.id },
          data: { dispatchStatus: "hold", heldAt: ord.obdEmailDate ?? new Date() },
        });
        // 6.1 — every invoice row follows the whole-OBD hold (never throws).
        await mirrorObdHoldSafe(ord.id, true, billOnlyMark.billOnlyById ?? null);
        await prisma.order_status_logs.create({
          data: {
            orderId: ord.id,
            fromStage: ord.workflowStage,
            toStage: ord.workflowStage,
            // The billing user who pressed CI; 1 (system) if that stamp is gone.
            changedById: billOnlyMark.billOnlyById ?? 1,
            note: BILLING_CI_HOLD_NOTE,
          },
        });
      }
      console.log(
        `[mail-order-enrichment] soNumber=${soNum} is CI-marked in billing — held ${toHold.length} bill(s), ` +
          `no status/slot/priority carried, engine and auto-advance skipped`,
      );
      continue;
    }

    // Dispatch engine (Rule 1) — auto-assign a slot for orders enriched in
    // this run only (soNumber-scoped, never a full-table scan). A human's
    // manual pick (dispatchSlotSource === "manual") is never overridden.
    const ordersForEngine = await prisma.orders.findMany({
      where: { soNumber: soNum, isRemoved: false, ...NOT_CHALLAN_LINKED }, // slice 6 §B
      select: {
        id: true,
        obdNumber: true,
        smu: true,
        dispatchStatus: true,
        orderDateTime: true,
        obdEmailDate: true,
        dispatchSlotSource: true,
        customer: {
          select: {
            area: {
              select: {
                deliveryType: { select: { name: true } },
              },
            },
          },
        },
      },
    });

    for (const ord of ordersForEngine) {
      if (ord.dispatchSlotSource === "manual") {
        console.log(`[dispatch-engine] Skipped obdNumber=${ord.obdNumber} — dispatchSlotSource is manual`);
        continue;
      }

      const deliveryType = ord.customer?.area?.deliveryType?.name ?? null;
      // Which clocks the engine may see — lib/dispatch/punch-clock.ts owns that
      // decision, and lib/floor/suggest.ts calls the same function, so the slot
      // written here and the hint shown on the rail can never disagree.
      //
      // BOTH sides are validated: a manual-SAP obdEmailDate is date-only
      // (00:00:00.000 UTC = 05:30 IST), and so is orderDateTime on an order that
      // was never mail-matched. A date-only value is not a clock but is still a
      // trustworthy DAY, so a dayless side sitting on a LATER day makes the
      // engine decline rather than anchor to the older clock and schedule into
      // the past. See the function's comment for the full ladder.
      const clocks = resolveArrivalClocks(ord.orderDateTime, ord.obdEmailDate);
      const result = evaluateDispatchSlot({
        smu: ord.smu,
        dispatchStatus: ord.dispatchStatus,
        deliveryType,
        emailDateTime: clocks.emailDateTime,
        punchDateTime: clocks.punchDateTime,
      });

      if (!result.assigned) continue;

      const dispatchWindowId = windowIdByTime.get(result.windowTime);
      if (dispatchWindowId === undefined) {
        console.warn(
          `[dispatch-engine] No active dispatch_slot_master row for windowTime=${result.windowTime} — skipping obdNumber=${ord.obdNumber}`,
        );
        continue;
      }

      await prisma.orders.update({
        where: { id: ord.id },
        data: {
          dispatchTargetDate: result.targetDate,
          dispatchWindowId,
          dispatchSlotRuleId: result.ruleId,
          dispatchSlotSource: "auto",
        },
      });

      console.log(
        `[dispatch-engine] Assigned obdNumber=${ord.obdNumber} ruleId=${result.ruleId} targetDate=${result.targetDate.toISOString().slice(0, 10)} windowTime=${result.windowTime} clock=${result.clockUsed} effectiveDateTime=${result.effectiveDateTime.toISOString()}`,
      );
    }

    // heldAt = each order's own obdEmailDate (arrival anchor for the board).
    if (updateData.dispatchStatus === "hold") {
      // Same filter as the updateMany above — only the bills it wrote.
      const ordersToHold = await prisma.orders.findMany({
        where: { soNumber: soNum, isRemoved: false, workflowStage: { notIn: ["cancelled", CHALLAN_LINKED] } }, // slice 6 §B
        select: { id: true, obdEmailDate: true },
      });
      for (const ord of ordersToHold) {
        await prisma.orders.update({
          where: { id: ord.id },
          data: { heldAt: ord.obdEmailDate ?? new Date() },
        });
        // F1 (2026-10-01) — ONE log row per bill this run moved INTO hold, so
        // "held since" / "held from" have a real event. A bill already held
        // before the updateMany, or not in the prior read, gets nothing. Who:
        // the billing user who pressed ⚑ Hold on the mail order
        // (mo_orders.heldById, F2), else 1 = system (the parser set it).
        // toStage stays the unchanged stage — the NOTE identifies the hold.
        const prior = priorStatus?.get(ord.id);
        if (prior && prior.dispatchStatus !== "hold") {
          await prisma.order_status_logs.create({
            data: {
              orderId: ord.id,
              fromStage: prior.workflowStage,
              toStage: prior.workflowStage,
              changedById: mailOrder.heldById ?? 1,
              note: mailOrder.heldById !== null ? MAIL_ORDER_BILLING_HOLD_NOTE : MAIL_ORDER_AUTO_HOLD_NOTE,
            },
          });
        }
      }
    }

    // Auto-done: only when enrichment sets dispatchStatus = "dispatch".
    // Hold stays in the queue. Guard: workflowStage = "pending_support" only —
    // excludes tinting stages, order_created, already-advanced (closed/pending_picking), cancelled, removed.
    if (updateData.dispatchStatus === "dispatch") {
      const ordersToAdvance = await prisma.orders.findMany({
        where: {
          soNumber: soNum,
          workflowStage: "pending_support",
          isRemoved: false,
        },
        include: { splits: { where: { status: { not: "cancelled" } } } },
      });

      for (const ord of ordersToAdvance) {
        for (const split of ord.splits) {
          await prisma.order_splits.update({
            where: { id: split.id },
            data: { dispatchStatus: "dispatch" },
          });
          await prisma.split_status_logs.create({
            data: {
              splitId: split.id,
              fromStage: split.status,
              toStage: split.status,
              changedById: 1, // System action
              note: "Auto-dispatched by enrichment",
            },
          });
        }

        await prisma.orders.update({
          where: { id: ord.id },
          data: { workflowStage: SUPPORT_DONE_OUTPUT, dispatchStatus: "dispatch" },
        });

        await prisma.order_status_logs.create({
          data: {
            orderId: ord.id,
            fromStage: "pending_support",
            toStage: SUPPORT_DONE_OUTPUT,
            changedById: 1, // System action
            note: "Auto-dispatched by enrichment",
          },
        });
      }
    }

    console.log(`[mail-order-enrichment] Applied to soNumber=${soNum}`);
  }
}

// ── The no-mail-order fallback ───────────────────────────────────────────────

/**
 * Release the bills this batch created that NO mail order will ever speak for.
 *
 * 🔴 WHY THIS EXISTS, AND WHY IT IS NOT A WORKAROUND. Until 2026-09-11 the ONLY
 * thing that ever wrote `orders.dispatchStatus` on a new bill was
 * `applyMailOrderEnrichment` above, copying it off a matching `mo_orders` row.
 * No mail order meant no status; no status meant the auto-done block never fired
 * and the engine's own gate declined; and the bill sat at `pending_support`
 * — a queue for the Support desk, which was retired 2026-07-27 — until a person
 * noticed it on the floor rail and released it by hand. Measured over the 30
 * days to 2026-09-10: **zero of 711** unmatched bills were ever auto-dispatched,
 * while a human released **861** by hand, every working day, median wait 1 hour
 * and worst wait 32 days. Full diagnosis:
 * docs/prompts/drafts/code-discovery-2026-09-11-pending-support.md.
 *
 * 🔴 THE MATCHER IS NOT BROKEN. DO NOT "FIX" IT. Owner statement 2026-09-11: the
 * unmatched bills are the **Project, Offtake and Distributor** divisions, which
 * do not order by mail at all and never will. There is no `mo_orders` row to
 * find, so this fallback is the CORRECT answer and not a patch over a failing
 * match. A future session that sets out to make the matcher find these will be
 * chasing rows that do not exist.
 *
 * 🔴 THE SMU GATE IS UNCHANGED AND WILL LEAVE SOME BILLS PERMANENTLY UNSLOTTED.
 * evaluateDispatchSlot still declines anything that is not `Deco Retail`, so of
 * the ~23.7 bills a day this releases, about **12.5 a day** get no engine slot
 * and arrive showing "no slot" on both boards, indefinitely. Measured over the
 * 30 days to 2026-09-10, by division: Decorative Projects 5.0/day, Retail
 * Offtake 4.7/day, Distributor 1.4/day, no SMU at all 1.3/day, legacy `Deco`
 * 0.2/day. That is a BUSINESS RULE, not a bug — widening the gate is an owner
 * decision and this change deliberately does not take it. The number is recorded
 * here so the size of it is visible when that decision is made.
 *
 * ⚠ RUNS AFTER ENRICHMENT, NEVER INSTEAD OF IT. It only picks up bills still at
 * `pending_support` with a NULL status once enrichment has had its turn, so a
 * mail-matched bill is untouched by it. The ordering is what makes that true.
 *
 * ⚠ A LATE MAIL ORDER CANNOT HAPPEN, so this does not design around it. Owner
 * statement 2026-09-11, and confirmed in the data: of 2,498 OBD/mail-order pairs
 * in the last 30 days, the mail order preceded the OBD in **2,498** of them and
 * followed it in **zero**. If that ever stops being true, the risk is that a
 * `hold` intent arriving later finds the bill already released.
 *
 * ⚠ TINT ORDERS ARE EXCLUDED. A bill whose shades are still being made must not
 * reach a picker (FLOOR §4.2). The tint routes release it themselves on
 * completion — see lib/dispatch/completion-slot.ts.
 *
 * ⚠ A HELD BILL IS EXCLUDED BY CONSTRUCTION. `dispatchStatus: null` cannot match
 * `'hold'`. Holds are genuine working state (owner ruling 2026-09-10) and this
 * never moves one.
 *
 * ⚠ EXACTLY ONE `orders.update` PER BILL — the status, the stage and the slot in
 * the same write — and exactly ONE `order_status_logs` row. The live-sync
 * markers key on MAX(orders.updatedAt); a second write fires a false "changed"
 * on every board in the depot (CORE §3, FLOOR §10, PICKING §10). Sequential
 * awaits, never prisma.$transaction.
 */
async function applyNoMailOrderFallback(obdNumbers: (string | null)[]): Promise<void> {
  const unique = Array.from(new Set(obdNumbers.filter(Boolean))) as string[];
  if (unique.length === 0) return;

  // windowTime ("10:30") → dispatch_slot_master.id. Loaded once for the batch,
  // exactly as applyMailOrderEnrichment does. No hardcoded ids.
  const activeWindows = await prisma.dispatch_slot_master.findMany({
    where: { isActive: true },
    select: { id: true, windowTime: true },
  });
  const windowIdByTime = new Map(activeWindows.map((w) => [w.windowTime, w.id]));

  const candidates = await prisma.orders.findMany({
    where: {
      obdNumber: { in: unique },
      workflowStage: "pending_support",
      dispatchStatus: null,
      orderType: { not: "tint" },
      isRemoved: false,
    },
    select: {
      id: true,
      obdNumber: true,
      smu: true,
      orderDateTime: true,
      obdEmailDate: true,
      dispatchSlotSource: true,
      customer: {
        select: { area: { select: { deliveryType: { select: { name: true } } } } },
      },
    },
  });
  if (candidates.length === 0) return;

  for (const ord of candidates) {
    // The slot, when the engine will give one.
    //
    // ⚠ A HUMAN'S PICK IS NEVER OVERRIDDEN — the same `dispatchSlotSource ===
    // "manual"` guard the enrichment loop applies at :344. The floor's own
    // Change slot writes that source WITHOUT a status (floor/actions:115), so a
    // bill the desk has already slotted by hand arrives here needing only the
    // release, and its slot must survive it.
    let slotData: Record<string, unknown> = {};
    if (ord.dispatchSlotSource !== "manual") {
      const clocks = resolveArrivalClocks(ord.orderDateTime, ord.obdEmailDate);
      const result = evaluateDispatchSlot({
        smu: ord.smu,
        // 🔴 NOT A BYPASS OF THE GATE. The engine gates on `dispatchStatus` so it
        // can never slot a held or cancelled bill, and that gate stays exactly as
        // it is — lib/floor/suggest.ts reads it too. What is passed here is the
        // value THIS SAME UPDATE is about to write, on a bill the WHERE clause
        // above has already proved is not held (`dispatchStatus: null`). Setting
        // the status first is what makes the gate pass honestly, rather than
        // removing it.
        dispatchStatus: "dispatch",
        deliveryType: ord.customer?.area?.deliveryType?.name ?? null,
        emailDateTime: clocks.emailDateTime,
        punchDateTime: clocks.punchDateTime,
      });

      if (result.assigned) {
        const dispatchWindowId = windowIdByTime.get(result.windowTime);
        if (dispatchWindowId !== undefined) {
          slotData = {
            dispatchTargetDate: result.targetDate,
            dispatchWindowId,
            dispatchSlotRuleId: result.ruleId,
            dispatchSlotSource: "auto",
          };
        } else {
          console.warn(
            `[no-mail-fallback] No active dispatch_slot_master row for windowTime=${result.windowTime} — obdNumber=${ord.obdNumber} released with no slot`,
          );
        }
      } else {
        // 🔴 THE SLOT STAYS NULL. Do NOT invent "today plus the next window".
        // The four decline reasons are different problems: `smu-not-deco-retail`
        // is a deliberate business gate (roughly 12 bills a day, the Project /
        // Offtake / Distributor divisions), while `delivery-type-unhandled` is a
        // master-data fault a default would hide forever. The bill still goes to
        // the floor and shows "no slot" on both boards, where it can be worked
        // and where the gap is visible.
        console.log(
          `[no-mail-fallback] obdNumber=${ord.obdNumber} — no slot, engine declined: ${result.reason}`,
        );
      }
    }

    // ONE update: status + stage + slot together.
    await prisma.orders.update({
      where: { id: ord.id },
      data: {
        dispatchStatus: "dispatch",
        workflowStage: SUPPORT_DONE_OUTPUT,
        ...slotData,
      },
    });

    // ONE log row, and it says WHICH path released the bill. "Auto-dispatched by
    // enrichment" would be a lie — no mail order was involved, and the
    // distinction is the whole reason this function exists.
    await prisma.order_status_logs.create({
      data: {
        orderId: ord.id,
        fromStage: "pending_support",
        toStage: SUPPORT_DONE_OUTPUT,
        changedById: 1, // System action
        note: "Auto-dispatched on import (no mail order for this bill)",
      },
    });
  }

  console.log(`[no-mail-fallback] Released ${candidates.length} bill(s) with no mail order`);
}

// ── Effect-firing helpers (consumed by manual-SAP confirm) ───────────────────

/**
 * Create a delivery_challans row for one order. Idempotent: returns silently
 * if the order already has a challan (handles the patch-path case where a
 * challan-create effect re-fires for an order that previously had eligible SMU).
 *
 * Sequence-number reservation: caller pre-computes a baseline from the
 * current max challan number and supplies `nextSeq` as a closure that
 * returns and advances the next reserved number. This eliminates intra-batch
 * collisions (sequential awaits + closure = unique numbers per call).
 *
 * Inter-batch races (two operators confirming simultaneously) are caught
 * via P2002 try/catch with a single re-fetch-and-retry — beyond that we
 * surface the error to the caller's effect-loop, which logs and continues.
 */
async function createChallanForOrder(
  orderId:  number,
  nextSeq:  () => number,
  year:     number,
): Promise<void> {
  const existing = await prisma.delivery_challans.findFirst({
    where:  { orderId },
    select: { id: true },
  });
  if (existing) return;
  // D4 (Challan orders slice 6): a SAP bill linked to a challan order gets NO CHN — the
  // ORB number is its challan. Belt and braces: the callers already skip caught OBDs.
  const stage = await prisma.orders.findUnique({ where: { id: orderId }, select: { workflowStage: true } });
  if (stage?.workflowStage === CHALLAN_LINKED) return;

  const seq = nextSeq();
  const challanNumber = `CHN-${year}-${String(seq).padStart(5, "0")}`;
  try {
    await prisma.delivery_challans.create({
      data: { orderId, challanNumber },
    });
  } catch (err) {
    if ((err as { code?: string }).code !== "P2002") throw err;

    // Inter-batch race: another operator's batch took this number.
    // Re-fetch DB max and retry with the next free seq above it.
    const latest = await prisma.delivery_challans.findFirst({
      orderBy: { id: "desc" },
      select: { challanNumber: true },
    });
    let retrySeq = seq + 1;
    if (latest?.challanNumber) {
      const parts   = latest.challanNumber.split("-");
      const lastNum = parseInt(parts[parts.length - 1], 10);
      if (!isNaN(lastNum)) retrySeq = lastNum + 1;
    }
    await prisma.delivery_challans.create({
      data: {
        orderId,
        challanNumber: `CHN-${year}-${String(retrySeq).padStart(5, "0")}`,
      },
    });
  }
}

/** headerFile markers of the SAP-parser batches (.xlsx, paste, ODB paste) — their
 *  import_raw_summary grossWeight is build-obd.ts's line sum, stickers already out. */
const SAP_PARSER_BATCH_PREFIXES = ["[manual-sap]", "[sap-paste]", "[obd-paste]"] as const;

/**
 * Upsert one row into import_obd_query_summary for an order. Used by the
 * manual-SAP confirm path's effect loop. The `orderId` column is @unique,
 * so this is an upsert — both the create-path (new OBD) and patch-path
 * (existing OBD whose lines changed) callers can use it without branching.
 *
 * Computes totals from the current active import_raw_line_items rows for
 * the order's OBD. Reads the rows here rather than accepting them as an
 * arg so callers don't need to hold them in memory after upsertObd returns.
 */
async function rebuildQuerySummaryForOrder(
  orderId:   number,
  obdNumber: string,
  packCatalog: PackCatalog,
): Promise<void> {
  const lines = await prisma.import_raw_line_items.findMany({
    where:  { obdNumber, lineStatus: "active" },
    // skuCodeRaw joined the select 2026-08-10 for the SKU-grouped rollup —
    // same query, one more column, no extra round trip.
    // totalWeight joined 2026-10-29 for the sticker kg (lib/orders/sticker.ts).
    select: { skuCodeRaw: true, unitQty: true, volumeLine: true, totalWeight: true, isTinting: true, article: true, articleTag: true },
  });

  const summary = await prisma.import_raw_summary.findFirst({
    where:   { obdNumber },
    orderBy: { id: "asc" },
    select:  { grossWeight: true, totalUnitQty: true, volume: true, batch: { select: { headerFile: true } } },
  });

  const totalLines   = lines.length;
  const totalUnitQty = lines.reduce((sum, l) => sum + l.unitQty,                 0);
  // Sticker lines keep their raw volume but add none (lib/orders/sticker.ts).
  const totalVolume  = loadLines(lines).reduce((sum, l) => sum + (l.volumeLine ?? 0), 0);
  const hasTinting   = lines.some((l) => l.isTinting);

  // kg = the FIRST raw summary's grossWeight. A summary written by the SAP
  // parser (.xlsx / paste) already left sticker lines out (build-obd.ts), so
  // subtracting again would count them twice; any other summary is SAP's own
  // header, so the sticker lines' kg comes off — only what the lines carry.
  const headerFile   = summary?.batch.headerFile ?? "";
  const sapParserSum = SAP_PARSER_BATCH_PREFIXES.some((p) => headerFile.startsWith(p));
  const totalWeight  = sapParserSum
    ? (summary?.grossWeight ?? 0)
    : (headerKgLessStickers(summary?.grossWeight ?? null, lines) ?? 0);

  // articleTag + totalArticle — SKU-GROUPED (lib/article-tag.ts), shared with
  // the other two roll-up sites. Groups duplicate-SKU lines and sums their
  // quantities BEFORE tagging, so 1+5 of a 6-per-carton SKU reads "1 Carton"
  // rather than "6 Tin". `packCatalog` is preloaded by the caller — no DB
  // access in here (CORE §3).
  const { articleTag: articleTagStr, totalArticle } =
    await rollupArticleTagsBySku(lines, packCatalog);

  const totalUnitQtyResolved = totalLines > 0 ? totalUnitQty : (summary?.totalUnitQty ?? 0);
  const totalVolumeResolved  = totalLines > 0 ? totalVolume  : (summary?.volume       ?? 0);

  await prisma.import_obd_query_summary.upsert({
    where:  { orderId },
    update: {
      totalLines,
      totalUnitQty: totalUnitQtyResolved,
      totalWeight,
      totalVolume:  totalVolumeResolved,
      hasTinting,
      totalArticle,
      articleTag:   articleTagStr,
    },
    create: {
      orderId,
      obdNumber,
      totalLines,
      totalUnitQty: totalUnitQtyResolved,
      totalWeight,
      totalVolume:  totalVolumeResolved,
      hasTinting,
      totalArticle,
      articleTag:   articleTagStr,
    },
  });
}

// ── PREVIEW handler ───────────────────────────────────────────────────────────

async function handlePreview(req: Request, session: Session): Promise<NextResponse> {
  let formData: FormData;
  try {
    formData = await req.formData();
  } catch {
    return NextResponse.json({ error: "Failed to parse multipart form data" }, { status: 400 });
  }

  // ── Template resolution ───────────────────────────────────────────────────
  const rawTemplateId = formData.get("templateId") as string | null;
  const templateId: ImportTemplateId =
    rawTemplateId && rawTemplateId in IMPORT_TEMPLATES
      ? (rawTemplateId as ImportTemplateId)
      : "two_file_v1";
  const template = IMPORT_TEMPLATES[templateId];

  // ── STEP A — Parse XLS files ─────────────────────────────────────────────
  let headerRows: RawHeaderRow[];
  let lineRows:   RawLineRow[] = [];
  let batchFileName: string;
  let lineFileName  = "";

  if (template.files.combined) {
    // combined_v2: single workbook, two sheets
    const combinedEntry = formData.get("combinedFile");
    if (!(combinedEntry instanceof File)) {
      return NextResponse.json({ error: "combinedFile is required" }, { status: 400 });
    }
    batchFileName = combinedEntry.name;
    try {
      const buf = Buffer.from(await combinedEntry.arrayBuffer());
      const wb  = XLSX.read(buf, { type: "buffer", cellDates: false });
      headerRows = parseSheet<RawHeaderRow>(wb, template.sheets.header);
      if (template.sheets.lineItems) {
        const lineSheet = wb.Sheets[template.sheets.lineItems];
        if (lineSheet) {
          lineRows = XLSX.utils.sheet_to_json<RawLineRow>(lineSheet, { raw: true, defval: null });
        }
      }
    } catch {
      return NextResponse.json(
        { error: "Cannot parse file. Check sheet names." },
        { status: 400 },
      );
    }
  } else {
    // two_file_v1: separate header file + optional line file
    const headerFileEntry = formData.get("headerFile");
    const lineFileEntry   = formData.get("lineFile");
    if (!(headerFileEntry instanceof File)) {
      return NextResponse.json({ error: "headerFile is required" }, { status: 400 });
    }
    batchFileName = headerFileEntry.name;
    try {
      const headerBuf = Buffer.from(await headerFileEntry.arrayBuffer());
      const headerWb  = XLSX.read(headerBuf, { type: "buffer", cellDates: false });
      headerRows = parseSheet<RawHeaderRow>(headerWb, template.sheets.header);
      if (lineFileEntry instanceof File && template.sheets.lineItems) {
        lineFileName = lineFileEntry.name;
        const lineBuf = Buffer.from(await lineFileEntry.arrayBuffer());
        const lineWb  = XLSX.read(lineBuf, { type: "buffer", cellDates: false });
        lineRows = parseSheet<RawLineRow>(lineWb, template.sheets.lineItems);
      }
    } catch {
      return NextResponse.json(
        { error: "Cannot parse file. Check sheet names." },
        { status: 400 },
      );
    }
  }

  if (headerRows.length === 0) {
    return NextResponse.json({ error: "Header file has no data rows" }, { status: 422 });
  }

  // ── STEP B — Validate headers (2 bulk queries, no N+1) ───────────────────
  const allObdNumbers    = headerRows.map((r) => toStr(r["OBD Number"])).filter(Boolean);
  const allCustomerCodes = headerRows.map((r) => toStr(r["ShipToCustomerId"])).filter(Boolean);

  const [existingOrders, existingCustomers] = await Promise.all([
    // NO isRemoved filter — must see soft-removed orders so we can mark a
    // re-imported OBD as "previously_removed" and skip it (no auto-restore).
    prisma.orders.findMany({
      where:  { obdNumber: { in: allObdNumbers } },
      select: { obdNumber: true, isRemoved: true },
    }),
    prisma.delivery_point_master.findMany({
      where:  { customerCode: { in: allCustomerCodes } },
      select: { customerCode: true },
    }),
  ]);

  const existingObdSet  = new Set(existingOrders.map((o) => o.obdNumber));
  const removedObdSet   = new Set(existingOrders.filter((o) => o.isRemoved).map((o) => o.obdNumber));
  const existingCustSet = new Set(existingCustomers.map((c) => c.customerCode));

  // ── STEP C — Validate line items (1 bulk query, skipped if no line file) ──
  // Coverage gate reads sku_master_v2 by `material` (the SAP code) — the flat
  // catalog resolves ~73% of active raw codes vs ~57% on old sku_master, so
  // fewer lines get flagged "Unknown SKU". No isPrimary filter: enrichment must
  // recognise ANY real SAP code, duplicate twins included (2026-07-19b §7).
  let existingSkuSet = new Set<string>();

  if (lineRows.length > 0) {
    const allSkuCodes = lineRows.map((r) => toStr(r["sku_codes"])).filter(Boolean);
    const existingSkus = await prisma.sku_master_v2.findMany({
      where:  { material: { in: allSkuCodes } },
      select: { material: true },
    });
    existingSkuSet = new Set(existingSkus.map((s) => s.material));
  }

  // Group line rows by obdNumber for fast lookup
  const linesByObd = new Map<string, RawLineRow[]>();
  for (const lr of lineRows) {
    const obd = toStr(lr["obd_number"]);
    if (!obd) continue;
    if (!linesByObd.has(obd)) linesByObd.set(obd, []);
    linesByObd.get(obd)!.push(lr);
  }

  // ── STEP D — Generate batchRef ────────────────────────────────────────────
  const batchRef = await generateBatchRef();
  const userId   = parseInt(session.user.id, 10);

  // ── STEP E1 — Create import_batches row (outside any transaction) ─────────
  let batchId: number;
  try {
    const batch = await createBatchWithRetry({
      batchRef,
      importedBy:   { connect: { id: userId } },
      headerFile:   `[${templateId}] ${batchFileName}`,
      lineFile:     lineFileName,
      status:       "processing",
    });
    batchId = batch.id;
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Failed to create batch" },
      { status: 500 },
    );
  }

  // ── STEP E2 — Build in-memory interims + summaryData array ───────────────

  // Interim line shape (in-memory, before DB IDs are known)
  interface LineInterim {
    lineId:            number;
    skuCodeRaw:        string;
    skuDescriptionRaw: string | null;
    batchCode:         string | null;
    unitQty:           number;
    volumeLine:        number | null;
    isTinting:         boolean;
    article:           number | null;
    articleTag:        string | null;
    rowStatus:         "valid" | "error";
    rowError:          string | null;
  }

  // Interim OBD shape
  interface ObdInterim {
    obdNumber:          string;
    shipToId:           string | null;
    shipToCustomerName: string | null;
    emailDate:          Date | null;
    totalUnitQty:       number | null;
    grossWeight:        number | null;
    rowStatus:          "valid" | "duplicate" | "previously_removed" | "error" | "warning";
    rowError:           string | null;
    lines:              LineInterim[];
  }

  const obdInterims:  ObdInterim[] = [];
  // Qty guard — records only, never blocks. Written after the summaries land.
  const qtyMismatches: QtyMismatch[] = [];
  const summaryData: Prisma.import_raw_summaryCreateManyInput[] = [];

  for (const hr of headerRows) {
    const obdNumber = toStr(hr["OBD Number"]);
    if (!obdNumber) continue;

    const shipToId          = toStr(hr["ShipToCustomerId"]) || null;
    const shipToCustomerName = toStr(hr["Ship To Customer Name"]) || null;
    const emailDate         = parseDateCell(hr["OBD Email Date"]);
    const emailTime         = parseTimeCell(hr["OBD Email Time"]);
    const invoiceDate       = parseDateCell(hr["InvoiceDate"]);

    let rowStatus: "valid" | "duplicate" | "previously_removed" | "error" | "warning" = "valid";
    let rowError:  string | null = null;

    if (removedObdSet.has(obdNumber)) {
      // Re-import of an OBD that was previously soft-removed by TM/Admin.
      // Skip silently — do NOT auto-restore. Admin must explicitly restore.
      rowStatus = "previously_removed";
    } else if (existingObdSet.has(obdNumber)) {
      rowStatus = "duplicate";
    } else if (shipToId && !existingCustSet.has(shipToId)) {
      rowStatus = "warning";
      rowError  = `Unknown customer: ${shipToId}`;
    }

    // Build line interims for this OBD
    const obdLines   = linesByObd.get(obdNumber) ?? [];
    const lines: LineInterim[] = obdLines.map((lr, idx) => {
      const skuCodeRaw = toStr(lr["sku_codes"]);
      const lineIdRaw  = idx + 1;
      const unitQty    = toInt(lr["unit_qty"]) ?? 0;
      const volumeLine = toNum(lr["volume_line"]);
      const isTinting  = parseBooleanCell(lr["Tinting"]);
      // The file's own article columns, EXCEPT a sticker line, which always
      // gets the bare sticker tag and article 0 (lib/orders/sticker.ts).
      const sticker    = isStickerLine({ skuCodeRaw });
      const article    = sticker ? 0           : lr["article"]     != null ? parseInt(String(lr["article"]), 10)  : null;
      const articleTag = sticker ? STICKER_TAG : lr["article_tag"] != null ? String(lr["article_tag"]).trim()     : null;

      let lineStatus: "valid" | "error" = "valid";
      let lineError:  string | null     = null;
      if (!skuCodeRaw) {
        lineStatus = "error";
        lineError  = "Missing SKU code";
      } else if (!existingSkuSet.has(skuCodeRaw)) {
        // Warning only — unknown SKUs are enriched with skuId=null (best-effort)
        lineError = `Unknown SKU: ${skuCodeRaw} — manual mapping required`;
      }

      return {
        lineId:            lineIdRaw,
        skuCodeRaw,
        skuDescriptionRaw: toStr(lr["sku_description"]) || null,
        batchCode:         null,
        unitQty,
        volumeLine,
        isTinting,
        article:    isNaN(article as number) ? null : article,
        articleTag: articleTag || null,
        rowStatus:         lineStatus,
        rowError:          lineError,
      };
    });

    // ── QTY GUARD — does the header's own total match the lines that arrived?
    // Records only; the import proceeds unchanged either way. rowStatus is NOT
    // touched (live code branches on it — see lib/import-qty-guard.ts).
    const qtyMismatch = detectQtyMismatch(obdNumber, toInt(hr["UnitQty"]), lines, rowStatus);
    if (qtyMismatch) {
      qtyMismatches.push(qtyMismatch);
      rowError = appendRowError(rowError, qtyMismatchNote(qtyMismatch));
    }

    obdInterims.push({
      obdNumber, shipToId, shipToCustomerName, emailDate,
      totalUnitQty: toInt(hr["UnitQty"]),
      grossWeight:  toNum(hr["GrossWeight"]),
      rowStatus, rowError, lines,
    });

    summaryData.push({
      batchId,
      obdNumber,
      sapStatus:           toStr(hr["Status"])              || null,
      // 2026-11-27: Breakwalls sends SMU='Deco' for every division since 12 Nov 2026 — name is derived
      // from SMU Code. Do not revert to copying hr['SMU']. (lib/import-upsert/smu-name.ts)
      smu:                 smuNameFromCode(toStr(hr["SMU Code"]), toStr(hr["SMU"])),
      smuCode:             toStr(hr["SMU Code"])            || null,
      materialType:        toStr(hr["MaterialType"])        || null,
      natureOfTransaction: toStr(hr["NatureOfTransaction"]) || null,
      warehouse:           toStr(hr["Warehouse"])           || null,
      obdEmailDate:        emailDate,
      obdEmailTime:        emailTime,
      totalUnitQty:        toInt(hr["UnitQty"]),
      grossWeight:         toNum(hr["GrossWeight"]),
      volume:              toNum(hr["Volume"]),
      billToCustomerId:    toStr(hr["Bill To Customer Id"])   || null,
      billToCustomerName:  toStr(hr["Bill To Customer Name"]) || null,
      shipToCustomerId:    shipToId,
      shipToCustomerName,
      invoiceNo:           toStr(hr["InvoiceNo"]) || null,
      soNumber:            toStr(hr["SONum"]) || null,
      invoiceDate,
      rowStatus,
      rowError,
    });
  }

  // ── STEP E3 — Bulk insert summaries (1 query) ─────────────────────────────
  try {
    await prisma.import_raw_summary.createMany({ data: summaryData });
  } catch (err) {
    await prisma.import_batches
      .update({ where: { id: batchId }, data: { status: "failed" } })
      .catch(() => undefined);
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Failed to write summaries" },
      { status: 500 },
    );
  }

  // ── QTY GUARD — persist what the comparison found. After the summaries
  // land (so nothing is logged for a batch that failed to write) and before
  // anything downstream. Never throws; never changes what gets imported.
  await writeImportAnomalies(
    batchId, batchRef, "manual-template",
    `[${templateId}] ${batchFileName}`, qtyMismatches.map(toQtyMismatchAnomaly),
  );

  // ── STEP E4 — Fetch inserted summary IDs ─────────────────────────────────
  const insertedSummaries = await prisma.import_raw_summary.findMany({
    where:  { batchId },
    select: { id: true, obdNumber: true },
  });
  const summaryIdMap = new Map(insertedSummaries.map((s) => [s.obdNumber, s.id]));

  // ── STEP E5 — Bulk insert line items (1 query) ────────────────────────────
  const lineItemData = obdInterims.flatMap((obd) => {
    const rawSummaryId = summaryIdMap.get(obd.obdNumber);
    if (!rawSummaryId) return [];
    return obd.lines.map((line) => ({
      rawSummaryId,
      obdNumber:         obd.obdNumber,
      lineId:            line.lineId,
      skuCodeRaw:        line.skuCodeRaw,
      skuDescriptionRaw: line.skuDescriptionRaw,
      batchCode:         line.batchCode,
      unitQty:           line.unitQty,
      volumeLine:        line.volumeLine,
      isTinting:         line.isTinting,
      article:           line.article,
      articleTag:        line.articleTag,
      rowStatus:         line.rowStatus,
      rowError:          line.rowError,
    }));
  });

  if (lineItemData.length > 0) {
    try {
      await prisma.import_raw_line_items.createMany({ data: lineItemData });
    } catch (err) {
      await prisma.import_batches
        .update({ where: { id: batchId }, data: { status: "failed" } })
        .catch(() => undefined);
      return NextResponse.json(
        { error: err instanceof Error ? err.message : "Failed to write line items" },
        { status: 500 },
      );
    }
  }

  // ── STEP E6 — Fetch inserted line item IDs (for preview response keys) ────
  const summaryIds = Array.from(summaryIdMap.values());
  const insertedLines = summaryIds.length > 0
    ? await prisma.import_raw_line_items.findMany({
        where:  { rawSummaryId: { in: summaryIds }, lineStatus: "active" },
        select: { id: true, obdNumber: true, lineId: true },
      })
    : [];
  // Key: "obdNumber:lineId" → DB id
  const lineDbIdMap = new Map(
    insertedLines.map((l) => [`${l.obdNumber}:${l.lineId}`, l.id]),
  );

  // ── STEP E7 — Build previewObds from in-memory interims + DB IDs ──────────
  const previewObds: ImportObdPreview[] = obdInterims.map((obd) => {
    const rawSummaryId = summaryIdMap.get(obd.obdNumber) ?? 0;

    const previewLines: ImportLinePreview[] = obd.lines.map((line) => ({
      rawLineItemId:     lineDbIdMap.get(`${obd.obdNumber}:${line.lineId}`) ?? 0,
      lineId:            line.lineId,
      skuCodeRaw:        line.skuCodeRaw,
      skuDescriptionRaw: line.skuDescriptionRaw,
      unitQty:           line.unitQty,
      isTinting:         line.isTinting,
      rowStatus:         line.rowStatus,
      rowError:          line.rowError,
    }));

    const tintLineCount = previewLines.filter((l) => l.isTinting).length;

    return {
      rawSummaryId,
      obdNumber:          obd.obdNumber,
      shipToCustomerId:   obd.shipToId,
      shipToCustomerName: obd.shipToCustomerName,
      obdEmailDate:       obd.emailDate?.toISOString() ?? null,
      totalUnitQty:       obd.totalUnitQty,
      grossWeight:        obd.grossWeight,
      rowStatus:          obd.rowStatus,
      rowError:           obd.rowError,
      lineCount:          previewLines.length,
      tintLineCount,
      orderType:          tintLineCount > 0 ? "tint" : "non_tint",
      lines:              previewLines,
    };
  });

  // ── STEP F — Build summary counts and return ─────────────────────────────
  const validObds              = previewObds.filter((o) => o.rowStatus === "valid").length;
  const duplicateObds          = previewObds.filter((o) => o.rowStatus === "duplicate").length;
  const previouslyRemovedObds  = previewObds.filter((o) => o.rowStatus === "previously_removed").length;
  const errorObds              = previewObds.filter((o) => o.rowStatus === "error").length;
  const warningObds            = previewObds.filter((o) => o.rowStatus === "warning").length;
  const allLines      = previewObds.flatMap((o) => o.lines);
  const validLines    = allLines.filter((l) => l.rowStatus === "valid").length;
  const errorLines    = allLines.filter((l) => l.rowStatus === "error").length;

  const payload: ImportPreviewResponse = {
    batchId,
    batchRef,
    summary: {
      totalObds:             previewObds.length,
      validObds,
      duplicateObds,
      previouslyRemovedObds,
      errorObds,
      warningObds,
      totalLines:            allLines.length,
      validLines,
      errorLines,
    },
    obds: previewObds,
  };

  return NextResponse.json(payload);
}

// ── CONFIRM handler ───────────────────────────────────────────────────────────

async function handleConfirm(req: Request, session: Session): Promise<NextResponse> {
  let body: ImportConfirmBody;
  try {
    body = (await req.json()) as ImportConfirmBody;
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }

  const { batchId, confirmedObdIds } = body;
  if (!batchId || !Array.isArray(confirmedObdIds) || confirmedObdIds.length === 0) {
    return NextResponse.json({ error: "batchId and confirmedObdIds are required" }, { status: 400 });
  }

  const userId = parseInt(session.user.id, 10);

  // ── STEP A — Load batch and confirmed raw rows ────────────────────────────
  const batch = await prisma.import_batches.findUnique({ where: { id: batchId } });
  if (!batch) {
    return NextResponse.json({ error: "Batch not found" }, { status: 404 });
  }
  // + the slice-6c flag: such a batch WAS confirmed (its orders exist) — a second
  // confirm would only collide on obdNumber and overwrite the flag with "failed".
  if (batch.status === "completed" || batch.status === CHALLAN_CHECK_FAILED_STATUS) {
    return NextResponse.json({ error: "Batch already confirmed" }, { status: 409 });
  }

  const rawSummaries = await prisma.import_raw_summary.findMany({
    where: {
      id:        { in: confirmedObdIds },
      batchId,
      // Whitelist insertable rowStatuses. Excludes "duplicate" and the new
      // "previously_removed" (re-imported soft-removed OBDs — admin restore required).
      rowStatus: { in: ["valid", "warning"] },
    },
    include: {
      rawLineItems: {
        where: { lineStatus: "active" },
        select: {
          id:         true,
          obdNumber:  true,
          lineId:     true,
          skuCodeRaw: true,
          unitQty:    true,
          volumeLine: true,
          isTinting:  true,
          article:    true,
          articleTag: true,
          rowStatus:  true,
        },
      },
    },
  });

  // ── STEP B — Bulk preload for enrichment (no N+1) ────────────────────────
  const allCustomerCodes = rawSummaries
    .map((s) => s.shipToCustomerId)
    .filter((c): c is string => c !== null);

  const allSkuCodes = rawSummaries
    .flatMap((s) => s.rawLineItems)
    .map((l) => l.skuCodeRaw)
    .filter((c): c is string => Boolean(c));

  // Catalog recognition reads sku_master_v2 by `material` (the SAP code) — the
  // SAME source and semantics as the preview gate above, so preview and confirm
  // now agree on what counts as a known SKU. The OLD sku_master lookup that used
  // to live here was removed on 2026-07-19: its sole consumer was the
  // `skuId` write below, and that column is no longer written (see STEP D5).
  // No isPrimary filter — enrichment must recognise ANY real SAP code,
  // including a duplicate twin. Sequential/Promise.all, no $transaction (CORE §3).
  const [customers, existingSkus] = await Promise.all([
    prisma.delivery_point_master.findMany({
      where:  { customerCode: { in: allCustomerCodes } },
      select: {
        id:                     true,
        customerCode:           true,
        isKeyCustomer:          true,
        isKeySite:              true,
        dispatchDeliveryTypeId: true,
        area: { select: { deliveryTypeId: true } },
      },
    }),
    prisma.sku_master_v2.findMany({
      where:  { material: { in: allSkuCodes } },
      select: { material: true },
    }),
  ]);

  const customerByCode = new Map(customers.map((c) => [c.customerCode, c]));
  const knownSkuSet    = new Set(existingSkus.map((s) => s.material));

  // ── STEP C — Build all data arrays in memory ─────────────────────────────

  // Per-summary interim: computed fields needed for multiple insert arrays
  interface OrderInterim {
    obdNumber:           string;
    orderType:           string;
    workflowStage:       string;
    hasTinting:          boolean;
    validLines:          typeof rawSummaries[0]["rawLineItems"];
    totalLineQty:        number;
    totalVolume:         number;
    // order row data (minus id)
    orderData:           Prisma.ordersCreateManyInput;
  }

  const orderInterims: OrderInterim[] = [];

  for (const summary of rawSummaries) {
    const customer = summary.shipToCustomerId
      ? (customerByCode.get(summary.shipToCustomerId) ?? null)
      : null;

    const emailDateTime = mergeEmailDateTime(summary.obdEmailDate, summary.obdEmailTime);

    const validLines    = summary.rawLineItems; // already filtered to rowStatus=valid
    const hasTinting    = validLines.some((l) => l.isTinting);
    const orderType     = hasTinting ? "tint" : "non_tint";
    const workflowStage = orderType === "tint"
      ? "pending_tint_assignment"
      : "pending_support";

    // Tint orders: slot assigned at tinting completion, not import
    const { dispatchSlot, slotId } = orderType === "tint"
      ? { dispatchSlot: null as string | null, slotId: null as number | null }
      : resolveSlot(summary.obdEmailTime);
    const arrivalSlotId = emailDateTime ? resolveArrivalSlotId(emailDateTime) : null;

    const priorityLevel = (customer?.isKeyCustomer || customer?.isKeySite) ? 1 : 3;

    // Pre-compute line totals (include all lines, even unknown SKUs)
    let totalLineQty = 0;
    let totalVolume  = 0;
    for (const line of validLines) {
      totalLineQty += line.unitQty;
      // Sticker lines keep their raw volume but add none (lib/orders/sticker.ts).
      if (!isStickerLine(line)) totalVolume += line.volumeLine ?? 0;
    }

    orderInterims.push({
      obdNumber: summary.obdNumber,
      orderType,
      workflowStage,
      hasTinting,
      validLines,
      totalLineQty,
      totalVolume,
      orderData: {
        obdNumber:           summary.obdNumber,
        batchId:             batch.id,
        customerId:          customer?.id ?? null,
        shipToCustomerId:    summary.shipToCustomerId ?? summary.obdNumber,
        shipToCustomerName:  summary.shipToCustomerName,
        orderType,
        workflowStage,
        dispatchSlot,
        slotId,
        originalSlotId:      slotId,
        arrivalSlotId,
        priorityLevel,
        invoiceNo:           summary.invoiceNo,
        soNumber:            summary.soNumber,
        invoiceDate:         summary.invoiceDate,
        obdEmailDate:        emailDateTime,
        orderDateTime:       emailDateTime,
        smu:                 summary.smu,
        sapStatus:           summary.sapStatus,
        // SAP's own MaterialType wins; only a MISSING one on a sticker-only
        // bill becomes GIFTS (owner, 2026-10-30 — same rule as build-obd.ts).
        materialType:        summary.materialType ?? (isStickerOnly(validLines) ? "GIFTS" : null),
        natureOfTransaction: summary.natureOfTransaction,
        warehouse:           summary.warehouse,
        totalUnitQty:        summary.totalUnitQty,
        // SAP header figures less the sticker lines' own L / kg — only what
        // the lines carry is taken out; these lines carry no kg (see D3).
        grossWeight:         headerKgLessStickers(summary.grossWeight, validLines),
        volume:              headerLitresLessStickers(summary.volume, validLines),
        customerMissing:     summary.rowStatus === "warning",
      },
    });
  }

  // ── STEP D1 — Bulk create orders ──────────────────────────────────────────
  const confirmedObdNumbers = orderInterims.map((o) => o.obdNumber);
  let ordersCreated = 0;
  let linesEnriched = 0;

  try {
    await prisma.orders.createMany({
      data: orderInterims.map((o) => o.orderData),
    });
    ordersCreated = orderInterims.length;
    // Add invoices (v27.63): every new order gets its seq-1 'sap' row. Never
    // throws — a failure is logged and repaired by the DDL file's PART 3.
    await createSapInvoiceRowsForObds(confirmedObdNumbers);
  } catch (err) {
    await prisma.import_batches
      .update({ where: { id: batchId }, data: { status: "failed" } })
      .catch(() => undefined);
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Failed to create orders" },
      { status: 500 },
    );
  }

  // ── STEP D1a — THE CHALLAN CATCH (2026-10-07, Challan orders slice 6) ─────
  // BEFORE every release below. A bill whose SO has a live challan link is caught
  // (challan_linked), held (dealer mismatch) or left alone (touched) — and kept out of
  // the mail-order release, the Telephonic holds, the fallback and CHN. A bill whose SO
  // has NO link is in none of the sets: everything below runs for it exactly as before.
  const templateCatch = await catchChallanObds(confirmedObdNumbers, userId);
  const templateReleasable = (obd: string) => !templateCatch.excludeAll && !templateCatch.excludeObds.has(obd);

  // ── STEP D1b — Mail-order enrichment hook ─────────────────────────────────
  await applyMailOrderEnrichment(
    templateCatch.excludeAll
      ? []
      : orderInterims
          .map((o) => o.orderData.soNumber ?? null)
          .filter((so) => so === null || !templateCatch.excludeSos.has(so)),
  );

  // ── STEP D1c — the no-mail-order fallback (2026-09-11) ────────────────────
  // ⚠ KEYED ON obdNumber, NOT soNumber, and that is the point. The enrichment
  // above can only speak for bills that HAVE an SO number and a matching mail
  // order; this has to reach the ones that have neither. Runs after it, so a
  // mail-matched bill is already out of `pending_support` and is not a
  // candidate.
  //
  // 🔴 Telephonic tags FIRST (lib/billing/telephonic-apply.ts): a bill held
  // here has a non-null dispatchStatus and is invisible to the fallback. Same
  // OBD list, never throws.
  const templateFallbackObds = orderInterims.map((o) => o.obdNumber).filter(templateReleasable);
  await applySoTagHolds(templateFallbackObds, new Date());
  await applyNoMailOrderFallback(templateFallbackObds);

  // ── STEP D2 — Fetch inserted order IDs ───────────────────────────────────
  const insertedOrders = await prisma.orders.findMany({
    where:  { obdNumber: { in: confirmedObdNumbers }, batchId: batch.id },
    select: { id: true, obdNumber: true },
  });
  const orderIdMap = new Map(insertedOrders.map((o) => [o.obdNumber, o.id]));

  // ── STEP D2b — Auto-create delivery challans ────────────────────────────
  {
    const CHALLAN_SMU_VALUES = ["Retail Offtake", "Decorative Projects"];

    // Find which orders need challans (by SMU from raw summary)
    const challanOrders = orderInterims
      // D4 — no CHN for a caught OBD (slice 6).
      .filter((o) => templateReleasable(o.obdNumber))
      .filter((o) => {
        const summary = rawSummaries.find((s) => s.obdNumber === o.obdNumber);
        const smu = summary?.smu ?? "";
        return CHALLAN_SMU_VALUES.includes(smu);
      })
      .map((o) => ({
        orderId: orderIdMap.get(o.obdNumber) ?? 0,
        obdNumber: o.obdNumber,
        orderDateTime: o.orderData.orderDateTime,
      }))
      .filter((o) => o.orderId > 0)
      .sort((a, b) => {
        const tA = a.orderDateTime ? new Date(a.orderDateTime as Date).getTime() : 0;
        const tB = b.orderDateTime ? new Date(b.orderDateTime as Date).getTime() : 0;
        return tA - tB;
      });

    // 2026-11-27: one createChallanForOrder call per bill (the manual-SAP helper —
    // idempotent, skips a challan-linked bill, P2002 retry). Each bill in its own
    // try/catch so one failure no longer drops every later bill of the batch.
    if (challanOrders.length > 0) {
      let created = 0;
      try {
        // Get current max challan number
        const lastChallan = await prisma.delivery_challans.findFirst({
          orderBy: { id: "desc" },
          select: { challanNumber: true },
        });

        let nextSeq = 1;
        if (lastChallan?.challanNumber) {
          const parts = lastChallan.challanNumber.split("-");
          const lastNum = parseInt(parts[parts.length - 1], 10);
          if (!isNaN(lastNum)) nextSeq = lastNum + 1;
        }

        const year = new Date().getFullYear();

        for (const co of challanOrders) {
          try {
            await createChallanForOrder(co.orderId, () => nextSeq++, year);
            created++;
          } catch (err) {
            // Non-fatal — log and carry on with the next bill
            console.warn("[import] Challan auto-creation failed for bill", { obdNumber: co.obdNumber, err });
          }
        }

        console.log(`[import] Auto-challan pass: ${created}/${challanOrders.length} bill(s) attempted without error`);
      } catch (err) {
        // Baseline read failed — non-fatal, log but don't fail the import
        console.error("[import] Challan auto-creation failed:", err);
      }
    }
  }

  // ── STEP D3 — Bulk create import_obd_query_summary ───────────────────────
  //
  // Pack catalog + SKU-grouped rollups, computed BEFORE the map below: the map
  // is synchronous and rollupArticleTagsBySku is async. ONE catalog read for
  // the whole batch, then zero I/O per order (CORE §3).
  const rollupCatalog = await loadPackCatalog(
    orderInterims.flatMap((o) => o.validLines.map((l) => l.skuCodeRaw)),
  );
  const rollups = new Map<string, ArticleRollup>();
  for (const o of orderInterims) {
    rollups.set(o.obdNumber, await rollupArticleTagsBySku(o.validLines, rollupCatalog));
  }

  const querySummaryData: Prisma.import_obd_query_summaryCreateManyInput[] =
    orderInterims.map((o) => {
      const orderId  = orderIdMap.get(o.obdNumber) ?? 0;
      const hasLines = o.validLines.length > 0;
      // find matching rawSummary for fallback totals
      const rs = rawSummaries.find((s) => s.obdNumber === o.obdNumber);

      // articleTag + totalArticle — SKU-GROUPED (lib/article-tag.ts). Duplicate
      // -SKU lines are summed BEFORE tagging, so 1+5 of a 6-per-carton SKU
      // reads "1 Carton" rather than "6 Tin". Catalog preloaded once above.
      const { articleTag: articleTagStr, totalArticle } = rollups.get(o.obdNumber)
        ?? { articleTag: null, totalArticle: 0 };

      return {
        obdNumber:    o.obdNumber,
        orderId,
        totalLines:   o.validLines.length,
        totalUnitQty: hasLines ? o.totalLineQty : (rs?.totalUnitQty ?? 0),
        // Header kg less sticker lines' kg. ⚠ GAP: these lines never carry
        // totalWeight, so a sticker's kg stays inside the SAP header figure.
        totalWeight:  headerKgLessStickers(rs?.grossWeight ?? null, o.validLines) ?? 0,
        totalVolume:  hasLines ? o.totalVolume  : (rs?.volume ?? 0),
        hasTinting:   o.hasTinting,
        totalArticle,
        articleTag:   articleTagStr,
      };
    });

  try {
    await prisma.import_obd_query_summary.createMany({ data: querySummaryData });
  } catch (err) {
    await prisma.import_batches
      .update({ where: { id: batchId }, data: { status: "failed" } })
      .catch(() => undefined);
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Failed to create query summaries" },
      { status: 500 },
    );
  }

  // ── STEP D4 — Bulk create order_status_logs ───────────────────────────────
  const statusLogData: Prisma.order_status_logsCreateManyInput[] =
    orderInterims.map((o) => ({
      orderId:     orderIdMap.get(o.obdNumber) ?? 0,
      fromStage:   null,
      toStage:     o.workflowStage,
      changedById: userId,
      note:        `Created via import batch ${batch.batchRef}`,
    }));

  try {
    await prisma.order_status_logs.createMany({ data: statusLogData });
  } catch (err) {
    await prisma.import_batches
      .update({ where: { id: batchId }, data: { status: "failed" } })
      .catch(() => undefined);
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Failed to create status logs" },
      { status: 500 },
    );
  }

  // ── STEP D5 — Bulk create import_enriched_line_items ─────────────────────
  // Best-effort enrichment: unrecognised SKUs are noted, never skipped.
  //
  // `skuId` is written NULL unconditionally (2026-07-19). It was a row-number
  // bookmark into the OLD sku_master; sweep 19h confirmed no live reader
  // remains, so nothing consults it. The column and its relation stay in the
  // schema for now — dropping them is bundled with the future
  // "retire old sku_master + rename v2" session.
  //
  // `lineWeight` and `note` both key off catalog RECOGNITION, which now comes
  // from sku_master_v2 by `material` instead of the old table. lineWeight has
  // never held a real mass — a recognised line stores literal 0 (there is no
  // grossWeightPerUnit column on either table), so this field is in practice a
  // "was this code recognised" flag. v2 recognises more codes (~73% vs ~57%),
  // so fewer lines are flagged Unknown — the intended improvement, and it makes
  // this agree with the preview gate, which already used v2.
  const enrichedData: Prisma.import_enriched_line_itemsCreateManyInput[] = [];
  for (const o of orderInterims) {
    for (const line of o.validLines) {
      const known = knownSkuSet.has(line.skuCodeRaw);
      enrichedData.push({
        rawLineItemId: line.id,
        skuId:         null,
        unitQty:       line.unitQty,
        volumeLine:    line.volumeLine,
        lineWeight:    known ? 0 : null,
        isTinting:     line.isTinting,
        note:          known ? null : "Unknown SKU — manual mapping required",
      });
      linesEnriched++;
    }
  }

  if (enrichedData.length > 0) {
    try {
      await prisma.import_enriched_line_items.createMany({ data: enrichedData });
    } catch (err) {
      await prisma.import_batches
        .update({ where: { id: batchId }, data: { status: "failed" } })
        .catch(() => undefined);
      return NextResponse.json(
        { error: err instanceof Error ? err.message : "Failed to enrich line items" },
        { status: 500 },
      );
    }
  }

  // ── STEP D6 — Update import_batches status ────────────────────────────────
  const allBatchRows = await prisma.import_raw_summary.findMany({
    where:  { batchId },
    select: { rowStatus: true },
  });
  const skippedObds = allBatchRows.filter((s) => s.rowStatus === "duplicate").length;
  const failedObds  = allBatchRows.filter((s) => s.rowStatus === "error").length;

  await prisma.import_batches
    .update({
      where: { id: batchId },
      data: {
        // Slice 6c: the challan check failed → the flag, so the withheld bills are seen.
        status:     finalBatchStatus(templateCatch.excludeAll),
        totalObds:  confirmedObdIds.length,
        skippedObds,
        failedObds,
      },
    })
    .catch(() => undefined);

  // ── Step 4B — Shadow upsertObd in dry-run mode (no behaviour change) ─────
  // Gated by IMPORT_SHADOW_MODE env var, default off. Outer try/catch ensures
  // shadow can never crash the confirm response. Duplicates were filtered
  // at preview (rowStatus="duplicate" excluded from rawSummaries) — shadow
  // covers only created/errored OBDs; the duplicate count is recorded in
  // metadata.batchDuplicatesSkipped for context.
  await runManualTemplateShadow({
    rawSummaries,
    confirmedObdNumbers,
    batchDuplicatesSkipped: skippedObds,
    batchId,
    batchRef:               batch.batchRef,
    userId,
  });

  // ── STEP F — Return ImportConfirmResponse ─────────────────────────────────
  const result: ImportConfirmResponse = {
    success:       true,
    batchId:       batch.id,
    batchRef:      batch.batchRef,
    ordersCreated,
    linesEnriched,
  };

  return NextResponse.json(result);
}

// ── MANUAL-SAP PREVIEW handler ────────────────────────────────────────────────
//
// Step 7 — first endpoint of the manual-SAP path. Pure read + classify.
// Operator uploads a SAP OBT export XLSX; this handler parses it, classifies
// each parsed OBD as new / patch / skipped / error against current DB state,
// and returns the per-OBD outcome list to the UI for review. NO live writes.
//
// Auth: handled by the action router (session + import_obd canImport).
// Feature flag: SAP_IMPORT_ENABLED must be the literal "true".

const MANUAL_SAP_MAX_BYTES = 10 * 1024 * 1024; // 10MB

async function handleManualSapPreview(_req: Request, _session: Session): Promise<NextResponse> {
  if (process.env.SAP_IMPORT_ENABLED !== "true") {
    return NextResponse.json(
      { ok: false, error: "SAP import path not enabled in this environment" },
      { status: 503 },
    );
  }

  const parsed = await parseManualSapForm(_req);
  if (parsed.kind === "error") return parsed.response;
  const { fileName, buffer, fallbackObdEmailDate } = parsed;

  let parseResult;
  try {
    parseResult = await parseSapFile(buffer, { fallbackObdEmailDate });
  } catch (err) {
    if (err instanceof FileParseError || err instanceof FileFormatError) {
      return NextResponse.json({ ok: false, error: err.message }, { status: 400 });
    }
    throw err;
  }

  const obdNumbers = parseResult.obds.map((o) => o.obdNumber);
  const shipToIds  = parseResult.obds
    .map((o) => o.shipToCustomerId)
    .filter((c): c is string => c !== null && c !== "");
  const skuCodes = Array.from(new Set(
    parseResult.obds.flatMap((o) => o.lines.map((l) => l.skuCodeRaw)).filter(Boolean),
  ));

  const [existingOrders, existingCustomers, existingSkus] = await Promise.all([
    obdNumbers.length > 0
      ? prisma.orders.findMany({
          where:  { obdNumber: { in: obdNumbers } },
          select: { obdNumber: true },
        })
      : Promise.resolve([] as { obdNumber: string }[]),
    shipToIds.length > 0
      ? prisma.delivery_point_master.findMany({
          where:  { customerCode: { in: shipToIds } },
          select: { customerCode: true },
        })
      : Promise.resolve([] as { customerCode: string }[]),
    // Coverage gate — sku_master_v2 by `material`, no isPrimary filter (see
    // STEP C above and 2026-07-19b §7).
    skuCodes.length > 0
      ? prisma.sku_master_v2.findMany({
          where:  { material: { in: skuCodes } },
          select: { material: true },
        })
      : Promise.resolve([] as { material: string }[]),
  ]);

  const existingObdSet  = new Set(existingOrders.map((o) => o.obdNumber));
  const existingCustSet = new Set(existingCustomers.map((c) => c.customerCode));
  const existingSkuSet  = new Set(existingSkus.map((s) => s.material));

  // Group warnings by delivery for per-OBD `issues[]` annotation.
  const warningsByObd = new Map<string, string[]>();
  for (const w of parseResult.warnings) {
    if (!w.delivery) continue;
    if (!warningsByObd.has(w.delivery)) warningsByObd.set(w.delivery, []);
    // Strip the trailing "Future: …" suffix on duplicate-sku-summed for compact display.
    const compact = w.message.replace(/\. Future:.*$/, "");
    warningsByObd.get(w.delivery)!.push(`${w.kind}: ${compact}`);
  }

  type PreviewObd = {
    obdNumber:    string;
    outcome:      "new" | "patch" | "skipped" | "error";
    lineCount:    number;
    totalUnitQty: number;
    issues:       string[];
  };

  const obdEntries: PreviewObd[] = [];

  // Created (non-skipped) OBDs.
  for (const o of parseResult.obds) {
    const issues: string[] = warningsByObd.get(o.obdNumber) ?? [];
    if (o.shipToCustomerId && !existingCustSet.has(o.shipToCustomerId)) {
      issues.push(`unknown customer code: ${o.shipToCustomerId}`);
    }
    if (!o.division || !resolveSmuFromDivision(o.division).smu) {
      issues.push(`unmapped SMU division: ${o.division ?? "(none)"}`);
    }
    for (const line of o.lines) {
      if (!existingSkuSet.has(line.skuCodeRaw)) {
        issues.push(`unknown SKU: ${line.skuCodeRaw}`);
      }
    }
    obdEntries.push({
      obdNumber:    o.obdNumber,
      outcome:      existingObdSet.has(o.obdNumber) ? "patch" : "new",
      lineCount:    o.lines.length,
      totalUnitQty: o.totalUnitQty ?? 0,
      issues,
    });
  }

  // Skipped OBDs (parser-level skip rules).
  for (const s of parseResult.skipped) {
    const issues = warningsByObd.get(s.delivery) ?? [];
    issues.unshift(`skip-reason: ${s.reason} (rows ${s.rowNumbers.join(",")})`);
    obdEntries.push({
      obdNumber:    s.delivery,
      outcome:      "skipped",
      lineCount:    0,
      totalUnitQty: 0,
      issues,
    });
  }

  const summary = {
    newOBDs:     obdEntries.filter((o) => o.outcome === "new").length,
    patchOBDs:   obdEntries.filter((o) => o.outcome === "patch").length,
    skippedOBDs: obdEntries.filter((o) => o.outcome === "skipped").length,
    errorOBDs:   obdEntries.filter((o) => o.outcome === "error").length,
  };

  return NextResponse.json({
    ok:        true,
    filename:  fileName,
    fileStats: parseResult.fileStats,
    summary,
    obds:      obdEntries,
    warnings:  parseResult.warnings,
  });
}

// ── MANUAL-SAP CONFIRM handler ────────────────────────────────────────────────
//
// Step 7 — second endpoint. Re-parses the uploaded file, calls upsertObd per
// OBD via the bulk-preloaded existing state, fires downstream effects, and
// writes one import_batches row tagged "[manual-sap]". Audit per-OBD lives
// in order_status_logs via lib/import-upsert/audit.ts.

async function handleManualSapConfirm(_req: Request, session: Session): Promise<NextResponse> {
  if (process.env.SAP_IMPORT_ENABLED !== "true") {
    return NextResponse.json(
      { ok: false, error: "SAP import path not enabled in this environment" },
      { status: 503 },
    );
  }

  const parsedForm = await parseManualSapForm(_req);
  if (parsedForm.kind === "error") return parsedForm.response;
  const { fileName, buffer, fallbackObdEmailDate, dateStr } = parsedForm;

  let parseResult;
  try {
    parseResult = await parseSapFile(buffer, { fallbackObdEmailDate });
  } catch (err) {
    if (err instanceof FileParseError || err instanceof FileFormatError) {
      return NextResponse.json({ ok: false, error: err.message }, { status: 400 });
    }
    throw err;
  }

  const userId = parseInt(session.user.id, 10);
  if (isNaN(userId)) {
    return NextResponse.json({ ok: false, error: "Invalid session user id" }, { status: 500 });
  }

  // Create batch row (P2002-safe via createBatchWithRetry).
  const batchRef = await generateBatchRef();
  const batch = await createBatchWithRetry({
    batchRef,
    importedBy:   { connect: { id: userId } },
    headerFile:   `[manual-sap] ${fileName} (obdEmailDate: ${dateStr})`,
    lineFile:     "",
    status:       "processing",
  });
  const batchId = batch.id;

  try {
    const obdNumbers = parseResult.obds.map((o) => o.obdNumber);

    // Bulk preload for upsertObd injection.
    const [shadowOrders, shadowSummaries, shadowCustomers] = await Promise.all([
      obdNumbers.length > 0
        ? prisma.orders.findMany({
            where: { obdNumber: { in: obdNumbers } },
            select: {
              id: true, obdNumber: true, customerId: true, shipToCustomerName: true,
              customerMissing: true, orderType: true, workflowStage: true, slotId: true,
              invoiceNo: true, invoiceDate: true, soNumber: true,
              obdEmailDate: true, orderDateTime: true, smu: true, sapStatus: true,
              materialType: true, natureOfTransaction: true, warehouse: true,
              totalUnitQty: true, grossWeight: true, volume: true,
            },
          })
        : Promise.resolve([] as Array<ExistingOrder & { obdNumber: string }>),
      obdNumbers.length > 0
        ? prisma.import_raw_summary.findMany({
            where:   { obdNumber: { in: obdNumbers } },
            orderBy: { id: "asc" },
            select:  { id: true, obdNumber: true, obdEmailTime: true, smuCode: true },
          })
        : Promise.resolve([] as Array<{ id: number; obdNumber: string; obdEmailTime: string | null; smuCode: string | null }>),
      prisma.delivery_point_master.findMany({
        where:  { customerCode: { in: parseResult.obds.map((o) => o.shipToCustomerId).filter((c): c is string => c !== null && c !== "") } },
        select: { id: true, customerCode: true },
      }),
    ]);

    const orderByObd = new Map<string, ExistingOrder>();
    for (const o of shadowOrders) {
      const { obdNumber, ...existing } = o;
      orderByObd.set(obdNumber, existing as ExistingOrder);
    }

    const summaryByObd = new Map<string, ExistingSummary>();
    for (const s of shadowSummaries) {
      if (!summaryByObd.has(s.obdNumber)) {
        summaryByObd.set(s.obdNumber, { id: s.id, obdEmailTime: s.obdEmailTime, smuCode: s.smuCode });
      }
    }

    const summaryIds = Array.from(summaryByObd.values()).map((s) => s.id);
    const shadowLines = summaryIds.length > 0
      ? await prisma.import_raw_line_items.findMany({
          where:  { rawSummaryId: { in: summaryIds } }, // no lineStatus filter — patch logic needs to see soft-removed
          select: {
            id: true, rawSummaryId: true, lineId: true, skuCodeRaw: true,
            unitQty: true, volumeLine: true, isTinting: true, lineStatus: true,
          },
        })
      : [];

    const linesBySummaryId = new Map<number, ExistingLine[]>();
    for (const l of shadowLines) {
      if (!linesBySummaryId.has(l.rawSummaryId)) linesBySummaryId.set(l.rawSummaryId, []);
      linesBySummaryId.get(l.rawSummaryId)!.push(l as ExistingLine);
    }

    const customerIdByCode = new Map(shadowCustomers.map((c) => [c.customerCode, c.id]));

    // Pack catalog for the SKU-grouped query-summary rebuild further down. ONE
    // read for the whole file — rebuildQuerySummaryForOrder runs per OBD in the
    // effect loop, so loading it in there would be a query per order (CORE §3).
    //
    // UNION of two sources on purpose: the file's own materials AND the
    // already-preloaded existing lines. The rebuild re-reads every ACTIVE line
    // for an OBD, which on a patched order includes lines this file never
    // mentioned; a material missing from the map would silently fall through to
    // the packSize fallback instead of using its catalog pack count.
    const rollupCatalog = await loadPackCatalog([
      ...parseResult.obds.flatMap((o) => o.lines.map((l) => l.skuCodeRaw)),
      ...shadowLines.map((l) => l.skuCodeRaw),
    ]);

    // Per-OBD upsert loop.
    const now = new Date();
    type Counter = { created: number; patched: number; unchanged: number; errored: number };
    const counters: Counter = { created: 0, patched: 0, unchanged: 0, errored: 0 };
    const errors: Array<{ obdNumber: string; message: string }> = [];

    type ResultEntry = { obdNumber: string; outcome: string; orderId: number | null; effects: import("@/lib/import-upsert").DownstreamEffect[] };
    const results: ResultEntry[] = [];

    for (const input of parseResult.obds) {
      const existingOrder   = orderByObd.get(input.obdNumber) ?? null;
      const existingSummary = summaryByObd.get(input.obdNumber) ?? null;
      const existingLines   = existingSummary
        ? (linesBySummaryId.get(existingSummary.id) ?? [])
        : [];
      const customerId      = input.shipToCustomerId
        ? (customerIdByCode.get(input.shipToCustomerId) ?? null)
        : null;

      const r = await upsertObd(
        input, "manual-sap", batchId, batchRef, userId, now,
        { dryRun: false, preloaded: { order: existingOrder, summary: existingSummary, lines: existingLines, customerId } },
      );

      counters[r.outcome] += 1;
      if (r.outcome === "errored" && r.errors.length > 0) {
        errors.push({ obdNumber: r.obdNumber, message: r.errors.join(" | ") });
      }
      results.push({ obdNumber: r.obdNumber, outcome: r.outcome, orderId: r.orderId, effects: r.effects });
    }

    // ── THE CHALLAN CATCH (2026-10-07, Challan orders slice 6) — BEFORE the effect
    // loop, whose `mail-order-enrichment` and `challan-create` effects are releases. It
    // covers created AND patched OBDs: a patch can fill a null soNumber
    // (lib/import-upsert/header.ts fillNull), so an OBD already on the floor can meet its
    // challan here — reconcileSo then applies the touched / not-touched rule. A bill whose
    // SO has NO link is in none of the sets below and runs exactly as before.
    const sapCatch = await catchChallanObds(
      results.filter((r) => r.outcome !== "errored").map((r) => r.obdNumber),
      userId,
    );
    const sapReleasable = (obd: string) => !sapCatch.excludeAll && !sapCatch.excludeObds.has(obd);

    // Reserve a challan-number range from the current DB max, once.
    const challanEffectCount = results.reduce(
      (acc, r) => acc + r.effects.filter((e) => e.type === "challan-create").length,
      0,
    );
    let nextChallanSeq = 1;
    if (challanEffectCount > 0) {
      const lastChallan = await prisma.delivery_challans.findFirst({
        orderBy: { id: "desc" },
        select: { challanNumber: true },
      });
      if (lastChallan?.challanNumber) {
        const parts   = lastChallan.challanNumber.split("-");
        const lastNum = parseInt(parts[parts.length - 1], 10);
        if (!isNaN(lastNum)) nextChallanSeq = lastNum + 1;
      }
    }
    const challanYear = new Date().getFullYear();
    const nextSeqClosure = (): number => nextChallanSeq++;

    // Effect dispatch — sequential, per OBD, every effect wrapped in try/catch.
    for (const r of results) {
      if (r.outcome === "errored") continue;
      for (const eff of r.effects) {
        try {
          switch (eff.type) {
            case "mail-order-enrichment":
              // Not for an SO with a live challan link (slice 6).
              if (sapCatch.excludeAll || sapCatch.excludeSos.has(eff.payload.soNumber as string)) break;
              await applyMailOrderEnrichment([eff.payload.soNumber as string]);
              break;
            case "challan-create":
              // D4 — no CHN for a caught OBD (slice 6).
              if (!sapReleasable(r.obdNumber)) break;
              await createChallanForOrder(eff.orderId, nextSeqClosure, challanYear);
              break;
            case "query-summary-rebuild":
              await rebuildQuerySummaryForOrder(
                eff.orderId,
                String(eff.payload.obdNumber ?? r.obdNumber),
                rollupCatalog,
              );
              break;
            case "customer-resolved":
              console.log("[manual-sap] customer-resolved effect", eff);
              break;
            case "order-type-mismatch":
              console.log("[manual-sap] order-type-mismatch effect", eff);
              break;
            default: {
              // TODO: implement when slot-recalc effect is emitted (currently buildEffects does not)
              console.log("[manual-sap] slot-recalc effect (no-op)", eff);
            }
          }
        } catch (effErr) {
          console.error("[manual-sap] effect failed", { type: eff.type, orderId: eff.orderId }, effErr);
        }
      }
    }

    // ── The no-mail-order fallback (2026-09-11) ──────────────────────────────
    // AFTER the effect loop, and keyed on obdNumber, because the loop cannot
    // reach these bills: buildEffects only emits `mail-order-enrichment` when
    // `soNumberChanged && finalSoNumber` (lib/import-upsert/effects.ts:51), so a
    // bill with no SO number never triggers an enrichment call at all. Running
    // the fallback over the whole batch's OBD numbers covers every outcome —
    // created, patched and unchanged alike — and skips anything enrichment has
    // already moved out of `pending_support`.
    //
    // 🔴 Telephonic tags FIRST (lib/billing/telephonic-apply.ts): a bill held
    // here has a non-null dispatchStatus and is invisible to the fallback. Same
    // OBD list, never throws.
    const manualSapFallbackObds = results
      .filter((r) => r.outcome !== "errored")
      .map((r) => r.obdNumber)
      .filter(sapReleasable); // slice 6 — never a caught / held / failed OBD
    await applySoTagHolds(manualSapFallbackObds, new Date());
    await applyNoMailOrderFallback(manualSapFallbackObds);

    // Update batch status.
    // - totalObds   = parser-skipped + (created + patched + unchanged + errored)
    // - skippedObds = parser-skipped only (unchanged is a no-op patch, not a skip)
    // - failedObds  = errored only
    await prisma.import_batches
      .update({
        where: { id: batchId },
        data: {
          // Slice 6c — see the manual-template site.
          status:      finalBatchStatus(sapCatch.excludeAll),
          totalObds:   parseResult.skipped.length + results.length,
          skippedObds: parseResult.skipped.length,
          failedObds:  counters.errored,
        },
      })
      .catch(() => undefined);

    return NextResponse.json({
      ok:       true,
      batchId,
      batchRef,
      summary:  counters,
      errors,
    });
  } catch (err) {
    await prisma.import_batches
      .update({ where: { id: batchId }, data: { status: "failed" } })
      .catch(() => undefined);
    return NextResponse.json(
      { ok: false, error: err instanceof Error ? err.message : "Manual-SAP confirm failed" },
      { status: 500 },
    );
  }
}

// ── Manual-SAP form parsing helper (shared by preview + confirm) ─────────────

type ParsedManualSapForm =
  | {
      kind:                 "ok";
      fileName:             string;
      buffer:               Buffer;
      fallbackObdEmailDate: Date;
      dateStr:              string;
    }
  | { kind: "error"; response: NextResponse };

async function parseManualSapForm(req: Request): Promise<ParsedManualSapForm> {
  let formData: FormData;
  try {
    formData = await req.formData();
  } catch {
    return { kind: "error", response: NextResponse.json(
      { ok: false, error: "Failed to parse multipart form data" }, { status: 400 },
    )};
  }

  const fileEntry = formData.get("file");
  if (!(fileEntry instanceof File)) {
    return { kind: "error", response: NextResponse.json(
      { ok: false, error: "file is required" }, { status: 400 },
    )};
  }
  if (fileEntry.size > MANUAL_SAP_MAX_BYTES) {
    return { kind: "error", response: NextResponse.json(
      { ok: false, error: "File too large (max 10MB)" }, { status: 400 },
    )};
  }
  if (!fileEntry.name.toLowerCase().endsWith(".xlsx")) {
    return { kind: "error", response: NextResponse.json(
      { ok: false, error: "Only .xlsx files accepted" }, { status: 400 },
    )};
  }

  const dateStr = formData.get("obdEmailDate");
  if (typeof dateStr !== "string" || dateStr.trim() === "") {
    return { kind: "error", response: NextResponse.json(
      { ok: false, error: "obdEmailDate is required" }, { status: 400 },
    )};
  }
  const fallbackObdEmailDate = new Date(dateStr.trim());
  if (isNaN(fallbackObdEmailDate.getTime())) {
    return { kind: "error", response: NextResponse.json(
      { ok: false, error: "obdEmailDate is not a valid date" }, { status: 400 },
    )};
  }

  const buffer = Buffer.from(await fileEntry.arrayBuffer());

  return {
    kind: "ok",
    fileName: fileEntry.name,
    buffer,
    fallbackObdEmailDate,
    dateStr: dateStr.trim(),
  };
}

// ── SAP PASTE (clipboard) import ──────────────────────────────────────────────
//
// The third manual source: the operator copies SAP's on-screen OBD list and
// pastes the raw text — no file. lib/sap-paste/ turns it into the SAME
// ParseResult the .xlsx path produces (proven line-for-line against the
// 12.09.2026 fixture by scripts/_compare-paste-vs-xlsx.ts), so everything after
// parsing is the manual-SAP flow.
//
// 🔴 THE .XLSX HANDLERS ABOVE ARE DELIBERATELY NOT SHARED OR EDITED. The two
// handlers below are copies of handleManualSapPreview / handleManualSapConfirm
// with the differences called out inline. If you change the effect dispatch,
// the fallback, or the batch accounting in one, change it in the other.
//
// ⚠ SOURCE STAYS "manual-sap". The paste is the same SAP report, so it must
// carry the same line authority (LINE_AUTHORITY, lib/import-upsert/types.ts).
// A paste batch is told apart only by its headerFile marker `[sap-paste] …`;
// the per-OBD audit notes read "via manual-sap batch BATCH-…".
//
// ⚠ THE OBD PASTE (2026-10-15) RIDES THESE SAME TWO ACTIONS with `obd: true` in
// the body — same session gate, same SAP_IMPORT_ENABLED gate, same import_obd
// permission, same "manual-sap" source, by construction rather than by copy.
// It differs in exactly four places, each marked "OBD MODE": rule D.1b is off
// (any shipping point is kept), the VL06G values are off (acceptVl06g, 2026-12-12), the headerFile marker is `[obd-paste] …`, and
// upsertObd gets markObdImport (orders.isObdImport = true, sticky).

/** Characters, not bytes. A full day is ~370 KB; Vercel refuses a 4.5 MB body
 *  with a NON-JSON 413, so refuse well before it with one the client can read. */
const SAP_PASTE_MAX_CHARS = 4_000_000;

/**
 * The names the operator can actually fix: codes missing from
 * delivery_point_master, ONE entry per customer code however many OBDs or name
 * fields carried it. "no-match" entries are deliberately NOT returned — they
 * are the master disagreeing with SAP (e.g. counter code 899199), not a gap the
 * operator can close, and they already appear in the preview's per-OBD issues.
 */
function unresolvedPasteCustomers(kept: KeptName[]): PasteUnresolvedCustomer[] {
  const byCode = new Map<string, string>();
  for (const k of kept) {
    if (k.reason !== "not-in-master") continue;
    if (!byCode.has(k.code)) byCode.set(k.code, k.text);
  }
  return Array.from(byCode.entries()).map(([code, text]) => ({ code, text }));
}

type ParsedSapPasteBody =
  | { kind: "ok"; block: string; fallbackObdEmailDate: Date; dateStr: string; obdMode: boolean }
  | { kind: "error"; response: NextResponse };

async function parseSapPasteBody(req: Request): Promise<ParsedSapPasteBody> {
  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return { kind: "error", response: NextResponse.json(
      { ok: false, error: "Request body must be JSON" }, { status: 400 },
    )};
  }
  const b = (body && typeof body === "object" ? body : {}) as Record<string, unknown>;

  if (typeof b.block !== "string" || b.block.trim() === "") {
    return { kind: "error", response: NextResponse.json(
      { ok: false, error: "Paste the SAP list first — nothing was received" }, { status: 400 },
    )};
  }
  if (b.block.length > SAP_PASTE_MAX_CHARS) {
    return { kind: "error", response: NextResponse.json(
      { ok: false, error: "This paste is too large to import in one go. Split it, or import the day from the .xlsx file." },
      { status: 413 },
    )};
  }

  // Validated exactly as parseManualSapForm does.
  const dateStr = b.obdEmailDate;
  if (typeof dateStr !== "string" || dateStr.trim() === "") {
    return { kind: "error", response: NextResponse.json(
      { ok: false, error: "obdEmailDate is required" }, { status: 400 },
    )};
  }
  const fallbackObdEmailDate = new Date(dateStr.trim());
  if (isNaN(fallbackObdEmailDate.getTime())) {
    return { kind: "error", response: NextResponse.json(
      { ok: false, error: "obdEmailDate is not a valid date" }, { status: 400 },
    )};
  }

  // OBD MODE — only a literal `true` turns it on; anything else is a normal paste.
  return { kind: "ok", block: b.block, fallbackObdEmailDate, dateStr: dateStr.trim(), obdMode: b.obd === true };
}

// ── SAP PASTE PREVIEW handler ─────────────────────────────────────────────────

async function handleSapPastePreview(req: Request, _session: Session): Promise<NextResponse> {
  if (process.env.SAP_IMPORT_ENABLED !== "true") {
    return NextResponse.json(
      { ok: false, error: "SAP import path not enabled in this environment" },
      { status: 503 },
    );
  }

  const parsed = await parseSapPasteBody(req);
  if (parsed.kind === "error") return parsed.response;
  const { block, fallbackObdEmailDate, obdMode } = parsed;

  // DIFFERENCE vs .xlsx: a bad paste does not throw — it comes back blocked,
  // with EVERY unreadable line, and nothing is previewed.
  // OBD MODE: rule D.1b off — no bill is skipped for its shipping point — and VL06G values off.
  const pasteResult = await parseSapPaste(block, { fallbackObdEmailDate, skipForeignShippingPoint: !obdMode, acceptVl06g: !obdMode });
  if (pasteResult.kind === "blocked") {
    return NextResponse.json(
      { ok: false, error: pasteResult.error, errors: pasteResult.errors },
      { status: 400 },
    );
  }
  const parseResult = pasteResult.result;

  const obdNumbers = parseResult.obds.map((o) => o.obdNumber);
  const shipToIds  = parseResult.obds
    .map((o) => o.shipToCustomerId)
    .filter((c): c is string => c !== null && c !== "");
  const skuCodes = Array.from(new Set(
    parseResult.obds.flatMap((o) => o.lines.map((l) => l.skuCodeRaw)).filter(Boolean),
  ));

  const [existingOrders, existingCustomers, existingSkus] = await Promise.all([
    obdNumbers.length > 0
      ? prisma.orders.findMany({
          where:  { obdNumber: { in: obdNumbers } },
          select: { obdNumber: true },
        })
      : Promise.resolve([] as { obdNumber: string }[]),
    shipToIds.length > 0
      ? prisma.delivery_point_master.findMany({
          where:  { customerCode: { in: shipToIds } },
          select: { customerCode: true },
        })
      : Promise.resolve([] as { customerCode: string }[]),
    skuCodes.length > 0
      ? prisma.sku_master_v2.findMany({
          where:  { material: { in: skuCodes } },
          select: { material: true },
        })
      : Promise.resolve([] as { material: string }[]),
  ]);

  const existingObdSet  = new Set(existingOrders.map((o) => o.obdNumber));
  const existingCustSet = new Set(existingCustomers.map((c) => c.customerCode));
  const existingSkuSet  = new Set(existingSkus.map((s) => s.material));

  // DIFFERENCE vs .xlsx: repair the screen-shortened names on the OBDs that
  // would be NEW, and surface every name it could not repair before confirm.
  const newObdNumbers = new Set(obdNumbers.filter((n) => !existingObdSet.has(n)));
  const names = await resolvePasteCustomerNames(parseResult.obds, newObdNumbers);
  const nameIssuesByObd = new Map<string, string[]>();
  for (const k of names.kept) {
    const which = k.field === "billToCustomerName" ? "bill-to" : "ship-to";
    const why   = k.reason === "not-in-master"
      ? `code ${k.code} is not in the customer master`
      : `the customer master's name for ${k.code} does not start with it`;
    if (!nameIssuesByObd.has(k.obdNumber)) nameIssuesByObd.set(k.obdNumber, []);
    nameIssuesByObd.get(k.obdNumber)!.push(
      `${which} name may be cut short by SAP's screen — ${why}; kept as pasted: "${k.text}"`,
    );
  }

  const warningsByObd = new Map<string, string[]>();
  for (const w of parseResult.warnings) {
    if (!w.delivery) continue;
    if (!warningsByObd.has(w.delivery)) warningsByObd.set(w.delivery, []);
    const compact = w.message.replace(/\. Future:.*$/, "");
    warningsByObd.get(w.delivery)!.push(`${w.kind}: ${compact}`);
  }

  type PreviewObd = {
    obdNumber:    string;
    outcome:      "new" | "patch" | "skipped" | "error";
    lineCount:    number;
    totalUnitQty: number;
    issues:       string[];
  };

  const obdEntries: PreviewObd[] = [];

  for (const o of parseResult.obds) {
    const issues: string[] = [
      ...(warningsByObd.get(o.obdNumber) ?? []),
      ...(nameIssuesByObd.get(o.obdNumber) ?? []),
    ];
    if (o.shipToCustomerId && !existingCustSet.has(o.shipToCustomerId)) {
      issues.push(`unknown customer code: ${o.shipToCustomerId}`);
    }
    if (!o.division || !resolveSmuFromDivision(o.division).smu) {
      issues.push(`unmapped SMU division: ${o.division ?? "(none)"}`);
    }
    for (const line of o.lines) {
      if (!existingSkuSet.has(line.skuCodeRaw)) {
        issues.push(`unknown SKU: ${line.skuCodeRaw}`);
      }
    }
    obdEntries.push({
      obdNumber:    o.obdNumber,
      outcome:      existingObdSet.has(o.obdNumber) ? "patch" : "new",
      lineCount:    o.lines.length,
      totalUnitQty: o.totalUnitQty ?? 0,
      issues,
    });
  }

  for (const s of parseResult.skipped) {
    const issues = warningsByObd.get(s.delivery) ?? [];
    issues.unshift(`skip-reason: ${s.reason} (rows ${s.rowNumbers.join(",")})`);
    obdEntries.push({
      obdNumber:    s.delivery,
      outcome:      "skipped",
      lineCount:    0,
      totalUnitQty: 0,
      issues,
    });
  }

  const summary = {
    newOBDs:     obdEntries.filter((o) => o.outcome === "new").length,
    patchOBDs:   obdEntries.filter((o) => o.outcome === "patch").length,
    skippedOBDs: obdEntries.filter((o) => o.outcome === "skipped").length,
    errorOBDs:   obdEntries.filter((o) => o.outcome === "error").length,
  };

  return NextResponse.json({
    ok:        true,
    // DIFFERENCE vs .xlsx: there is no file, so the label says what it was.
    filename:  `${obdMode ? "ODB paste" : "Clipboard paste"} (${parseResult.fileStats.totalRows} rows)`,
    fileStats: parseResult.fileStats,
    summary,
    obds:      obdEntries,
    warnings:  parseResult.warnings,
    unresolvedCustomers: unresolvedPasteCustomers(names.kept),
  });
}

// ── SAP PASTE CONFIRM handler ─────────────────────────────────────────────────
//
// A copy of handleManualSapConfirm with exactly three differences, each marked:
//   1. the headerFile marker
//   2. resolvePasteCustomerNames, between the preload and the upsert loop
//   3. (none to upsertObd — the source value is "manual-sap", unchanged)

async function handleSapPasteConfirm(req: Request, session: Session): Promise<NextResponse> {
  if (process.env.SAP_IMPORT_ENABLED !== "true") {
    return NextResponse.json(
      { ok: false, error: "SAP import path not enabled in this environment" },
      { status: 503 },
    );
  }

  const parsedBody = await parseSapPasteBody(req);
  if (parsedBody.kind === "error") return parsedBody.response;
  const { block, fallbackObdEmailDate, dateStr, obdMode } = parsedBody;

  // Re-parsed here — the server is the only parsing authority; the preview's
  // result is never trusted for a write.
  // OBD MODE: rule D.1b off and VL06G values off, exactly as in the preview.
  const pasteResult = await parseSapPaste(block, { fallbackObdEmailDate, skipForeignShippingPoint: !obdMode, acceptVl06g: !obdMode });
  if (pasteResult.kind === "blocked") {
    return NextResponse.json(
      { ok: false, error: pasteResult.error, errors: pasteResult.errors },
      { status: 400 },
    );
  }
  const parseResult = pasteResult.result;

  const userId = parseInt(session.user.id, 10);
  if (isNaN(userId)) {
    return NextResponse.json({ ok: false, error: "Invalid session user id" }, { status: 500 });
  }

  // DIFFERENCE 1 — the marker. import_batches has no source column; this prefix
  // is how a paste batch is told apart later (`headerFile LIKE '[sap-paste]%'`).
  // OBD MODE: `[obd-paste]` instead (`headerFile LIKE '[obd-paste]%'`).
  const batchRef = await generateBatchRef();
  const batch = await createBatchWithRetry({
    batchRef,
    importedBy:   { connect: { id: userId } },
    headerFile:   `${obdMode ? "[obd-paste]" : "[sap-paste]"} clipboard ${parseResult.fileStats.totalRows} rows (obdEmailDate: ${dateStr})`,
    lineFile:     "",
    status:       "processing",
  });
  const batchId = batch.id;

  try {
    const obdNumbers = parseResult.obds.map((o) => o.obdNumber);

    // Bulk preload for upsertObd injection.
    const [shadowOrders, shadowSummaries, shadowCustomers] = await Promise.all([
      obdNumbers.length > 0
        ? prisma.orders.findMany({
            where: { obdNumber: { in: obdNumbers } },
            select: {
              id: true, obdNumber: true, customerId: true, shipToCustomerName: true,
              customerMissing: true, orderType: true, workflowStage: true, slotId: true,
              invoiceNo: true, invoiceDate: true, soNumber: true,
              obdEmailDate: true, orderDateTime: true, smu: true, sapStatus: true,
              materialType: true, natureOfTransaction: true, warehouse: true,
              totalUnitQty: true, grossWeight: true, volume: true,
            },
          })
        : Promise.resolve([] as Array<ExistingOrder & { obdNumber: string }>),
      obdNumbers.length > 0
        ? prisma.import_raw_summary.findMany({
            where:   { obdNumber: { in: obdNumbers } },
            orderBy: { id: "asc" },
            select:  { id: true, obdNumber: true, obdEmailTime: true, smuCode: true },
          })
        : Promise.resolve([] as Array<{ id: number; obdNumber: string; obdEmailTime: string | null; smuCode: string | null }>),
      prisma.delivery_point_master.findMany({
        where:  { customerCode: { in: parseResult.obds.map((o) => o.shipToCustomerId).filter((c): c is string => c !== null && c !== "") } },
        select: { id: true, customerCode: true },
      }),
    ]);

    const orderByObd = new Map<string, ExistingOrder>();
    for (const o of shadowOrders) {
      const { obdNumber, ...existing } = o;
      orderByObd.set(obdNumber, existing as ExistingOrder);
    }

    const summaryByObd = new Map<string, ExistingSummary>();
    for (const s of shadowSummaries) {
      if (!summaryByObd.has(s.obdNumber)) {
        summaryByObd.set(s.obdNumber, { id: s.id, obdEmailTime: s.obdEmailTime, smuCode: s.smuCode });
      }
    }

    const summaryIds = Array.from(summaryByObd.values()).map((s) => s.id);
    const shadowLines = summaryIds.length > 0
      ? await prisma.import_raw_line_items.findMany({
          where:  { rawSummaryId: { in: summaryIds } }, // no lineStatus filter — patch logic needs to see soft-removed
          select: {
            id: true, rawSummaryId: true, lineId: true, skuCodeRaw: true,
            unitQty: true, volumeLine: true, isTinting: true, lineStatus: true,
          },
        })
      : [];

    const linesBySummaryId = new Map<number, ExistingLine[]>();
    for (const l of shadowLines) {
      if (!linesBySummaryId.has(l.rawSummaryId)) linesBySummaryId.set(l.rawSummaryId, []);
      linesBySummaryId.get(l.rawSummaryId)!.push(l as ExistingLine);
    }

    const customerIdByCode = new Map(shadowCustomers.map((c) => [c.customerCode, c.id]));

    const rollupCatalog = await loadPackCatalog([
      ...parseResult.obds.flatMap((o) => o.lines.map((l) => l.skuCodeRaw)),
      ...shadowLines.map((l) => l.skuCodeRaw),
    ]);

    // DIFFERENCE 2 — repair screen-shortened customer names, CREATE PATH ONLY.
    // Scoped to OBDs with no order: on the patch path header.ts:74 only fills a
    // NULL ship-to name and bill-to is never patched, so nothing there can store
    // a shortened name. A create that loses a P2002 race and falls back to
    // patchPath (lib/import-upsert.ts:197-205) carries harmless repaired names.
    const createObdNumbers = new Set(obdNumbers.filter((n) => !orderByObd.has(n)));
    const names = await resolvePasteCustomerNames(parseResult.obds, createObdNumbers);
    if (names.kept.length > 0 || names.repaired > 0) {
      console.log(`[sap-paste] names: repaired=${names.repaired} kept=${names.kept.length}`, batchRef);
    }

    // Per-OBD upsert loop.
    const now = new Date();
    type Counter = { created: number; patched: number; unchanged: number; errored: number };
    const counters: Counter = { created: 0, patched: 0, unchanged: 0, errored: 0 };
    const errors: Array<{ obdNumber: string; message: string }> = [];

    type ResultEntry = { obdNumber: string; outcome: string; orderId: number | null; effects: import("@/lib/import-upsert").DownstreamEffect[] };
    const results: ResultEntry[] = [];

    for (const input of names.obds) {
      const existingOrder   = orderByObd.get(input.obdNumber) ?? null;
      const existingSummary = summaryByObd.get(input.obdNumber) ?? null;
      const existingLines   = existingSummary
        ? (linesBySummaryId.get(existingSummary.id) ?? [])
        : [];
      const customerId      = input.shipToCustomerId
        ? (customerIdByCode.get(input.shipToCustomerId) ?? null)
        : null;

      // Source is "manual-sap" ON PURPOSE — same report, same line authority.
      // OBD MODE: markObdImport tags the bill (create AND patch/unchanged).
      const r = await upsertObd(
        input, "manual-sap", batchId, batchRef, userId, now,
        { dryRun: false, preloaded: { order: existingOrder, summary: existingSummary, lines: existingLines, customerId }, markObdImport: obdMode },
      );

      counters[r.outcome] += 1;
      if (r.outcome === "errored" && r.errors.length > 0) {
        errors.push({ obdNumber: r.obdNumber, message: r.errors.join(" | ") });
      }
      results.push({ obdNumber: r.obdNumber, outcome: r.outcome, orderId: r.orderId, effects: r.effects });
    }

    // ── THE CHALLAN CATCH (2026-10-07, Challan orders slice 6) — BEFORE the effect
    // loop, whose `mail-order-enrichment` and `challan-create` effects are releases. It
    // covers created AND patched OBDs: a patch can fill a null soNumber
    // (lib/import-upsert/header.ts fillNull), so an OBD already on the floor can meet its
    // challan here — reconcileSo then applies the touched / not-touched rule. A bill whose
    // SO has NO link is in none of the sets below and runs exactly as before.
    const sapCatch = await catchChallanObds(
      results.filter((r) => r.outcome !== "errored").map((r) => r.obdNumber),
      userId,
    );
    const sapReleasable = (obd: string) => !sapCatch.excludeAll && !sapCatch.excludeObds.has(obd);

    // Reserve a challan-number range from the current DB max, once.
    const challanEffectCount = results.reduce(
      (acc, r) => acc + r.effects.filter((e) => e.type === "challan-create").length,
      0,
    );
    let nextChallanSeq = 1;
    if (challanEffectCount > 0) {
      const lastChallan = await prisma.delivery_challans.findFirst({
        orderBy: { id: "desc" },
        select: { challanNumber: true },
      });
      if (lastChallan?.challanNumber) {
        const parts   = lastChallan.challanNumber.split("-");
        const lastNum = parseInt(parts[parts.length - 1], 10);
        if (!isNaN(lastNum)) nextChallanSeq = lastNum + 1;
      }
    }
    const challanYear = new Date().getFullYear();
    const nextSeqClosure = (): number => nextChallanSeq++;

    // Effect dispatch — sequential, per OBD, every effect wrapped in try/catch.
    for (const r of results) {
      if (r.outcome === "errored") continue;
      for (const eff of r.effects) {
        try {
          switch (eff.type) {
            case "mail-order-enrichment":
              // Not for an SO with a live challan link (slice 6).
              if (sapCatch.excludeAll || sapCatch.excludeSos.has(eff.payload.soNumber as string)) break;
              await applyMailOrderEnrichment([eff.payload.soNumber as string]);
              break;
            case "challan-create":
              // D4 — no CHN for a caught OBD (slice 6).
              if (!sapReleasable(r.obdNumber)) break;
              await createChallanForOrder(eff.orderId, nextSeqClosure, challanYear);
              break;
            case "query-summary-rebuild":
              await rebuildQuerySummaryForOrder(
                eff.orderId,
                String(eff.payload.obdNumber ?? r.obdNumber),
                rollupCatalog,
              );
              break;
            case "customer-resolved":
              console.log("[sap-paste] customer-resolved effect", eff);
              break;
            case "order-type-mismatch":
              console.log("[sap-paste] order-type-mismatch effect", eff);
              break;
            default: {
              console.log("[sap-paste] slot-recalc effect (no-op)", eff);
            }
          }
        } catch (effErr) {
          console.error("[sap-paste] effect failed", { type: eff.type, orderId: eff.orderId }, effErr);
        }
      }
    }

    // The no-mail-order fallback — identical to the .xlsx confirm (see there),
    // Telephonic tags first.
    const pasteFallbackObds = results
      .filter((r) => r.outcome !== "errored")
      .map((r) => r.obdNumber)
      .filter(sapReleasable); // slice 6 — never a caught / held / failed OBD
    await applySoTagHolds(pasteFallbackObds, new Date());
    await applyNoMailOrderFallback(pasteFallbackObds);

    await prisma.import_batches
      .update({
        where: { id: batchId },
        data: {
          // Slice 6c — see the manual-template site.
          status:      finalBatchStatus(sapCatch.excludeAll),
          totalObds:   parseResult.skipped.length + results.length,
          skippedObds: parseResult.skipped.length,
          failedObds:  counters.errored,
        },
      })
      .catch(() => undefined);

    return NextResponse.json({
      ok:       true,
      batchId,
      batchRef,
      summary:  counters,
      errors,
      unresolvedCustomers: unresolvedPasteCustomers(names.kept),
    });
  } catch (err) {
    await prisma.import_batches
      .update({ where: { id: batchId }, data: { status: "failed" } })
      .catch(() => undefined);
    return NextResponse.json(
      { ok: false, error: err instanceof Error ? err.message : "SAP paste confirm failed" },
      { status: 500 },
    );
  }
}

// ── HMAC verification ─────────────────────────────────────────────────────────

function verifyHmacSignature(req: Request): boolean {
  const secret = process.env.IMPORT_HMAC_SECRET;
  if (!secret) return false;

  const keyId = req.headers.get("x-import-key-id");
  const sig   = req.headers.get("x-import-signature");

  if (keyId !== "auto-import-v1") return false;
  if (!sig) return false;

  const expectedSig = createHmac("sha256", secret)
    .update("auto-import-v1")
    .digest("hex");

  try {
    const expectedBuf = Buffer.from(expectedSig, "utf8");
    const actualBuf   = Buffer.from(sig,          "utf8");
    if (expectedBuf.length !== actualBuf.length) return false;
    return timingSafeEqual(expectedBuf, actualBuf);
  } catch {
    return false;
  }
}

// ── HMAC verification — v2 (auto-import-json-v1) ─────────────────────────────

function verifyHmacSignatureV2(req: Request): boolean {
  const secret = process.env.IMPORT_HMAC_SECRET_JSON;
  if (!secret) return false;

  const keyId = req.headers.get("x-import-key-id");
  const sig   = req.headers.get("x-import-signature");

  if (keyId !== "auto-import-json-v1") return false;
  if (!sig) return false;

  const expectedSig = createHmac("sha256", secret)
    .update("auto-import-json-v1")
    .digest("hex");

  try {
    const expectedBuf = Buffer.from(expectedSig, "utf8");
    const actualBuf   = Buffer.from(sig,          "utf8");
    if (expectedBuf.length !== actualBuf.length) return false;
    return timingSafeEqual(expectedBuf, actualBuf);
  } catch {
    return false;
  }
}

// ── Shadow-mode runner (Step 4B — manual-template confirm only) ─────────────
//
// Runs upsertObd in dryRun=true mode for every OBD just confirmed via the
// manual-template handler, comparing what handleConfirm actually wrote vs
// what upsertObd would have written. Output goes to import_shadow_log with
// source = "manual-template".
//
// Gated by IMPORT_SHADOW_MODE env var (same flag as Step 4A — one flip
// enables both shadow paths). Default-OFF: only runs when the env var is
// the literal string "true". Outer try/catch ensures this can never affect
// the confirm response.
//
// Differences from Step 4A:
// - Duplicates are filtered at preview (rowStatus="duplicate" excluded from
//   `rawSummaries` at line 671). Shadow only iterates OBDs that confirm
//   actually attempted to write — created or errored. Skipped is impossible.
//   `metadata.batchDuplicatesSkipped` records the preview-time duplicate
//   count for context.
// - `existingOrder` will reflect the row that confirm just wrote (created
//   moments ago). upsertObd's dryRun will therefore take the patch path
//   and report `unchanged` (success — confirm wrote what upsertObd would
//   have written) or `patched` (divergence — investigate). Per-field
//   divergence detail is recorded in `metadata.noteworthy`.
async function runManualTemplateShadow(args: {
  rawSummaries:        Array<{
    id:                  number;
    obdNumber:           string;
    sapStatus:           string | null;
    smu:                 string | null;
    smuCode:             string | null;
    materialType:        string | null;
    natureOfTransaction: string | null;
    warehouse:           string | null;
    obdEmailDate:        Date | null;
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
    rowStatus:           string;
    rawLineItems:        Array<{
      id:         number;
      obdNumber:  string;
      lineId:     number;
      skuCodeRaw: string;
      unitQty:    number;
      volumeLine: number | null;
      isTinting:  boolean;
      article:    number | null;
      articleTag: string | null;
      rowStatus:  string;
    }>;
  }>;
  confirmedObdNumbers:    string[];
  batchDuplicatesSkipped: number;
  batchId:                number;
  batchRef:               string;
  userId:                 number;
}): Promise<void> {
  if (process.env.IMPORT_SHADOW_MODE !== "true") return;

  try {
    const { rawSummaries, confirmedObdNumbers, batchDuplicatesSkipped,
            batchId, batchRef, userId } = args;

    const obdNumbers = rawSummaries.map((s) => s.obdNumber);
    if (obdNumbers.length === 0) return;

    // Bulk preload (3 reads). The orders rows we just created live in DB now;
    // upsertObd will see them and route to the patch path under dryRun.
    const [shadowOrders, shadowFullLines, shadowCustomers] = await Promise.all([
      prisma.orders.findMany({
        where: { obdNumber: { in: obdNumbers } },
        select: {
          id: true, obdNumber: true, customerId: true, shipToCustomerName: true,
          customerMissing: true, orderType: true, workflowStage: true, slotId: true,
          invoiceNo: true, invoiceDate: true, soNumber: true,
          obdEmailDate: true, orderDateTime: true, smu: true, sapStatus: true,
          materialType: true, natureOfTransaction: true, warehouse: true,
          totalUnitQty: true, grossWeight: true, volume: true,
        },
      }),
      // Re-fetch raw_line_items with full ExistingLine shape (the in-scope
      // include from handleConfirm has a narrower select). NO lineStatus
      // filter — shadow needs to see soft-removed too.
      prisma.import_raw_line_items.findMany({
        where: { rawSummaryId: { in: rawSummaries.map((s) => s.id) } },
        select: {
          id: true, rawSummaryId: true, lineId: true, skuCodeRaw: true,
          unitQty: true, volumeLine: true, isTinting: true, lineStatus: true,
        },
      }),
      prisma.delivery_point_master.findMany({
        where:  { customerCode: { in: rawSummaries.map((s) => s.shipToCustomerId).filter((c): c is string => c !== null) } },
        select: { id: true, customerCode: true },
      }),
    ]);

    const orderByObd = new Map<string, ExistingOrder>();
    for (const o of shadowOrders) {
      const { obdNumber, ...existing } = o;
      orderByObd.set(obdNumber, existing as ExistingOrder);
    }

    const linesBySummaryId = new Map<number, ExistingLine[]>();
    for (const l of shadowFullLines) {
      if (!linesBySummaryId.has(l.rawSummaryId)) linesBySummaryId.set(l.rawSummaryId, []);
      linesBySummaryId.get(l.rawSummaryId)!.push(l as ExistingLine);
    }

    const customerIdByCode = new Map(shadowCustomers.map((c) => [c.customerCode, c.id]));
    const confirmedSet     = new Set(confirmedObdNumbers);
    const now              = new Date();

    for (const summary of rawSummaries) {
      const obdNumber = summary.obdNumber;

      let actualOutcome: "created" | "errored";
      if (confirmedSet.has(obdNumber)) actualOutcome = "created";
      else if (summary.rowStatus === "error") actualOutcome = "errored";
      else continue; // unrecognised — defensive skip (duplicates already filtered upstream)

      try {
        const input = summaryToObdInput(summary);
        const existingOrder   = orderByObd.get(obdNumber) ?? null;
        const existingSummary: ExistingSummary = {
          id:           summary.id,
          obdEmailTime: summary.obdEmailTime,
          smuCode:      summary.smuCode,
        };
        const existingLines = linesBySummaryId.get(summary.id) ?? [];
        const customerId    = input.shipToCustomerId
          ? (customerIdByCode.get(input.shipToCustomerId) ?? null)
          : null;

        const result = await upsertObd(
          input, "manual-template", batchId, batchRef, userId, now,
          { dryRun: true, preloaded: { order: existingOrder, summary: existingSummary, lines: existingLines, customerId } },
        );

        const divisionResolved = resolveSmuFromDivision(summary.smuCode);
        const noteworthy: string[] = [];

        // Per-adjustment 2: list each diverged field in noteworthy when shadow
        // would patch. Header field divergences carry actual=oldValue and
        // shadow=newValue. Line-level divergences reuse the audit-formatted
        // detail (minus the [type] prefix).
        if (result.outcome === "patched") {
          for (const change of result.applied) {
            if (change.type === "header_patched" || change.type === "header_overwritten") {
              noteworthy.push(`divergence: ${change.field} actual=${fmtForNoteworthy(change.oldValue)} shadow=${fmtForNoteworthy(change.newValue)}`);
            } else {
              const detail = change.note.replace(/^\[[^\]]+\] /, "");
              noteworthy.push(`divergence: ${detail}`);
            }
          }
        }

        if (summary.smu && divisionResolved.smu && summary.smu !== divisionResolved.smu) {
          noteworthy.push("smu_mismatch_file_vs_map");
        }
        if (!summary.smuCode || !divisionResolved.smu) {
          noteworthy.push("division_unmapped");
        }
        if (result.errors.length > 0) noteworthy.push("shadow_errors_present");

        const decision = {
          actualHeader: existingOrder,
          actualLines:  existingLines,
          incomingHeader: {
            obdNumber:           input.obdNumber,
            division:            input.division,
            sapStatus:           input.sapStatus,
            materialType:        input.materialType,
            natureOfTransaction: input.natureOfTransaction,
            warehouse:           input.warehouse,
            obdEmailDate:        input.obdEmailDate,
            obdEmailTime:        input.obdEmailTime,
            totalUnitQty:        input.totalUnitQty,
            grossWeight:         input.grossWeight,
            volume:              input.volume,
            billToCustomerId:    input.billToCustomerId,
            billToCustomerName:  input.billToCustomerName,
            shipToCustomerId:    input.shipToCustomerId,
            shipToCustomerName:  input.shipToCustomerName,
            invoiceNo:           input.invoiceNo,
            invoiceDate:         input.invoiceDate,
            soNumber:            input.soNumber,
          },
          incomingLines:        input.lines,
          shadowAppliedChanges: result.applied,
          shadowEffects:        result.effects,
          metadata: {
            smuFromFile:            summary.smu,
            smuFromMap:             divisionResolved.smu,
            batchDuplicatesSkipped,
            noteworthy,
          },
        };

        await prisma.import_shadow_log.create({
          data: {
            batchId,
            obdNumber,
            source:        "manual-template",
            actualOutcome,
            shadowOutcome: result.outcome,
            decision:      decision as unknown as Prisma.InputJsonValue,
            errors:        result.errors.length > 0 ? result.errors.join(" | ") : null,
          },
        });
      } catch (err) {
        console.error(`[SHADOW] manual-template OBD ${obdNumber} failed:`, err);
      }
    }
  } catch (outer) {
    console.error("[SHADOW] runManualTemplateShadow outer failure:", outer);
  }
}

/**
 * Format a value for inclusion in a noteworthy divergence string.
 * Mirrors lib/import-upsert/helpers fmt() but lives here to keep the
 * route file self-contained — same rules: Date → ISO, string → quoted,
 * null/undefined → literal "null".
 */
function fmtForNoteworthy(v: unknown): string {
  if (v === null || v === undefined) return "null";
  if (v instanceof Date)              return v.toISOString();
  if (typeof v === "string")          return JSON.stringify(v);
  return String(v);
}

/**
 * Convert the in-memory `rawSummaries[i]` shape (with included rawLineItems)
 * from handleConfirm into the ObdInput shape consumed by upsertObd. Sister
 * helper to headerRowToObdInput; both are internal, neither exported.
 *
 * `division` is populated from `summary.smuCode` so resolveSmuFromDivision
 * can map back to a label and surface mismatches against the operator-typed
 * `summary.smu` via metadata.noteworthy.
 *
 * `skuDescriptionRaw` and `batchCode` are not in the in-scope rawLineItems
 * select and are passed as null. patchLines treats nulls as "no opinion"
 * for non-authoritative sources, so this does not cause spurious divergence.
 */
function summaryToObdInput(summary: {
  obdNumber:           string;
  smu:                 string | null;
  smuCode:             string | null;
  sapStatus:           string | null;
  materialType:        string | null;
  natureOfTransaction: string | null;
  warehouse:           string | null;
  obdEmailDate:        Date | null;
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
  rawLineItems:        Array<{
    lineId:     number;
    skuCodeRaw: string;
    unitQty:    number;
    volumeLine: number | null;
    isTinting:  boolean;
    article:    number | null;
    articleTag: string | null;
  }>;
}): ObdInput {
  return {
    obdNumber:           summary.obdNumber,
    division:            summary.smuCode,
    sapStatus:           summary.sapStatus,
    materialType:        summary.materialType,
    natureOfTransaction: summary.natureOfTransaction,
    warehouse:           summary.warehouse,
    obdEmailDate:        summary.obdEmailDate,
    obdEmailTime:        summary.obdEmailTime,
    totalUnitQty:        summary.totalUnitQty,
    grossWeight:         summary.grossWeight,
    volume:              summary.volume,
    billToCustomerId:    summary.billToCustomerId,
    billToCustomerName:  summary.billToCustomerName,
    shipToCustomerId:    summary.shipToCustomerId,
    shipToCustomerName:  summary.shipToCustomerName,
    invoiceNo:           summary.invoiceNo,
    invoiceDate:         summary.invoiceDate,
    soNumber:            summary.soNumber,
    lines: summary.rawLineItems.map((l) => ({
      lineId:            l.lineId,
      skuCodeRaw:        l.skuCodeRaw,
      skuDescriptionRaw: null,
      batchCode:         null,
      unitQty:           l.unitQty,
      volumeLine:        l.volumeLine,
      isTinting:         l.isTinting,
      article:           l.article,
      articleTag:        l.articleTag,
    })),
  };
}

// ── Shadow-mode runner (Step 4A — auto-import only) ─────────────────────────
//
// Runs upsertObd in dryRun=true mode for every OBD seen in this auto-import
// run, after the existing handler has finished its real writes. Captures a
// "decision log" comparing what auto-import actually did vs what upsertObd
// would have done. Output goes to import_shadow_log.
//
// Gated by IMPORT_SHADOW_MODE env var. Default-OFF: only runs when set to
// the literal string "true". Outer try/catch ensures this can never crash
// the auto-import response.
//
// Pre-loads existing orders / summaries / lines / customers in 4 bulk reads
// up-front (mirrors the existingObdSet pattern around line 1102) so the
// shadow loop doesn't fan out to per-OBD reads inside upsertObd.
async function runAutoImportShadow(args: {
  headerRows:          RawHeaderRow[];
  lineRows:            RawLineRow[];
  existingObdSet:      Set<string>;
  confirmedObdNumbers: string[];
  errorObdNumbers:     string[];
  batchId:             number;
  batchRef:            string;
}): Promise<void> {
  if (process.env.IMPORT_SHADOW_MODE !== "true") return;

  try {
    const { headerRows, lineRows, existingObdSet,
            confirmedObdNumbers, errorObdNumbers, batchId, batchRef } = args;

    const confirmedSet = new Set(confirmedObdNumbers);
    const errorSet     = new Set(errorObdNumbers);
    const allObdNumbers = headerRows.map((r) => toStr(r["OBD Number"])).filter(Boolean);
    if (allObdNumbers.length === 0) return;

    // Bulk preload (4 reads, one per table).
    const [shadowOrders, shadowSummaries, shadowCustomers] = await Promise.all([
      prisma.orders.findMany({
        where: { obdNumber: { in: allObdNumbers } },
        select: {
          id: true, obdNumber: true, customerId: true, shipToCustomerName: true,
          customerMissing: true, orderType: true, workflowStage: true, slotId: true,
          invoiceNo: true, invoiceDate: true, soNumber: true,
          obdEmailDate: true, orderDateTime: true, smu: true, sapStatus: true,
          materialType: true, natureOfTransaction: true, warehouse: true,
          totalUnitQty: true, grossWeight: true, volume: true,
        },
      }),
      prisma.import_raw_summary.findMany({
        where:   { obdNumber: { in: allObdNumbers } },
        orderBy: { id: "asc" },
        select:  { id: true, obdNumber: true, obdEmailTime: true, smuCode: true },
      }),
      prisma.delivery_point_master.findMany({
        where:  { customerCode: { in: headerRows.map((r) => toStr(r["ShipToCustomerId"])).filter(Boolean) } },
        select: { id: true, customerCode: true },
      }),
    ]);

    const orderByObd = new Map<string, ExistingOrder>();
    for (const o of shadowOrders) {
      const { obdNumber, ...existing } = o;
      orderByObd.set(obdNumber, existing as ExistingOrder);
    }

    const summaryByObd = new Map<string, ExistingSummary>();
    for (const s of shadowSummaries) {
      if (!summaryByObd.has(s.obdNumber)) {
        summaryByObd.set(s.obdNumber, { id: s.id, obdEmailTime: s.obdEmailTime, smuCode: s.smuCode });
      }
    }

    const summaryIds = Array.from(summaryByObd.values()).map((s) => s.id);
    const shadowLines = summaryIds.length > 0
      ? await prisma.import_raw_line_items.findMany({
          where:  { rawSummaryId: { in: summaryIds } }, // intentionally NO lineStatus filter — shadow needs to see soft-removed too
          select: {
            id: true, rawSummaryId: true, lineId: true, skuCodeRaw: true,
            unitQty: true, volumeLine: true, isTinting: true, lineStatus: true,
          },
        })
      : [];
    const linesBySummaryId = new Map<number, ExistingLine[]>();
    for (const l of shadowLines) {
      if (!linesBySummaryId.has(l.rawSummaryId)) linesBySummaryId.set(l.rawSummaryId, []);
      linesBySummaryId.get(l.rawSummaryId)!.push(l as ExistingLine);
    }

    const customerIdByCode = new Map(shadowCustomers.map((c) => [c.customerCode, c.id]));

    // Group line rows by OBD for incoming-input building.
    const linesByObd = new Map<string, RawLineRow[]>();
    for (const lr of lineRows) {
      const obd = toStr(lr["obd_number"]);
      if (!obd) continue;
      if (!linesByObd.has(obd)) linesByObd.set(obd, []);
      linesByObd.get(obd)!.push(lr);
    }

    const now = new Date();

    for (const hr of headerRows) {
      const obdNumber = toStr(hr["OBD Number"]);
      if (!obdNumber) continue;

      let actualOutcome: "created" | "skipped" | "errored";
      if (existingObdSet.has(obdNumber))      actualOutcome = "skipped";
      else if (confirmedSet.has(obdNumber))   actualOutcome = "created";
      else if (errorSet.has(obdNumber))       actualOutcome = "errored";
      else continue; // unrecognised — skip defensively

      try {
        const smuFromFile = toStr(hr["SMU"]) || null;
        const smuCodeRaw  = toStr(hr["SMU Code"]) || null;
        const obdLines    = linesByObd.get(obdNumber) ?? [];

        const input = headerRowToObdInput(hr, obdLines);
        const existingOrder   = orderByObd.get(obdNumber) ?? null;
        const existingSummary = summaryByObd.get(obdNumber) ?? null;
        const existingLines   = existingSummary
          ? (linesBySummaryId.get(existingSummary.id) ?? [])
          : [];
        const customerId      = input.shipToCustomerId
          ? (customerIdByCode.get(input.shipToCustomerId) ?? null)
          : null;

        const result = await upsertObd(
          input, "auto-import", batchId, batchRef, /* userId */ 1, now,
          { dryRun: true, preloaded: { order: existingOrder, summary: existingSummary, lines: existingLines, customerId } },
        );

        const divisionResolved = resolveSmuFromDivision(smuCodeRaw);
        const noteworthy: string[] = [];
        if (smuFromFile && divisionResolved.smu && smuFromFile !== divisionResolved.smu) {
          noteworthy.push("smu_mismatch_file_vs_map");
        }
        if (!smuCodeRaw || !divisionResolved.smu) {
          noteworthy.push("division_unmapped");
        }
        if (actualOutcome === "skipped" && (result.outcome === "patched" || result.outcome === "created")) {
          noteworthy.push(`actual_${actualOutcome}_but_shadow_${result.outcome}`);
        }
        if (result.errors.length > 0) noteworthy.push("shadow_errors_present");

        const decision = {
          actualHeader: existingOrder,
          actualLines:  existingLines,
          incomingHeader: {
            obdNumber:           input.obdNumber,
            division:            input.division,
            sapStatus:           input.sapStatus,
            materialType:        input.materialType,
            natureOfTransaction: input.natureOfTransaction,
            warehouse:           input.warehouse,
            obdEmailDate:        input.obdEmailDate,
            obdEmailTime:        input.obdEmailTime,
            totalUnitQty:        input.totalUnitQty,
            grossWeight:         input.grossWeight,
            volume:              input.volume,
            billToCustomerId:    input.billToCustomerId,
            billToCustomerName:  input.billToCustomerName,
            shipToCustomerId:    input.shipToCustomerId,
            shipToCustomerName:  input.shipToCustomerName,
            invoiceNo:           input.invoiceNo,
            invoiceDate:         input.invoiceDate,
            soNumber:            input.soNumber,
          },
          incomingLines:        input.lines,
          shadowAppliedChanges: result.applied,
          shadowEffects:        result.effects,
          metadata: {
            smuFromFile,
            smuFromMap: divisionResolved.smu,
            noteworthy,
          },
        };

        await prisma.import_shadow_log.create({
          data: {
            batchId,
            obdNumber,
            source:        "auto-import",
            actualOutcome,
            shadowOutcome: result.outcome,
            decision:      decision as unknown as Prisma.InputJsonValue,
            errors:        result.errors.length > 0 ? result.errors.join(" | ") : null,
          },
        });
      } catch (err) {
        console.error(`[SHADOW] OBD ${obdNumber} failed:`, err);
      }
    }
  } catch (outer) {
    console.error("[SHADOW] runAutoImportShadow outer failure:", outer);
  }
}

/**
 * Convert a parsed RawHeaderRow + its grouped RawLineRow[] into the
 * ObdInput shape consumed by upsertObd. Used by the shadow runner only —
 * the real auto-import path builds its own interim structures.
 */
function headerRowToObdInput(hr: RawHeaderRow, lineRows: RawLineRow[]): ObdInput {
  return {
    obdNumber:           toStr(hr["OBD Number"]),
    division:            toStr(hr["SMU Code"]) || null,
    sapStatus:           toStr(hr["Status"]) || null,
    materialType:        toStr(hr["MaterialType"]) || null,
    natureOfTransaction: toStr(hr["NatureOfTransaction"]) || null,
    warehouse:           toStr(hr["Warehouse"]) || null,
    obdEmailDate:        parseDateCell(hr["OBD Email Date"]),
    obdEmailTime:        parseTimeCell(hr["OBD Email Time"]),
    totalUnitQty:        toInt(hr["UnitQty"]),
    grossWeight:         toNum(hr["GrossWeight"]),
    volume:              toNum(hr["Volume"]),
    billToCustomerId:    toStr(hr["Bill To Customer Id"]) || null,
    billToCustomerName:  toStr(hr["Bill To Customer Name"]) || null,
    shipToCustomerId:    toStr(hr["ShipToCustomerId"]) || null,
    shipToCustomerName:  toStr(hr["Ship To Customer Name"]) || null,
    invoiceNo:           toStr(hr["InvoiceNo"]) || null,
    invoiceDate:         parseDateCell(hr["InvoiceDate"]),
    soNumber:            toStr(hr["SONum"]) || null,
    lines: lineRows.map((lr) => ({
      lineId:            toInt(lr["line_id"]) ?? 0,
      skuCodeRaw:        toStr(lr["sku_codes"]),
      skuDescriptionRaw: toStr(lr["sku_description"]) || null,
      batchCode:         toStr(lr["batch_code"]) || null,
      unitQty:           toInt(lr["unit_qty"]) ?? 0,
      volumeLine:        toNum(lr["volume_line"]),
      isTinting:         parseBooleanCell(lr["Tinting"]),
      article:           lr["article"] != null ? parseInt(String(lr["article"]), 10) : null,
      articleTag:        lr["article_tag"] != null ? String(lr["article_tag"]).trim() || null : null,
    })),
  };
}

// ── AUTO-IMPORT handler ───────────────────────────────────────────────────────
//
// Thin entry point: HMAC verify → parse XLSX → delegate to processAutoImportRows().
// All create/guard/effect logic lives in processAutoImportRows so the v2 JSON
// handler (?action=auto-json) can reuse it without duplication.

async function handleAutoImport(req: Request): Promise<NextResponse> {
  if (!verifyHmacSignature(req)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  let formData: FormData;
  try {
    formData = await req.formData();
  } catch {
    return NextResponse.json({ error: "Failed to parse multipart form data" }, { status: 400 });
  }

  const combinedEntry = formData.get("combinedFile");
  if (!(combinedEntry instanceof File)) {
    return NextResponse.json({ error: "combinedFile is required" }, { status: 400 });
  }

  // ── Parse combined file (LogisticsTrackerWareHouse + LineItems) ───────────
  let headerRows: RawHeaderRow[];
  let lineRows:   RawLineRow[] = [];

  try {
    const buf = Buffer.from(await combinedEntry.arrayBuffer());
    const wb  = XLSX.read(buf, { type: "buffer", cellDates: false });
    headerRows = parseSheet<RawHeaderRow>(wb, "LogisticsTrackerWareHouse");
    const lineSheet = wb.Sheets["LineItems"];
    if (lineSheet) {
      lineRows = XLSX.utils.sheet_to_json<RawLineRow>(lineSheet, { raw: true, defval: null });
    }
  } catch {
    return NextResponse.json(
      { error: "Cannot parse file. Check sheet names." },
      { status: 400 },
    );
  }

  if (headerRows.length === 0) {
    return NextResponse.json({ error: "Header sheet has no data rows" }, { status: 422 });
  }

  return processAutoImportRows(headerRows, lineRows, combinedEntry.name);
}

// ── dropExactDuplicateLines — the Breakwalls double-send guard ───────────────
//
// Since 2026-12-09 (the SAP code switch) Breakwalls sometimes sends every line
// of a bill TWICE: identical line_id, SKU, qty, volume and blank batch, while
// the header volume matches ONE set. First seen on 0513222243, 0513222244,
// 0513222721, 0513222801, 0513222811; zero such bills 1 Nov – 8 Dec.
//
// A line is dropped only when an EARLIER line of the SAME OBD has the same
// line_id + SKU + unit qty + volume + batch (each trimmed). The first copy is
// kept; anything differing in any of those fields is kept as before. Picked
// sub-rows (line_id >= 900001) are never touched. Order is preserved.
// Auto paths only — manual SAP / template and the patch path (makeKey) are
// untouched.
const PICKED_SUBROW_MIN_LINE_ID = 900001;

function dropExactDuplicateLines(lineRows: RawLineRow[]): RawLineRow[] {
  const seen    = new Set<string>();
  const dropped = new Map<string, number>();
  const kept: RawLineRow[] = [];

  for (const lr of lineRows) {
    const obd    = toStr(lr["obd_number"]);
    const lineId = toStr(lr["line_id"]);
    const lineIdNum = Number(lineId);
    if (!obd || (Number.isFinite(lineIdNum) && lineIdNum >= PICKED_SUBROW_MIN_LINE_ID)) {
      kept.push(lr);
      continue;
    }
    const key = [
      obd, lineId, toStr(lr["sku_codes"]), toStr(lr["unit_qty"]),
      toStr(lr["volume_line"]), toStr(lr["batch_code"]),
    ].join("|");
    if (seen.has(key)) {
      dropped.set(obd, (dropped.get(obd) ?? 0) + 1);
      continue;
    }
    seen.add(key);
    kept.push(lr);
  }

  for (const [obd, n] of Array.from(dropped.entries())) {
    console.warn(`[auto-import] dropped ${n} exact-duplicate line(s) for OBD ${obd}`);
  }
  return kept;
}

// ── processAutoImportRows — shared create core ────────────────────────────────
//
// Called by handleAutoImport (?action=auto, multipart XLSX) and will be called by
// handleAutoImportJson (?action=auto-json, JSON body). Owns all DB work: validation
// queries → batch create → interims → inserts → guards → orders → challans →
// enrichment → shadow. Returns the final NextResponse.

async function processAutoImportRows(
  headerRows: RawHeaderRow[],
  lineRows:   RawLineRow[],
  fileName:   string,
  /**
   * Drop an OBD whose payload carried no line rows instead of creating an
   * empty bill. Scoped to `?action=auto-json` — the live path — by its caller;
   * the v1 `?action=auto` handler keeps its old behaviour until someone
   * decides to retire it (CLAUDE_IMPORT.md §15). See the block that uses it
   * for why skipping is a retry rather than a loss.
   */
  skipEmptyPayloadObds = false,
): Promise<NextResponse> {
  // ── STEP A0 — Drop exact-duplicate lines (2026-12-09) ─────────────────────
  // Before anything is read, computed or written: every later step (SKU check,
  // pack catalog, per-OBD grouping, tinting, article, qty guard, the line
  // insert, order/query-summary totals, the shadow run) sees the cleaned set.
  lineRows = dropExactDuplicateLines(lineRows);

  // ── STEP B — Validate headers (2 bulk queries) ────────────────────────────
  const allObdNumbers    = headerRows.map((r) => toStr(r["OBD Number"])).filter(Boolean);
  const allCustomerCodes = headerRows.map((r) => toStr(r["ShipToCustomerId"])).filter(Boolean);

  const [existingOrders, existingCustomers] = await Promise.all([
    // NO isRemoved filter — must see soft-removed orders so we can mark a
    // re-imported OBD as "previously_removed" and skip it (no auto-restore).
    prisma.orders.findMany({
      where:  { obdNumber: { in: allObdNumbers } },
      select: { obdNumber: true, isRemoved: true },
    }),
    prisma.delivery_point_master.findMany({
      where:  { customerCode: { in: allCustomerCodes } },
      select: { customerCode: true },
    }),
  ]);

  const existingObdSet  = new Set(existingOrders.map((o) => o.obdNumber));
  const removedObdSet   = new Set(existingOrders.filter((o) => o.isRemoved).map((o) => o.obdNumber));
  const existingCustSet = new Set(existingCustomers.map((c) => c.customerCode));

  // ── STEP C — Validate line items (1 bulk query) ───────────────────────────
  // Coverage gate — sku_master_v2 by `material`, no isPrimary filter (see the
  // manual-SAP STEP C above and 2026-07-19b §7).
  let existingSkuSet = new Set<string>();

  if (lineRows.length > 0) {
    const allSkuCodes = lineRows.map((r) => toStr(r["sku_codes"])).filter(Boolean);
    const existingSkus = await prisma.sku_master_v2.findMany({
      where:  { material: { in: allSkuCodes } },
      select: { material: true },
    });
    existingSkuSet = new Set(existingSkus.map((s) => s.material));
  }

  // Pack catalog for server-side article/articleTag resolution (STEP E2).
  // One read for the whole batch; computeArticleInfo() then does no I/O
  // per line. Shared by ?action=auto and ?action=auto-json — both land here.
  const packCatalog = await loadPackCatalog(
    lineRows.map((r) => toStr(r["sku_codes"])).filter(Boolean),
  );

  const linesByObd = new Map<string, RawLineRow[]>();
  for (const lr of lineRows) {
    const obd = toStr(lr["obd_number"]);
    if (!obd) continue;
    if (!linesByObd.has(obd)) linesByObd.set(obd, []);
    linesByObd.get(obd)!.push(lr);
  }

  // ── STEP D — Generate batchRef ────────────────────────────────────────────
  const batchRef = await generateBatchRef();

  // ── STEP E1 — Create import_batches row ───────────────────────────────────
  let batchId: number;
  try {
    const batch = await createBatchWithRetry({
      batchRef,
      importedBy:   { connect: { id: 1 } },
      headerFile:   `[auto-import] ${fileName}`,
      lineFile:     "",
      status:       "processing",
    });
    batchId = batch.id;
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Failed to create batch" },
      { status: 500 },
    );
  }

  // ── STEP E2 — Build in-memory interims ────────────────────────────────────
  interface AutoLineInterim {
    lineId:            number;
    skuCodeRaw:        string;
    skuDescriptionRaw: string | null;
    batchCode:         string | null;
    unitQty:           number;
    volumeLine:        number | null;
    isTinting:         boolean;
    article:           number | null;
    articleTag:        string | null;
    rowStatus:         "valid" | "error";
    rowError:          string | null;
  }

  interface AutoObdInterim {
    obdNumber:          string;
    shipToId:           string | null;
    shipToCustomerName: string | null;
    emailDate:          Date | null;
    totalUnitQty:       number | null;
    grossWeight:        number | null;
    rowStatus:          "valid" | "duplicate" | "previously_removed" | "error" | "warning";
    rowError:           string | null;
    lines:              AutoLineInterim[];
  }

  const obdInterims:  AutoObdInterim[] = [];
  // Qty guard — records only, never blocks. Written after the summaries land.
  const qtyMismatches: QtyMismatch[] = [];
  // Empty-payload skips (block) AND volume-zero header-only imports (allowed
  // through, still recorded). Same writer, one batch label.
  const emptyPayloadSkips: ImportAnomaly[] = [];
  const summaryData: Prisma.import_raw_summaryCreateManyInput[] = [];

  for (const hr of headerRows) {
    const obdNumber = toStr(hr["OBD Number"]);
    if (!obdNumber) continue;

    // Skip duplicates entirely in auto-import — no need to store raw data for existing OBDs
    if (existingObdSet.has(obdNumber)) continue;

    const shipToId           = toStr(hr["ShipToCustomerId"]) || null;
    const shipToCustomerName = toStr(hr["Ship To Customer Name"]) || null;
    const emailDate          = parseDateCell(hr["OBD Email Date"]);
    const emailTime          = parseTimeCell(hr["OBD Email Time"]);
    const invoiceDate        = parseDateCell(hr["InvoiceDate"]);

    let rowStatus: "valid" | "duplicate" | "previously_removed" | "error" | "warning" = "valid";
    let rowError:  string | null = null;

    if (shipToId && !existingCustSet.has(shipToId)) {
      rowStatus = "warning";
      rowError  = `Unknown customer: ${shipToId}`;
    }

    const obdLines = linesByObd.get(obdNumber) ?? [];
    const lines: AutoLineInterim[] = [];
    for (const lr of obdLines) {
      const skuCodeRaw = toStr(lr["sku_codes"]);
      const lineIdRaw  = toInt(lr["line_id"]) ?? 0;
      const unitQty    = toInt(lr["unit_qty"]) ?? 0;
      const volumeLine = toNum(lr["volume_line"]);
      // 2026-11-27: isTinting is computed on the server from SMU Code. The depot script's Get-Tinting gates
      // on the SMU name, which Breakwalls sends as 'Deco' since 12 Nov 2026. Do not revert to trusting lr['Tinting'].
      // (lib/import-upsert/tinting.ts.) The payload flag is still read, only to log drift.
      const isTinting  = isTintingLine(toStr(hr["SMU Code"]), toStr(hr["SMU"]), toStr(lr["sku_description"]));
      const payloadTinting = parseBooleanCell(lr["Tinting"]);
      if (payloadTinting !== isTinting) {
        console.warn("[auto-import] isTinting differs from payload flag — server rule used", {
          batchRef, obdNumber, lineId: lineIdRaw, sku: skuCodeRaw, payload: payloadTinting, server: isTinting,
        });
      }

      // The payload's own article/article_tag, computed by the depot PC's
      // Get-ArticleInfo against Master\pack-sizes.txt.
      const payloadArticleRaw = lr["article"]     != null ? parseInt(String(lr["article"]), 10) : null;
      const payloadArticle    = isNaN(payloadArticleRaw as number) ? null : payloadArticleRaw;
      const payloadTag        = lr["article_tag"] != null ? String(lr["article_tag"]).trim() || null : null;

      // Server-side rule is PRIMARY (2026-08-09). It knows per-SKU carton
      // counts and the sub-litre packs that pack-sizes.txt never covered.
      const computed = await computeArticleInfo(
        { material: skuCodeRaw, unitQty, volumeLine },
        packCatalog,
      );

      // Defensive fallback: only when the server cannot decide AND the depot
      // PC could. Logged — a steady stream here means the catalog is behind
      // the depot's pack-sizes.txt and should be reconciled.
      let article    = computed.article;
      let articleTag = computed.articleTag;
      if (articleTag === null && payloadTag !== null) {
        article    = payloadArticle;
        articleTag = payloadTag;
        console.warn("[auto-import] articleTag fallback to payload", {
          batchRef, obdNumber, sku: skuCodeRaw, unitQty, volumeLine, payloadTag,
        });
      }

      let lineStatus: "valid" | "error" = "valid";
      let lineError:  string | null     = null;
      if (!skuCodeRaw) {
        lineStatus = "error";
        lineError  = "Missing SKU code";
      } else if (!existingSkuSet.has(skuCodeRaw)) {
        lineError = `Unknown SKU: ${skuCodeRaw} — manual mapping required`;
      }

      lines.push({
        lineId:            lineIdRaw,
        skuCodeRaw,
        skuDescriptionRaw: toStr(lr["sku_description"]) || null,
        batchCode:         toStr(lr["batch_code"])       || null,
        unitQty,
        volumeLine,
        isTinting,
        article,
        articleTag,
        rowStatus:  lineStatus,
        rowError:   lineError,
      });
    }

    // ── EMPTY-PAYLOAD SKIP — do not create a bill we could never fill.
    //
    // Auto-import is CREATE-ONLY: an OBD already in OrbitOMS is dropped by the
    // pre-check (?action=check) on every later run, so a bill created with no
    // lines can never be filled by this pipeline again. Ten such bills are
    // live today, nine invoiced and dispatched.
    //
    // Skipping is a RETRY, not a loss. The depot script keeps re-offering the
    // OBD: Auto-Import-v2.ps1 Phase 6 re-lists the whole of today's /data every
    // cycle, Phase 6b drops only what ?action=check reports as existing — and a
    // skipped OBD does not exist — so it returns to $newObds next cycle
    // (~10 min on v2, ~1 min on v3's fast lane). Phase 1 re-arms
    // yesterday-state on the first run of each new day and Phase 3 replays up
    // to $MaxRecoveryDays = 3 days back. Every skip is recorded either way.
    //
    // One bad OBD must never fail a batch carrying good ones — hence `continue`
    // rather than an early return.
    // VOLUME-ZERO CARVE-OUT. `Auto-Import-v3.ps1` posts a volume-zero OBD
    // header-only ON PURPOSE — "the detail form will never fill; manual SAP
    // completes it later" (`:1156-1163`, `:1372-1375`). Skipping those would
    // defeat a deliberate depot rule and make an invoiced bill invisible; all
    // ten live zero-line bills are of exactly that kind. So the skip fires
    // only when the payload declared a real volume, i.e. lines WERE expected.
    //
    // `hr["Volume"]` is the same field v3 keys on: Build-HeaderRow emits
    // `"Volume" = $dataRow.Volume`, v3's rule reads `$hdr.Volume`, and this
    // route already stores it as import_raw_summary.volume below. v3 coerces a
    // missing or unparseable value to 0; `toNum() ?? 0` matches that exactly.
    let headerOnlyImport = false;
    if (skipEmptyPayloadObds && lines.length === 0) {
      const declaredQty    = toInt(hr["UnitQty"]);
      const declaredVolume = toNum(hr["Volume"]);
      if ((declaredVolume ?? 0) > 0) {
        emptyPayloadSkips.push(toEmptyPayloadAnomaly(obdNumber, declaredQty, declaredVolume));
        console.warn("[auto-import] empty payload with real volume — OBD skipped for retry", {
          batchRef, obdNumber, declared: declaredQty, volume: declaredVolume,
        });
        continue;
      }
      // Volume 0 or absent → header-only by design. Import it exactly as
      // before a11bf7ee, but leave a trace: nothing else in the system marks
      // such a bill as awaiting its lines, which is the real open defect.
      emptyPayloadSkips.push(toHeaderOnlyAnomaly(obdNumber, declaredQty, declaredVolume));
      console.warn("[auto-import] volume-zero header-only import — awaiting manual SAP", {
        batchRef, obdNumber, declared: declaredQty,
      });
      headerOnlyImport = true;
    }

    // ── QTY GUARD — does the header's own total match the lines that arrived?
    // This is the path the nineteen missing-stock bills came in on. Records
    // only; the import proceeds unchanged either way, and rowStatus is NOT
    // touched (live code branches on it — see lib/import-qty-guard.ts).
    //
    // Suppressed for a header-only import: declared-vs-zero is already stated
    // by its own `header_only_allowed` row, and double-logging it would inflate
    // the qty-mismatch rate with the one case that is fully explained.
    const qtyMismatch = headerOnlyImport
      ? null
      : detectQtyMismatch(obdNumber, toInt(hr["UnitQty"]), lines, rowStatus);
    if (qtyMismatch) {
      qtyMismatches.push(qtyMismatch);
      rowError = appendRowError(rowError, qtyMismatchNote(qtyMismatch));
    }

    obdInterims.push({
      obdNumber, shipToId, shipToCustomerName, emailDate,
      totalUnitQty: toInt(hr["UnitQty"]),
      grossWeight:  toNum(hr["GrossWeight"]),
      rowStatus, rowError, lines,
    });

    summaryData.push({
      batchId,
      obdNumber,
      sapStatus:           toStr(hr["Status"])              || null,
      // 2026-11-27: Breakwalls sends SMU='Deco' for every division since 12 Nov 2026 — name is derived
      // from SMU Code. Do not revert to copying hr['SMU']. (lib/import-upsert/smu-name.ts)
      smu:                 smuNameFromCode(toStr(hr["SMU Code"]), toStr(hr["SMU"])),
      smuCode:             toStr(hr["SMU Code"])            || null,
      materialType:        toStr(hr["MaterialType"])        || null,
      natureOfTransaction: toStr(hr["NatureOfTransaction"]) || null,
      warehouse:           toStr(hr["Warehouse"])           || null,
      obdEmailDate:        emailDate,
      obdEmailTime:        emailTime,
      totalUnitQty:        toInt(hr["UnitQty"]),
      grossWeight:         toNum(hr["GrossWeight"]),
      volume:              toNum(hr["Volume"]),
      billToCustomerId:    toStr(hr["Bill To Customer Id"])   || null,
      billToCustomerName:  toStr(hr["Bill To Customer Name"]) || null,
      shipToCustomerId:    shipToId,
      shipToCustomerName,
      invoiceNo:           toStr(hr["InvoiceNo"]) || null,
      soNumber:            toStr(hr["SONum"]) || null,
      invoiceDate,
      rowStatus,
      rowError,
    });
  }

  // ── STEP E3 — Bulk insert summaries ──────────────────────────────────────
  try {
    await prisma.import_raw_summary.createMany({ data: summaryData });
  } catch (err) {
    await prisma.import_batches
      .update({ where: { id: batchId }, data: { status: "failed" } })
      .catch(() => undefined);
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Failed to write summaries" },
      { status: 500 },
    );
  }

  // ── QTY GUARD — persist what the comparison found. After the summaries
  // land (so nothing is logged for a batch that failed to write) and before
  // anything downstream. Never throws; never changes what gets imported.
  // One call, both kinds: each invocation rebuilds the batch label from the
  // original, so two separate writes would have the second erase the first.
  await writeImportAnomalies(
    batchId, batchRef, "auto-import", `[auto-import] ${fileName}`,
    [...qtyMismatches.map(toQtyMismatchAnomaly), ...emptyPayloadSkips],
  );

  // ── STEP E4 — Fetch inserted summary IDs + rowStatus ─────────────────────
  const insertedSummaries = await prisma.import_raw_summary.findMany({
    where:  { batchId },
    select: { id: true, obdNumber: true, rowStatus: true },
  });
  const summaryIdMap = new Map(insertedSummaries.map((s) => [s.obdNumber, s.id]));

  // ── STEP E5 — Bulk insert line items ─────────────────────────────────────
  const lineItemData = obdInterims.flatMap((obd) => {
    const rawSummaryId = summaryIdMap.get(obd.obdNumber);
    if (!rawSummaryId) return [];
    return obd.lines.map((line) => ({
      rawSummaryId,
      obdNumber:         obd.obdNumber,
      lineId:            line.lineId,
      skuCodeRaw:        line.skuCodeRaw,
      skuDescriptionRaw: line.skuDescriptionRaw,
      batchCode:         line.batchCode,
      unitQty:           line.unitQty,
      volumeLine:        line.volumeLine,
      isTinting:         line.isTinting,
      article:           line.article,
      articleTag:        line.articleTag,
      rowStatus:         line.rowStatus,
      rowError:          line.rowError,
    }));
  });

  if (lineItemData.length > 0) {
    let lineInsertResult: { count: number };
    try {
      lineInsertResult = await prisma.import_raw_line_items.createMany({ data: lineItemData });
    } catch (err) {
      await prisma.import_batches
        .update({ where: { id: batchId }, data: { status: "failed" } })
        .catch(() => undefined);
      return NextResponse.json(
        { error: err instanceof Error ? err.message : "Failed to write line items" },
        { status: 500 },
      );
    }

    // GUARD 1 — verify createMany inserted every row we sent. Silent shortfalls
    // (transient pgbouncer/pooler issues) produced the CHN-2026-00062 zombie challan.
    if (lineInsertResult.count !== lineItemData.length) {
      const affectedObds = Array.from(new Set(lineItemData.map((l) => l.obdNumber)));
      console.error("[auto-import] GUARD 1 line-count mismatch", {
        batchId,
        batchRef,
        expected:   lineItemData.length,
        actual:     lineInsertResult.count,
        obdNumbers: affectedObds,
      });
      await prisma.import_batches
        .update({ where: { id: batchId }, data: { status: "failed" } })
        .catch(() => undefined);
      return NextResponse.json(
        {
          error: `Line item write count mismatch (expected ${lineItemData.length}, got ${lineInsertResult.count}) — batch ${batchRef} marked failed`,
        },
        { status: 500 },
      );
    }
  }

  // ── Determine valid / duplicate / error counts ────────────────────────────
  const validSummaryIds = insertedSummaries
    .filter((s) => s.rowStatus === "valid" || s.rowStatus === "warning")
    .map((s) => s.id);
  // Duplicates were skipped before writing — count from original header rows
  const duplicateCount = allObdNumbers.filter((obd) => existingObdSet.has(obd)).length;
  const errorCount     = insertedSummaries.filter((s) => s.rowStatus === "error").length;

  if (validSummaryIds.length === 0) {
    await prisma.import_batches
      .update({
        where: { id: batchId },
        data:  {
          status: "completed", totalObds: 0,
          // skippedObds = OBDs this batch declined to import. On the auto path
          // that is whole-OBD only — duplicates plus empty payloads — unlike
          // the manual-SAP path, where row-level skips also land in it.
          skippedObds: duplicateCount + emptyPayloadSkips.length,
          failedObds: errorCount,
        },
      })
      .catch(() => undefined);
    return NextResponse.json({
      success:             true,
      batchRef,
      ordersCreated:       0,
      // Kept SEPARATE from skippedDuplicates so the depot log stays precise;
      // the batch row's skippedObds is the combined total.
      skippedDuplicates:   duplicateCount,
      emptyPayloadSkipped: emptyPayloadSkips.length,
      errors:              errorCount,
    });
  }

  // ── CONFIRM — load confirmed raw rows ─────────────────────────────────────
  const autoRawSummaries = await prisma.import_raw_summary.findMany({
    where: {
      id:        { in: validSummaryIds },
      batchId,
      // Whitelist insertable rowStatuses. Excludes "duplicate" and the new
      // "previously_removed" (re-imported soft-removed OBDs — admin restore required).
      rowStatus: { in: ["valid", "warning"] },
    },
    include: {
      rawLineItems: {
        where: { lineStatus: "active" },
        select: {
          id:         true,
          obdNumber:  true,
          lineId:     true,
          skuCodeRaw: true,
          unitQty:    true,
          volumeLine: true,
          isTinting:  true,
          article:    true,
          articleTag: true,
          rowStatus:  true,
        },
      },
    },
  });

  // GUARD 2 — read-side cross-verify: every OBD we intended to have lines must
  // come back from DB with the same line count. Independent of GUARD 1 — catches
  // any future regression where lines silently fail to persist.
  {
    const expectedByObd = new Map<string, number>();
    for (const obd of obdInterims) {
      if (obd.lines.length > 0) expectedByObd.set(obd.obdNumber, obd.lines.length);
    }

    const mismatches: { obdNumber: string; expected: number; actual: number }[] = [];
    for (const summary of autoRawSummaries) {
      const expected = expectedByObd.get(summary.obdNumber) ?? 0;
      const actual   = summary.rawLineItems.length;
      if (expected > 0 && actual !== expected) {
        mismatches.push({ obdNumber: summary.obdNumber, expected, actual });
      }
    }

    if (mismatches.length > 0) {
      console.error("[auto-import] GUARD 2 read-side line mismatch", {
        batchId,
        batchRef,
        mismatches,
      });
      await prisma.import_batches
        .update({ where: { id: batchId }, data: { status: "failed" } })
        .catch(() => undefined);
      return NextResponse.json(
        {
          error: `Line item read-back mismatch — batch ${batchRef} marked failed (${mismatches.length} OBD${mismatches.length === 1 ? "" : "s"} affected)`,
        },
        { status: 500 },
      );
    }
  }

  // ── CONFIRM — bulk preload for enrichment ─────────────────────────────────
  const confirmCustomerCodes = autoRawSummaries
    .map((s) => s.shipToCustomerId)
    .filter((c): c is string => c !== null);

  // The OLD sku_master lookup that used to sit alongside this was removed on
  // 2026-07-19 — its sole consumer was the `skuId` write below, which now
  // writes null. Catalog recognition for this path reuses `existingSkuSet`,
  // already built from sku_master_v2 by `material` at STEP C above and still in
  // scope here — no second query. See CONFIRM D5 below.
  const [confirmCustomers] = await Promise.all([
    prisma.delivery_point_master.findMany({
      where:  { customerCode: { in: confirmCustomerCodes } },
      select: {
        id:                     true,
        customerCode:           true,
        isKeyCustomer:          true,
        isKeySite:              true,
        dispatchDeliveryTypeId: true,
        area: { select: { deliveryTypeId: true } },
      },
    }),
  ]);

  const confirmCustomerByCode = new Map(confirmCustomers.map((c) => [c.customerCode, c]));

  // ── CONFIRM — build order interims ────────────────────────────────────────
  interface AutoOrderInterim {
    obdNumber:     string;
    orderType:     string;
    workflowStage: string;
    hasTinting:    boolean;
    validLines:    typeof autoRawSummaries[0]["rawLineItems"];
    totalLineQty:  number;
    totalVolume:   number;
    orderData:     Prisma.ordersCreateManyInput;
  }

  const autoOrderInterims: AutoOrderInterim[] = [];

  for (const summary of autoRawSummaries) {
    const customer = summary.shipToCustomerId
      ? (confirmCustomerByCode.get(summary.shipToCustomerId) ?? null)
      : null;

    const emailDateTime = mergeEmailDateTime(summary.obdEmailDate, summary.obdEmailTime);

    const validLines    = summary.rawLineItems;
    const hasTinting    = validLines.some((l) => l.isTinting);
    const orderType     = hasTinting ? "tint" : "non_tint";
    const workflowStage = orderType === "tint" ? "pending_tint_assignment" : "pending_support";

    // Tint orders: slot assigned at tinting completion, not import
    const { dispatchSlot, slotId } = orderType === "tint"
      ? { dispatchSlot: null as string | null, slotId: null as number | null }
      : resolveSlot(summary.obdEmailTime);
    const arrivalSlotId = emailDateTime ? resolveArrivalSlotId(emailDateTime) : null;

    const priorityLevel = (customer?.isKeyCustomer || customer?.isKeySite) ? 1 : 3;

    let totalLineQty = 0;
    let totalVolume  = 0;
    for (const line of validLines) {
      totalLineQty += line.unitQty;
      // Sticker lines keep their raw volume but add none (lib/orders/sticker.ts).
      if (!isStickerLine(line)) totalVolume += line.volumeLine ?? 0;
    }

    autoOrderInterims.push({
      obdNumber: summary.obdNumber,
      orderType,
      workflowStage,
      hasTinting,
      validLines,
      totalLineQty,
      totalVolume,
      orderData: {
        obdNumber:           summary.obdNumber,
        batchId,
        customerId:          customer?.id ?? null,
        shipToCustomerId:    summary.shipToCustomerId ?? summary.obdNumber,
        shipToCustomerName:  summary.shipToCustomerName,
        orderType,
        workflowStage,
        dispatchSlot,
        slotId,
        originalSlotId:      slotId,
        arrivalSlotId,
        priorityLevel,
        invoiceNo:           summary.invoiceNo,
        soNumber:            summary.soNumber,
        invoiceDate:         summary.invoiceDate,
        obdEmailDate:        emailDateTime,
        orderDateTime:       emailDateTime,
        smu:                 summary.smu,
        sapStatus:           summary.sapStatus,
        // SAP's own MaterialType wins; only a MISSING one on a sticker-only
        // bill becomes GIFTS (owner, 2026-10-30 — same rule as build-obd.ts).
        materialType:        summary.materialType ?? (isStickerOnly(validLines) ? "GIFTS" : null),
        natureOfTransaction: summary.natureOfTransaction,
        warehouse:           summary.warehouse,
        totalUnitQty:        summary.totalUnitQty,
        // SAP header figures less the sticker lines' own L / kg — only what
        // the lines carry is taken out; these lines carry no kg (see D3).
        grossWeight:         headerKgLessStickers(summary.grossWeight, validLines),
        volume:              headerLitresLessStickers(summary.volume, validLines),
        customerMissing:     summary.rowStatus === "warning",
      },
    });
  }

  // ── CONFIRM D1 — Bulk create orders ───────────────────────────────────────
  const confirmedObdNumbers = autoOrderInterims.map((o) => o.obdNumber);
  let ordersCreated = 0;
  let linesEnriched = 0;

  try {
    await prisma.orders.createMany({ data: autoOrderInterims.map((o) => o.orderData) });
    ordersCreated = autoOrderInterims.length;
    // Add invoices (v27.63): the seq-1 'sap' row — see the manual-template site.
    await createSapInvoiceRowsForObds(confirmedObdNumbers);
  } catch (err) {
    await prisma.import_batches
      .update({ where: { id: batchId }, data: { status: "failed" } })
      .catch(() => undefined);
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Failed to create orders" },
      { status: 500 },
    );
  }

  // ── CONFIRM D1a — THE CHALLAN CATCH (2026-10-07, Challan orders slice 6) ──
  // See the manual-template site. Actor 1 = system (the depot PC has no session).
  const autoCatch = await catchChallanObds(confirmedObdNumbers, 1);
  const autoReleasable = (obd: string) => !autoCatch.excludeAll && !autoCatch.excludeObds.has(obd);

  // ── CONFIRM D1b — Mail-order enrichment hook ──────────────────────────────
  await applyMailOrderEnrichment(
    autoCatch.excludeAll
      ? []
      : autoOrderInterims
          .map((o) => o.orderData.soNumber ?? null)
          .filter((so) => so === null || !autoCatch.excludeSos.has(so)),
  );

  // ── CONFIRM D1c — the no-mail-order fallback (2026-09-11) ─────────────────
  // Keyed on obdNumber, not soNumber — see the note at the manual-template call
  // site and the function's own header. 25 of the 32 bills stranded on
  // 2026-09-11 came through THIS path, not manual SAP.
  //
  // 🔴 Telephonic tags FIRST — see the manual-template call site.
  const autoFallbackObds = autoOrderInterims.map((o) => o.obdNumber).filter(autoReleasable);
  await applySoTagHolds(autoFallbackObds, new Date());
  await applyNoMailOrderFallback(autoFallbackObds);

  // ── CONFIRM D2 — Fetch inserted order IDs ─────────────────────────────────
  const insertedOrders = await prisma.orders.findMany({
    where:  { obdNumber: { in: confirmedObdNumbers }, batchId },
    select: { id: true, obdNumber: true },
  });
  const orderIdMap = new Map(insertedOrders.map((o) => [o.obdNumber, o.id]));

  // ── CONFIRM D2b — Auto-create delivery challans ─────────────────────────
  {
    const CHALLAN_SMU_VALUES_AUTO = ["Retail Offtake", "Decorative Projects"];

    const challanOrders = autoOrderInterims
      // D4 — no CHN for a caught OBD (slice 6).
      .filter((o) => autoReleasable(o.obdNumber))
      .filter((o) => {
        const summary = autoRawSummaries.find((s) => s.obdNumber === o.obdNumber);
        const smu = summary?.smu ?? "";
        if (!CHALLAN_SMU_VALUES_AUTO.includes(smu)) return false;
        // GUARD 3 — never auto-create a challan for an order with zero line items.
        // Last line of defence; if GUARDs 1 & 2 work this never fires.
        if (o.validLines.length === 0) {
          console.warn("[auto-import] GUARD 3 skipping zero-line challan", {
            batchId,
            batchRef,
            obdNumber: o.obdNumber,
            smu,
          });
          return false;
        }
        return true;
      })
      .map((o) => ({
        orderId: orderIdMap.get(o.obdNumber) ?? 0,
        obdNumber: o.obdNumber,
        orderDateTime: o.orderData.orderDateTime,
      }))
      .filter((o) => o.orderId > 0)
      .sort((a, b) => {
        const tA = a.orderDateTime ? new Date(a.orderDateTime as Date).getTime() : 0;
        const tB = b.orderDateTime ? new Date(b.orderDateTime as Date).getTime() : 0;
        return tA - tB;
      });

    if (challanOrders.length > 0) {
      try {
        const lastChallan = await prisma.delivery_challans.findFirst({
          orderBy: { id: "desc" },
          select: { challanNumber: true },
        });

        let nextSeq = 1;
        if (lastChallan?.challanNumber) {
          const parts = lastChallan.challanNumber.split("-");
          const lastNum = parseInt(parts[parts.length - 1], 10);
          if (!isNaN(lastNum)) nextSeq = lastNum + 1;
        }

        const year = new Date().getFullYear();

        // 2026-11-27: one createChallanForOrder call per bill — see the
        // manual-template site. One failure no longer drops the rest of the batch.
        let created = 0;
        for (const co of challanOrders) {
          try {
            await createChallanForOrder(co.orderId, () => nextSeq++, year);
            created++;
          } catch (err) {
            console.warn("[auto-import] Challan auto-creation failed for bill", { obdNumber: co.obdNumber, err });
          }
        }

        console.log(`[auto-import] Auto-challan pass: ${created}/${challanOrders.length} bill(s) attempted without error`);
      } catch (err) {
        // Baseline read failed — non-fatal
        console.error("[auto-import] Challan auto-creation failed:", err);
      }
    }
  }

  // ── CONFIRM D3 — Bulk create import_obd_query_summary ────────────────────
  //
  // SKU-grouped rollups, computed before the synchronous map below. Reuses
  // `packCatalog` from STEP C — no second catalog read on this path.
  const autoRollups = new Map<string, ArticleRollup>();
  for (const o of autoOrderInterims) {
    autoRollups.set(o.obdNumber, await rollupArticleTagsBySku(o.validLines, packCatalog));
  }

  const querySummaryData: Prisma.import_obd_query_summaryCreateManyInput[] =
    autoOrderInterims.map((o) => {
      const orderId  = orderIdMap.get(o.obdNumber) ?? 0;
      const hasLines = o.validLines.length > 0;
      const rs       = autoRawSummaries.find((s) => s.obdNumber === o.obdNumber);

      // articleTag + totalArticle — SKU-GROUPED (lib/article-tag.ts). See the
      // manual-template site above; same rule, same helper, `packCatalog` is
      // the one already loaded for this batch at STEP C.
      const { articleTag: articleTagStr, totalArticle } = autoRollups.get(o.obdNumber)
        ?? { articleTag: null, totalArticle: 0 };

      return {
        obdNumber:    o.obdNumber,
        orderId,
        totalLines:   o.validLines.length,
        totalUnitQty: hasLines ? o.totalLineQty : (rs?.totalUnitQty ?? 0),
        // Header kg less sticker lines' kg. ⚠ GAP: these lines never carry
        // totalWeight, so a sticker's kg stays inside the SAP header figure.
        totalWeight:  headerKgLessStickers(rs?.grossWeight ?? null, o.validLines) ?? 0,
        totalVolume:  hasLines ? o.totalVolume  : (rs?.volume ?? 0),
        hasTinting:   o.hasTinting,
        totalArticle,
        articleTag:   articleTagStr,
      };
    });

  try {
    await prisma.import_obd_query_summary.createMany({ data: querySummaryData });
  } catch (err) {
    await prisma.import_batches
      .update({ where: { id: batchId }, data: { status: "failed" } })
      .catch(() => undefined);
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Failed to create query summaries" },
      { status: 500 },
    );
  }

  // ── CONFIRM D4 — Bulk create order_status_logs ────────────────────────────
  const statusLogData: Prisma.order_status_logsCreateManyInput[] =
    autoOrderInterims.map((o) => ({
      orderId:     orderIdMap.get(o.obdNumber) ?? 0,
      fromStage:   null,
      toStage:     o.workflowStage,
      changedById: 1,
      note:        `Created via auto-import batch ${batchRef}`,
    }));

  try {
    await prisma.order_status_logs.createMany({ data: statusLogData });
  } catch (err) {
    await prisma.import_batches
      .update({ where: { id: batchId }, data: { status: "failed" } })
      .catch(() => undefined);
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Failed to create status logs" },
      { status: 500 },
    );
  }

  // ── CONFIRM D5 — Bulk create import_enriched_line_items ──────────────────
  // Mirror of the legacy-confirm STEP D5 (see that comment for the full
  // reasoning): `skuId` is written NULL unconditionally, and lineWeight/note
  // key off sku_master_v2 recognition. Reuses `existingSkuSet` from STEP C —
  // no extra query on this path.
  const enrichedData: Prisma.import_enriched_line_itemsCreateManyInput[] = [];
  for (const o of autoOrderInterims) {
    for (const line of o.validLines) {
      const known = existingSkuSet.has(line.skuCodeRaw);
      enrichedData.push({
        rawLineItemId: line.id,
        skuId:         null,
        unitQty:       line.unitQty,
        volumeLine:    line.volumeLine,
        lineWeight:    known ? 0 : null,
        isTinting:     line.isTinting,
        note:          known ? null : "Unknown SKU — manual mapping required",
      });
      linesEnriched++;
    }
  }

  if (enrichedData.length > 0) {
    try {
      await prisma.import_enriched_line_items.createMany({ data: enrichedData });
    } catch (err) {
      await prisma.import_batches
        .update({ where: { id: batchId }, data: { status: "failed" } })
        .catch(() => undefined);
      return NextResponse.json(
        { error: err instanceof Error ? err.message : "Failed to enrich line items" },
        { status: 500 },
      );
    }
  }

  // ── CONFIRM D6 — Update import_batches status ─────────────────────────────
  await prisma.import_batches
    .update({
      where: { id: batchId },
      data: {
        // Slice 6c — see the manual-template site.
        status:      finalBatchStatus(autoCatch.excludeAll),
        totalObds:   validSummaryIds.length,
        // See the note on the early-return update above.
        skippedObds: duplicateCount + emptyPayloadSkips.length,
        failedObds:  errorCount,
      },
    })
    .catch(() => undefined);

  // ── Step 4A — Shadow upsertObd in dry-run mode (no behaviour change) ─────
  // Gated by IMPORT_SHADOW_MODE env var, default off. Outer try/catch ensures
  // shadow can never crash the auto-import response.
  await runAutoImportShadow({
    headerRows,
    lineRows,
    existingObdSet,
    confirmedObdNumbers,
    errorObdNumbers: insertedSummaries
      .filter((s) => s.rowStatus === "error")
      .map((s) => s.obdNumber),
    batchId,
    batchRef,
  });

  return NextResponse.json({
    success:           true,
    batchRef,
    ordersCreated,
    skippedDuplicates:   duplicateCount,
    emptyPayloadSkipped: emptyPayloadSkips.length,
    errors:              errorCount,
  });
}

// ── AUTO-IMPORT v2 handlers ───────────────────────────────────────────────────
//
// Both handlers are HMAC-verified with the v2 key (auto-import-json-v1 /
// IMPORT_HMAC_SECRET_JSON). handleAutoImportCheck is read-only (pre-check).
// handleAutoImportJson delegates to processAutoImportRows() so all create logic,
// guards, challan auto-creation, and shadow runner run identically to v1.

async function handleAutoImportCheck(req: Request): Promise<NextResponse> {
  if (!verifyHmacSignatureV2(req)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }

  if (
    !body ||
    typeof body !== "object" ||
    !Array.isArray((body as Record<string, unknown>).obdNumbers)
  ) {
    return NextResponse.json({ error: "obdNumbers array is required" }, { status: 400 });
  }

  const obdNumbers = ((body as Record<string, unknown>).obdNumbers as unknown[]).filter(
    (x): x is string => typeof x === "string" && x.length > 0,
  );

  // Mirror processAutoImportRows STEP B: no isRemoved filter so soft-removed
  // OBDs are returned as "existing" — PS pre-check won't re-import them.
  const existingOrders = await prisma.orders.findMany({
    where:  { obdNumber: { in: obdNumbers } },
    select: { obdNumber: true },
  });

  return NextResponse.json({ existing: existingOrders.map((o) => o.obdNumber) });
}

async function handleAutoImportJson(req: Request): Promise<NextResponse> {
  if (!verifyHmacSignatureV2(req)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }

  if (!body || typeof body !== "object") {
    return NextResponse.json({ error: "JSON body must be an object" }, { status: 400 });
  }

  const b = body as Record<string, unknown>;

  if (!Array.isArray(b.headerRows) || !Array.isArray(b.lineRows)) {
    return NextResponse.json(
      { error: "headerRows and lineRows arrays are required" },
      { status: 400 },
    );
  }

  const headerRows = b.headerRows as RawHeaderRow[];
  const lineRows   = b.lineRows   as RawLineRow[];

  if (headerRows.length === 0) {
    return NextResponse.json({ error: "headerRows is empty" }, { status: 422 });
  }

  // `true` = skip OBDs whose payload carried no lines. auto-json only; the v1
  // `?action=auto` handler keeps the old behaviour.
  return processAutoImportRows(headerRows, lineRows, "auto-json", true);
}

// ── AUTO-IMPORT v2: patch-headers handler ────────────────────────────────────
//
// ?action=patch-headers — fills stale invoiceNo/invoiceDate (null→value only)
// and fixes orderDateTime/slot for SAP-first OBDs without a mail-order match.
// Uses the same v2 HMAC key as auto-json and check.

async function handleAutoImportPatchHeaders(req: Request): Promise<NextResponse> {
  if (!verifyHmacSignatureV2(req)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }

  if (!body || typeof body !== "object") {
    return NextResponse.json({ error: "JSON body must be an object" }, { status: 400 });
  }

  const b      = body as Record<string, unknown>;
  const dryRun = b.dryRun === true;

  if (!Array.isArray(b.patchHeaders)) {
    return NextResponse.json({ error: "patchHeaders array is required" }, { status: 400 });
  }

  const counts = {
    received:         (b.patchHeaders as unknown[]).length,
    notFound:         0,
    invoiceFilled:    0,
    timeFixed:        0,
    slotFixed:        0,
    mailOwnedSkipped: 0,
    slotOverrideKept: 0,
    noChange:         0,
    // Dispatch-window repair (Step B) — see the block in §c.
    windowFixed:      0,
    windowManualKept: 0,
    windowDeclined:   0,
  };
  const changes: { obdNumber: string; fields: string[] }[] = [];

  // Dispatch engine — windowTime ("10:30" etc.) → dispatch_slot_master.id.
  // Loaded ONCE for the whole request, exactly as applyMailOrderEnrichment does
  // (route.ts:235-239) — never per bill, and never a hardcoded id.
  const activeWindows = await prisma.dispatch_slot_master.findMany({
    where:  { isActive: true },
    select: { id: true, windowTime: true },
  });
  const windowIdByTime = new Map(activeWindows.map((w) => [w.windowTime, w.id]));

  for (const raw of b.patchHeaders as Record<string, unknown>[]) {
    const obdNumber = toStr(raw["OBD Number"]);
    if (!obdNumber) { counts.notFound++; continue; }

    // ONE read per bill — the dispatch-window repair below rides on this same
    // select rather than adding a query. Scoped to this batch's obdNumbers;
    // never a full-table scan (CORE §7.4).
    const existing = await prisma.orders.findUnique({
      where:  { obdNumber },
      select: {
        id:                 true,
        orderType:          true,
        slotToOverride:     true,
        orderDateTime:      true,
        invoiceNo:          true,
        invoiceDate:        true,
        // Dispatch-window repair inputs + the "old" half of the log line.
        smu:                true,
        dispatchStatus:     true,
        dispatchSlotSource: true,
        dispatchTargetDate: true,
        dispatchWindow:     { select: { windowTime: true } },
        customer: {
          select: { area: { select: { deliveryType: { select: { name: true } } } } },
        },
      },
    });

    if (!existing) { counts.notFound++; continue; }

    const updateData: Record<string, unknown> = {};
    const changedFields: string[]             = [];
    let invoiceTouched                        = false;

    // ── a. Invoice — fill-if-null ────────────────────────────────────────────
    const incomingInvoiceNo   = toStr(raw["InvoiceNo"])  || null;
    const incomingInvoiceDate = parseDateCell(raw["InvoiceDate"]);

    if (existing.invoiceNo === null && incomingInvoiceNo) {
      updateData.invoiceNo = incomingInvoiceNo;
      changedFields.push("invoiceNo");
      invoiceTouched = true;
    }
    if (existing.invoiceDate === null && incomingInvoiceDate !== null) {
      updateData.invoiceDate = incomingInvoiceDate;
      changedFields.push("invoiceDate");
      invoiceTouched = true;
    }

    // ── b. Mail-owned check ──────────────────────────────────────────────────
    const soNum = toStr(raw["SONum"]) || null;
    let mailOwned = false;
    if (soNum) {
      const mailOrder = await prisma.mo_orders.findFirst({
        where:   { soNumber: soNum, status: "punched" },
        orderBy: { createdAt: "desc" },
        select:  { receivedAt: true },
      });
      mailOwned = Boolean(mailOrder?.receivedAt);
    }

    // ── c. Time / slot — only if NOT mail-owned ──────────────────────────────
    if (!mailOwned) {
      const incomingDate = parseDateCell(raw["OBD Email Date"]);
      const incomingTime = toStr(raw["OBD Email Time"]) || null;
      const newDT        = mergeEmailDateTime(incomingDate, incomingTime);

      if (newDT !== null) {
        const existingMs = existing.orderDateTime?.getTime() ?? null;
        if (existingMs !== newDT.getTime()) {
          updateData.orderDateTime = newDT;
          updateData.obdEmailDate  = newDT;
          changedFields.push("orderDateTime", "obdEmailDate");
          counts.timeFixed++;
          updateData.arrivalSlotId = resolveArrivalSlotId(newDT);
          changedFields.push("arrivalSlotId");

          if (existing.orderType !== "tint") {
            if (!existing.slotToOverride) {
              const { slotId, dispatchSlot } = resolveSlot(incomingTime);
              updateData.slotId         = slotId;
              updateData.originalSlotId = slotId;
              updateData.dispatchSlot   = dispatchSlot;
              changedFields.push("slotId", "originalSlotId", "dispatchSlot");
              counts.slotFixed++;
            } else {
              counts.slotOverrideKept++;
            }
          }

          // ── DISPATCH WINDOW REPAIR (Step B) ──────────────────────────────
          //
          // This pass already repairs the CLOCK. Until now it stopped there, so
          // a manual-SAP bill kept whatever dispatch window was decided from the
          // fake 05:30 date-only punch — the arrival slot and completion slot
          // healed on this tick while the window it would actually ship in did
          // not. Recompute it here, from the CORRECTED timestamps.
          //
          // Mirrors the import call site (route.ts:365-390) exactly: same
          // resolveArrivalClocks, same scope gates inside the engine (smu /
          // dispatchStatus / delivery type), same manual guard. The gates are
          // NOT widened here — a bill the engine would not auto-slot at import
          // must not become auto-slotted by a repair pass.
          //
          // Both corrected clocks are `newDT` because that is exactly what this
          // update is about to store into orderDateTime AND obdEmailDate above,
          // so the engine sees the row as it will be, not as it was.
          if (existing.dispatchSlotSource === "manual") {
            // A human's chosen slot is never overwritten (mirrors route.ts:366).
            counts.windowManualKept++;
          } else {
            const deliveryType = existing.customer?.area?.deliveryType?.name ?? null;
            const clocks = resolveArrivalClocks(newDT, newDT);
            const slotResult = evaluateDispatchSlot({
              smu:            existing.smu,
              dispatchStatus: existing.dispatchStatus,
              deliveryType,
              emailDateTime:  clocks.emailDateTime,
              punchDateTime:  clocks.punchDateTime,
            });

            if (!slotResult.assigned) {
              // NEVER null out a slot that already exists — a decline means "no
              // opinion", not "remove what is there". Leave every dispatch field
              // untouched and let the operator keep whatever he can see.
              counts.windowDeclined++;
            } else {
              const newWindowId = windowIdByTime.get(slotResult.windowTime);
              if (newWindowId === undefined) {
                console.warn(
                  `[patch-headers][dispatch-engine] No active dispatch_slot_master row for windowTime=${slotResult.windowTime} — skipping obdNumber=${obdNumber}`,
                );
              } else {
                const oldWindow = existing.dispatchWindow?.windowTime ?? "none";
                const oldDate   = existing.dispatchTargetDate?.toISOString().slice(0, 10) ?? "none";
                const newDate   = slotResult.targetDate.toISOString().slice(0, 10);

                // FOLDED INTO THE EXISTING updateData — a second orders.update
                // per bill would fire a false "changed" on every board's
                // updatedAt live-sync marker (CORE §3 / CLAUDE_FLOOR.md §4).
                updateData.dispatchTargetDate = slotResult.targetDate;
                updateData.dispatchWindowId   = newWindowId;
                updateData.dispatchSlotRuleId = slotResult.ruleId;
                updateData.dispatchSlotSource = "auto";
                changedFields.push(
                  "dispatchTargetDate", "dispatchWindowId",
                  "dispatchSlotRuleId", "dispatchSlotSource",
                );
                counts.windowFixed++;

                console.log(
                  `[patch-headers][dispatch-engine] Re-slotted obdNumber=${obdNumber} ` +
                  `${oldDate} ${oldWindow} -> ${newDate} ${slotResult.windowTime} ` +
                  `ruleId=${slotResult.ruleId} clock=${slotResult.clockUsed} ` +
                  `effectiveDateTime=${slotResult.effectiveDateTime.toISOString()}`,
                );
              }
            }
          }
        }
      }
    } else {
      if (parseDateCell(raw["OBD Email Date"]) !== null) {
        counts.mailOwnedSkipped++;
      }
    }

    // ── d. Apply / record ────────────────────────────────────────────────────
    if (changedFields.length === 0) {
      counts.noChange++;
      continue;
    }

    if (invoiceTouched) counts.invoiceFilled++;
    changes.push({ obdNumber, fields: changedFields });

    if (!dryRun) {
      await prisma.orders.update({
        where: { id: existing.id },
        data:  updateData as Prisma.ordersUpdateInput,
      });
      // Add invoices (v27.63): mirror the fill into the seq-1 'sap' row, same
      // null-only rule. A SEPARATE table, so this is not a second orders.update
      // and does not touch the live-sync marker (see c. above). Never throws.
      if (invoiceTouched) await syncSapInvoiceRow(existing.id);
    }
  }

  return NextResponse.json({ ok: true, dryRun, counts, changes });
}

// ── AUTO-IMPORT v2: pending-invoices handler ─────────────────────────────────
//
// ?action=pending-invoices — returns OBD numbers in the given date window whose
// invoiceNo is still null.  PS tool uses this to build a targeted patch list
// without paging the full Breakwalls /data listing.

async function handleAutoImportPendingInvoices(req: Request): Promise<NextResponse> {
  if (!verifyHmacSignatureV2(req)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }

  if (!body || typeof body !== "object") {
    return NextResponse.json({ error: "JSON body must be an object" }, { status: 400 });
  }

  const b           = body as Record<string, unknown>;
  const fromDateStr = toStr(b.fromDate);
  const toDateStr   = toStr(b.toDate);

  if (!fromDateStr || !toDateStr) {
    return NextResponse.json(
      { error: "fromDate and toDate are required (yyyy-MM-dd)" },
      { status: 400 },
    );
  }

  const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
  if (!DATE_RE.test(fromDateStr) || !DATE_RE.test(toDateStr)) {
    return NextResponse.json(
      { error: "fromDate and toDate must be yyyy-MM-dd" },
      { status: 400 },
    );
  }

  const fromDate = new Date(fromDateStr + "T00:00:00.000Z");
  const toDate   = new Date(toDateStr   + "T00:00:00.000Z");

  if (isNaN(fromDate.getTime()) || isNaN(toDate.getTime())) {
    return NextResponse.json(
      { error: "fromDate or toDate is not a valid date" },
      { status: 400 },
    );
  }

  if (fromDate > toDate) {
    return NextResponse.json(
      { error: "fromDate must not be after toDate" },
      { status: 400 },
    );
  }

  const spanDays = (toDate.getTime() - fromDate.getTime()) / (1000 * 60 * 60 * 24);
  if (spanDays > 31) {
    return NextResponse.json(
      { error: `Date span of ${Math.round(spanDays)} days exceeds the 31-day safety cap` },
      { status: 400 },
    );
  }

  // toDate is inclusive: query up to the start of the day after toDate (UTC)
  const toDateExclusive = new Date(toDate.getTime() + 24 * 60 * 60 * 1000);

  const orders = await prisma.orders.findMany({
    where: {
      obdEmailDate: { gte: fromDate, lt: toDateExclusive },
      invoiceNo:    null,
      isRemoved:    false,
    },
    select: { obdNumber: true },
  });

  return NextResponse.json({
    ok:         true,
    fromDate:   fromDateStr,
    toDate:     toDateStr,
    count:      orders.length,
    obdNumbers: orders.map((o) => o.obdNumber),
  });
}

// ── AUTO-IMPORT v2: day-obds handler ─────────────────────────────────────────
//
// ?action=day-obds — read-only: count + OBD numbers whose obdEmailDate falls in
// the given window. Near-clone of pending-invoices with NO invoiceNo filter and
// NO isRemoved filter. Soft-removed orders are included DELIBERATELY (mirrors
// ?action=check, STEP B above): a soft-removed order still exists on Breakwalls,
// so excluding it here would make the PS glance see it as "missing" and try to
// re-import it forever. This is a sanctioned exemption from the CORE §3
// soft-delete-reads rule, same as the check handler.

async function handleAutoImportDayObds(req: Request): Promise<NextResponse> {
  if (!verifyHmacSignatureV2(req)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }

  if (!body || typeof body !== "object") {
    return NextResponse.json({ error: "JSON body must be an object" }, { status: 400 });
  }

  const b           = body as Record<string, unknown>;
  const fromDateStr = toStr(b.fromDate);
  const toDateStr   = toStr(b.toDate);

  if (!fromDateStr || !toDateStr) {
    return NextResponse.json(
      { error: "fromDate and toDate are required (yyyy-MM-dd)" },
      { status: 400 },
    );
  }

  const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
  if (!DATE_RE.test(fromDateStr) || !DATE_RE.test(toDateStr)) {
    return NextResponse.json(
      { error: "fromDate and toDate must be yyyy-MM-dd" },
      { status: 400 },
    );
  }

  const fromDate = new Date(fromDateStr + "T00:00:00.000Z");
  const toDate   = new Date(toDateStr   + "T00:00:00.000Z");

  if (isNaN(fromDate.getTime()) || isNaN(toDate.getTime())) {
    return NextResponse.json(
      { error: "fromDate or toDate is not a valid date" },
      { status: 400 },
    );
  }

  if (fromDate > toDate) {
    return NextResponse.json(
      { error: "fromDate must not be after toDate" },
      { status: 400 },
    );
  }

  const spanDays = (toDate.getTime() - fromDate.getTime()) / (1000 * 60 * 60 * 24);
  if (spanDays > 31) {
    return NextResponse.json(
      { error: `Date span of ${Math.round(spanDays)} days exceeds the 31-day safety cap` },
      { status: 400 },
    );
  }

  // toDate is inclusive: query up to the start of the day after toDate (UTC)
  const toDateExclusive = new Date(toDate.getTime() + 24 * 60 * 60 * 1000);

  const orders = await prisma.orders.findMany({
    where: {
      obdEmailDate: { gte: fromDate, lt: toDateExclusive },
    },
    select: { obdNumber: true },
  });

  return NextResponse.json({
    ok:         true,
    count:      orders.length,
    obdNumbers: orders.map((o) => o.obdNumber),
  });
}

// ── Main handler ──────────────────────────────────────────────────────────────

// ── SLICE 6c — Retry an import whose challan check failed ────────────────────
//
// POST /api/import/obd?action=challan-check-retry  body { batchId }
//
// An import that could not read the challan link table withheld ALL its bills from
// every release (catchChallanObds excludeAll) and flagged its batch
// (import_batches.status = CHALLAN_CHECK_FAILED_STATUS, lib/challan-orders/check-failed.ts).
// Retry finishes that import exactly as a normal one would have:
//   1. the normal catch over the batch's bills (catchChallanObds) — still unreadable →
//      503, nothing written, the flag stays;
//   2. for the bills it does NOT catch / hold / leave: the SAME release steps the import
//      runs, in the same order — mail-order enrichment (R1), Telephonic holds, the
//      no-mail fallback (R2), then CHN for the eligible ones;
//   3. the batch → "completed" — the red line clears.
// IDEMPOTENT — every step is: R2 only moves pending_support + null status, the tags claim
// once, enrichment re-applies the same mail-order facts (auto-done only from
// pending_support), createChallanForOrder returns if a CHN exists, and a batch already
// "completed" answers alreadyDone without touching anything.
//
// The batch's bills = orders.batchId (stamped on create, never changed). On the SAP /
// paste paths an existing bill PATCHED by that import keeps its own older batchId and is
// not re-run here — it was released by its own import long before.
//
// WHO: floor canEdit — the permission that already releases bills on Floor
// (/api/floor/release). Retry only completes a normal import. Sequential awaits.
async function handleChallanCheckRetry(req: Request): Promise<NextResponse> {
  const session = await auth();
  if (!session?.user) return NextResponse.json({ ok: false, error: "Unauthorized" }, { status: 401 });
  const roles = session.user.roles ?? [session.user.role];
  if (!(await checkAnyPermission(roles, "floor", "canEdit"))) {
    return NextResponse.json({ ok: false, error: "You need Floor edit access to release these bills." }, { status: 403 });
  }
  const actorId = Number(session.user.id);
  if (!Number.isInteger(actorId) || actorId <= 0) {
    return NextResponse.json({ ok: false, error: "Invalid session user id" }, { status: 500 });
  }
  const body = (await req.json().catch(() => ({}))) as { batchId?: unknown };
  const batchId = Number(body.batchId);
  if (!Number.isInteger(batchId) || batchId <= 0) {
    return NextResponse.json({ ok: false, error: "batchId is required" }, { status: 400 });
  }
  const batch = await prisma.import_batches.findUnique({ where: { id: batchId }, select: { id: true, batchRef: true, status: true } });
  if (!batch) return NextResponse.json({ ok: false, error: "Batch not found" }, { status: 404 });
  if (batch.status !== CHALLAN_CHECK_FAILED_STATUS) {
    return NextResponse.json({ ok: true, alreadyDone: true, batchRef: batch.batchRef });
  }

  const orders = await prisma.orders.findMany({
    where: { batchId, isRemoved: false, isChallanOrder: false },
    select: { id: true, obdNumber: true, soNumber: true, smu: true },
    orderBy: { id: "asc" },
  });
  const obdNumbers = orders.map((o) => o.obdNumber);

  // 1. The catch — the same call every import makes.
  const retryCatch = await catchChallanObds(obdNumbers, actorId);
  if (retryCatch.excludeAll) {
    return NextResponse.json(
      { ok: false, error: "The challan check still cannot run — nothing was released. Try again shortly." },
      { status: 503 },
    );
  }
  const releasable = orders.filter((o) => !retryCatch.excludeObds.has(o.obdNumber));
  const releasableObds = releasable.map((o) => o.obdNumber);

  // 2. The release steps, in the import's order.
  await applyMailOrderEnrichment(
    releasable.map((o) => o.soNumber).filter((so): so is string => so !== null && !retryCatch.excludeSos.has(so)),
  );
  await applySoTagHolds(releasableObds, new Date());
  await applyNoMailOrderFallback(releasableObds);

  // CHN — the import's own rule: an eligible SMU and at least one active line.
  const eligible = releasable.filter((o) => o.smu !== null && CHALLAN_ELIGIBLE_SMU.includes(o.smu));
  let chn = 0;
  if (eligible.length > 0) {
    const lastChallan = await prisma.delivery_challans.findFirst({ orderBy: { id: "desc" }, select: { challanNumber: true } });
    let nextSeq = 1;
    if (lastChallan?.challanNumber) {
      const parts = lastChallan.challanNumber.split("-");
      const lastNum = parseInt(parts[parts.length - 1], 10);
      if (!isNaN(lastNum)) nextSeq = lastNum + 1;
    }
    const year = new Date().getFullYear();
    for (const o of eligible) {
      const lines = await prisma.import_raw_line_items.count({ where: { obdNumber: o.obdNumber, lineStatus: "active" } });
      if (lines === 0) continue;
      try {
        await createChallanForOrder(o.id, () => nextSeq++, year);
        chn += 1;
      } catch (err) {
        console.error(`[challan-check-retry] CHN for ${o.obdNumber} failed`, err);
      }
    }
  }

  // 3. Done — the red line clears.
  await prisma.import_batches.update({ where: { id: batchId }, data: { status: "completed" } });
  return NextResponse.json({
    ok: true,
    batchRef: batch.batchRef,
    bills: orders.length,
    released: releasableObds.length,
    caughtOrHeld: retryCatch.excludeObds.size,
    chnAttempted: chn,
  });
}

export async function POST(req: Request): Promise<NextResponse> {
  const url = new URL(req.url, "http://localhost");
  const action = url.searchParams.get("action");

  // 🔴 MACHINE PATHS — EXEMPT FROM THE TICK BELOW, AND THEY MUST STAY ABOVE IT.
  // These six are called by the import PC's scheduled scripts, which carry no
  // session. Each handler verifies its own HMAC signature. middleware.ts lets
  // them through on the `x-import-key-id` header (auto-import-v1 /
  // auto-import-json-v1). Moving any of these below the session gate — or
  // "tidying" them into it — stops the automatic import for the whole depot:
  //   auto · check · auto-json · patch-headers · pending-invoices · day-obds
  if (action === "auto")          return handleAutoImport(req);
  if (action === "check")         return handleAutoImportCheck(req);
  if (action === "auto-json")     return handleAutoImportJson(req);
  if (action === "patch-headers")     return handleAutoImportPatchHeaders(req);
  if (action === "pending-invoices")  return handleAutoImportPendingInvoices(req);
  if (action === "day-obds")          return handleAutoImportDayObds(req);

  // 🔴 SLICE 6c — a PEOPLE path, but deliberately ABOVE the import tick below: Retry of
  // an import whose challan check failed is gated on floor canEdit (the permission that
  // releases bills on Floor), checked inside the handler with its own session read.
  if (action === "challan-check-retry") return handleChallanCheckRetry(req);

  // ── PEOPLE — one rule (owner, 2026-09-16) ──────────────────────────────────
  // The Import OBDs tick (import_obd canImport, /admin/access) decides who may
  // import. No job-title list. The same question, asked the same way, decides
  // who SEES the Import button (GET /api/import/access) and who may open /import.
  //
  // checkAnyPermission over ALL held roles, never checkPermission(primary role):
  // the latter would deny a grant held through a secondary role in role mode.
  // The admin / superuser bypass lives inside the resolver — do not add a second
  // rule here.
  //
  // JSON 401/403, not requireRole's redirect: a redirect answering a fetch()
  // reaches the modal as an HTML page, which is a confusing failure.
  const session = await auth();
  if (!session?.user) {
    return NextResponse.json({ error: "You are not signed in. Sign in again and retry the import." }, { status: 401 });
  }
  const allowed = await checkAnyPermission(
    session.user.roles ?? [session.user.role],
    "import_obd",
    "canImport",
  );
  if (!allowed) {
    return NextResponse.json(
      { error: "You don't have permission to import OBDs. Ask an admin to tick Import OBDs for you on the Access screen." },
      { status: 403 },
    );
  }

  if (action === "preview") return handlePreview(req, session!);
  if (action === "confirm") return handleConfirm(req, session!);
  if (action === "manual-sap-preview") return handleManualSapPreview(req, session!);
  if (action === "manual-sap-confirm") return handleManualSapConfirm(req, session!);
  if (action === "sap-paste-preview")  return handleSapPastePreview(req, session!);
  if (action === "sap-paste-confirm")  return handleSapPasteConfirm(req, session!);

  return NextResponse.json(
    { error: "Invalid action. Use ?action=auto, ?action=check, ?action=auto-json, ?action=patch-headers, ?action=pending-invoices, ?action=day-obds, ?action=preview, ?action=confirm, ?action=manual-sap-preview, ?action=manual-sap-confirm, ?action=sap-paste-preview, or ?action=sap-paste-confirm" },
    { status: 400 },
  );
}
