# Code update — staff screens: old (Saturn) code search, folded duplicates, inactive safety net · 2026-12-06

Follows `code-discovery-2026-12-06-customer-code-switch.md` (§B rows 8–9, 13, 23–30; §D 3 and 6) and
the three earlier code updates of the day: order pages `6275bcf4`, mail-order match `9bb5da23`,
challan same-dealer `70478c60`.

**Commit:** see the session report. **Not pushed** (the owner pushes). No schema change. Email
builders untouched; fixtures still 115 / 499 bytes.

## Shared helpers (`lib/customers/saturn-codes.ts`)

- **`resolveSaturnCode(code)`** turns an OLD code into the ACTIVE dealer it belongs to now,
  `{ id, customerCode (NEW), customerName }` or null:
  1. the row whose `saturnCustomerCode` = code, if it is active;
  2. if that row is inactive and listed in **`customer_dedupe_map`** (`"oldId" → "keepId"`), the
     keepId row, if active. For example `768119` (81049305, inactive) → `81042472` Delight Paints.

  `customer_dedupe_map` is a live table **not in schema.prisma**. It is read with a parameterised
  `$queryRaw` and no model is added. It held 4 rows on 2026-12-06.
  - **Note: this helper did NOT exist before this commit.** The challan prompt assumed it did; the
    mail-order commit had inlined the lookup. `customer-match.ts` step 0c now calls it, so mail
    orders also resolve folded duplicates (`matchCustomer("768119")` returns exact `81042472`).
- **`loadInactiveCodes()` / `loadInactiveCodesSafe(label)`** return the codes of every inactive
  master row (7 live) in one read per request. The `Safe` form returns an empty set on failure, so
  lists behave as before.

## What changed

### A. Customer master (`/admin/customers` → `components/admin/customers-split-view.tsx`)

- **Header chip:** now `CustomerCodeLine`, showing "OLD → NEW".
- **New read-only "Saturn code" field** under Customer code / Customer name, showing "—" when null,
  with the hint "Old code · reference only".
  - It is **not in the form state**, so no save can send it.
  - Both server schemas (`createSchema`, `patchSchema`) are plain `z.object`, which drops unknown
    keys anyway.
- **Type:** `CustomerFull.saturnCustomerCode?` in `components/admin/customer-sheet.tsx`. GET
  `[id]` already returned it, because it uses `include`, which returns every scalar column.
- **Search** (`app/api/admin/customers/route.ts`) also matches `saturnCustomerCode`. Inactive
  customers stay listed, with their badge.
- **Bug fixed:** the search OR and the delivery-type OR shared one `OR` key, so with both set the
  delivery-type OR silently replaced the search. Both are now under `AND`.
  - The `prisma.$transaction` in that GET was left as is → ROADMAP "Admin — master data".
- **Not changed:**
  - `/dispatcher/customers` renders `customers-table.tsx`, a simple table with no detail form.
  - `customer-sheet.tsx` is only imported for its constants and type; it is never rendered.

### B. Staff searches (all still return the NEW code)

| Search | Change |
|---|---|
| Floor + Tint manager ship-to (`lib/floor/ship-to.ts` `searchShipTo`) | OR `saturnCustomerCode` contains; still active-only |
| Billing ship-to (`app/api/billing/ship-to-search/route.ts`) | the same |
| Tint manager find (`app/api/tint/manager/find/route.ts`) | the candidate query matches `customer.saturnCustomerCode`; the in-memory code views include it. Old bills already matched by their old ship-to / bill-to text |
| Shade master admin search (`app/api/admin/shades/route.ts`) | shades are stored under NEW codes. An old-code search finds the matching master codes (cap 50) and adds `shipToCustomerId IN (...)` |
| Sampling library search (`app/api/sampling-library/route.ts`) | OR `dpm."saturnCustomerCode" ILIKE` (found in the sweep, owner: include) |
| Mail-orders manual pick (`app/api/mail-orders/customers/search/route.ts`) | a full 6–7 digit old code of a folded duplicate now lists the kept dealer through `resolveSaturnCode` |

### C. Re-parenting orphan orders

- **`app/api/admin/customers/[id]/route.ts`:** on save, orphans whose `shipToCustomerId` is the
  customer's NEW **or** OLD code are re-parented. Live: 52 orphans, 0 with an old code.
- **`lib/customers/create-customer.ts:115` is unchanged and not reachable.** A newly created row
  never has a Saturn code: no create path, form or CSV sets it.

### D. Tint

