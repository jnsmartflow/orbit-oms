// lib/place-order/recipients.ts — WHO an order email goes to. ONE source for
// every live order page: /po2 + /po9, /po and /place-order (owner decision,
// 2026-12-06).
//
//   To: v_surat.depot@jsw.in    — the JSW depot inbox.
//   CC: surat.order@outlook.com — the mail-order PARSER inbox. Orders now
//       arrive there directly; the old AkzoNobel inbox
//       (surat.depot@akzonobel.com) and its auto-forward are gone.
//
// 🔴 /so-lab is NOT on this list. It still sends to SO_TEST_ORDER_TO (its own
// v2-email.ts) so test orders never reach the parser — until phase D.
//
// 🔴 /po2 CONTAINMENT: v2-email.ts imports this file read-only (exception 2,
// beside lib/place-order/email.ts). Keep it pure — constants + one string
// builder, no imports.
//
// Changes ONLY the mailto address part. Subject and body are built elsewhere
// and are passed through untouched.

export const ORDER_TO = "v_surat.depot@jsw.in";
export const ORDER_CC = "surat.order@outlook.com";

/**
 * mailto:TO?cc=CC&subject=…&body=… — every value encodeURIComponent'd, no
 * spaces. The shape desktop /place-order has used since before the switch;
 * Android Gmail, iOS Mail and desktop Outlook all read cc from it.
 */
export function buildOrderMailtoUrl(subject: string, body: string): string {
  return `mailto:${ORDER_TO}`
    + `?cc=${encodeURIComponent(ORDER_CC)}`
    + `&subject=${encodeURIComponent(subject)}`
    + `&body=${encodeURIComponent(body)}`;
}
