# Code update — 2026-12-02 — stock audit: condition, mfg, expiry and the count sequence

Session-end draft. **Not canon.** The main input for the owed `docs/CLAUDE_STOCK_AUDIT.md`
(see `docs/CLAUDE_CORE.md` → "7.20 Stock audit"). Code wins over this text where they differ.

---

## 1. What shipped

Stock count (phone, `/stock-count`) and stock audit (desk, `/stock-audit`). Each count entry now
carries a condition, an optional mfg month+year and an optional expiry month+year. The desk splits
totals by condition and shows each counter's entries in the order they were counted (#1, #2 …). The
XLS gains the condition columns and a line-wise sheet.

Commits on `main`, oldest first (checked with `git log --oneline`, 2026-12-02):

| Hash | Subject |
|---|---|
| `131322e7` | stock count: server side of condition + mfg + expiry (Schema v27.82) ← the step-4 server-side commit |
| `9f018885` | stock count: expiry must be later than mfg |
| `3b116921` | stock count phone: condition + mfg + expiry pickers (Schema v27.82) |
| `93479678` | stock count entry: label first, fixed footer, MRN tap grid, colours |
| `0ece9733` | stock count entry: 2-tap dates, expiry to 2030, page never scrolls |
| `98c846a9` | stock count entry: short bottom bar, one-row expiry years, grid in view |
| `3cc457ea` | stock audit desk: condition split, ledger label columns, XLS (v27.82) |
| `324311fb` | stock audit: per-counter count sequence (desk + phone) and XLS Lines sheet |
| `c337bdf2` | stock count: expiry years this year-3 .. 2030, four per row |
| `37c9ef6c` | stock count: optional batch code after Expiry (Schema v27.83) — added 2026-12-03, see §11 |

Every commit the gate named was found; none is NOT FOUND.

Mockups: `docs/mockups/stock-audit/stock-audit-desktop.html` and
`docs/mockups/stock-audit/stock-audit-mobile.html` both exist and are already tracked in git, so
nothing new was committed for them.

---

## 2. Owner decisions

- **One condition per entry:** `sound`, `leaky` or `damaged`. Mixed stock is entered as separate
  entries. Example: 50 found and 2 of them leaky → one entry of 48 Sound and one of 2 Leaky.
- **The phone requires a condition; the server does not.** The phone starts every new entry on
  Sound and goes back to Sound after each save (`components/stock-audit/count-shell.tsx:508`).
  The server takes a missing condition as NULL.
- **Mfg and expiry are optional, month + year only, with no day.** "Not on label" saves NULL.
- **Expiry is TYPED and never derived from mfg.** The reasoning is the same as the MRN note on
  `mrn_line_batches.bestBeforeMonth/Year` in `prisma/schema.prisma:3421`: shelf life varies by
  product, so a computed date would be confidently wrong.
- **Hand-typed codes that are not in the catalog are kept** (`inCatalog = false`), as before.
- **The count sequence is in the app only** (desk and phone). The XLS has no sequence column.
- **The XLS has two sheets:** sheet 1 is the per-SKU summary; sheet 2 lists every line with its
  condition, mfg and expiry.

---

## 3. Schema — v27.82

The version was minted today. Smart Flow ran the SQL in the Supabase SQL Editor and it was read
back by read-only SELECT. The record is the v27.82 entry of the §7 chain and the
"7.20 Stock audit" section in `docs/CLAUDE_CORE.md`. No `sql/` file was committed.

Five new nullable columns on `stock_audit_lines`:

| Column | Type | Prisma |
|---|---|---|
| `condition` | text | `String?` |
| `mfgMonth` | smallint | `Int? @db.SmallInt` |
| `mfgYear` | smallint | `Int? @db.SmallInt` |
| `expiryMonth` | smallint | `Int? @db.SmallInt` |
| `expiryYear` | smallint | `Int? @db.SmallInt` |

**Constraint count: SEVEN, not six.** The prompt asked for six `chk_sal_*` CHECKs, but the
read-back (quoted in CORE) has seven. Each column has a range CHECK and each date has a pair CHECK.
Verbatim live text:

```
chk_sal_condition     CHECK (((condition IS NULL) OR (condition = ANY (ARRAY['sound'::text, 'leaky'::text, 'damaged'::text]))))
chk_sal_mfg_month     CHECK ((("mfgMonth" IS NULL) OR (("mfgMonth" >= 1) AND ("mfgMonth" <= 12))))
chk_sal_mfg_year      CHECK ((("mfgYear" IS NULL) OR (("mfgYear" >= 2000) AND ("mfgYear" <= 2100))))
chk_sal_mfg_pair      CHECK ((("mfgMonth" IS NULL) = ("mfgYear" IS NULL)))
chk_sal_expiry_month  CHECK ((("expiryMonth" IS NULL) OR (("expiryMonth" >= 1) AND ("expiryMonth" <= 12))))
chk_sal_expiry_year   CHECK ((("expiryYear" IS NULL) OR (("expiryYear" >= 2000) AND ("expiryYear" <= 2100))))
chk_sal_expiry_pair   CHECK ((("expiryMonth" IS NULL) = ("expiryYear" IS NULL)))
```

