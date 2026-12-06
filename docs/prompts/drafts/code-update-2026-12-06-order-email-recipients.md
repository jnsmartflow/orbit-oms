# Code update — order email recipients: To JSW depot, CC the parser inbox · 2026-12-06

Owner decision 2026-12-06. Order emails from the live order pages now go:

- **To:** `v_surat.depot@jsw.in`, the JSW depot inbox
- **CC:** `surat.order@outlook.com`, the mail-order parser inbox. Orders now arrive there directly;
  the AkzoNobel inbox `surat.depot@akzonobel.com` and its auto-forward are gone.

**Commit:** see the session report. **Not pushed**; the owner pushes. The subject and body are
unchanged. The parser and the mail-orders server code were not touched.

## What changed

All order pages send by **mailto link**; there is no server send anywhere.

| Page | Before | Now |
|---|---|---|
| /place-order (desktop) | To akzonobel, CC parser (`buildMailtoUrl`) | `buildMailtoUrl` → `buildOrderMailtoUrl`: To JSW, CC parser |
| /po | its own local `ORDER_TO` = akzonobel, **no CC**, inline mailto at Send and Send again | both send lines → `buildOrderMailtoUrl`. The local constant is deleted |
| /po2 + /po9 | To akzonobel (imported), **no CC** ("NO CC" by design) | `buildV2MailtoUrl` → `buildOrderMailtoUrl` |
| /so-lab | `SO_TEST_ORDER_TO` (owner's test inbox), no CC | **unchanged** (owner decision): test orders must not reach the parser until phase D |

**New:** `lib/place-order/recipients.ts` holds `ORDER_TO`, `ORDER_CC` and
`buildOrderMailtoUrl(subject, body)`. That function returns
`mailto:TO?cc=CC&subject=…&body=…`, with every value run through `encodeURIComponent` and no spaces.
It's the same shape /place-order used before.

**Changed:**
- `lib/place-order/email.ts`: its two constants become a re-export from `recipients.ts`, so the
  existing import paths still work. `buildMailtoUrl` delegates.
- `app/po/po-page.tsx`: the local constant is removed, and both send lines use the shared builder.
- `app/po2/v2-email.ts`: delegates. The "NO CC" comment is replaced. `recipients.ts` is documented
  under **containment exception 2**, next to `email.ts`, as a read-only import that is pure with no
  imports of its own.
- `app/(place-order)/place-order/components/send-confirm-overlay.tsx`: the confirm panel now shows
  a **CC** row under To. Display only.

## Verification

- `npx tsc --noEmit` passes.
- `npx tsx scripts/po-v2-email-fixtures.ts`: PASS, `F1_BYTES = 115`, `F2_BYTES = 499`, unchanged.
  The fixture imports only `buildV2Email` (subject and body), never the mailto URL, so recipients
  are not part of it.
- Scratch check (not committed): the /po2, /place-order and /po builders were each parsed with
  `new URL`.
  - Each has path `v_surat.depot@jsw.in` and `cc` = `surat.order@outlook.com`.
  - Subject and body round-trip exactly.
  - There are no spaces and no "akzonobel".
  - /so-lab still opens the test inbox with no CC.
- `grep akzonobel` over `app/`, `lib/` and `components/` now hits only the history comment in
  `recipients.ts`.

## ⚠ Watch on the first send: duplicates

If `v_surat.depot@jsw.in` itself **auto-forwards** to `surat.order@outlook.com`, the parser inbox
gets two copies (the CC and the forward), and /mail-orders may show the order twice. The fix is on
the mailbox side (remove the forward). Dropping the CC in `recipients.ts` is the fallback.

## Canon lines to change at consolidation (not edited here)

- **`docs/CLAUDE_CORE.md:1831` (§8):** "Order recipient: /po + /place-order send orders to
  surat.depot@akzonobel.com (AkzoNobel inbox auto-forwards to surat.order@outlook.com …)".
  - Becomes: /po, /po2, /po9 and /place-order send To `v_surat.depot@jsw.in`, CC
    `surat.order@outlook.com` (`lib/place-order/recipients.ts`), with no forward.
- **`docs/CLAUDE_PLACE_ORDER.md:14`:** "Order recipient (live): … all send to
  surat.depot@akzonobel.com (… auto-forwards …)". Same rewrite; add "all four carry the CC now".
- **`docs/CLAUDE_PLACE_ORDER.md:434` (§11):** "Recipient (live constants ORDER_TO): /po
  (po-page.tsx:96, its own local const), /place-order (email.ts:61) and /po2//po9 (import …)".
  - Becomes: one module, `lib/place-order/recipients.ts`; /po's local const is gone. /so-lab keeps
    `SO_TEST_ORDER_TO`.
- **`docs/CLAUDE_MAIL_ORDERS.md:12` (§1):** "Parser inbox unchanged … Place-Order surfaces now send
  to surat.depot@akzonobel.com, which auto-forwards …". Becomes: the parser inbox is CC'd directly
  on every order-page email, with no forward.
- **`CLAUDE_PO2.md`:** the containment exception 2 entry gains `lib/place-order/recipients.ts`, and
  any "/po2 sends without CC" line is retired.

## Owner test list

1. **/po2 (phone):** send one test order. The mail app opens with To `v_surat.depot@jsw.in` and CC
   `surat.order@outlook.com`; subject and body look as before.
2. **/po (phone):** the same, and also "Send again" from Sent.
3. **/place-order (desktop):** the confirm panel shows To and CC rows. Outlook opens with both.
4. **/mail-orders:** each of the three orders appears **once**. If one appears twice, see
   "Watch on the first send".
5. **/so-lab:** still opens the test inbox (no CC). Unchanged on purpose.
