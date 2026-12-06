# Code update — order pages: old (Saturn) code search, arrow display, phone remap · 2026-12-06

Follows `code-discovery-2026-12-06-customer-code-switch.md` (§B rows 18–19, §C). Context: the JSW
code switch data swap is live. `delivery_point_master."customerCode"` is the new 8-digit JSW code;
`"saturnCustomerCode"` holds the old 6–7 digit code (NULL for the 234 customers without a JSW code).

**Commit:** `6275bcf4` (code + this draft); this hash line added in a docs follow-up commit.
Schema: no DDL in this change. `saturnCustomerCode` was added live by the data swap; this commit
only hand-mirrors it into `prisma/schema.prisma` + `npx prisma generate`.

## What changed, for a salesman

On **/po2, /po9, /so-lab, /po and /place-order**:

1. **Search finds a dealer by its OLD code**, using the same rule each page already applies to the
   new code.
   - /po2 and /so-lab: code-prefix tier + code-substring tier.
   - /po: `includes`.
   - /place-order: digits → `includes`.
   - Typing `102425` lists Mohan Colour Co (now `81049550`).
2. **The old code is shown grey before the new one: `102425 → 81049550 · ADAJAN`.**
   - Where: dealer list rows, starred rows, /po favourites, /place-order recents, the ship-to
     pickers, and the checkout / selected-dealer headers.
   - The line never wraps: both codes are `shrink-0`, and only the area truncates.
   - Dealers without a JSW code look exactly as before.
3. **The order email carries ONLY the new code.** Every email builder reads `.code` and `.name`
   only; none references `saturnCode` (checked by grep and by a scratch test, see Verification).
4. **Phone storage is remapped once, on page load, after the dealer list arrives.**
   - What changes: a stored code that is no longer in the list but IS someone's old code becomes
     the fresh list entry (new code, current name and area).
   - Stars are de-duplicated after the remap: an old star and a new star of the same dealer become
     one, and the newest is kept.
   - A code found in neither list is left untouched.
   - Each key is written at most once, only if something changed. All storage access stays wrapped
     and never throws.

| Page | Keys remapped | Where |
|---|---|---|
| /po2 + /po9 (shared keys, one remap) | `po2_starred_dealers`, `po2_starred_shipto`, `po2_draft`, `po2_saved_drafts`, `po2_sent_orders` | `remapStoredCodes` in `app/po2/v2-storage.ts`, called from `po-v2-page.tsx` `fetchData` before the live draft is restored |
| /po2 legacy seed keys | `po2_fav_customers`, `po2_my_dealers` | **not rewritten** (decision 3): kept as backup copies. Stars seeded from them are remapped |
| /so-lab | none on the phone | the server is the source of truth and its stars were re-keyed in the data swap. A draft with an old code is corrected **in memory** on open (`applySnapshot` → `remapSnapshotCodes`); the next save stores the new code (decision 4) |
| /po | `orbitoms_po_draft`, `po_recent_customers`, `po_fav_customers`, `po_saved_drafts`, `po_sent_orders` | `remapPoLocalCodes` in `po-page.tsx` + `remapFavCodes` / `remapSavedDraftCodes` / `remapSentOrderCodes`, called after the `/api/order/data` fetch. The restored order already in state is corrected too |
| /place-order | `place_order_recent_customers`, `orbitoms_place_order_draft_v2` (keyed by code → re-keyed; the newer of two drafts for one dealer wins) | `remapRecentCodes`, `remapDraftCodes`, called after the `/api/place-order/data` fetch |

Free-text ship-to (/po and /place-order store `"Name (code)"`): a trailing `(old code)` becomes
`Fresh Name (new code)` only when that old code is a known `saturnCode` (decision 6).

5. **Last-order recall (/place-order).** If there is no `mo_orders` row for the new code in the
   last 30 days, the route also tries the dealer's `saturnCustomerCode`. That costs two extra reads,
   only on a miss. Mail orders received before the switch keep the old code, so this carries the
   first month.

## Files

**New:**
- `lib/customers/saturn-codes.ts`: `loadSaturnByCode()` returns new code → old code in **one**
  `findMany`. `loadSaturnByCodeSafe()` returns an empty map on error, for the two public routes.
- `lib/customers/old-code.ts`: pure and import-free:
  - `SHOW_OLD_CODE_ARROW`, `oldCodeToShow`
  - `saturnIncludes`, `saturnStartsWith`
  - `buildCodeIndex`, `remapTarget`, `remapCodeRows`, `remapOrderSnapshot`, `remapShipToText`
  - `plainCustomer`
- `components/shared/customer-code-line.tsx`: `CustomerCodeLine`, the one renderer.

**Server:**
- `prisma/schema.prisma`: adds `saturnCustomerCode String?` (no `@unique`: the live index is
  partial).
- `app/api/order/data/route.ts`, `app/api/place-order/data/route.ts`: add `saturnCode` per
  customer. Any failure in the old-code lookup gives `null` codes, never an empty catalogue. The
  existing 200-with-empty-arrays error path is unchanged.
- `lib/so-order/catalogue.ts`: adds `saturnCode`. It still throws on any error (it answers 503 by
  design, not 200-with-empty — the code differs from the prompt here, and the code was kept).