No backfill was run. Every row saved before v27.82 has NULL in all five columns.

---

## 4. Server rules

- **One owner for the rules.** `lib/stock-audit/line-fields.ts` mirrors the seven CHECKs
  (`parseLineFields`, `line-fields.ts:114`) and adds two rules the DB cannot hold:
  - Mfg may not be later than the current IST month (`line-fields.ts:132`).
  - When the row has both dates, expiry must be strictly later than mfg (`line-fields.ts:170`).
  - A month always travels with its year. A half pair is refused (400), on edit too.
  - `prepareLineWrite` (`lib/stock-audit/line-write.ts`) is the one route entry point.
- **PATCH: an absent key keeps the stored value; an explicit null clears it.**
  - See `app/api/stock-count/lines/[lineId]/route.ts:52` and `:62`.
  - The expiry-after-mfg check on PATCH takes any side the body omits from the STORED row, so
    editing only one date is still checked against the other.
  - The phone sends only the fields that changed (`labelDiff`, `count-shell.tsx:417`).
- **The server accepts entries with none of the new keys.** Phones that queued entries before the
  deploy still save them; the server stores NULL.
- **The server was released before the phone, and the order mattered.** The queue is offline and
  the phone can send an entry more than once (the `clientId` replay).
  - Server first: old phones send no new keys, which the server accepts. The new phone then finds
    the columns already there.
  - Phone first: a phone would have sent condition / mfg / expiry to a server that did not know
    them.
- **My-lines GET returns removed lines only with `?withRemoved=1`**
  (`app/api/stock-count/audits/[id]/lines/route.ts:28`, `getMyLines` at
  `lib/stock-audit/queries.ts:187`).
  - The new phone asks for them so it can show removed lines greyed in the sequence.
  - The flag exists because a phone tab opened before the deploy would otherwise receive removed
    lines and draw them as live, with an Edit button whose PATCH fails.

---

## 5. Phone entry screen

All of this lives in `components/stock-audit/count-calculator.tsx`. The header comment
(`:8`–`:27`) is the layout spec.

- **Order, top to bottom, in a scrolling middle area:** "✕ Change SKU" link → SKU card →
  Condition → Mfg → Expiry.
- **Fixed bottom bar** with two short rows: a summary line, then the Qty input (about 45% wide)
  next to Submit. Qty is not auto-focused.
- **Condition buttons use the status tokens:** Sound uses `ok`, Leaky uses `warn` and Damaged uses
  `danger` (`count-calculator.tsx:75`–`:77`).
- **The month/year picker has ONE OWNER: `components/shared/month-year-picker.tsx`.**
  - It was extracted from MRN's old `DateBlock`. MRN now uses it too, at
    `components/mrn/line-sheet.tsx:530` and `:597` (`range="past"`).
  - MRN has no tests. Its behaviour is guarded by a one-off identical-render check: the old
    `DateBlock` from git and the shared picker rendered side by side, 390 outputs compared. It
    passed 390/390 under both IST and UTC after every picker change, last after `c337bdf2`.
- **Mfg range:** this year − 3 … this year, with future months disabled (`range="past"`,
  `count-calculator.tsx:314`).
- **Expiry range:** this year − 3 … `EXPIRY_LAST_YEAR` (2030), with every month open. That is
  2023–2030 today, two rows of four (`count-calculator.tsx:96`, `:152`). Expired stock can be
  recorded and shows a red "Expired" tag.
- **Two taps per date.** The grid opens on the saved year or the current IST year. Tapping a month
  saves and closes; there is no Done button. "Not on label" clears the date.
- **Opening a grid scrolls only the middle area** (`scrollBy`, never `scrollIntoView`), so the
  whole grid including "Not on label" sits above the bottom bar.

---

## 6. Keyboard — root cause

- **The cause.** `components/shared/role-layout-client.tsx:60` wraps every role page in
  `min-h-screen … pb-[76px]`, a frame of 100vh + 76px. That makes the document taller than the
  viewport. When the Qty keyboard opened, iOS scrolled the whole page to reveal the input, and the
  masthead and bottom bar went with it.