- **`shop-delivery`:** the SAP bill-to text is looked up by `customerCode` first, exactly as
  before. Then `resolveSaturnCode`, which is active-only.
  - ⚠ The prompt said "active only, as today", but **today's code has no `isActive` check** on the
    new-code lookup. That was kept unchanged; only the old-code fallback is active-only.
- **`/api/tint/operator/shades` GET/POST is unreachable, so unchanged.** It has no caller:
  `tint-operator-content.tsx` says the legacy preload "is gone". The operator now uses
  `/api/sampling-library/suggest`, which is keyed by `siteId` (the row id), so it survives the swap.
  There are 0 shade rows under an old code; all 127 were already re-keyed.

### E. Ship-to override (`lib/mail-orders/delivery-match.ts`)

"Same customer, not an override" is now `sameDealer(mainCustomerCode, match)`, with
`saturnCustomerCode` added to the select. In practice the main code is always new already, because
both match paths read re-keyed tables. This is belt and braces.

### F. Inactive safety net

| Where | Behaviour |
|---|---|
| `/api/order/data`, `/api/place-order/data` | a keyword code whose master row is inactive is not listed. A lookup failure lists everything, as before |
| `lib/so-order/catalogue.ts` | the same, but it throws on any error, as it already did by design. Cache key → `so-lab-catalogue-v3` |
| `customer-match.ts` 0a | an inactive keyword code is "not found", so it continues to 0b/0c, which are active-only |
| `customer-match.ts` name scoring | inactive codes are removed before scoring, so they also leave the rarity table |
| Mail-orders manual search | inactive keyword rows are skipped |
| Learned guard 4 (`ingest/route.ts`) | an inactive code fails the guard. Learned **boost** candidates also drop inactive codes (owner default) |
| Admin customer list | unchanged: still shows inactive customers with the badge |

Live on 2026-12-06:
- 3 keyword-list codes have an inactive master row: 81043814, 81085819, 81087736.
- No learned row points at an inactive code.
- Delight Paints now lists once, as 81042472.

## Verification

- `npx tsc --noEmit` passes.
- `npx tsx scripts/po-v2-email-fixtures.ts`: PASS, 115 / 499 bytes, unchanged.
- Scratch read-only checks (not committed): **17/17 PASS**.
  - **Searches for old code 102425:**
    - Floor/Tint ship-to → `81049550`.
    - Billing ship-to (same where) → `81049550`.
    - Admin list search with the delivery-type filter (AND) → `81049550`.
    - Tint find candidate query → Mohan Colour Co's orders.
  - **Shades:** admin search for old `793877` (Jainam Paints) → its 6 shades under `81038675`.
    Mohan Colour Co has no shades, so another dealer was used.
  - **Sampling-library:** the saturn ILIKE runs.
  - **Old-code resolution:** `768119` → `81042472` (via `customer_dedupe_map`), `110780` →
    `81042472`, `102425` → `81049550`.
  - **Inactive set:** 7 codes; it contains 81039179 and not 81042472.
  - **`/api/order/data`:** 81039179 is absent and 81042472 present, so Delight appears once. The
    3 inactive keyword codes are dropped (880 dealers).
  - **Mail-order matching:**
    - `matchCustomer`: `768119` → exact 81042472; `81039179` → unmatched; `81043814` → unmatched;
      `102425` → exact 81049550.
    - A name search for "SHIVAM HARDWARE AND PLYWOOD CENTRE" never returns the inactive 81043814.

## Still open (not changed here)

- **Order-page search on a folded duplicate's old code:** /po2, /po, /place-order and /so-lab
  search the `saturnCode` carried in the list. That is the KEPT row's own old code, e.g. `110780`
  for Delight. Typing `768119` there finds nothing. The fix would be to carry the folded old codes
  in the payload; owner's call.
- **A waiting challan link points at an inactive customer:** SO `1111111111` → ORB-2026-00009 →
  81049305.
- **The customer CSV importer still checks only `customerCode`** (discovery §E). An old-code row
  would create a duplicate customer.
- **Admin customers list** `prisma.$transaction` → ROADMAP.

## Owner check list (Claude Code cannot log in)

1. `/admin/customers`, open Mohan Colour Co: the header shows `102425 → 81049550`, and the
   "Saturn code" field reads `102425`, greyed and not editable. Save, then re-open: it is unchanged.
2. `/admin/customers` search `102425` → Mohan Colour Co. Search `102425` together with a
   delivery-type filter → still found.
3. Floor ship-to change and Billing ship-to ✎ search `102425` → Mohan Colour Co, picked with
   `81049550`.
4. Tint manager Find `102425` → Mohan Colour Co's bills.
5. `/po2` search "Delight" → one dealer (81042472).
6. Mail-orders manual pick search `768119` → Delight Paints 81042472.
