# Code update — mail orders: match a dealer by OLD code or by a master-only new code · 2026-12-06

Follows `code-discovery-2026-12-06-customer-code-switch.md` (§B rows 10–15) and
`code-update-2026-12-06-order-pages-old-code.md` (commit `6275bcf4`). Context: the JSW code switch is
live. `delivery_point_master."customerCode"` holds the new 8-digit code, `"saturnCustomerCode"` the
old 6–7 digit one. Parser v7.5.1 sends 6–8 digit codes.

**Commit:** see the session report. **Not pushed** — the owner pushes.
No schema change, no parser change, no learned-match change. Backfill NOT run (owner decision).

## Why this was needed: matches were already WRONG, not just missing

Live, read-only, 2026-12-06: Suraj Hardware (`3637325 → 81039464`) has **no row in
`mo_customer_keywords`**, and never had one. So every "Order-Suraj hardware-3637325" missed the code
lookup. Name scoring then matched it **exact to `550769`, Suraj Treaders (Bharuch)**, a different
dealer. That happened on six orders: 15425, 15920, 16315, 16708, 21229 and 21292, the last two on
2026-11-30. All six are punched, and none was rewritten.

Of 2,275 customers with a JSW code, only 813 have keyword rows. 1,629 active master dealers with
numeric codes have none.

## What changed

### `matchCustomer` Step 0: lookup order (`lib/mail-orders/customer-match.ts`)

1. **0a:** code as-is in `mo_customer_keywords`. Unchanged.
2. **0b:** `delivery_point_master."customerCode" = code`, active only. This is a new code whose
   dealer is not on the keyword list. Trace: `code X -> X (master)`.
3. **0c:** `delivery_point_master."saturnCustomerCode" = code`, active only (one row max, partial
   unique index). This is an OLD code. The keyword list is re-checked with the NEW code first; if
   there is a row, its name wins. Otherwise the master's `customerName` is used.
   - Trace: `code 102425 -> 81049550 (saturn)`.
   - Or, when the dealer is not on the keyword list: `code 3637325 -> 81039464 (saturn, master)`.
4. Otherwise name scoring runs **exactly as before**: on the name part if there is one, else on
   the whole input.

Steps 0b and 0c return `exact` with the NEW code. **The old code is never returned or stored.**

**Guards:**
- **6–8 digits only.** Every real SAP/JSW code has 6, 7 or 8 digits. The master also holds `0`
  (DUMMY) and one 10-digit phone number used as a code (`9099972504`, Ajay Shah). A phone number in
  a subject must never become an exact dealer.
- **`isActive` only**, the same rule as `delivery-match.ts`. Four 8-digit rows are inactive.
- **A failure in 0b/0c is caught and logged**, and then name scoring runs. It can't turn a nameable
  order into `unmatched`.
- **Cost:** 0, 1 or 3 extra reads, only when 0a misses.

**One function covers every path.** The subject code (`ingest/route.ts:156-162`), the body code
(`:170-177`) and `backfill-customers` all call `matchCustomer`. The learned match (`:194-296`) does
not: it strips codes and matches by name only, so it is unchanged.

### Mail-orders manual dealer search (`app/api/mail-orders/customers/search/route.ts`)

The keyword query is unchanged. A **digits-only** query that leaves room under the cap of 20 then
adds:
- master rows whose NEW code starts with the query;
- then master rows whose OLD code starts with the query.

Both are active only, 6–8 digit codes only, and NEW codes only. A dealer that is on the keyword list
keeps its keyword name, area, delivery type and route. A master-only dealer gets its master name and
area name, with `null` delivery type and route. A failure keeps the keyword results.

## Downstream of an exact match: what a master-only dealer gets