- **The fix.** `lib/hooks/use-vvh.ts` (`useVvh`, `:37`) was lifted from `/po`. It writes `--vvh`
  from `visualViewport` and adds a page-scroll lock while the entry screen is open:
  - html and body get `overflow: hidden` (`:44`–`:45`), restored exactly on release;
  - any window scroll is reset to 0 (`:49`).
  - The entry screen's root is sized to `var(--vvh)` (`count-shell.tsx:189`).

---

## 7. Desk condition columns

- **One owner for per-SKU sums:** `lib/stock-audit/summary.ts` (`summariseBySku`).
  - The desk summary (`getAuditDetail`, `queries.ts:277`) and the XLS (`getRegisterRows`,
    `queries.ts:443`) both call it.
  - No screen and no workbook adds anything up itself.
- **Total pcs counts every live line. Sound, Leaky and Damaged count only their own condition.**
  - A NULL-condition line counts in Total only, so on an old audit the three columns can add up to
    less than Total. The gap is unlabelled stock, not an error.
  - The rule is in `summary.ts` `addCondition`.
- **The totals row is summed in the browser on purpose** (`sumRows`,
  `components/stock-audit/audit-tables.tsx:129`). SKU search filters in the browser, so the totals
  must cover the rows actually shown.
- **The ledger gains columns:** Condition, Mfg and Expiry (expired in red), plus "Before / after ›".

---

## 8. Counter sequence

- **One owner for the ordering rule:** `lib/stock-audit/sequence.ts`. The desk counter view, the
  before/after panel, the ledger, the XLS tie-break and the phone's numbers all call it. Do not
  re-implement it anywhere.
