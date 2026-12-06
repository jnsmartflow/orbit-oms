# Code update — challan dealer checks: the same dealer under its old or new code · 2026-12-06

Follows `code-discovery-2026-12-06-customer-code-switch.md` (§B rows 20–22, §E risk 2). Context: the
JSW code switch is live. `delivery_point_master."customerCode"` holds the new 8-digit code and
`"saturnCustomerCode"` the old one. Bills, OBDs and mail orders from before the switch keep the old
code as text.

**Commit:** see the session report. **Not pushed**; the owner pushes. No schema change and no route
change.

## What changed

**New helper:** `sameDealer(code, customer)` in `lib/customers/old-code.ts`. It is pure. It trims
the code and returns true when it equals the customer's `customerCode` or a non-empty
`saturnCustomerCode`. A null or empty code returns false.

| # | Where | Before | Now |
|---|---|---|---|
| a | `lib/challan-orders/reconcile.ts` S6-1 dealer check. Runs on every OBD import (`catchChallanObds`), on SO paste and on Retry | SAP bill-to text `!==` the challan customer's code → **HOLD** + status log + invoice-row mirror | `!sameDealer(billTo, orb.customer)`; the select gains `saturnCustomerCode`. A genuinely different dealer still holds exactly as before |
| b | `lib/challan-orders/alerts.ts` `DEALER_MISMATCH` (computed live on every GET; nothing stored, so no dedupe keys) | the same `!==` | the same `sameDealer` rule |
| c | `lib/challan-orders/links.ts` F1b SO-paste guard | `mo_orders.customerCode !==` the challan customer's code → **409** warning | `!sameDealer(...)`. A mail order punched before the switch (old code) no longer warns |
| d | `lib/challan-orders/create.ts` bill-to | `findUnique({customerCode})` → `CUSTOMER_NOT_FOUND` | `findPointByCode`: the new code first; only when there is no row, the old code. The returned row carries the NEW code, so everything stored (`customerId`, `customerCode`, `billToCustomerId`, `shipToCustomerId`, header file text) is new |
| e | `create.ts` "Another dealer" ship-to | the same `findUnique`; "same as billing" when code text equalled the bill-to code | the same `findPointByCode`. Same-as-billing is now decided **by row id**, so the billing dealer's old code counts as same-as-billing |
| f | `lib/challan-orders/board.ts` board search | `customer.customerCode = q` | also `customer.saturnCustomerCode = q`, so typing an old code finds the challan |

**Active rule (unchanged, from the code):** a row is looked up by code, then refused if there is no
row or `!isActive`. A new-code row that is inactive is refused with no retry by old code; old and
new codes never collide.

**Untouched:** `dispatchStatus` logic, alert kinds, alert and refusal wording, the hold note, and
everything outside the challan flow.

## Plan item 3: the 4 live `challan_linked` orders (read-only SELECT, 2026-12-06)

| OBD | Challan | SAP bill-to (stored) | Challan customer: new / old code |
|---|---|---|---|
| 9110858419 | ORB-2026-00010 | 110780 | 81042472 / 110780 (Delight Paints) |
| 9110806429 | ORB-2026-00011 | 110780 | 81042472 / 110780 |
| 9110791774 | ORB-2026-00012 | 110780 | 81042472 / 110780 |
| 1234567890 | ORB-2026-00005 | 737556 | 81040907 / 737556 |

All four carry the OLD code as SAP bill-to. They would **not** have been held even by the old code:
- `reconcileSo` skips an OBD already at `challan_linked` before the dealer check.
- `loadChallanAlerts` excludes `challan_linked`.

The real exposure was an uncaught OBD imported before the switch (old bill-to) being retried or
re-imported, and a pre-switch mail order on SO paste. Both are fixed here. OBD/SO `1234567890` and
the waiting SO `1111111111` look like test rows.

## Verification

- `npx tsc --noEmit` passes.
- Scratch check (read-only, not committed). It ran `sameDealer` and the S6-1 decision against the
  live customer of ORB-2026-00010 (Delight Paints, `81042472` / `110780`):

| Bill-to | Result |
|---|---|
| new code `81042472` | match (catch) |
| old code `110780` | match (catch) |
| `" 110780 "` with spaces | match (catch) |
| another dealer's new code `81049550` | HOLD + DEALER_MISMATCH |
| another dealer's old code `102425` | HOLD + DEALER_MISMATCH |
| null (no summary) | match (catch), as before |
| dealer with no JSW code, same code | match (catch) |

  Also: `sameDealer("")` is false, and a lookup by old code `110780` finds `81042472`, active.

## Owner check list (Claude Code cannot log in)

1. Billing → Challan orders tab: the 4 linked orders show no new `DEALER_MISMATCH` after
   tomorrow's imports.
2. Create a challan by typing a dealer's OLD code (e.g. `110780`): the dealer is found and saved
   with the NEW code (`81042472`).
3. Paste an SO for a challan where the mail order carries the old code: no 409 warning.
4. Search the challan board for `110780`: the Delight Paints challans are listed.