- `app/api/so-lab/catalogue/route.ts`: cache key `so-lab-catalogue-v1` → `v2`, so no cached
  payload without `saturnCode` is served for up to 10 min after deploy.
- `app/api/place-order/last-order/[customerCode]/route.ts`: the old-code fallback.

**/po2:**
- `v2-data.ts`: `ApiCustomer.saturnCode?`; search tiers.
- `customer-list.tsx`: rows; starred rows look up their old code from the list.
- `review-screen.tsx`: checkout header.
- `v2-storage.ts`: `snapshotOf` stores `{name, code, area}` only; `remapSnapshotCodes`,
  `remapStoredCodes`.
- `po-v2-page.tsx`: remap call; `applySnapshot` borrows `saturnCode` from the list for display;
  header documents **containment exception 3**.

**/so-lab:** the same set in `app/so-lab/_board/`. `so-storage.ts` has the strip + an in-memory
`remapSnapshotCodes` only, because its snapshots are SENT TO THE SERVER.

**/po:** `app/po/po-page.tsx`.

**/place-order:**
- `types.ts`: `Customer.saturnCode?`.
- `components/customer-search.tsx`, `components/cart-panel.tsx`, `components/recent-customers.tsx`,
  `place-order-page.tsx`.
- `lib/place-order/{fav-customers,recents,saved-drafts,sent-orders,draft-storage}.ts`: one remap
  function each. The three order writers now store `plainCustomer(...)`, so `saturnCode` never
  enters storage.

## Rules worth knowing

- **Containment exception 3 (/po2 and /so-lab).** `lib/customers/old-code.ts` and
  `components/shared/customer-code-line.tsx` are imported read-only. They are shared on purpose:
  the arrow can only come off with one switch if there is one copy. Keep both pure.
- **Colours.** The old code and arrow use the page's existing muted token: `FAINT` on /po2 and
  /so-lab, `text-gray-400` (CLAUDE_UI "text muted") on /po and /place-order. No new colours.
  - ⚠ On rows whose new code is already `text-gray-400` (the /po and /place-order search
    dropdowns, the /place-order cart header), old and new are the same grey. The arrow is what
    separates them there.
- **No `saturnCode` in storage or on the wire.** Stored orders, stars, favourites and recents hold
  `{name, code, area}` only. Rows that need the old code for display look it up from the live list
  by code.

## 🔴 The 3-month display removal (planned ~March 2027)

Set `SHOW_OLD_CODE_ARROW = false` in `lib/customers/old-code.ts`. That is the whole change: every
line renders exactly as it did before the switch.

**Do NOT remove** old-code search (`saturnIncludes` / `saturnStartsWith`), the storage remap or the
last-order fallback. The owner's rule is that old-code SEARCH stays forever, and a phone can sit
unopened for months.

## 🔴 P0 note: the public payload now carries old codes too

`/api/order/data` is unauthenticated (ROADMAP P0, `CLAUDE_PO2.md §12`). It now returns
`saturnCode` beside every `code`, so both generations of every dealer code are public. This change
does not touch the route's access; the P0 stands and now covers this field as well.

## Verification

- `npx tsc --noEmit` passes.
- `npx tsx scripts/po-v2-email-fixtures.ts`: **PASS**, `F1_BYTES = 115`, `F2_BYTES = 499`,
  unchanged.
- Scratch test (not committed): a dealer object carrying `saturnCode: "102425"` was fed through:
  - `buildV2Email` (/po2), the /so-lab `buildV2Email`, `buildSubject`, and `buildEmail`
    (/place-order).
  - All four subject and body pairs contain `81049550` and never `102425` or the ship-to's old
    code.
  - Also passed:
    - `searchCustomers(list, "102425")` ranks Mohan Colour Co first.
    - `"LAKHANI PAINTS (103300)"` remaps to `"Lakhani Paints (81040001)"`.
    - Star remap de-duplicates and keeps unknown codes.
    - A non-JSW dealer's snapshot is returned untouched (same object).
- `grep -i saturn` over the three email builder files returns nothing. /po's inline
  `buildEmailParts` reads `customer.code` only (`po-page.tsx:119-195`).
- Live (read-only): 2,275 of 2,509 master rows carry `saturnCustomerCode`, under the partial unique
  index `delivery_point_master_saturncustomercode_key`. 813 of the 871 keyword-table codes have one.
  `102425 → 81049550` = Mohan Colour Co.

## Hand-test list (for the owner; Claude Code cannot log in)

1. **/po2**: search `102425`. Mohan Colour Co shows `102425 → 81049550 · ADAJAN`.
2. **/po2**: search `Mohan`. The same rows show the arrow.
3. **/po2**: a dealer starred BEFORE today now shows the new code. Starring it again does not
   create a duplicate.
4. **/po2**: the checkout header shows the arrow. The sent email's Bill To has ONLY `81049550`.
5. **/po** (old page) and **/place-order**: the same search, display and email checks. Also on
   /place-order: Last order recall still shows the pre-switch order for that dealer.
6. **/so-lab**: the same checks.
7. A dealer with no JSW code shows exactly as before (no arrow).
8. At 360px width (/po2 dealer row, long area name): the area truncates; neither code is cut.
