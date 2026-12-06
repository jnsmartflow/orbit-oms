// 🔴 THE SECOND DOCUMENTED CONTAINMENT EXCEPTION.
//
// v2 IMPORTS the email builders from lib/place-order/email.ts, read-only.
// Nothing in lib/ is modified. They are imported and NOT reimplemented — not
// the " - " name/pack separator, not the U+2007 figure-space line-number pad,
// not emailCase's KEEP_CAPS_3 rules. Copying any of that would drift from /po
// the first time somebody edits the original, and the drift would be silent:
// the mail still sends, the parser just stops recognising the product.
//
// This file is the MIRROR of app/po/po-page.tsx's `buildEmailParts` (:120-195)
// and its send line (:1956), reproduced field for field against v2's state.
import {
  ORDER_TO, buildSubject, emailLineLabel, renderOrderBody,
  type OrderBodyBill, type OrderBodyLine,
} from "@/lib/place-order/email";
// Exception 2 also covers lib/place-order/recipients.ts (2026-12-06): the ONE
// To + CC for every live order page, imported read-only. Pure, no imports.
import { buildOrderMailtoUrl } from "@/lib/place-order/recipients";
import type { ApiCustomer, V2CartLine, V2Order } from "./v2-data";

export { ORDER_TO };

/**
 * Subject + body for the current v2 order, byte-identical to what /po would
 * send for the same menu rows.
 *
 * Field-for-field against po-page.tsx's buildEmailParts:
 *
 *  Bill To  — `${name} (${code})`, exactly its billTo expression.
 *  Ship To  — NULL when shipping to the billing dealer. /po models this as
 *             free text and strips "same as billing" in resolvedShipTo();
 *             v2 models it as a customer-or-null, so the null IS the default
 *             and there is no string to strip. When it is a different dealer
 *             the value is `${name} (${code})` — the shape Parse-AppBody's
 *             SHIPTO branch reads, and the shape the parser test fixtures use.
 *  Dispatch — "Call to " + callTarget when Call; the enum verbatim when
 *             Urgent; NULL on Normal, which drops the line.
 *  Remark   — the four marker literals, Cross carrying its depot. Lowercase,
 *             unlike the subject's capitalised prefix. That split is real.
 *  Note     — notes.trim() || null.
 *  name     — emailLineLabel(product, baseColour, subProduct) off the MENU
 *             ROW. Never our tile label.
 *  packs    — `${label}*${qty}` joined by ", ". An ASTERISK, not the "×" the
 *             review screen displays. packOrder is already in /po's emitted
 *             order: the payload sorts packs with the same KG-last/ML-ascending
 *             comparator (route.ts:21-28) that po-page's sortPackEntries uses.
 *
 * SINGLE BILL, label null — renderOrderBody prints a "Bill n" header only for
 * two or more, so a single bill emits the blank line and the numbered items.
 */
export function buildV2Email(args: {
  dealer: ApiCustomer | null;
  shipTo: ApiCustomer | null;
  lines:  V2CartLine[];
  order:  V2Order;
}): { subject: string; body: string; valid: boolean } {
  const { dealer, shipTo, lines, order } = args;
  const name = dealer?.name ?? "";
  const code = dealer?.code ?? "";

  const billTo = (name || code)
    ? (name && code ? `${name} (${code})` : (name || code))
    : null;

  const shipToText =
    dealer && shipTo && shipTo.code !== dealer.code
      ? `${shipTo.name} (${shipTo.code})`
      : null;

  const dispatchText =
    order.dispatch === "Call"     ? "Call to " + order.callTarget
    : order.dispatch !== "Normal" ? order.dispatch
    :                               null;

  const crossDepot = order.crossDepot.trim() || null;
  const remarkText =
    order.marker === "Cross Delivery" ? `Cross billing from ${crossDepot ?? ""}`.trim()
    : order.marker === "Truck"        ? "Truck order"
    : order.marker === "Bounce"       ? "Bounce order"
    : order.marker === "DTS"          ? "DTS order"
    :                                   null;

  const note = order.notes.trim() || null;

  const itemLines: OrderBodyLine[] = lines.map((line) => ({
    name: emailLineLabel(line.product, line.baseColour, line.subProduct),
    packString: line.packOrder
      .filter((label) => (line.qtys[label] ?? 0) > 0)
      .map((label) => `${label}*${line.qtys[label]}`)
      .join(", "),
  }));

  const bills: OrderBodyBill[] = itemLines.length > 0
    ? [{ label: null, lines: itemLines }]
    : [];

  const body = renderOrderBody({
    billTo, shipTo: shipToText, dispatch: dispatchText, remark: remarkText, note, bills,
  });
  const subject = buildSubject(dealer, order.marker, crossDepot);

  return { subject, body, valid: !!dealer && itemLines.length > 0 };
}

/**
 * To v_surat.depot@jsw.in, CC surat.order@outlook.com (the parser inbox) —
 * the shared recipients every live order page uses since 2026-12-06
 * (lib/place-order/recipients.ts). Until then /po2 sent To the AkzoNobel inbox
 * with NO cc. Subject and body pass through untouched.
 */
export function buildV2MailtoUrl(subject: string, body: string): string {
  return buildOrderMailtoUrl(subject, body);
}