- **Order** (`compareSeq`, `sequence.ts:65`):
  1. `countedAt` (the phone's clock at Submit);
  2. else `createdAt` (the server's receive time), marked "≈" on screen;
  3. then `id` ascending.
  - A still-queued phone entry has no id and sorts last among entries with the same time.
- **Seq numbers count LIVE lines only** (`sequence`, `sequence.ts:75`).
  - A removed line keeps its place, shows greyed with "Removed" and gets no number.
  - The numbers close up after a removal.
- **The phone and the desk use the same function.** `numberMyEntries` (`sequence.ts:134`, called
  at `components/stock-audit/count-submitted.tsx:176`) numbers sent and queued entries together.
  A queued entry gets its number at once and keeps it after sending (same `countedAt`), so phone and
  desk match once synced.
- **Clock flag** (`clockAheadMinutes`, `sequence.ts:89`; `CLOCK_AHEAD_LIMIT_MS`, `:55`):
  - It fires only when a line's `countedAt` is LATER than its `createdAt` by more than 5 minutes,
    meaning the phone's clock runs fast.
  - An EARLIER `countedAt` is never flagged; that is normal offline delay.
  - The flag shows the largest gap, in minutes.
- **The ledger now sorts in count order** (`getSkuLedger`, `queries.ts:354`/`:377`). It used to
  sort by `createdAt`.
- **New route:** `GET /api/stock-audit/audits/[id]/counter/[userId]`
  (`app/api/stock-audit/audits/[id]/counter/[userId]/route.ts`).
  - Gate: `stockAuditGate("canView")` (`:13`).
  - Data: `getCounterSequence` (`queries.ts:462`).
  - Screen: `components/stock-audit/counter-sequence.tsx` (`CounterSequenceView`), opened from a
    Progress row.
- **The before/after window is 5 + 5** (`seqWindow`, `sequence.ts:101`; `BeforeAfterPanel` in
  `counter-sequence.tsx`). Removed rows are included, because they are part of the shelf walk.
- **It works on old audits with no backfill.** The numbers are derived at read time and never
  stored. Lines without a `countedAt` fall back to `createdAt` and show "≈".

---

## 9. XLS

`lib/stock-audit/workbook.ts`; route `app/api/stock-audit/audits/[id]/export/route.ts`.

- **Sheet 1 "Stock count"** (`workbook.ts:66`) has 8 columns: the 5 original columns plus Sound,
  Leaky and Damaged pcs.
- **Sheet 2 "Lines"** (`workbook.ts:98`) has one row per LIVE line (`getLineRows`,
  `queries.ts:522`):
  - Columns: SKU, Description, Pack, Qty, Condition, Mfg, Expiry, Counted by, Counted at
    (dd.mm.yyyy hh:mm, IST).
  - Sorted by SKU → mfg (blank last) → counted at (`sortLineRows`, `workbook.ts:123`, using
    `compareSeq` for the time).
  - Blank values are empty cells. There is no seq column (§2).
- `xlsx` stays server-only. `workbook.ts` is imported only by the export route and its tests.
- 2026-12-04 (owner, after SA-0007): on the Lines sheet, Mfg, Expiry and Counted at are now real Excel dates, not text. Each is a number cell holding a serial, formatted `dd.mm.yyyy` (Mfg and Expiry use day 15, as MRN `formatMfgDate` does) or `dd.mm.yyyy hh:mm` (IST wall clock). They are built with plain UTC arithmetic, so the server's time zone cannot shift them. Sheet 1 and all columns are unchanged. Commit: the commit that adds this line (parent `4c52ebda`).

---

## 10. History — do not revert

- 2026-12-02 — The expiry range went:
  - −5…+5 as native selects (`3b116921`);
  - future-only (`93479678`);
  - last year…2030 (`0ece9733`);
  - this year − 3…2030 (`c337bdf2`).

  Expired stock must be recordable. Do not revert.
- 2026-12-02 — Mfg and expiry were native `<select>` dropdowns for one commit (`3b116921`). They
  were replaced by the MRN-style tap grid (`93479678`). Do not revert.
- 2026-12-02 — Qty sat at the top with Submit inline. It moved to the fixed bottom bar because
  counters skipped the condition. Do not revert.
- 2026-12-02 — The clock warning first flagged any gap over 10 minutes, in either direction. It
  was narrowed to "phone ahead by more than 5 minutes" because offline delay caused false alarms.
  Do not revert.
- 2026-12-02 — Removed lines first kept their seq number. Now they get no number, so phone and
  desk always match. Do not revert.

---

## 11. Batch code (2026-12-03)

Commit `37c9ef6c` (2026-12-03), Schema **v27.83**. Smart Flow ran the SQL in the Supabase SQL
Editor and it was read back by read-only SELECT the same day. The record is the v27.83 entry of
the §7 chain in `docs/CLAUDE_CORE.md`. No `sql/` file was committed.

- **Column:** `stock_audit_lines."batchCode"` text, nullable (Prisma `batchCode String?`).
- **Constraint**, verbatim from CORE:

  ```
  chk_sal_batch_code CHECK ((("batchCode" IS NULL) OR ((length("batchCode") >= 1) AND (length("batchCode") <= 30))))
  ```

- The table now has 20 columns, 16 constraints and 6 indexes. `batchCode` was NULL on all
  2,699 live lines; no backfill was run.

**Owner decisions**

- The batch code is optional.
- It is typed free text, in a box right after Expiry on the entry screen.
- It is trimmed and then UPPERCASED. Blank after the trim saves NULL. At most 30 characters;
  more is refused with 400 INVALID (field `batchCode`).
- It is blank again after each Submit, as the dates are. An edit opens with the saved value.

**One owner for the cleanup:** `normaliseBatchCode` in `lib/stock-audit/line-fields.ts`.
- The server reaches it only through `parseLineFields`, which `prepareLineWrite`
  (`lib/stock-audit/line-write.ts`) calls. No route touches `batchCode` itself.
- The phone uses the same function on the entry screen, and through `labelOf` when it reads
  queued entries and stored lines back.
- The server is the authority.

**Same rules as mfg / expiry (§4):**
- POST without the key saves NULL. Entries queued on phones before the deploy still save.
- PATCH without the key keeps the stored value. An explicit null clears it.
- The `clientId` replay check is still the first thing POST does.
- It is the sixth `LabelValues` field, so the queue, `labelDiff` and old saved queues pick it up
  with no extra code. An old entry without it loads and sends with NULL.

**Where it shows**

- Phone, Submitted tab: "Batch {code}" after Mfg / Exp. Hidden when there is no code.
- Phone, entry bottom bar summary line: "· B {code}", last on the line. The line truncates, so on
  a narrow phone with long dates the code may be cut off.
- Desk: a Batch column after Expiry in the SKU ledger and in the full counter sequence ("—" when
  there is no code). The Before / after panel is unchanged (`SeqTable` `showBatch`).
- XLS: the **Lines sheet only**, a "Batch code" column right after Expiry.
  - It is a TEXT cell, so `0801` keeps its leading zero. No code gives an empty cell.
  - The sort is unchanged.
- **Sheet 1 "Stock count" is unchanged**, because one SKU can have many batches. A per-SKU row
  has no single batch to show.

**Keyboard:** focusing the box scrolls only the middle area (again after the keyboard shrinks
`--vvh`), so the box sits above the bottom bar. The page lock in `lib/hooks/use-vvh.ts` was not
touched.

**Verification:**
- `test:stock-audit` passes 103/103 (12 new).
- `npx tsc --noEmit` passes.
- No screen was viewed (no login). The owner's phone hand-test is the check.

---

## Verification at session end

- `test:stock-audit` passes 91/91: `line-fields`, `summary`, `workbook`, `sequence` and
  `queue-core`.
- `npx tsc --noEmit` passes.
- The MRN identical-render check passes 390/390 (IST and UTC).
- No phone or desk screen was viewed. There was no login: the dev server points at production. No
  visual claims are made; the owner's phone hand-test is the check.