| Consumer | Assumes a keyword row? | Master-only dealer |
|---|---|---|
| Ingest learned guard 4 (`ingest/route.ts:236`) | yes | **Not reached.** The learned path runs only when the match is NOT exact. If the dealer were picked manually and learned later, guard 4 fails and the order is only boosted to `multiple`, as for any other non-keyword code. |
| Ingest learned boost name lookup (`:275`) | yes | Same: only on non-exact matches. |
| `GET /api/mail-orders` area / deliveryType / route (`route.ts:190-205, 272-279`) | joined from keywords | `customerArea`, `customerDeliveryType` and `customerRoute` come out **null**. The code already uses `lookup?.x ?? null`, so nothing throws. |
| `GET /api/mail-orders` key dealer + area id (`route.ts:226-240`) | no, reads the **master** | Works normally. |
| Table view (`mail-orders-table.tsx:921-923`) | no | `smartTitleCase(null)` returns `""`; the delivery dot shows its default colour. |
| Review / Bill-to card (`bill-to-card.tsx:58-59`) | no | Area and region are hidden when null. |
| Ship-to override (`delivery-match.ts`) | no, master by name | Unchanged. Compares against the new code. |
| Mail-orders marker (`marker/route.ts`) | no | Unchanged. |
| Daily email template (`email-template.ts`) | no | Prints `customerCode`, the new code. |
| SAP OBD enrichment | joins on `soNumber`, not the dealer code | Unchanged. |
| Manual pick (`[id]/customer/route.ts`) | no | Writes the picked code. With "save keyword" it CREATES the keyword row, which over time puts master-only dealers onto the list. |

**Known gap (harmless):** a master-only dealer's order shows no area, route or delivery type on the
mail-orders board. The fix is data: add the dealer to `mo_customer_keywords` through
`docs/runbooks/customer-intake.sql` via Smart Flow.

## Verification

- `npx tsc --noEmit` passes.
- Scratch test against live data (`matchCustomer` only reads; not committed):

| Subject | Result |
|---|---|
| `Order-3637325` | exact `81039464` Suraj Hardware (saturn, master) |
| `Order-Suraj hardware-3637325` | exact `81039464` Suraj Hardware; previously `550769` Suraj Treaders |
| `Order-81039464` | exact `81039464` (master) |
| `Order-102425` | exact `81049550` MOHAN COLOUR CO (saturn) |
| `FW: Order:102425 Mohan Colour Co` | exact `81049550` (saturn) |
| `Order-81049550` | exact `81049550` (keywords, unchanged) |
| `Order-614946` (keyword dealer with no JSW code) | exact `614946` (unchanged) |
| `Order-9099972504` (phone-number code) | unmatched (guard holds) |
| `Order-Suraj Treaders` | exact `81033783` (name scoring unchanged) |

- Manual search, master step replicated read-only:
  - `3637325` lists `81039464` Suraj Hardware (Ved Road).
  - `102425` lists `81049550` Mohan Colour Co.
  - `8103946` lists `81039464`.
  - `90999` lists nothing.

## Backfill: not run (agreed)

`backfill-customers` re-matches EVERY order with match status null or unmatched, of any age: 393
rows from 2026-04-13 to 2026-11-29, of which 377 are punched and 16 pending. It reads the subject
only. Running it would rewrite codes on bills already in SAP. It wouldn't touch the six wrong
Suraj matches, which are `exact`. All 6 orders received today were exact on 8-digit codes.

## Docs vs code (the code wins)

`CLAUDE_MAIL_ORDERS.md §5` says "Code prefix → exact lookup" against keywords only. Steps 0b and 0c
are not in canon yet. This draft is the record until the next canon pass.

## Test list for the owner

1. Email "Order-3637325" (old code only): exact, `81039464` Suraj Hardware saved.
2. Email "Order-Suraj hardware-3637325": exact by code, `81039464`, **not** Suraj Treaders.
3. Email "Order-102425": exact, `81049550` Mohan Colour Co.
4. Email with a NEW code, "Order-81049550" and "Order-81039464": exact as today. The second goes
   through the master.
5. Mail-orders manual dealer search `3637325`: lists Suraj Hardware with `81039464`. Search `102425`:
   lists Mohan Colour Co with `81049550`.
6. A customer with no JSW code, ordered by its code (e.g. `614946`): exact, as today.
7. On the board, Suraj Hardware's row shows no area or route (expected) until a keyword row is
   added.
