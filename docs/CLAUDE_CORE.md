# CLAUDE_CORE.md — OrbitOMS Core
# v160 · Schema v27.85 · December 2026 · updated 2026-12-10 · Lives in: orbit-oms/docs/
# Load with: CLAUDE.md (repo root) + docs/CLAUDE_UI.md

---

## 1. What this app is

Depot-level order management for a paint distribution company (JSW Dulux, formerly Akzo Nobel India). Single depot, Surat. Two parallel pipelines:

- **OBD pipeline:** SAP import (XLS / JSON auto-import / clipboard paste) → a non-tint bill with no mail order is released straight to picking at import (`applyNoMailOrderFallback`, owner `CLAUDE_IMPORT.md §2.1`); a tint bill goes through tinting and releases itself on completion (`CLAUDE_TINT.md §2`); a held bill waits on the Floor desk (`/floor`, `CLAUDE_FLOOR.md`) → picking (`/picking`) → loads planned as trips on the Floor trip desk (`CLAUDE_FLOOR_TRIPS.md`) → vehicle dispatch
- **Mail order pipeline:** Forwarded email parsing → SKU enrichment → SAP punching → SO number capture → dispatch data flows back to OBD

Plus three standalone modules:
- **Place Order** (`/place-order`) — depot phone-order entry; **`/po`** public mobile equivalent (`/order`, the original public page, retired 2026-07-27 — `archive/2026-07-order/`)
- **Attendance** (`/attendance`) — check-in/out PWA with OT workflow
- **Sampling Library** (`/tint/sampling-library`) — digital paper register, shade recipes + usage history

Internal tool. Role-based access. Scale: ~100-200 OBDs/day, ~150+ mail orders/day, ~25-35 dispatch plans/day. Live at https://orbitoms.in.

---

## 2. Tech stack (locked)

| Layer | Choice |
|---|---|
| Framework | Next.js 14 App Router |
| Language | TypeScript (strict) |
| Styling | Tailwind + shadcn/ui |
| ORM | Prisma |
| Database | Supabase (PostgreSQL) |
| Auth | NextAuth.js v5 |
| Host | Vercel |
| Package manager | npm |
| XLS | `xlsx` npm package |
| Storage | Supabase Storage (attendance selfies, private bucket) |
| Icons (PWA) | `@resvg/resvg-js` (devDep) |

Never introduce new libraries without being asked.

---

## 3. Engineering rules — non-negotiable

- Never `prisma db push`. Schema changes via Supabase SQL Editor + `npx prisma generate`.
- `npx prisma db pull` fails locally with P1001 (Supabase direct host is IPv6-only; depot ISP is IPv4-only). Workflow: ALTER in Supabase SQL Editor → hand-edit `prisma/schema.prisma` to match → `npx prisma generate`.
- **Read-only SELECTs against production are ALLOWED and encouraged** (`DATABASE_URL`, the pooler, works — only `db pull`'s DIRECT_URL host is unreachable): verify claims about live data instead of inferring them. `SELECT` / `information_schema` / `pg_catalog` only — **never** INSERT/UPDATE/DELETE/ALTER/DROP. Every write, schema or data, still goes through Smart Flow in the Supabase SQL Editor. Show the query and label it read-only.
- Never `prisma.$transaction`. Use sequential awaits.
- Never delete files unless explicitly instructed.
- All API routes: `export const dynamic = 'force-dynamic'`
- `npx tsc --noEmit` passes before commit.
- Supabase columns are camelCase (no `@map`).
- Vercel region: `bom1`.
- Auth: `lib/auth.ts` (Node) vs `auth.config.ts` (Edge). Do not merge.
- `@page` CSS: top-level in globals.css, never nested.
- DB passwords: no `@`, `#`, `$` (breaks URL parsing).
- `Array.from()` around Set/Map iterators.
- All commits go directly to `main`. No feature branches, no PR workflow. Smoke-test locally before push.
- **Commit ≠ deploy.** Vercel builds from `origin/main`. A local commit on `main` is NOT live until `git push origin main`. DB reseeds run against Supabase directly and are independent of code deploy — easy to land schema/data changes without the code that uses them. Always finish a session with both a code push AND a verification that the new behaviour shows on production.
- **A `router.refresh()` is DISCARDED by a history pop — never pair the two.** Next's router action queue gives navigations priority: an `ACTION_NAVIGATE`/`ACTION_RESTORE` — which is what a `history.back()` becomes — marks any *pending* action `discarded = true`, so its result is never applied (`node_modules/next/dist/shared/lib/router/action-queue.js`). Only a discarded **server action** gets the `needsRefresh` rescue; a plain `router.refresh()` gets nothing. **Symptom:** any screen that closes an overlay via `history.back()` AND refreshes through the router silently loses that refresh, and shows stale data until some unrelated later refresh happens to win. **THE FIX IS NOT TIMING.** Two attempts to order the calls shipped — awaiting the pop, then a deferred flag plus an edge effect — and **both looked green in `tsc` and in the build while the bug stayed live on production**; the ordering belongs to React's and Next's schedulers, not to us, so no amount of re-sequencing at the call site can win it. **The fix is a client `fetch` + `setState`:** it never enters that queue and cannot be discarded — which is why a sibling screen doing the identical pop after its own write never had the bug at all. First hit: the picker "My Picks" face (`4f9d1324` introduced the pop, `9941bedb` failed to fix it, `570b7078` fixed it) — behaviour in `CLAUDE_PICKING.md §5.4`, not restated here. **No type-check, lint or build catches this. Only a device does.**
- PowerShell on depot PC: PS 5.1. `[BitConverter]::ToString($h).Replace("-","").ToLower()` (not `[Convert]::ToHexString()`). `Invoke-WebRequest -UseBasicParsing` (not `Invoke-RestMethod`). `$x = default; try { $x = expr } catch { $x = fallback }` — never `$x = try {...} catch {...}` (PS7+ only).
- Parser files UTF-8 with BOM for non-ASCII chars.
- Google Maps URLs: `https://www.google.com/maps?q=LAT,LONG`. Never `place_id:` format.
- HMAC-signed auto-import: the LIVE path signs with fixed string `"auto-import-json-v1"` (`IMPORT_HMAC_SECRET_JSON`); `"auto-import-v1"` (`IMPORT_HMAC_SECRET`) belongs to the v1 multipart handler — wired but with zero batch evidence ever; retire-or-keep is a ROADMAP owner decision. Both timestamp-free (avoids PC clock drift). *(Corrected 2026-08-05 — this line named only the dead v1 string.)*
- `<UniversalHeader />` is mandatory for all boards. No custom headers — except the TWO named exceptions in `CLAUDE_UI.md §6` (`/floor`, `/freight-trips`), each with its reason written there.
- `page.tsx` pattern: bare `<ComponentName />`, no wrapper div, no title.
- Fixed table standard (`CLAUDE_UI.md §40`) for ALL data tables.
- Sidebar role: always `session.user.role` — never hardcoded.
- **A status STRING is not an enum — never retype the literal, import the vocabulary.** Most status columns here (`tint_assignments.status`, `order_splits.status`, `mrn.status`, `ci_returns.status`, `pick_assignments.status`) are plain Prisma `String`s. Several carry no database CHECK at all, so **a wrong literal is never rejected — it silently matches nothing**, and a filter written on it looks like it works forever. This is not hypothetical: `status: { not: "done" }` sat in FOUR live tint routes for over a year meaning "not finished", while the finished value was `tinting_done` and `"done"` had never been written once — so the predicate matched every row ever created (found and fixed 2026-09-05/06; account in `CLAUDE_TINT.md §1.4`). It had swept dead `skipped` rows into a `cancelled` `updateMany` and put one OBD in two operators' reorder queues. **The rule:** each module's status vocabulary gets ONE exported constant (`lib/tint/assignment-status.ts` is the reference implementation, naming each value's write site), and every route imports it. A hand-typed status string in a `where` is a defect waiting for the row that would have matched.
- **Soft-delete reads:** every `orders` list/find adds `where: { isRemoved: false }`. Every `delivery_challans` list adds `where: { isVoided: false }` — EXCEPT challan sequence-number allocation, which MUST include voided rows to avoid collision.
- **Voided challan audit surface:** challan list/detail uses `OR: [{ isRemoved: false }, { isRemoved: true, challan: { isVoided: true } }]` so Chandresh still sees voided-challan rows for removed OBDs.
- **Partial unique index reconcile pattern (P2002):** when a partial unique index enforces "exactly one row of a kind per parent" (e.g. one Primary SO per customer), reconcile loops MUST demote-then-promote, never promote-then-demote. Pre-clear all rows of the constrained kind to a non-conflicting state (one `updateMany`) before running the main upsert loop. Drops role-comparison optimisations — safer than carrying stale-cache bugs.
- **Seed is source of truth.** Any structural/taxonomy/grouping change applied directly to a live DB will be wiped by the next wipe-and-reseed. All such changes must go into the seed script (the durable source). Direct-to-DB ALTERs are acceptable for hot fixes ONLY when paired with the matching seed edit.
- **Never fuzzy-match site names.** Site name suffixes like "FACE" / phase numbers distinguish genuinely different sites. Stripping or fuzzy-matching risks linking the wrong site. For backfill, prefer OBD→order→customerId resolution over name-based matches.
- **`Date.parse()` on an offset-less ISO date-time is read in the HOST's timezone — normalise before parsing.** Per the ES spec, `"2026-07-30T18:45:00"` (no `Z`, no `±HH:MM`) is **local** time, while a date-ONLY string (`"2026-07-30"`) is UTC. This is harmless while a date rule runs only on Vercel (UTC), and breaks the moment the same rule ALSO runs in a browser on a depot phone in **Asia/Kolkata**: the two hosts disagree by **5.5 hours**, so the same row lands in a different IST day depending on which one evaluated it — and **only near midnight**, so it passes every daytime test and every test written on one host. Safe inputs, which is why this is rare rather than constant: real `Date` objects (Prisma) and any string carrying `Z` or an offset (JSON and RSC payloads always emit one). An offset-less string must be normalised to UTC first — reference implementation `pickedAtMs()` in `lib/picking/picker-split.ts`. ⚠ **The trigger is "this logic now runs in two places", NOT "this logic is new"** — moving an existing, correct, server-side date rule to the client is exactly when it bites, and the rule itself will not have changed a character.
- **OneDrive + Next.js stale `.next` symptom:** `Error: Cannot find module './NNNN.js'` + `missing required error components, refreshing...`. Fix: stop the dev server, `taskkill /F /IM node.exe`, `rmdir /s /q .next`, restart. Pause OneDrive sync if `rmdir` hits a permission error.
- **Stop the dev server before any git operation in this repo.** Same OneDrive file-lock reason as above.
- **Picking live-sync is READ-ONLY — it adds no `orders.update`.** The 15s change-marker (`CLAUDE_PICKING.md §10`) only READS (`COUNT` + `MAX(orders.updatedAt)` via `buildPickingWhere`); do not assume the poll writes. And **never add a second `orders.update` to any picking path** (e.g. a notification trigger) — the marker keys on `MAX(orders.updatedAt)`, so an extra write fires a false "changed" on every board.

---

## 4. Infrastructure

**Domain:** orbitoms.in (Namecheap). DNS: A `@` → Vercel IP, CNAME `www` → Vercel DNS. SSL auto-provisioned. `orbitoms.in` redirects to `www.orbitoms.in`.

**Hosting:** Vercel Hobby. Production = `main` branch. Region `bom1` Mumbai. Vercel auto-deploys on push to `main`.

**Database:** Supabase Pro ($25/mo, never pauses). Region `ap-south-1`. Pooler: Transaction mode, port 6543, pool size 15, max clients 200. DIRECT_URL on port 5432 for `prisma generate`.

**Database runtime settings — applied to production 2026-09-08, written down here for the first time.** All three were set at **ROLE** level via the Supabase SQL Editor, and the role level is not a stylistic choice: **`ALTER DATABASE … SET` is REFUSED on Supabase** (permission denied — you do not own the database), and the alternative Supabase documents needs the Supabase CLI with `--experimental`. `ALTER ROLE` works and is the practical route.

| Setting | Applied to | Value | Why |
|---|---|---|---|
| `log_min_duration_statement` | `postgres`, `authenticator` | `'2000'` | Slow queries (>2s) are now logged. Before this, nothing recorded which query was slow. Both roles, because the app reaches Postgres as one and PostgREST as the other. |
| `statement_timeout` | `postgres` | `'30s'` | 🔴 **Before this the app's role had NO timeout at all**, while `anon`/`authenticated`/`authenticator` carried 3s/8s/8s. An app query could run unbounded — **a 300-second one appears in the 2026-09-07 outage log**. |

> **Escape hatch for maintenance.** A long migration or backfill will now be killed at 30s. Run
> `SET statement_timeout = 0;` **first, in the same SQL Editor tab** — it is session-scoped, so it
> applies to the statements that follow it in that tab and nothing else.

🔴 **LANDMINE — restarting Supabase WIPES `pg_stat_statements`.** The view is in-memory; a restart
resets it to empty and there is no warning and no recovery. On **2026-09-07 the restart destroyed the
only record of which query was slow during the outage, and the outage is unexplained as a direct
result** — the diagnosis was thrown away by the act of trying to fix the problem. **Capture the query
diary BEFORE any restart**, not after: `SELECT query, calls, total_exec_time, mean_exec_time, rows
FROM pg_stat_statements ORDER BY total_exec_time DESC LIMIT 50;` into a file. Same discipline applies
to `pg_stat_user_tables` counters, which also reset. Restarting is often the right move — just never
the *first* one.

**Env vars (Vercel):** `DATABASE_URL`, `DIRECT_URL`, `NEXTAUTH_SECRET`, `NEXTAUTH_URL` (https://www.orbitoms.in), `IMPORT_HMAC_SECRET` (v1 multipart auto path), `IMPORT_HMAC_SECRET_JSON` (v2 JSON auto path: `?action=auto-json` / `check` / `patch-headers` / `pending-invoices` — the path the live Auto-Import runs on), `MAIL_ORDER_HMAC_SECRET`, `CRON_SECRET`, `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`.

**Local codebase:** `C:\Users\HP\OneDrive\VS Code\orbit-oms` · GitHub `jnsmartflow/orbit-oms`. Working branch: `main`.

**Depot PC PowerShell tools (outside git):**

| Tool | Location | Schedule | Purpose |
|---|---|---|---|
| `Parse-MailOrders` (**V7 line** — repo copy `docs/Parser/Parse-MailOrders-V7.ps1` v7.3.0; live PC ≥v7.2, version ruling owned by `CLAUDE_MAIL_ORDERS.md §3`) | `C:\Users\HP\OneDrive\VS Code\mail-orders\` — the MAIL PC | continuous | Forwarded email parser. Outlook COM. Dedup via `processed_ids_fw.json`. *(Row named "v6_5" until 2026-08-05.)* |
| **`Auto-Import-v2.ps1`** (pure JSON; internal stamp "v1.0") | `F:\VS Code\OBD-Import Tool v2\` — **on the import PC, unverifiable from the depot PC**; repo copy `docs/Powershell/Auto-Import-v2.ps1` | **LIVE** — ~10-min timer; batches observed 08:15–22:52 IST, none on Sundays | SAP OBD fetch via Breakwalls FormGetData JSON → `?action=auto-json` (HMAC `auto-import-json-v1` / `IMPORT_HMAC_SECRET_JSON`; batches stamp `[auto-import] auto-json`), plus `check` + `patch-headers`/`pending-invoices`. Resumed 2026-06-20. ⚠ Corrected 2026-08-04 (second pass): this row previously named `Auto-Import.ps1` "v2.0" — that file is the **v1 multipart** script (**zero batches ever**; "v2.0" = Tool v2, not the pipeline) and may or may not still run on the import PC. Detail: `CLAUDE_IMPORT.md §10`. |
| `Watch-Import-V2.ps1` | `F:\VS Code\OBD-Import Tool v2\` | manual | Cycle summary watcher. Supports `-Today` and `-Date YYYY-MM-DD` modes. |
| `Pull-TripReport.ps1` (added to this table 2026-09-08 — it had never been listed) | `C:\Users\HP\OneDrive\Automation\Orbit\nts trip report\` — ⚠ **OneDrive-synced**, so `settings.txt`'s service-role key and NTS credentials replicate to Microsoft's cloud | **LIVE** — a hand-opened window, **not** a scheduled task (verified 2026-09-08); loops every **61-65s**, not 60s | NTS trip mirror → `mirror_trip_report_today`. 🔴 **The host actually running it is UNKNOWN** — not this machine, which has no such process and a log dead since 2026-09-01 while production stays 60s fresh. **No `.ps1` change can be deployed until it is named.** ⚠ An obsolete pre-2026-07-06 copy also sits at `C:\Users\HP\OneDrive\VS Code\nts trip report\nts trip report\` and must not be run. Both: `CLAUDE_TRIP_REPORT.md §7` |

**Auto-Import v2 state files** (in `Master\`): `yesterday-recovery-state.txt`, `pending-upload.txt`, `last-spec-call.txt`, `last-noise-call.txt`, `obd-tally-<date>.txt`, `session-cookie.txt` (4-hour cache), `daily-state.txt`. ExecutionTimeLimit on `2_Auto_Import` scheduler task is `PT5M`. Repetition interval `PT10M`, `StopAtDurationEnd=false`.

**Monitoring:** `/api/health` for manual checks. `vercel.json` currently defines **2 daily cron jobs** — attendance rollover (`35 18 * * *`) + photo purge (`30 20 * * *`), both `/api/cron/*`, bearer-auth via `lib/cron-auth.ts` (re-read in `vercel.json` 2026-09-19: unchanged).

**`next.config.mjs` rewrites and redirects:** `/demo` → `/order-demo.html`, and **`/.well-known/assetlinks.json` → `/assetlinks.json`** (Android Digital Asset Links for the TWA: a `public/.well-known/` folder is not served, so the file sits at a normal path and the required URL is rewritten onto it — the config comment records the 2026-08-12 live 404 that proved it; do not move it back). Redirects: `/tint/manager/ti-report` and `/ti-report` → `/reports?r=ti-report`.

**Vercel cron limits — CORRECTED 2026-07-22 (Vercel docs + Jan-2026 changelog):** the old "2 cron schedules, Hobby tier cap" wording was wrong on both count and cap. The per-project job COUNT cap was lifted to **100 on all plans** (the per-team "2 on Hobby" cap is GONE) — **count is no longer the constraint.** The binding constraint on **Hobby is CADENCE: crons run at most ONCE PER DAY** — any more-frequent expression **FAILS AT DEPLOY**, and firing is only guaranteed within the specified hour (a `01:00` job may fire any time before `02:00`), UTC only. **Consequence: freeing a "slot" does NOT enable a frequent job.** A sub-daily schedule (e.g. the deferred 10-minute picking-supervisor timer, `CLAUDE_NOTIFICATIONS.md §7`) needs an **EXTERNAL trigger** — the planned depot-PC PowerShell doorbell — or Vercel Pro. Do not re-attempt a frequent Vercel cron on Hobby.

---

## 5. Roles and users

> ## 🔴 READ THIS BEFORE ANYTHING ELSE IN §5 — THE MODEL CHANGED ON 2026-09-04
>
> **Access comes from `user_page_access`, one row per (user, page key).** Not from
> `role_permissions`. Everything below the horizontal rule describes ROLES, and roles no longer
> grant anything on their own.
>
> **A job title is a LABEL and a STARTING TEMPLATE. It grants nothing.** It still decides the
> sidebar heading, the login landing route (`ROLE_REDIRECTS`), the `ROLE_HREF_OVERRIDES` rewrites,
> and which face two screens draw (Picking, MRN). It does not decide what anyone may do.
>
> ### The panic button — flipping the source
>
> `system_config` key **`ACCESS_SOURCE`**. **Live value: `user`** (SELECT-verified 2026-09-04; re-read live 2026-09-18, Q02).
>
> ```sql
> -- BACK TO JOB TITLES. This is the rollback. Run it first, ask questions after.
> UPDATE system_config SET value = 'role' WHERE key = 'ACCESS_SOURCE';
>
> -- FORWARD TO PER-PERSON TICKS. The live setting.
> UPDATE system_config SET value = 'user' WHERE key = 'ACCESS_SOURCE';
>
> -- Which is it right now?
> SELECT value FROM system_config WHERE key = 'ACCESS_SOURCE';
> ```
>
> Either takes effect **within ~30 seconds**, fleet-wide, with no deploy and no restart —
> `lib/access/source.ts` caches the value in module scope for 30s. You do not need to be logged in
> to run these. `/admin/access` shows which source is live in a banner at the top, driven by the
> same cached value, so it cannot disagree with what is being enforced.
>
> **Only the exact string `user` turns it on.** A missing row, a null, a typo, odd casing, or any
> database error resolves to `role` — and an error caches that safe answer for a full TTL rather
> than retrying. Failing back to the old behaviour is always safe; failing forward would change
> everyone's access at the worst possible moment.
>
> ⚠ The cache is **per serverless instance**, so for up to 30s after a flip one lambda can be on
> ticks while another is on roles. Invisible while the two sources agree — which they did exactly
> (0 diffs, §7.14) at cutover — and a real 30-second transition the moment anyone edits a tick.
>
> ### What is retained
>
> **`role_permissions` is NOT retired and must not be dropped.** It is the fallback the switch
> flips back to, it is still written by the old `/admin/permissions` screen, and it is still read in
> `role` mode. 118 rows across 13 slugs, live. Dropping it while `ACCESS_SOURCE` can be flipped
> back turns the rollback into an outage — see §13.
>
> `user_roles` (29 rows, 20 users) and `role_master` (13 roles — ids 1-7 and 12-17, live 2026-09-18 Q07a) are likewise retained. They still
> feed the label, the redirect and the `/admin/access` "what would their job title give them"
> baseline.
>
> ### Admin is now a flag
>
> **`users.isSuperuser`**, checked by 70 call sites in 60 files (grep for `isSuperuser(` /
> `requireSuperuser(` outside `lib/rbac.ts`, 2026-09-19; 68 on 2026-09-04) as **`isSuperuser === true` OR `roles includes
> "admin"`** — `isSuperuser(session)` / `requireSuperuser(session)` in `lib/rbac.ts`. Live: 1 of 39
> users, and that user holds both.
>
> **Both arms exist because one account holds this.** If the flag fails to reach the session for any
> reason — a token minted before the deploy, a session callback that stops copying the claim, a bad
> edit to `auth.config.ts` — the role arm still admits the owner. He is the only person who can
> reach the `ACCESS_SOURCE` switch above and the only person who can grant the flag back. **Removing
> the role arm is a later, deliberate decision, not a tidy-up** (§13).
>
> A flag change lands within **~5 minutes** (the JWT refresh window) with no sign-out. **To cut
> access NOW, set `users.isActive = false`** — checked at sign-in, not cached.
>
> ### Where the detail lives
>
> Schema: §7.14 (`user_page_access`) and §7.15 (`isSuperuser`). Screen: §12 and `CLAUDE_UI.md §63`.
> What shipped and what did not: `docs/prompts/archive/2026-09/code-update-2026-09-04-user-based-access.md`.
> Remaining work: `ROADMAP.md` → *User-based access*.

---

`role_master` IDs — **labels and starting templates, not grants.** The "primary access" column
below describes where the job title *lands* someone at login (`ROLE_REDIRECTS`), which survives the
change; it is no longer a statement about what they may see.

| ID | Role | Primary route | Key users |
|---|---|---|---|
| 1 | admin | `/admin` | admin@orbitoms.in |
| 2 | dispatcher | `/place-order` (gated, see below) | Ajay Vansiya, Dhanraj Shah |
| 3 | support | `/place-order` (gated) | Priya Chaudhari (id=31). ⚠ Rahul (§6 team) has NO active support user account — SELECT 2026-08-04 shows only Priya + a test account. |
| 4 | tint_manager | `/tint/manager` | Chandresh Kolgha |
| 5 | tint_operator | `/tint/operator` | Deepak Vasava, Chandrasing Valvi |
| 6 | floor_supervisor | `/picking` | Test Supervisor 1 (id=34) — test account, first real logins 2026-07-29 |
| 7 | picker | `/picking` | Test Picker 1 (id=35), Test Picker 2 (id=36) — test accounts |
| 12 | operations | `/floor` | operations@orbitoms.in |
| 13 | billing_operator | `/mail-orders` | Deepanshu Thakur (id=25), Bankim (id=26) |
| 14 | ops_admin | `/admin/attendance` | Dhruv (id=27), Kuldeep (id=28) |
| 16 | logistics | `/trips` | Praveen (primary role — sees only Trip Report). Full detail: `CLAUDE_TRIP_REPORT.md §1`. |
| 15 | operation_manager | `/tint/manager` | Prakash (id=32, active). **CONFIRMED REAL 2026-08-04** (role_master SELECT: id 15; one active user) — settling the 2026-07-10 "undocumented slug, no confirmed row" open item; first flagged confirmed in `docs/prompts/archive/2026-08/web-test-plan-2026-07-29-picking-first-real-login.md`. |
| 17 | floor_access | none — not in `ROLE_REDIRECTS` (`lib/rbac.ts:23-45`) | Held only as a **secondary** role via `user_roles`: Ajay Vansiya (#29), Dhanraj Shah (#30), Priya Chaudhari (#31), Prakash (#32) — live 2026-09-18 Q07a/Q07b. A role slug, NOT the `floor` page key; in user mode the `floor` tick is what grants the page (`CLAUDE_FLOOR.md §1`). |

**Login redirects** (`lib/rbac.ts` `ROLE_REDIRECTS` map — verified against live code 2026-07-16, three entries corrected): admin→`/admin`, dispatcher→`/place-order`, support→`/place-order`, tint_manager→`/tint/manager`, tint_operator→`/tint/operator`, **floor_supervisor→`/picking`** and **picker→`/picking`** (both repointed 2026-07-28, commit `c4323cd4` — they previously landed on the `/warehouse/supervisor` and `/warehouse/picker` stubs, which forwarded to the now-archived, always-empty `/warehouse` board), **operations→`/floor`** (was `/operations/support`; repointed 2026-07-27 with the Support retirement, commit `3ff717e5`), billing_operator→`/mail-orders`, **ops_admin→`/admin/attendance`** (was wrongly `/admin`), operation_manager→`/tint/manager` (previously missing from this map entirely), logistics→`/trips`.

**Middleware — no forced attendance redirect (fixed 2026-07-04).** `middleware.ts` previously had an attendance gate (~lines 69-96) that redirected EVERY authenticated request to `/attendance` until check-in — not mobile-specific, but fired right after the login redirect above, so it looked mobile-only. That entire `if` block + the unused `istDateString` import were removed. Login (mobile and desktop) now routes straight to the role's landing page via `ROLE_REDIRECTS`, with no forced detour. Attendance itself is unaffected — still reachable directly at `/attendance`. Only 3 test accounts (admin/ops_admin) ever had the flag; no operational role relied on it. Confirmed via `middleware.ts` — no attendance-gate or `istDateString` reference remains. Full detail: `CLAUDE_TRIP_REPORT.md §7` (this fix shipped alongside the Trip Report build).

**Trip Report secondary-role grants:** 4 existing users were added to `logistics` as a **secondary** role via `user_roles` (primary roles kept, unaffected): Ajay Vansiya (dispatcher), Dhanraj Shah (dispatcher), Priya Chaudhari (support), Operations User (operations). The `operations` role itself is NOT granted `trip_report` — only these 5 named users (the 4 above + Praveen).

**Dispatcher / support gated permissions:** these roles have `role_permissions.canView = true` only for `pageKey = 'place_order'`; all other pageKeys are `canView = false` — **confirmed LIVE by SELECT 2026-07-28.** ⚠ **`prisma/seed.ts` disagrees**: it seeds `dispatcher` and `support` rows for `customers`, `skus`, `routes_areas`, `vehicles` and `import_obd` with `canView: true`. **Live is the authority here; seed is stale.** A wipe-and-reseed would silently re-grant all five. Anywhere else in this file that lists these roles as holding another key is describing seed, not reality. ⚠ This used to read "until the real dispatcher/support screens go live" — **that premise is dead**: the Support board was retired 2026-07-27 (`archive/2026-07-support/`), so no such screen is coming. The grants are unchanged; only the stated reason was wrong.

**Multi-role users (`user_roles` table):**

```
user_roles
├── id          SERIAL PK
├── userId      FK → users.id (CASCADE)
├── roleId      FK → role_master.id (RESTRICT)
├── isPrimary   BOOLEAN
├── createdAt   TIMESTAMPTZ
└── createdById FK → users.id (nullable)

UNIQUE (userId, roleId)
UNIQUE (userId) WHERE isPrimary = true
```

Primary role drives login redirect and href overrides. Additional rows add nav items and unlock APIs. `users.roleId` retained as denormalised primary-role pointer for fast reads.

**Login identifiers:** `users` has `phone TEXT` with `CHECK (phone IS NULL OR phone ~ '^[0-9]{10}$')` and partial unique index `WHERE phone IS NOT NULL`. NextAuth credentials provider accepts email OR 10-digit phone — `/^\d{10}$/` regex routes the lookup. Field `id`/`name` stays `email` (auth contract). Strict 10-digit only — no `+91`, dashes, or spaces.

**Permissions:** `lib/permissions.ts` has `PAGE_NAV_MAP`, the **`PageKey`** union (`:250-493`), and `ALL_PAGE_KEYS` (`:525-563`) — **62 keys** (counted 2026-11-02 against the code; this line said 39, stale since before 2026-10-24, when the code already held 60 — the two stock audit keys make 62). Every name in this paragraph is a member of the `PageKey` union, not a role slug and not a `RoleSidebarRole`. Twelve keys joined after the 2026-09-04 cutover's 27; the billing, tint-panel, report and ship-to ones are TABS or CONTROLS inside a screen, so none of them is in `PAGE_NAV_MAP`:

| `PageKey` | What it gates (code) | Owner |
|---|---|---|
| `billing_picking` | The Billing **Picking** tab — the five `/api/billing/picking/*` routes (canView on list/marker/order, e.g. `list/route.ts:92`; canEdit on mark-done/undo) and the tab in the mail-orders layout (`app/(mail-orders)/mail-orders/layout.tsx:70`). ⚠ NOT the floor board's `picking` | `CLAUDE_BILLING.md §4/§6` |
| `billing_print` | The Billing **Print** tab (slice 9, `22ced2d8`) — canView on `/api/billing/print/list:39` and `/marker:30`, canEdit on `/trip/[id]/copy:34`; layout `:77` | `CLAUDE_BILLING.md §7` |
| `billing_hold` · `billing_slot` · `billing_urgent` · `billing_ship_to` | One per button on the Billing Orders tab; `canEdit` is their only meaning. **Read** by `POST /api/billing/mail-order/actions` (`ACTION_KEY` map `:122-127`, check `:136`, repointed `a991a1c4`) and by the layout (`:96-99`). They scope the Billing face only; Floor sets the same facts on the `floor` key | `CLAUDE_BILLING.md §5` |
| `place_order_ship_to` | The Ship To block in the desktop `/place-order` cart — canEdit, read in `app/(place-order)/layout.tsx:47`. `/po` is untouched | `CLAUDE_PLACE_ORDER.md §3` |
| `tint_panel_items` · `tint_panel_details` · `tint_panel_activity` | The three Tint Manager job-panel tabs — canView, read in `app/(tint)/tint/manager/layout.tsx:38-40`. Server side `tint_panel_details` gates `/api/orders/[id]/audit-history:33`; `tint_panel_activity` gates the pause-history (`:26`) and skip-history (`:27`) routes; `tint_panel_items` is UI-only | `CLAUDE_TINT.md §13` |
| `reports_tint_summary` | The Tint Summary report — `/api/reports/tint-summary:37`, `app/reports/tint-summary/page.tsx:59` | `CLAUDE_TINT.md §12` |
| `reports_ti_report` | The TI Report — `/api/tint/manager/ti-report:24`; canExport = the Download Excel button (`app/reports/page.tsx:44`, UI-only) | `CLAUDE_TINT.md §11` |

Live `user_page_access` holders, 2026-09-18 (Q03a/Q03b): `billing_picking`, `billing_print` and the four action ticks — 5 users with canView+canEdit each; `place_order_ship_to` 5 view / 4 edit; `tint_panel_*` 3 (Chandresh #21, Deepanshu #25, Prakash #32); `reports_ti_report` those same 3 (view+export); `reports_tint_summary` 1 (Operations User #20).

**The helpers around the keys (all `lib/permissions.ts`):**
- **`REPORT_PAGE_KEYS`** (`:156-159`) = `reports_tint_summary`, `reports_ti_report`, and **`canViewAnyReport(allPerms)`** (`:165-167`): canView on ANY of them opens the `/reports` hub (`app/reports/page.tsx:42`) and shows the sidebar Reports row (`buildNavItems` `:193`). That row still carries PageKey **`ti_report`** as its identity only (`REPORTS_NAV_PAGE_KEY`, `:162`). **The `ti_report` tick gates nothing** since `6f628b05` (2026-09-17); it is labelled "Reports (legacy — no effect)" and kept for a later retirement.
- **`ACTION_PAGES` / `isActionAvailable()`** (`:406-483`): which non-View actions the code actually asks about per key, so `/admin/access` draws a checkbox or a dash (`app/(admin)/admin/access/page.tsx:129-133`). Advisory and cosmetic only — never used to filter what is stored. `canView` always returns true, so a key whose only meaning is canEdit still shows an inert View box. ⚠ `canExport` lists `mrn` and `reports_ti_report` only, while `app/api/ci/export/route.ts:45` checks `ci` canExport — so `/admin/access` draws a dash on CI's Export cell (see §13).
- **`PAGE_LABEL_OVERRIDES` / `pageLabel()`** (`:498-550`): display names for the 17 keys not in `PAGE_NAV_MAP` plus `ti_report` and the two `attendance` keys. The "Billing ·" prefix is what separates `billing_picking` from the floor board's `picking` on `/admin/access`.
- **`ACCESS_SECTIONS`** (`:822-856`): the 62 keys in 5 display groups — Operations, Tinting, Master data, Admin panel, Attendance — asserted against `ALL_PAGE_KEYS` by the access page.

`PAGE_NAV_MAP` labels `mail_orders` **"Billing"** (`:65`), and carries both `mrn` (`:85`) and `ci` (`:102`, since `55c3cdc6`, 2026-08-31) — each with a comment recording that its position was checked against `navItems[0]`.

**Stock audit keys (2026-11-02, Schema v27.78).** `stock_audit_count` ("Stock count" → `/stock-count`, the counter's phone) and `stock_audit_manage` ("Stock audit" → `/stock-audit`, the desk) sit in `PAGE_NAV_MAP` at indices **18 and 19, after `trip_sheet`**, in `ALL_PAGE_KEYS` and in `ACCESS_SECTIONS` → Operations after `trip_sheet`; icons `Calculator` / `ClipboardCheck` in `ICON_MAP`. **Home-button proof:** a read-only SELECT on 2026-11-02 found **zero** `user_page_access` rows for either key (`ACCESS_SOURCE = user`), so `buildNavItems` filters both out for every non-superuser and nobody's `navItems[0]` moved; admin/superuser keeps index 0. `stock_audit_count` means **canView only**, and since v27.79 (2026-11-03, open counting) it IS enough on its own: anyone holding it counts in THE open audit (at most one is open — `stock_audits_one_open_key`); there is no counter list (`stock_audit_counters` was dropped). It is deliberately absent from `ACTION_PAGES`. `stock_audit_manage`: canView (list, stats, summary, ledger, progress) · **canEdit** (new audit, close) · **canExport** (the XLS) — listed in both `ACTION_PAGES.canEdit` and `.canExport`. Granted per person on `/admin/access`; no seed, no grant SQL. Schema → §7.20.

🔴 **THE TABLE BELOW IS THE ROLE TEMPLATE / FALLBACK, NOT LIVE ACCESS.** Since 2026-09-04 the
resolvers read `user_page_access` by user id; these `role_permissions` rows are what a job title
*would* grant, which is (a) what the ticks were seeded from, (b) what `/admin/access` compares each
person against, and (c) what the app falls back to if `ACCESS_SOURCE` is flipped to `role`. To
answer "what can this person actually do today", read their `user_page_access` rows or open
`/admin/access` — not this table.

Current page keys and their role-template grants:

| Page key | Granted to |
|---|---|
| `import_obd` | admin (view+import); `canImport=true` (with `canView=false` — import runs from the universal modal, not a page view) on billing_operator, tint_manager, **operations (granted 2026-08-01, commit `c8f8d020` + live row)** and operation_manager — SELECT 2026-08-04. ⚠ `dispatcher` and `support` appear in `prisma/seed.ts` with `canView`+`canImport` true but are **all-false LIVE** — seed/live drift; see §5's gated-permissions note. Import authority also lives in the client allow-list (`canImportOBDs`, mail-orders-page) and the route's `requireRole` — three places, keep in step. |
| `delivery_challans` | tint_manager (view + edit), admin |
| `shade_master` | tint_manager (view), admin — DEPRECATED, retiring soon (see §13) |
| `ti_report` | tint_manager (view + export), admin — ⚠ the tick **gates nothing** since `6f628b05` (2026-09-17); the reports gate on `REPORT_PAGE_KEYS` (above) |
| `sampling_library` | **FIVE roles, ALL canView+canEdit — SELECT 2026-08-05:** admin, tint_manager, tint_operator, ops_admin, operation_manager. ⚠ This row said "tint_operator (view)" until 2026-08-05 — the live rows disagree; "operators are read-only" is a UI convention, not a grant (`CLAUDE_SAMPLING_LIBRARY.md` header). |
| `customers` | admin, operation_manager, tint_manager (view + edit) — SELECT 2026-08-04. ⚠ This row previously named the key **`customer_master`** and listed **ops_admin** — both wrong: the live key (and the `PageKey` union member, `lib/permissions.ts`) is `customers`, and ops_admin holds no row for it. ⚠ `support` and `dispatcher` are seeded but **`canView=false` LIVE** — same drift as `import_obd` above. |
| `place_order` | admin, billing_operator, tint_manager, support, dispatcher |
| `attendance` | all roles gated per rollout stage — visibility from user-level flags, **no `role_permissions` row exists for this key by design** (`lib/permissions.ts` special-cases it) |
| `attendance_admin` | the `/admin/attendance` dashboard key (separate from end-user `attendance`) — in the `PageKey` union and live `role_permissions`; previously missing from this table |
| `removed_orders` | admin only |
| `reports_tint_summary` · `reports_ti_report` | The per-report ticks that open `/reports` (any one of them) and each report. Seed (`prisma/seed.ts:273-276`): tint_manager + operation_manager view, plus export on `reports_ti_report` — seed, not live; live holders are listed above (Q03b). Was `ti_report` (reused) until 2026-09-17; now `REPORT_PAGE_KEYS` (`6f628b05`). Do not revert. |
| `settings_hide` | admin only (v27.6). In `PageKey` union + `ALL_PAGE_KEYS` (admin auto-ALL_TRUE), **NOT** in `PAGE_NAV_MAP` (that feeds operational sidebars; would duplicate the admin entry). |
| `trip_report` | logistics (view only) + the 4 named secondary-role users above (§5). `operations` role NOT granted. → `CLAUDE_TRIP_REPORT.md §1`. |
| `mail_orders` | billing_operator (view + edit), operations (view + edit — **granted 2026-07-10**, one additive DB row, no code deploy), operation_manager (view + edit), tint_manager (**view + edit** — *corrected 2026-09-01: this row read "view only" from 2026-07-10; live SELECT shows `canEdit=true`*). Zero rows in `prisma/seed.ts` — DB-only, wiped on reseed. → `CLAUDE_MAIL_ORDERS.md §22`. Its sidebar label is **"Billing"** (`lib/permissions.ts:65`); the Billing desk itself → `CLAUDE_BILLING.md`. |
| `picking` | ✅ **LIVE-VERIFIED 2026-07-28 — this row is the OWNER of that statement; other files cross-reference it.** Direct `role_permissions` SELECT against production: `floor_supervisor` view=true edit=true · `operations` view=true edit=true · `picker` view=true edit=**false**; plus admin via bypass. **Seed and live AGREE** (`prisma/seed.ts:110-112`, seeded 2026-07-20) — resolving the prior "no picking rows / seed-fragile operations grant" landmine (§13). ⚠ The same SELECT established that **`floor_supervisor` and `picker` hold `picking` but NOT `floor`** — `/floor` is not a fallback for either role, which is why the Picking desktop retirement kept `/picking` live instead of redirecting (`CLAUDE_FLOOR.md §9b`). Any "granted in seed, prod unverified" wording elsewhere is stale — this supersedes it. → `CLAUDE_PICKING.md §1/§7`. |
| `floor` | admin + operations (view + edit); admin via bypass. New pageKey (2026-07-24) for Floor Control (`/floor`) — in `PageKey` union, `ALL_PAGE_KEYS`, and `PAGE_NAV_MAP` (→ `/floor`). **Present in BOTH `prisma/seed.ts` AND live `role_permissions` (SQL 2026-07-23) — verified both sides**, unlike the `picking` grant above. `dispatch planner` / `telecaller` (design-named) deferred — no matching slug / does not exist. → `CLAUDE_FLOOR.md §1`. |
| `mrn` | **Three roles — SELECT-verified live 2026-09-03:** `billing_operator` view+edit+**export**+delete · `operations` view+edit+**export** · `floor_supervisor` view+edit, **export FALSE**. Admin via bypass. Seed and live AGREE (`prisma/seed.ts`, corrected by `544543f2` — that commit exists because seed and live had disagreed on exactly this `canExport` pair). ⚠ **The withheld export is DESIGNED, not an oversight in the grant:** the supervisor records what arrived, the REPORT is billing's deliverable, and `app/api/mrn/[mrnId]/export/route.ts` gates on `canExport` rather than `canView` for that reason. → `CLAUDE_MRN.md §9`. |
| `ci` | **Three roles, the SAME shape as `mrn` and for the same reason — SELECT-verified live 2026-09-03:** `billing_operator` view+edit+**export**+delete · `operations` view+edit+**export** · `floor_supervisor` view+edit, **export FALSE**. Admin via bypass. **Seed and live AGREE row for row** (`prisma/seed.ts:162-164`, applied to live by `sql/2026-08-31-ci-module.sql` and seeded so a wipe-and-reseed reproduces them). ⚠ The floor raises the return; the REGISTER is billing's, so `app/api/ci/export/route.ts` gates on `canExport` while the board next door gates on `canView` — a session "tidying" that difference away would hand billing's outward-going document to the floor. `ci` is in the `PageKey` union, `ALL_PAGE_KEYS` **and `PAGE_NAV_MAP`** (`lib/permissions.ts:102`, since `55c3cdc6`, 2026-08-31, placed after `mrn` so it displaces nobody's `navItems[0]`). → `CLAUDE_CI.md §11`. |

**Sidebar:** Layout files pass `session.user.role as RoleSidebarRole` (not hardcoded). For **operational / role-based** sidebars, nav items come from `buildNavItems()` in `lib/permissions.ts` only — no manual appending. ⚠️ The **admin panel** sidebar is the separate `components/admin/admin-sidebar.tsx` (`NAV_SECTIONS` array: OVERVIEW / MASTER DATA / PEOPLE / OPERATIONS / PERSONAL / SETTINGS) — `buildNavItems()`/`PAGE_NAV_MAP` do NOT feed it. New admin items (e.g. Settings → Hide) are added there.

**`ROLE_HREF_OVERRIDES` — the same tick, three different URLs, and 11 of the 12 pages are the SAME COMPONENT** [2026-09-06]. `lib/permissions.ts:122-146`. `buildNavItems` decides *whether* a Master Data item appears from the person's tick, then rewrites the href by **primary job title**: `tint_manager` and `operation_manager` → `/tint/manager/*`, `dispatcher` → `/dispatcher/*`, everyone else → `/admin/*`. Twelve pages, four keys, three route groups. Verified file by file 2026-09-06:

| Page key | `/admin/*` | `/tint/manager/*` | `/dispatcher/*` |
|---|---|---|---|
| `customers` | `CustomersSplitView` | **`CustomersSplitView` — the same one** | `CustomersTable` |
| `skus` · `routes_areas` · `vehicles` | `SkusTable` · `RoutesTable` · `VehiclesTable` | identical per key | identical per key |

**So the three route groups are DUPLICATION, not variation.** The override decides which *copy* of an identical screen you land on, and the sole real difference in all twelve is `/dispatcher/customers` — a screen **nobody can reach** (see below). There is no "face" here to preserve: whenever the `/dispatcher` four are retired, this override list collapses to nothing for master data. ROADMAP step 7/8.

⚠ **A stale claim to correct where you find it, and it is NOT in this section.** The sentence *"`/admin/customers` uses the richer split view, the other three the same tables"* lives in **`lib/permissions.ts:127`** (a code comment above `ROLE_HREF_OVERRIDES`) and is quoted into **`ROADMAP.md` → Post-Support-retirement cleanup**. Both are describing the **retired Support-group** copies, so neither is wrong on its own terms — but read forward as a statement about the live tree it is misleading, because `/tint/manager/customers` renders `CustomersSplitView` too. The 2026-09-06 master-data gate report attributed the sentence to this §5; it was never here. Fix the comment when `lib/permissions.ts` is next edited — not worth its own commit (§3 forbids nothing here; it is simply not worth a deploy).

🔴 **The four `/dispatcher/*` master-data screens are reachable through the UI by NOBODY** [SELECT-verified 2026-09-06]. `app/(dispatcher)/layout.tsx` is five lines with no session read, so each page's own check is the only gate — and no sidebar anywhere generates those four hrefs, because **no dispatcher-role user holds any of the four ticks.** Three users carry the `dispatcher` role (Ajay Vansiya and Dhanraj Shah active, `Test Dispatcher` inactive) and all three hold zero. The three people who *do* hold a tick are sent elsewhere by their own primary role: Harsh (`admin`, no override) → `/admin/customers`; Chandresh and Prakash → `/tint/manager/customers`. By typing the URL: `/dispatcher/customers` admits Harsh, Chandresh and Prakash; the other three admit **Harsh alone**. **The route group is named for a role that cannot open it.** ⚠ This does not contradict §12's "these four are LIVE" — live and reachable are different claims, and §12 is answering "were they archived?" (no).

**Route guard:** `PHASE1_BLOCKED` in `middleware.ts` is currently `[]` (all routes unblocked). To temporarily block a route, add the path to this array.

---

## 6. Team

| Person | Role |
|---|---|
| Chandresh Kolgha | Tint Manager |
| Deepak Vasava, Chandrasing Valvi | Tint Operators |
| Deepanshu Thakur | Billing Operator (primary, id=25) |
| Bankim | Billing Operator (id=26) |
| Rahul | Support |
| Ajay Vansiya, Dhanraj Shah | Dispatcher (Place Order only for now) |
| Priya Chaudhari | Support (Place Order only for now) |
| Dhruv (id=27), Kuldeep (id=28) | Ops Admin |
| Prakashbhai | Team lead, reports to Smart Flow (developer) |

---

## 7. Database schema — v27.85

Versions: v21 base → v22 (mo_*) → v23 (orders dispatch) → v24 (customer match) → v25 (split) → v26 (mo_order_remarks) → v26.1 (isLocked) → v26.2 (mo_line_status) → v26.3 (carton + piecesPerCarton) → v26.4 (mo_learned_customers) → v26.5 (orders.orderDateTime) → v26.6 (user_roles + manual_tint_entries + users.phone + mo_sku_lookup.refDescription) → v27.0 (attendance foundation) → v27.1 (attendance settings hardening) → v27.2 (OT workflow + 2026-05-13 place-order v2 tables) → v27.3 (sampling_register + sampling_recipes + sampling_usage_log; orders.isRemoved + delivery_challans.isVoided; tint_skip_events + tint_pause_events; tint_assignments + import_raw_line_items netWeight/totalWeight) → v27.4 (sampling_usage_log.deliveryNumber backfill + tinter_issue_entries.samplingNo/shadeName) → v27.5 (customer_sales_officers + linkedSalesOfficerId on delivery_point_contacts + 3 columns on delivery_challan_formulas + sampling_recipes.packCode nullable with NULLS NOT DISTINCT + mo_sku_lookup_v2.isPrimary + mo_order_form_index_v2.mobileFamily) → v27.6 (mo_order_form_index_v2.region; Hide feature: `obd_visibility_rules` + `app_tag_settings` tables + orders.isHidden/hiddenById/hiddenReason/hiddenAt — §7.10) → v27.7 (Support gatekeeper + Hold/Dispatch-Target: orders.mailMatched; orders.heldAt, dispatchTargetDate, dispatchWindowId, arrivalSlotId; new `dispatch_slot_master` table — §7.4) → **v27.8** (Trip Report module, 2026-07-04/06: new standalone `trip_report` table — full columns → `CLAUDE_TRIP_REPORT.md §3`, §7.11 pointer here; `trip_report_delivery_no_dis_date_key` UNIQUE(deliveryNo, disDate); `mirror_trip_report_today` Postgres function) → **v27.9** (Support ship-to override, 2026-07-07: `orders.shipToOverrideCustomerId` Int? FK → `delivery_point_master`, relation `shipToOverrideCustomer` / `@relation("OrderShipToOverride")` — see dual-relation note in §7.3; `mo_orders.shipToOverrideCustomerId` Int? FK → `delivery_point_master`, relation `shipToOverrideCustomer` / `@relation("MoOrderShipToOverride")` — mo_orders' first relation to that table, no dual-relation trap) → **v27.10** (Picking Stage 2 — 2026-07-17/18 sessions, already shipped in code: `pick_assignments.checkedAt` DateTime? `@map("checked_at")` + `checkedById` Int? `@map("checked_by_id")`, relation `checkedBy` / `@relation("PickAssignmentCheckedBy")` — THIRD named relation from `pick_assignments` to `users`, alongside `picker`/`PickAssignmentPicker` and `assignedBy`/`PickAssignmentAssignedBy`, all correctly named on both sides today — no ambiguity. Supports the supervisor Approve step of the picking floor workflow — `CLAUDE_PICKING.md §6`) → **v27.11** (Flat SKU catalog, 2026-07-19, commit `916fcd39`: new standalone `sku_master_v2` table — 17 columns, FLAT, zero relations, `material` `@unique` as the natural key; mirrors `mo_sku_lookup_v2` MINUS `containerType`, PLUS `isActive` (new lifecycle flag) and `updatedAt` (`DateTime?`, hand-maintained, deliberately NO `@updatedAt`). Both timestamps carry `@db.Timestamptz(6)` — required, or Prisma emits plain `timestamp` and mismatches the live column. Built + poured via `docs/prompts/archive/2026-07/build-sku-master-v2-2026-07-19.sql`: 1,743 rows, 25 retired TOOLS `645xxxx` rows marked `isActive=false`. Old `sku_master` + its 3 FK helpers are now dead to operations, pending drop — §7.1.c) → **v27.12** (Push notifications + Picking live-sync, 2026-07-22: new standalone `push_subscriptions` table — 11 cols, `endpoint` UNIQUE `push_subscriptions_endpoint_key`, FK `userId`→users ON DELETE CASCADE, `updatedAt` a PLAIN `@default(now())` NOT `@updatedAt`; PLUS new index `orders_updatedAt_idx` on `orders("updatedAt" DESC)` backing the live-sync marker — §7.12) → **v27.13** (2026-07-20/30/31 additions, SELECT-verified live 2026-08-04; **minted 2026-08-05** in the reconciliation final pass): (a) `orders.pickEarlyReleasedAt` Timestamptz(6) + `pickEarlyReleasedById` FK→users `@relation("OrderPickEarlyReleasedBy")` (Picking early-release 5b, 2026-07-20 — `CLAUDE_PICKING.md`); (b) **Billing v2** (2026-07-30/31, `docs/prompts/archive/2026-08/billing-phase-2-build-decisions.md` — behaviour docs land in the MAIL_ORDERS session): new singleton `billing_settings` (scope UNIQUE `billing_settings_scope_key`, `rolloutStage` enforced by CHECK `chk_billing_settings_rollout_stage` OFF|TEST_USERS_ONLY|ALL_USERS — live row TEST_USERS_ONLY at mint; ALL_USERS since 2026-08-06, live 2026-09-18 Q01 — the flag is owned by `CLAUDE_BILLING.md §2`); `users.billingV2TestUser` Boolean (read fresh per page load by `lib/billing/flag.ts`, deliberately NOT JWT-cached — live: user 20 only); `orders.invoicedAt` Timestamptz(6) + `invoicedById` FK→users `@relation("OrderInvoicedBy")` (billing mark-done — 22 rows already carry it); partial index `orders_billing_pending_idx` ON orders("workflowStage") WHERE invoicedAt IS NULL AND invoiceNo IS NULL AND isRemoved=false (partial — NOT expressible in Prisma, do not model as `@@index`); `mo_orders.dispatchTargetDate` @db.Date + `dispatchWindowId` FK → `dispatch_slot_master` (slot INTENT — live FK name is all-lowercase `mo_orders_dispatchwindowid_fkey`, Postgres folded it; a camelCase FK search comes back empty and looks like a missing FK) + partial index `mo_orders_slot_intent_idx`; (c) `sku_master_v2.displayCategory` + `displayName` (deferred friendly-name columns — §7.1.c) → **v27.14** (2026-08-07): new standalone `pick_findings` table — 15 columns, the floor's "qty short / old stock" record against one raw line. FK to `orders`, a UNIQUE FK to `import_raw_line_items` (one finding per line), and **TWO named relations to `users`** (`PickFindingReportedBy` / `PickFindingRecordedBy` — both explicitly named on both sides, or Prisma errors). Live CHECK `chk_pick_findings_reason` and the partial `pick_findings_confirmed_idx` are NOT expressible in Prisma and are recorded by hand; `pick_findings_order_idx` IS modelled, with an explicit `map:`. Schema only at mint — **the UI landed the next day, see v27.15**. Full column list + landmines: §7.4. → **v27.15** (2026-08-08): `pick_findings.mfgMonth` INT? + `mfgYear` INT? — the OLD MFG half of `reason`, captured by the picker/supervisor popup. Live CHECK `chk_pick_findings_mfg_month` (month IS NULL OR 1-12) is NOT expressible in Prisma and is recorded by hand; there is deliberately NO year constraint. 🔴 The reason-dependency (REQUIRED on `old_mfg`, FORCED NULL on `short_quantity`) is **not enforced by the database** — it lives in both write routes and is written unconditionally on every save. §7.4. → **v27.16** (MRN module, 2026-08-20) and **v27.17** (2026-08-22: `mrn_line_batches.bestBeforeMonth`/`Year` made NULLABLE and retired from every surface) — ⚠ **both were minted in `prisma/schema.prisma` on 2026-08-20/22 but NEVER recorded in this chain**, which is why it read v27.15 until 2026-09-01 while the schema file already said v27.17. Bridged here rather than renumbered: the versions are real and shipped. Columns + landmines live in `prisma/schema.prisma`'s `mrn` / `mrn_lines` / `mrn_line_batches` headers. ✅ **The MRN module now has a canonical file — `docs/CLAUDE_MRN.md` (v1.0, 2026-09-01) — and it, not the 2026-08-20 design draft, is the authority.** That draft predates two days of change and is a historical record only. No §7 block is owed here: MRN's tables are documented in their own file. → **v27.18** (2026-09-01): new standalone `admin_audit_log` table — 9 columns, the WHO-changed-WHAT trail for admin writes that record no actor on the row itself. `id` **BigInt** (live BIGSERIAL, matching the `tint_skip_events`/`tint_pause_events` precedent), ONE FK `userId`→users (single FK, so the relation is deliberately UNNAMED — contrast the PickFinding*/Mrn* clusters in §7.3), `createdAt` Timestamptz(6). Three hand-named indexes, all modelled with an explicit `map:` because the live names are not what Prisma would generate: `admin_audit_log_created_idx` (createdAt DESC), `admin_audit_log_entity_idx` (entity, entityId), `admin_audit_log_user_idx` (userId). Written by exactly one caller, `lib/audit/log.ts`, which only ever INSERTs — append-only by convention, not by constraint. Wired at mint to 3 of the unattributed write paths (`admin/permissions` POST, `admin/users` POST, `admin/users/[id]` PATCH) — **that was the count on 2026-09-01 and it is history, not the current state: 43 routes are wired as of 2026-09-04.** Live coverage, and which routes are excluded or deferred and why, are in §7.13's coverage block; §13 carries the deferral. §7.13. → **v27.19** (2026-09-01, MRN photos + the OTR close — `CLAUDE_MRN.md §3-§4`): `mrn.closedAt` Timestamptz(6) + `closedById` Int? FK→users `@relation("MrnClosedBy")` — the FIFTH named relation from `mrn` to `users`, ON DELETE SET NULL like its three siblings and deliberately NOT the RESTRICT `createdById` carries; `chk_mrn_status` widened to a FOURTH value `closed`; new standalone `mrn_photos` table — 10 columns, FKs to `mrn` (CASCADE), `mrn_lines` (CASCADE) and `users` (RESTRICT, `@relation("MrnPhotoCapturedBy")`), `storagePath` UNIQUE, two live CHECKs Prisma cannot see (`chk_mrn_photo_kind`, `chk_mrn_photo_lr_truck_level`). Objects live in a PRIVATE Supabase bucket `mrn-photos` created by hand — not by SQL, and deliberately NOT a prefix inside `attendance-photos`, whose purge cron would reach them. → **v27.20** (2026-09-01, the delivery split — `CLAUDE_MRN.md §5`): `mrn_lines.deliveryNo` text NOT NULL — one STI can carry several delivery numbers, so the number moved off the header onto the LINES; the unique index moved with it, `(mrnId, lineNo)` → `(mrnId, deliveryNo, lineNo)`, plus `mrn_lines_mrnId_deliveryNo_idx`. ⚠ The column still carries a TEMPORARY `DEFAULT ''` — scaffolding so it could be added NOT NULL to a populated table, dropped by the still-commented Part 4 of `docs/prompts/drafts/sql-2026-09-01-mrn-delivery-split.sql`. `mrn.deliveryNo` is KEPT but FROZEN: no writer since 2026-09-01, real history for the MRNs raised before it. `mrn.otrNo` likewise has exactly one writer now, `POST /api/mrn/[mrnId]/close`. ⚠ **Both of these were recorded in the chain ON THE DAY, which the v27.16/17 entry above exists to explain was not done last time.** → **v27.21** (CI module — Goods Return Note, **2026-08-31**, three tables live in one SQL pass by `sql/2026-08-31-ci-module.sql`; `ci_returns.source` + its CHECK followed on 2026-09-01 with the auto-CI, `618f67fc`): new standalone `ci_reason_master` (7 cols, `code` UNIQUE, 8 seeded rows — DATA not code, the depot relabels a reason without a deploy), `ci_returns` (**32 cols** — 31 until `source`; the `schema.prisma` header said 31 until it was corrected 2026-09-03) and `ci_return_lines` (12 cols, `UNIQUE(ciReturnId, lineNumber)`, and `rawLineItemId` is a plain nullable Int **pointer, NOT an FK** — contrast `pick_findings`, which does carry a UNIQUE FK to that table). `ci_returns` carries **FIVE named relations**: three to `users` (`CiReturnSupervisor` / `CiReturnBillingOperator` / `CiReturnVoidedBy` — all three explicitly named on both sides, or Prisma errors at generate time, §7.3's rule), plus `CiReturnOrder` → `orders` (ON DELETE Restrict) and `CiReturnCustomer` → `delivery_point_master` (SET NULL; named on one FK only, deliberately, to match the name the other side carries). **FIVE live CHECK constraints, none expressible in Prisma** (§7.4) and all on `ci_returns`: `chk_ci_returns_status` (draft|submitted|closed|returned_to_floor — the fourth is allowed from day one and written by nothing), `_return_type` (full|part), `_material_moved` (moved|not_moved), `_source` (manual|auto_finding), and the load-bearing `chk_ci_returns_complete_when_not_draft`, which is what makes four NULLABLE columns safe: a draft may carry NULL, anything that is not a draft may not. Six indexes on `ci_returns` (pkey, `ciNumber` UNIQUE, + `invoiceNo` / `obdNumber` / `orderId` / `status` / `materialReceivedDate`); **`orders_invoiceNo_idx` was added in the same 2026-08-31 pass** and had also never been recorded here — half of every CI search was a sequential scan before it. ⚠ **MINTED LATE, ON 2026-09-03, AND THIS ENTRY IS A RECORD RATHER THAN A PATCH.** The tables went live on 2026-08-31 — *before* v27.19 and v27.20 — and were never entered in this chain at all: a `grep ci_returns` over this file returned zero hits for three days while the module shipped nineteen commits and reached production. **This is the SECOND time**, the first being v27.16/17 (MRN), which the entry two steps above exists to explain. The pattern is the same both times: a module builds fast, the tables land in one SQL pass, and the chain — which nothing enforces and no build step checks — is the one artefact nobody circles back to. Recording it silently would have taught nothing. ✅ **No §7 block is owed**, exactly as v27.20 ruled for MRN: the columns, their nullability and the reasoning all live in `prisma/schema.prisma`'s three model headers and in **`docs/CLAUDE_CI.md` (v1.0, 2026-09-03), which is the authority** — not the 2026-08-31 design draft, which predates three days of change and is wrong in at least one countable way (it describes nine API routes; there are twelve). → **v27.22** (per-user access, 2026-09-04: new standalone `user_page_access` — 10 columns, one row per (user, pageKey), `UNIQUE(userId, pageKey)` as the ON CONFLICT target for the save route plus a `pageKey` index for the reverse "who can reach Floor?" lookup. ONE FK to `users` (CASCADE), so the relation is deliberately UNNAMED. Filled by `sql/2026-09-04-user-page-access.sql` with **1,053 rows = 39 users × 27 ALL_PAGE_KEYS**, reproducing `getAllPermissionsForRoles()` exactly — admin short-circuit, OR-merge across `user_roles`, and `lib/auth.ts:221`'s rule (then :208) that any `user_roles` rows REPLACE the primary rather than adding to it — then parity-checked against the live role system at **0 diffs**, which is why the cutover changed nobody's access. §7.14) → **v27.23** (superuser, 2026-09-04: `users.isSuperuser` Boolean NOT NULL DEFAULT false — the `admin` JOB TITLE becomes a flag on the person, checked by 68 gates as **flag OR role**, never the flag alone. Live: 1 of 39 users. Rides the JWT as an OPTIONAL claim, re-read on the existing 5-minute attendance stale window, so a grant or revoke lands without a sign-out. §7.15, and the two-arm rule in §13.) → **v27.24** (trip mirror — hash-gated upsert, **2026-09-08**, applied in the Supabase SQL Editor and verified the same day; plan of record `docs/prompts/archive/2026-09/code-resume-2026-09-08-trip-mirror-rewrite.md`, evidence `docs/prompts/archive/2026-09/code-discovery-2026-09-08-trip-mirror.md`): `trip_report."rowHash"` text NULLABLE — md5 of the incoming JSON row **minus `sourceId`** — plus a new standalone `mirror_heartbeat` table (7 cols: `id` text PK seeded with one row `'trip_report'`, `lastRunAt` / `lastChangedAt` Timestamptz(6), `rowsSeen` / `rowsChanged` / `rowsRemoved` / `rowsSkipped` Int; camelCase, NO `@map`, zero relations, no RLS — matching `trip_report`), and a new function `trip_mirror_ping(p_rows integer) returns void` which stamps liveness and does no mirror work. **`mirror_trip_report_today(rows jsonb) returns integer` was REPLACED, not dropped** (same signature, `CREATE OR REPLACE` — the puller fires every ~62s and a DROP/CREATE window is not theoretical): the `CREATE TEMPORARY TABLE _incoming` is gone in favour of CTEs, and the delete-and-refill is now a **DELETE of only the rows absent from the batch, scoped to EVERY distinct `disDate` in the batch, followed by an `ON CONFLICT ("deliveryNo","disDate") DO UPDATE … WHERE trip_report."rowHash" IS DISTINCT FROM EXCLUDED."rowHash"`**. ⚠ **`sourceId` is excluded from the hash and that is load-bearing.** The reason recorded until now — "NTS reissues it on every pull", `CLAUDE_TRIP_REPORT.md §2/§3` — is **FALSE, measured 2026-09-08**: 74 of 74 `sourceId`s were identical across two consecutive live cycles, and 6,779 rows carry 6,779 distinct ids ascending by date with no cross-day overlap. That matters twice over: had ids really churned, an unchanged (therefore unwritten, therefore frozen) row could collide with a new row on `trip_report_pkey` and the upsert design would be unsafe; and excluding it is still right, because `sourceId` is functionally dependent on `(deliveryNo, disDate)` and adds nothing to a content hash. **Why:** the old body rewrote every row of the day every ~62s, 24/7 — 13,555 inserts / 13,438 deletes / **0 updates** on a ~100-row table — and created and dropped a 37-column temporary table ~1,390 times a day; steady state now writes nothing (`rowsChanged = 0`, and `n_tup_upd` moved off 0 for the first time). **Two unguarded edges in the old body were closed in the same pass:** a batch spanning IST midnight returned two dates while `target_date := max("disDate")` cleared only the newer one and the INSERT was unconditional, so the older date collided with `trip_report_delivery_no_dis_date_key` and failed the WHOLE cycle; and a row whose `disDate` parsed to NULL was insertable but never deletable (equality never matches NULL) — such rows, and rows with a NULL/blank `deliveryNo` which the *upsert* newly makes dangerous, are now skipped and counted into `rowsSkipped`. **The return value is deliberately the DEDUPED ROW COUNT, not the changed count**, because the PowerShell puller is UNCHANGED and logs `mirrored N rows for today`: returning "changed" would print `mirrored 0 rows` on every quiet cycle, which is exactly what a real failure prints. ✅ **No §7 block is owed** — same ruling as v27.20 (MRN) and v27.21 (CI): the columns and the reasoning live in `prisma/schema.prisma`'s `MirrorHeartbeat` header and in `CLAUDE_TRIP_REPORT.md`, whose own §2/§3/§7 corrections are a **separate, still-owed job** (ten of them, listed in §8 of the resume draft — the puller's real path, the undocumented `modi_inv='FRT'` filter, the real 61–65s cadence, the two live index names, and the `sourceId` falsehood above). ⚠ **The PowerShell side is PHASE B and is BLOCKED**: the 2026-09-08 discovery proved the live puller runs on an **unidentified host** — not this machine, which has no such process, no scheduled task and a `log.txt` seven days stale while production took a mirror write every 62 seconds. Phase A was built to need none of it; `trip_mirror_ping` sits ready and uncalled until that host is named. ✅ **Recorded in this chain ON THE DAY** — which is what the v27.16/17 and v27.21 entries above exist to say was not done the previous two times.)

**Chain continued — v27.25 … v27.35, minted 2026-09-19 in the canon sweep, from `git show <hash> -- prisma/schema.prisma` plus the committed SQL, each checked against the live read of 2026-09-18** (`docs/prompts/drafts/sql-2026-09-18-canon-sweep-live-results.csv`, Q-numbers below). One commit = one version, in commit order. ⚠ **v27.25–v27.27 shipped in AUGUST, before v27.24 by date, and were never numbered at the time; they are numbered retroactively in commit order, so chain order ≠ calendar order for those three.** 🔴 This is the **third** time a module's schema reached production outside this chain (MRN v27.16/17, CI v27.21, now the trip module and its neighbours). Constraint and index text below is copied from the live read; where the live read has no row for an object, the source is named and it says "not in the live read".

- **v27.25** · 2026-08-07 · `6409f07c` · `users.notesFontSize` integer NOT NULL DEFAULT 11 — the per-user notes-band text size on `/mail-orders` (behaviour: `CLAUDE_BILLING.md §9`). Its CHECK `chk_users_notes_font_size` was 11–15 at `6409f07c` and was widened to **11–20** the same day by `2916b5f8`; both bounds come from the schema comment (`prisma/schema.prisma:153-155`) and `lib/mail-orders/notes-font-size.ts:26-27` — **not in the live read**. · live-verified 2026-09-18 (Q10a: `integer | nullable=NO | default=11`).
- **v27.26** · 2026-08-10 · `71e7b53a` · `mo_orders.updatedAt` timestamptz NOT NULL DEFAULT now(), **owned by a database trigger**: `trg_mo_orders_updated_at` `BEFORE UPDATE → EXECUTE FUNCTION set_updated_at_mo_orders()`. Modelled as `@default(now())` and deliberately **NOT** `@updatedAt` — the trigger is the single writer (the opposite case to `push_subscriptions`, §13). · live-verified 2026-09-18 (Q10a: `timestamp with time zone | nullable=NO | default=now()`; Q11: 1 trigger row).
- **v27.27** · 2026-08-21 · `f7c8d232` · `route_master.bayNumber` integer NULL — the loading bay a route is stacked at. Not unique and not a route id: several routes share a bay. Read by `lib/picking/queue.ts:310` and `lib/floor/queries.ts:366`. · live-verified 2026-09-18 (Q10a: `integer | nullable=YES | default=none`).
- **v27.28** · 2026-09-09 · `16eff3d5` · new table **`app_settings`** (5 columns: `id`, `settingKey` UNIQUE, `isEnabled` default false, `updatedById` → users `@relation("AppSettingsUpdatedBy")`, `updatedAt` `@default(now()) @updatedAt`) — per-FLAG, default-OFF, not to be confused with per-badge `app_tag_settings` (§7.10). Its unique and FK (`app_settings_settingKey_key`, `app_settings_updatedById_fkey`) come from the schema comment — **not in the live read**. Plus `orders.pickVisibleAt` timestamptz NULL and `orders.pickVisibleById` int NULL → users `@relation("OrderPickVisibleBy")`. 🔴 **`pickVisibleAt/ById` are PRESENT, DELIBERATELY UNUSED: no reader or writer** in `app/`, `lib/` or `components/` since slice 8 (`791a2cd6`) moved the gate to `trips.shownAt` — every hit is a comment (grep, both ways, 2026-09-19); only two underscore scratch scripts outside the `tsc` gate name them. · live-verified 2026-09-18 (Q10b: `app_settings` exists; Q10a: both columns `nullable=YES`; Q04: one row, `picking.visibilityGate` `isEnabled=false`). Schema block §7.16.
- **v27.29** · 2026-09-09 · `aead3c32` · new tables **`trips`** (24 columns at mint) and **`trip_drops`** (11 columns), with seven CHECKs on `trips` present from this mirror — `chk_trips_status` (then including `'loading'`, see v27.31), `chk_trips_type_code`, `chk_trips_seq_positive`, `chk_trips_vehicle_one_of`, `chk_trips_dispatched_complete`, `chk_trips_cancelled_complete`, `chk_trips_number_shape` (rewritten in v27.33) — and two on `trip_drops` (`chk_trip_drops_key`, `chk_trip_drops_seq_positive`); `trips_tripNumber_key` UNIQUE; the full UNIQUE `trips_date_type_seq_key` (replaced in v27.33); indexes `trips_date_idx`, `trips_status_idx`, `trips_vehicle_idx`, `trip_drops_trip_idx`, `trip_drops_customer_idx`; uniques `trip_drops_trip_key_key`, `trip_drops_trip_seq_key`. Definitions verbatim in §7.16. ⚠ The mirror's comment said `chk_trips_type_code` admits `('L','U','I')`; `62ea5f1b` recorded that the live CHECK admitted `'C'` all along. Plus `orders.tripDropId` int NULL → `trip_drops` (`onDelete: SetNull` and `orders_tripDropId_idx` per `schema.prisma` — the FK and index are **not in the live read**); `orders.loadedAt` timestamptz NULL / `orders.loadedById` int NULL → users `@relation("OrderLoadedBy", onDelete: SetNull)` — 🔴 **PRESENT, DELIBERATELY UNUSED: no reader or writer anywhere** (grep, both ways, 2026-09-19: zero hits outside `prisma/schema.prisma`); `transporter_master.isRealTransporter` boolean NOT NULL DEFAULT false (filters `app/api/floor/trips/options/route.ts:77`). · live-verified 2026-09-18 (Q05a, Q05b, Q10a, Q10b).
- **v27.30** · 2026-09-11 · `abd495f4` (SQL `sql/2026-09-11-hide-tag-scope.sql`, committed in `fb2f3853`) · `app_tag_settings` gains `scope` text NOT NULL DEFAULT 'everyone', `roleSlug` text NULL, `userId` int NULL (FK users ON DELETE CASCADE); `chk_app_tag_settings_scope`; three partial unique indexes `app_tag_settings_everyone_key` / `_role_key` / `_user_key` and two partial plain indexes `_role_idx` / `_user_idx`; the single-column UNIQUE on `tagKey` **DROPPED**. `upsert` on `tagKey` is no longer possible. Definitions verbatim in §7.10. · live-verified 2026-09-18 (Q05a, Q05b, Q10a).
- **v27.31** · 2026-09-14 · `c539aae4` · `chk_trips_status` drops `'loading'` (never written; zero rows) → `draft | released | dispatched | cancelled`. No SQL file committed; the `schema.prisma` comment is the mirror. · live-verified 2026-09-18 (Q05a).
- **v27.32** · 2026-09-14 · `c84f8faa` (SQL `db/slice-2-trip-activity.sql`) · new table **`trip_activity`** (7 columns) with `trip_activity_trip_fkey` ON DELETE RESTRICT, `trip_activity_actor_fkey`, `chk_trip_activity_action` (8 values at creation), indexes `trip_activity_trip_idx` and `trip_activity_created_idx`. · live-verified 2026-09-18 (Q05a, Q05b).
- **v27.33** · 2026-09-15 · `62ea5f1b` (SQL `sql/2026-09-15-trip-number-reuse.sql`) · the full UNIQUE `trips_date_type_seq_key` is **replaced** by the partial unique index `trips_date_type_seq_live_key … WHERE (status <> 'cancelled'::text)`; `chk_trips_number_shape` rewritten so a cancelled trip carries `-C` / `-C2` … and `lpad` pads to `greatest(2, length(seq))`; `chk_trip_activity_action` gains `'renamed'`. · live-verified 2026-09-18 (Q05a, Q05b).
- **v27.34** · 2026-09-15 · `791a2cd6` (SQL `sql/2026-09-15-slice8-show-per-trip.sql`) · `trips.shownAt` timestamptz(6) NULL, `trips.shownById` int NULL + `trips_shownById_fkey` ON DELETE SET NULL; `chk_trip_activity_action` gains `'shown'`, `'taken_back'`. The same SQL cleared every stale `orders.pickVisibleAt/ById` value (data, not schema). · live-verified 2026-09-18 (Q05a).
- **v27.35** · 2026-09-15 · `22ced2d8` (SQL `sql/2026-09-15-slice9-print-tab.sql`) · `trips.sentToBillingAt` / `sentToBillingById` / `billingCopiedAt` / `billingCopiedById` + `trips_sentToBillingById_fkey` and `trips_billingCopiedById_fkey`, both ON DELETE SET NULL; `chk_trip_activity_action` gains `'sent_to_billing'`, `'taken_back_from_billing'`, `'invoices_copied'` (14 values in all). The same SQL granted `billing_print` in `role_permissions` and `user_page_access` by copying `billing_picking` (data). · live-verified 2026-09-18 (Q05a).
- **v27.36** · 2026-09-19 · `f8647a6b` (SQL `sql/2026-09-19-route-clubs.sql`) · new tables **`route_clubs`** (5 columns) and **`route_club_members`** (5 columns) — routes that share a truck, one card on Floor's By route view. `route_clubs_delivery_type_fkey` ON DELETE RESTRICT; `route_club_members_club_fkey` is a **composite FK** `("clubId","deliveryTypeId") → route_clubs(id,"deliveryTypeId") ON DELETE CASCADE`; `route_club_members_route_fkey` ON DELETE RESTRICT; uniques `route_clubs_id_type_key`, `route_clubs_type_name_key`, `route_clubs_type_sort_key`, `route_club_members_type_route_key`, `route_club_members_club_sort_key`; CHECKs `chk_route_clubs_sort`, `chk_route_club_members_sort`. Data: the three Local clubs, `sql/2026-09-19-route-clubs-local.sql` (`ac493149`). Definitions and rules in §7.17. · live-verified 2026-09-19 (the file's own check: 10 columns + 10 constraints; the seed's check: 6 member rows). ✅ **Recorded in this chain ON THE DAY.**
- **v27.37** · 2026-09-19 · `a034709e` (Prisma model) · SQL `sql/2026-09-19-load-plan-config.sql` (`ce10bfb1`) · new table **`load_plan_config`** (3 columns: `deliveryTypeId` integer PK and FK → `delivery_type_master` ON DELETE RESTRICT (`load_plan_config_delivery_type_fkey`), `config` jsonb NOT NULL, `updatedAt` timestamptz(6) NOT NULL DEFAULT now()) + CHECK `chk_load_plan_config_object` (`jsonb_typeof(config) = 'object'`), seeded with the Upcountry rules in the same DO block. §7.18. ⚠ **NOT YET RUN LIVE when this entry was written** — the owner runs the file in the SQL Editor; until then the app reads "Load plan not set up" (the reader never throws). Recorded on the day so the chain is not behind the code a fourth time.
- **v27.38** · 2026-09-21 · SQL `sql/2026-09-21-load-plan-v2.sql` (generated from `docs/data/load-plan/*.csv`; 🔴 the SQL and the rates CSV are **NOT in git** — they carry rates and the repo is public; see §7.19) · new tables **`load_plan_area_rate`** (11 columns) and **`load_plan_area_pair`** (3 columns), and eight NEW KEYS on the Upcountry `load_plan_config.config` (existing keys kept): `routeSides`, `vehicles`, `maxPlacesPerTruck`, `pairMinTimes`, `bulkKg`, `truckPenaltyRs`, `holdSmallUnlessOverdue`, `newArea`. One DO block, all or nothing. §7.19. ⚠ **NOT YET RUN LIVE when this entry was written**; no Prisma model yet (nothing reads the tables — the engine step adds the models). 🔴 **Rates are internal — never sent to a browser** (§7.19).
- **v27.39** · 2026-09-22 · SQL `sql/2026-09-22-billing-telephonic.sql` (Prisma models in the same commit) · **RUN LIVE 2026-09-22 and verified** — text below is the live `pg_constraint` / `pg_indexes` read, not the code. New table **`so_tags`** (13 columns; SO numbers billing tags `hold` / `ci` for telephonic orders): `so_tags_pkey`; `chk_so_tags_tag` `CHECK ((tag = ANY (ARRAY['hold'::text, 'ci'::text])))`; `chk_so_tags_status` `CHECK ((status = ANY (ARRAY['waiting'::text, 'matched'::text])))` — "expired" is derived at read time, never stored; `so_tags_addedById_fkey` `FOREIGN KEY ("addedById") REFERENCES users(id) ON DELETE RESTRICT`; `so_tags_removedById_fkey` `… ON DELETE SET NULL`; 🔴 the **partial** unique index `so_tags_soNumber_live_key` `UNIQUE … USING btree ("soNumber") WHERE ("isRemoved" = false)` — not expressible in Prisma, recorded as a model comment (same class as `trips_date_type_seq_live_key`), so there is **no `findUnique` by `soNumber`**. New table **`so_tag_matches`** (6 columns; one row per OBD a tag hit, `ciSkipReason` nullable): `so_tag_matches_pkey`; `so_tag_matches_soTagId_orderId_key` `UNIQUE ("soTagId", "orderId")`; `so_tag_matches_soTagId_fkey` → `so_tags(id)` and `so_tag_matches_orderId_fkey` → `orders(id)`, both `ON DELETE RESTRICT`; index `so_tag_matches_orderId_idx` `USING btree ("orderId")` (the FK's referencing side). Every name is Prisma's default, so no `map:`. Two FKs to `users` → relations **`SoTagAddedBy`** / **`SoTagRemovedBy`**, named on both sides (§7.3); `SoTagMatchTag`, `SoTagMatchOrder`. **`chk_ci_returns_source` widened** — was `CHECK ((source = ANY (ARRAY['manual'::text, 'auto_finding'::text])))`, now `CHECK ((source = ANY (ARRAY['manual'::text, 'auto_finding'::text, 'auto_bill_only'::text])))`; nothing writes `auto_bill_only` yet (`CLAUDE_CI.md §3`). Data: an all-false `user_page_access` row for page key **`billing_telephonic`** for every user — 40 rows, 0 granted. ⚠ The key is not yet in `ALL_PAGE_KEYS` (the page is not built); the rows are ahead of the code on purpose, like the 2026-09-11 fill.
- **v27.40** · 2026-09-22 · SQL `sql/2026-09-22-ci-source-floor.sql` (a RECORD — run live 2026-09-22 by Smart Flow before the file was written) · **`chk_ci_returns_source` widened to a fourth value** — was `CHECK ((source = ANY (ARRAY['manual'::text, 'auto_finding'::text, 'auto_bill_only'::text])))`, now `CHECK ((source = ANY (ARRAY['manual'::text, 'auto_finding'::text, 'auto_bill_only'::text, 'floor'::text])))`. `'floor'` = a full-bill, material-not-moved CI raised from the Floor desk, which also takes the bill off the floor; writer `app/api/floor/ci/route.ts`. No Prisma model change (`source` is a plain String); the code mirror is `CiSource` / `ciSourceTag` in `lib/ci/types.ts` and the `ci_returns` comment block in `prisma/schema.prisma`. ✅ Recorded in this chain on the day.
- **v27.41** · 2026-09-24 · SQL `sql/2026-09-24-billing-mo-actions.sql` (Prisma models in the same commit) · **RUN LIVE 2026-09-24 and verified** by the file's own PART 6 (8 columns present, 3 FKs `ON DELETE SET NULL`, the index present, 0 rows marked) · Billing mail-order actions, design `docs/prompts/drafts/web-update-2026-09-24-billing-mo-actions.md` (v4). **`mo_orders`** gains `billOnlyAt` timestamptz NULL + `billOnlyById` int NULL → users (`mo_orders_billOnlyById_fkey`, SET NULL, relation **`MoOrderBillOnlyBy`**) — billing pressed **CI** (bill-only) — and `handAt` timestamptz NULL + `handById` int NULL → users (`mo_orders_handById_fkey`, SET NULL, **`MoOrderHandBy`**) — billing pressed **Hand** (the dealer collects). `mo_orders` now has THREE FKs to `users` (with `MoOrderPunchedBy`), all named on both sides (§7.3). **`orders`** gains `handAt` / `handById` → users (`orders_handById_fkey`, SET NULL, **`OrderHandBy`** — the EIGHTH named users relation on `orders`). 🔴 Hand is a timestamp + actor, **never a `dispatchStatus` value** (every board predicate pins `'dispatch'`). **`so_tags`** gains `fromMailOrder` boolean NOT NULL DEFAULT false — the tag was written because a mail order is marked CI, not typed on the Telephonic tab; a FLAG, not a `moOrderId`, because one live tag per SO can be shared by two marked mail orders. **`trips`** gains `isHand` boolean NOT NULL DEFAULT false — a Hand trip (no vehicle; stays `draft` for life). 🔴 One **partial** index, not expressible in Prisma and recorded as a model comment: `mo_orders_billOnly_soNumber_idx ON mo_orders ("soNumber") WHERE "billOnlyAt" IS NOT NULL` (same class as `so_tags_soNumber_live_key`). Every FK name is Prisma's default, so no `map:`. No data written, no backfill (NULL/false = "not marked"). The typed ship-to + challan part of the design (§5) is **parked** and none of it is in this version. ✅ Recorded in this chain on the day.
- **v27.42** · 2026-09-27 · SQL `docs/prompts/drafts/2026-09-27-pick-delete-table.sql` (Prisma model in the same commit) · **RUN LIVE 2026-09-27 by Smart Flow and verified** by the file's own read-only block (35 rows as expected). Text below is the live `pg_constraint` / `pg_indexes` read, not the code. Billing "Pick delete" — design `docs/prompts/drafts/web-update-2026-09-27-billing-pick-delete.md`, plan `code-discovery-2026-09-27-pick-delete-build-plan.md`. New table **`pick_delete_decisions`** (14 columns): `id` serial PK, `soNumber` text, `kind` text, `orderIds` integer[] (the decided set, written sorted ascending), `deletedOrderId` int NULL, `deletedFromStage` text NULL, `deletedPickerId` int NULL, `keptOrderIds` integer[] NOT NULL DEFAULT '{}', `decidedById` int, `decidedAt` / `undoneAt` / `createdAt` / `updatedAt` timestamptz(6), `undoneById` int NULL. **Five CHECKs, none expressible in Prisma:** `chk_pick_delete_decisions_kind: CHECK ((kind = ANY (ARRAY['all_ok'::text, 'pick_delete'::text])))` · `chk_pick_delete_decisions_member: CHECK ((("deletedOrderId" IS NULL) OR ("deletedOrderId" = ANY ("orderIds"))))` · `chk_pick_delete_decisions_set: CHECK ((cardinality("orderIds") >= 2))` · `chk_pick_delete_decisions_shape: CHECK ((((kind = 'all_ok'::text) AND ("deletedOrderId" IS NULL) AND ("deletedFromStage" IS NULL) AND ("deletedPickerId" IS NULL)) OR ((kind = 'pick_delete'::text) AND ("deletedOrderId" IS NOT NULL) AND ("deletedFromStage" IS NOT NULL))))` · `chk_pick_delete_decisions_undo: CHECK ((("undoneById" IS NULL) OR ("undoneAt" IS NOT NULL)))`. **Four FKs:** `decidedById` → users(id) RESTRICT · `deletedOrderId` → orders(id) RESTRICT · `deletedPickerId` → users(id) SET NULL · `undoneById` → users(id) SET NULL — THREE FKs to `users`, so relations **`PickDeleteDecidedBy`** / **`PickDeleteUndoneBy`** / **`PickDeleteDeletedPicker`** are named on both sides (§7.3), plus **`PickDeleteDeletedOrder`** on `orders`. 🔴 **Two PARTIAL unique indexes, recorded as a model comment, never `@@unique`:** `pick_delete_decisions_all_ok_live_key ("soNumber","orderIds") WHERE kind='all_ok' AND "undoneAt" IS NULL` and `pick_delete_decisions_deleted_live_key ("deletedOrderId") WHERE kind='pick_delete' AND "undoneAt" IS NULL` (same class as `so_tags_soNumber_live_key`). Plain indexes, modelled with explicit `map:`: `pick_delete_decisions_so_idx` ("soNumber"), `_decided_idx` ("decidedAt" DESC), `_picker_idx` ("deletedPickerId","decidedAt"), `_deleted_order_idx` ("deletedOrderId"). `updatedAt` has no trigger — Prisma `@updatedAt` advances it. Ownership: the duplicate-SO RULE stays Picking's (`lib/picking/duplicate-so.ts` will read the active `all_ok` rows); only Billing writes the table. Page key **`billing_pick_delete`** registered in `lib/permissions.ts` in the same commit (no rows, no UI yet). No data written. ✅ Recorded in this chain on the day.
- **v27.43** · 2026-09-29 · SQL `sql/2026-09-29-so-login-tables.sql` (Prisma models in the same commit) · **RUN LIVE 2026-09-29 by Smart Flow and verified** by the file's own read-only block (constraints 6 / 7 / 6, indexes 3 / 3 / 3, 5 FKs). Sales-officer OTP login, 🔴 **deliberately SEPARATE from staff NextAuth** (discovery `docs/prompts/drafts/code-discovery-2026-09-29-po2-so-login.md` §A Option 2; code `lib/so-auth/`, `app/api/so-lab/auth/*`, superuser-gated test page `/so-lab`; record `code-update-2026-09-29-so-otp-login.md`). Three new tables. **`so_order_access`** (8 columns: `id` serial PK, `salesOfficerId`, `grantedById`, `grantedAt`, `revokedAt` NULL, `revokedById` NULL, `note` NULL, `updatedAt`) — the order-access grant, deliberately NOT a column on `sales_officer_master`, so whoever edits the SO master cannot grant or revoke it. FKs `so_order_access_salesOfficerId_fkey` → sales_officer_master RESTRICT (the grant history is the audit record) · `so_order_access_grantedById_fkey` → users RESTRICT · `so_order_access_revokedById_fkey` → users SET NULL — TWO FKs to `users`, so relations **`SoOrderAccessGrantedBy`** / **`SoOrderAccessRevokedBy`** are named on both sides (§7.3), plus **`SoOrderAccessOfficer`** on `sales_officer_master`. CHECKs `chk_so_order_access_revoke` (`"revokedById" IS NULL OR "revokedAt" IS NOT NULL` — one-directional because of SET NULL) · `chk_so_order_access_revoke_order` (`"revokedAt" >= "grantedAt"`). 🔴 **PARTIAL unique `so_order_access_live_key ("salesOfficerId") WHERE "revokedAt" IS NULL`** — one live grant per SO, revoked rows kept as history, a re-grant is a NEW row; recorded as a model comment, never `@@unique`. Plain `so_order_access_so_idx`. **`so_login_codes`** (9 columns) — one row per code issued, `codeHash` only (HMAC-SHA256 keyed from `AUTH_SECRET` with the fixed label `orbit-so-otp:v1`); `so_login_codes_salesOfficerId_fkey` CASCADE (relation `SoLoginCodeOfficer`); CHECKs `chk_so_login_codes_email_normalised` (email = lower(btrim(email)), not empty) · `chk_so_login_codes_hash_not_plain` (char_length >= 32 — a plaintext 6-digit code is unstorable) · `chk_so_login_codes_attempts` (>= 0) · `chk_so_login_codes_expiry` (`"expiresAt" > "createdAt"`) · `chk_so_login_codes_used`; indexes `so_login_codes_so_created_idx` ("salesOfficerId", "createdAt" DESC) and `so_login_codes_ip_created_idx` ("requestedIp", "createdAt" DESC). **`so_sessions`** (9 columns) — server-side 30-day sessions storing only the SHA-256 of the cookie token (cookie `orbit_so_session`); `so_sessions_tokenHash_key` UNIQUE, `so_sessions_salesOfficerId_fkey` CASCADE (relation `SoSessionOfficer`); CHECKs `chk_so_sessions_hash_not_plain` · `chk_so_sessions_expiry` · `chk_so_sessions_revoked`; index `so_sessions_so_idx`. Code limits (6 digits, 10 min, 5 tries, 60 s cooldown, 10 codes per IP per hour, 30-day session) are app rules in `lib/so-auth/constants.ts`, not constraints. **Data written the same day by Smart Flow:** TEST sales officer `sales_officer_master` id **19** ('TEST — Smart Flow', active — ⚠ it appears in the Customer-master SO dropdowns; deactivate after testing) and `so_order_access` id 1 (salesOfficerId 19, grantedById 1). ✅ Recorded in this chain on the day.

- **v27.44** · 2026-09-30 · SQL `sql/2026-09-30-access-notebook.sql` (no Prisma model change — no new table) · **SQL committed 2026-09-30; APPLIED TO LIVE 2026-09-30 ~00:30 IST (Smart Flow), verified: 3 keys + 6 triggers enabled; ACCESS_CACHE flipped 'on' 2026-09-30 ~00:35 IST; hand tests a-d passed.** The access notebook, plan of record `docs/prompts/drafts/code-plan-2026-09-29-auth-access-notebook.md`. New plpgsql function **`bump_access_version()`** (`RETURNS trigger`; adds 1 to `system_config` `ACCESS_VERSION`, tolerant of a non-numeric value; deliberately does NOT swallow errors, so a failed bump fails the access write) and **six statement-level AFTER triggers**: `trg_access_version_upa` (INSERT/UPDATE/DELETE on `user_page_access`), `trg_access_version_rp` (`role_permissions`), `trg_access_version_ur` (`user_roles`), `trg_access_version_as` (`attendance_settings`), `trg_access_version_u_id` (INSERT/DELETE on `users`) and `trg_access_version_u_upd` (UPDATE OF `"isActive"`, `"isSuperuser"`, `"roleId"`, `"attendanceTestUser"`, `"attendanceExempt"` on `users` — `attendanceConsentVersion` deliberately excluded, owner tweak 2026-09-30). Data rows (not schema): `system_config` keys `ACCESS_VERSION` = `'1'` and `ACCESS_CACHE` = `'off'` (only the exact `'on'` enables the notebook). Code reads both keys in the same 30 s read as `ACCESS_SOURCE` (`lib/access/source.ts`). Behaviour, the switch and the lever → `docs/prompts/drafts/code-update-2026-09-30-access-notebook.md`; the §5 and §13 wording it still owes is listed there.
- **v27.45** · 2026-09-30 · SQL `sql/2026-09-30-live-changes.sql` (Prisma models `live_changes`, `live_feed_meta` in the same commit — hand-mirrored, `txId` / `prunedThroughTxId` modelled as `Unsupported("xid8")`, so every read of them is `$queryRaw`) · **SQL committed 2026-09-30; APPLIED TO LIVE 2026-09-30 ~01:00 IST (Smart Flow); verification + TEST OK (a:0 b:0 c:1 d:3 e: write ok + 0 lines)** — verification showed 2 tables, 11 columns, 3 indexes, 2 CHECKs, 3 `orders` triggers `enabled = O`, the meta row, anon cannot read; `sql/2026-09-30-live-changes-TEST.sql` returned "TEST OK — rolled back (… trip lines: 0)". Live feed step 1, design `docs/prompts/drafts/code-discovery-2026-09-29-live-change-feed.md` §C/§M. New table **`live_changes`** (7 columns: `seq` bigint GENERATED ALWAYS AS IDENTITY PK, `"txId"` xid8 NOT NULL DEFAULT `pg_current_xact_id()`, `entity` text, `"entityId"` text, `op` text, `"sourceTable"` text, `"createdAt"` timestamptz(6) DEFAULT now()) with CHECKs `chk_live_changes_entity` (`order`|`trip`|`config`) and `chk_live_changes_op` (`I`|`U`|`D`) and ONE secondary index `live_changes_tx_seq_idx ("txId", seq)`; new table **`live_feed_meta`** (4 columns: `id` text PK, `"prunedThroughTxId"` xid8 NULL, `"prunedAt"` timestamptz(6) NULL, `"updatedAt"` timestamptz(6) DEFAULT now()) with one row `'live_changes'`. `REVOKE ALL` on both tables and the identity sequence FROM `anon`, `authenticated`. Three plpgsql functions `live_changes_orders_ins()` / `_upd()` / `_del()` and three **statement-level AFTER triggers with transition tables** on `orders`: `trg_live_changes_orders_ins` (NEW TABLE `lc_new`), `trg_live_changes_orders_upd` (OLD TABLE `lc_old`, NEW TABLE `lc_new`), `trg_live_changes_orders_del` (OLD TABLE `lc_old`). A row is recorded when `(to_jsonb(new) - 'updatedAt') IS DISTINCT FROM (to_jsonb(old) - 'updatedAt')`; an order on a trip (before or after) also records `entity='trip'`. 🔴 **Every function swallows its own failure (`EXCEPTION WHEN OTHERS → RAISE WARNING → RETURN NULL`) — deliberately the OPPOSITE of v27.44's `bump_access_version()`, which fails the write. A broken change book must never fail an order write; a missed access bump must never pass silently. Do not harmonise them.** Nothing reads the table yet. Kill switch `ALTER TABLE orders DISABLE TRIGGER trg_live_changes_orders_{ins,upd,del};`. Record `docs/prompts/drafts/code-update-2026-09-30-live-changes-step1.md`.
- **v27.46** · 2026-09-30 · SQL `sql/2026-09-30-live-changes-step4.sql` + `sql/2026-09-30-order-status-logs-cancelled-idx.sql` (no Prisma model change; the partial index recorded as a comment on `order_status_logs` in `schema.prisma`) · **SQL committed; APPLIED TO LIVE 2026-09-30 ~01:38 IST (Smart Flow); triggers 69 on 23 tables enabled (`O`), 7 functions; index `order_status_logs_cancelled_created_idx` created (16 kB); TEST OK (23 checked, 0 skipped, 0 failed).** Live feed step 4, design `docs/prompts/drafts/code-discovery-2026-09-29-live-change-feed.md` §B.4. New function `live_changes_keys(jsonb, text[]) RETURNS SETOF text` (expands array keys, skips NULLs) and six trigger functions `live_changes_child_{ins,upd,del}()` (arguments: entity, `self`|`parent`, key column(s)) and `live_changes_config_{ins,upd,del}()`, all swallowing their own failure exactly like v27.45; **69 statement-level AFTER triggers with transition tables** `trg_live_changes_<table>_{ins,upd,del}` on 23 tables — ORDER children → `entity 'order'`: `pick_assignments` (`order_id`), `tint_assignments`, `order_splits`, `import_obd_query_summary`, `ci_returns`, `so_tag_matches` (`"orderId"`), `pick_delete_decisions` (`"orderIds"`, `"keptOrderIds"`, `"deletedOrderId"`); TRIP → `entity 'trip'`: `trips` (`id`, own op), `trip_drops`, `trip_activity` (`"tripId"`); CONFIG → `entity 'config'`, `entityId` = table name: `delivery_point_master`, `area_master`, `route_master`, `delivery_type_master`, `dispatch_slot_master`, `vehicle_master`, `transporter_master`, `route_clubs`, `route_club_members`, `load_plan_config`, `app_settings`, `obd_visibility_rules`, `app_tag_settings`. UPDATE change test is key-free: `(new EXCEPT old) ∪ (old EXCEPT new)` over `to_jsonb(row) - 'updatedAt'`. Deliberately NOT triggered: `order_status_logs`, `users` and the other access tables (they carry v27.44's bumps), `system_config`, `live_*`. Plus the partial index **`order_status_logs_cancelled_created_idx ON order_status_logs ("createdAt") WHERE "toStage" = 'cancelled'`** for `lib/floor/queries.ts getFloorCancelled` (the only reader filtering on `toStage`); built with a plain `CREATE INDEX` (a SHARE lock blocks log inserts for the build — run after hours). Record `docs/prompts/drafts/code-update-2026-09-30-live-feed-step4.md`.
- **v27.47** · 2026-09-30 · SQL `sql/2026-09-30-live-changes-billing.sql` + `-TEST.sql` (no Prisma model change — the CHECK is not modelled) · **SQL committed; APPLIED TO LIVE: pending.** Live feed for Billing, step 2b-i, plan `docs/prompts/drafts/code-plan-2026-09-30-billing-live-feed.md` §D. **`chk_live_changes_entity` widened** (DROP + ADD in one `ALTER TABLE`, ACCESS EXCLUSIVE on `live_changes` for the validation — 499 rows at mint, milliseconds) from (`order`|`trip`|`config`) to (`order`|`trip`|`config`|`mail_order`|`so_tag`) — widened FIRST, because a trigger line the old CHECK rejects is swallowed as a WARNING and silently lost. **9 statement-level AFTER triggers** on step 4's generic `live_changes_child_{ins,upd,del}()` (no new function): `mo_orders` → `entity 'mail_order'`, `entityId` = `mo_orders.id` (`self`); `so_tags` → `entity 'so_tag'`, `so_tags.id` (`self`); `pick_findings` → `entity 'order'`, `"orderId"` (`parent` — confirming / reporting a finding writes no `orders` row, `app/api/picking/findings/{confirm,report}`). ⚠ `trg_mo_orders_updated_at` (BEFORE UPDATE, `set_updated_at_mo_orders()` = unconditional `NEW."updatedAt" = now()`, read live 2026-09-30) is untouched and not fought: the AFTER diff drops `"updatedAt"`, so a no-op or stamp-only update writes nothing (the TEST proves it). Nothing reads the two new entities until `app_settings 'live.feed.billing'` is ON (absent at mint); Floor names its topics (`order,trip,config`) and never sees them. Kill switch: `ALTER TABLE {mo_orders|so_tags|pick_findings} DISABLE TRIGGER trg_live_changes_<table>_{ins,upd,del};`. Record `docs/prompts/drafts/code-update-2026-09-30-billing-live-feed-2b-i.md`.
- **v27.48** · 2026-09-30 · SQL `sql/2026-09-30-live-changes-tint.sql` + `-TEST.sql` (no Prisma model change) · **SQL committed 2026-09-30; APPLIED TO LIVE 2026-09-30 20:16 IST (Smart Flow): pre-check 72 `trg_live_changes_*` triggers → after main 75 (`delivery_challans` del/ins/upd = O); TEST "TEST OK — rolled back (6 checks, 0 failed)". v27.47 (Billing) still NOT applied at that time — entity check = order/trip/config.**. Live feed for Tint, plan `docs/prompts/drafts/code-plan-2026-09-30-tint-live-feed.md` §B / §G Step 2 / decision 5. **3 statement-level AFTER triggers** `trg_live_changes_delivery_challans_{ins,upd,del}` on step 4's generic `live_changes_child_{ins,upd,del}()` (no new function): `delivery_challans` → `entity 'order'`, `entityId` = `"orderId"` (`parent`, op `U`; the column is NOT NULL and UNIQUE). Why: the Tint Manager board shows the challan number and the void pre-warning, and a challan create / edit / void (`app/api/tint/manager/challans/[orderId]`) writes no `orders` / `tint_assignments` / `order_splits` row, so the feed never saw it. **The CHECK is NOT touched** (`order` is allowed before and after v27.47's widening) — **v27.47 and v27.48 are independent and can be applied in either order**. `delivery_challans` has no trigger of its own; `"updatedAt"` is Prisma's `@updatedAt`, so a no-op or stamp-only update writes nothing (the TEST proves it, plus a real change, a void, and an insert + delete of a throw-away challan). Trigger total after apply: **75** without v27.47, **84** with it. `tinter_issue_entries(_b)` deliberately NOT triggered (plan decision 5: every create also writes `tint_assignments` / `order_splits`, both triggered). Kill switch: `ALTER TABLE delivery_challans DISABLE TRIGGER trg_live_changes_delivery_challans_{ins,upd,del};`. Record `docs/prompts/drafts/code-update-2026-09-30-tint-challan-trigger.md`.
- **v27.49** · 2026-09-30 (minted 2026-10-01) · SQL `sql/2026-09-30-so-drafts-favourites.sql` (Prisma models in the C.2b commit) · **RUN LIVE 2026-09-30 by Smart Flow and verified** by the file's own read-only grid (4 tables, constraints 8 / 7 / 3 / 5, indexes 3 / 1 / 2 / 2, 4 FKs ON DELETE CASCADE, 0 rows). ⚠ The file was DRAFTED as "v27.48"; that number went to the tint trigger above first, so it is minted here as v27.49 and its header relabelled. SO order pipeline phase B — `/po2`'s phone-only state moved to the database per sales officer for the `/so-lab` board (decisions `docs/prompts/drafts/web-update-2026-09-30-so-order-pipeline.md`; code `lib/so-order/store.ts`, `app/api/so-lab/{state,live-draft,drafts/[clientId],favourites,stars}`, `app/so-lab/_board/so-storage.ts`; record `code-update-2026-09-29-so-otp-login.md` §C.2b). Four new tables, every FK → `sales_officer_master` **ON DELETE CASCADE** (personal UI state; never fires in practice — SOs are deactivated, and `so_order_access` RESTRICT blocks deleting a granted SO). **`so_saved_drafts`** (10 columns) — one jsonb `snapshot` per named draft in the `V2Snapshot` shape, migrated on read by `migrateLine` on the client; `so_saved_drafts_salesOfficerId_fkey`; CHECKs `chk_so_saved_drafts_client_id`, `chk_so_saved_drafts_name`, `chk_so_saved_drafts_label`, `chk_so_saved_drafts_snapshot_shape`, `chk_so_saved_drafts_snapshot_size` (≤ 64 KB), `chk_so_saved_drafts_snapshot_version`; unique `so_saved_drafts_so_client_key` ("salesOfficerId","clientId"), index `so_saved_drafts_so_saved_idx` ("salesOfficerId","savedAt" DESC). **`so_live_drafts`** (7 columns, PK `salesOfficerId`) — the in-progress order, one row per SO, `revision` for optimistic concurrency (409 on a stale revision); `so_live_drafts_salesOfficerId_fkey`; CHECKs `chk_so_live_drafts_snapshot_shape`, `chk_so_live_drafts_snapshot_size`, `chk_so_live_drafts_snapshot_version`, `chk_so_live_drafts_revision`, `chk_so_live_drafts_device_id`. **`so_fav_products`** (4 columns) — one row per favourite tile; `so_fav_products_salesOfficerId_fkey`; `chk_so_fav_products_tile_key`; unique `so_fav_products_so_tile_key`. **`so_starred_dealers`** (7 columns) — both star lists; `so_starred_dealers_salesOfficerId_fkey`; `chk_so_starred_dealers_list` (`dealer` / `shipto`), `chk_so_starred_dealers_code`, `chk_so_starred_dealers_name`; unique `so_starred_dealers_so_list_code_key`. Relations **`SoSavedDraftOfficer`**, **`SoLiveDraftOfficer`**, **`SoFavProductOfficer`**, **`SoStarredDealerOfficer`**, named on both sides. Row-count caps — 20 drafts (oldest trimmed), 8 favourites (9th refused, never evicted), 200 stars per list — and the 24 h live-draft expiry are CODE rules in `lib/so-order/store.ts` / `so-storage.ts`. Write budget ~15-25 writes per active SO per hour; no polling. No `live_changes` trigger — no staff screen reads these tables. 🔴 No import of old `po2_*` phone data (owner, 2026-10-01). ✅ Recorded in this chain the day the code shipped.
- **v27.50** · 2026-10-01 (minted 2026-10-02) · SQL `sql/2026-10-01-mo-orders-held-by.sql` (a record — the statement text was not handed over, so its DDL is reconstructed to the live result) · Prisma `heldAt`, `heldById`, `heldBy @relation("MoOrderHeldBy")` on `mo_orders` + back-relation `moOrdersHeld` on `users` · **RUN LIVE 2026-10-01 by Smart Flow and verified** — live text: column `heldAt` timestamp with time zone NULL · column `heldById` integer NULL · constraint `mo_orders_heldById_fkey` FOREIGN KEY ("heldById") REFERENCES users(id) ON DELETE SET NULL. **2026-10-01: `mo_orders.heldAt/heldById` — who pressed ⚑ Hold on a mail order; null = parser/auto or pre-2026-10-01.**
- **v27.51** · 2026-10-02 · SQL `sql/2026-10-02-freight-trips.sql` (a record — `docs/prompts/drafts/code-discovery-2026-10-01-freight-trips.md` §H run UNCHANGED; no verify CSV in the repo) · **RUN LIVE 2026-10-02 by Smart Flow and verified: 3 tables · 23 constraints · 10 indexes, incl. `freight_trip_bills_order_active_key … WHERE ("removedAt" IS NULL)`.** Freight Trips — a report-only "paper trip" layer over HELD bills (code `lib/freight-trips/*`, `app/api/freight-trips/*`, page key `freight_trips`). **`freight_trips`** (16 columns: id, `tripNumber` UNIQUE `freight_trips_tripNumber_key`, `tripDate` date, seq, `vehicleId?` → vehicle_master, `adhocVehicleNo?`, `transporterId?` → transporter_master, `driverName?`/`driverPhone?` SNAPSHOTS, note, status DEFAULT 'active', `cancelledAt/ById` (SET NULL), `createdAt/ById`, `updatedAt`); UNIQUE `freight_trips_tripDate_seq_key` ("tripDate", seq) — full, numbers NEVER reused; CHECKs `chk_freight_trips_status` (active|cancelled), `chk_freight_trips_seq_positive`, `chk_freight_trips_number_shape` ('F-' || YYMMDD || '-' || lpad(seq, greatest(2, length(seq)), '0')), `chk_freight_trips_vehicle_one_of`, `chk_freight_trips_cancelled_complete`. **`freight_trip_bills`** (8 columns: id, `freightTripId` → freight_trips RESTRICT, `orderId` → orders RESTRICT, `addedAt/ById`, `removedAt/ById` (SET NULL), `removedReason`); 🔴 **partial unique `freight_trip_bills_order_active_key` ("orderId") WHERE "removedAt" IS NULL = one bill on at most ONE active freight trip — NOT modelled as `@@unique`**; CHECKs `chk_freight_trip_bills_removed_reason` (removed|trip_cancelled), `chk_freight_trip_bills_removed_complete`; indexes `freight_trip_bills_freightTripId_idx`, `freight_trip_bills_orderId_idx`. **`freight_trip_activity`** (7 columns, `freightTripId` RESTRICT, `actorId` → users); `chk_freight_trip_activity_action` (created, bills_added, bills_removed, vehicle_changed, details_changed, cancelled); indexes `freight_trip_activity_freightTripId_createdAt_idx`, `freight_trip_activity_created_idx` ("createdAt" DESC). Relations `FreightTripCreatedBy`, `FreightTripCancelledBy`, `FreightTripBillAddedBy`, `FreightTripBillRemovedBy`, `FreightTripActivityActor`, `FreightTripBillOrder` named on both sides. 🔴 No freight action writes `orders`, `trips`, `trip_drops`, `trip_activity` or `order_status_logs`. No `live_changes` trigger (§13).
- **v27.52** · 2026-10-03 · SQL `sql/2026-10-03-orders-direct-loaded.sql` (Prisma fields in the same commit) · **RUN LIVE 2026-10-03 by Smart Flow and verified** by the file's own read-only block — live text: column `directLoadedAt` timestamp with time zone · udt timestamptz · precision 6 · nullable YES · column `directLoadedById` integer · udt int4 · nullable YES · constraint `orders_directLoadedById_fkey` · f · FOREIGN KEY ("directLoadedById") REFERENCES users(id) ON DELETE SET NULL · index: none (by design) · rows marked: 0. **`orders.directLoadedAt/ById` — picking "Direct Loading": the supervisor sends a bill to `pick_checked` with no picker; the bill is loaded from stock.** A flag beside the stage, not a new `workflowStage` value (21 files key on `pick_checked`; a new stage falls through every one) and not on `pick_assignments` (`pickerId`/`assignedById` are NOT NULL — a bill with no picker has no row). Relation `OrderDirectLoadedBy` + back-relation `ordersDirectLoaded` on `users`, the NINTH named `orders → users` FK (§7.3). 🔴 Distinct from `loadedAt/loadedById` (v27.29), which stay reserved for Vehicle Loading. No index — same call as `handAt` (v27.41). ⚠ `sql/2026-10-03-trip-redelivery.sql`, written the same day, is NOT minted and takes the next number when it runs. Nothing in the app reads or writes the columns yet.

- **v27.53** · 2026-10-03 · SQL `sql/2026-10-03-trip-redelivery.sql` (Prisma model `trip_redeliveries` + back-relations in the same commit) · **RUN LIVE 2026-10-03 11:25 IST by Smart Flow and verified** by the file's own STEP 4 read-back (31 rows). Trip re-delivery — plan of record `docs/prompts/drafts/web-update-2026-10-03-trip-redelivery.md` (rev 5, §3), discovery `docs/prompts/drafts/code-discovery-2026-10-03-trip-redelivery.md`. New table **`trip_redeliveries`** (14 columns: `id` serial PK, `tripId`, `tripDropId`, `orderId` int NOT NULL, `obdNumber` text NOT NULL, `invoiceNo` text NULL, `attemptNo` int NOT NULL, `prevTripId` int NULL, `reason` text NOT NULL, `note` text NULL, `confirmedReturn` boolean NOT NULL DEFAULT false, `createdAt` timestamptz(6) DEFAULT now(), `createdById` int NOT NULL, `updatedAt` timestamptz(6) DEFAULT now()). Live text: `chk_trip_redeliveries_attempt: CHECK (("attemptNo" >= 2))` · `chk_trip_redeliveries_reason: CHECK ((reason = ANY (ARRAY['site_closed'::text, 'wrong_dispatch'::text])))` · `trip_redeliveries_trip_fkey: FOREIGN KEY ("tripId") REFERENCES trips(id) ON DELETE RESTRICT` · `trip_redeliveries_drop_fkey: FOREIGN KEY ("tripDropId") REFERENCES trip_drops(id) ON DELETE RESTRICT` · `trip_redeliveries_order_fkey: FOREIGN KEY ("orderId") REFERENCES orders(id) ON DELETE RESTRICT` · `trip_redeliveries_prev_trip_fkey: FOREIGN KEY ("prevTripId") REFERENCES trips(id)` · `trip_redeliveries_created_by_fkey: FOREIGN KEY ("createdById") REFERENCES users(id)` · `trip_redeliveries_trip_order_key: UNIQUE ("tripId", "orderId")` · `trip_redeliveries_pkey: PRIMARY KEY (id)`; indexes `trip_redeliveries_drop_idx ("tripDropId")`, `trip_redeliveries_order_idx ("orderId")` (all modelled with explicit `map:`). **`chk_trip_activity_action` widened 14 → 16** (`_v2` add → drop → rename fence): `'created', 'bills_added', 'bills_removed', 'vehicle_changed', 'details_changed', 'cancelled', 'released', 'dispatched', 'renamed', 'shown', 'taken_back', 'sent_to_billing', 'taken_back_from_billing', 'invoices_copied', 'redelivery_added', 'redelivery_removed'`. **Three live-feed triggers** `trg_live_changes_trip_redeliveries_{ins,upd,del}` — AFTER, FOR EACH STATEMENT, `live_changes_child_{ins,upd,del}('trip','parent','tripId')`, the `trip_drops` pattern (v27.46); no new function. Two FKs to `trips` → relations **`TripRedeliveryTrip`** / **`TripRedeliveryPrevTrip`**, plus **`TripRedeliveryDrop`**, **`TripRedeliveryOrder`**, **`TripRedeliveryCreatedBy`**, all named on both sides (§7.3). 🔴 Never writes `orders`; rows are deleted on remove (no status column in v1). ⚠ `tripId` and `tripDropId` are written from the same drop row; nothing ties them. Nothing in the app reads or writes the table yet. Schema block §7.16. ✅ Recorded in this chain on the day.
- **v27.54** · 2026-10-04 · **No SQL file in the repo** — run by hand in the Supabase SQL Editor by Smart Flow on 2026-10-04; the statements are recorded here (Prisma fields in the same commit) · `ALTER TABLE trips ADD COLUMN "dieselAmount" numeric(10,2);` · `ALTER TABLE trips ADD COLUMN "manualDispatchAt" timestamptz(6);` · constraint `chk_trips_diesel_amount_nonneg`, live text: `CHECK ((("dieselAmount" IS NULL) OR ("dieselAmount" >= (0)::numeric)))`. Both columns nullable; existing rows blank. Floor create-trip fields — diesel amount (rupees, optional) and the planner's **manual dispatch time** (required in the Edit drawer, nullable in the DB; old trips are completed on their next save). 🔴 `manualDispatchAt` is **for reports only**: it never writes `dispatchedAt`, never moves `status`, never closes a trip — `dispatchedAt` stays bound to `chk_trips_dispatched_complete` and the caller-less dispatch route. The system time is the existing `createdAt`; who changed either field is the `details_changed` activity row (no new action, so `chk_trip_activity_action` is untouched). The `trips` live-feed triggers are statement-level with no column list, so the new columns need no trigger change. Prisma: `dieselAmount Decimal? @db.Decimal(10, 2)`, `manualDispatchAt DateTime? @db.Timestamptz(6)`. Code: `lib/trips/diesel-dispatch.ts` (parse + IST formatting), PATCH `/api/floor/trips/[id]`. Schema block §7.16. ✅ Recorded in this chain on the day.
- **v27.55** · 2026-10-04 · **No SQL file in the repo** — run by hand in the Supabase SQL Editor by Smart Flow on 2026-10-04 (statement drafted in the step-2 plan): `ALTER TABLE freight_trips ADD COLUMN IF NOT EXISTS "manualDispatchAt" timestamptz(6) NULL;`. **Verified live by SELECT the same day:** both `trips."manualDispatchAt"` and `freight_trips."manualDispatchAt"` read `timestamp with time zone · 6 · YES` (information_schema). Nullable, no default, no CHECK; existing freight trips blank (no backfill). The planner's manual dispatch time for Freight trips — **required on every create and every edit save** (`POST /api/freight-trips`, `PATCH /api/freight-trips/[id]`), with or without a vehicle; no diesel on freight. In the same commit Floor's `PATCH /api/floor/trips/[id]` starts refusing a save whose RESULTING `manualDispatchAt` is null (Floor create stays one-click). Both read it for the coming Freight Report; it never writes `dispatchedAt` or status. No `live_changes` trigger (freight tables have none by design, §13). Prisma: `manualDispatchAt DateTime? @db.Timestamptz(6)` on `freight_trips`. Code: `lib/trips/diesel-dispatch.ts` (shared parse + IST), `components/trips/manual-dispatch-field.tsx` (shared input). Schema block `CLAUDE_FREIGHT_TRIPS.md` §3.1. ✅ Recorded in this chain on the day.
- **v27.56** · 2026-10-05 · SQL `sql/2026-10-05-billing-print-v2.sql` (Prisma model `trip_bill_copies` + `trips.billingDoneAt/ById` + back-relations in the same commit) · **RUN LIVE 2026-10-05 by Smart Flow (PARTS B + C + D) and verified by the file's own read-back** — facts below are that read-back as reported, not the code. Billing **Print v2**: billing copies OBD numbers PER BILL; a trip is closed by a manual Done. New table **`trip_bill_copies`** (9 columns): `id` serial PK, `"tripId"` int NOT NULL, `"orderId"` int NOT NULL, `"obdNumber"` text NOT NULL (snapshot), `"invoiceNo"` text NULL (snapshot), `kind` text NOT NULL, `"copiedAt"` timestamptz NOT NULL DEFAULT now(), `"copiedById"` int NULL, `"createdAt"` timestamptz NOT NULL DEFAULT now(). Constraints: `trip_bill_copies_pkey`; `trip_bill_copies_trip_fkey` → trips(id) **ON DELETE RESTRICT**; `trip_bill_copies_order_fkey` → orders(id) **ON DELETE RESTRICT**; `trip_bill_copies_copied_by_fkey` → users(id) (default NO ACTION); `chk_trip_bill_copies_kind` (`kind` IN `bulk`, `single`, `review`, `backfill`); `chk_trip_bill_copies_actor` (`kind = 'backfill'` OR `"copiedById"` IS NOT NULL); **`trip_bill_copies_trip_order_key` UNIQUE (`"tripId"`, `"orderId"`)** — the race guard; index `trip_bill_copies_order_idx` (`"orderId"`). Live-feed triggers `trg_live_changes_trip_bill_copies_{ins,upd,del}` (AFTER, FOR EACH STATEMENT, `live_changes_child_*('trip','parent','tripId')` — the `trip_drops` pattern). **`trips`** gains `"billingDoneAt"` timestamptz NULL + `"billingDoneById"` int NULL → users ON DELETE SET NULL. 🔴 **That FK was written UNQUOTED, so its stored name is LOWERCASE: `trips_billingdonebyid_fkey`** (the file's mixed-case read-back lookup found nothing for that reason); Prisma carries `map: "trips_billingdonebyid_fkey"`. Confirm with a `pg_constraint … conname ILIKE '%billingdone%'` SELECT. **`chk_trip_activity_action` 16 → 18** (`_v2` add → drop → rename fence): + `'bills_copied'`, `'billing_done'`; `'invoices_copied'` stays for its old rows. Relations **`TripBillCopyTrip`**, **`TripBillCopyOrder`**, **`TripBillCopyCopiedBy`**, **`TripBillingDoneBy`** (the EIGHTH named users relation on `trips`), all named on both sides. **Backfill (PART C):** 39 `trip_bill_copies` rows `kind='backfill'` (non-held bills whose `invoiceNo` was in the trip's `invoices_copied` rows), 6 trips Done via that match (`billingDoneAt = billingCopiedAt`), 0 via the dispatched rule, 4 trips still open on Print. PART C is re-runnable and is run once more right after the Print v2 server deploy. ✅ Recorded in this chain on the day.
- **v27.57** · 2026-10-05 · **No SQL file in the repo** — run by hand in the Supabase SQL Editor by Smart Flow on 2026-10-05, verified by the owner's own SELECTs the same day. **Orbit customers** (non-SAP ship-to hubs). (1) **Sequence `public.orb_customer_code_seq`** — START 1, owner `postgres`, unused at creation. (2) **`customer_type_master` row id 7 = "Transporter"**, active (data row, no DDL). (3) **No DDL on `delivery_point_master`:** the unique index `delivery_point_master_customerCode_key` on (`"customerCode"`) was **already live** and matches Prisma's `@unique` (0 duplicate codes, 0 codes starting `ORB-` at the time). **The ORB rule:** an Orbit customer's code is `'ORB-'` + 5-digit zero-pad of `nextval('orb_customer_code_seq')` (`ORB-00001` …), allocated by the SERVER in one raw call — never typed, gaps acceptable. No Prisma model change (a sequence is not modelled). Code: `lib/customers/orbit-code.ts`, `POST /api/admin/customers` (`orbitOnly`). Schema block §7.1. ✅ Recorded in this chain on the day.
- **v27.58** · 2026-10-06 · **No SQL file in the repo** — run by hand in the Supabase SQL Editor by Smart Flow on 2026-10-06 and verified live the same day (Prisma field in the same commit). **Article no. on Approve.** `ALTER TABLE pick_assignments ADD COLUMN "articleCount" integer;` — live: column `articleCount` integer NULL · constraint `chk_pick_assignments_article_count`, live text: `CHECK ((("articleCount" IS NULL) OR (("articleCount" >= 1) AND ("articleCount" <= 999))))` · rows holding a value at mint: 0. The number the floor supervisor wrote on the drum: entered on Approve (`POST /api/picking/approve`, now REQUIRED in the body, 1–999, written inside the route's existing first `pick_assignments.update` and nulled in its existing rollback — no new write, still ONE `orders.update`) and corrected from the checked bill's ⋯ (`POST /api/picking/article-count`, which also bumps `orders.updatedAt` because `pick_assignments` has no `updatedAt` — `CLAUDE_PICKING.md §10`). Validator `lib/picking/article-count.ts`. 🔴 NOT the import's `articleTag` / `totalArticle` (what SAP says should go out) — a separate fact, never derived from them. NULL = approved before 2026-10-06, or a Direct Loaded bill (no assignment row, v27.52) — never 0. Every cancel/delete path deletes the row, so the value needs no clean-up. Prisma: `articleCount Int?`, camelCase, NO `@map` (like `clearedAt`). Decision record `docs/prompts/drafts/web-update-2026-10-06-approve-article-no.md`. Schema block §7.4. ✅ Recorded in this chain on the day.
- **v27.59** · 2026-10-06 · **No SQL file in the repo** — run by hand in the Supabase SQL Editor by the owner on 2026-10-06; verified live the same day by a read-only `pg_indexes` SELECT (Prisma `@@index` in the same commit). **`mo_orders_soNumber_idx`** — live indexdef: `CREATE INDEX "mo_orders_soNumber_idx" ON public.mo_orders USING btree ("soNumber")`. A FULL btree on `mo_orders."soNumber"`; before it the only index on the column was the partial `mo_orders_billOnly_soNumber_idx … WHERE "billOnlyAt" IS NOT NULL` (v27.41), so every lookup by SO scanned the whole table (15,404 rows / 14 MB at mint). Serves the Floor Sales Officer column — `salesOfficerByOrder` (`lib/floor/queries.ts`), one `soNumber IN (…)` read on every board load — and also enrichment's `findFirst` by SO and `getFloorHold`'s mail-order hold lookup. Prisma: `@@index([soNumber], map: "mo_orders_soNumber_idx")` on `mo_orders`; the partial index stays a model comment, never `@@index`. Discovery `docs/prompts/drafts/code-discovery-2026-10-06-floor-so-column.md` §E11. Schema block §7.6. ✅ Recorded in this chain on the day.
- **v27.60** · 2026-10-06 · SQL `sql/2026-10-06-challan-orders-ddl.sql` (Prisma fields + model in the same commit) · **RUN LIVE 2026-10-06 by the owner and verified** by the file's own PART 5 read-back (12 rows: 2 `orders` columns, 12 link-table columns, 13 constraints, 4 indexes, 3 triggers enabled `O`, data 0 / 0 / 0, RLS false / false — the same as `orders`); constraint and index text below re-read live the same day (`pg_get_constraintdef` / `pg_indexes`), not taken from the file. ⚠ Drafted as "v27.59"; that number went to `mo_orders_soNumber_idx` first, so it is minted here. **Challan Orders, Phase 1** — design `docs/prompts/drafts/web-update-2026-10-06-challan-orders.md`, plan `docs/prompts/drafts/code-plan-2026-10-06-challan-slice1.md`. **`orders`** gains `"isChallanOrder"` boolean NOT NULL DEFAULT false (an ORB order — the challan itself) and `"challanOrderId"` integer NULL (on the SAP OBD billed against a challan: its ORB order) · `orders_challanOrderId_fkey: FOREIGN KEY ("challanOrderId") REFERENCES orders(id) ON DELETE RESTRICT` · `CREATE INDEX "orders_challanOrderId_idx" ON public.orders USING btree ("challanOrderId")` · self-relation **`OrderChallanOrder`**, named on both sides, `onDelete: Restrict` spelled out (Prisma's default for an optional relation is SetNull). 🔴 **The FIRST CHECK constraints on `orders`** (before this, `orders_obdNumber_key` was its only non-key constraint), none expressible in Prisma: `chk_orders_challan_role: CHECK ((NOT ("isChallanOrder" AND ("challanOrderId" IS NOT NULL))))` · `chk_orders_challan_not_self: CHECK ((("challanOrderId" IS NULL) OR ("challanOrderId" <> id)))` · `chk_orders_orb_number: CHECK ((("isChallanOrder" AND ("obdNumber" ~ '^ORB-[0-9]{4}-[0-9]{5}$'::text)) OR ((NOT "isChallanOrder") AND ("obdNumber" !~ '^ORB-'::text))))`. New table **`challan_order_so_links`** (12 columns: `id` serial PK, `"orbOrderId"` int NOT NULL, `"soNumber"` text NOT NULL, `status` text NOT NULL DEFAULT 'waiting', `"linkedOrderId"` int NULL, `"obdLinkedAt"` timestamptz(6) NULL, `"linkedById"` int NOT NULL, `"linkedAt"` timestamptz(6) DEFAULT now(), `"unlinkedById"` int NULL, `"unlinkedAt"` timestamptz(6) NULL, `"createdAt"` / `"updatedAt"` timestamptz(6) DEFAULT now()) — an SO billing pastes against an ORB order before its OBD exists (D10); one ORB → many SOs, one SO → one ORB among live rows (F5); an unlink (M5) keeps the row. Live text: `chk_challan_order_so_links_status: CHECK ((status = ANY (ARRAY['waiting'::text, 'linked'::text, 'unlinked'::text])))` · `chk_challan_order_so_links_so_shape: CHECK (("soNumber" ~ '^[0-9]{10}$'::text))` · `chk_challan_order_so_links_shape: CHECK ((((status = 'waiting'::text) AND ("linkedOrderId" IS NULL) AND ("obdLinkedAt" IS NULL) AND ("unlinkedAt" IS NULL) AND ("unlinkedById" IS NULL)) OR ((status = 'linked'::text) AND ("linkedOrderId" IS NOT NULL) AND ("obdLinkedAt" IS NOT NULL) AND ("unlinkedAt" IS NULL) AND ("unlinkedById" IS NULL)) OR ((status = 'unlinked'::text) AND ("linkedOrderId" IS NULL) AND ("obdLinkedAt" IS NULL) AND ("unlinkedAt" IS NOT NULL))))` · `chk_challan_order_so_links_not_self: CHECK ((("linkedOrderId" IS NULL) OR ("linkedOrderId" <> "orbOrderId")))` · `challan_order_so_links_orbOrderId_fkey: FOREIGN KEY ("orbOrderId") REFERENCES orders(id) ON DELETE RESTRICT` · `challan_order_so_links_linkedOrderId_fkey: FOREIGN KEY ("linkedOrderId") REFERENCES orders(id) ON DELETE RESTRICT` · `challan_order_so_links_linkedById_fkey: FOREIGN KEY ("linkedById") REFERENCES users(id) ON DELETE RESTRICT` · `challan_order_so_links_unlinkedById_fkey: FOREIGN KEY ("unlinkedById") REFERENCES users(id) ON DELETE SET NULL` · `challan_order_so_links_pkey: PRIMARY KEY (id)`. 🔴 **PARTIAL unique, recorded as a model comment, never `@@unique`:** `CREATE UNIQUE INDEX "challan_order_so_links_soNumber_live_key" ON public.challan_order_so_links USING btree ("soNumber") WHERE (status <> 'unlinked'::text)`. Plain indexes `challan_order_so_links_orbOrderId_idx`, `challan_order_so_links_linkedOrderId_idx` (Prisma defaults, no `map:`). Relations **`ChallanSoLinkOrbOrder`** / **`ChallanSoLinkLinkedOrder`** (two FKs to `orders`) and **`ChallanSoLinkLinkedBy`** / **`ChallanSoLinkUnlinkedBy`** (two to `users`), all named on both sides (§7.3). Live-feed triggers `trg_live_changes_challan_order_so_links_{ins,upd,del}` (AFTER, FOR EACH STATEMENT, `live_changes_child_*('order','parent','orbOrderId')` — the `so_tag_matches` pattern). **The linked SAP OBD's status needs no DDL:** it is **`workflowStage = 'challan_linked'`**, a terminal stage (rank null, like `cancelled`, registered in `lib/workflow-stages.ts` as `CHALLAN_LINKED`); `orders` has no CHECK on `workflowStage` and `order_status_logs` none on `toStage`. 🔴 **`workflowStage`, not `dispatchStatus`, because SO-number writers — enrichment, Billing's actions route and Telephonic `applySoTagHolds` — rewrite `dispatchStatus` by SO and would put the bill back on picking; a stage in no board's stage set is hidden everywhere with no board predicate changed** (plan §2). Page keys `place_order_challan` and `challan_orders` are code only (the `PageKey` union) — no rows, no gate yet. No data written. ✅ Recorded in this chain on the day.
- **v27.61** · 2026-10-07 · SQL `sql/2026-10-07-print-copy-invoices.sql` (Prisma comments only — no model change) · **RUN LIVE 2026-10-07 by Smart Flow as ONE guarded DO block** (it refused unless the live text matched v27.56), not as the file's three sections; read-back confirmed. Billing Print **"Copy inv"**: billing copies the SAP INVOICE numbers of every bill on a trip that has one and has no copy row yet — any picking state, held bills included (owner, 2026-10-07: an invoiced bill is final; OBD copy still waits for picking Done). Recorded as an ordinary `trip_bill_copies` row, so it counts toward Done / reopen / the pending list exactly like an OBD copy. **`chk_trip_bill_copies_kind` gains `'invoice'`** — live text: `CHECK ((kind = ANY (ARRAY['bulk'::text, 'single'::text, 'review'::text, 'backfill'::text, 'invoice'::text])))`. `chk_trip_bill_copies_actor` UNCHANGED: `CHECK (((kind = 'backfill'::text) OR ("copiedById" IS NOT NULL)))`. Live rows by kind at the read-back: backfill 39, bulk 369, review 11, invoice 0. **`chk_trip_activity_action` UNCHANGED (18 values)** — the press logs `'bills_copied'` with `detail.kind = 'invoice'` + `detail.invoiceNos`; the v27.56 PART C backfill reads only `'invoices_copied'` rows and treats any `'bills_copied'` row as "new code touched this trip", which stays true. UNIQUE `trip_bill_copies_trip_order_key` unchanged: a bill is copied once, by one method. Writer `copyTripBills` (`lib/billing/print.ts`, rule 7). ✅ Recorded in this chain on the day.
- **v27.62** · 2026-10-10 · SQL `sql/2026-10-10-v27.62-sales-officer-aliases.sql` (Prisma field + model in the same commit) · **RUN LIVE 2026-10-10 by Smart Flow and verified** by the file's own section-4 read-back — facts below are that read-back as reported, not the code. **Sales officer alias dictionary.** A sales officer's name reaches Orbit as FREE TEXT — `mo_orders."soName"` (the mail order: the Floor / Trip Sheets SO for every bill outside divisions 74/77, `salesOfficerByOrder`, `lib/floor/queries.ts`) and `delivery_point_contacts."name"` (step c of the challan cascade, `lib/customers/sales-officer.ts`) — so one person arrives as "(JSW) Rahul Pal", "RAHULPAL", "RAHUL PAL - 9714487000", "Rahul Pla". (1) **`sales_officer_master."displayName"`** text NULL — how a person is shown; filled later, read by nothing yet. (2) **`so_alias_key(text)`** — a live **IMMUTABLE** SQL function, ONE definition of "the same spelling": lowercase → drop a leading "(jsw)" / "jsw " → drop digits → keep a–z only; empty → NULL. Live samples: `"(JSW) Rahul Pal"` → `rahulpal` · `"RAHUL PAL - 9714487000"` → `rahulpal` · `"Rahul Pla"` → `rahulpla` (a typo is its OWN alias row) · `"9714487000"` → NULL. (3) **New table `sales_officer_aliases`** (5 columns): `id` serial PK · `"aliasKey"` text NOT NULL · `"rawExample"` text NULL · `"salesOfficerId"` integer NOT NULL · `"createdAt"` timestamptz NOT NULL DEFAULT now(). Live constraints: **`sales_officer_aliases_aliasKey_key`** UNIQUE (`"aliasKey"`) — one spelling, one person · **`sales_officer_aliases_salesOfficerId_fkey`** `FOREIGN KEY ("salesOfficerId") REFERENCES sales_officer_master(id) ON DELETE CASCADE` · **`chk_sales_officer_aliases_key`** `CHECK (("aliasKey" ~ '^[a-z]+$'::text))` (not expressible in Prisma). Index **`sales_officer_aliases_salesOfficerId_idx`**. Every name is Prisma's own default, so the model carries no `map:` on them. Prisma: model **`SalesOfficerAlias`** `@@map("sales_officer_aliases")`, camelCase, no column `@map`; ONE FK to `sales_officer_master`, so the relation (back-relation `aliases`) is deliberately UNNAMED. Filling the dictionary is a later DATA step; no screen and no code reads it yet. ⚠ **No `live_changes` trigger — ON PURPOSE** (§13's rule binds a table a screen READS; none does): the commit that first makes Floor / Trip Sheets read it adds the trigger in the same change. ⚠ **Live-vs-schema drift recorded at the read, NOT fixed:** the live `sales_officer_master` also has `"updatedAt"` timestamp(3) NOT NULL DEFAULT CURRENT_TIMESTAMP, undeclared in `schema.prisma`; `"employeeCode"` is NULLABLE live but `String` in Prisma; `"email"` is `@unique` in Prisma but carries NO unique constraint live (only `sales_officer_master_pkey`). ⚠ `sql/2026-10-10-order-invoices-ddl.sql` (another session, NOT run at this mint) also proposed v27.62 — it renumbers to v27.63 when it runs (the v27.59 / v27.60 precedent). ✅ Recorded in this chain on the day.
- **v27.63** · 2026-10-10 · SQL `sql/2026-10-10-order-invoices-ddl.sql` (Prisma models + back-relations in the same commit) · **RUN LIVE 2026-10-10 by the owner in the Supabase SQL Editor, PARTS 1-4 in order, clean**; PART 4 read-back: orders 18,109 · order_invoices 18,109 · seq-1 rows 18,109 · order_invoice_lines 0 · orders without a seq-1 row 0 · seq-1 invoiceNo differs 0 · seq-1 invoiceDate differs 0 · seq-1 rows with an invoice 12,314. Constraint text below re-read live the same day (`pg_get_constraintdef`, `scripts/_chk-oi-writers-20261010.ts`), not taken from the file. ⚠ Drafted as "v27.62"; that number went to the sales officer aliases first (`5f4a1cbd`), so it is minted here. **Add invoices, Phase 1 — DATA ONLY.** SAP sometimes bills ONE OBD as SEVERAL invoices (live: OBD 9109951956 = I536230713/714/715/716; Orbit holds only I536230716); auto-import and patch-headers deliver one, so the rest are recorded by hand. **Model A** (owner, 2026-10-09): EVERY order has `order_invoices` rows — an unsplit OBD has exactly ONE (seq 1, source `sap`) and NO line rows ("no line rows" = all lines of the OBD); a split OBD has n rows plus `order_invoice_lines`. Cancel stays per OBD; kg per invoice is derived later (header kg shared by litres), never stored; no trip / hold / dispatch columns yet (later phases). (1) **New table `order_invoices`** (9 columns): `id` serial PK · `"orderId"` integer NOT NULL · `"invoiceNo"` text NULL · `"invoiceDate"` timestamptz NULL (the live type of `orders."invoiceDate"`) · `seq` integer NOT NULL · `source` text NOT NULL · `"createdById"` integer NULL (NULL = system) · `"createdAt"` / `"updatedAt"` timestamptz(6) NOT NULL DEFAULT now(). Live constraints: **`order_invoices_orderId_seq_key`** `UNIQUE ("orderId", seq)` — THE identity, and the back-fill ON CONFLICT target; 🔴 there is deliberately NO unique on (orderId, invoiceNo), so a later Split load can make one invoice two rows · **`order_invoices_orderId_fkey`** `FOREIGN KEY ("orderId") REFERENCES orders(id) ON DELETE RESTRICT` (no code deletes an order) · **`order_invoices_createdById_fkey`** `FOREIGN KEY ("createdById") REFERENCES users(id) ON DELETE SET NULL` · **`chk_order_invoices_seq_positive`** `CHECK ((seq >= 1))` · **`chk_order_invoices_source`** `CHECK ((source = ANY (ARRAY['sap'::text, 'manual'::text])))` · **`chk_order_invoices_manual_has_no`** `CHECK (((source <> 'manual'::text) OR ("invoiceNo" IS NOT NULL)))` · **`chk_order_invoices_no_not_blank`** `CHECK ((("invoiceNo" IS NULL) OR (btrim("invoiceNo") <> ''::text)))`. Index **`order_invoices_invoiceNo_idx`**; no separate `orderId` index — it leads the unique (the `ci_return_lines` precedent). (2) **New table `order_invoice_lines`** (5 columns): `id` serial PK · `"orderInvoiceId"` integer NOT NULL · `"rawLineItemId"` integer NOT NULL · `qty` integer NOT NULL (TINS) · `"createdAt"` timestamptz(6) NOT NULL DEFAULT now(). Live constraints: **`order_invoice_lines_orderInvoiceId_rawLineItemId_key`** `UNIQUE ("orderInvoiceId", "rawLineItemId")` · **`order_invoice_lines_orderInvoiceId_fkey`** `… REFERENCES order_invoices(id) ON DELETE CASCADE` · **`order_invoice_lines_rawLineItemId_fkey`** `FOREIGN KEY ("rawLineItemId") REFERENCES import_raw_line_items(id) ON DELETE RESTRICT` — a REAL FK, unlike `ci_return_lines`: raw line ids are stable (re-import patches in place by (lineId, sku) and soft-removes, `lib/import-upsert/lines.ts`) · **`chk_order_invoice_lines_qty_positive`** `CHECK ((qty > 0))`. Index **`order_invoice_lines_rawLineItemId_idx`**. Every name is Prisma's default — no `map:`. Prisma: models **`order_invoices`** / **`order_invoice_lines`**; relations NAMED `OrderInvoiceOrder` (back-relation `orders.invoices`), `OrderInvoiceCreatedBy` (`users.orderInvoicesCreated`), `OrderInvoiceLineRawLine` (`import_raw_line_items.orderInvoiceLines`). (3) **Back-fill**: one seq-1 `sap` row per order, ALL 18,109 — removed (51) and challan (6) included, so "every order has seq 1" holds with no exception. (4) **Writers** — ONE file, `lib/order-invoices/sap-row.ts`, reads the values back FROM `orders` after the orders write, null-only, never touches a `manual` row, NEVER THROWS (logs `[order-invoices]`; repair = re-run PART 3): new orders at `app/api/import/obd/route.ts` (manual template + auto-import, after `orders.createMany`), `lib/import-upsert.ts` createPath, `lib/challan-orders/create.ts`; invoice fills at patch-headers (`route.ts`, after its one `orders.update`) and `lib/import-upsert/header.ts` `applyHeaderPatch`. **orders.invoiceNo stays the SAP invoice; order_invoices seq 1 mirrors it.** Nothing clears or overwrites `orders.invoiceNo` anywhere (two `invoiceNo: null` WHERE guards, billing and direct-load undo, are reads). ⚠ **No `live_changes` trigger — ON PURPOSE** (§13 binds a table a screen READS; nothing does): the first screen read (Phase 2) adds it in the same commit. ✅ Recorded in this chain on the day.
- **v27.64** · 2026-10-10 · SQL `sql/2026-10-10-v27.64-so-live-triggers.sql` (`c556c90b`; no Prisma change — triggers only) · **RUN LIVE 2026-10-10 by Smart Flow; the file's own verify read 9/9** — every trigger AFTER · STATEMENT · enabled `O`. **Live feed for the three sales-officer tables.** Nine statement-level triggers in the `route_master` shape of `sql/2026-09-30-live-changes-step4.sql`, verbatim, on the EXISTING functions `live_changes_config_ins()` / `_upd()` / `_del()` (none created or replaced): `trg_live_changes_sales_officer_master_{ins,upd,del}`, `trg_live_changes_sales_officer_aliases_{ins,upd,del}`, `trg_live_changes_customer_sales_officers_{ins,upd,del}`. Each records ONE `live_changes` line per statement — entity `config`, `"entityId"` = the table name — so an open screen does one throttled full reload; an UPDATE that changes only `"updatedAt"` records nothing. Why: Floor's SO column (and the trip sheet through it) is about to read `sales_officer_master."displayName"` and `sales_officer_aliases` (v27.62), and §13 binds every table a screen reads. **Gap closed:** `customer_sales_officers` had been read by Floor since 2026-10-06 (the division 74/77 challan cascade inside `salesOfficerByOrder`) with NO trigger; owner decision 2026-10-10 put it in the same file. Pre-check read-only the same day: 0 user triggers on all three tables before the run. ✅ Recorded in this chain on the day.
- **v27.65** · 2026-10-10 · SQL `sql/2026-10-10-order-invoices-live.sql` (committed in `c7fef916`; no Prisma change — triggers only) · **RUN LIVE 2026-10-10 by the owner; the file's own verify read 3/3, no MISSING** — every trigger AFTER · STATEMENT · enabled `O`, args `order\000parent\000orderId\000`: `trg_live_changes_order_invoices_del` → `live_changes_child_del`, `trg_live_changes_order_invoices_ins` → `live_changes_child_ins`, `trg_live_changes_order_invoices_upd` → `live_changes_child_upd`. **Live feed for Add invoices (v27.63).** Three statement-level triggers on `order_invoices` in the `so_tag_matches` / `challan_order_so_links` shape, verbatim, on the EXISTING child functions (none created or replaced; entity `order` already admitted by `chk_live_changes_entity`). Each changed row records one `live_changes` line — entity `order`, `"entityId"` = the PARENT order, op `U` — so an open Floor re-fetches that bill's row through `POST /api/floor/rows` (`getFloorBoard` onlyIds), which carries `addedInvoiceNos` (the `+n` chip); an UPDATE that changes only `"updatedAt"` records nothing. Why: `c7fef916` is the first screen read of `order_invoices` (board `+n` chip, detail-panel Invoices section), and §13 binds every table a screen reads. 🔴 **`order_invoice_lines` has NO trigger, ON PURPOSE:** the child functions take the parent key off the row itself and that table has no `"orderId"` (its parent is `"orderInvoiceId"`), so a trigger there would publish invoice-row ids as order ids; and every save / undo also writes `order_invoices` rows (`lib/order-invoices/split.ts` — a save deletes and re-creates the manual rows, an undo deletes them, lines cascade), so the parent's trigger always fires. A future line-only write path must also touch `order_invoices` or bring a join-based function of its own. (**Superseded by v27.67** — the join-based functions now exist.) Pre-check read-only the same day: 0 user triggers on `order_invoices` before the run. ✅ Recorded in this chain on the day.
- **v27.66** · 2026-10-12 · SQL `sql/2026-10-12-order-invoices-dispatch-unit.sql` (Prisma fields + named relations in the same commit as the in-place save, Phase 3 commit 1) · **RUN LIVE 2026-10-12 by the owner — PARTS 1, 2, 5, 3, 4, 6a, 8; NOT run: 6b, 6c, 7.** PART 8 live read-back, as reported: order_invoices rows 18,418 · on a trip 3,878 · held 285 · dispatched 7,330 · with dispatchedAt 506 · unsplit mismatches trip / hold / dispatched 0 / 0 / 0 · trip_bill_copies keyed / NULL 508 / 0 · trip_redeliveries 25 / 1 (re-delivery 28 unlinked — waits for PART 6b) · ci_returns 195 / 0 · order 18648's 4 rows all tripDropId null · held false · dispatched false · copy 276 → row 17010 (…716). **Add invoices, Model A: the invoice ROW becomes the dispatch unit** (trip / hold / dispatched / CI); picking, tint, workflowStage and cancel stay per OBD. **`order_invoices` gains** `"tripDropId"` int → trip_drops (`order_invoices_tripDropId_fkey` ON DELETE SET NULL, `order_invoices_tripDropId_idx`), `"isHeld"` bool NOT NULL DEFAULT false, `"heldAt"` timestamptz(6) — 🔴 the WALL-CLOCK hold moment, NOT `orders.heldAt` (the arrival date); NULL on a back-filled hold — `"heldById"` (`order_invoices_heldById_fkey` SET NULL), `"isDispatched"` bool NOT NULL DEFAULT false, `"dispatchedAt"` timestamptz(6) (back-filled from the latest 'dispatched' status log, 506), `"dispatchedById"` (`order_invoices_dispatchedById_fkey` SET NULL); CHECKs `chk_order_invoices_hold_shape`, `chk_order_invoices_dispatch_shape`, `chk_order_invoices_held_not_dispatched`; PARTIAL index `order_invoices_held_idx` ON ("orderId") WHERE "isHeld" (a model comment, never `@@index`). Three FKs to users now → `OrderInvoiceCreatedBy` / `OrderInvoiceHeldBy` / `OrderInvoiceDispatchedBy`, all named. **Per-row keys, all nullable, all ON DELETE RESTRICT:** `trip_bill_copies."orderInvoiceId"` (`trip_bill_copies_order_invoice_fkey`, UNIQUE `trip_bill_copies_trip_invoice_key` (tripId, orderInvoiceId), `trip_bill_copies_invoice_idx`), `trip_redeliveries."orderInvoiceId"` (`trip_redeliveries_order_invoice_fkey`, UNIQUE `trip_redeliveries_trip_invoice_key`, `trip_redeliveries_invoice_idx`), `ci_returns."orderInvoiceId"` (`ci_returns_orderInvoiceId_fkey`, `ci_returns_orderInvoiceId_idx`). ⚠ The OLD uniques `trip_bill_copies_trip_order_key` / `trip_redeliveries_trip_order_key` STAY until the Phase 5 gate (PART 7). `freight_trip_bills` untouched. **Live feed:** `trg_live_changes_order_invoices_trip_{ins,upd,del}` (new functions `live_changes_order_invoices_trip_*`) record entity `trip` for the trip of the stop a row was on before or is on after — 6 triggers on `order_invoices`, all enabled `O`. **Back-fill:** UNSPLIT OBDs only (one seq-1 row, no lines): row := OBD. Split OBDs are hand-managed (PART 6: copy 276 → seq 1 of order 18648; re-delivery 28 → …713 waits for 6b, a second re-delivery row for …715 waits for 6c after PART 7). **DERIVED OBD RULES** (app-maintained and dual-written while the `orders` columns have readers — NOT triggers): `orders."tripDropId"` = the `"tripDropId"` of the LOWEST-seq row that has one, NULL when no row is on a trip · `orders."dispatchStatus"` = 'hold' ⇔ EVERY row `"isHeld"` — a partly-held OBD stays 'dispatch'; releasing the last held row takes the existing unhold rule (`lib/floor/bill-actions.ts` — 'dispatch' at FLOOR_CLEAR_HOLD_STAGES, else NULL) · `orders."workflowStage"` = 'dispatched' ⇔ every row is `"isDispatched"` OR carries a FULL, non-void, non-draft `ci_returns` row · for an UNSPLIT OBD every rule is the identity. **Nothing in the app writes the new state columns yet** (Phase 3 commit 2 onward) **except one place: an Add invoices save writes seq 1's `tripDropId` / `isHeld` / `heldAt` / `heldById` onto every row it CREATES** ("split inside the trip", below); it never writes a kept row's state, and never `isDispatched`. 🔴 **History: save used to delete + re-create manual rows; since v27.66 it edits in place — do not revert (RESTRICT FKs).** `lib/order-invoices/split.ts` + the pure `plan.ts`: rows keep their ids, lines are replaced per row. **Lock rule — "split inside the trip" (owner, 2026-10-12):** a FIRST split is allowed on a bill on a trip and/or held — the new rows inherit seq 1's stop and hold, so `orders.tripDropId` / `orders.dispatchStatus` stay right and are not written; EDIT / UNDO are allowed only while every row is in the same state (same stop or all off; all held or none) — undo merges back to seq 1, which carries that state; otherwise 409 "Invoices of {OBD} are on different trips / holds — move them back together first."; ALWAYS refused: any row dispatched ("Already dispatched — invoices can't be changed.") or ANY `ci_returns` row on the OBD, void included ("Has a CI (CI-…) — invoices can't be changed."); a copy / re-delivery link does NOT block and stays on its row, but a row one points at is never deleted (RESTRICT guard, refused in plain English). GET `blockedReason` (the More menu's hint) returns the same messages. A created row with a `tripDropId` fires `trg_live_changes_order_invoices_trip_ins` → the trip's screen re-reads. 🔴 **History: first version of v27.66 code refused splitting any row on a trip/held/copied (3,679 of 3,728 blocked); owner chose 'split inside the trip — new rows inherit the OBD's trip and hold'. Do not revert.** (A save that only moves tins between rows writes ONLY `order_invoice_lines` — live-fed since **v27.67**.) ✅ Recorded in this chain on the day.
- **v27.67** · 2026-10-13 · SQL `sql/2026-10-13-order-invoice-lines-live.sql` (drafted in `e11e7115`; no Prisma change — functions + triggers only) · **RUN LIVE 2026-10-13 by the owner in the Supabase SQL Editor — pre-check 0 rows (no user trigger on `order_invoice_lines` before), then the whole file in one paste; PART 3 verify 6/6, no MISSING**: functions `live_changes_order_invoice_lines_ins` / `_upd` / `_del` present; triggers `trg_live_changes_order_invoice_lines_ins` · AFTER · STATEMENT · `live_changes_order_invoice_lines_ins` · enabled `O`, `trg_live_changes_order_invoice_lines_upd` · AFTER · STATEMENT · `live_changes_order_invoice_lines_upd` · `O`, `trg_live_changes_order_invoice_lines_del` · AFTER · STATEMENT · `live_changes_order_invoice_lines_del` · `O` (live result as reported). **Live feed for `order_invoice_lines`.** Why now: Add invoices Phase 4 commit 1 (`e11e7115`) puts each split OBD's invoice tins / litres / kg on the Floor board row (`lib/floor/queries.ts` `getBoardInvoiceRows`), read from these lines — and since v27.66 an Add invoices save that only MOVES TINS between existing invoices writes `order_invoice_lines` alone, so other open screens never heard of it (CORE §13: every table a screen reads needs a trigger). 🔴 **Why NEW functions, not `live_changes_child_*`:** those read the parent key off the row itself, and `order_invoice_lines` has NO `"orderId"` — its parent is `"orderInvoiceId"`, an `order_invoices` id; passing that would publish invoice-row ids as order ids. The three functions JOIN `order_invoices` for the OBD (the shape of v27.66's `live_changes_order_invoices_trip_*`) and record entity `order`, `"entityId"` = `order_invoices."orderId"`, op `U`, `"sourceTable"` `order_invoice_lines` — DISTINCT per statement, so re-lining 4 rows of one OBD is ONE line; UPDATE counts only rows changed beyond `"updatedAt"` (the table has none today; the rule matches every other trigger); a CASCADE delete finds no parent and records nothing, because that statement's own `order_invoices` DELETE trigger already recorded the OBD. A failure RAISEs a WARNING and never fails the write. Kill switch and the `session_replication_role` rule: the file header. ✅ Recorded in this chain on the day.
- **v27.68** · 2026-10-15 · **No SQL file in the repo** — added by the owner in the Supabase SQL Editor on 2026-10-15 and verified live by the owner (Prisma field in the same change) · live column text: `orders."isObdImport" boolean NOT NULL DEFAULT false`. No CHECK, no index, no FK. **The OBD import tag.** TRUE on a bill saved through the Import window's third source card, **"OBD"** — the SAP clipboard paste with rule D.1b OFF (`lib/sap-parser/group-rows.ts` `skipForeignShippingPoint: false`), so a bill from any shipping point, not only `IN53`, is imported. Same routes as the SAP paste (`sap-paste-preview` / `sap-paste-confirm` with `obd: true` in the body), same `ImportSource "manual-sap"` and line authority; its batch is told apart by the `headerFile` prefix **`[obd-paste]`**. **Sole writer:** `upsertObd`'s `markObdImport` option (`lib/import-upsert.ts`) — in the `orders.create` data on a new bill, and on an existing bill (patched OR unchanged) an `updateMany … WHERE "isObdImport" = false`, so it writes at most once per bill. 🔴 **STICKY — nothing writes it back to false**; the normal paste, the .xlsx, the manual template and Auto-Import never touch the column. Read by nothing yet (the Floor / Picking pill and filter are a later step). The flip is an ordinary `orders` UPDATE, so the existing `orders` live-feed trigger (v27.45) records it.
- **v27.69** · 2026-10-15 · SQL `sql/2026-10-15-v27.69-orders-partly-on-trip.sql` (Prisma field in the same commit as the code that writes and reads it, P5-2) · **RUN LIVE 2026-10-15 by the owner in the Supabase SQL Editor, PARTS 1–4 in order.** PART 1 (pre-check, as reported): column_exists false · index_exists false · would_be_true 0 · split_obds 1 · orders 19,157. PART 4 (verify, as reported): column `boolean · NOT NULL · default false` · index `CREATE INDEX orders_partly_on_trip_idx ON public.orders USING btree (id) WHERE "partlyOnTrip"` · rows_true 0 · flag_mismatch 0 · orders_without_rows 0 · orders 19,157. **`orders."partlyOnTrip"` boolean NOT NULL DEFAULT false — a DERIVED, DUAL-WRITTEN flag** (Add invoices, Phase 5 commit 2): TRUE ⇔ the OBD has ≥1 `order_invoices` row on a stop AND ≥1 on no stop (only a split OBD can be). Partial index **`orders_partly_on_trip_idx`** ON orders (id) WHERE "partlyOnTrip" (0 rows today; not expressible in Prisma — a model comment, never `@@index`, the `order_invoices_held_idx` precedent). No CHECK, no FK. **Sole writer:** `lib/order-invoices/trip-link.ts` `setRowsTrip` (the only trip-link writer), recomputed from ALL the OBD's rows after its one `order_invoices.updateMany` and written in the SAME single `orders.update` as the derived `tripDropId` — never a second orders write. **Readers:** `HAS_ROW_OFF_TRIP_WHERE` (`lib/order-invoices/trip-read.ts`) = `"tripDropId" IS NULL OR "partlyOnTrip"` — Floor board arm 3 (`floorCarriedPoolWhere`) and the Tint Base trip cut-off (`lib/tint/base-feed.ts`). **Why a column (owner decision 5, 2026-10-13: a dual-written orders column only if the board plan regresses — it did):** reading the rows in arms 3 + 4 and the desk rule measured 60 ms vs 34 ms on the Floor marker (EXPLAIN ANALYZE, live, 2026-10-15) with a new Seq Scan on `order_invoices` and `orders_tripDropId_idx` lost; owner chose this option the same day. With the flag (arm 3) plus a `seq > 1` row branch beside the old orders term (arm 4 and the desk rule — split rows only, a bitmap on `order_invoices_tripDropId_idx`) the marker measured 35.1–36.0 ms vs HEAD's 33.4–34.1 ms, 207 rows both, no index lost, the same tables seq-scanned. ⚠ **NOT a trigger, on purpose** (the v27.66 derived-rule pattern): a hand edit to `order_invoices."tripDropId"`, or a hand DELETE of a `trip_drops` row that still holds invoice rows (its FK is ON DELETE SET NULL), must be followed by PART 3 — the re-runnable repair. Back-fill wrote 0 rows. Every flip is an ordinary `orders` UPDATE, so the v27.45 orders live trigger records it. ✅ Recorded in this chain on the day.
- **v27.70** · 2026-10-17 · **No SQL file in the repo** — run by hand in the Supabase SQL Editor by Smart Flow on 2026-10-17 (Prisma fields in the same commit as the code that writes and reads them). **Live column text, re-read read-only from `information_schema.columns` the same day:** `ci_returns."billToCustomerCode"` · `"billToCustomerName"` · `"shipToCustomerCode"` · `"shipToCustomerName"` — each `text` · nullable YES · no default. No CHECK, no index, no FK. **Backfill, the same run:** bill-to = the newest `import_raw_summary` row per `obdNumber` (`ORDER BY "createdAt" DESC, id DESC`) → `billToCustomerId` / `billToCustomerName`; ship-to = `orders."shipToCustomerId"` / `"shipToCustomerName"` (SAP's own ship-to, NEVER the override). Read back live 2026-10-17: non-draft 197 · billToCustomerName 197 · billToCustomerCode 197 · shipToCustomerName 197 · shipToCustomerCode 197; the 17 drafts were filled too (bill-to name 17/17). **Why (owner ruling 2026-10-17, reverses `CLAUDE_CI.md` §13 CI-5 FOR DISPLAY):** every CI surface names the BILL-TO, with a small "Ship to" line naming SAP's ship-to; register .xlsx columns A/B (`DELAR NAME`, header unchanged) carry the bill-to. `customerId` / `customerCode` / `customerName` are unchanged and still written — `customerName` keeps snapshotting the effective dealer (`resolveCiDealer`, the Picking mirror, CI-6). **Writers:** all four create paths — `app/api/ci/draft/route.ts`, `lib/ci/auto.ts`, `lib/ci/bill-only.ts`, `lib/floor/raise-ci.ts` — through `ciPartyColumns` (`lib/ci/derive.ts`), bill-to read by `loadBillToByObd` (`lib/reports/bill-facts.ts`, imported — `lib/floor/queries.ts billToByObd` is its name-only sibling). **Readers:** `lib/ci/queries.ts` (board, detail, register via `registerDealer`), display rule `ciPartyDisplay` (bill-to name missing ⇒ the old `customerName`/`customerCode` pair; ship-to name missing ⇒ the Ship to line is hidden). ⚠ Live 2026-10-17 no row is NULL, so the fallback is a seatbelt for a future bill with no raw summary. `CLAUDE_CI.md` reconciliation is a separate canon step.
- **v27.71** · 2026-10-17 · SQL `docs/prompts/drafts/code-update-2026-10-17-trip-share-groups.sql` (Prisma field + model `TripShareLog` in the same commit as the code that writes and reads them) · **RUN LIVE 2026-10-17 by Smart Flow; the file's own PART 4 read-back, as reported:** 9 `city1`, 2 `city2`, 7 `project`, 6 `upc`, 1 `city_both`; ids 19 / 21 / 36 NULL; `trip_share_log` 6 columns; 6 constraints + index; 3 triggers enabled. **Trip Sheets per-group WhatsApp share chips.** (1) **`sales_officer_master."shareGroup"`** text NULL — which share chip a person's bills go to; NULL = not mapped. **`chk_sales_officer_master_share_group`** `CHECK ("shareGroup" IS NULL OR "shareGroup" IN ('city1', 'city2', 'upc', 'project', 'city_both'))`, added through a guarded `DO` block. Filled BY ID from the owner's list (2026-10-17): city1 = 10, 11, 22, 23, 24, 31, 33, 34, 35 · city2 = 12, 26 · project = 9, 13, 14, 15, 16, 17, 20 · upc = 18, 25, 27, 29, 30, 32 · city_both = 28 (Kundan, the telecaller); 19 (TEST), 21 (blank name), 36 left NULL. (2) **New table `trip_share_log`** (6 columns): `id` serial · `"tripId"` integer NOT NULL · `"groupKey"` text NOT NULL · `"sharedAt"` timestamptz NOT NULL DEFAULT now() · `"sharedById"` integer NULL · `"orderIds"` integer[] NOT NULL (the group's bills at share time — the list compares it with the group's bills now, and a mismatch shows the chip as not shared). Constraints: **`trip_share_log_pkey`** PRIMARY KEY (id) · **`trip_share_log_tripId_fkey`** `FOREIGN KEY ("tripId") REFERENCES trips(id) ON DELETE CASCADE` · **`trip_share_log_sharedById_fkey`** `FOREIGN KEY ("sharedById") REFERENCES users(id) ON DELETE SET NULL` · **`chk_trip_share_log_group`** `CHECK ("groupKey" IN ('city1', 'city2', 'upc', 'project', 'other'))` (not expressible in Prisma). Index **`trip_share_log_tripId_groupKey_idx`** ("tripId", "groupKey"). Every name is Prisma's default, so the model carries no `map:`; one FK to `trips` and one to `users`, so both relations are UNNAMED (back-relations `trips.shareLog`, `users.tripSharesLogged`). No RLS, no grants — the `trip_redeliveries` / `order_invoices` precedent. **Live feed:** `trg_live_changes_trip_share_log_{ins,upd,del}` · AFTER · STATEMENT on the EXISTING `live_changes_child_{ins,upd,del}('trip', 'parent', 'tripId')` — the `trip_drops` / `trip_redeliveries` shape; a share records one `trip` line. `sales_officer_master` already carried its v27.64 triggers. **Sole writer:** `POST /api/trip-sheets/[id]/share-log` (one insert; gate `canViewTripSheets`; every `orderIds` entry must be a bill on that trip's sheet). **Readers:** `lib/trip-sheet/load.ts` — `loadSheetCore` reads `shareGroup` by the SO id `salesOfficerByOrder` already returns (Floor's function is untouched), `listRowsFor` reads the latest log row per (trip, group). Rules: `lib/trip-sheet/share-groups.ts`. ✅ Recorded in this chain on the day.
- **v27.72** · 2026-10-19 · SQL `sql/2026-10-19-v27.72-status-log-invoice-ids.sql` (Prisma field in the same commit as the code that writes and reads it, Add invoices 6.1) · **RUN LIVE 2026-10-19 by the owner in the Supabase SQL Editor, PARTS 1–3 in order.** PART 1 (pre-check, as reported): column_exists false · rows 92,480. PART 3 (verify, as reported): column `ARRAY _int4 · nullable NO · default '{}'::integer[]` · non_empty 0 · rows 92,480. **`order_status_logs."orderInvoiceIds"` integer[] NOT NULL DEFAULT '{}'** — the `order_invoices` ids a status-log event is about; EMPTY = the whole OBD (every row before v27.72 and every OBD-level action after). NOT NULL with an empty default, not NULL-able, because Prisma cannot map a NULL-able scalar list (`Int[] @default([])`). No FK (array elements), no index — readers go by `"orderId"` first. The table has no user triggers; the ADD COLUMN with a constant default is metadata-only. **Sole writer:** `lib/order-invoices/hold.ts` `holdRows` / `releaseRows` (one log row per press, the ids of the rows that press changed; notes `INVOICE_HOLD_NOTE` / `INVOICE_CLEAR_HOLD_NOTE`, both kept OUT of `HOLD_LOG_NOTES`). **Reader:** `lib/floor/order-detail.ts` (Activity entries' `orderInvoiceIds`) → `lib/floor/detail-scope.ts` `activityForInvoice` — an entry naming rows shows on those invoices only, never a note match (owner rule 2026-10-13). Deploy order: the column BEFORE the 6.1 code (a client generated with the field asks for it on every log write — P2022 until it exists). ✅ Recorded in this chain on the day.
- **v27.73** · 2026-10-19 · SQL `docs/prompts/drafts/code-sql-2026-10-19-ship-to-freetext.sql` (Prisma fields + model `ship_to_copies` + named relations in the same commit; no app code yet) · **RUN LIVE 2026-10-19 by the owner in the Supabase SQL Editor, one paste; the file's own PART 5 read-back, as reported:** 5 columns · 17 constraints · 5 indexes · 6 triggers enabled · `ship_to_copies` 11 columns / 0 rows · `trip_drops` 4,379 rows · 0 fail the new key · 0 use `t:`. Constraint text below re-read live read-only the same day (`pg_get_constraintdef`), not taken from the file. **Free-text ship-to + dealer challan copy** — a typed ship-to (a site name, or "As per challan") for one-off places NOT in `delivery_point_master`, plus an uploaded dealer / SO challan copy. Design `docs/prompts/drafts/web-update-2026-10-19-ship-to-freetext.md` §4 (supersedes v27.41's parked §5). (1) **`mo_orders`** and **`orders`** each gain `"shipToText"` text NULL + `"shipToAreaId"` integer NULL · `mo_orders_shipToAreaId_fkey: FOREIGN KEY ("shipToAreaId") REFERENCES area_master(id)` · `orders_shipToAreaId_fkey: FOREIGN KEY ("shipToAreaId") REFERENCES area_master(id)` (both NO ACTION) · `chk_mo_orders_ship_to_text: CHECK ((("shipToText" IS NULL) OR ("shipToText" ~ '\S'::text)))` · `chk_mo_orders_ship_to_text_area: CHECK ((("shipToText" IS NULL) OR ("shipToAreaId" IS NOT NULL)))` · `chk_orders_ship_to_text: CHECK ((("shipToText" IS NULL) OR ("shipToText" ~ '\S'::text)))` · `chk_orders_ship_to_text_area: CHECK ((("shipToText" IS NULL) OR ("shipToAreaId" IS NOT NULL)))`. 🔴 **Area is REQUIRED for every typed ship-to, "As per challan" included** (owner, 2026-10-19 — an earlier same-day rule kept the dealer's area; reversed, do not revert). Relations **`MoOrderShipToArea`** / **`OrderShipToArea`** (back-arrays `area_master.moOrdersShipTo` / `.ordersShipTo`). (2) **`trip_drops."shipToText"`** text NULL + **`chk_trip_drops_key` REWRITTEN** (DROP + ADD in one `ALTER TABLE`) — live: `CHECK (("dropKey" = CASE WHEN ("shipToText" IS NOT NULL) THEN ('t:'::text || "shipToText") WHEN ("customerId" IS NOT NULL) THEN ('c:'::text || ("customerId")::text) ELSE ('s:'::text || "shipToCode") END))` · `chk_trip_drops_ship_to_text: CHECK ((("shipToText" IS NULL) OR ("shipToText" ~ '\S'::text)))`. Column live; **the app writes no `t:` key yet** (build step 6, `lib/trips/drop-key.ts`). (3) **New table `ship_to_copies`** (11 columns): `id` serial PK · `"soNumber"` text NULL (a snapshot — owner, 2026-10-19: Billing can save before the SO is punched) · `"orderId"` int NULL · `"moOrderId"` int NULL · `"storagePath"` text NOT NULL · `"contentType"` text NOT NULL · `"sizeBytes"` int NOT NULL · `"uploadedById"` int NOT NULL · `"createdAt"` timestamptz NOT NULL DEFAULT now() · `"removedAt"` timestamptz NULL · `"removedById"` int NULL. Live: `ship_to_copies_pkey` · `ship_to_copies_storagePath_key: UNIQUE ("storagePath")` · `ship_to_copies_orderId_fkey: FOREIGN KEY ("orderId") REFERENCES orders(id)` · `ship_to_copies_moOrderId_fkey: FOREIGN KEY ("moOrderId") REFERENCES mo_orders(id)` · `ship_to_copies_uploadedById_fkey: FOREIGN KEY ("uploadedById") REFERENCES users(id)` · `ship_to_copies_removedById_fkey: FOREIGN KEY ("removedById") REFERENCES users(id)` (all NO ACTION) · `chk_ship_to_copies_content_type: CHECK (("contentType" = ANY (ARRAY['image/jpeg'::text, 'image/png'::text, 'application/pdf'::text])))` · `chk_ship_to_copies_size_positive: CHECK (("sizeBytes" > 0))` · `chk_ship_to_copies_owner: CHECK ((("orderId" IS NOT NULL) OR ("moOrderId" IS NOT NULL)))` · `chk_ship_to_copies_removed_complete: CHECK ((("removedAt" IS NULL) = ("removedById" IS NULL)))`; indexes `ship_to_copies_soNumber_idx`, `ship_to_copies_orderId_idx`, `ship_to_copies_moOrderId_idx`. Every name is Prisma's default — no `map:`. Relations **`ShipToCopyOrder`**, **`ShipToCopyMoOrder`**, **`ShipToCopyUploadedBy`** / **`ShipToCopyRemovedBy`** (two FKs to `users`), all named on both sides (§7.3). Billing copy = `moOrderId` set, `orderId` NULL (every bill of the SO); Floor copy = `orderId` (that bill only). **Live feed:** `trg_live_changes_ship_to_copies_{ins,upd,del}` → `live_changes_child_*('order','parent','orderId')` and `trg_live_changes_ship_to_copies_mo_{ins,upd,del}` → `live_changes_child_*('mail_order','parent','moOrderId')` — existing functions, NULL keys skipped. (4) **Bucket `ship-to-challans`** — made by hand in Supabase Storage, PRIVATE, no RLS policies, 4 MB limit (read live 2026-10-19: `public false`, `file_size_limit 4194304`; ⚠ `allowed_mime_types` **null** — the bucket does NOT restrict types, so the server's type map is the only guard until it is set). Never `attendance-photos` (its purge cron deletes objects); no purge, soft-remove only. Nothing in the app reads or writes any of this yet. ✅ Recorded in this chain on the day.
- **v27.74** · 2026-10-23 · SQL `sql/2026-10-12-order-invoices-dispatch-unit.sql` **PART 7 + PART 6c** (the v27.66 file's two deferred steps; Prisma: both `"orderInvoiceId"` fields required and both old `@@unique([tripId, orderId])` removed, in the same commit as the code that writes one row per invoice — Add invoices P5-5) · **RUN LIVE 2026-10-23 by the owner in the Supabase SQL Editor, in order:** the read-only gate `sql/2026-10-17-part7-gate-checks.sql` (k 1–6 all 0 · copies 857 · re-deliveries 73), then PART 7, then PART 6c. **Live verify, as reported:** `trip_bill_copies."orderInvoiceId"` nullable = NO · `trip_redeliveries."orderInvoiceId"` nullable = NO · `trip_bill_copies_trip_order_key` 0 · `trip_redeliveries_trip_order_key` 0 (both DROPPED) · `trip_bill_copies_trip_invoice_key` UNIQUE ("tripId","orderInvoiceId") present · `trip_redeliveries_trip_invoice_key` UNIQUE ("tripId","orderInvoiceId") present · re-delivery **28**: trip 668 · drop 2763 → row 36798 I536230713 · re-delivery **86** (PART 6c, a copy of 28): trip 668 · drop 2763 → row 36800 I536230715. **What it means:** both tables now hold **ONE ROW PER INVOICE ROW PER TRIP** — the per-OBD unique that forced the P5-4 stopgap ("the lowest-seq row on the trip stands for the OBD") is gone, and every record names its invoice (no NULL left to fall back on). `"orderId"` stays on both as a denormalised read key (indexes `trip_bill_copies_order_idx` / `trip_redeliveries_order_idx` kept); readers reach a record's OBD THROUGH its invoice row (`lib/order-invoices/links.ts` `recordsOfObds` / `recordObdOf`). Writers since P5-5: Print copies — seq 1 on an unsplit bill, one row per uncopied invoice ON THE TRIP on a split one (`lib/order-invoices/copy-plan.ts`); re-deliveries — seq 1 whole, or one row per ticked invoice of a split bill with its own attempt no. / prevTripId (`lib/order-invoices/redelivery-plan.ts`, `lib/trips/redelivery.ts`). A whole-OBD copy taken BEFORE a split (copy 276, L-261006-05, on row 17010) covers every invoice of that OBD on its trip and is never rewritten. ✅ **THE PART 7 GATE LIST IS CLOSED** — (a) every reader / writer keys on `"orderInvoiceId"` (P5-4 + P5-5), (b) 0 NULLs (gate k 1–2), (c) a day live on the new code; nothing in the v27.66 file is pending any more. Recorded in this chain on the day.
- **v27.75** · 2026-10-24 · SQL `sql/2026-10-24-trip-activity-ship-to-refresh.sql` (no Prisma change — a CHECK is invisible to Prisma; `trip_activity.action` stays `String`) · **RUN LIVE 2026-10-24 by the owner in the Supabase SQL Editor, verified by the file's own read-back** (rows outside the list: 0). **`chk_trip_activity_action` 18 → 20** — DROP then ADD in one editor run (implicit transaction), adding `'ship_to_changed'` (a bill on a trip had its ship-to changed and moved to the new shop's stop on the same trip) and `'stops_refreshed'` (a trip's stops re-read from master, by button or automatically). Live text: `CHECK ((action = ANY (ARRAY['created'::text, 'bills_added'::text, 'bills_removed'::text, 'vehicle_changed'::text, 'details_changed'::text, 'cancelled'::text, 'renamed'::text, 'shown'::text, 'taken_back'::text, 'sent_to_billing'::text, 'taken_back_from_billing'::text, 'invoices_copied'::text, 'released'::text, 'dispatched'::text, 'redelivery_added'::text, 'redelivery_removed'::text, 'bills_copied'::text, 'billing_done'::text, 'ship_to_changed'::text, 'stops_refreshed'::text])))`. Code twin: `TRIP_ACTIONS` in `lib/trips/activity.ts` (20 values); writer `logTripShipToChanged` (route `POST /api/floor/trips/[id]/ship-to`); `stops_refreshed` has no writer yet. ✅ Recorded in this chain on the day.
- **v27.76** · 2026-10-24 · SQL `sql/2026-10-24-split-load-schema.sql` (Prisma: **relation modelled** — `loadParentId Int?`, self-relation `OrderInvoiceLoadParent` named on both sides (`loadParent` / `loadParts`) over `[loadParentId, orderId]` → `[id, orderId]`, `onDelete: Restrict`, `map: "order_invoices_loadParentId_fkey"`, plus `@@unique([id, orderId], map: "order_invoices_id_orderId_key")`; `prisma validate` + `generate` clean, in this commit) · **RUN LIVE 2026-10-24 15:15 IST by the owner in the Supabase SQL Editor**, one paste (a trimmed copy of the file: the same statements minus section 2's standalone pre-check SELECT and the long comments; every ALTER / DO / CREATE ran as in the file). **Split load, phase 1 — SCHEMA ONLY, no writer yet** (plan `docs/prompts/drafts/web-update-2026-10-24-split-load-plan.md`). A `'load'` row is a PART of one invoice row on another truck; `"loadParentId"` names the ORIGINAL row whose number it shares (one flat group). Live verify, verbatim: `chk_order_invoices_source CHECK ((source = ANY (ARRAY['sap'::text, 'manual'::text, 'load'::text])))` · `chk_order_invoices_load_parent CHECK (((source = 'load'::text) = ("loadParentId" IS NOT NULL)))` · `chk_order_invoices_load_not_self CHECK ((("loadParentId" IS NULL) OR ("loadParentId" <> id)))` · `order_invoices_id_orderId_key UNIQUE (id, "orderId")` · `order_invoices_loadParentId_fkey FOREIGN KEY ("loadParentId", "orderId") REFERENCES order_invoices(id, "orderId") ON DELETE RESTRICT` · `column loadParentId integer · nullable YES · default (none)` · `index CREATE INDEX "order_invoices_loadParentId_idx" ON public.order_invoices USING btree ("loadParentId") WHERE ("loadParentId" IS NOT NULL)` — rows sap 20,605 · manual 3 · with a `loadParentId` 0 · constraints on `order_invoices` 18. **SAME OBD is a DATABASE rule** (the composite FK); FLAT GROUP (the parent is not itself `'load'`) and the number copy are APP rules. `chk_order_invoices_manual_has_no` deliberately unchanged — a `'load'` row may have a NULL number until SAP sends one. The partial index is not modellable in Prisma (recorded in the model header). No live_changes change: all 6 triggers on `order_invoices` read the whole row (`to_jsonb`), never a column list. ✅ Recorded in this chain on the day.
- **v27.77** · 2026-10-24 · SQL `sql/2026-10-24-orders-sample.sql` (Prisma fields + relation in the same commit) · **RUN LIVE 2026-10-24 by the owner in the Supabase SQL Editor** — live read-back: column `sampleAt` timestamp with time zone · nullable · column `sampleById` integer · nullable · constraint `orders_sampleById_fkey`: FOREIGN KEY ("sampleById") REFERENCES users(id) ON DELETE SET NULL. **`orders.sampleAt/ById` — the SAMPLE mark: a per-ORDER flag, set = `sampleAt IS NOT NULL`.** Timestamp + actor, Hand's shape (v27.41): no boolean, no CHECK (SET NULL would fight both-or-neither), no index. Relation `OrderSampleBy` + back-relation `ordersSample` on `users`, the **TENTH** named `orders → users` FK (§7.3). Writers: the `sample` / `unsample` bill actions (`lib/floor/bill-actions.ts`) — Floor (`floor` canEdit) and the Tint Manager (`tint_manager` canEdit only, no tick of its own). Nothing on the tint path writes it, so it survives the return to picking. Badge: `components/shared/sample-badge.tsx` (new `sample` token, CLAUDE_UI §2.1).
- **v27.78** · 2026-11-02 · SQL `sql/2026-11-02-v27.78-stock-audit.sql` (Prisma models `StockAudit` / `StockAuditCounter` / `StockAuditLine` with `@@map` + five named `users` back-relations in the same commit) · **RUN LIVE 2026-11-02 by Smart Flow in the Supabase SQL Editor — VERIFY clean, no MISSING row:** `stock_audits` 9 columns · 9 constraints · 4 indexes; `stock_audit_counters` 5 · 5 · 3; `stock_audit_lines` 18 · 10 · 5. **Three NEW tables — the stock audit, phase 1** (a physical count; no book stock, no variance). Live CHECK text and the full shape → **§7.20**. **No `live_changes` trigger on any of the three, on purpose** — the second documented exception after `freight_*` (§13). No grants (page keys `stock_audit_count` / `stock_audit_manage` → §5).
- **v27.79** · 2026-11-03 · SQL `sql/2026-11-03-v27.79-stock-audit-simplify.sql` (Prisma hand-edited across two commits: model `StockAuditCounter` and its two `users` back-relations removed in `e3fd39ca`, `totalPcs` → `qty` and the working columns in `2ba43f0e`) · **RUN LIVE 2026-11-03 by Smart Flow — read-back clean** (lines + pcs unchanged: yes; `stock_audit_lines` 12 · 7 · 5; 9 lines · 4,142 pcs before and after). **Stock audit SIMPLIFY:** `stock_audit_counters` **DROPPED** (open counting — no counter list); `stock_audit_lines` keeps ONE number — `"totalPcs"` renamed `"qty"` (pieces, always) with `chk_stock_audit_lines_qty CHECK ((qty > 0))`, and the six working columns `mode` / `stack` / `rows` / `depth` / `pcsPerCarton` / `loose` dropped with their four CHECKs (`_carton`, `_nonneg`, `_total`, `_mode`); new partial unique index **`stock_audits_one_open_key`** — `CREATE UNIQUE INDEX stock_audits_one_open_key ON public.stock_audits USING btree (status) WHERE (status = 'open'::text)` — at most ONE open audit (not modelled in Prisma; a second open INSERT → P2002 → 409 `AUDIT_ALREADY_OPEN`). ⚠ Minted retroactively in v155: CORE stayed at v27.78 for a day while v27.79 was live (verified by read-only SELECT 2026-11-04). Shape → §7.20.
- **v27.80** · 2026-11-04 · SQL `sql/2026-11-04-v27.80-stock-audit-line-client-id.sql` (Prisma fields in the same commit as the code that writes them) · **RUN LIVE 2026-11-04 by Smart Flow — read-back clean:** 10 rows · pcs 4,192 before and after, lines unchanged yes, clientId / countedAt set 0 / 0, `stock_audit_lines` 14 columns · 8 constraints · 6 indexes, no MISSING. **Stock count offline queue:** `stock_audit_lines."clientId"` uuid NULL + **`stock_audit_lines_clientId_key UNIQUE ("clientId")`** (live text) — the phone's per-entry id; a repeat POST with the same id returns the existing line (idempotent); a plain UNIQUE (NULLs are distinct, old rows stay NULL), modelled as `@unique @db.Uuid`. `stock_audit_lines."countedAt"` timestamp with time zone NULL — the phone's clock at Submit, display only, **no CHECK** (phone clocks can be off); NULL on old rows, where the desk ledger falls back to `createdAt`. Purely additive — no trigger, no backfill. Shape → §7.20.
- **v27.81** · 2026-11-19 · SQL `sql/2026-11-19-v27.81-order-invoices-ship-to.sql` (Prisma fields + three named relations + back-relations in the same commit; `prisma validate` + `generate` clean, `tsc --noEmit` 0 errors; no app code yet) · **RUN LIVE 2026-11-19 by the owner in the Supabase SQL Editor, one paste — PART 3 read-back clean:** 5 columns · 9 constraints · 3 indexes · `part_set` 0 · `copies_on_part` 0 · `oi_rows` 23,575 · `orders_override_null` 0 · `orders_override_true` 1,007. Gate 0 before it (owner's read-only `pg_constraint` read, same day) took the `orders` FK actions and CHECK text live. **Split load PER-PART SHIP-TO — REVERSES Model A for ship-to (owner decision 2026-11-19; do not revert).** Cancel, Hand, picking and tint stay per OBD. Plan `docs/prompts/drafts/code-plan-2026-11-19-split-load-per-part-ship-to.md`. (1) **`order_invoices`** gains `"shipToOverride"` boolean NULL, `"shipToOverrideCustomerId"` integer NULL, `"shipToText"` text NULL, `"shipToAreaId"` integer NULL. `"shipToOverride"` is a **TRI-STATE**: NULL = **inherit** the OBD's four `orders` columns (every row at v27.81), TRUE = the part's own redirect (exactly one of a dealer id or a typed name + area), FALSE = the part's own reset to SAP's own site. Live: `order_invoices_shipToOverrideCustomerId_fkey: FOREIGN KEY ("shipToOverrideCustomerId") REFERENCES delivery_point_master(id)` · `order_invoices_shipToAreaId_fkey: FOREIGN KEY ("shipToAreaId") REFERENCES area_master(id)` (both with no ON DELETE clause = NO ACTION, mirroring `orders_shipToOverrideCustomerId_fkey` / `orders_shipToAreaId_fkey` as read live at Gate 0) · `chk_order_invoices_ship_to_text: CHECK (("shipToText" IS NULL) OR ("shipToText" ~ '\S'::text))` · `chk_order_invoices_ship_to_text_area: CHECK (("shipToText" IS NULL) OR ("shipToAreaId" IS NOT NULL))` (both mirror `orders`) · `chk_order_invoices_ship_to_inherit: CHECK (("shipToOverride" IS TRUE) OR ("shipToOverrideCustomerId" IS NULL AND "shipToText" IS NULL AND "shipToAreaId" IS NULL))` · `chk_order_invoices_ship_to_one_target: CHECK (("shipToOverride" IS NOT TRUE) OR (("shipToOverrideCustomerId" IS NULL) <> ("shipToText" IS NULL)))` · `chk_order_invoices_area_only_typed: CHECK (("shipToAreaId" IS NULL) OR ("shipToText" IS NOT NULL))` (the last three are part-only and stricter than `orders`, because a part has no legacy rows). The constraint text is as written in the SQL file, and the owner's read-back reported the live text identical. Indexes `order_invoices_shipToOverrideCustomerId_idx`, `order_invoices_shipToAreaId_idx` (Prisma default names). (2) **`ship_to_copies."orderInvoiceId"`** integer NULL — a Floor copy that belongs to ONE part (NULL = the OBD's, every row before v27.81). Live: `ship_to_copies_orderInvoiceId_fkey: FOREIGN KEY ("orderInvoiceId") REFERENCES order_invoices(id) ON DELETE SET NULL` (a merge / repair that deletes a part drops its copies back to the OBD) · `chk_ship_to_copies_part_has_order: CHECK (("orderInvoiceId" IS NULL) OR ("orderId" IS NOT NULL))` · `ship_to_copies_orderInvoiceId_idx`. Relations (named on BOTH sides, §7.3): **`OrderInvoiceShipToOverride`** (`order_invoices.shipToOverrideCustomer` ↔ `delivery_point_master.orderInvoicesShipToOverride`), **`OrderInvoiceShipToArea`** (`order_invoices.shipToArea` ↔ `area_master.orderInvoicesShipTo`), **`ShipToCopyOrderInvoice`** (`ship_to_copies.orderInvoice` ↔ `order_invoices.shipToCopies`). **No trigger work:** `trg_live_changes_order_invoices_upd` (v27.65) fires on any column update, and the `ship_to_copies` triggers already key on `orderId` (all 12 enabled at Gate 0). Nothing writes the new columns yet. The one reader rule is `effectiveShipTo` in `lib/ship-to/effective.ts` (plan §A.6, still to be built). ⚠ **Drift recorded, not fixed:** live `orders."shipToOverride"` is boolean **NULLABLE** DEFAULT false, but Prisma models it as NOT NULL (`Boolean @default(false)`). There were 0 NULL rows on 2026-11-19 (§13).
- **v27.82** · 2026-12-02 · SQL run by Smart Flow in the Supabase SQL Editor 2026-12-02 (no `sql/` file committed with this entry) · Prisma fields hand-mirrored + `npx prisma generate` in the same commit as the server code that writes them · **Read back 2026-12-02 by read-only SELECT (`information_schema.columns` + `pg_get_constraintdef`):** five NEW nullable columns on `stock_audit_lines` — `"condition"` text, `"mfgMonth"` / `"mfgYear"` / `"expiryMonth"` / `"expiryYear"` smallint — and seven CHECKs, live text: `chk_sal_condition CHECK (((condition IS NULL) OR (condition = ANY (ARRAY['sound'::text, 'leaky'::text, 'damaged'::text]))))` · `chk_sal_mfg_month CHECK ((("mfgMonth" IS NULL) OR (("mfgMonth" >= 1) AND ("mfgMonth" <= 12))))` · `chk_sal_mfg_year CHECK ((("mfgYear" IS NULL) OR (("mfgYear" >= 2000) AND ("mfgYear" <= 2100))))` · `chk_sal_mfg_pair CHECK ((("mfgMonth" IS NULL) = ("mfgYear" IS NULL)))` · `chk_sal_expiry_month CHECK ((("expiryMonth" IS NULL) OR (("expiryMonth" >= 1) AND ("expiryMonth" <= 12))))` · `chk_sal_expiry_year CHECK ((("expiryYear" IS NULL) OR (("expiryYear" >= 2000) AND ("expiryYear" <= 2100))))` · `chk_sal_expiry_pair CHECK ((("expiryMonth" IS NULL) = ("expiryYear" IS NULL)))`. 3 audits, all closed, 0 open; 1,389 live lines, `condition` NULL on all — no backfill. **Stock count label fields:** one condition per entry (mixed stock = separate entries), mfg and expiry month + year only, expiry TYPED never derived. **The server accepts all five ABSENT so pre-deploy queued entries still save.** Shape → §7.20.
- **v27.83** · 2026-12-03 · SQL run by Smart Flow in the Supabase SQL Editor 2026-12-03 (no `sql/` file committed with this entry) · Prisma field hand-mirrored + `npx prisma generate` in the same commit as the code that writes it · **Read back 2026-12-03 by read-only SELECT (`information_schema.columns` + `pg_get_constraintdef`):** one NEW nullable column `stock_audit_lines."batchCode"` text, and one CHECK, live text: `chk_sal_batch_code CHECK ((("batchCode" IS NULL) OR ((length("batchCode") >= 1) AND (length("batchCode") <= 30))))`. Table now 20 columns · 16 constraints · 6 indexes; 2,710 lines (2,699 live), `batchCode` NULL on all — no backfill. **Batch code:** optional, typed by the counter, trimmed + UPPER-cased, blank → NULL (`lib/stock-audit/line-fields.ts` `normaliseBatchCode`, reached through `line-write.ts` `prepareLineWrite`). Same absent / null rules as v27.82: POST absent → NULL, PATCH absent → kept, explicit null → cleared. Shape → §7.20.
- **v27.84** · 2026-12-09 · SQL `sql/2026-12-09-bill-ack-tracker.sql` (Prisma models `bill_acks` / `bill_ack_events` / `trip_ack_items` + named back-relations — `users` ×12, `trips` ×3, `orders`, `order_invoices`, `delivery_point_master` — in the same commit; `prisma generate` + `tsc --noEmit` clean) · **RUN LIVE 2026-12-10 by Smart Flow in the Supabase SQL Editor, one paste; its STEP 6 proof re-run read-only 2026-12-10, clean:** 3 tables, 0 rows each · columns 42 / 11 / 10 · constraints 20 / 6 / 8 · indexes 6 / 3 / 4, incl. `trip_ack_items_ack_live_key` `CREATE UNIQUE INDEX … ("ackId") WHERE ("removedAt" IS NULL)` · 9 triggers enabled `O` · `live.feed.pod` = false. **POD Tracker (Bill Ack Tracker)** — the back office tracks the signed copy (POD / ack) of every delivered SAP invoice; phone `/pod` (page key `pod_tracker`), desk `/pod/desk` (`pod_desk`) — keys and code in later steps. Discovery `docs/prompts/drafts/code-discovery-2026-12-09-bill-ack-tracker.md`. New tables, **no back-fill** (rows from go-live only): **`bill_acks`** (one row per `order_invoices` row, UNIQUE `bill_acks_orderInvoiceId_key`; bill-to snapshot from `import_raw_summary` — never `orders.customerId`; `caseType` / `groupType` / `status` / `reason` / `sortFile` fenced by `chk_bill_acks_*`; status vocabulary `to_check · with_driver · resend · bill_to_sign · get_pdf · get_courier · send_pdf · send_courier · done`; nullable `depot*` / `reach*` slots nothing reads yet), **`bill_ack_events`** (INSERT-ONLY history, `chk_bill_ack_events_action` 13 values), **`trip_ack_items`** (an ack-only paper riding a later Floor trip — `tripId` only, **no `trip_drops` FK**, so no trip reader counts it; soft-removed, one live ride per paper). Two widened CHECKs, **live text:** `chk_trip_activity_action` 20 → 22: `CHECK ((action = ANY (ARRAY['created'::text, 'bills_added'::text, 'bills_removed'::text, 'vehicle_changed'::text, 'details_changed'::text, 'cancelled'::text, 'renamed'::text, 'shown'::text, 'taken_back'::text, 'sent_to_billing'::text, 'taken_back_from_billing'::text, 'invoices_copied'::text, 'released'::text, 'dispatched'::text, 'redelivery_added'::text, 'redelivery_removed'::text, 'bills_copied'::text, 'billing_done'::text, 'ship_to_changed'::text, 'stops_refreshed'::text, 'ack_items_added'::text, 'ack_items_removed'::text])))` · `chk_live_changes_entity` 5 → 6: `CHECK ((entity = ANY (ARRAY['order'::text, 'trip'::text, 'config'::text, 'mail_order'::text, 'so_tag'::text, 'pod'::text])))`. Triggers `trg_live_changes_{bill_acks,bill_ack_events,trip_ack_items}_{ins,upd,del}` on the existing `live_changes_child_*` functions — entity `'pod'`, entityId = the ack id. 🔴 Code still owed: `'ack_items_added'` / `'ack_items_removed'` in `TRIP_ACTIONS` and `'pod'` in `LIVE_TOPICS` (`lib/live/cursor.ts`) before anything writes them.
- **v27.85** · 2026-12-10 · SQL `sql/2026-12-10-pod-settings.sql` (a RECORD — Smart Flow ran the text from the POD Tracker step-3 gate report; Prisma field `app_settings.value String?` in the same commit) · **RUN LIVE 2026-12-10 by Smart Flow; its read-back re-run read-only the same day, live text:** column `value` · `text` · nullable YES · no default; rows `pod.startFrom` · value NULL · isEnabled false and `pod.tripAutoAdd` · value NULL · isEnabled false. **`app_settings` gains a VALUE** — until now the table held only on/off flags; `value` is NULL on every flag row and existing rows are unchanged. First users (POD Tracker, `lib/pod/settings.ts`): **`pod.startFrom`** — `value` = `'YYYY-MM-DD'` (IST), the first trip date the tracker covers; NULL or not a real date = NOT STARTED (no `bill_acks` row is ever made; `isEnabled` ignored) · **`pod.tripAutoAdd`** — `isEnabled`, OFF, read by step 4 (auto-attach ack papers to new trips). Both editable by SQL only.

⚠ **Known gap:** `sql/2026-09-21-trips-vehicle-size.sql` and `sql/2026-09-21-load-plan-snapshot.sql` ran live but were never minted — to be numbered in the next consolidation. (Both files exist in the repo, committed in `7aa24160`; `trips.vehicleSize` is already in `prisma/schema.prisma`.)

Commits in the same window that touched `prisma/schema.prisma` and minted nothing, because they change comments only: `2916b5f8` (the notes-size bound, folded into v27.25), `36103761`, `8eaa4663`, `cdbf95b1`. `sql/2026-09-15-slice6-settle-drafts.sql` is a data migration (draft trips with a vehicle → `released`), not a schema change.

### 7.1 Setup / Master

```
status_master              UNIFIED. Domains: dispatch|tinting|pick_list|import|workflow|priority
system_config              Key-value
role_master                Roles — ids 1-7 + 12-17, 13 rows live (id 17 = floor_access; see §5;
                           live 2026-09-18 Q07a)
role_permissions           (roleSlug, pageKey, canView, canImport, canExport, canEdit, canDelete)
user_roles                 Multi-role assignment (§5)
users                      Depot staff. bcryptjs 10 rounds. roleId FK. phone TEXT (nullable, 10-digit).
                           Attendance columns: attendanceConsentAt, attendanceConsentVersion,
                           attendanceExempt, attendanceTestUser.
                           notesFontSize INT NOT NULL DEFAULT 11 (v27.25) — CHECK 11-20 by
                           schema comment; read fresh per page load, not on the JWT
                           (CLAUDE_BILLING.md §9).

product_category, product_name, base_colour, sku_master
                           ⚠ ALL FOUR DEAD to operations, pending drop — see §7.1.c
sku_master_v2              THE live operational SKU catalog (v27.11). FLAT, keyed by `material`.
transporter_master, vehicle_master
                           transporter_master.isRealTransporter BOOLEAN NOT NULL DEFAULT false
                           (v27.29) — true = a real carrier offered in the trip picker; NOT
                           the same question as isActive (CLAUDE_FLOOR_TRIPS.md §3.5).
delivery_type_master       Local | Upcountry | IGT | Cross
slot_master                Slots 1-5
delivery_type_slot_config  UNUSED
route_master, area_master, area_route_map, sub_area_master
                           route_master.bayNumber INT? (v27.27) — loading bay; shared by
                           several routes, NOT unique, NOT a route id.
sales_officer_master, sales_officer_group
                           sales_officer_master."displayName" text NULL (v27.62) — how a
                           person is SHOWN; filled later, read by nothing yet.
                           sales_officer_master."shareGroup" text NULL (v27.71) — the Trip
                           Sheets share chip: city1 | city2 | upc | project | city_both
                           (chk_sales_officer_master_share_group); NULL = not mapped.
sales_officer_aliases      v27.62. Spelling dictionary: normalised SO name → master row.
                           id serial, "aliasKey" text NOT NULL UNIQUE, "rawExample" text?,
                           "salesOfficerId" → sales_officer_master ON DELETE CASCADE,
                           "createdAt" timestamptz. Key = so_alias_key(text), a live
                           IMMUTABLE SQL function. Prisma model SalesOfficerAlias.
contact_role_master
customer_type_master, premises_type_master
                           customer_type_master id 7 = "Transporter" (v27.57, a transporter
                           hub / godown ship-to).
delivery_point_master      Ship-to. primaryRouteId, salesOfficerGroupId
                           (now classification-tag only, no longer drives SO),
                           customerRating (A/B/C). salesOfficerId DEPRECATED — still read by
                           CSV importer until Phase 8 migration, write-ignored from admin UI.
                           **CORRECTED 2026-07-16: no `deliveryTypeOverride` column exists.**
                           Real columns are two separate FKs → `delivery_type_master.id`:
                           `dispatchDeliveryTypeId` Int? and `reportingDeliveryTypeId` Int?.
                           customerCode UNIQUE (`delivery_point_master_customerCode_key`, live).
                           ORBIT CUSTOMERS (v27.57): a row NOT in SAP, used only as a SHIP-TO,
                           has a system code 'ORB-' + 5-digit nextval('orb_customer_code_seq')
                           — created only by POST /api/admin/customers {orbitOnly:true},
                           superuser only, hard duplicate check (same areaId + normalised
                           name, all types). Nobody may type, import or change an ORB- code.
                           An ORB row NEVER gets a mo_customer_keywords row — that is what
                           keeps it out of every bill-to picker. Area/route/type come from its
                           AREA like any ship-to; no special routing (lib/customers/orbit-code.ts).
delivery_point_contacts    contactRoleId FK, isPrimary BOOLEAN.
                           linkedSalesOfficerId Int? FK → sales_officer_master ON DELETE SET NULL.
                           NULL for manual contacts; set for auto-managed SO contacts. v27.5.

customer_sales_officers    v27.5. NEW. Multi-SO per customer.
                           id, customerId (FK → delivery_point_master CASCADE),
                           salesOfficerId (FK → sales_officer_master RESTRICT),
                           role (enum CustomerSalesOfficerRole: PRIMARY|BACKUP|JUNIOR),
                           contactDismissed BOOLEAN DEFAULT false,
                           createdAt, updatedAt.
                           UNIQUE (customerId, salesOfficerId).
                           Partial UNIQUE INDEX on customerId WHERE role = 'PRIMARY'.
                           Indexes: salesOfficerId, (customerId, role).
```

### 7.1.b Enums

```
CustomerSalesOfficerRole   PRIMARY | BACKUP | JUNIOR
PackCode                   17 values: ml_500 | L_0_9 | L_0_925 | L_1 | L_3_6 | L_3_7 | L_4 | L_9 |
                           L_9_25 | L_10 | L_15 | L_18 | L_18_5 | L_20 | L_22 | L_30 | L_40
TinterType                 TINTER | ACOTONE
StatusDomain               dispatch | tinting | pick_list | import | workflow | priority (status_master.domain)
SlotRuleType               time_based | default
```

Five app enums total — pg_enum verified 2026-08-04 (value counts 3/17/2/6/2 match schema.prisma exactly).

### 7.1.c SKU catalog — THREE tables, keep them straight [v27.11, 2026-07-19]

The single most confused area in this app. **Three different SKU-ish tables exist and they are not
versions of each other.** Read this before touching anything with "sku" in its name.

| # | Table | Whose engine | Status |
|---|---|---|---|
| 1 | `mo_sku_lookup` (v1) + the keyword tables | The **EMAIL PARSER** — normal typed customer emails | **OUT OF SCOPE. Never touched. Stays.** |
| 2 | `mo_sku_lookup_v2` | **Order entry** — `/po`, `/place-order` + the app-email fast lane | Live, unchanged |
| 3 | **`sku_master_v2`** | **Operations** — the live operational catalog | **[LIVE]** since 2026-07-19 |
| — | `sku_master` (OLD, normalised) + `product_category` + `product_name` + `base_colour` | formerly operations | **DEAD to operations. Pending drop.** |

> ⚠ **Naming trap:** the owner sometimes calls the OLD `sku_master` "version one". That is **NOT**
> `mo_sku_lookup` (v1). Table 1 belongs to the email parser and is not part of this story at all.
> Confirm which table is meant before acting on the phrase.

**`sku_master_v2` — 19 columns** (`prisma/schema.prisma`, no `@map`/`@@map` anywhere; was 17 at v27.11 — `displayCategory`/`displayName` added later, see below):

```
id               Int       PK autoincrement (surrogate — the machine pointer)
material         String    @unique   ← THE NATURAL KEY (SAP material code)
description      String              (serves old sku_master.skuName)
category         String              (family: WS / GLOSS / TOOLS … — replaces product_category FK)
displayCategory  String?             deferred friendly-name override — EMPTY, no readers yet
displayName      String?             deferred friendly-name override — EMPTY, no readers yet
product          String              (SAP-clean name — replaces product_name FK)
baseColour       String              ('' when none, never NULL — replaces base_colour FK)
packCode         String              TEXT, not the PackCode enum ("1", "500", "12")
unit             String?             "L" | "ML" | "KG" | "GM" | "PC"
refMaterial      String?
refDescription   String?
paintType        String?
materialType     String?
piecesPerCarton  Int?                (serves old sku_master.unitsPerCarton)
isPrimary        Boolean  @default(true)   duplicate-twin flag
isActive         Boolean  @default(true)   NEW — lifecycle/discontinued flag
createdAt        DateTime @default(now()) @db.Timestamptz(6)
updatedAt        DateTime?              @db.Timestamptz(6)
```

- **Zero Prisma relations.** Deliberately flat — no FKs, no helper tables. The catalog is maintained
  by a single admin via SQL/CSV, so form-dropdown FKs bought nothing and added friction.
- **`isPrimary` vs `isActive` answer DIFFERENT questions — do not conflate.** `isPrimary=false` =
  "another row is the one to show for this product" (duplicate twin). `isActive=false` =
  "discontinued, no longer sellable". The 25 retired TOOLS `645xxxx` codes are the known case where
  live v2 data had conflated them (they were switched off via `isPrimary` only, because v2 had no
  lifecycle flag); they now carry `isActive=false` with `isPrimary` left as-is.
- **`updatedAt` has NO `@updatedAt` directive** — hand-maintained by SQL, not auto-stamped. Keep it
  manual.
- **`containerType` was NOT carried forward** from old `sku_master` — it had no operational reader,
  only the retiring admin CRUD form.
- **The friendly-name columns NOW EXIST but are inert** (corrected 2026-08-04 — this bullet used to say
  "`skuDisplayName` deliberately does NOT exist yet"): `displayCategory` + `displayName` were added for
  the deferred Picking-card friendly-name feature (SELECT-verified live 2026-08-04, both empty, read by
  no code). The FEATURE is still deferred — see `docs/ROADMAP.md` / `CLAUDE_PICKING.md`. Do not wire
  readers speculatively.

**`material` (the SAP code) is the natural key for every repoint — never an internal row id.** It is
identical across both tables, never null on a raw line (`import_raw_line_items.skuCodeRaw`), and is
the ONLY safe join. This is the spine of the whole migration; see the id-space landmine in §13.

**Live readers of `sku_master_v2`** (all resolve by `material`, all keep a raw-text fallback):

| Reader | File |
|---|---|
| Import — recognition gates (preview + confirm, both paths) | `app/api/import/obd/route.ts` |
| Picking detail screen | `app/api/picking/order/[orderId]/route.ts` |
| Order-detail panel (shared by **Tint Manager + Floor**) | `app/api/orders/[id]/detail/route.ts` |
| Removed-lines view | `app/api/orders/[id]/removed-lines/route.ts` |
| Admin dashboard count tile (`isActive` count) | `app/(admin)/admin/page.tsx` |

**The ONLY live readers of old `sku_master`** are the admin SKU-edit CRUD pages — `/api/admin/skus/*`
plus the three `skus/page.tsx` browse pages (admin, tint-manager, dispatcher — the Support one was
archived 2026-07-27). They read
their own table and never the bookmark; they retire **with** the table. Confirmed non-readers of the
catalog entirely (they read the raw imported line, `skuDescriptionRaw`): Tint Manager, Tint Operator,
Delivery Challan, Sampling Library, Warehouse, Trip Report.

**Coverage reality — set expectations before quoting a number.** Against distinct ACTIVE raw SAP
import codes (~1,152): old `sku_master` ~57%, `sku_master_v2` ~73%, **~309 codes (~27%) in NEITHER**
→ raw-text fallback. The often-quoted **"~99%" figure is WRONG for this population** — it belongs to
Table C's coverage of app-format **email** lines (`CLAUDE_MAIL_ORDERS.md §4.1`). The 309-code cleanup
is a ROADMAP item.

**Still open (future "retire old table" session):** drop old `sku_master` + its 3 FK helpers, drop the
`skuId` column + relation, retire the admin CRUD surface, rename `sku_master_v2` → `sku_master`. Read
every §13 landmine below before starting it.

### 7.2 Import (full detail → `CLAUDE_IMPORT.md`)

```
import_batches             One per import session
import_raw_summary         One per OBD. smuNumber, soNumber, obdEmailDate, obdEmailTime
import_raw_line_items      Per line. lineId, skuCodeRaw, batchCode, netWeight, totalWeight
                           lineStatus 'active'|'removed_by_import', removedAt, removedReason
import_enriched_line_items Per raw line. skuId Int? — ⚠ VESTIGIAL: written null since 2026-07-19,
                           read by nothing live. Catalog now resolved by `material`, NOT this FK.
                           lineWeight is a "recognised?" flag (0/null), NOT a mass. See §13.
import_obd_query_summary   Per-OBD totals
import_shadow_log          INSERT-ONLY shadow log
```

### 7.3 Orders + Tinting

```
orders                     workflowStage, slotId, originalSlotId, dispatchSlotDeadline,
                           orderDateTime, smu, customerMissing, isPicked, pickedAt, pickedById,
                           soNumber, remarks, shipToOverride, slotToOverride, sequenceOrder,
                           orderType.

                           SOFT-DELETE columns (v27.3):
                           isRemoved BOOLEAN DEFAULT false NOT NULL
                           removalReason TEXT (CUSTOMER_CANCELLED | WRONG_ORDER)
                           removalRemark TEXT (mandatory free text)
                           removedAt TIMESTAMPTZ, removedById, restoredAt, restoredById

                           HIDE columns (v27.6 — manual one-off hide, §7.10):
                           isHidden BOOLEAN DEFAULT false (indexed), hiddenById,
                           hiddenReason TEXT, hiddenAt TIMESTAMPTZ

                           GATEKEEPER column (v27.7 — built for the since-retired Support board):
                           mailMatched Boolean NOT NULL DEFAULT false — true when enrichment
                           matched a mail order. ⚠ WRITE-ONLY since 2026-07-27: its only UI
                           consumer (the Support table's envelope icon) was archived with the
                           board; a repo sweep 2026-08-04 finds ONE reference — the enrichment
                           write (app/api/import/obd/route.ts:263) — and no reader. Kept: it is
                           still the only record of "this OBD arrived via mail", and
                           orderDateTime cannot proxy for it (it is NEVER null).

                           HOLD + DISPATCH-TARGET columns (v27.7 — Support module, 06-27 session):
                           heldAt TIMESTAMPTZ? — hold footprint anchor; set to obdEmailDate (NOT wall-clock)
                           dispatchTargetDate DATE? — chosen dispatch day (date-only; window carries the time)
                           dispatchWindowId INT? FK → dispatch_slot_master.id
                           arrivalSlotId INT? FK → slot_master.id — arrival-day slot; used for history grouping
                           (dispatchWindow is a Prisma relation on dispatchWindowId, not an extra column)

                           DISPATCH-ENGINE columns (documentation backfill 2026-07-24 — pre-existing, NOT a
                           migration; present in schema.prisma, landed with the dispatch-engine build,
                           version not recorded — no version-history entry cites them):
                           dispatchSlotSource String? — WHO set the slot: 'auto' (the engine) | 'manual'
                             (a human). The engine SKIPS any order already 'manual' — the guard that stops
                             it overwriting a person's decision (§7.4).
                           dispatchSlotRuleId String? — which engine rule produced the slot (e.g.
                             R1_LOCAL_1230). Engine + rule ids owned by §7.4.

                           SHIP-TO OVERRIDE column (v27.9 — 2026-07-07 session; written today by
                           Floor, CLAUDE_FLOOR.md §4.4):
                           shipToOverrideCustomerId INT? FK → delivery_point_master.id
                           relation `shipToOverrideCustomer`, @relation("OrderShipToOverride")
                           ⚠ DUAL-RELATION TRAP: `orders` already relates to delivery_point_master via
                           `customer` / @relation("OrderCustomer") (customerId). Both relations MUST stay
                           explicitly named on all sides (model + back-relation on delivery_point_master) —
                           an unnamed relation here is a Prisma ambiguity error, not a warning.
                           The legacy boolean `shipToOverride` flag is retained and kept in sync
                           (true when an id is set, false when cleared) — a flag can still be true
                           with the id null (free-text redirects with no resolved customer).

                           TYPED SHIP-TO columns (2026-10-19, v27.73 — §7):
                           shipToText TEXT? — a one-off place not in delivery_point_master
                           (a site name, or "As per challan"); shipToAreaId INT? FK →
                           area_master.id, NO ACTION, @relation("OrderShipToArea").
                           CHECKs chk_orders_ship_to_text (non-blank) and
                           chk_orders_ship_to_text_area (text set ⇒ area — REQUIRED for
                           every typed ship-to, As per challan included). Text set ⇒
                           shipToOverrideCustomerId null + shipToOverride true. Floor
                           writes one bill; Billing every bill of the SO. Copies:
                           ship_to_copies below. Written by nothing yet.

                           PICKING EARLY-RELEASE columns (2026-07-20, v27.13 — §7):
                           pickEarlyReleasedAt TIMESTAMPTZ?, pickEarlyReleasedById INT? FK → users
                           relation @relation("OrderPickEarlyReleasedBy"). Timestamp+actor, NOT a
                           stage value — behaviour: CLAUDE_PICKING.md.

                           BILLING MARK-DONE columns (2026-07-30, v27.13 — §7):
                           invoicedAt TIMESTAMPTZ?, invoicedById INT? FK → users
                           relation @relation("OrderInvoicedBy") — the billing operator's "marked
                           invoiced" decision, distinct from SAP's invoiceNo/invoiceDate facts.
                           Clearing invoicedAt is the Undo. Backed by partial index
                           orders_billing_pending_idx (v27.13 — §7). Behaviour docs land with the
                           MAIL_ORDERS reconciliation session.
                           PICK-VISIBLE columns (2026-09-09, v27.28 — §7):
                           pickVisibleAt TIMESTAMPTZ?, pickVisibleById INT? FK → users
                           relation @relation("OrderPickVisibleBy"). 🔴 PRESENT, DELIBERATELY
                           UNUSED: no reader or writer since slice 8 (791a2cd6) moved the pick
                           gate to trips.shownAt (§7.16). Do not read meaning into them.

                           TRIP pointer (2026-09-09, v27.29 — §7.16):
                           tripDropId INT? FK → trip_drops.id, onDelete SetNull, indexed
                           (orders_tripDropId_idx). THE one trip pointer — there is no
                           orders.tripId; reach the trip via trip_drops.tripId. NULL = on no
                           trip, the normal state. Behaviour → CLAUDE_FLOOR_TRIPS.md §3.5/§7.

                           LOADED columns (2026-09-09, v27.29 — §7):
                           loadedAt TIMESTAMPTZ?, loadedById INT? FK → users
                           relation @relation("OrderLoadedBy"), onDelete SetNull.
                           🔴 PRESENT, DELIBERATELY UNUSED: no reader or writer anywhere.

                           HAND columns (2026-09-24, v27.41 — §7):
                           handAt TIMESTAMPTZ?, handById INT? FK → users, ON DELETE SET NULL,
                           relation @relation("OrderHandBy"). Billing's "Hand" mark — the dealer
                           collects from the depot. Carried from mo_orders.handAt/ById by
                           enrichment, dual-written by the billing actions route. 🔴 NEVER a
                           dispatchStatus value (every board predicate pins 'dispatch').

                           DIRECT LOADING columns (2026-10-03, v27.52 — §7):
                           directLoadedAt TIMESTAMPTZ(6)?, directLoadedById INT? FK → users,
                           ON DELETE SET NULL, relation @relation("OrderDirectLoadedBy"). A picking
                           supervisor sent the bill straight to pick_checked with no picker (loaded
                           from stock). 🔴 NOT loadedAt/loadedById above — those stay reserved for
                           the Vehicle Loading screen. No CHECK ties it to workflowStage (Undo
                           clears both); no index (reads are narrowed by stage + a today window).

                           SAMPLE columns (2026-10-24, v27.77 — §7):
                           sampleAt TIMESTAMPTZ(6)?, sampleById INT? FK → users, ON DELETE SET
                           NULL (orders_sampleById_fkey), relation @relation("OrderSampleBy") —
                           the TENTH named orders → users relation. A per-ORDER mark: the bill is
                           a sample (set = sampleAt IS NOT NULL). Set / cleared by the sample /
                           unsample bill actions from Floor and the Tint Manager; survives the
                           tint room and the return to picking. No CHECK, no index.

                           CHALLAN columns (2026-10-06, v27.60 — §7):
                           isChallanOrder BOOLEAN NOT NULL DEFAULT false — an ORB order (the
                           challan itself, desktop /place-order; obdNumber ORB-YYYY-NNNNN).
                           challanOrderId INT? FK → orders.id ON DELETE RESTRICT, indexed
                           (orders_challanOrderId_idx) — on the SAP OBD billed against a
                           challan: its ORB order. SELF-relation @relation("OrderChallanOrder"),
                           named on both sides, onDelete: Restrict spelled out.
                           🔴 THE FIRST CHECKs ON orders (live text in the v27.60 entry):
                           chk_orders_challan_role · chk_orders_challan_not_self ·
                           chk_orders_orb_number (an ORB order MUST carry ORB-YYYY-NNNNN; any
                           other bill must NOT start ORB-). Not expressible in Prisma.
                           STAGE 'challan_linked' (v27.60) — the linked SAP OBD's workflowStage:
                           terminal, rank null, like 'cancelled' (lib/workflow-stages.ts
                           CHALLAN_LINKED). In no board stage set, so off picking / Floor /
                           billing / tint by construction. 🔴 A STAGE, NOT a dispatchStatus
                           value: SO-number writers (enrichment, Billing actions, Telephonic)
                           rewrite dispatchStatus. Link rows: challan_order_so_links (v27.60).

                           OBD IMPORT TAG (2026-10-15, v27.68 — §7):
                           isObdImport BOOLEAN NOT NULL DEFAULT false — TRUE on a bill saved
                           through the Import window's "OBD" paste (rule D.1b off: any
                           shipping point). Set on create AND on re-import of an existing
                           bill. 🔴 STICKY: sole writer upsertObd markObdImport, never false.

                           PARTLY ON TRIP (2026-10-15, v27.69 — §7):
                           partlyOnTrip BOOLEAN NOT NULL DEFAULT false — DERIVED: some
                           order_invoices row of the OBD on a stop AND some on none. Sole
                           writer lib/order-invoices/trip-link.ts setRowsTrip, in the same
                           orders.update as the derived tripDropId. Partial index
                           orders_partly_on_trip_idx (id) WHERE "partlyOnTrip". Read by Floor
                           arm 3 + the Tint Base cut-off ("tripDropId" IS NULL OR the flag).

                           ⚠ Every FK to users on this table MUST carry a named @relation on both
                           sides — NINE exist now (OrderPickedBy / OrderRemovedBy / OrderRestoredBy /
                           OrderPickEarlyReleasedBy / OrderInvoicedBy / OrderPickVisibleBy /
                           OrderLoadedBy / OrderHandBy / OrderDirectLoadedBy; hiddenById is a bare
                           Int with no relation) — an unnamed one is a Prisma ambiguity ERROR.

order_invoices             v27.63. Add invoices: one OBD → many SAP invoices. EVERY order has a
                           seq-1 row (source 'sap') that MIRRORS orders.invoiceNo/invoiceDate;
                           a split OBD has more (seq 2..n, source 'manual'). Identity
                           UNIQUE (orderId, seq) — NEVER (orderId, invoiceNo) (Split load).
                           One writer of the mirror: lib/order-invoices/sap-row.ts.
                           v27.65: live_changes child triggers (entity order, parent orderId).
                           v27.66: THE ROW IS THE DISPATCH UNIT — tripDropId (SET NULL),
                           isHeld / heldAt (wall-clock, NOT orders.heldAt) / heldById,
                           isDispatched / dispatchedAt / dispatchedById; 3 CHECKs; partial
                           order_invoices_held_idx WHERE "isHeld"; + 3 trip live triggers.
                           Back-filled for UNSPLIT OBDs (row := OBD); written by nothing yet.
                           trip_bill_copies / trip_redeliveries / ci_returns."orderInvoiceId"
                           point here ON DELETE RESTRICT → Add invoices save/undo EDIT IN
                           PLACE by seq (split.ts, plan.ts). LOCK RULE "split inside the
                           trip": first split allowed on a trip / held — CREATED rows
                           inherit seq 1's tripDropId / isHeld / heldAt / heldById (the ONE
                           state write save makes); edit / undo only while every row shares
                           one stop + hold; any row dispatched or ANY ci_returns on the OBD
                           (void incl.) → refused; copy / re-delivery links never block but
                           their row is never deleted. GET blockedReason = same messages.
                           HISTORY: first version of v27.66 code refused splitting any row on a trip/held/copied (3,679 of 3,728 blocked); owner chose 'split inside the trip — new rows inherit the OBD's trip and hold'. Do not revert.
                           Derived OBD rules: the v27.66 chain entry.
                           v27.76: SPLIT LOAD schema (no writer yet) — source + 'load';
                           "loadParentId" → (id, "orderId") composite FK RESTRICT (same
                           OBD); 2 CHECKs; UNIQUE (id, orderId); partial
                           order_invoices_loadParentId_idx. The v27.76 chain entry.
                           v27.81: PER-PART SHIP-TO (owner 2026-11-19 — REVERSES Model A for
                           ship-to only; do not revert). shipToOverride BOOLEAN? TRI-STATE:
                           NULL = INHERIT orders' four columns · TRUE = own redirect (one of
                           dealer id / typed text + area) · FALSE = own reset to SAP's site.
                           + shipToOverrideCustomerId INT? → delivery_point_master, shipToText
                           TEXT?, shipToAreaId INT? → area_master (both FKs NO ACTION);
                           5 CHECKs; 2 indexes. Relations OrderInvoiceShipToOverride /
                           OrderInvoiceShipToArea (named BOTH sides — delivery_point_master
                           already has OrderCustomer / OrderShipToOverride /
                           MoOrderShipToOverride) + back-array shipToCopies
                           (ShipToCopyOrderInvoice). Read ONLY via effectiveShipTo
                           (lib/ship-to/effective.ts). The v27.81 chain entry.
order_invoice_lines        v27.63. Split OBDs only: (orderInvoiceId, rawLineItemId, qty TINS).
                           NO line rows = all lines of the OBD. rawLineItemId is a REAL FK.
                           v27.67: live triggers (join-based functions — no orderId column;
                           entity order, the parent OBD via order_invoices).

ship_to_copies             v27.73. One row per dealer / SO challan copy uploaded with a typed
                           ship-to. 11 columns: id, soNumber? (SNAPSHOT — readers go
                           moOrderId → mo_orders.soNumber), orderId?, moOrderId?, storagePath
                           UNIQUE (a bucket path, never a URL), contentType (jpeg|png|pdf),
                           sizeBytes > 0, uploadedById, createdAt, removedAt? / removedById?
                           (soft-remove, both or neither). chk_ship_to_copies_owner: orderId
                           OR moOrderId. Billing copy = moOrderId (every bill of the SO);
                           Floor copy = orderId (that bill only). All FKs NO ACTION;
                           relations ShipToCopyOrder / ShipToCopyMoOrder /
                           ShipToCopyUploadedBy / ShipToCopyRemovedBy. Live triggers: order
                           child (orderId) + mail_order child (moOrderId). Files in the
                           PRIVATE bucket ship-to-challans (no policies, 4 MB, no purge —
                           NEVER attendance-photos, whose purge cron deletes objects).
                           Written by nothing yet.
                           v27.81: orderInvoiceId INT? → order_invoices ON DELETE SET NULL —
                           a Floor copy of ONE part (NULL = the OBD's); CHECK
                           chk_ship_to_copies_part_has_order (orderInvoiceId ⇒ orderId);
                           ship_to_copies_orderInvoiceId_idx; relation ShipToCopyOrderInvoice.
                           The v27.81 chain entry.

order_splits               Per tint batch/split
split_line_items           Per line
split_status_logs          INSERT-ONLY audit

tint_assignments           Per whole-OBD tint assignment.
                           operatorSequence UNUSED — sort by sequenceOrder.
                           v27.3 columns: skippedAt, skipEventId (FK BIGINT);
                                          pauseCount INT, lastPausedAt, currentProgress JSONB,
                                          accumulatedMinutes INT (canonical "total tinting time"
                                          on done — pause route increments per pause; done route
                                          folds final delta).
                           Status values — ⚠ CORRECTED 2026-09-05, verified live by
                           read-only SELECT (§3). It is a plain String column with a
                           Prisma default of "assigned" and NO database CHECK, so a
                           wrong literal is never rejected — it silently matches nothing.
                             assigned | tinting_in_progress | paused | skipped
                             | tinting_done | cancelled
                           Live counts at the time of the check:
                             tinting_done 907 · cancelled 64 · skipped 10 · assigned 6
                           (`paused` and `tinting_in_progress` are real — written by
                           /api/tint/operator/pause|start|resume — and simply had no rows
                           at that moment.)
                           🔴 There is NO `done` value and there never has been: that
                           literal returned ZERO rows. This line listed `done` and omitted
                           `cancelled` until 2026-09-05, and three live routes had been
                           filtering on `status: { not: "done" }` — a predicate that
                           matched every row ever written. Fixed the same day in
                           reorder / orders / assign; the vocabulary now has ONE owner,
                           `lib/tint/assignment-status.ts`, which names each value's write
                           site. Import from there rather than retyping a literal.
                           `order_splits.status` shares the same finished/cancelled values
                           (live: cancelled 5 · tinting_done 4) plus `tint_assigned`.

tint_skip_events           v27.3. id BIGSERIAL. orderId, assignmentId (FK),
                           skippedById, skippedAt, reason TEXT,
                           tinterType TEXT?, outOfStockColours TEXT[],
                           remark TEXT?, createdAt.

tint_pause_events          v27.3. id BIGSERIAL. orderId, assignmentId,
                           operatorId, pausedAt, pauseReason TEXT,
                           tinterType TEXT?, outOfStockColours TEXT[],
                           progressSnapshot JSONB, elapsedMinutesAtPause INT,
                           pauseRemark TEXT?, resumedAt, resumedById, resumeRemark,
                           createdAt.
                           ⚠ CORRECTED 2026-09-05 against prisma/schema.prisma: the JSONB
                           column is `progressSnapshot`, NOT `progressAtPause`, and the
                           actor column is `operatorId`, NOT `pausedById` (relation
                           `PauseOperator`). Both wrong names were carried here since
                           v27.3 while the live readers used the right ones —
                           app/api/tint/manager/orders/route.ts selects
                           `progressSnapshot`, and CLAUDE_TINT.md §5's pause-history DTO
                           note describes the same mapping. `tinterType`,
                           `outOfStockColours` and `createdAt` were simply missing.

tint_logs, order_status_logs   INSERT-ONLY. order_status_logs gets OBD_REMOVED,
                               OPERATOR_SKIP, OPERATOR_PAUSE, OPERATOR_RESUME events.
                               v27.72: order_status_logs."orderInvoiceIds" int[] NOT NULL
                               DEFAULT '{}' — the invoice rows a per-invoice hold / release
                               named (lib/order-invoices/hold.ts); empty = the whole OBD.
tinter_issue_entries       Per base batch TI entry.
                           v27.4: samplingNo TEXT?, shadeName TEXT? — wires TI to sampling library.
tinter_issue_entries_b     Bucket-level TI entries.
                           v27.4: samplingNo TEXT?, shadeName TEXT?.
shade_master               DEPRECATED. Sampling Library is the live source of truth for new
                           shades. Table still exists with historical data; scheduled for
                           deletion after a retention window. Do not write to it.
manual_tint_entries        Manual override: orderId FK, lineIds JSON, reason, createdBy, createdAt.
```

### 7.4 Dispatch + Warehouse

```
dispatch_plans             UNIQUE (planDate, slotId, vehicleId, tripNumber)
dispatch_plan_orders       Order-level. clearedAt TIMESTAMPTZ.
pick_assignments           Picker assignments. orderId FK unique per active.
                           CHECKED columns (v27.10 — Picking Stage 2, 2026-07-17/18 sessions):
                           checkedAt DateTime? @map("checked_at"); checkedById Int?
                           @map("checked_by_id"), relation checkedBy /
                           @relation("PickAssignmentCheckedBy") — THIRD named relation to
                           `users` on this table, alongside picker/PickAssignmentPicker and
                           assignedBy/PickAssignmentAssignedBy. All three are correctly named
                           on both sides today (users model: pickAssignmentsAsPicker /
                           pickAssignmentsAssigned / pickAssignmentsChecked) — no Prisma
                           ambiguity. Any FUTURE 4th relation to `users` on this table must
                           follow the same explicit-naming discipline (§7.3's dual-relation-
                           trap pattern, same underlying rule).
                           HIDDEN CONSTRAINT: the live DB has `CHECK chk_pick_assignments_status`
                           restricting `status` to exactly `'assigned'` / `'picked'` —
                           invisible in this schema (no `@db` annotation surfaces Postgres
                           CHECK constraints; same pattern as `users.phone`'s CHECK, §5). A
                           third status string needs a SQL ALTER on this constraint FIRST
                           (Supabase SQL Editor, §3) — never just add a new value in
                           application code. This is exactly why Checked/Approved was modeled
                           as new `checkedAt`/`checkedById` columns instead of a third status
                           value — `CLAUDE_PICKING.md §6/§7`.
                           This table uses `@map` snake_case on its ORIGINAL columns (order_id,
                           picker_id, assigned_at, assigned_by_id, picked_at, checked_at,
                           checked_by_id) — predates and is EXEMPT from the camelCase-no-`@map`
                           rule (§3); an older table from the Phase 4 pick-list build.
                           ⚠ CORRECTED 2026-10-06: NOT "every column" — `clearedAt` and
                           `articleCount` are camelCase with NO `@map` (code wins). New
                           columns follow those two, i.e. the §3 rule.
                           ARTICLE NO. (v27.58, 2026-10-06): `articleCount Int?` — the number
                           the supervisor wrote on the drum, set by Approve, edited by
                           POST /api/picking/article-count. HIDDEN CONSTRAINT, same class as
                           the status one above: `chk_pick_assignments_article_count` =
                           NULL or 1–999, invisible in schema.prisma. NOT the import's
                           articleTag. NULL on pre-feature and Direct Loaded bills; never 0.

pick_findings              v27.14 (2026-08-07). NEW. What the floor ACTUALLY found on a
                           checked line — the Stage-3 "qty short / old stock" record
                           (`CLAUDE_PICKING.md §7`'s deferred item). Created by hand in the
                           Supabase SQL Editor, hand-mirrored into schema.prisma; columns
                           re-verified against information_schema before the model was written.
                           id SERIAL PK; orderId INT NOT NULL FK → orders.id;
                           rawLineItemId INT NOT NULL **UNIQUE** FK → import_raw_line_items.id
                           (one finding per raw line ⇒ one-to-one from the line's side);
                           obdNumber TEXT NOT NULL; lineId TEXT?; skuCodeRaw TEXT?;
                           qtyOrdered INT NOT NULL; qtyFound INT NOT NULL; reason TEXT NOT NULL;
                           remarks TEXT?; mfgMonth INT?; mfgYear INT?;
                           reportedById INT? FK → users; reportedAt TIMESTAMPTZ?;
                           recordedById INT? FK → users; recordedAt TIMESTAMPTZ?;
                           createdAt TIMESTAMPTZ NOT NULL DEFAULT now().
                           camelCase, NO `@map` — unlike its neighbour pick_assignments above,
                           which is snake_case-mapped because it predates that rule. Do not
                           harmonise the two.
                           ⚠ TWO named relations to `users` — reportedBy /
                           @relation("PickFindingReportedBy") and recordedBy /
                           @relation("PickFindingRecordedBy"), with back-relations
                           pickFindingsReported / pickFindingsRecorded on the users model.
                           BOTH must stay explicitly named on both sides or Prisma throws an
                           ambiguity ERROR at generate time (§7.3's dual-relation trap; the same
                           discipline pick_assignments' three users relations follow).
                           ⚠ obdNumber / lineId / skuCodeRaw are DENORMALISED COPIES on purpose
                           — a finding is a record of what a human observed and must still read
                           correctly if its line is later soft-removed by a re-import. `lineId`
                           here is TEXT and nullable, NOT the Int import_raw_line_items carries:
                           a display copy, not a join key. Do not drop them as "derivable".
                           WHY THE FK IS SAFE: a re-import PATCHES a matched line in place and
                           SOFT-removes an absent one (lineStatus='removed_by_import',
                           `lib/import-upsert/lines.ts`); there is no hard delete of that table
                           anywhere in the repo, and four other tables already FK the same id.
                           NOT EXPRESSIBLE IN PRISMA — live only, recorded by hand:
                             chk_pick_findings_reason CHECK (reason IN ('short_quantity','old_mfg'))
                               — same class as chk_pick_assignments_status above: a THIRD reason
                               needs a SQL ALTER FIRST, never just a new literal in app code.
                             pick_findings_confirmed_idx ON ("recordedById")
                               WHERE "recordedById" IS NOT NULL — partial, same class as
                               orders_billing_pending_idx (§7). Do NOT model it as @@index.
                             chk_pick_findings_mfg_month CHECK
                               (mfgMonth IS NULL OR mfgMonth BETWEEN 1 AND 12) — v27.15.
                           v27.15 (2026-08-08): mfgMonth / mfgYear INT? added — the OLD MFG half
                           of `reason`. 🔴 REASON-DEPENDENT, AND THE DB DOES NOT ENFORCE THAT:
                           the CHECK above constrains the month's RANGE only, and nothing at DB
                           level ties either column to `reason`. Both are REQUIRED when
                           reason='old_mfg' and FORCED TO NULL when reason='short_quantity' —
                           that rule lives in BOTH write routes
                           (app/api/picking/findings/report|confirm), written unconditionally on
                           every save so a stale date cannot outlive a reason change. Deliberately
                           NO year constraint: "a reasonable year" is a UI judgement that ages,
                           not an invariant. A short_quantity row carrying a non-null mfgMonth is
                           a BUG in a write path, not a permitted state.
                           pick_findings_order_idx ON ("orderId") IS modelled — as
                           `@@index([orderId], map: "pick_findings_order_idx")`; the `map:` is
                           required because Prisma would otherwise name it ..._orderId_idx.
                           LIVE SURFACES (was "no UI reads or writes this table yet", true only
                           on 2026-08-07): the picker records via POST .../findings/report, the
                           supervisor confirms via .../findings/confirm, both picking boards
                           render the row, and Billing reads CONFIRMED rows only
                           (recordedById IS NOT NULL) for its Picking-list flag + detail panel.

pick_lists, pick_list_items   ⚠ BOTH EMPTY — 0 rows live (SELECT 2026-08-07) against 680 in
                           pick_assignments. Legacy Phase 4; their qtyRequired/qtyPicked are NOT
                           the shortage store — pick_findings above is.
dispatch_change_queue

dispatch_slot_master       v27.7. Dispatch TIME windows — DISTINCT from arrival slots in slot_master.
                           id INT PK, windowTime TEXT (e.g. "10:30"), label TEXT?,
                           sortOrder INT, isActive BOOL, createdAt TIMESTAMPTZ, updatedAt TIMESTAMPTZ.
                           Seeded 4 windows: 10:30 / 12:30 / 16:00 / 18:00.
                           FK target for orders.dispatchWindowId. Drives the LIVE dispatch engine
                           (auto-slot-assignment) below.
```

**Dispatch engine — auto-slot at enrichment [LIVE].** CORE owns this; `CLAUDE_FLOOR.md §6` points
here rather than re-describing it.

- **Status [LIVE].** `evaluateDispatchSlot()` (`lib/dispatch/dispatch-engine.ts`) is imported
  (`app/api/import/obd/route.ts:22`) and wired into `applyMailOrderEnrichment` — it auto-assigns a
  dispatch **date + window** at enrichment, per-`soNumber` (never a full-table scan). It has two more
  call sites in the same file: `applyNoMailOrderFallback` (`:599`, the import auto-release —
  `CLAUDE_IMPORT.md §2.1`) and the patch-headers dispatch-window repair (`:4334`,
  `CLAUDE_IMPORT.md §12.1b`). Tint completion reaches it through `lib/dispatch/completion-slot.ts`
  (`CLAUDE_TINT.md §2`). Pure function,
  no I/O, no `Date.now()` — every decision derives from its inputs (deterministic, backfill-safe).
- **The anchor clock — `pickEffectiveClock` (added to canon 2026-08-05):** given the email clock
  (`orderDateTime`) and the punch clock (`obdEmailDate`), same IST calendar date → the EARLIER of
  the two; different date → the LATER; one null → the other outright; both null → decline
  (`no-order-datetime` — the bill reaches the operator unslotted, deliberately).
- **Input guard — `resolveArrivalClocks` (2026-08-02/03, in FRONT of the engine):** a date-only
  value (exactly 00:00:00.000 UTC — the manual-SAP no-time-column artifact) is not a clock and is
  passed as null; a later-day date-only value forces a decline rather than a back-date. Single
  owner `lib/dispatch/punch-clock.ts` — full contract **`CLAUDE_IMPORT.md §12.1b`**; its second
  consumer is Floor's rail suggestion (**`CLAUDE_FLOOR.md §8`**), so the hint and the written slot
  can never disagree about which clocks exist.
- **What it writes** (`route.ts:416-424`): `dispatchTargetDate`, `dispatchWindowId`,
  `dispatchSlotSource='auto'`, `dispatchSlotRuleId` (§7.3).
- **Manual-skip guard** (`route.ts:381`): it SKIPS any order already `dispatchSlotSource='manual'` —
  a human's chosen slot is never overwritten (this is why Floor writes `'manual'` on its
  Release/change-slot paths).
- **Scope — deliberately narrow.** Fires only for `smu='Deco Retail'` and `dispatchStatus='dispatch'`,
  delivery type Local or Upcountry. Decorative Projects / Retail Offtake / Distributor / IGT never
  auto-slot — they reach the operator to decide. Reviewed and approved, not an oversight.
- **The window rule (6 rules).** Local: arrive ≤10:30 → today 10:30 · ≤12:30 → 12:30 · ≤16:00 →
  16:00 · after 16:00 → next working day 10:30. Upcountry: ≤17:00 → today 18:00 · after 17:00 →
  next working day 18:00. Rule ids `R1_LOCAL_1030 / _1230 / _1600 / _NEXT_1030`, `R1_UPC_1800 /
  _NEXT_1800` (stored in `dispatchSlotRuleId`).
- **The Sunday rule.** "Next working day" skips **Sunday only** (depot closed; Saturday is a working
  day; holidays not modelled), via `nextWorkingDateOnlyUTC()`. It previously rolled a late bill to the
  next **calendar** day, so a Saturday-evening Local/Upcountry bill was scheduled into Sunday —
  **FIXED in the Floor Control build** (→ `CLAUDE_FLOOR.md §6`). This was a live enrichment bug,
  independent of Floor.
- **Live evidence (SELECT 2026-07-24).** Of **1,051** orders at `workflowStage='dispatched'`, **662**
  carry `dispatchSlotSource='auto'` — the engine does the majority of slotting, not a trial.
- **Live recount (SELECT 2026-07-27): 1,546 at `dispatched`** — roughly **500 rows moved in three days**,
  by a route **not currently understood**. Nothing in this codebase automatically drains
  `pick_checked → dispatched`; that hole and its history are owned by `docs/ROADMAP.md` (P1) and
  `CLAUDE_PICKING.md §7` — not restated here (**repointed 2026-07-30: this said `§9`, which is the
  retired-desktop-board section; the drain hole moved to §7 on 2026-07-28 and CORE was the only file
  still carrying the old pointer**). **Not investigated** on 2026-07-27; flagged only. The
  2026-07-24 line above stays as the dated snapshot it was. Live 2026-09-18: **7,330** at
  `dispatched` (Q09); every writer of that stage is listed in `CLAUDE_FLOOR_TRIPS.md §14`.
- **Parked (not the engine's fault):** the `Deco` (9 rows) un-mapped SMU never matches `Deco Retail`
  so never auto-slots. A bill with no mail order no longer waits at `pending_support` with
  `dispatchStatus` NULL: since `b3dfe5b8` (2026-09-11) `applyNoMailOrderFallback` releases every
  such non-tint bill at import with `dispatchStatus='dispatch'` and an engine slot where the engine
  gives one — owner `CLAUDE_IMPORT.md §2.1`, not re-described here.

### 7.5 Delivery Challan

```
delivery_challans          One per eligible order (Retail Offtake / Decorative Projects).
                           Number: CHN-{YEAR}-{5-digit seq}.

                           VOID columns (v27.3):
                           isVoided BOOLEAN DEFAULT false NOT NULL
                           voidReason TEXT (mirrors order removal reason)
                           voidRemark TEXT, voidedAt TIMESTAMPTZ

delivery_challan_formulas  Per-line tinting formula. v27.5 adds 3 columns for auto-fill tracking:
                           isManuallyOverridden BOOLEAN NOT NULL DEFAULT false
                             — permanent per-row lock once TM types a value; future TI never overwrites.
                           autoFilledAt TIMESTAMPTZ?
                             — timestamp of last auto-fill write; cleared on manual override.
                           sourceTiEntryId INTEGER?
                             — audit pointer to the TI row id that filled this formula.
                             No FK (cross-table — can be from either TI table).
```

### 7.6 Mail Orders (mo_*)

```
mo_orders                  Per parsed email
                           SHIP-TO OVERRIDE (v27.9): shipToOverrideCustomerId INT? FK →
                           delivery_point_master.id, relation `shipToOverrideCustomer`,
                           @relation("MoOrderShipToOverride") — mo_orders' FIRST relation to
                           delivery_point_master, no dual-relation trap. Legacy boolean
                           `shipToOverride` retained. Full detail: CLAUDE_MAIL_ORDERS.md §6.
                           SLOT INTENT (2026-07-30, v27.13 — §7): dispatchTargetDate
                           @db.Date + dispatchWindowId FK → dispatch_slot_master (live FK name
                           all-lowercase mo_orders_dispatchwindowid_fkey). The operator's slot
                           DECISION, carried at enrichment into orders with
                           dispatchSlotSource='manual' BEFORE the engine loop so the §7.4
                           manual-skip guard honours it. Written together or not at all.
                           As-built record: docs/prompts/archive/2026-08/billing-phase-2-build-decisions.md.
                           updatedAt TIMESTAMPTZ NOT NULL DEFAULT now() (v27.26) — kept current
                           by the DB trigger trg_mo_orders_updated_at (BEFORE UPDATE →
                           set_updated_at_mo_orders()). Prisma: @default(now()), deliberately
                           NOT @updatedAt, and no code writes it — §13.
                           BILLING MARKS (2026-09-24, v27.41 — §7): billOnlyAt TIMESTAMPTZ? +
                           billOnlyById INT? FK → users, SET NULL, @relation("MoOrderBillOnlyBy")
                           — billing pressed CI (bill-only; the CI is raised at import through an
                           so_tags row with fromMailOrder = true). handAt TIMESTAMPTZ? + handById
                           INT? FK → users, SET NULL, @relation("MoOrderHandBy") — billing pressed
                           Hand; carried onto orders.handAt/ById by enrichment. mo_orders now has
                           THREE FKs to users (+ MoOrderPunchedBy) — all named on both sides.
                           🔴 Partial index mo_orders_billOnly_soNumber_idx ON ("soNumber")
                           WHERE "billOnlyAt" IS NOT NULL — NOT expressible in Prisma, recorded
                           as a model comment; do not model it as @@index.
                           FULL INDEX (2026-10-06, v27.59): mo_orders_soNumber_idx ON
                           ("soNumber") — btree, every row. Modelled as
                           @@index([soNumber], map: "mo_orders_soNumber_idx"). Serves the
                           Floor SO column (salesOfficerByOrder) + enrichment by SO.
                           TYPED SHIP-TO (2026-10-19, v27.73 — §7): shipToText TEXT? +
                           shipToAreaId INT? FK → area_master, NO ACTION,
                           @relation("MoOrderShipToArea"); CHECKs
                           chk_mo_orders_ship_to_text (non-blank) and
                           chk_mo_orders_ship_to_text_area (text set ⇒ area, As per
                           challan included). Billing's typed ship-to for the SO;
                           carried to its bills. Billing copies: ship_to_copies.moOrderId
                           (§7.3). Written by nothing yet.
mo_order_lines             Per product line. isCarton, cartonCount.
mo_order_remarks           billing|delivery|contact|instruction|cross|customer|area|unknown
mo_line_status             SKU found/not-found tracking
mo_product_keywords        ~1,076 rows
mo_base_keywords           ~267 rows
mo_sku_lookup              ~1,599 rows. material UNIQUE. refMaterial, refDescription.
mo_customer_keywords       Auto-grows on operator picks
mo_learned_customers       Operator correction log with guard rules
```

Full detail in `CLAUDE_MAIL_ORDERS.md`.

### 7.7 Place Order (v2 tables)

```
mo_order_form_index_v2     ~454 active rows (after the full catalog restructure).
                           Columns:
                             family, product, baseColour, displayName, searchTokens,
                             tinterType, productType, sortOrder, isActive,
                             section, subgroup, uiGroup,
                             mobileFamily TEXT? (v27.5) — collapses Promise-family variants for
                                                          mobile labelling; declared but currently
                                                          NOT used as the label (label stays = family).
                             region TEXT? (v27.6) — optional grey-line qualifier (TOOLS 4" brushes:
                                                    Delhi NCR / UP Punjab / South); null on all paint.
                           UNIQUE (family, subProduct, baseColour) — **CORRECTED 2026-07-16**:
                           earlier docs wrongly said `(family, product, baseColour)`. `product` is
                           nullable; `subProduct` is NOT NULL — any duplicate guard must key on
                           `subProduct`, or it silently fails to catch duplicates on null-`product`
                           rows.
                           `product` is the SAP-clean stock name — the JOIN KEY into
                           mo_sku_lookup_v2.product. May be null on rows the seed couldn't resolve;
                           those rows render as "no packs" on the order form.

mo_sku_lookup_v2           ~1,680 rows (after the full catalog restructure). Parallel clean-name version.
                           material UNIQUE.
                           packCode TEXT — **CORRECTED 2026-07-16**: bare numeric string
                             ("1"/"4"/"10"/"20"/"500"/"400"/"12"/"25"...), NOT the `PackCode` enum
                             earlier docs claimed. `unit` is the separate type discriminator.
                           description TEXT NOT NULL — undocumented until 2026-07-16; every
                             insert must supply it, no db default.
                           isPrimary BOOLEAN NOT NULL DEFAULT true (v27.5)
                             — false on confirmed duplicate twins. **BOTH** `/api/order/data`
                               **AND** `/api/place-order/data` filter WHERE isPrimary = true
                               (confirmed live 2026-07-16 against `route.ts:92-93` — desktop was
                               fixed to match mobile in commit `46b500fb`, 2026-07-15). Earlier
                               "desktop unfiltered" claim is retired; do not reintroduce it
                               without re-reading the live route first.
```

Full detail in `CLAUDE_PLACE_ORDER.md`.

### 7.8 Attendance + OT

> Rewritten 2026-08-05 against `information_schema` (re-confirmed same day) — the previous block
> carried three PHANTOM columns (`otCutoffHourIST`, `otRequiresApproval`,
> `otAutoApproveThresholdMinutes` — zero code references either) and wrong names throughout.
> `CLAUDE_ATTENDANCE.md §2` owns the full live column blocks; summary here only.

```
attendance_records         Per CHECK_IN | CHECK_OUT event. `timestamp` (the instant),
                           attendanceDate (IST), sessionId, location* trio, photo fields,
                           isManualEntry/manualReason, boolean flags.
                           OT columns: otClaimed, otClaimReason, otTotalLessThan95,
                           otApprovalStatus, otMinutesCredited (the credited figure),
                           otApprovedById, otApprovedAt, otAdminNote.

attendance_summary         One per (userId, attendanceDate). totalMinutesWorked,
                           overtimeMinutes, lateMinutes, otMinutesCredited, otApprovalState,
                           status (plain String, default 'ABSENT'), hasMissingCheckout,
                           hasGeofenceViolation, hasManualEntries, sessionCount.

attendance_settings        @@unique([scope, roleSlug]) — singleton BY CONVENTION (one GLOBAL
                           row). rolloutStage, dpdpConsentVersion,
                           workStartTime/EndTime, checkInWindowStart/End, lateGraceMinutes,
                           halfDayThresholdMinutes, geofenceLat/Lng/RadiusMeters,
                           requirePhoto/Location, photoRetentionDays/MaxWidthPx/JpegQuality,
                           depotWorkingMinutes (the 9.5h OT denominator — THE auto-approval
                           driver; there is no threshold column), otTriggerTime,
                           otMonthlyGraceLimit, otPromptEnabled.

attendance_ot_grace        Per (userId, yearMonth) — flagCount, the monthly grace counter.
attendance_ot_audit        Per action on an OT record — who/when/from/to/note.
                           (Both were undocumented here until 2026-08-05.)
```

Full detail in `CLAUDE_ATTENDANCE.md §2` (live-verified blocks) + `§16` (the corrected OT rule).

### 7.9 Sampling Library

```
sampling_register          samplingNo TEXT PK. shadeName, tinterType (TINTER|ACOTONE),
                           siteId FK?, siteNameRaw, salesOfficerId, dealerName, notes,
                           isActive, needsReview, createdById, createdAt, updatedAt.
                           Child sampling numbers use #PARENT-N suffix convention
                           (e.g. #134591-1) — see CLAUDE_SAMPLING_LIBRARY.md.

sampling_recipes           id PK. samplingNo FK CASCADE, skuCode, productName,
                           packCode (PackCode enum) — NULLABLE since v27.5 (legacy paper
                             register entries often have no pack recorded).
                           tinQty, 13 TINTER + 14 ACOTONE pigment columns
                           (all Decimal default 0), isPrimary, usageCount,
                           firstUsedAt, lastUsedAt, createdAt, updatedAt.
                           UNIQUE (samplingNo, skuCode, packCode) with NULLS NOT DISTINCT
                             — blocks duplicate null-pack rows on re-import. v27.5.

sampling_usage_log         id PK. samplingNo FK CASCADE, recipeId FK SET NULL,
                           usageDate DATE?, operatorId FK?, operatorNameRaw, tinQty,
                           dealerNameRaw, siteId FK?, siteNameRaw, skuCodeRaw,
                           packCode?, deliveryNumber TEXT? (v27.4), sourceRowIndex,
                           createdAt.
                           Suggestion engine matches by siteId STRICTLY (numeric FK).
                           Writes MUST populate siteId from orders.customerId
                           (= resolved ship-to FK). Fixed 2026-06-01.
```

Full detail in `CLAUDE_SAMPLING_LIBRARY.md`.

### 7.10 Visibility / Hide (v27.6)

Admin "Settings → Hide" feature. SQL: `sql/2026-06-12-hide-feature.sql` (no transaction wrapper). Prisma: scalar fields only, no relations; timestamps `@db.Timestamptz(6)`.

```
obd_visibility_rules       Bulk auto-hide rules. id, ruleName,
                           conditionType ('tag' | 'daysOld'),
                           conditionTag (e.g. 'HOLD'), conditionDaysGt INT,
                           isActive BOOLEAN DEFAULT true (indexed),
                           createdById, createdAt, updatedById, updatedAt.
                           v1 conditions: HOLD + daysOld only (schema is generic).

app_tag_settings           Per-badge on/off, SCOPED (v27.30, 2026-09-11,
                           sql/2026-09-11-hide-tag-scope.sql). id, tagKey TEXT (NOT unique),
                           scope TEXT NOT NULL DEFAULT 'everyone', roleSlug TEXT?, userId INT?
                           (live FK → users ON DELETE CASCADE; a bare scalar in Prisma),
                           isEnabled BOOLEAN DEFAULT true, updatedById, updatedAt.
                           Default-ON (no row = badge shows). One row per (tagKey, audience).
                           Live (2026-09-18, Q05a/Q05b), verbatim, one per line:
chk_app_tag_settings_scope: CHECK ((((scope = 'everyone'::text) AND ("roleSlug" IS NULL) AND ("userId" IS NULL)) OR ((scope = 'role'::text) AND ("roleSlug" IS NOT NULL) AND ("userId" IS NULL)) OR ((scope = 'user'::text) AND ("roleSlug" IS NULL) AND ("userId" IS NOT NULL))))
app_tag_settings_userId_fkey: FOREIGN KEY ("userId") REFERENCES users(id) ON DELETE CASCADE
CREATE UNIQUE INDEX app_tag_settings_everyone_key ON public.app_tag_settings USING btree ("tagKey") WHERE (scope = 'everyone'::text)
CREATE UNIQUE INDEX app_tag_settings_role_key ON public.app_tag_settings USING btree ("tagKey", "roleSlug") WHERE (scope = 'role'::text)
CREATE UNIQUE INDEX app_tag_settings_user_key ON public.app_tag_settings USING btree ("tagKey", "userId") WHERE (scope = 'user'::text)
CREATE INDEX app_tag_settings_role_idx ON public.app_tag_settings USING btree ("roleSlug") WHERE ("roleSlug" IS NOT NULL)
CREATE INDEX app_tag_settings_user_idx ON public.app_tag_settings USING btree ("userId") WHERE ("userId" IS NOT NULL)
                           🔴 The single-column UNIQUE on tagKey was DROPPED. Prisma cannot model
                           a partial index, so `upsert` is unavailable: writes go findFirst →
                           update / create / delete (app/api/admin/tag-settings/route.ts).
                           ⚠ schema.prisma declares @@index([userId]) and @@index([roleSlug])
                           with no `map:` — Prisma's default names (…_userId_idx /
                           …_roleSlug_idx), full not partial. Live has neither: the real
                           indexes are the partial _user_idx / _role_idx above.
                           Who sees a tag: CLAUDE_UI.md §57; MO tag-gating CLAUDE_MAIL_ORDERS.md §21.

orders                     hide columns (see §7.3): isHidden, hiddenById, hiddenReason, hiddenAt.
```

Hide **audit reuses `order_status_logs`** (toStage `ORDER_HIDDEN` / `ORDER_UNHIDDEN`, note carries reason) — no separate audit table. Helpers `lib/hide/visibility.ts` (`getActiveHideRules`, `getHideExclusion` — NULL-safe, see §13 — `getHiddenWhere`, `matchesRule`), `lib/hide/tag-settings.ts`, `lib/hide/tag-catalog.ts`. Feature spec: `CLAUDE_UI.md §57`; MO tag-gating: `CLAUDE_MAIL_ORDERS.md §21`.

### 7.11 Trip Report (v27.8 · mirror rewritten in v27.24)

```
trip_report                Standalone Supabase mirror of NTS trip/delivery data — read-only,
                           not connected to the orders/OBD pipeline. sourceId TEXT @id (NTS's
                           own row id — STABLE and globally unique, NOT used for dedup).
                           UNIQUE (deliveryNo, disDate) — trip_report_delivery_no_dis_date_key.
                           Indexes (LIVE names, neither is Prisma's default, neither carries
                           a map: yet): trip_report_disdate_idx (disDate) and
                           trip_report_tripno_idx (disDate, tripNo).
mirror_heartbeat           v27.24. Liveness for external mirrors, 7 cols, one row per mirror.
                           id TEXT @id (seeded 'trip_report'), lastRunAt / lastChangedAt
                           Timestamptz(6), rowsSeen / rowsChanged / rowsRemoved / rowsSkipped
                           Int. Zero relations, no RLS.
```

Full **39**-column list: `CLAUDE_TRIP_REPORT.md §3` — 38 until `rowHash` was added in v27.24. Populated by an external PowerShell puller (outside the repo) via the `mirror_trip_report_today(rows jsonb)` Postgres function.

🔴 **CORRECTED 2026-09-08, both halves of what this block used to say.** (a) It said `sourceId` "changes per pull" — **it does not**: 74/74 identical across two consecutive live cycles, 6,779 rows carrying 6,779 distinct ascending ids with no cross-day overlap. That false claim, which also sat in `CLAUDE_TRIP_REPORT.md §2/§3`, was the stated premise of the whole 2026-07-06 design, and it is what decides whether an upsert is safe — do not rebuild on it. (b) It said the function is "an atomic per-day delete+insert, not a row-level upsert". **Since v27.24 it IS a row-level upsert**, gated on `trip_report."rowHash"` (md5 of the incoming row minus `sourceId`), preceded by a delete of only the rows the batch no longer contains, scoped to every date in the batch. Delete-and-refill was the July 2026 answer and was removed for cost — it rewrote every row every ~62s round the clock. Full mechanism, and why the function returns the deduped count rather than the changed count: `CLAUDE_TRIP_REPORT.md §2`.

⚠ **`trip_report."fetchedAt"` is no longer a liveness signal.** It now moves only when a row actually changed. "Is the puller alive" is `mirror_heartbeat."lastRunAt"`; "is the data moving" is `lastChangedAt`. Also new in v27.24: `trip_mirror_ping(p_rows integer) returns void`, which stamps liveness and does no mirror work — built for the PowerShell side and **currently uncalled**, because 🔴 **the host running the live puller is UNKNOWN** (`CLAUDE_TRIP_REPORT.md §7`).

`/trips` access: `CLAUDE_TRIP_REPORT.md §1`; roles: §5 above.

### 7.12 Push notifications + live-sync (v27.12)

Behaviour lives in `CLAUDE_NOTIFICATIONS.md` (push) + `CLAUDE_PICKING.md §10` (live-sync). CORE carries the schema only. Both objects were created by hand in Supabase and hand-mirrored into `prisma/schema.prisma` (db pull cannot run here — §3).

```
push_subscriptions         Web Push device subscriptions — ONE row per device endpoint.
                           camelCase, no @map. 11 columns:
                           id            Int PK autoincrement
                           userId        Int FK → users.id ON DELETE CASCADE
                           endpoint      String UNIQUE — push_subscriptions_endpoint_key
                           p256dh        String
                           auth          String
                           userAgent     String?
                           isActive      Boolean DEFAULT true
                           failureCount  Int     DEFAULT 0
                           lastSeenAt     DateTime? @db.Timestamptz(6)
                           createdAt      DateTime  @default(now()) @db.Timestamptz(6)
                           updatedAt      DateTime  @default(now()) @db.Timestamptz(6)
                           ⚠ updatedAt is a PLAIN @default(now()) — NOT @updatedAt, NO DB
                           trigger. Every write MUST set it explicitly (§13 landmine).

orders — NEW index         orders_updatedAt_idx  =  @@index([updatedAt(sort: Desc)])
                           on orders("updatedAt" DESC). Backs the Picking live-sync
                           change-marker's MAX(updatedAt) probe (CLAUDE_PICKING.md §10).
                           Other secondary indexes on orders: idx_orders_ishidden
                           (sql/2026-06-12-hide-feature.sql:35, v27.6), the partial
                           orders_billing_pending_idx (v27.13, not modelled),
                           orders_invoiceNo_idx (v27.21, @@index([invoiceNo])) and
                           orders_tripDropId_idx (v27.29, @@index([tripDropId])) —
                           besides the PK and the obdNumber UNIQUE.
                           ⚠ DRIFT, found 2026-09-27: idx_orders_sonumber EXISTS LIVE
                           (step-2 SELECT of the Pick delete build) but is NOT in
                           schema.prisma and was never in this chain. It backs every
                           soNumber lookup (enrichment, the duplicate-SO rule, the Pick
                           delete group read). Model it with an explicit map: once its
                           live indexdef is confirmed a plain btree on ("soNumber").
```

---

### 7.13 Admin audit trail (v27.18)

WHO changed WHAT, for admin writes that record no actor on the row itself. Created by hand in Supabase (owner, 2026-09-01) and hand-mirrored into `prisma/schema.prisma`; shape SELECT-verified against live before mirroring (db pull cannot run here — §3). Written by exactly ONE caller: `lib/audit/log.ts`.

```
admin_audit_log            Append-only admin action trail. camelCase, no @map. 9 columns:
                           id          BigInt   PK autoincrement  ← live BIGSERIAL
                           userId      Int      FK → users.id (no ON DELETE clause)
                           entity      String   table/domain, e.g. "users"
                           entityId    String?  which row — TEXT, see below
                           action      String   "create" | "update" | "delete" | verb
                           summary     String?  the one line a skimming reader sees
                           beforeData  Json?    state before — SECRETS STRIPPED
                           afterData   Json?    state after  — SECRETS STRIPPED
                           createdAt   DateTime @default(now()) @db.Timestamptz(6)

                           3 indexes, ALL modelled with an explicit map: — the live
                           names are hand-made and are NOT what Prisma generates:
                             admin_audit_log_created_idx  (createdAt DESC)
                             admin_audit_log_entity_idx   (entity, entityId)
                             admin_audit_log_user_idx     (userId)

                           ONE FK to users, so the relation is deliberately UNNAMED
                           (back-relation `adminAuditLogs` on users). Contrast the
                           PickFinding* / Mrn* clusters in §7.3, which have several
                           FKs to users and MUST stay named on BOTH sides.
```

**Four things that will bite:**

- 🔴 **`entityId` is TEXT, not Int.** It has to hold a composite key — `role_permissions` is keyed by `roleSlug`+`pageKey`, not an id — so numeric ids are stringified by the caller. Do not "tidy" it to Int; a whole entity loses its addressability.
- 🔴 **`id` is BigInt, and `JSON.stringify` THROWS on a BigInt** (`Do not know how to serialize a BigInt`). The write path is safe only because it never returns the created row. **Any future read API must convert** (`Number(row.id)` or `.toString()`) before returning rows, or the route 500s on its first result.
- 🔴 **Never a password or a hash in `beforeData`/`afterData`.** Enforced in `lib/audit/log.ts`'s `redact()`, which strips secret-ish keys on EVERY call so a forgetful caller is still safe — Prisma cannot express this. A password reset is recorded as the fact `summary: "password reset"` with nothing in the data fields. A bcrypt hash is not "already safe"; it is offline-crackable and is exactly what an audit table must not accumulate.
- **Append-only by CONVENTION, not by constraint.** Nothing in the schema or the database stops an UPDATE or DELETE. The discipline is that `lib/audit/log.ts` is the only writer and only inserts. Do not add an edit path.

### Coverage — 49 wired, 14 excluded, 9 deferred (recounted 2026-09-19)

**Counted from the tree, not from a prior claim.** `grep -rln "logAdminAction(" app` returns **49 files** on 2026-09-19 (43 on 2026-09-04). The six added since: the four Tint routes that were deferred (`74c51869`, 2026-09-06) and two routes that post-date the census — `admin/access/[userId]` (`187980cb`, the Access screen's save) and `admin/tag-settings` (`abd495f4`).

| Wave | Commit | Routes | What |
|---|---|---|---|
| 1a | `f00808c1` | **3** | `admin/permissions` POST, `admin/users` POST, `admin/users/[id]` PATCH |
| 1b | `e757ba78` + `2207aca4` | **32** | All remaining admin master data: customers, routes, areas, sub-areas, vehicles, system-config, slots, slot-rules, transporters, sales-officers, so-groups, contact-roles, customer-types, premises-types |
| 1c | `c3cf726b` | **8** | Mail Orders ×7 + `admin/hide/rules/[id]` DELETE |
| Access | `187980cb` | **1** | `admin/access/[userId]` — every save of `/admin/access` |
| Tint | `74c51869` | **4** | `tint/manager/reorder`, `tint/manager/challans/[orderId]`, `tint/operator/tinter-issue/[id]`, `tint/operator/tinter-issue-b/[id]` |
| Hide | `abd495f4` | **1** | `admin/tag-settings` |
| | | **49** | |

**Excluded on purpose — 14 routes.** The old `sku_master` family (`admin/skus`, `product-categories`, `product-names`, `base-colours` — POST + `[id]` PATCH + `import` POST each = 12), plus `admin/shades/[id]` PATCH and `admin/dispatch-cutoffs/[id]` PATCH. All fourteen sit behind screens already agreed for retirement. Verified present and unwired 2026-09-04. **Do not wire them** — they go with their screens.

**Deferred on purpose — 9 routes still open (13 on 2026-09-04; the Tint session wired four of its five).** Sampling Library 3 (`[samplingNo]` PATCH, `/review` POST, `/variants` POST) · MRN 2 (`[mrnId]/header` PATCH, `[mrnId]/lines` PUT) · Tint 1 (`operator/shades/[id]` PUT — no in-app caller) · Billing 1 (`billing/mail-order/actions` POST) · backfill 2 (`admin/fix-challans` POST, `admin/fix-slots` POST). Verified present and unwired 2026-09-19.

🔴 **These are deferred by DECISION, not oversight, and the reason is that wiring them now means editing the same files twice.** Each belongs to a module with its own conversion still ahead of it — the Sampling Library, MRN, Tint and Billing sessions each reopen these exact routes. An audit call added today would be re-read, re-reasoned and possibly re-shaped by that session anyway, so it is folded into the conversion instead. **A later session finding one of these unwired has NOT found a gap to close on its own** — it has found work that belongs to that module's session. If you are already in that module's session, wire it then.

`mail-orders/ingest` POST is left unwired permanently: it is the HMAC machine path, and there is no person to record.

**One arithmetic note on the census.** `code-discovery-2026-08-31-role-census.md §6c` list A says "48 files" and enumerates **49** (counted mechanically, `sort -u`). With `admin/hide/rules/[id]` DELETE — called out in the same section but outside list A's enumeration — the true gap total is **71**, not the 70 the prose states. 43 + 14 + 13 + 1 machine path = 71. The census is right about every route and off by one on its own subtotal; it has not been edited, because a discovery draft is a record of what was found on its date.

| Route | entity | action | Logged |
|---|---|---|---|
| `app/api/admin/permissions/route.ts` POST | `role_permissions` | `update` | Only the role/page pairs whose flags **changed** — the grid re-posts all ~78 rows on every save, so a no-op save writes no line at all |
| `app/api/admin/users/route.ts` POST | `users` | `create` | name, email, roleId. **Never the password** |
| `app/api/admin/users/[id]/route.ts` PATCH | `users` | `update` | Diff of name/email/roleId/isActive. **Password reset → summary only, no data** |

**The conventions the wired routes share**, set by the three above and followed by the rest:

- `entity` is the name **the app** uses, not always the table: `customers` (the table is `delivery_point_master`), `sub_areas`, `so_groups`, `mail_orders`. `entityId` is the row id stringified, or **`null`** for an action with no single subject — a CSV import, a settings save covering several keys, a bulk backfill.
- `action` is `create` | `update` | `delete` | `import` | `backfill`, plus the domain verb `split` for the one route that is neither a create nor an update of the row it names.
- An **update logs only the fields that MOVED**. A form that re-posts everything on every save (the permissions grid, the customer editor, system-config) would otherwise write an unreadable line on every no-op save. Where nothing moved, no row is written at all. The exception is `mail-orders/[id]/lock`, where the click IS the event and is logged unconditionally — a lock toggle has no re-post noise to suppress.
- **A bulk run is ONE row**, never one per record. A 400-line log entry for one button click is noise.
- Where a route performs a **second write the response never mentions** — orphan-order re-parenting on customer create, the area/route remap, a forced slot-rule default demoting its predecessor, a customer change propagating to split siblings — that write is named in the `summary`. It is otherwise invisible.
- The before-image comes from the read the route **already does** (its 404 check, its uniqueness guard). Seven routes had nothing reusable and gained a `SELECT`; each says so in a comment at the call site.

⚠ `admin/permissions` POST still uses `prisma.$transaction`, which §3 forbids. **Left deliberately** and commented as such in the route — it is due to be replaced entirely in a later step of the per-user access work, and unwrapping a 78-row upsert now would change its failure semantics for no lasting benefit.

---

### 7.14 Per-user page access (v27.22)

**The source of every permission in the app since 2026-09-04.** One row per (user, page key), replacing the role→page grid as the thing the resolvers read. Created and filled by `sql/2026-09-04-user-page-access.sql`; hand-mirrored into `prisma/schema.prisma` (db push/pull banned — §3).

```
user_page_access           Per-user page permissions. camelCase, no @map. 10 columns:
                           id          Int      PK autoincrement (live SERIAL)
                           userId      Int      FK → users.id, ON DELETE CASCADE
                           pageKey     String   one of the ALL_PAGE_KEYS values (PageKey) — 62 on 2026-11-02 (39 when this block was written)
                           canView     Boolean  NOT NULL DEFAULT false
                           canImport   Boolean  NOT NULL DEFAULT false
                           canExport   Boolean  NOT NULL DEFAULT false
                           canEdit     Boolean  NOT NULL DEFAULT false
                           canDelete   Boolean  NOT NULL DEFAULT false
                           createdAt   DateTime @default(now()) @db.Timestamptz(6)
                           updatedAt   DateTime @default(now()) @updatedAt @db.Timestamptz(6)

                           UNIQUE (userId, pageKey)  user_page_access_user_page_key
                           INDEX  (pageKey)          user_page_access_page_idx

                           ONE FK to users, so the relation is deliberately UNNAMED
                           (back-relation `pageAccess`). Contrast the Mrn*/
                           PickFinding*/CiReturn* clusters in §7.3.
```

**At the 2026-09-04 fill: 1,053 rows = 39 users × 27 page keys**, every user getting every key, active or not — a deactivated person keeps their ticks so reactivating them restores what they had. **The table is no longer dense.** The twelve keys added since were filled by their own SQL, and some wrote rows only for the people granted: live 2026-09-18 (Q03a) `billing_picking` has 5 rows, `place_order_ship_to` 5, `tint_panel_*` 3 each, `reports_*` 3 each, while `mrn`, `ci` and `floor` have 39 and the billing action ticks and `billing_print` 40. **An absent row ≡ all false** — `userPagePerms()` returns `ALL_FALSE` when `findUnique` finds nothing (`lib/permissions.ts:665-671`), and `userAllPerms()` deliberately does not densify (`:700-704`).

**Four things that will bite:**

- 🔴 **The UNIQUE is load-bearing, not decoration.** It is the `ON CONFLICT` target for the save route's upserts. Dropping it breaks saving, not just uniqueness.
- 🔴 **`updatedAt` carries BOTH `@default(now())` and `@updatedAt`**, unlike `push_subscriptions` (§7.12), whose plain default is recorded there as deliberate. The difference is also deliberate: this table is *edited*, so Prisma must advance the timestamp.
- **There is no `pageKey` FK, on purpose.** The key list lives in TypeScript (`ALL_PAGE_KEYS`), not in a table; a lookup table here would be a second source of truth for it.
- **No index on the five booleans.** Two distinct values each, never selective, and every real query filters on `userId` or `pageKey` first. The UNIQUE's index, with `userId` leading, already serves both hot reads: "every page for this person" and "this person, this page".

**How it was filled, and why that matters more than the table.** The fill reproduced `getAllPermissionsForRoles()` exactly — the admin short-circuit, the OR-merge across every role in `user_roles`, and `lib/auth.ts:221`'s rule that a user with ANY `user_roles` rows gets *exactly those* rows and not their primary. A parity SELECT then compared all 1,053 rows against what the live role system granted: **0 diffs**. That is why flipping the switch (§7.15 / §5) was a no-op for every person.

---

### 7.15 Superuser flag (v27.23)

```
users.isSuperuser          Boolean NOT NULL DEFAULT false
```

"May administer OrbitOMS." Replaces the `admin` **job title** as the thing the admin gates check (68 on 2026-09-04; 70 call sites in 60 files by grep, 2026-09-19). Live 2026-09-04: **1 of 39 users** — u1, who also still holds the `admin` role.

🔴 **BOTH ARMS, ALWAYS — `isSuperuser === true` OR `roles includes "admin"`.** Implemented once, in `lib/rbac.ts`'s `isSuperuser(session)` / `requireSuperuser(session)`. Never the flag alone. Full reasoning in §13; the short version is that one account holds this, and it is the same account that reaches the `ACCESS_SOURCE` panic switch.

**Session plumbing.** The flag is a claim on the JWT (`auth.config.ts`), set on sign-in and **re-read on the same 5-minute stale window as the attendance claims** (`lib/auth.ts` `fetchUserAttendanceFlags`, which already re-reads the user row, so it costs no extra query). The claim is **optional** on the session type on purpose: a token minted before 2026-09-04 carries none, `undefined` must read as false, and the role arm carries such a session until its next refresh.

**Timing, and the thing to reach for in an emergency:** granting or revoking lands within **~5 minutes** without a sign-out. To cut someone off **NOW**, set `users.isActive = false` — that is checked at sign-in and is not behind the stale window.

---

### 7.16 Trip module + app settings (v27.28 – v27.35)

**CORE owns the schema facts only.** What a trip is, its lifecycle, numbering, drops, the pick gate, Send to billing and the rule that no trip action changes a bill's status or hold → **`CLAUDE_FLOOR_TRIPS.md`** (§3 schema narrative, §4-§14 behaviour). The Print tab that reads `sentToBillingAt`/`billingCopiedAt` → `CLAUDE_BILLING.md §7`. ⚠ `trips` is **Orbit's own truck plan** — NOT `trip_report`, the read-only NTS mirror (§7.11); the collision is spelled out in `CLAUDE_FLOOR_TRIPS.md §2`. All four tables were created by hand in the Supabase SQL Editor and hand-mirrored into `prisma/schema.prisma` (§3). camelCase, no `@map`.

```
trips                      One load leaving the depot. 30 columns (24 at v27.29 + shownAt/ById
                           v27.34 + sentToBillingAt/ById, billingCopiedAt/ById v27.35).
                           id, tripNumber UNIQUE, tripDate DATE, typeCode, deliveryTypeId FK,
                           seq, dispatchWindowId FK?, transporterId FK?, vehicleId FK?,
                           adhocVehicleNo?, driverName?, driverPhone? (SNAPSHOTS),
                           transporterTripNo?, note?, status DEFAULT 'draft',
                           releasedAt/ById, dispatchedAt/ById, cancelledAt/ById, shownAt/ById,
                           sentToBillingAt/ById, billingCopiedAt/ById, createdAt, createdById,
                           updatedAt (@default(now()) @updatedAt).
                           + vehicleSize TEXT? (gc|ace|big, chk_trips_vehicle_size —
                           sql/2026-09-21-trips-vehicle-size.sql, ran live, NOT YET MINTED: §7
                           known gap) and isHand BOOLEAN NOT NULL DEFAULT false (v27.41 — a Hand
                           trip: the dealer collects, no vehicle, stays 'draft' for life).
                           + dieselAmount NUMERIC(10,2)? (rupees, chk_trips_diesel_amount_nonneg)
                           and manualDispatchAt TIMESTAMPTZ(6)? (v27.54 — the planner's own
                           dispatch time, REPORTS ONLY: never dispatchedAt, never status;
                           required in the Edit drawer, nullable in the DB).
                           + billingDoneAt TIMESTAMPTZ? / billingDoneById INT? (v27.56 — Billing
                           Print v2's manual "Done — all copied"; FK stored LOWERCASE as
                           trips_billingdonebyid_fkey, ON DELETE SET NULL). From v27.56
                           billingCopiedAt means only "the latest copy press".
                           EIGHT named relations to users, all named on BOTH sides:
                           TripCreatedBy / TripReleasedBy / TripDispatchedBy / TripCancelledBy /
                           TripShownBy / TripSentToBillingBy / TripBillingCopiedBy /
                           TripBillingDoneBy.
                           Plus TripDispatchWindow → dispatch_slot_master (named).

trip_drops                 One STOP (a customer, not a bill) on a trip. 12 columns.
                           id, tripId FK (CASCADE), dropSeq, customerId FK?, shipToCode,
                           shipToText? (v27.73 — a typed ship-to's stop text),
                           dropKey ('t:<shipToText>' | 'c:<customerId>' | 's:<shipToCode>',
                           written by the app — t: column live, app writes no t: key yet,
                           build step 6),
                           customerName, areaName?, routeName?, note?, createdAt.
                           orders.tripDropId → trip_drops.id (SetNull) is the ONLY bill→trip
                           pointer (§7.3).

trip_activity              A trip's own history. 7 columns. id, tripId FK (RESTRICT — a trip
                           with history cannot be deleted), action, actorId FK → users
                           @relation("TripActivityActor"), summary, detail JSONB?, createdAt.
                           Vocabulary owner: TRIP_ACTIONS in lib/trips/activity.ts.

trip_redeliveries          v27.53. A bill that came back undelivered, put on a LATER trip as
                           attempt >= 2. 15 columns (v27.66 "orderInvoiceId", NOT NULL since
                           v27.74). One row per (tripId, orderInvoiceId) — UNIQUE
                           trip_redeliveries_trip_invoice_key (the per-OBD
                           trip_redeliveries_trip_order_key was DROPPED by v27.74): an unsplit
                           bill = one row on seq 1; a split bill = one row per re-delivered
                           invoice, each its own attempt (P5-5). Counts stay per OBD, litres /
                           kg per invoice. Rows DELETED on remove. FKs to
                           trips / trip_drops / orders RESTRICT; prevTripId → trips and
                           createdById → users default rule. Never writes orders (the bill
                           keeps its own tripDropId). Relations TripRedeliveryTrip /
                           TripRedeliveryPrevTrip / TripRedeliveryDrop / TripRedeliveryOrder
                           / TripRedeliveryCreatedBy. ⚠ tripId and tripDropId are written from
                           the same drop row; nothing ties them. Plan of record:
                           docs/prompts/drafts/web-update-2026-10-03-trip-redelivery.md (rev 5).

trip_share_log             v27.71. Trip Sheets per-group WhatsApp share log: one row per share
                           of one group's sheet. 6 columns: id, tripId (→ trips CASCADE),
                           groupKey (city1|city2|upc|project|other — chk_trip_share_log_group),
                           sharedAt, sharedById? (→ users SET NULL), orderIds int[] (the
                           group's bills at share time). Index (tripId, groupKey). Written
                           only by POST /api/trip-sheets/[id]/share-log; never writes a trip
                           or a bill. Live trigger: trip child ('trip','parent','tripId').

trip_bill_copies           v27.56. Billing Print v2: one row per (trip, INVOICE ROW) billing copied — by
                           OBD number, or (v27.61) by invoice number via "Copy inv". 10 columns:
                           id, tripId, orderId, orderInvoiceId (v27.66, NOT NULL since v27.74),
                           obdNumber (snapshot), invoiceNo? (snapshot — on a split bill's row,
                           that invoice's number),
                           kind (bulk|single|review|backfill|invoice — chk_trip_bill_copies_kind;
                           'invoice' added v27.61: any picking state, held bills included), copiedAt, copiedById? (NULL only for
                           backfill — chk_trip_bill_copies_actor), createdAt. UNIQUE
                           trip_bill_copies_trip_invoice_key (tripId, orderInvoiceId) = the race
                           guard (a second press is skipped); the per-OBD trip_order_key was
                           DROPPED by v27.74 — a split bill gets one row per invoice on the
                           trip and reads copied when all are (lib/order-invoices/copy-plan.ts;
                           a whole-OBD copy older than the split covers them all). FKs trips / orders RESTRICT, users
                           default rule. Keyed per TRIP: a bill moved to another trip reads
                           uncopied there. NEVER writes orders. Relations TripBillCopyTrip /
                           TripBillCopyOrder / TripBillCopyCopiedBy.

app_settings               Per-FLAG switches, default OFF (absent row = off). 6 columns since v27.85
                           (+ value text NULL — the setting's value for non-flag keys, e.g. pod.startFrom).
                           id, settingKey UNIQUE, isEnabled DEFAULT false, updatedById → users
                           @relation("AppSettingsUpdatedBy"), updatedAt. The only key in code is
                           'picking.visibilityGate' (lib/picking/visibility-gate.ts:58 reads,
                           app/api/floor/pick-gate/route.ts:108 writes). Live 2026-09-18 (Q04):
                           isEnabled=false. ⚠ NOT app_tag_settings (per-BADGE, default ON, §7.10).
                           ⚠ The schema.prisma header still says "NOTHING CONSUMES THIS YET" —
                           a stale comment.
```

**Live constraints and indexes, verbatim (2026-09-18, Q05a/Q05b).** None of the CHECKs, and not the partial unique index, are expressible in Prisma — they exist only here and in the `schema.prisma` comments. A new status or action value needs a SQL ALTER on its CHECK **first** (§3's status-string rule).

```
trips.chk_trips_status: CHECK ((status = ANY (ARRAY['draft'::text, 'released'::text, 'dispatched'::text, 'cancelled'::text])))
trips.chk_trips_type_code: CHECK (("typeCode" = ANY (ARRAY['L'::text, 'U'::text, 'I'::text, 'C'::text])))
trips.chk_trips_seq_positive: CHECK ((seq >= 1))
trips.chk_trips_vehicle_one_of: CHECK ((NOT (("vehicleId" IS NOT NULL) AND ("adhocVehicleNo" IS NOT NULL))))
trips.chk_trips_dispatched_complete: CHECK (((status <> 'dispatched'::text) OR (("dispatchedAt" IS NOT NULL) AND ("dispatchedById" IS NOT NULL))))
trips.chk_trips_cancelled_complete: CHECK (((status <> 'cancelled'::text) OR (("cancelledAt" IS NOT NULL) AND ("cancelledById" IS NOT NULL))))
trips.chk_trips_diesel_amount_nonneg: CHECK ((("dieselAmount" IS NULL) OR ("dieselAmount" >= (0)::numeric)))   ← v27.54, live text as reported 2026-10-04 (not part of the 2026-09-18 read)
trips.chk_trips_number_shape: CHECK (
CASE
    WHEN (status = 'cancelled'::text) THEN ("tripNumber" ~ (((((('^'::text || "typeCode") || '-'::text) || to_char(("tripDate")::timestamp with time zone, 'YYMMDD'::text)) || '-'::text) || lpad((seq)::text, GREATEST(2, length((seq)::text)), '0'::text)) || '-C([2-9]|[1-9][0-9]+)?$'::text))
    ELSE ("tripNumber" = (((("typeCode" || '-'::text) || to_char(("tripDate")::timestamp with time zone, 'YYMMDD'::text)) || '-'::text) || lpad((seq)::text, GREATEST(2, length((seq)::text)), '0'::text)))
END)
trips.trips_tripNumber_key: UNIQUE ("tripNumber")
trips.trips_createdById_fkey: FOREIGN KEY ("createdById") REFERENCES users(id)
trips.trips_releasedById_fkey: FOREIGN KEY ("releasedById") REFERENCES users(id) ON DELETE SET NULL
trips.trips_dispatchedById_fkey: FOREIGN KEY ("dispatchedById") REFERENCES users(id) ON DELETE SET NULL
trips.trips_cancelledById_fkey: FOREIGN KEY ("cancelledById") REFERENCES users(id) ON DELETE SET NULL
trips.trips_shownById_fkey: FOREIGN KEY ("shownById") REFERENCES users(id) ON DELETE SET NULL
trips.trips_sentToBillingById_fkey: FOREIGN KEY ("sentToBillingById") REFERENCES users(id) ON DELETE SET NULL
trips.trips_billingCopiedById_fkey: FOREIGN KEY ("billingCopiedById") REFERENCES users(id) ON DELETE SET NULL
trips.trips_deliveryTypeId_fkey: FOREIGN KEY ("deliveryTypeId") REFERENCES delivery_type_master(id)
trips.trips_dispatchWindowId_fkey: FOREIGN KEY ("dispatchWindowId") REFERENCES dispatch_slot_master(id)
trips.trips_transporterId_fkey: FOREIGN KEY ("transporterId") REFERENCES transporter_master(id)
trips.trips_vehicleId_fkey: FOREIGN KEY ("vehicleId") REFERENCES vehicle_master(id)
CREATE UNIQUE INDEX trips_date_type_seq_live_key ON public.trips USING btree ("tripDate", "typeCode", seq) WHERE (status <> 'cancelled'::text)
CREATE INDEX trips_date_idx ON public.trips USING btree ("tripDate" DESC)
CREATE INDEX trips_status_idx ON public.trips USING btree (status)
CREATE INDEX trips_vehicle_idx ON public.trips USING btree ("vehicleId")

trip_drops.chk_trip_drops_key: CHECK (("dropKey" =
CASE
    WHEN ("shipToText" IS NOT NULL) THEN ('t:'::text || "shipToText")
    WHEN ("customerId" IS NOT NULL) THEN ('c:'::text || ("customerId")::text)
    ELSE ('s:'::text || "shipToCode")
END))   ← REWRITTEN v27.73, live text read 2026-10-19 (the t: branch is new)
trip_drops.chk_trip_drops_ship_to_text: CHECK ((("shipToText" IS NULL) OR ("shipToText" ~ '\S'::text)))   ← v27.73
trip_drops.chk_trip_drops_seq_positive: CHECK (("dropSeq" >= 1))
trip_drops.trip_drops_tripId_fkey: FOREIGN KEY ("tripId") REFERENCES trips(id) ON DELETE CASCADE
trip_drops.trip_drops_customerId_fkey: FOREIGN KEY ("customerId") REFERENCES delivery_point_master(id)
trip_drops.trip_drops_trip_key_key: UNIQUE ("tripId", "dropKey")
trip_drops.trip_drops_trip_seq_key: UNIQUE ("tripId", "dropSeq")
CREATE INDEX trip_drops_trip_idx ON public.trip_drops USING btree ("tripId")
CREATE INDEX trip_drops_customer_idx ON public.trip_drops USING btree ("customerId")

trip_activity.chk_trip_activity_action: CHECK ((action = ANY (ARRAY['created'::text, 'bills_added'::text, 'bills_removed'::text, 'vehicle_changed'::text, 'details_changed'::text, 'cancelled'::text, 'released'::text, 'dispatched'::text, 'renamed'::text, 'shown'::text, 'taken_back'::text, 'sent_to_billing'::text, 'taken_back_from_billing'::text, 'invoices_copied'::text])))
trip_activity.trip_activity_trip_fkey: FOREIGN KEY ("tripId") REFERENCES trips(id) ON DELETE RESTRICT
trip_activity.trip_activity_actor_fkey: FOREIGN KEY ("actorId") REFERENCES users(id)
CREATE INDEX trip_activity_trip_idx ON public.trip_activity USING btree ("tripId", "createdAt")
CREATE INDEX trip_activity_created_idx ON public.trip_activity USING btree ("createdAt" DESC)
```

⚠ **The `chk_trip_activity_action` line above is the 2026-09-18 read.** It has since been widened four times: v27.53 → 16 values (+ `redelivery_added`, `redelivery_removed`), v27.56 → 18 (+ `bills_copied`, `billing_done`), v27.75 → 20 (+ `ship_to_changed`, `stops_refreshed`) and v27.84 → **22** (+ `ack_items_added`, `ack_items_removed`; live text in the v27.84 chain entry). The v27.56 constraints on `trip_bill_copies` and `trips_billingdonebyid_fkey` are in the §7 chain entry.

**Four things that will bite:**
- 🔴 **`trips_date_type_seq_live_key` is PARTIAL** (`WHERE status <> 'cancelled'`), so a cancelled trip gives its seq back. `schema.prisma` deliberately carries **no** `@@unique` for it — modelling one would describe a full unique that does not exist (same class as `orders_billing_pending_idx`, §7).
- 🔴 **No `loading` status.** It was dropped from `chk_trips_status` in v27.31; it comes back only by ALTER, never by code assuming it.
- ⚠ **Not in the live read, taken from `schema.prisma` instead:** `orders_tripDropId_fkey` (ON DELETE SET NULL) and `orders_tripDropId_idx`; `app_settings_settingKey_key` and `app_settings_updatedById_fkey`; the `OrderPickVisibleBy` / `OrderLoadedBy` FK names on `orders`.
- ⚠ **`orders.pickVisibleAt/ById` and `orders.loadedAt/ById` are present, deliberately unused** (§7.3). Nothing reads or writes them; do not wire a feature to them without an owner decision.

### 7.17 Route clubs (v27.36)

**CORE owns the schema facts only.** What a club does on screen — the route cards, the order, the reach, the tab rules → **`CLAUDE_FLOOR.md §2.1`**. Created by `sql/2026-09-19-route-clubs.sql`, seeded by `sql/2026-09-19-route-clubs-local.sql` (one `DO` block, route and delivery-type ids looked up BY NAME, all-or-nothing). Only reader: `getRouteClubs()`, `lib/floor/route-clubs.ts`.

```
route_clubs                A set of routes that share one truck on a light day. 5 columns.
                           id SERIAL, deliveryTypeId FK → delivery_type_master (RESTRICT),
                           name (the card heading, e.g. "Adajan + Olpad"), sortOrder (the
                           card's place for its type, ≥ 1), createdAt timestamptz(6) DEFAULT now().
                           UNIQUE (id, deliveryTypeId)      — the TARGET of the members' composite
                                                              FK; looks redundant beside the PK and
                                                              is load-bearing. Never drop it.
                           UNIQUE (deliveryTypeId, name)
                           UNIQUE (deliveryTypeId, sortOrder)

route_club_members         One route in a club. 5 columns.
                           id SERIAL, clubId, deliveryTypeId (a COPY of the club's type),
                           routeId FK → route_master (RESTRICT), sortOrder (1 = main, 2 = sub, …).
                           FK (clubId, deliveryTypeId) → route_clubs (id, deliveryTypeId)
                              ON DELETE CASCADE             — a member is part of its club, and
                                                              the copied type can never disagree
                                                              with the club's.
                           UNIQUE (deliveryTypeId, routeId) — THE RULE: a route is in at most ONE
                                                              club PER DELIVERY TYPE.
                           UNIQUE (clubId, sortOrder)
```

Live 2026-09-19: three Local clubs (ids 1–3) with six members — Adajan (9) + Olpad (24), Ghod Dod (6) + Udhana (7), Varachha (8) + Kamrej (19).

**Three things to know:**
- 🔴 **A club belongs to a delivery type because a route does not have one.** A route's type lives on `area_master`, and six routes have areas in both Local and Upcountry — so the same route may sit in one Local club and a different Upcountry club. That is why the type is on the club, and COPIED onto each member: a unique can only see its own table's columns.
- ⚠ **Membership is not checked against areas, on purpose.** Kamrej has no Local area and sits in a Local club (owner, 2026-09-19); Floor draws its bills from its other tab (`reachFrom`, `CLAUDE_FLOOR.md §2.1`).
- ✅ **Adding a club, or a route to one, is a SQL insert — no code, no deploy.** Insert the club into `route_clubs` (its type and `sortOrder`), then its routes into `route_club_members` with the SAME `deliveryTypeId`; the composite FK rejects a mismatch. It shows on the next board load. Prisma: `route_clubs` / `route_club_members` hand-mirrored in `schema.prisma` with explicit `map:` names; `delivery_type_master.routeClubs` and `route_master.clubMemberships` back-relations are single FKs, so unnamed.

### 7.18 Load plan config (v27.37)

**CORE owns the schema facts only.** What the rules do — the Upcountry Load plan view, the packing algorithm, Make trip → **`CLAUDE_FLOOR.md §2.2`**. Created and seeded by `sql/2026-09-19-load-plan-config.sql` (one `DO` block, route and delivery-type ids looked up BY NAME, all-or-nothing). Only reader: `getLoadPlanPayload()`, `lib/floor/load-plan-config.ts`; validator: `parseLoadPlanConfig`, `lib/trips/load-plan.ts`.

```
load_plan_config           The Load plan's rules, ONE ROW PER DELIVERY TYPE. 3 columns.
                           deliveryTypeId integer PK + FK → delivery_type_master (RESTRICT),
                           config jsonb NOT NULL (CHECK: a JSON object),
                           updatedAt timestamptz(6) DEFAULT now() — plain @default(now()), NOT
                           @updatedAt: the table is written by SQL only.
config                     { "smallMaxKg": 2000, "bigMaxKg": 3000,
                             "mainRouteIds": [routeId, …],
                             "partners": [ { "routeId": n, "joins": [routeId, … in priority order],
                                             "pick": "most_space" | "in_order" } ] }
                           ROUTE IDS, never names. Seeded for Upcountry: main Navsari 11, Vapi 12,
                           Bharuch 17; partners Chikhli 21 → [12, 11] most_space · Vansda 13 →
                           [11, 12] · Bardoli 14 → [11] · Kamrej 19 → [17] (ids as of 2026-09-19).
```

- ✅ **Changing a rule is an UPDATE of this row — no code, no deploy.** A new delivery type gets a row of its own; the view appears for a tab only where code offers it (`LOAD_PLAN_SCOPES`, Upcountry today).
- ⚠ **A bad row is not an error.** `parseLoadPlanConfig` rejects anything malformed (a non-integer kg, small > big, an unknown `pick`) and the view reads "Load plan not set up"; the reader also survives the table not existing. Nothing in the database checks the jsonb's inside — only that it is an object.
- Prisma: `load_plan_config` hand-mirrored with an explicit `map:` on the FK; `delivery_type_master.loadPlanConfig` is the optional one-to-one back-relation (single FK, unnamed).
- **v27.38 added keys to the Upcountry row** (all earlier keys kept): `routeSides` {routeId: "South" | "North" | "Surat" | "Direct"}, `vehicles` {ace, big, gc: maxKg, overKg, idealStops, maxStops, dailyCount, nearOnly, priority}, `maxPlacesPerTruck`, `pairMinTimes`, `bulkKg`, `truckPenaltyRs`, `holdSmallUnlessOverdue`, `newArea`. The current engine (`parseLoadPlanConfig`) reads only the original four and ignores the rest — checked 2026-09-21: a config carrying the new keys parses to the identical result. They are for the v2 engine (§7.19).

### 7.19 Load plan v2 — area rates and area pairs (v27.38)

Created and filled by `sql/2026-09-21-load-plan-v2.sql`, which is **generated** from the three CSVs in `docs/data/load-plan/` (`load_plan_area_rates.csv` 269 rows, `load_plan_area_pairs.csv` 1,317 rows, `load_plan_route_sides.csv` 17 rows) — regenerate it from the CSVs rather than hand-edit it. 🔴 **The SQL file and the rates CSV are deliberately NOT in git** — both carry rates, and the GitHub repo is public. They live only on the owner's machine and are `.gitignore`d (both exact paths, plus `docs/data/load-plan/*rates*` so no future rates file can be committed by accident). The pairs and sides CSVs ARE committed — they hold no rupee figure. A CSV row naming an area not in `area_master` is SKIPPED and listed by the file's check. **Nothing reads either table yet** (grep, 2026-09-21: the SQL file is the only hit); the v2 engine step adds the Prisma models and the reader.

```
load_plan_area_rate        What a trip to an area costs, per vehicle. ONE ROW PER AREA. 11 columns.
                           areaId integer PK + FK → area_master (ON DELETE CASCADE — part of its area),
                           ratePlaceKey text NOT NULL (the rate card's place, e.g. "TITHAL"),
                           gcRate / aceRate / bigRate integer NULL (whole rupees; NULL = no rate),
                           gcExtra / aceExtra / bigExtra integer NULL,
                           gcAllowed boolean NOT NULL DEFAULT false (may a GC go there),
                           source text NOT NULL — CHECK chk_load_plan_area_rate_source:
                             'rate_card' | 'route_estimate' | 'no_rate',
                           updatedAt timestamptz(6) DEFAULT now().

load_plan_area_pair        Two areas that have shared a truck, and how often. 3 columns.
                           areaIdA, areaIdB integer — both FK → area_master (ON DELETE CASCADE),
                           PRIMARY KEY (areaIdA, areaIdB), CHECK chk_load_plan_area_pair_order
                           (areaIdA < areaIdB — one row per pair, one order),
                           timesTogether integer NOT NULL (CHECK ≥ 0).
                           Index load_plan_area_pair_b_idx (areaIdB) for the other half of
                           "pairs of area X". The engine counts a pair only at
                           timesTogether ≥ config.pairMinTimes (2).
```

- 🔴 **RATES ARE INTERNAL AND MUST NEVER REACH THE BROWSER.** No API route, server action, page, component prop or client payload may return or carry any rate or cost field — `gcRate`, `aceRate`, `bigRate`, `gcExtra`, `aceExtra`, `bigExtra`, `ratePlaceKey`, `truckPenaltyRs`, or anything computed from them (a truck's cost, a saving, a rupee figure). Rates are read and used **only on the server**; what leaves the server is the plan (which bills on which truck, the vehicle, the reason in words), never a rupee amount. ✅ **Safe today:** `GET /api/floor/board` carries `loadPlan.configs`, but `getLoadPlanPayload` (`lib/floor/load-plan-config.ts`) sends only what `parseLoadPlanConfig` returns — the four original keys — so `truckPenaltyRs` and the other new keys never leave the server (checked 2026-09-21). ⚠ **Keep it that way:** when the v2 engine parses more keys, the payload must be an explicit browser-safe subset, never the whole row.
- ✅ **A new area with no rate row** (`config.newArea`): it uses its route's **typical rate** (`"rate": "route_typical"`), **GC is not allowed** there (`"gcAllowed": false`), and it **may pair with any area on the same route** (`"pairs": "same_route"`). The v2 engine applies this; nothing does yet. On 2026-09-21 every one of the 176 live Upcountry areas has a rate row.
- ⚠ **Two FKs from `load_plan_area_pair` to `area_master`.** When the Prisma model is added, BOTH relations must be named on both sides (the §7.3 ambiguity rule) — an unnamed pair is a hard generate error.


### 7.20 Stock audit (v27.83)

**CORE owns the schema facts only** — the screens, routes and rules land with the build (and then `CLAUDE_STOCK_AUDIT.md`). A physical stock count of the Surat depot, **phase 1: no book stock, no variance anywhere**; phase 2 adds its own table keyed `(auditId, material)` and changes nothing here. Created by `sql/2026-11-02-v27.78-stock-audit.sql` (three tables), simplified by `sql/2026-11-03-v27.79-stock-audit-simplify.sql` (counter list dropped, one `qty`, one open audit) and extended by `sql/2026-11-04-v27.80-stock-audit-line-client-id.sql` (offline queue) and by v27.82 (2026-12-02, the five label fields — condition, mfg, expiry) and v27.83 (2026-12-03, `batchCode`). Hand-mirrored into `prisma/schema.prisma` as `StockAudit` / `StockAuditLine` with `@@map` (the `TripShareLog` precedent) — camelCase columns, no `@map`. **No `live_changes` trigger on either** (§13, the second exception after `freight_*`). Live shape below read by read-only SELECT on 2026-11-04.

```
stock_audits               One row per count. 9 columns · 9 constraints · 5 indexes:
                           id           Int      PK autoincrement (serial)
                           seq          Int      UNIQUE stock_audits_seq_key
                           auditNumber  String   UNIQUE stock_audits_auditNumber_key — SA-0001 …
                           status       String   DEFAULT 'open' — 'open' | 'closed', NEVER reopened
                           createdById  Int      FK → users ON DELETE RESTRICT   ("StockAuditCreatedBy")
                           createdAt    DateTime DEFAULT now() @db.Timestamptz(6)
                           closedAt     DateTime? @db.Timestamptz(6)
                           closedById   Int?     FK → users ON DELETE SET NULL  ("StockAuditClosedBy")
                           updatedAt    DateTime DEFAULT now() + Prisma @updatedAt (no DB trigger)
                           INDEX stock_audits_status_createdAt_idx (status, createdAt DESC)
                           UNIQUE INDEX stock_audits_one_open_key (status) WHERE (status = 'open'::text)
                                 ← PARTIAL (v27.79) — at most ONE open audit; NOT modelled in Prisma (cannot be)
                           CHECKs (live text):
                             chk_stock_audits_seq           CHECK ((seq > 0))
                             chk_stock_audits_number_shape  CHECK (("auditNumber" = ('SA-'::text || lpad((seq)::text, GREATEST(4, length((seq)::text)), '0'::text))))
                             chk_stock_audits_status        CHECK ((status = ANY (ARRAY['open'::text, 'closed'::text])))
                             chk_stock_audits_closed_shape  CHECK (((status = 'closed'::text) = ("closedAt" IS NOT NULL)))

stock_audit_lines          One counted spot — ONE number (v27.79). 20 columns · 16 constraints · 6 indexes (v27.83):
                           id             Int      PK autoincrement
                           auditId        Int      FK → stock_audits ON DELETE RESTRICT (unnamed)
                           material       String   the SAP code AS TYPED, trimmed + upper-cased —
                                                   NO FK to sku_master_v2, never a catalog id (§13)
                           inCatalog      Boolean  NOT NULL — false = a code not in sku_master_v2
                           skuDescription String?  snapshot at entry; required when inCatalog
                           skuPack        String?  snapshot, formatPack(packCode, unit)
                           qty            Int      pieces, ALWAYS (v27.79: was "totalPcs") — > 0
                           clientId       String?  uuid (v27.80) — the phone's per-entry id;
                                                   UNIQUE stock_audit_lines_clientId_key; NULL on old rows
                           countedAt      DateTime? timestamptz(6) (v27.80) — the phone's clock at
                                                   Submit, display only, no CHECK; NULL on old rows
                           condition      String?  (v27.82) 'sound' | 'leaky' | 'damaged' — ONE per entry;
                                                   mixed stock = separate entries. NULL on every pre-v27.82 row
                           mfgMonth       Int?     smallint (v27.82) 1…12  ┐ pair: NULL together (chk_sal_mfg_pair);
                           mfgYear        Int?     smallint (v27.82) 2000…2100 ┘ app also refuses a month after the current IST month
                           expiryMonth    Int?     smallint (v27.82) 1…12  ┐ pair: NULL together (chk_sal_expiry_pair);
                           expiryYear     Int?     smallint (v27.82) 2000…2100 ┘ TYPED, never derived from mfg
                           batchCode      String?  text (v27.83) — typed, trimmed + UPPER-cased, blank → NULL, 1…30 chars (chk_sal_batch_code); POST absent → NULL, PATCH absent → kept
                           countedById    Int      FK → users ON DELETE RESTRICT    ("StockAuditLineCountedBy")
                           isRemoved      Boolean  DEFAULT false — soft delete by the line's own counter
                           removedAt      DateTime? @db.Timestamptz(6)
                           createdAt      DateTime DEFAULT now() @db.Timestamptz(6) — server arrival time
                           updatedAt      DateTime DEFAULT now() + Prisma @updatedAt (no DB trigger)
                           INDEX stock_audit_lines_auditId_material_idx (auditId, material)
                           INDEX stock_audit_lines_live_auditId_material_idx (auditId, material)
                                 WHERE NOT "isRemoved"   ← PARTIAL — NOT modelled in Prisma (cannot be)
                           INDEX stock_audit_lines_auditId_countedById_createdAt_idx (auditId, countedById, createdAt DESC)
                           INDEX stock_audit_lines_auditId_updatedAt_idx (auditId, updatedAt DESC)
                           UNIQUE stock_audit_lines_clientId_key UNIQUE ("clientId")   ← v27.80 (constraint + its index)
                           CHECKs (live text):
                             chk_stock_audit_lines_material  CHECK (((material <> ''::text) AND (material = upper(btrim(material)))))
                             chk_stock_audit_lines_catalog   CHECK (((NOT "inCatalog") OR (("skuDescription" IS NOT NULL) AND (btrim("skuDescription") <> ''::text))))
                             chk_stock_audit_lines_qty       CHECK ((qty > 0))
                             chk_stock_audit_lines_removed   CHECK (("isRemoved" = ("removedAt" IS NOT NULL)))
                             chk_sal_condition     CHECK (((condition IS NULL) OR (condition = ANY (ARRAY['sound'::text, 'leaky'::text, 'damaged'::text]))))
                             chk_sal_mfg_month     CHECK ((("mfgMonth" IS NULL) OR (("mfgMonth" >= 1) AND ("mfgMonth" <= 12))))
                             chk_sal_mfg_year      CHECK ((("mfgYear" IS NULL) OR (("mfgYear" >= 2000) AND ("mfgYear" <= 2100))))
                             chk_sal_mfg_pair      CHECK ((("mfgMonth" IS NULL) = ("mfgYear" IS NULL)))
                             chk_sal_expiry_month  CHECK ((("expiryMonth" IS NULL) OR (("expiryMonth" >= 1) AND ("expiryMonth" <= 12))))
                             chk_sal_expiry_year   CHECK ((("expiryYear" IS NULL) OR (("expiryYear" >= 2000) AND ("expiryYear" <= 2100))))
                             chk_sal_expiry_pair   CHECK ((("expiryMonth" IS NULL) = ("expiryYear" IS NULL)))   ← the seven v27.82 CHECKs
                             chk_sal_batch_code    CHECK ((("batchCode" IS NULL) OR ((length("batchCode") >= 1) AND (length("batchCode") <= 30))))   ← v27.83

stock_audit_counters       DROPPED by v27.79 (open counting — no counter list). Do not recreate.
```

**Things that will bite:**

- 🔴 **`material` is the key, and there is NO FK to the catalog.** Never store a `sku_master` / `sku_master_v2` row id here — the two tables give the same code different ids (§13, the id-space landmine). `inCatalog = false` lines (a code the catalog does not hold) are legal by design (Smart Flow, 2026-11-02).
- 🔴 **Every read filters `isRemoved: false`** — totals, SKU summary, ledger, progress, export, counts. Lines are never hard-deleted. The partial index exists for exactly those reads.
- 🔴 **`clientId` is the double-save guard — keep it on every phone-side create.** The phone saves a count locally first and may send it more than once (a reply lost on weak signal). `POST /api/stock-count/audits/[id]/lines` looks the id up **before** the audit-open check: MY line in THIS audit → 200 `{ line, replayed: true }` (even if the audit has closed, even if the line was removed since); someone else's / another audit's → 409 `CLIENT_ID_CONFLICT`; a P2002 on the UNIQUE (two sends racing) is answered as the replay. Rules in `lib/stock-audit/replay.ts` (pure, tested).
- 🔴 **The five label fields (v27.82) — server accepts them absent so pre-deploy queued entries still save.** `lib/stock-audit/line-fields.ts` (pure, tested in `line-fields.test.ts`) mirrors the seven `chk_sal_*` CHECKs plus two rules the DB cannot hold: mfg may not be after the current **IST** month, and when the row ends up with both, **expiry must be later than mfg** (strictly; on PATCH the side the body omits is the STORED one). A month always travels with its year (half a pair → 400 INVALID, on edit too). **POST:** a key absent → NULL. **PATCH:** a key ABSENT keeps the stored value, a key present as `null` clears it — so an edit that sends only `qty` never touches them. The phone requires a condition on new entries (default `sound`); the server deliberately does not. Expiry is TYPED — no +24-month helper (the `mrn_line_batches.bestBefore*` note in `prisma/schema.prisma`). Summary, ledger totals and XLS do NOT split by them yet.
- **`countedAt` is the phone's clock, `createdAt` the server's.** An entry counted at 9:05 offline can arrive at 9:40. The desk ledger shows `countedAt ?? createdAt`; nothing else trusts `countedAt` (no CHECK, no ordering, no filter). The route stores it only when it is an ISO date-time WITH an offset (§3, the `Date.parse` landmine) — else NULL.
- **Four FKs reach `users` across the two tables** — all NAMED on the Prisma side (the Mrn* convention: actor links named, structural parent links not).
- **`chk_stock_audit_lines_qty` is mirrored in `lib/stock-audit/calc.ts` `validateQty`** (pure, imported by the phone; tests in `calc.test.ts`). The routes validate again and never trust the client. The column is int4, so the app also refuses any qty above 2,147,483,647 — the CHECK alone would pass it and the INSERT would overflow.
- **One open audit** — `stock_audits_one_open_key` is the backstop; the desk route checks first (409 `AUDIT_ALREADY_OPEN`) and maps the index's P2002 to the same 409. Its name holds neither "seq" nor "auditNumber", so `isAuditNumberCollision` never mistakes it for a number clash.
- **Numbering** — `lib/stock-audit/number.ts`: `MAX(seq) + 1` over ALL rows, never reused, never reset; UNIQUE on `seq` and `auditNumber` is the backstop; retry ONCE on P2002 (the trips pattern). `greatest(4, …)` because Postgres `lpad` truncates (the trips CHECK reason).
- **Status vocabulary** — `lib/stock-audit/status.ts`; never retype `'open'` (§3). `'closed'` is terminal: nothing writes it back to `'open'`.
- **`updatedAt` on both tables is `NOT NULL DEFAULT now()` with no trigger** — Prisma's `@updatedAt` stamps every UPDATE (a soft delete included, which is what moves the desk marker). A hand SQL UPDATE must set it.

---

## 8. Key business rules (cross-cutting)

- **Volume unit:** Always litres. Never cubic metres.
- **Customer types:** Bill To = dealer (always in master). Ship To = site (may be new).
- **Cross billing ≠ ship-to override.** Cross billing is informational; ship-to is different delivery address.
- **Dispatch Hold:** Punch order but don't dispatch. Billing blocks: cannot punch at all.
- **OD/CI detection:** word-boundary regex `\bOD\b`, `\bCI\b`. `.includes()` false-positives on "Plywood".
- **Tinting eligibility:** SMU-gated. Only "Decorative Projects" or "Retail Offtake" get tinted.
- **Stainer vs tinter by pack:** 50/100/200ML = universal stainer. 1L = machine tinter / Acotone.
- **Warehouse zone sort:** putty (deepest) → oil → wood → water → stainer (nearest dispatch). Pack size ASC.
- **Challan eligibility:** SMU = "Retail Offtake" or "Decorative Projects". Auto-created at import.
- **UTC→IST for mail order timestamps:** `AssumeUniversal` + `ConvertTimeFromUtc`. Never `.ToUniversalTime()`.
- **Keyword length sorting is critical** — shorter generic keywords override longer specific ones without DESC sort.
- **Bill To = dealer / Ship To = site** terminology applies on challans and mail orders.
- **Order recipient:** `/po` + `/place-order` send orders to **`surat.depot@akzonobel.com`** (AkzoNobel inbox auto-forwards to `surat.order@outlook.com`, the parser inbox — so the parser `OutlookAccount` config is unchanged). The public `/order` page sent to `surat.order@outlook.com` **directly** until it retired 2026-07-27 — which is why the parser inbox is that address and stays that way. (`CLAUDE_PLACE_ORDER.md §11`.)
- **Mobile external-scheme handoff:** on mobile, a synchronous `history.go()` in the same tick as a `mailto:` (or any external navigation) cancels the handoff — fire the external navigation first, defer any history reset via `setTimeout(…, 0)` (`CLAUDE_PLACE_ORDER.md §25`).

---

## 9. Slot assignment

Time-based thresholds, IST.

| Time (IST) | Slot |
|---|---|
| < 10:30 | Morning (id=1) |
| < 12:30 | Afternoon (id=2) |
| < 15:30 | Evening (id=3) |
| ≥ 15:30 (or null) | Night (id=4) |

**Non-tint orders:** slot assigned at import via `resolveSlot()` on `orderDateTime`.

**Tint orders (`orderType === "tint"`):** `slotId = null` at import. Slot assigned at tinting completion based on IST time. Splits: parent slot set when last split completes.

**`arrivalSlotId` (2026-06-29 — added v27.7 column, behaviour completed this consolidation):** stamped at import for ALL orders — tint and non-tint alike — via `resolveArrivalSlotId(emailDateTime)` (the 5-slot ruler in `lib/slots/slot-ruler.ts`: Morning/Afternoon/Evening/Late Evening/Night, distinct from the 4-slot table above). `slotId` stays null for tint until completion, unaffected by this. Full detail + landmines (manual-SAP no-time-column → Morning default, JSON auto-import re-stamp fix): `CLAUDE_IMPORT.md §12`.

**Slot cascade and day-boundary reset — GONE from the live tree (2026-07-28).** `lib/slot-cascade.ts` and `lib/day-boundary.ts` no longer exist under `lib/`. They were archived with the Planning board (commit `639f8139`) to **`archive/2026-07-planning-board/lib/`**, because their last two importers went with it: `app/api/planning/board/route.ts` (step 7) and `app/api/warehouse/board/route.ts` (step 6). Their calls had been commented out — headed `// DISABLED: slot cascade removed — slots are fixed by obdEmailTime` — long before that, so **they had not run in production for a considerable time**; archiving them changed no behaviour. **If either is ever restored, it must skip tint orders.**

⚠ **This entry has been wrong twice — check the tree before rewriting it.** Originally "exist but are not called" (correct) → 2026-07-27 `f6ace5b8` flipped it to "they ARE called" after reading only the `import` lines (**wrong** — an import is not a call) → 2026-07-27 `a078289f` restored the truth → 2026-07-28 `639f8139` archived both files. Full landmine entry: §13.

**`applyMailOrderEnrichment()`:** On SAP import, checks `mo_orders` for matching `soNumber`. If found, applies `dispatchStatus`, `priorityLevel`, `remarks`, overrides, and sets `orderDateTime` from `mo_orders.receivedAt`. Skips slot recalc for tint orders. One soNumber can map to many OBDs (`updateMany`). Bills that no mail order matched are then released by `applyNoMailOrderFallback` (non-tint, `dispatchStatus` NULL → `pending_picking` + engine slot) — owner `CLAUDE_IMPORT.md §2.1`.

---

## 10. Universal header system

Component: `components/universal-header.tsx`. Used by every board except the two named, hand-rolled exceptions in `CLAUDE_UI.md §6` (`/floor`, `/freight-trips`).

**Row 1 (52px sticky, z-30):** Title (ReactNode) · Stats (11px gray-400) · Clock IST HH:MM · ⌨ Shortcuts · Download · Search (180→260px).

**Row 2 (40px sticky top-[52px], z-30):** Segmented control + leftExtra · rightExtra · Filter ▾ · Date stepper (calendar popover).

**Color rule:** ONE teal element = active slot segment. Everything else gray. *Per-screen exemption:* Sampling Library uses teal on multiple elements intentionally (`CLAUDE_UI.md §22`).

**Slot segments:** the depot-wide 4-segment rule (`slot_master`-driven, filter out Next Day Morning, no "All" button) was written for the Support / Planning / Warehouse boards — **all three retired 2026-07-27/28, so no board renders it today.** The rule is kept because `slot_master` itself is live: it is still read by the admin Slots and Slot-Rules screens, the operations summary, Tint Manager's order list, and `lib/slots/slot-ruler.ts` (which stamps `arrivalSlotId` at import). ⚠ Not to be confused with `dispatch_slot_master`, the separate dispatch-window table Floor and Picking use. **Mail Orders is a separate system** (computed at render from `receivedAt`, hardcoded names in `lib/mail-orders/utils.ts`, cutoffs in `system_config`) and shows **5** since 2026-06-18 (added "Late Evening"; `CLAUDE_MAIL_ORDERS.md §9.1`). The two slot systems never share numbers.

Per-board wiring summary in `CLAUDE_UI.md §6`.

---

## 11. Sidebar behaviour

- Default state: collapsed (72px, icons only)
- Hover expands to 220px as **overlay** (page never shifts)
- Mouse leave collapses after 150ms delay
- No click toggle. No localStorage persistence. Always starts collapsed.
- API: `useRoleSidebar()` returns `{ isExpanded, expand, collapse }`.
- Main content locked at `marginLeft: 72px` / `maxWidth: calc(100vw - 72px)`.

Files: `components/shared/role-sidebar-provider.tsx`, `role-sidebar.tsx`, `role-layout-client.tsx`.

`/place-order` uses the same sidebar. `/attendance` uses no sidebar (full-screen PWA layout). `/po` uses no sidebar (public mobile).

**What fills an operational sidebar changed on 2026-09-04, but only its SOURCE.** `buildNavItems()` still filters on `allPerms[pageKey]?.canView`; what moved is where `allPerms` comes from — `user_page_access` by user id rather than `role_permissions` by slug (§5). Two things about that are worth knowing before touching nav code:

- **`MobileShell`'s Home button is still `navItems[0].href`** — the first entry of `PAGE_NAV_MAP` that this person may VIEW. The rule is unchanged; the input is now per-person, so it must be re-derived **per user** rather than per role. The position warnings on the `mrn` and `ci` entries in `lib/permissions.ts` still stand and now bind 39 people, not 13 roles.
- **The admin sidebar is separate and now gates on superuser.** `components/admin/admin-sidebar.tsx` (`NAV_SECTIONS`) is not fed by `buildNavItems()`. Its keyless items show to a superuser only; the **Access** item (People → Access, → `/admin/access`) is one of them.

**Mobile shell (2026-07-05/06):** `role-layout-client.tsx` now also mounts a shared mobile app shell (`components/shared/mobile-shell.tsx`) globally as a sibling to `<RoleSidebar>` — a fixed, mobile-only (`block md:hidden`) Home/Menu/You bottom bar. Every page that wraps itself in `role-layout-client.tsx` inherits it automatically, no per-page work. Desktop sidebar untouched. Pages with their own layout that bypasses this wrapper (Attendance, `/po`) don't get it — **verified in code 2026-07-27**: `app/po/` does not use `role-layout-client.tsx`, so `/po` builds its own Home/Drafts/Sent bar inline. Full spec: `CLAUDE_UI.md §59`.

---

## 12. Screens index

Full detail in domain files. Cross-reference only here.

### Admin
`/admin`. Superuser (`users.isSuperuser` OR the `admin` role — §5), plus ops_admin for the attendance dashboard. Customer / SKU / route / area / user / system config / import / attendance dashboard / **removed-orders** (superuser-only restore page) / **Settings → Hide** (`/admin/settings/hide` — Rules / Hidden Orders / Tags tabs; `CLAUDE_UI.md §57`, schema §7.10).

### Admin → Access
**`/admin/access`** (2026-09-04). Superuser only. **The screen that decides what everybody can do** — per-user page permissions, one person at a time: a searchable people rail on the left, and on the right that person's 39 page keys (the `PageKey` union, in the 5 `ACCESS_SECTIONS` groups) × 5 actions as a `CLAUDE_UI.md §27` fixed table, with a dash wherever `isActionAvailable()` says the app never asks that action (§5). Writes `user_page_access` (§7.14); every save writes one `admin_audit_log` row (§7.13). Shows which source is live (`ACCESS_SOURCE`, §5) in a banner, and an amber dot wherever a person's ticks differ from what their job title would grant. → `CLAUDE_UI.md §63`.

### Mail Orders — sidebar label "Billing"
`/mail-orders`, page key `mail_orders` (who holds it: per-user ticks, §5). The Billing desk — rollout flag, tab bar, Picking tab, Print tab, action ticks, marker providers, notes font size → **`CLAUDE_BILLING.md`**; the parser, enrichment and Orders-tab internals → `CLAUDE_MAIL_ORDERS.md`.

### Tint Manager / Operator / Challans / Shades
`/tint/*`. → `CLAUDE_TINT.md`

### Reports
**Popup reports (module Trip)** — the Reports popup (`components/reports/report-catalog.ts`, filtered by `app/api/reports/options`) lists **Trip Detail**, **Freight Report** (2026-10-04), **Trip Detail — Old Format** and **NTS Trips** (2026-10-09), all on `reports_trip_detail` canExport, all .xlsx with the 92-day cap. **Freight Report** = `app/api/reports/freight-report` → `lib/reports/freight-report-data.ts` + `freight-report-workbook.ts`: ONE row per bill (OBD) in the NTS 34-column layout ("Deilvery No" typo kept), for MIS. Kinds, first match wins: **1 CI** (cancelled + a live `ci_returns` row) · **2 PICK DELETED** (cancelled + an active `pick_delete_decisions` row, or the latest cancel log note's reason is "Pick delete" — Billing's own Pick delete logs "Duplicate bill", so the decision row is the reliable signal) · **3 CANCEL** (any other cancelled bill) — 1–3 win even when the bill is still on a trip · **4 FREIGHT** (on an active freight trip) · **5 FLOOR** (on a non-cancelled Floor trip; Hand and courier trips are ordinary) · anything else has no dispatch date and is not listed. isRemoved bills never. Dispatch date/time (the period filters on it, IST): Freight `freight_trips.manualDispatchAt`, null → `tripDate` with no time; Floor `trips.manualDispatchAt`, null → `tripDate` + the slot's `windowTime` (the Old Format's fallback); CI → `ci_returns.submittedAt`; PICK DELETED → `decidedAt`, else the cancel log; CANCEL → the latest `toStage='cancelled'` log. The delivery-type filter is per BILL; Total LT / KG / Dealer are whole-trip. Per-bill facts shared with Trip Detail live in `lib/reports/bill-facts.ts`.

**NTS Trips** (2026-10-09) = `app/api/reports/nts-trips` → `lib/reports/nts-trips-data.ts` + `nts-trips-workbook.ts`, file `NTSTrips-{from}-to-{to}.xlsx`: ONE row per **Floor trip** (`trips` only — never freight, never `trip_report`) with `transporterId = 4` (Nagadhiraj — the only `transporter_master` row of that name, verified 2026-10-09; `NTS_TRANSPORTER_ID`), status not cancelled, **zero-bill trips and typed plates ("HAND", "CI", "TESTTRIP") included** (owner). Smart Flow's Tempo Report layout: headers on row 1, data from row 2 (the Tempo Report's 9 empty top rows dropped, owner 2026-10-09), **16 columns**: Trip No · Month · Total Dealer · Dispatch Date · Dispatch Time · Place · Ltr · Total KG · Vehicle No. · Driver Name · Vehicle Model · Delivery Type · L / U · Remarks · Diesel Amt · Trip Note (the last three are the owner's additions to the Tempo layout); Month / Dispatch Date / Dispatch Time are REAL Excel dates/times (`mmm-yy`, `dd/mm/yyyy`, `hh:mm`) from `trips.createdAt` in IST — **not** `manualDispatchAt` (owner). The period filters on that created date; the delivery-type filter is the TRIP's own type. Bills = live (`isRemoved` false, not cancelled), **held bills count**. Place = each bill's area by the Freight Report's rule (`resolveDeliveryArea` order: redirect → site → bill-to), UPPERCASE, distinct, A–Z. Remarks = the name of every CHANGED ship-to on the trip's bills, distinct: a master redirect (`shipToOverrideCustomerId` set and ≠ `customerId` — the area rule's own test) prints that `delivery_point_master.customerName` as stored (dealer or transporter godown); a legacy free-text redirect (`shipToOverride` true, no `shipToOverrideCustomerId`) prints its typed name — no column on `orders` holds that, it is `mo_orders.deliveryRemarks` (same `soNumber`, mail order's own flag true) through `splitDeliveryRemarks` (written by `app/api/mail-orders/ingest/route.ts:337`; the bill's flag-only state by `app/api/import/obd/route.ts:413`). ⚠ Since 2026-09-29 ingest writes `shipToOverride: false` (`:343`) and the billing pencil always writes an id, so no NEW flag-only redirect is created — Remarks fills only for legacy bills. Diesel Amt = `trips.dieselAmount`, whole rupees, 0 when null (a number cell). Trip Note = `trips.note`, the Edit drawer's "Reason / note" (`components/floor/trip-fields.tsx:381`; written at `app/api/floor/trips/route.ts:320` and `app/api/floor/trips/[id]/route.ts:239`), line breaks → space.

`/reports` hub + `/reports/tint-summary`. Gated per report by `REPORT_PAGE_KEYS` (`reports_tint_summary`, `reports_ti_report`): canView on any one opens the hub (`app/reports/page.tsx:42`), and each report shows only to its own key's holders (§5). The old `ti_report` key gates nothing since `6f628b05` (2026-09-17). **Tint Summary** daily MIS report + the former **TI Report** (folded in — old `/tint/manager/ti-report` and `/ti-report` redirect to `/reports?r=ti-report`). API: `GET /api/reports/tint-summary`. → `CLAUDE_TINT.md §11-§12`, `CLAUDE_UI.md §56`.

### Sampling Library
`/tint/sampling-library`. tint_manager, tint_operator (read), admin. → `CLAUDE_SAMPLING_LIBRARY.md`

### Attendance
`/attendance` (end-user PWA), `/admin/attendance` (admin dashboard + ot-pending + settings + ot-audit). → `CLAUDE_ATTENDANCE.md`

### Trip Report
`/trips` (list, per-trip detail), `/trips/[tripNo]/sheet` (A4 print). logistics + 4 named secondary-role users (§5). Read-only NTS trip mirror — standalone, not connected to the OBD pipeline. → `CLAUDE_TRIP_REPORT.md`

### Place Order
`/place-order` (desktop, label "Purchase Order (PO)"). `/po` (public mobile, no login). → `CLAUDE_PLACE_ORDER.md`
`/po2` (public v2 mobile order page), `/po9` (the same app with ship-to off) and `/po-v2-8f4kd2` (a `redirect("/po2")` stub for old bookmarks) → **`CLAUDE_PO2.md`**.

### Orders
`/orders` — a one-line `redirect("/floor")` (`app/orders/page.tsx`). Public only because of the `/order` prefix (below); the redirect then meets `/floor`'s own gate.

### Import
`/admin/import`. → `CLAUDE_IMPORT.md`

### Picking
`/picking`. ONE face at every width — the card board — branching by ROLE: the supervisor board (**Assign / Picking / Done** tabs, renamed from Assign/Check/Done on 2026-07-20) or the picker's own "My Picks". **The DESKTOP queue is RETIRED** (2026-07-28, `archive/2026-07-picking-desktop/`); the width-based split went with it. admin, operations, **floor_supervisor** (view+edit) and **picker** (view only) — grants live-verified 2026-07-28, §5. ⚠ The old "floor_supervisor currently CANNOT open it" caveat is **retired**: resolved when the grants were seeded 2026-07-20, and since 2026-07-28 (`c4323cd4`) this is where both roles **land at login**. Picking is hidden from the DESKTOP sidebar only — the phone Menu sheet keeps it, and no permission changed. → `CLAUDE_PICKING.md`.

### Floor Control
`/floor`, page key `floor` (per-user ticks, §5). **The trip desk** (`components/floor/trip-desk.tsx`, since `bbb9628c`, 2026-09-10): trips on the left rail, bills on the right, with Floor / Tinting / On hold / Cancelled tabs and the detail panel — screen → `CLAUDE_FLOOR.md §2`; trips, the pick gate and Send to billing → `CLAUDE_FLOOR_TRIPS.md`; schema §7.16. The earlier decision rail (undecided bills) stopped rendering 2026-09-10 and was archived 2026-09-13 (`79bcc412`, `archive/2026-09-floor-rail/`, `CLAUDE_FLOOR.md §9c`). Hand-rolled header (UI §6 named exception). Built to consolidate the Support board + the Picking **desktop** board; **both are now retired** — Support 2026-07-27 (`archive/2026-07-support/`, `CLAUDE_FLOOR.md §9`) and the Picking desktop queue 2026-07-28 (`archive/2026-07-picking-desktop/`, `CLAUDE_FLOOR.md §9b`). **`/picking` itself is still live** and keeps its card boards at every width. → `CLAUDE_FLOOR.md`.

### MRN — Material Receipt Note
`/mrn`. Stock coming **IN** off a depot truck. billing_operator, operations, floor_supervisor, admin. **TWO faces on ONE route, branched by ROLE and never by viewport:** the supervisor's phone (To check / Checking / Done → line sheet → END) and billing's desk (date rail → pane → delivery tabs → the XLS and the A4 sheet). Status ladder `open → checking → done → closed`. → `CLAUDE_MRN.md`.

### CI — Goods Return Note (CI Form)
`/ci`. Stock coming **BACK** from a customer — the return counterpart to MRN. billing_operator, operations, floor_supervisor, admin. **TWO faces on ONE route, branched by ROLE and never by viewport:** the floor supervisor's phone (search a bill → Full bill / Part → lines → details → submit) and billing's desk (one rail, pending above closed → Close CI). Status ladder `draft → submitted → closed`; `returned_to_floor` is permitted by the CHECK and written by nothing. Also raised **automatically** from a confirmed picking finding on an invoiced bill (`CLAUDE_PICKING.md §11.7` → `CLAUDE_CI.md §9`), and exports billing's 17-column register as .xlsx. → `CLAUDE_CI.md`.

**`/ci` is in the sidebar and the phone Menu.** `{ pageKey: "ci", label: "CI", href: "/ci" }` sits in `PAGE_NAV_MAP` at `lib/permissions.ts:102` (added by `55c3cdc6`, 2026-08-31), directly after `mrn`, with the icon `Undo2` (`components/shared/role-sidebar.tsx:76`). Its position is behaviour: `MobileShell`'s phone Home is `navItems[0]?.href`, and the comment above the line (`:86-101`) records that `navItems[0]` was re-derived on 2026-09-01 and is unchanged for `floor_supervisor` (`/picking`), `billing_operator` (`/place-order`) and `operations`. Re-derive it before moving the line. Was described here as "reachable by URL only" from 2026-09-03 to 2026-09-19; that was never true of the code. Do not revert.

### Freight Trips
`/freight-trips` (live 2026-10-03). Report-only PAPER trips over HELD bills for the freight report — never writes `orders`, `trips`, `trip_drops`, `trip_activity` or `order_status_logs`. Page key `freight_trips` (per-user ticks), in the sidebar after CI (icon `ReceiptText`). A named `<UniversalHeader />` exception (`CLAUDE_UI.md §6`). → `CLAUDE_FREIGHT_TRIPS.md`.

### Operations View
`/operations/tinting|tint-operator`. operations, ops_admin, admin. (Its other three children — `support`, `dispatch`, `warehouse` — are all retired; operations now lands on `/floor`.)

### Retired 2026-07-27/28 — do not re-document these as live

Five screens left the app across that week. **Each archive folder's README owns its story — point at it, never retell it here.**

| Gone | Was | Archive |
|---|---|---|
| `/support`, `/operations/support`, `/admin/support` + `/api/support/*` | the gatekeeper desk | `archive/2026-07-support/` |
| `/order` | the public no-login mobile order page (`/po` supersedes it; the address is **parked**, no redirect) | `archive/2026-07-order/` |
| `/operations/warehouse`, `/operations/dispatch` | alternate mounts only — same components, different gate | `archive/2026-07-operations-pages/` |
| `/warehouse`, `/warehouse/supervisor`, `/warehouse/picker` + `/api/warehouse/board` | the post-picking dispatch board — **always rendered empty** | `archive/2026-07-warehouse-board/` |
| `/planning`, the `/dispatcher` stub + all 8 `/api/planning/*` | dispatch planning — **always rendered empty** | `archive/2026-07-planning-board/` |

🔴 **Three things that survived and are routinely mistaken for casualties:**
- **`app/api/warehouse/pickers/route.ts` is LIVE** — the Picking supervisor board calls it (`components/picking/picking-board-mobile.tsx:1734`). It is the **only** route under `app/api/warehouse/`. **Never archive that folder wholesale.** *(It had a second caller, `picking-queue.tsx:686`, until that board was archived 2026-07-28 — the route survived precisely because the surviving caller was checked first.)*
- **`/dispatcher/customers`, `/dispatcher/skus`, `/dispatcher/routes`, `/dispatcher/vehicles` are LIVE** — only the `/dispatcher` index stub went. They gate on their own page keys.
- **The `dispatcher` ROLE is LIVE** — only the `dispatcher` **page key** was retired. Role and page key are different things sharing a word.

Page keys removed with them: `support_queue`, `operations_support`, `operations_warehouse`, `operations_dispatch`, `warehouse`, `planning_board`, `dispatcher`. All corresponding live `role_permissions` rows have been cleared.

### Public
- `/po` — public mobile order form. No login. Generates mailto. (Succeeded `/order`, retired 2026-07-27 — address **parked**, no redirect; story: `archive/2026-07-order/README.md`.)
- `/po2`, `/po9`, `/po-v2-8f4kd2` — public through the `/po` prefix (below). → `CLAUDE_PO2.md`.
- `/demo` — animated tutorial. Rewrites to `/order-demo.html`.
- `/login`, `/not-ready`, `/unauthorized`.

`middleware.ts` public paths: `/login`, `/unauthorized`, `/not-ready`, `/api/auth`, `/api/health`, `/order`, `/api/order`, `/po`, `/demo`, `/order-demo.html`, `/api/cron/*` (bearer auth). ⚠ **`/order` stays on purpose** even though its page is retired: the check at `middleware.ts:36` is `startsWith`, so removing it would (a) make the parked address return a **login prompt** instead of a 404, and (b) silently put **`/orders`** behind auth via the prefix match. *(The code comment at `middleware.ts:20` still says "line 26" — stale.)*

🔴 **The prefix match makes more public than the list says.** `"/po"` also passes **`/po2`, `/po9` and `/po-v2-8f4kd2`** (deliberately — `app/po9/page.tsx:12-13` relies on it; `CLAUDE_PO2.md §4`). `"/api/order"` also passes **`/api/orders/*`**, so the three `/api/orders/[id]/*` routes skip the session redirect and are protected only by their own checks: `audit-history` (`auth()` → 401, then `tint_panel_details`), `detail` and `removed-lines` (`auth()` then `requireRole`, whose `redirect()` covers a null session). Never give a private route a name starting `/po`, `/order`, `/api/order` or `/demo`.

`middleware.ts` `PHASE1_BLOCKED` is currently **`[]`** (§5) — `/picking` and `/floor` are both reachable today; neither has been switched off. `/support` is gone (retired 2026-07-27), removed at the route level rather than blocked here.

---

## 13. Landmines

Existing in code but intentionally disabled, broken, or stale. Do not "fix" without explicit instruction.

- 🔴 **`order_invoices."shipToOverride"` NULL means INHERIT, not false (v27.81, 2026-11-19).** A part's NULL takes the OBD's four `orders` ship-to columns. FALSE is a deliberate reset of that part to SAP's own site, and TRUE is the part's own redirect. Never `?? false` a part's value, and never compare it raw: go through `effectiveShipTo` (`lib/ship-to/effective.ts`). **Related drift, recorded and not fixed:** `orders."shipToOverride"` is boolean **NULLABLE** DEFAULT false in the live DDL but NOT NULL in Prisma (`Boolean @default(false)`), with **0 NULL rows on 2026-11-19** (1,007 TRUE). On the OBD side a NULL would read as `null` at runtime under a `boolean` type, so `effectiveShipTo` coalesces the OBD's NULL to false. Fixing it (`SET NOT NULL` live, or `Boolean?` in Prisma) is a separate decision.
- 🔴 **LIVE FEED (v27.45, 2026-09-30): every table a screen reads needs a `live_changes` trigger; a data fix must never run with `session_replication_role = replica`.** The live change feed only knows what the `trg_live_changes_*` triggers record (step 1: `orders`; the rest of the list is the design's §B.4, `docs/prompts/drafts/code-discovery-2026-09-29-live-change-feed.md`). A table a screen reads with no trigger changes on screen only at the next full reload. **Tables that carry a `live_changes` trigger (v27.45–v27.48; 75 triggers on 25 tables live at 2026-09-30 20:16 IST — v27.48 applied, v27.47 still pending; 84 on 28 once v27.47 is applied):** `orders` · order children `pick_assignments`, `tint_assignments`, `order_splits`, `import_obd_query_summary`, `ci_returns`, `so_tag_matches`, `pick_delete_decisions`, **`pick_findings`**, **`delivery_challans`**, **`challan_order_so_links`** (v27.60, parent `orbOrderId`), **`order_invoices`** (v27.65, parent `orderId`; + v27.66 `trip` lines for the old/new stop's trip), **`order_invoice_lines`** (v27.67 — its own join-based functions `live_changes_order_invoice_lines_*`, because it has no `orderId` column; entity `order` for the parent OBD through `order_invoices`), **`ship_to_copies`** (v27.73 — TWO trigger sets: entity `order` by `orderId`, and entity `mail_order` by `moOrderId`; NULL keys skipped) · trips `trips`, `trip_drops`, `trip_activity`, `trip_redeliveries` (v27.53), `trip_bill_copies` (v27.56) · config `delivery_point_master`, `area_master`, `route_master`, `delivery_type_master`, `dispatch_slot_master`, `vehicle_master`, `transporter_master`, `route_clubs`, `route_club_members`, `load_plan_config`, `app_settings`, `obd_visibility_rules`, `app_tag_settings`, and the sales-officer tables **`sales_officer_master`**, **`sales_officer_aliases`**, **`customer_sales_officers`** (v27.64, entity `config`; `customer_sales_officers` had been read by Floor's SO column since 2026-10-06 with no trigger — that gap closed here) · Billing **`mo_orders`** (`mail_order`) and **`so_tags`** (`so_tag`). A new table a screen reads goes on this list, with its trigger, in the same commit. And `SET session_replication_role = replica` — or `ALTER TABLE … DISABLE TRIGGER` — silently skips those triggers (and the v27.44 access-version bumps): a hand fix run that way is invisible to every open screen and to the access notebook.
- 🔴 **`orders."partlyOnTrip"` (v27.69) is APP-MAINTAINED, like every v27.66 derived OBD column — and it exists ONLY for the Floor query plan.** `HAS_ROW_OFF_TRIP_WHERE` (`lib/order-invoices/trip-read.ts`) reads `"tripDropId" IS NULL OR "partlyOnTrip"` and must NOT be "simplified" to `invoices: { some: { tripDropId: null } }`; the same goes for the `seq > 1` row branch beside the old orders term in `floorTripBillsWhere` and `tripsOnDeskWhere` — reading every row there measured 60 ms vs 34 ms on the 15-second Floor marker with a new Seq Scan on `order_invoices` (2026-10-15). Only `setRowsTrip` writes the flag; a hand SQL edit of invoice-row trip links needs PART 3 of `sql/2026-10-15-v27.69-orders-partly-on-trip.sql` afterwards.
- ⚠ **Data repair 2026-10-19 (no version bump): the unsplit invoice-row hold / dispatched mirror** — `sql/2026-10-19-part3b-hold-mirror-rerun.sql`, run live by the owner after 6.1 deployed. Order is **PART 1 → 1b (step A: clear stale holds) → 2 (dispatched) → 3 (hold) → 4**: PART 2 run first failed `chk_order_invoices_held_not_dispatched` on row 12932 / order 14607 (a stale hold on a now-dispatched OBD). Read back: PART 1 73 · 121 · 39 · 123 · 2 → PART 4 0 · 0 · 0 · 0 · 2 (the 2 = 18648's 716 + 714, held on purpose). Unsplit rows' `isHeld` / `isDispatched` are a MIRROR of `orders` (§7.3, v27.66) — never read for an unsplit OBD; every OBD-level hold writer keeps them (`mirrorObdHoldSafe`, 6.1), `isDispatched` is not dual-written yet.
- 🔴 **Invoice-number search follows the MATCHED invoice row's trip and hold — never the OBD pointer** (fix `8f94ce44`, 2026-10-26, don't revert). `orders."tripDropId"` is DERIVED (lowest-seq row on a stop), so on a split OBD it names the wrong trip for most invoices (order 18648: I536230713 / 715 ride L-261006-05, the pointer says L-261020-05). When a typed invoice number matched a row, use THAT row's `tripDropId` / `isHeld`; that row on no trip → "no trip", never the derived stop. An OBD / SO number, and every unsplit bill, keeps the OBD-level answer. Applied in `lib/floor/search-hits.ts` + `lib/floor/search.ts` (`matchedInvoiceTargetOf`, `tripSearchHitsOf`), `app/api/floor/trips/lookup/route.ts` and `lib/trip-sheet/search.ts`. The derived-column rules: `CLAUDE_ORDER_INVOICES.md §3`.
- 🔴 **freight_* tables deliberately have NO live_changes trigger (would publish freight ids as entity='trip')** — the first exception to the rule above (v27.51, 2026-10-02). A freight screen polls `GET /api/freight-trips/marker` instead. Do not "complete" the list by adding them.
- 🔴 **`stock_audit_*` tables deliberately have NO live_changes trigger — the SECOND documented exception (v27.78, 2026-11-02).** `stock_audits`, `stock_audit_lines` (`stock_audit_counters` was dropped by v27.79). The live feed speaks `order` / `trip` / `config` entities and `GET /api/live/changes` admits only holders of `floor` / `mail_orders` / `picking` / `tint_*` — keys no stock counter or stock-audit desk user needs to hold. The desk screen instead polls its own marker, `GET /api/stock-audit/audits/[id]/marker` (`{count, latest}` over the audit's lines and the audit row, `usePickingMarker` with its own `url`, 15 s — the Freight Trips pattern); the counter's phone re-reads its own lines after each write. Do not "complete" the trigger list by adding them. Schema → §7.20.

### 🚨 THE ID-SPACE LANDMINE — read before touching the SKU catalog

> ## DO NOT repoint `import_enriched_line_items.skuId` to `sku_master_v2`.
>
> **The two tables assign COMPLETELY DIFFERENT id numbers to the same material code.** This is not
> "a few collisions" — it is **zero overlap**, verified read-only against production, not reasoned:
>
> ```
> === ID-SPACE COMPARISON (old id → what lives at that id in NEW) ===
>   same id, SAME material code  :     0     ← not one. anywhere.
>   same id, DIFFERENT material  :   477     ← silent mispoint
>   old id absent from new table :   574     ← FK would dangle
>
> === Weighted by live pointers (5,000-row sample) ===
>   pointer would still be CORRECT :     0
>   pointer would MISPOINT         : 2,065
>   pointer would DANGLE           : 2,935
> ```
>
> These are not near-misses — `IN28916271` vs `5906723` are different *products*. A naive FK repoint
> turns **every historical enriched line** into a confidently-WRONG product name and pack size on a
> live picking bill and the removed-lines view. That is far worse than the current blank, which at
> least reads as "unknown" (`CLAUDE_PICKING.md §7` treats a blank pack as a mis-pick **preventer**).
>
> **The bookmark is retired by RESOLVING VIA `material` — never by moving the FK.** Every repointed
> reader batch-matches `sku_master_v2.material` against `import_raw_line_items.skuCodeRaw`. Inline
> warning comments were left at all four former read sites — **leave them there.**
>
> ⚠ **THE WARNING NOW TRAVELS WITH THREE MODULE RESOLVERS, and each carries its own copy on
> purpose:** `lib/picking/resolve-lines.ts`, `lib/mrn/resolve-lines.ts` and — added 2026-08-31 —
> `lib/ci/resolve-lines.ts`. All three match on `material` ONLY, all three state why in their
> headers, and CI's spells out the stakes for a document that replaces a signed paper form: a blank
> reads as "unknown" and stops the operator, **a wrong product name reads as fact and gets signed.**
> When this list grows, the new resolver copies the warning too. Do not delete one as duplication —
> it is the same rule reaching a fourth author who will never open this file.
>
> Cause: the pour ordered rows by `mo_sku_lookup_v2`'s own sequence, which has no relationship to the
> order `sku_master` was built in over the preceding years. Evidence:
> `docs/prompts/archive/2026-07/code-discovery-2026-07-19b-catalog-repoint.md`.

Supporting facts for the same area:

- **`import_enriched_line_items.skuId` is write-only** — written `null` since 2026-07-19, read by
  **nothing live**: zero runtime paths read the column, traverse the `sku` relation off an enriched
  line, or filter on it (four-vector sweep, `code-discovery-2026-07-19h`). The only readers anywhere
  are two underscore-prefixed scratch diagnostics (`_diagnose-sku-5961032.ts`,
  `_diagnose-skuid-collision.ts`) — outside the `tsc` gate, never imported by the app. **This does
  NOT authorise dropping the column or the relation** — that is bundled with the retire-old-table
  session. Keeping the column is what makes rollback a one-commit revert.
- **`lineWeight` is NOT a weight.** It has never held a mass — a recognised line stores literal `0`,
  an unrecognised one `null`. There is no `grossWeightPerUnit` column on either catalog table. It is
  in practice a "was this code recognised?" flag; every reader is display-only and tolerates null,
  and nothing does arithmetic on it. The name is the trap. Detail: `CLAUDE_IMPORT.md §8.1`.
- **Tint's `skuId` is a FALSE POSITIVE — never repoint tint.** The `skuId` identifiers throughout
  tint code **alias `rawLineItemId`**, not a catalog id — proven at
  `components/tint/tint-operator-content.tsx:2479`/`:2503` (`skuId: li.rawLineItemId as number`) and
  compared back against `rawLineItemId` at `:1728`. The value round-trips through
  `tint_assignments.currentProgress`/`lastProgressSnapshot` JSONB as `{ items: [{ skuId, doneQty }] }`.
  No tint path contains a single `sku_master` reference. A grep for `skuId` WILL light up tint — it
  is noise, every time.
- **`scripts/normalise-sampling-data.ts:313` still reads old `sku_master`** and — unlike the
  underscore scratch scripts — has **no underscore prefix**, so `tsconfig.json`'s `exclude`
  (`scripts/_*.ts`) does not cover it: **it is inside the `tsc --noEmit` gate.** At the DROP step it
  will fail to compile and block every commit until dealt with. Known pre-DROP risk, not a bug today.
  Cross-ref `CLAUDE_SAMPLING_LIBRARY.md §3`.

---

- **~~`lib/slot-cascade.ts`, `lib/day-boundary.ts`~~ — NO LONGER A LIVE TRAP (archived 2026-07-28).** Both files left `lib/` with the Planning board (`639f8139`) and now sit in `archive/2026-07-planning-board/lib/`. They cannot mislead a reader of the live tree any more, so the full landmine is retired to a pointer. Story: `archive/2026-07-planning-board/README.md`. **If either is ever restored, it must skip tint orders** — that condition survives the archive. ⚠ This entry flipped twice before it settled (`f6ace5b8` wrong → `a078289f` right → `639f8139` archived); the lesson it taught — **an import is not a call, open the call site** — is kept in `archive/RETIREMENT-PLAYBOOK.md §4`, which is where a live-trap lesson belongs once the trap itself is gone.
- **23 write routes from the 2026-08-31 census still record no actor, and 9 of those are DEFERRED BY DECISION — not a gap to close on sight.** Recounted from the tree 2026-09-19: `grep -rln "logAdminAction(" app` returns 49 wired files (43 on 2026-09-04). Of what remains, **14** are the old `sku_master` family + Shade Master + dispatch-cutoffs, excluded permanently because they retire with their screens; **9** belong to modules whose own conversion is still ahead — Sampling Library 3, MRN 2, Tint 1 (`operator/shades/[id]`; the other four were wired by `74c51869`), Billing 1, backfill 2. Those are folded into their module's session **so the same files are not edited twice**: that session reopens these exact routes, re-reads the surrounding code and may reshape the call anyway. ⚠ The trap is that an unwired route looks identical whether it was missed or parked. **It was parked.** Do not sweep them in a tidy-up pass; wire one only when you are already inside that module's conversion. Full route lists, per module, in §7.13's coverage block. (`mail-orders/ingest` POST is unwired *permanently* — HMAC machine path, no person to record.)
- 🔴 **THE SUPERUSER RULE IS TWO ARMS, AND THE SECOND ONE IS NOT DEAD CODE.** Every admin gate is `isSuperuser === true` **OR** `roles includes "admin"` (`lib/rbac.ts`). The role arm looks redundant — the one superuser also holds the role — and it is not. **Exactly ONE account can administer OrbitOMS.** He is the only person who can reach the `ACCESS_SOURCE` switch (§5), the only person who can grant the flag back, and the only person who can edit `/admin/access`. If the flag stops reaching the session for any reason — a JWT minted before 2026-09-04 and not yet refreshed, a session callback that stops copying the claim, a bad edit to `auth.config.ts`, a botched migration — the role arm is what keeps him in. Dropping it is a **later, deliberate decision** taken with a tested recovery path, never a tidy-up, and never "the flag obviously works by now". That is the one change in this whole project that cannot be undone from inside the app. Recovery if it ever happens: `docs/prompts/archive/2026-09/code-update-2026-09-04-user-based-access.md` §Rollback.
- 🔴 **`role_permissions` MUST NOT BE DROPPED while `ACCESS_SOURCE` can be flipped back.** It reads like a retired table — nothing consults it for live access since 2026-09-04 — and it is the *entire* rollback path. Dropping it turns a 30-second `UPDATE system_config` into an outage with no way back. It is also still written by the old `/admin/permissions` screen and still read by `/admin/access` to compute each person's "differs from their role" baseline. 118 rows, 13 slugs, live. Retiring it is ROADMAP step 8, and it comes *after* the switch itself is removed, not before. Same for `user_roles` (29 rows) and `role_master` (13 rows), which still supply the label, the login redirect and that baseline.
- **~~22 sites still compare `session.user.role !== "admin"` as an admin BYPASS of a permission check~~ — REMOVED 2026-09-06, and the warning attached to them was WRONG ON ITS OWN TERMS.** The 57 remaining one-clause wrappers (`if (!roles.includes("admin")) { checkAnyPermission(...) }` and its singular spelling) are gone; the check they wrapped now runs unconditionally. **The removal is provably behaviour-neutral, and not merely "neutral today":** `checkAnyPermission`'s first line is `if (roleSlugs.includes("admin")) return true` and `checkPermission`'s is `if (roleSlug === "admin") return true` — testing *the same value by the same test* the wrapper tested — and both then check `isSuperuser` immediately after. A wrapper could only ever skip a call that would have returned `true`. The commit proves it structurally: 266 lines removed, 152 added, and the 114-line difference is exactly 57 wrapper-opens plus 57 closing braces, with **not one line introduced** — every added line is a dedented copy of a removed one.
  - 🔴 **The old warning — "a superuser who is not ALSO role-admin would fall through into the permission check and would be denied" — was already false when it was written.** Such a person fell into the resolver and was admitted by the `isSuperuser` arm two lines later. The 2026-09-04 resolver change (§5) closed that gap at the same moment the entry describing it was added; the entry described a risk that no longer existed. Corrected here rather than deleted, because "the second superuser is unsafe" is exactly the kind of claim that gets quoted forward.
  - **The count was also wrong, twice over.** "22" counted mutating routes only and excluded tint. Swept fresh across `app/` on 2026-09-06: **76 admin-test occurrences**, of which **57** were one-clause bypass wrappers (all removed), **9** were MULTI-clause conditions that also bypass for `tint_manager`/`support`/`operations` — those are permission **grants written as role names**, not bypasses, and every one of them changes somebody — **4** were the same redundancy in a variable form (`const isAdmin = …`), **1** was `(ops)/layout.tsx:37`'s un-negated FACE branch (two different chrome trees — **must not be touched**), and the rest were comments or UI flags.
  - **Still open — ONE.** (a) `app/api/mrn/photo/[photoId]/route.ts:167-168` — `const isAdmin = roles.includes("admin"); const canDelete = isAdmin || (await checkAnyPermission(roles, "mrn", "canDelete"))`. Same redundancy, expression form rather than wrapper, so the sweep did not match it. Harmless for the same reason as the 57. *(This entry read `:169-170` until 2026-09-06; the lines are 167-168 — read them, do not trust the anchor.)* (b) **CLOSED 2026-09-17 (`6f628b05`).** `app/api/reports/tint-summary/route.ts` carried the last multi-clause grant written as a role name (`role !== "admin" && role !== OPERATIONS` behind a `requireRole` list); it now gates on `checkAnyPermission(roles, "reports_tint_summary", "canView")` (`:37`) before the `try`, returning a JSON 401/403. `grep` for `role !== "admin"` across `app lib components` returns 0 hits. Operations User reaches the report because he holds that tick (live 2026-09-18 Q03b), not because of his role.

- 🔴 **THE THREE ADMIN GETs THAT DELIBERATELY GATE ON THE "WRONG" KEY — do not "fix" them** [2026-09-06, `d3211766`]. `admin/areas` **GET**, `admin/routes` **GET** and `admin/sub-areas` **GET** are gated on **`customers`/`canEdit`**, NOT on `routes_areas`/`canView`. This looks like a copy-paste error and is the opposite of one.
  - **The caller check is the reason.** All three have exactly **one** caller in the entire app: `components/shared/customer-missing-sheet.tsx:162-165`, the missing-customer form on the Tint Manager board. The admin Routes / Areas / Sub-areas tables do **not** call them — their list data arrives as server props and they only ever POST/PATCH. So the three are reference data for **creating a customer** (the Area dropdown `validate()` requires, its Sub-area child, the Route behind the area), not for managing routes.
  - **What the obvious key would have cost, verified live:** `routes_areas`/`canView` is held by **Harsh alone**. Chandresh Kolgha and Prakash can both open the sheet (`tint_manager`/`canView`) and both hold `customers`/`canEdit` — so the chosen key covers exactly the people who can reach the form, and the semantically obvious one would have **broken the Assign flow for both**.
  - **And granting the obvious key would have been worse than the bug.** `buildNavItems` reads the *same* tick, so a `routes_areas` grant handed out to make a dropdown work would have put a **Routes admin screen in a tint manager's sidebar** — a screen he has never had. A tick is not scoped to the caller that needed it. Each of the three routes carries this reasoning inline.

- **`sub-areas` CREATE is now looser than `sub-areas` EDIT, and that is a parked owner decision, not drift** [2026-09-06]. `admin/sub-areas` POST moved from `requireSuperuser` to `routes_areas`/`canEdit` to match its `areas` and `routes` siblings; its own `[id]` PATCH and `import` are still `requireSuperuser`. **Same person either way today** — Harsh is the sole superuser and holds every `routes_areas` flag — but a different rule tomorrow. The owner's decision was to **leave it and bring the other two forward**, not to revert the one. The block is commented so reverting that single handler is a two-line change if the decision flips.

- 🔴 **`requireRole` HAS NO ADMIN ARM. An admin-only account is excluded from every gate whose array does not spell `admin`.** `lib/rbac.ts` — `requireRole` is a plain "does the merged role set intersect `allowed[]`", with no superuser short-circuit of any kind, unlike `checkPermission`/`checkAnyPermission`, which carry both arms on their first two lines. Live consequence found 2026-09-06: `requireRole([TINT_OPERATOR, OPERATIONS])` was **redirecting the owner to `/unauthorized`** on the four tint operator writes, and he only stopped noticing because he also holds the `admin` role, which those arrays did not name either. The conversion incidentally fixed those four (`CLAUDE_TINT.md §13.2`). **Recounted 2026-09-19:** `grep -rn "requireRole(" app lib components`, excluding the definition in `lib/rbac.ts` and comments, finds **20 call sites** (58 on 2026-09-06). **All 20 name `admin`**; 19 also name another role, and `app/api/mail-orders/backfill-enrich/route.ts:169` is admin-only. So the role arm admits the owner everywhere today; the hole left is a superuser who does NOT hold the `admin` role, whom `requireRole` still refuses because it never reads the flag. Do not add an admin or superuser arm to `requireRole` as a drive-by — it would silently widen 20 gates at once; convert the call site instead.

- 🔴 **THE SILENT-403 PATTERN — one systemic bug, not three. Fix it at the helper.** `fetchAll` in `components/shared/customer-missing-sheet.tsx:118-130` returns **`[]`** on `!res.ok` and `[]` again from a bare `catch`, so **"you are forbidden" and "there is genuinely nothing here" are the same value.** Its cousins do the same thing with a `console.error`. It is made worse by `requireRole`, which fails by calling `redirect()` — a **307 that `fetch` follows into `/unauthorized`**, so the response arrives **200 with HTML**, `res.ok` is true, and the failure only surfaces when `res.json()` throws inside somebody's catch. **This produced THREE silent failures in one week**, each diagnosed separately before the shape was recognised:
  - **the manual-entry modal** — Prakash held the write and was refused the companion read; an empty box and a `console.error` nobody reads (`2b25a48f`, `CLAUDE_TINT.md §13.2`);
  - **the missing-customer sheet's dropdowns** — the three GETs above, which is why their key choice had to be checked against the caller rather than the name;
  - **the old `/admin/permissions` grid** — which recreated 12 retired page keys on save, caught only because `admin_audit_log` had just been wired (§7.13).
  **Record it as ONE issue and fix it where the swallowing happens** — a helper that cannot distinguish 403 from empty, in front of a guard that returns 200-with-HTML on denial. Patching the three call sites leaves the fourth to be found the same way. ROADMAP → User-based access.

- 🔴 **`prisma/seed.ts` HAS NO NOTION OF `user_page_access` OR `isSuperuser`** [verified by grep, 2026-09-06: zero hits for either]. It still seeds `role_permissions` — **the fallback** — and nothing else. **A wipe-and-reseed would rebuild the table nobody reads and leave live access EMPTY**, which under `ACCESS_SOURCE = 'user'` means every non-superuser resolves to all-false: the app comes back up with nobody able to do anything, and the seed will look like it succeeded. This is the same seed-is-not-live trap as the `dispatcher`/`support` drift in §5 and the picking grants above, one layer more dangerous because the *authoritative* table is the one seed has never heard of. Either teach seed the new table or make it fail loudly; do neither and the next reseed is an outage.
- **`operatorSequence` field** on `tint_assignments`/`order_splits` — exists in schema, no longer used for sorting. Sort by `sequenceOrder` only.
- **`delivery_type_slot_config` table** — exists but not consumed anywhere.
- **`SlotSummaryItem` interface** in `tint-manager-content.tsx` — defined but unused.
- **Duplicate pick columns** on `orders` and `order_splits` (camelCase + snake_case). Use camelCase via Prisma.
- **~~TM reorder API uses `prisma.$transaction`~~ — CLOSED 2026-09-05 (`a0f9378b`).** `app/api/tint/manager/reorder/route.ts` now runs sequential awaits; the only `transaction` left in the file is the comment at `:102` saying so.
- **Challan PATCH `prisma.$transaction`** (`app/api/tint/manager/challans/[orderId]/route.ts:551`) — formula upsert wrapped in `$transaction`. Pre-existing; only Chandresh saves challans (low concurrency). Refactor in a dedicated session.
- **Every live `prisma.$transaction` call, re-counted 2026-10-05** (`grep -rn '\$transaction(' app lib components` — 12 calls in 12 files, all violating §3): under `app/api/` — `admin/areas/[id]:43` · `admin/customers:140` (ARRAY form) · `admin/permissions:83` (§7.13) · `admin/shades:40` · `admin/skus:64` · `tint/manager/cancel-assignment:28` · `tint/manager/challans/[orderId]:628` · `tint/manager/splits/cancel:43` · `splits/create:150` · `splits/reassign:50` · `tint/operator/split/done:56`; and **one in `lib/`: `lib/customers/create-customer.ts:102`** — the admin customer create's Stage A, moved there from `admin/customers` POST on 2026-10-02 and run only when the caller passes `wrapCreateInTransaction: true` (the admin POST does for a SAP customer; the Tint Add ship-to route and the Orbit-customer path pass false). The `admin/customers:140`, `admin/shades:40` and `admin/skus:64` ones are the ARRAY form (a paired `findMany` + `count`), not an interactive transaction. Pre-existing; convert each inside its own module's session. *(The 2026-09-19 version of this line named `admin/customers:137` and `:194` and said "none in lib/" — stale since the 2026-10-02 extraction; line numbers drift, re-grep before acting.)*
- **Challan cell-clear UX bug** — `components/tint/challan-content.tsx:211-213` filters empty strings out of PATCH body. Server has no delete branch. Clearing a cell in the UI does NOT clear the DB row. After auto-fill shipped, a TM cannot "unlock" a manually-overridden row by clearing it. Mitigation if needed: build a proper "Reset to auto" button.
- **One-time backfill endpoints** (keep for emergency):
  - `POST /api/admin/fix-slots` — backfills `orderDateTime` + recalculates slotId
  - `POST /api/admin/fix-challans` — creates missing delivery_challans
  - `POST /api/mail-orders/backfill-customers` — marked TEMPORARY
- **`enrich-v2.ts`** — duplicate `SkuEntry` type, not imported anywhere.
- **`CATEGORY_KEYWORDS` constant** in `enrich.ts` — dead code.
- **GEN SKUs** — 8 deleted: `5860311, 5984151, 5967877, 5955808, 5955810, 5955818, 5955826, 5911947`. If new GEN SKUs appear in imports, delete them.
- **Challan sequence allocation must include voided rows** — opposite of every other challan read. Don't filter `isVoided: false` in sequence-numbering queries.
- **~~Auto-Import paused~~ — WRONG, corrected 2026-08-04. Auto-Import is LIVE** (resumed 2026-06-20; §4). This "paused since 2026-05-14" line survived six weeks stale here and in IMPORT (corrected there 2026-08-03, `4aad3622`) and was quoted onward by a discovery draft — a doc claim is not a data claim, SELECT `import_batches` before repeating it. The open item it carried is still open: the cross-source orphan policy audit (`CLAUDE_IMPORT.md §15`) was never done before the resume.
- **`shade_master` deprecated.** Sampling Library Phase 4 shipped (2026-05-25). All new shade saves write to `sampling_register` + `sampling_recipes` + `sampling_usage_log`. `shade_master` table still exists with historical data but is no longer read or written by the live operator workflow. Scheduled for deletion after a retention window. Do not write to it.
- **Split-done usage-log gap.** `app/api/tint/operator/split/done/route.ts` never writes a `sampling_usage_log` row. Split-completed tints never appear in the Sampling Library usage history or same-site suggestions. Pre-existing, separate from any other tint bug. ROADMAP item: decide whether splits should log usage.
- **`/api/order/data` and `/api/place-order/data` carry duplicated v2 payload queries** — no shared helper yet. If you edit the v2 payload shape, edit BOTH or extract a shared builder.
- **Legacy `mo_order_form_index` + `mo_sku_lookup` orphaned by `/po` and `/place-order`** — both frontends read v2 tables (the retired `/order` moved across on 2026-05-29, before it went). BUT the mail parser + enrichment still read the LEGACY tables. Do NOT delete the legacy tables until the parser is migrated to v2 (Stage 3 of the v2 single-source plan; see `CLAUDE_PLACE_ORDER.md`).
- **Pre-existing `prisma.$transaction` in the admin customer create** (the array-form list read in `app/api/admin/customers/route.ts` GET, and the create's Stage A, now in `lib/customers/create-customer.ts` behind `wrapCreateInTransaction`) — flagged in multi-SO commit, left untouched. Refactor when convenient. (Corrected 2026-10-05 — this line used to say "lines 137 & 194" of the route.)
- **NULL three-valued logic (Hide filter).** Prisma `NOT { field: value }` on a NULLABLE column DROPS NULL rows (a "hide if HOLD" rule hid every order whose `dispatchStatus` was null). For "exclude matching" filters build NULL-safe KEEP conditions: `{ OR: [ { field: null }, { field: { not: value } } ] }`, AND-combined. Implemented in `getHideExclusion()`. Live consumer list (call-site sweep 2026-08-04 — the old list named the retired Support/Planning/Warehouse boards): Tint Manager orders, TM missing-customers, Tint Operator my-orders, Operations summary, **Floor — all five feeds** (`lib/floor/queries.ts`), **Billing Pending** (`lib/billing/picking-where.ts`; the billing DONE arm skips it deliberately — see that route's comment), Tint Summary report. NOT into Hidden-Orders/restore views, challan audit OR, import internals, or `mo_orders` (out of v1 scope). ⚠ **Picking does NOT apply it** (`lib/picking/queue.ts` — zero calls): an admin-hidden order is invisible on Floor but visible on Picking. Standing asymmetry, not an accident of this pass — decide per-surface.
- **`orders.dispatchStatus` Hold value is lowercase `"hold"`.** The capitalized `"Hold"` belongs to the mail-orders pipeline (`getOrderSignals` status badge), not the orders table.
- **MO badges are centralized in `getOrderSignals()`** (one emit point — easy to tag-gate, §MAIL_ORDERS §21). **Tint badges are NOT centralized** (hardcoded across 3 components, `getAgeBadge` duplicated) — gating them needs a shared badge registry first (the deferred "hard part").
- **Hide does NOT delete.** Rules + manual hide are reversible; rule-hidden orders have no per-order un-hide in v1 (Hidden Orders shows "Managed by rule"); only manual hides get an Un-hide button.
- **~~Orphaned `components/support/ship-to-override-modal.tsx`~~ — RESOLVED 2026-07-27.** Archived with the rest of the Support module (`archive/2026-07-support/components/support/`). It was never live; the ship-to feature is now Floor's own (`CLAUDE_FLOOR.md §4.4`).
- **~~Picking role grants — prod verification pending~~ — FULLY RESOLVED 2026-07-28. No longer a landmine.** Seeded 2026-07-20 (`prisma/seed.ts:110-112`) and **SELECT-verified against live production on 2026-07-28**: seed and live agree exactly. The grant table in **§5 owns the numbers** — do not restate them here. What made this a landmine for eight days was the *gap* between the two, and the gap is closed. ⚠ The lesson survives the fix: **seed is not live, in both directions** — this cycle's risk was "seeded but prod unconfirmed", the prior cycle's was the mirror (a live grant with no seed row, which a reseed would have silently revoked). Always SELECT.
- **67 write paths still record NO ACTOR — "who did this?" is unanswerable for most of the app** [v27.18, 2026-09-01]. The 2026-08-31 census found **70** such paths out of 134 mutating routes; `admin_audit_log` (§7.13) wired **3** of them, leaving **67**. The full list, grouped and named file by file, is `docs/prompts/archive/2026-09/code-discovery-2026-08-31-role-census.md §6c` — **A.** admin master data, 48 files (not one master-data write in the app records who made it) · **B.** Mail Orders, 8 · **C.** Sampling Library, 3 (creation records `createdById`; every subsequent edit does not) · **D.** MRN, 2 (⚠ **that figure predates the photo routes.** `header` PATCH and `lines` PUT are still the two the census named, and `POST /api/mrn/[mrnId]/close` — added 2026-09-01 — records `closedById` deliberately so it did not become a third. But `DELETE /api/mrn/photo/[photoId]` hard-deletes the row and therefore records nobody at all, which the 2026-08-31 census could not have counted. `CLAUDE_MRN.md §12`) · **E.** Tint, 5 (creation records `submittedById`; resolution records nobody) · **F.** Billing, 1 · **G.** backfill, 2. Only 9 of the 70 even have `session.user.id` in scope; the rest need the id threaded in as well as somewhere to put it. ⚠ **Why this gets worse, as a fact and not an opinion:** today an unattributed write is narrowed by the role gate — `admin/permissions` POST can only have been the one active admin. Under per-user access the suspect set becomes everyone holding that tick, and the role gate stops narrowing anything. Fix the paths before the access model changes, not after. The pattern to copy is `lib/audit/log.ts` + any of the three routes wired in §7.13. ⚠ **The CI module (2026-08-31/09-03) added FIVE mutating routes and the count did NOT move** — `draft`, `lines`, `submit`, `details` and `close` all record an actor on the row itself (`supervisorId` at raise, `billingOperatorId` at close, `voidedById` on a void), so none of them joins the 67. Recorded so a future census does not re-derive it, and as the shape a new module should copy: **the cheapest audit trail is an actor column on the row, not a log entry after the fact.** ⚠ CI's one gap is the same one MRN has — a hard delete records nobody: `lib/ci/auto.ts` DELETEs an auto-CI whose due lines have gone to zero, and that removal is attributable only from a `console.warn`.
- **`push_subscriptions.updatedAt` is a PLAIN `@default(now())` — NOT `@updatedAt`, no DB trigger** [LANDMINE, v27.12] — the column defaults only on INSERT; an UPDATE that omits it leaves a **stale** timestamp. EVERY write must pass `updatedAt: new Date()` explicitly (`lib/push/send.ts` + the subscribe/unsubscribe routes). Same trap class as a NOT-NULL-no-default column — the *name* misleads you into expecting auto-stamping. Schema §7.12; behaviour `CLAUDE_NOTIFICATIONS.md`.
- **`mo_orders.updatedAt` is the OPPOSITE case — the DATABASE owns it, so code must NOT write it** [v27.26, `71e7b53a`]. Live trigger `trg_mo_orders_updated_at` `BEFORE UPDATE → EXECUTE FUNCTION set_updated_at_mo_orders()` (live 2026-09-18 Q11) stamps every update, raw SQL included. Prisma declares `@default(now())` and deliberately **no** `@updatedAt`. Adding `@updatedAt`, or an explicit `updatedAt: new Date()` copied from the `push_subscriptions` rule above, makes two writers for one column. Read which rule a table follows before stamping it: `push_subscriptions` = code stamps; `mo_orders` = trigger stamps; `user_page_access` / `app_settings` / `trips` = Prisma `@updatedAt`.
- **`/admin/access` cannot grant CI Export** [found 2026-09-19]. `app/api/ci/export/route.ts:45` gates the register export on `ci` **canExport**, but `ACTION_PAGES.canExport` (`lib/permissions.ts:453`) lists only `mrn` and `reports_ti_report`, so the access screen draws a dash on CI's Export cell. The 5 live holders (Q03a) cannot have been ticked on that screen. The fix is one entry in `ACTION_PAGES` — the map's own header asks for exactly that when a check exists; do not remove the route's check instead.
- **~~SECURITY — `GET /api/mail-orders/backfill-enrich` is fully unauthenticated~~ — FIXED 2026-09-01.** The GET now runs `requireRole(session, [ROLES.ADMIN])` before `runBackfill()`; the POST's HMAC machine path was left untouched. The `TEMPORARY — delete after backfill` comment is still in its own source and the route still has zero callers — retire-or-keep is a ROADMAP item, not a landmine.
- **~~SECURITY — broad no-role-check gap across `app/api/mail-orders/**`~~ — FIXED 2026-09-01.** All eleven write routes now gate on `checkAnyPermission(roles, "mail_orders", "canEdit")` (full list: `CLAUDE_MAIL_ORDERS.md §18`). The write population dropped from every logged-in user to the four granted roles. ⚠ The lesson survives the fix: **the gap was "no check at all", not "the wrong check"** — this entry and the one below it both mis-stated it as `canView` for seven weeks, and only a handler-by-handler sweep (`docs/prompts/archive/2026-09/code-discovery-2026-08-30-permission-actions.md §3c`) caught it. Read the gate, not the guard's name.
- **~~Mail Orders write routes gate on `canView`, not `canEdit`~~ — WRONG ON BOTH HALVES, corrected 2026-09-01.** Mail Orders never gated on `canView` — it gated on **nothing but a session** (above). And `/picking`'s `assign`/`unassign` were moved to `canEdit` in code on **2026-07-20**; `picking/done` and `findings/report` deliberately stay on `canView` because the picker holds `canView` only and they are the picker's own actions (`assign/route.ts:19-33` explains it). Neither half of this entry was true when it was written.
- **`addToPackMap` dedupe-collision risk** (`app/api/place-order/data/route.ts` and `/api/order/data`) — dedup key is first-row-wins with **no `orderBy`** on the `skuRows` query. If two `isPrimary=true` rows ever collide on the same rendered pack, which one wins is unspecified. Unrelated to the isPrimary filter itself (§7.7) — a separate, still-open risk.
- **Floor selection: the table-header checkbox is a toggle-all, NOT a clear; Esc has ONE owner** (2026-07-26 action-surfaces redesign, shipped — recorded in `docs/prompts/archive/2026-08/web-update-2026-07-26-floor-action-surfaces.md` §5, still unmerged into `CLAUDE_FLOOR.md`). `lib/floor/selection.ts` `toggleAll()` on a PARTIAL selection selects-all rather than clearing, and it is per-group — which is why a global Clear affordance must exist somewhere. `floor-page.tsx` is the single window-level Esc owner for the whole floor tree; **never add a second Esc keydown listener under `components/floor/`** (two listeners race in registration order). Full spec belongs to the FLOOR reconciliation session — this entry only stops a CORE reader from "fixing" either behaviour.
- **"WHITE BASE" in a SKU `description` does NOT reliably mean Brilliant White** — at least 3 WS Powerflexx SKUs were found misfiled under `baseColour='BRILLIANT WHITE'` despite being `90 BASE` (fixed 2026-07-16). Likely not isolated — a catalog-wide `description ILIKE '%WHITE BASE%'` sweep under `baseColour='BRILLIANT WHITE'` is a candidate follow-up, not yet run.

---

## 14. Operational checklists

- **Sampling duplicate merge:** dedupe by EXACT full formula (recipe fingerprint), never shade name; use RAW `packCode` enum in SQL (not the display label); never delete `sampling_register` rows (inactivate `isActive=false`); preserve the single-`isPrimary` invariant on the master. Full runbook + reference graph: `CLAUDE_SAMPLING_LIBRARY.md §12`. Note: GEN-SKU delete-list SKUs may still appear as historical sampling variants — merging does not auto-strip them.

---

## 15. Key lib modules (cross-cutting / new this cycle)

Quick index; full detail in domain file maps.

| Module | Purpose | Doc |
|---|---|---|
| `lib/place-order/pack-buckets.ts` | desktop variant-grid columns (`PACK_TO_BUCKET`, `FAMILY_BUCKET_OVERRIDES`, silent-drop) | PLACE_ORDER §24 |
| `lib/place-order/keyword-family-map.ts` | whole-query word→family search promotion (shared mobile+desktop) | PLACE_ORDER §13 |
| `lib/place-order/sub-product-descriptors.ts` | two-line descriptors + `isVariantQualifierTab` + `getSecondLine` | UI §43 |
| `lib/place-order/email.ts` | `buildEmail` + `emailLineLabel` (single name source for all 3 builders) | PLACE_ORDER §11 |
| `lib/sampling/pack-litres.ts` | dose-litres map + `packDoseLitres`/`scalePigments`/`perLitreFingerprint` | SAMPLING §11 |
| `lib/hide/*` | `visibility.ts`, `tag-settings.ts`, `tag-catalog.ts` (Hide feature) | §7.10, UI §57 |
| `lib/reports/tint-summary-data.ts` | Tint Summary report data source-of-truth | TINT §12 |
| `lib/picking/picker-split.ts` | `splitPickerRows()` — the picker's Pending/Done + today-IST rule, called by BOTH the server page and the client shell so the two can never disagree about which tab a bill is in. Pure: no I/O, and the clock is passed in rather than read inside. Also the reference implementation for the offset-less-`Date.parse` rule (§3) | PICKING §5.4 |
| `lib/billing/flag.ts` + `lib/billing/picking-where.ts` | Billing v2 rollout gate (per-page-load read of `billing_settings` + `users.billingV2TestUser`; live `ALL_USERS` since 2026-08-06, Q01) · shared WHERE builders for the billing Picking tab (list + marker read the same predicate) | `CLAUDE_BILLING.md §2/§6` |
| `lib/billing/print.ts` | The Print tab (slice 9): which trips are copyable, distinct invoice numbers, never a partial set, new-since-copy; writes only to `trips` + one activity row | `CLAUDE_BILLING.md §7` |
| `lib/dispatch/punch-clock.ts` | arrival-clock validation feeding the dispatch engine (2026-08-02/03 commits `03b6dd19`→`dee603dc`: a date-only punch is a DAY, not a clock — both arrival clocks validated before slotting) | `CLAUDE_IMPORT.md §12.1b` |
| `lib/dispatch/completion-slot.ts` | `resolveCompletionSlot()` — the one owner of "what slot does a bill get when it stops being blocked", shared by tint done, split done and the Base bypass. Touches Prisma, so it is kept out of the pure `dispatch-engine.ts`; returns data, never writes | `CLAUDE_TINT.md §2` |
| `lib/trips/*` | The trip module — 9 files: `activity.ts` (`TRIP_ACTIONS`, the `chk_trip_activity_action` twin), `billing.ts`, `drop-key.ts`, `live-trips.ts`, `number.ts`, `queries.ts`, `route-label.ts`, `show.ts`, `type-choice.ts` | `CLAUDE_FLOOR_TRIPS.md §16`; schema §7.16 |
| `lib/picking/visibility-gate.ts` | The pick visibility gate ("desk control"): `PICK_VISIBILITY_GATE_KEY`, `isPickGateOn()` (reads `app_settings`, fails closed to OFF), the waiting-branch predicate on `trips.shownAt` | `CLAUDE_FLOOR_TRIPS.md §11` |
| `lib/access/source.ts` | `getAccessSource()` — the `ACCESS_SOURCE` switch, 30 s module cache, every failure resolves to `role` | §5 |
| `lib/access/role-baseline.ts` | What a person's job title WOULD grant, for `/admin/access`'s "differs" marker — calls the switch-independent `getRolePermissionsForRoles()`, never the five resolvers | §5, `CLAUDE_UI.md §63` |
| `lib/import-qty-guard.ts` | Header-vs-lines quantity guard on the two header-sourced import paths; measures and records, does not block | `CLAUDE_IMPORT.md §8.3` |
| `lib/sap-paste/*` | The SAP clipboard-paste import: `read-paste.ts` (pure; any bad line blocks the whole paste), `resolve-names.ts` (repairs cut-off customer names by code, create path only), `index.ts` | `CLAUDE_IMPORT.md §3.4` |

| `lib/ci/*` | The CI module — 7 files, and **the client/server line is load-bearing.** `types.ts` (wire shapes + status guards) and `derive.ts` (litres, totals, pack breakdown, dealer rule — **PURE**: no Prisma, no I/O, no clock) are imported by client components, `derive.ts` **by value**, so both must stay pure. `queries.ts` / `auto.ts` / `number.ts` / `resolve-lines.ts` are server-only via `prisma`; **`workbook.ts` is server-only for a SECOND reason** — `xlsx` is a ~900KB CommonJS bundle with side effects that webpack cannot tree-shake out of anything a client component imports, which is why `queries.ts` takes its row type with `import type` (erased by `isolatedModules`). Same split, same reason, as `lib/mrn/workbook.ts` vs `lib/mrn/report.ts` | CI §14 |

Engineering note: a parallel session owns `scripts/_*` scratch files (sampling/report seed helpers) — they throw `tsc --noEmit` errors but are never committed; exclude `scripts/_*` from tsconfig or delete to keep the gate clean. Same treatment for `docs/dhruv-review/**` (added 2026-07-08) — a parked, untracked draft-review snapshot with its own stale/incomplete types; excluded from `tsconfig.json` for the same reason (never committed, not live code).

---

## Change log — v160 (2026-12-10, app_settings.value — Schema v27.85)

- §7 chain: **v27.85** minted — `app_settings.value` text NULL and the two `pod.*` rows (live text read back read-only). §7 heading → v27.85. §7.16's `app_settings` block notes the sixth column.
- Prisma: `app_settings.value String?`. `npx prisma generate` only.

---

## Change log — v159 (2026-12-10, POD Tracker schema — Schema v27.84)

- §7 chain: **v27.84** minted from Smart Flow's SQL Editor run of `sql/2026-12-09-bill-ack-tracker.sql`, its proof SELECT re-run read-only 2026-12-10; both widened CHECKs quoted from the live read. §7 heading → v27.84.
- Prisma: three models (`bill_acks`, `bill_ack_events`, `trip_ack_items`) + named back-relations. `npx prisma generate` only. No app code yet.
- `CLAUDE_FLOOR_TRIPS.md §3.3` (→ v1.5), `CLAUDE_BILLING.md` schema table (→ v1.2) and §7.16's trip-activity note: the action count corrected 18 → 22 (they had missed v27.75's two values).

---

## Change log — v158 (2026-12-03, stock count batch code — Schema v27.83)

- §7 chain: **v27.83** minted from Smart Flow's 3 Dec SQL Editor run, read back by read-only SELECT the same day (`batchCode` text NULL, `chk_sal_batch_code` quoted verbatim, 20 · 16 · 6, `batchCode` NULL on all 2,699 live lines). §7 heading → v27.83.
- §7.20: `stock_audit_lines` → 20 columns · 16 constraints; `batchCode` row + its CHECK.
- Prisma: `batchCode String?` on `StockAuditLine`. `npx prisma generate` only.
- Code: `line-fields.ts` `normaliseBatchCode` (the one normaliser) via `prepareLineWrite`; `queries.ts` returns it on my-lines, ledger, counter sequence and XLS lines; phone entry box after Expiry, Submitted "Batch …"; desk Batch column in the ledger and the full counter sequence; XLS sheet 2 "Batch code" text column after Expiry (sheet 1 unchanged).

---

## Change log — v157 (2026-12-02, stock count label fields — Schema v27.82)

- §7 chain: **v27.82** minted from Smart Flow's 2 Dec SQL Editor run, read back by read-only SELECT the same day (5 nullable columns, 7 `chk_sal_*` CHECKs quoted verbatim, 0 open audits, `condition` NULL on all 1,389 live lines). §7 heading → v27.82.
- §7.20: `stock_audit_lines` → 19 columns · 15 constraints; the five fields and seven CHECKs added; a new "things that will bite" line — the server accepts them absent so pre-deploy queued entries still save; PATCH absent = keep, null = clear.
- Prisma: `condition String?`, `mfgMonth` / `mfgYear` / `expiryMonth` / `expiryYear` `Int? @db.SmallInt` on `StockAuditLine`. `npx prisma generate` only.
- Code (server only): `lib/stock-audit/line-fields.ts` (new) + `line-write.ts` (create / patch mode) + both line routes + `queries.ts` (`LINE_SELECT`, `toCountLine`, `getSkuLedger`) + `types.ts` (`StockCondition`, the fields on `CountLine` / `LedgerRow`). Phone screens, queue, summary, ledger totals and XLS unchanged.

## Change log — v156 (2026-11-19, per-part ship-to schema — Schema v27.81)

- §7 chain: **v27.81** minted from the owner's 19 Nov run of `sql/2026-11-19-v27.81-order-invoices-ship-to.sql` (5 · 9 · 3, nothing set, `oi_rows` 23,575, `orders` 0 NULL / 1,007 TRUE). It adds per-part ship-to columns on `order_invoices` plus `ship_to_copies."orderInvoiceId"`. §7 heading → v27.81.
- §7.3 blocks: `order_invoices` gains its v27.81 lines (tri-state, FKs, CHECKs, relations). `ship_to_copies` gains `orderInvoiceId`. Three new named relations: `OrderInvoiceShipToOverride`, `OrderInvoiceShipToArea`, `ShipToCopyOrderInvoice`.
- §13: new landmine — a part's `shipToOverride` NULL = INHERIT. It also records the `orders."shipToOverride"` nullable-DDL / NOT-NULL-Prisma drift (0 NULL rows, not fixed).
- Prisma: the four fields and two relations on `order_invoices`, back-relations on `delivery_point_master` / `area_master`, `ship_to_copies.orderInvoiceId` + relation + index. `npx prisma generate` only. No app code.
- Nothing else in CORE changed. ⚠ Model A for ship-to is reversed in the schema, but CLAUDE_ORDER_INVOICES.md:40 still reads "ship-to … stays per OBD" until the batch-6 canon pass.

## Change log — v155 (2026-11-04, stock count offline queue — Schema v27.79 + v27.80)

- §7 chain: **v27.79** minted retroactively (Smart Flow's 3 Nov run of `sql/2026-11-03-v27.79-stock-audit-simplify.sql`, read-back clean; CORE had stayed at v27.78 while it was live — found by read-only SELECT 2026-11-04) and **v27.80** from Smart Flow's 4 Nov run of `sql/2026-11-04-v27.80-stock-audit-line-client-id.sql` (14 · 8 · 6, lines unchanged, no MISSING). The SQL files' headers now say RUN.
- **§7.20 rewritten** to the live v27.80 shape: `stock_audits` 9 · 9 · 5 (with `stock_audits_one_open_key`), `stock_audit_lines` 14 · 8 · 6 (one `qty`, `clientId` + its UNIQUE, `countedAt`), `stock_audit_counters` recorded as DROPPED; live CHECK text re-read; new bites for the `clientId` replay rule and `countedAt` vs `createdAt`. §7 heading → v27.80. Header and footer → v155 · Schema v27.80.
- §5: `stock_audit_count` is now enough on its own (open counting, v27.79) — the stale "must also be an assigned counter" clause removed; `canEdit` no longer lists counters. §13: the no-trigger exception lists two tables, and the desk marker no longer reads counters.
- Prisma: `StockAuditLine.clientId String? @unique(map: "stock_audit_lines_clientId_key") @db.Uuid` and `countedAt DateTime? @db.Timestamptz(6)`; `npx prisma generate` only. Code: the phone's offline queue (`lib/stock-audit/{client-id,replay,queue-core}.ts` + tests, `components/stock-audit/{count-queue-store.ts,use-count-queue.ts,count-sync-banner.tsx}`), the POST replay in `app/api/stock-count/audits/[id]/lines`, and the desk ledger's Time = `countedAt ?? createdAt`. `CLAUDE_STOCK_AUDIT.md` waits for the docs step.

## Change log — v154 (2026-11-02, stock audit tables — Schema v27.78)

- §7 chain: **v27.78** minted from Smart Flow's 2 Nov run of `sql/2026-11-02-v27.78-stock-audit.sql` (VERIFY clean: 9/9/4 · 5/5/3 · 18/10/5). New **§7.20** for `stock_audits` / `stock_audit_counters` / `stock_audit_lines`, the CHECK text copied from the live read. §7 heading → v27.78. Header and footer → v154 · Schema v27.78.
- §13: `stock_audit_*` recorded as the SECOND exception to the live_changes trigger rule (after `freight_*`, whose line now says "the first exception").
- §5: the page-key count corrected 39 → **62** (the code held 60 by 2026-10-24; + `stock_audit_count`, `stock_audit_manage`) with the `PageKey` / `ALL_PAGE_KEYS` / `ACCESS_SECTIONS` line refs re-read; a paragraph for the two new keys with the Home-button proof. §7.14's "one of the 39" likewise.
- Prisma: the three models (`@@map` to the snake_case tables; the partial index not modelled) + `users` back-relations `stockAuditsCreated` / `stockAuditsClosed` / `stockAuditCounterOf` / `stockAuditCountersAdded` / `stockAuditLinesCounted`. `npx prisma generate` only. Code: `lib/permissions.ts`, `components/shared/role-sidebar.tsx`, `lib/stock-audit/{status,calc,calc.test,number}.ts`. §12 screens and `CLAUDE_STOCK_AUDIT.md` wait for the screens.

## Change log — v153 (2026-10-24, SAMPLE mark on orders — Schema v27.77)

- §7 chain: **v27.77** minted from the owner's 24 Oct run of `sql/2026-10-24-orders-sample.sql`; the live read-back (two columns + `orders_sampleById_fkey` ON DELETE SET NULL) recorded in the entry — the constraint text is the live read, not a code comment.
- §7.3 `orders` block: a SAMPLE columns paragraph after DIRECT LOADING. §7 heading → v27.77. Header and footer → v153 · Schema v27.77.
- Prisma: `orders.sampleAt` / `sampleById` / `sampleBy` (relation `OrderSampleBy`, `onDelete: SetNull`) + `users.ordersSample`. `npx prisma generate` only.

## Change log — v152 (2026-10-24, Split load phase 1: order_invoices source 'load' + loadParentId — Schema v27.76)

- §7 chain: **v27.76** minted from the owner's 24 Oct 15:15 IST run of `sql/2026-10-24-split-load-schema.sql` (one paste; verify 18 constraints, 0 rows with a `loadParentId`, sap 20,605 · manual 3). Live text recorded verbatim in the entry.
- §7.3 `order_invoices` block: a v27.76 line. §7 heading → v27.76 (it still read v27.74 — v151 minted v27.75 without moving it). Header and footer → v152 · Schema v27.76.
- Prisma: `order_invoices.loadParentId Int?` + the named self-relation `OrderInvoiceLoadParent` (`loadParent` / `loadParts`) over the composite FK, + `@@unique([id, orderId])`. `npx prisma generate` only — no DDL from the app.

## Change log — v150 (2026-10-23, Add invoices P5-5: per-invoice copies + re-deliveries — Schema v27.74)

- §7 chain: **v27.74** minted from the owner's 23 Oct run of `sql/2026-10-12-order-invoices-dispatch-unit.sql` PART 7 + PART 6c, after the read-only gate `sql/2026-10-17-part7-gate-checks.sql` (k 1–6 all 0 · copies 857 · re-deliveries 73). Live verify as reported: both `"orderInvoiceId"` NOT NULL, both `_trip_order_key` dropped, both `_trip_invoice_key` UNIQUE present, re-deliveries 28 → 36798 (…713) and 86 → 36800 (…715), trip 668 · drop 2763. **The PART 7 gate list is CLOSED.**
- §7.16: `trip_redeliveries` and `trip_bill_copies` blocks — one row per (trip, invoice row), the old per-OBD unique gone. §7 heading → v27.74. Header and footer → v150 · Schema v27.74.
- Prisma: both `orderInvoiceId` fields `Int` (required) with required relations; both `@@unique([tripId, orderId])` removed. `npx prisma generate` only — no DDL from the app.

## Change log — v149 (2026-10-19, free-text ship-to + challan copies — Schema v27.73)

- §7 chain: **v27.73** minted from the run SQL file `docs/prompts/drafts/code-sql-2026-10-19-ship-to-freetext.sql` and the owner's PART 5 read-back (5 / 17 / 5 / 6, 11 · 0, 4,379 · 0 · 0); constraint text re-read live the same day: `mo_orders` / `orders` `"shipToText"` + `"shipToAreaId"` (+ FKs, `_ship_to_text` and `_ship_to_text_area` CHECKs), `trip_drops."shipToText"` + the rewritten `chk_trip_drops_key` (t: / c: / s:), the new table `ship_to_copies`, the private bucket `ship-to-challans`.
- §7.3: a TYPED SHIP-TO block on `orders` and a `ship_to_copies` row. §7.6: the `mo_orders` columns. §7.16: `trip_drops` 12 columns, `dropKey` t: branch, `chk_trip_drops_key` live text replaced. §13: `ship_to_copies` on the live-feed list. §7 heading → v27.73. Header and footer → v149 · Schema v27.73.
- ⚠ Live read 2026-10-19: the bucket's `allowed_mime_types` is null (not restricted) — flagged in the chain entry.

## Change log — v148 (2026-10-19, Add invoices 6.1: hold / release per invoice — Schema v27.72)

- §7 chain: **v27.72** minted from the run SQL file `sql/2026-10-19-v27.72-status-log-invoice-ids.sql` and the owner's PART 1 / PART 3 read-back (column_exists false · rows 92,480 → `ARRAY _int4 · nullable NO · default '{}'::integer[]` · non_empty 0 · rows 92,480): `order_status_logs."orderInvoiceIds"`.
- §7.1: the `tint_logs, order_status_logs` row notes the column. §7 heading → v27.72. Header and footer → v148 · Schema v27.72.
- Not minted, no DDL: `sql/2026-10-19-part3b-hold-mirror-rerun.sql` — the re-run of the v27.66 PART 3b hold mirror (+ the 3c dispatched mirror first) for the unsplit rows that drifted before 6.1 mirrored every OBD-level hold writer. Run after the 6.1 deploy.

## Change log — v147 (2026-10-17, Trip Sheets share chips — Schema v27.71)

- §7 chain: **v27.71** minted from the run SQL file `docs/prompts/drafts/code-update-2026-10-17-trip-share-groups.sql` and Smart Flow's read-back: `sales_officer_master."shareGroup"` + `chk_sales_officer_master_share_group`, the by-id fill, and the new table `trip_share_log` (FKs, CHECK, index, three trip-child live triggers). Constraint text quoted from the SQL file, not from code comments.
- §7.1: `shareGroup` noted on the `sales_officer_master` row; a `trip_share_log` row added after `trip_redeliveries`. §7 heading → v27.71. Header and footer → v147 · Schema v27.71.

## Change log — v146 (2026-10-17, CI bill-to + SAP ship-to display columns — Schema v27.70)

- §7 chain: **v27.70** minted from Smart Flow's live run (SQL Editor, 2026-10-17, no SQL file): four nullable `text` columns on `ci_returns` — `billToCustomerCode`, `billToCustomerName`, `shipToCustomerCode`, `shipToCustomerName` — backfilled on every row (197/197 non-draft, 17/17 drafts). Column text read live from `information_schema.columns`, not from a code comment. Writers, readers and the owner ruling (bill-to on every CI surface and in register A/B; SAP's ship-to, never the override, on the Ship to line) recorded in the entry.
- §7 heading → v27.70. Header and footer → v146 · Schema v27.70.

## Change log — v145 (2026-10-15, Add invoices P5-2: per-invoice trip writer — Schema v27.69)

- §7 chain: **v27.69** minted from the owner's live run of `sql/2026-10-15-v27.69-orders-partly-on-trip.sql` (PARTS 1–4; PART 4: rows_true 0 · flag_mismatch 0 · orders_without_rows 0 · orders 19,157): `orders."partlyOnTrip"` + partial `orders_partly_on_trip_idx`, its sole writer (`setRowsTrip`), its readers and why a column (owner decision 5 — the board plan regressed reading the rows).
- §7.3 `orders` block: a PARTLY ON TRIP entry after the OBD IMPORT TAG.
- §13: a landmine — the flag is app-maintained and exists for the query plan; do not swap it (or the `seq > 1` branches) for a bare relation filter.
- §7 heading → v27.69. Header and footer → v145 · Schema v27.69.

## Change log — v144 (2026-10-15, the OBD import tag — Schema v27.68)

- §7 chain: **v27.68** minted from the owner's live add of `orders."isObdImport" boolean NOT NULL DEFAULT false` (SQL Editor, 2026-10-15, no SQL file), with its sole writer (`upsertObd` `markObdImport`, create + once on patch) and the sticky rule.
- §7.3 `orders` block: an OBD IMPORT TAG entry after the CHALLAN columns.
- §7 heading → v27.68. Header and footer → v144 · Schema v27.68.

## Change log — v143 (2026-10-13, live feed for order_invoice_lines — Schema v27.67)

- §7 chain: **v27.67** minted from the owner's live run of `sql/2026-10-13-order-invoice-lines-live.sql` (pre-check 0 rows; verify 6/6 — three functions, three AFTER · STATEMENT triggers, enabled O), with why the functions JOIN `order_invoices` (lines have no `orderId`).
- §7.3 `order_invoice_lines` entry and §13's live-feed list: the table now carries triggers; the "a line-only save records no live line" notes removed (v27.65's chain note marked superseded; v27.66's sentence points at v27.67).
- §7 heading → v27.67. Header and footer → v143 · Schema v27.67.

## Change log — v142 (2026-10-12, Add invoices: split inside the trip — Schema v27.66, no schema change)

- §7.3 and the v27.66 chain entry: the Add invoices lock rule replaced by the owner's "split inside the trip" — created rows inherit seq 1's stop and hold (the one place save writes state); edit / undo only while every row shares one state; dispatched or any CI always refused; copy / re-delivery links never block, but their row is never deleted.
- One history line: first version of v27.66 code refused splitting any row on a trip/held/copied (3,679 of 3,728 blocked); owner chose 'split inside the trip — new rows inherit the OBD's trip and hold'. Do not revert.
- Header and footer → v142.

## Change log — v141 (2026-10-12, Add invoices: the row is the dispatch unit — Schema v27.66)

- §7 chain: **v27.66** minted from the owner's live run of `sql/2026-10-12-order-invoices-dispatch-unit.sql` (PARTS 1, 2, 5, 3, 4, 6a, 8; 6b/6c/7 pending), citing PART 8's live read-back, with the derived OBD rules. §7.3's `order_invoices` / `order_invoice_lines` block updated; §13's trigger list notes the trip triggers and the line-only save.
- One history line: save used to delete + re-create manual rows; since v27.66 it edits in place — do not revert (RESTRICT FKs).
- §7 heading → v27.66. Header and footer → v141 · Schema v27.66.

## Change log — v139 (2026-10-10, SO live-feed triggers — Schema v27.64)

- §7 chain: **v27.64** minted — nine `trg_live_changes_{sales_officer_master,sales_officer_aliases,customer_sales_officers}_{ins,upd,del}` triggers, AFTER · STATEMENT, on the existing `live_changes_config_ins/upd/del()`; run live 2026-10-10 (`sql/2026-10-10-v27.64-so-live-triggers.sql`), verify 9/9. No Prisma change.
- §13: the three tables join the live-feed trigger list; the `customer_sales_officers` gap (read by Floor since 2026-10-06, untriggered) recorded as closed. §7 heading → v27.64. Header and footer → v139 · Schema v27.64.

## Change log — v137 (2026-10-10, sales officer aliases — Schema v27.62)

- §7 chain: **v27.62** minted — `sales_officer_master."displayName"`, the IMMUTABLE function `so_alias_key(text)` and the table `sales_officer_aliases` (UNIQUE `"aliasKey"`, FK → `sales_officer_master` ON DELETE CASCADE, CHECK letters-only key), run live 2026-10-10 and recorded from its read-back. No `live_changes` trigger yet, on purpose. Live-vs-schema drift on `sales_officer_master` (`updatedAt`, nullable `employeeCode`, no live email unique) recorded, not fixed.
- §7.1: the two new objects listed beside `sales_officer_master`. §7 heading → v27.62 (it still read v27.60). Header and footer → v137 · Schema v27.62.

## Change log — v136 (2026-10-09, NTS Trips → 16 columns — no schema change)

- §12 Reports: NTS Trips gains Diesel Amt and Trip Note (16 columns), matches `transporterId = 4` directly, Trip No width 12; the Remarks source and its legacy-only reach recorded. Header and footer → v136.

## Change log — v135 (2026-10-09, NTS Trips report — no schema change)

- §12 Reports: the popup's Trip module gains **NTS Trips** (one row per Nagadhiraj Floor trip, Tempo Report layout + Remarks). Code: `lib/reports/nts-trips-data.ts`, `lib/reports/nts-trips-workbook.ts`, `app/api/reports/nts-trips/route.ts`, wired in `report-catalog.ts`, `reports-dialog.tsx`, `app/api/reports/options/route.ts`. Same tick `reports_trip_detail` canExport, same 92-day cap. Freight Report, Trip Detail and Old Format untouched.
- Header and footer stamp → v135 (Schema unchanged, v27.61).

## Change log — v134 (2026-10-07, Billing Print "Copy inv" — Schema v27.61)

- §7 chain: **v27.61** — `chk_trip_bill_copies_kind` gains `'invoice'` (live text quoted); `chk_trip_bill_copies_actor` and `chk_trip_activity_action` unchanged. Run live 2026-10-07 by Smart Flow as one guarded DO block (`sql/2026-10-07-print-copy-invoices.sql`).
- §7.16 `trip_bill_copies`: the kind list gains `invoice`.
- Code: `lib/billing/print.ts` (rule 7, `invoicePendingOrderIds` / `invoicePendingNos`, the `invoice` branch of `copyTripBills` — no state rule, 409 on an already-copied bill or a changed invoice number), `app/api/billing/print/trip/[id]/copy/route.ts` (`kind: "invoice"` + `invoiceNos`), `lib/trips/activity.ts` (`bills_copied` kind `invoice`), `components/billing/billing-print-tab.tsx` ("Copy inv" button), `prisma/schema.prisma` (comments only). `docs/CLAUDE_BILLING.md` §7/§10 still stale (pre Print v2) — owed in a later step.
- Header and footer stamp → v134 · Schema v27.61.

## Change log — v133 (2026-10-06, Challan Orders slice 1 — Schema v27.60)

- §7 chain: **v27.60** — `orders."isChallanOrder"` / `"challanOrderId"` (self-relation `OrderChallanOrder`, the first three CHECKs on `orders`), new table `challan_order_so_links` (4 CHECKs, partial unique on `soNumber`, live-feed triggers), and the `challan_linked` stage. Run live by the owner 2026-10-06; constraint and index text re-read live the same day. Drafted as v27.59, which `222913d2` had already taken.
- §7.3 `orders`: a CHALLAN block — the two columns, the three CHECKs, the `challan_linked` stage and why it is a stage and not a `dispatchStatus` value.
- §13 live-feed list: `challan_order_so_links` added (parent `orbOrderId`).
- Code: `prisma/schema.prisma` (orders fields + `challan_order_so_links` + two `users` back-relations), `lib/workflow-stages.ts` (`CHALLAN_LINKED`, terminal), `lib/permissions.ts` (`PageKey` `place_order_challan`, `challan_orders` — union and labels only). Drift found in slice 1a → `docs/prompts/drafts/code-update-2026-10-06-challan-slice1-drift.md`.
- Header and footer stamp → v133 · Schema v27.60.

## Change log — v132 (2026-10-06, Floor SO column index — Schema v27.59)

- §7 chain: **v27.59** — `mo_orders_soNumber_idx`, a full btree on `mo_orders."soNumber"`, run by hand by the owner 2026-10-06, live indexdef cited in the entry.
- §7.6: the index line, beside the partial `mo_orders_billOnly_soNumber_idx` (which stays unmodelled).
- Code: `prisma/schema.prisma` `@@index` on `mo_orders`; the Floor SO column (`lib/customers/sales-officer.ts`, `salesOfficerByOrder` in `lib/floor/queries.ts`). Floor canon is owed in a later `code-update-*` draft.
- Header and footer stamp → v132 · Schema v27.59.

## Change log — v131 (2026-10-06, article no. on Approve — Schema v27.58)

- §7 chain: **v27.58** — `pick_assignments."articleCount"` integer NULL + `chk_pick_assignments_article_count` (NULL or 1–999), run by hand 2026-10-06, live text cited in the entry.
- §7.4: the "`@map` snake_case on every column" claim corrected — `clearedAt` and `articleCount` are camelCase, no `@map` (one dated line); the article no. column and its hidden CHECK recorded.
- Code: `app/api/picking/approve/route.ts` (body `{ orderId, articleCount }`), new `app/api/picking/article-count/route.ts`, `lib/picking/article-count.ts`, `components/picking/article-count-popup.tsx`, the supervisor board. Floor carries the field in its data only; Floor UI is a later build. `CLAUDE_PICKING.md` is owed a §5.3/§6 note (not written in this pass).
- Header and footer stamp → v131 · Schema v27.58.

## Change log — v130 (2026-10-05, Orbit customers — Schema v27.57)

- §7 chain: **v27.57** — sequence `orb_customer_code_seq` (START 1, owner postgres, run by hand 2026-10-05), `customer_type_master` row 7 "Transporter", and the note that `delivery_point_master_customerCode_key` was ALREADY live (no DDL).
- §7.1: `delivery_point_master` gains the ORB rule (system code, superuser-only create, never a keyword row); `customer_type_master` names row 7.
- §13: the `$transaction` location list re-counted against the code — the customer create's call now lives in `lib/customers/create-customer.ts`; the "admin customer routes lines 137 & 194" line corrected.
- What shipped, the owner decisions and the canon corrections owed to MAIL_ORDERS / FLOOR / BILLING / PLACE_ORDER: `docs/prompts/drafts/code-update-2026-10-05-orbit-customers.md`.
- Header and footer stamp → v130 · Schema v27.57.

## Change log — v129 (2026-10-05, Billing Print v2 data layer — Schema v27.56)

- §7 chain: **v27.56** — `trip_bill_copies` (one row per trip + bill copied), `trips.billingDoneAt/ById`, `chk_trip_activity_action` 16 → 18 (`bills_copied`, `billing_done`), three `trg_live_changes_trip_bill_copies_*` triggers, and the `invoices_copied` backfill (39 rows, 6 trips Done). Run live 2026-10-05 (`sql/2026-10-05-billing-print-v2.sql`). The trips FK is stored lowercase: `trips_billingdonebyid_fkey`.
- §7.16: `trips` gains the Done pair and an EIGHTH named users relation; `trip_bill_copies` block added; note that the quoted `chk_trip_activity_action` text is the 2026-09-18 read.
- §13 LIVE FEED list: + `trip_bill_copies`, and `trip_redeliveries` (v27.53 created its triggers but the list was never updated).
- 🔴 **2026-10-05 — Print v2: billing copies OBD numbers per bill; 'never a partial set' and the take-back lock are being removed — do not restore.** (Owner decisions D1–D8; the code lands in the Print server / UI / take-back prompts. `CLAUDE_BILLING.md §7` and `CLAUDE_FLOOR_TRIPS.md §12` still describe the old rules until then.)
- Header and footer stamp → v129 · Schema v27.56. No code reads the new table or columns yet.

## Change log — v127 (2026-10-04, freight manual dispatch time — Schema v27.55)

- §7 chain: **v27.55** — `freight_trips."manualDispatchAt"` timestamptz(6) NULL, run by hand by Smart Flow 2026-10-04 and verified by SELECT (both columns `timestamp with time zone · 6 · YES`); no SQL file in the repo.
- Required on save for Freight (create + edit) and now enforced by Floor's PATCH too (create stays one-click).
- Header and footer stamp → v127 · Schema v27.55. `CLAUDE_FREIGHT_TRIPS.md` §3.1 and `CLAUDE_FLOOR_TRIPS.md` §4 updated in the same commit.

## Change log — v126 (2026-10-04, trip diesel + manual dispatch time — Schema v27.54)

- §7 chain: **v27.54** — `trips."dieselAmount"` numeric(10,2) NULL + `trips."manualDispatchAt"` timestamptz(6) NULL + `chk_trips_diesel_amount_nonneg` (live text quoted), run by hand by Smart Flow 2026-10-04; no SQL file in the repo.
- §7.16 trips: the two columns in the column list, the CHECK in the live-constraint block.
- Header and footer stamp → v126 · Schema v27.54. `CLAUDE_FLOOR_TRIPS.md` / `CLAUDE_UI.md` NOT edited in this pass (left for the step-6 draft).

## Change log — v124 (2026-10-03, picking Direct Loading — Schema v27.52)

- §7 chain: **v27.52** — `orders.directLoadedAt` timestamptz(6) NULL + `orders.directLoadedById` int NULL, FK `orders_directLoadedById_fkey` ON DELETE SET NULL, no index (run live and verified 2026-10-03, `sql/2026-10-03-orders-direct-loaded.sql`). Relation `OrderDirectLoadedBy`, named on both sides.
- §7.3 orders: DIRECT LOADING block; the named `orders → users` relation count goes EIGHT → NINE.
- Header and footer stamp → v124 · Schema v27.52.

## Change log — v123 (2026-10-03, Freight Trips canon — no schema change)

- §3 and §10: `<UniversalHeader />` is mandatory except for the TWO named exceptions in `CLAUDE_UI.md §6` — `/floor` and, since `21aca46e`, `/freight-trips`. (Both lines said "all boards" with no exception.)
- §12: Freight Trips screen entry → `docs/CLAUDE_FREIGHT_TRIPS.md` (v1.0, new). The tables are the v27.51 chain entry (v122); the no-trigger line is §13 (v122).
- Header and footer stamp → v123 · Schema v27.51 (unchanged).

## Change log — v120 (2026-10-01, SO drafts + favourites per SO — Schema v27.49)

- §7 chain: **v27.49** — `so_saved_drafts`, `so_live_drafts`, `so_fav_products`, `so_starred_dealers` (run live 2026-09-30, `sql/2026-09-30-so-drafts-favourites.sql`, relabelled from its drafted "v27.48" because the tint trigger took that number first). Relations `SoSavedDraftOfficer`, `SoLiveDraftOfficer`, `SoFavProductOfficer`, `SoStarredDealerOfficer`, named on both sides.
- Header and footer stamp → v120 · Schema v27.49.

## Change log — v119 (2026-09-30, v27.48 applied live + tint step 3 server narrowing)

- §7 chain: **v27.48** marked APPLIED TO LIVE 2026-09-30 20:16 IST (pre-check 72 → 75 triggers; TEST OK 6 checks, 0 failed). v27.47 still pending.
- §13 LIVE FEED landmine: live count now 75 triggers on 25 tables (84 on 28 once v27.47 lands).
- No schema change. Tint step 3 (`GET /api/live/changes?screen=tint`, switch `live.feed.tint`, absent = OFF) is code-only — record `docs/prompts/drafts/code-update-2026-09-30-tint-live-feed-3.md`.
- Header and footer stamp → v119 · Schema v27.48.

## Change log — v118 (2026-09-30, live feed for Tint — challan trigger — Schema v27.48)

- §7 chain: **v27.48** — 3 `trg_live_changes_delivery_challans_*` triggers (entity `order`, parent `"orderId"`) on step 4's generic functions; no CHECK change; independent of v27.47 (either order). SQL committed 2026-09-30; **PENDING — not yet applied**.
- §13 LIVE FEED landmine: `delivery_challans` added to the list (84 triggers on 28 tables once v27.47 and v27.48 are applied).
- Header and footer stamp → v118 · Schema v27.48.

## Change log — v117 (2026-09-30, live feed for Billing 2b-i — Schema v27.47)

- §7 chain: **v27.47** — `chk_live_changes_entity` widened (+ `mail_order`, `so_tag`); 9 `trg_live_changes_*` triggers on `mo_orders`, `so_tags`, `pick_findings`. SQL committed 2026-09-30; **applied to live: pending**.
- §13 LIVE FEED landmine now lists every table carrying a `live_changes` trigger (27), including `mo_orders` and `so_tags`.
- Header and footer stamp → v117 · Schema v27.47.

## Change log — v116 (2026-09-30, live feed step 4 + cancelled-feed index — Schema v27.46)

- §7 chain: **v27.46** — 69 `trg_live_changes_*` triggers on 23 screen tables (order children, trip tables, config tables), the `live_changes_keys` helper and six generic trigger functions, and the partial index `order_status_logs_cancelled_created_idx`. SQL committed 2026-09-30; **applied to live: pending**.
- §7 chain **v27.45** marked applied live 2026-09-30 ~01:00 IST (verification + TEST OK) — done in the steps 2–3 commit.
- Header and footer stamp → v116 · Schema v27.46.

## Change log — v115 (2026-09-30, live feed step 1 — Schema v27.45)

- §7 chain: **v27.45** — `live_changes` + `live_feed_meta`, three `live_changes_orders_*` functions and three `trg_live_changes_orders_*` statement triggers on `orders`. SQL committed 2026-09-30; **applied to live: pending**.
- §7 chain **v27.44** updated: APPLIED TO LIVE 2026-09-30 ~00:30 IST (Smart Flow), verified, `ACCESS_CACHE` on ~00:35 IST, hand tests a-d passed.
- §13 gains one line: every table a screen reads needs a `live_changes` trigger; never run a data fix with `session_replication_role = replica`.
- Header and footer stamp → v115 · Schema v27.45.

## Change log — v114 (2026-09-30, access notebook triggers — Schema v27.44)

- §7 chain: **v27.44** — `bump_access_version()` + six `trg_access_version_*` statement triggers on `user_page_access`, `role_permissions`, `user_roles`, `attendance_settings` and `users` (access columns only), plus the `ACCESS_VERSION` / `ACCESS_CACHE` rows. SQL committed 2026-09-30; **applied to live: pending**.
- Header and footer stamp → v114 · Schema v27.44. No other section edited in this pass (the §5 / §13 lines the notebook owes are listed in `docs/prompts/drafts/code-update-2026-09-30-access-notebook.md`).

## Change log — v113 (2026-09-29, sales-officer OTP login tables — Schema v27.43)

- §7 chain: **v27.43** — `so_order_access`, `so_login_codes`, `so_sessions` (run live and verified 2026-09-29, `sql/2026-09-29-so-login-tables.sql`), constraint and index names as the verify grid returned them. Relations `SoOrderAccessGrantedBy`, `SoOrderAccessRevokedBy` (two FKs to `users`, named on both sides), `SoOrderAccessOfficer`, `SoLoginCodeOfficer`, `SoSessionOfficer`.
- 🔴 **2026-09-29: SO login is deliberately separate from NextAuth — do not merge into `lib/auth.ts`.** NextAuth's `jwt` callback reads `token.id` as a `users.id` (`lib/auth.ts:127-135`), and any NextAuth session passes `middleware.ts:78-82` into every staff route.
- `/so-lab` and `/api/so-lab/*` are superuser-gated TEST addresses — not in `PAGE_NAV_MAP` / `PageKey` / any sidebar, and not added to §12 while they are test-only.
- Header and footer stamp → v113 · Schema v27.43.

## Change log — v112 (2026-09-27, Billing Pick delete table — Schema v27.42)

- §7 chain: **v27.42** — `pick_delete_decisions` (14 columns, five CHECKs, four FKs, two partial unique indexes + four plain), live constraint and index text quoted from the 2026-09-27 verify. Relations `PickDeleteDecidedBy`, `PickDeleteUndoneBy`, `PickDeleteDeletedPicker`, `PickDeleteDeletedOrder`, named on both sides.
- §7.12: **drift recorded** — `idx_orders_sonumber` exists live, is not in `schema.prisma`, and was never in the chain.
- Not yet reconciled here: §5 still says **39** `PageKey`s; the code has **43** with `billing_pick_delete` (`billing_telephonic`, `billing_hand`, `billing_ci` also post-date that table). Next consolidation.
- Header and footer stamp → v112 · Schema v27.42.

## Change log — v111 (2026-09-24, billing CI/Hand marks — Schema v27.41)

- §7 chain: **v27.41** — `mo_orders.billOnlyAt/ById` + `handAt/ById`, `orders.handAt/ById`, `so_tags.fromMailOrder`, `trips.isHand`, partial index `mo_orders_billOnly_soNumber_idx`. SQL `sql/2026-09-24-billing-mo-actions.sql`, run live 2026-09-24 and verified (8 columns, 3 FKs SET NULL, index present, 0 rows marked). New relations `MoOrderBillOnlyBy`, `MoOrderHandBy`, `OrderHandBy`, named on both sides.
- §7 chain: **known-gap line** — `sql/2026-09-21-trips-vehicle-size.sql` and `sql/2026-09-21-load-plan-snapshot.sql` ran live but were never minted.
- §7.3 `orders`: HAND columns; users-relation count SEVEN → EIGHT. §7.6 `mo_orders`: BILLING MARKS + the partial index. §7.16 `trips`: `vehicleSize` (unminted) and `isHand`. `so_tags` has no §7 block of its own — its new column is in the v27.41 chain entry.
- Header and footer stamp → v111 · Schema v27.41.

## Change log — v110 (2026-09-22, CI source 'floor' — Schema v27.40)

- §7 chain: **v27.40** — `chk_ci_returns_source` gains `'floor'` (the Floor desk's Raise CI). Record file `sql/2026-09-22-ci-source-floor.sql`; the DDL was run live by Smart Flow first.
- Header and footer stamp → v110 · Schema v27.40. Nothing else in canon touched.

## Change log — v109 (2026-09-22, SO tags + auto_bill_only CI source — Schema v27.39)

Evidence: `sql/2026-09-22-billing-telephonic.sql`, run live 2026-09-22 by Smart Flow and verified by its own PART 5; re-read the same day, read-only, from `information_schema.columns`, `pg_constraint` and `pg_indexes` before the Prisma models were written.

- §7 chain: **v27.39** — `so_tags`, `so_tag_matches`, `chk_ci_returns_source` widened to `auto_bill_only`, the `billing_telephonic` all-false access rows.
- The feature that will use them (the Billing · Telephonic tab) is NOT built and is deliberately not documented here yet.
- Header and footer stamp → v109 · Schema v27.39.

## Change log — v108 (2026-09-21, load plan v2 step 2 — Schema v27.38)

Evidence: `sql/2026-09-21-load-plan-v2.sql` (NOT yet run live; local only, not in git — it carries rates) generated from `docs/data/load-plan/*.csv`; a read-only check 2026-09-21 that every CSV area and route id exists live; a grep showing nothing reads the new tables; a check that `parseLoadPlanConfig` returns the identical result with the new keys present.

- §7 chain: **v27.38** — `load_plan_area_rate`, `load_plan_area_pair`, and the eight new Upcountry config keys; recorded on the day, marked not-yet-run.
- §7.18: the new keys listed, and that the current engine ignores them.
- New **§7.19**: both tables; 🔴 the rule that rates never reach the browser (safe today: the board payload carries only the parsed original keys; it must stay an explicit browser-safe subset); the new-area defaults (route-typical rate, no GC, same-route pairs); the two-FK naming trap for the future Prisma model.
- Header and footer stamp → v108 · Schema v27.38.

## Change log — v107 (2026-09-19, load plan config — Schema v27.37)

Evidence: `sql/2026-09-19-load-plan-config.sql` (`ce10bfb1`, NOT yet run live), `prisma/schema.prisma` at `a034709e`, `lib/floor/load-plan-config.ts`, `lib/trips/load-plan.ts`.

- §7 chain: **v27.37** — `load_plan_config`, recorded on the day and marked not-yet-run.
- New **§7.18 Load plan config**: columns, the jsonb shape, the Upcountry seed, that a rule change is an UPDATE only, and that a bad row reads "not set up". Behaviour → `CLAUDE_FLOOR.md §2.2`.
- Header and footer stamp → v107 · Schema v27.37. Domain files not bumped (`CLAUDE.md §4` item 4).

## Change log — v106 (2026-09-19, route clubs — Schema v27.36)

Evidence: `sql/2026-09-19-route-clubs.sql` and `sql/2026-09-19-route-clubs-local.sql` as run live 2026-09-19 (their checks returned 20 rows and 6 rows as expected), `prisma/schema.prisma` at `f8647a6b`, `lib/floor/route-clubs.ts`.

- §7 chain: **v27.36** minted on the day — `route_clubs` + `route_club_members`.
- New **§7.17 Route clubs**: columns, uniques, the composite FK with ON DELETE CASCADE, the one-club-per-route-per-type rule, and that a new club is a SQL insert only. Behaviour pointer → `CLAUDE_FLOOR.md §2.1`.
- Header and footer stamp → v106 · Schema v27.36. Domain files are NOT bumped with it (`CLAUDE.md §4` item 4).

## Change log — v105 (2026-09-19, canon sweep batch C1 — CORE reconciled to code + live 2026-09-18)

Evidence: code at `856d0e71`, `git show <hash> -- prisma/schema.prisma` for every minted version, the committed SQL files, and the read-only live results of 2026-09-18 (`docs/prompts/drafts/sql-2026-09-18-canon-sweep-live-results.csv`, cited by Q-number). Plan of record: `docs/prompts/drafts/code-discovery-2026-09-18-canon-sweep.md` §3/§4.

- **§7 — eleven versions minted, v27.25 … v27.35** (notesFontSize, `mo_orders.updatedAt`, `route_master.bayNumber`, `app_settings` + `pickVisible*`, `trips`/`trip_drops` + `tripDropId`/`loaded*`/`isRealTransporter`, the `app_tag_settings` scope rework, `chk_trips_status` minus `loading`, `trip_activity`, trip-number reuse, `shownAt`, the Send-to-billing columns). v27.25–27 are August commits numbered retroactively. Header and footer stamp → **v27.35**. 🔴 Third module to ship outside the chain.
- **§7.16 new** — schema block for `trips`, `trip_drops`, `trip_activity`, `app_settings`, every live constraint and index verbatim; behaviour points to `CLAUDE_FLOOR_TRIPS.md`.
- **§7.1 / §7.3 / §7.6 / §7.10 / §7.12 / §7.13 / §7.14 / §7.15** — `role_master` 13 rows (id 17 `floor_access`); seven named user relations on `orders` + `tripDropId`, `pickVisible*`/`loaded*` marked present-and-unused; `mo_orders.updatedAt` trigger; `app_tag_settings` scope with its partial indexes (and a Prisma `@@index` name mismatch); `orders` secondary indexes listed; audit coverage 43 → 49 wired, 13 → 9 deferred; 39 keys and absent-row ≡ false; superuser gate recount.
- **§5** — 39 `PageKey`s, the seven missing keys with their gates, `REPORT_PAGE_KEYS`/`canViewAnyReport` (`ti_report` gates nothing), `ACTION_PAGES`/`isActionAvailable`, `PAGE_LABEL_OVERRIDES`, `ACCESS_SECTIONS`; the billing action ticks ARE read (`a991a1c4`); `mail_orders` labelled "Billing"; `ci` in `PAGE_NAV_MAP`; `floor_access` row; anchors.
- **§1 / §7.4 / §9** — the import auto-release (`applyNoMailOrderFallback`) replaces "Floor Control release" in the pipeline and the "103 Deco Retail parked" bullet; pointers to `CLAUDE_IMPORT.md §2.1`; engine anchors and its two further call sites.
- **§4** — the `/.well-known/assetlinks.json` rewrite; crons re-read.
- **§12** — Floor is the trip desk; CI's "URL only" block replaced (never true of the code); Reports gate on `REPORT_PAGE_KEYS`; Mail Orders → `CLAUDE_BILLING.md`; `/po2`/`/po9`/`/po-v2-8f4kd2` → `CLAUDE_PO2.md`; `/orders`; the prefix side effects of `/po` and `/api/order`; `middleware.ts:36`.
- **§13** — closed: TM reorder `$transaction`, the tint-summary role grant. Corrected: `requireRole` recount (20 sites, all name admin). Added: the full `$transaction` list, the `mo_orders.updatedAt` trigger case, CI Export ungrantable on `/admin/access`.
- **§15** — rows for `lib/trips/*`, `visibility-gate.ts`, `billing/print.ts`, `access/source.ts`, `access/role-baseline.ts`, `dispatch/completion-slot.ts`, `import-qty-guard.ts`, `sap-paste/*`; doc homes filled for billing flag and punch-clock.

---

## Change log — v98 (2026-09-03, the CI module inventory)

The CI module — Goods Return Note — shipped from first table to register export in **four days and
nineteen commits** (`e8695f40` 2026-08-31 16:42 → `3b0d04b7` 2026-09-03 22:51) and this file had
**never heard of it**: a `grep ci_returns` over CORE returned zero hits the whole time. Eight edits,
all sourced from the code, the live schema and read-only SELECTs.

- **§7 — `v27.21` minted, BACK-DATED to 2026-08-31 and written as a record rather than a patch.**
  Three tables + five CHECKs + five named relations + `ci_returns.source` (2026-09-01) +
  `orders_invoiceNo_idx`, which had also never been recorded. 🔴 **Second time in a row** a module's
  tables reached production without entering this chain — v27.16/17 (MRN) was the first, and the
  entry two steps above it exists to explain that. Same shape both times: the tables land in one SQL
  pass, and the chain is the one artefact nothing enforces and no build step checks.
- **§7 — no §7 block is owed**, following v27.20's ruling for MRN. `docs/CLAUDE_CI.md` **v1.0** is
  the authority; the 2026-08-31 design draft is history (it describes nine API routes; there are
  twelve).
- **§5 — the page-key table gains `ci` AND `mrn`.** Neither was in it. Both carry the same
  three-role shape, SELECT-verified 2026-09-03, and the same designed asymmetry: `floor_supervisor`
  holds view+edit but **NOT canExport**, because the floor does the work and the REPORT is billing's.
- **§12 — the screens index gains `CI` AND `MRN`.** Neither was in it either. Leaving one module in
  and one out is the drift this pass exists to stop.
- **§12 — 🔴 `/ci` is reachable by URL only, and the reason is BEHAVIOURAL**, not an unfinished task:
  `MobileShell`'s phone Home target is `navItems[0]?.href`, so a `PAGE_NAV_MAP` entry at index ≤ 2
  steals `floor_supervisor`'s Home button from `/picking`. The three conditions a correct fix must
  satisfy are written out there, because "add the nav row" is the obvious move and it is wrong.
- **§13 — the id-space warning now travels with THREE module resolvers** (picking, mrn, ci). Each
  carries its own copy on purpose; deleting one as duplication removes the rule from the author who
  will never open this file.
- **§13 — the unattributed-write census is unchanged at 67, and that is worth saying:** CI added
  five mutating routes and **all five record an actor on the row itself**. That is the shape a new
  module should copy. Its one gap is MRN's: a hard delete (the auto-CI's zero-due-lines removal)
  records nobody.
- **§15 — `lib/ci/*` added**, with the client/server line stated, because `derive.ts` is imported
  **by value** by three client components and `workbook.ts` must never be.

⚠ **What this pass did NOT do:** re-reconcile the other domain files. Nine of twelve still carry
Schema v27.13 or v27.15 stamps against this file's v27.21 — in practice that stamp records the
version a file was last RECONCILED against, not the current schema, and none of v27.16-v27.21
touches their tables. `CLAUDE_PICKING.md` was bumped to **v1.16** for its new §11.7 back-reference
and its stamp deliberately left at v27.15 for that reason.

---

## Change log — v90 (2026-08-04 reconciliation pass, method v1.1)

Evidence: read-only SELECTs against production 2026-08-04 + call-site sweeps + git log. Claim IDs from the session report.

- CORE-1/2 (§4 tool table + §13): Auto-Import "PAUSED since 2026-05-14" → **LIVE** — 156 `[auto-import] auto-json` batches 2026-07-28→08-03; runs the v2 JSON path.
- CORE-3 (§4): env list gains `IMPORT_HMAC_SECRET_JSON` (required by the live v2 handlers).
- CORE-5 (§5): `operation_manager` confirmed real — role_master id 15, Prakash id 32 (settles the 2026-07-10 open item; source: web-test-plan draft, DB-verified).
- CORE-6/7 (§5): floor_supervisor/picker/support "Key users" updated to live accounts; Rahul has no active support account.
- CORE-8 (§5): `import_obd` grants row rebuilt from live (operations + operation_manager canImport, 2026-08-01 grant; dispatcher/support all-false drift now includes canImport).
- CORE-9 (§5): page key `customer_master` → **`customers`**; grants are admin/operation_manager/tint_manager, NOT ops_admin.
- CORE-10 (§5): `attendance_admin` page key row added; `attendance` row notes its no-DB-row design.
- CORE-11 (§7): version chain gains the unnumbered 2026-07-20/30/31 additions (pickEarlyReleased*, billing_settings, billingV2TestUser, invoicedAt/ById + partial index, mo_orders slot intent + lowercase FK name, sku_master_v2 display columns). No version minted — Smart Flow's counter.
- CORE-12 (§7.1): role_master "Roles 1-14" → ids 1-7 + 12-16.
- CORE-13 (§7.1.b): enum list completed (StatusDomain, SlotRuleType; PackCode = 17 real values) — pg_enum verified.
- CORE-14/15 (§7.1.c): sku_master_v2 17 → 19 columns; "skuDisplayName does not exist" bullet inverted to match reality (columns exist, inert).
- CORE-16 (§7.3): `mailMatched` — Support envelope consumer is archived; flag is write-only today; dead `SUPPORT §5` pointer removed.
- CORE-17/18 (§7.3, §7.6): orders billing/early-release columns + mo_orders slot intent documented.
- CORE-19 (§13): hide-filter consumer list rebuilt from live call sites (Floor five feeds + Billing Pending + Tint Summary in; retired Support/Planning/Warehouse out; Picking's deliberate non-application flagged).
- CORE-20 (§13): new landmine — Floor toggle-all/single-Esc-owner (from the unmerged 2026-07-26 action-surfaces draft; FLOOR session owns the full spec).
- CORE-21 (§15): rows for lib/billing/*, lib/dispatch/punch-clock.ts (doc homes pending).
- CORE-22 (§1): OBD pipeline line no longer names the retired Support/Planning steps as live.

## Change log — v92 (2026-08-05, reconciliation FINAL pass — 12b)

- FP-a (§7.8): attendance blocks rewritten from ATTENDANCE v1.3's live-verified list (re-SELECTed 2026-08-05) — three phantom columns out, names corrected, the two OT tables named with pointers.
- FP-b (§7.4): `pickEffectiveClock` + the `resolveArrivalClocks` input guard added to canon (cross-refs IMPORT §12.1b / FLOOR §8).
- FP-c (§3): the HMAC rule line now names the LIVE `auto-import-json-v1` string; `auto-import-v1` marked as the dead v1 handler's.
- FP-d (§4): parser row → the V7 line (repo v7.3.0, live ≥v7.2; MAIL_ORDERS §3 owns the ruling).
- FP-e (§5): `sampling_library` row rebuilt from live (five roles, all canView+canEdit — SELECT 2026-08-05).
- FP-f (§7): **v27.13 MINTED** — the unnumbered 2026-07-20/30/31 addendum is now the numbered entry; §7 heading, header and footer stamps updated; the four in-body "unnumbered" citations renumbered.
- (§6 Rahul: untouched — no owner answer accompanied this pass.)

## Change log — v91 (2026-08-04, IMPORT reconciliation follow-up)

- IMP-1 (§4 tool table, named row only): the Auto-Import row named the wrong file — the live script is **`Auto-Import-v2.ps1`** (pure JSON); `Auto-Import.ps1` "v2.0" is the v1 multipart script with zero batch evidence. Schedule wording replaced with the observed batch window; `F:\` path marked as describing the import PC (unverifiable from here). Evidence + detail: `CLAUDE_IMPORT.md v1.7 §10/§14`.

---

*CORE v160 · Schema v27.85 · OrbitOMS · updated 2026-12-10 — **`app_settings.value` (Schema v27.85, run live by Smart Flow 10 Dec):** a nullable text value for non-flag keys; rows `pod.startFrom` (NULL = POD Tracker not started) and `pod.tripAutoAdd` (off). Prior, v159 (2026-12-10) — **POD Tracker schema (Schema v27.84, run live by Smart Flow 10 Dec):** three new tables `bill_acks` / `bill_ack_events` / `trip_ack_items` (empty, no back-fill), `chk_trip_activity_action` 20 → 22 (`ack_items_added`, `ack_items_removed`), `chk_live_changes_entity` gains `'pod'`, nine live-feed triggers, `live.feed.pod` OFF. Prior, v158 (2026-12-03) — **Stock count batch code (Schema v27.83, run live by Smart Flow 3 Dec):** `stock_audit_lines` gains `batchCode` text NULL (`chk_sal_batch_code`, 1…30 chars), typed, trimmed + upper-cased, absent → NULL / kept. Prior, v157 (2026-12-02) — **Stock count label fields (Schema v27.82, run live by Smart Flow 2 Dec):** `stock_audit_lines` gains `condition` / `mfgMonth` / `mfgYear` / `expiryMonth` / `expiryYear` (all nullable, seven `chk_sal_*` CHECKs); the server accepts them absent so pre-deploy queued entries still save. Prior, v156 (2026-11-19) — **Per-part ship-to schema (Schema v27.81, run live by the owner 19 Nov):** `order_invoices` gains a tri-state `shipToOverride` (NULL = inherit the OBD) + dealer / typed / area columns, 2 FKs (NO ACTION), 5 CHECKs; `ship_to_copies."orderInvoiceId"` (SET NULL); three named relations; §13 landmine (part NULL = INHERIT) + the `orders.shipToOverride` nullable-DDL drift (0 NULL rows). Reverses Model A for ship-to, so ORDER_INVOICES §1 is stale until batch 6. Prior, v155 · Schema v27.80 · updated 2026-11-04 — **Stock count offline queue (Schema v27.79 + v27.80, both run live by Smart Flow, 3 and 4 Nov):** v27.79 (counter list dropped, one `qty`, `stock_audits_one_open_key`) minted retroactively; v27.80 `stock_audit_lines.clientId` (UNIQUE `stock_audit_lines_clientId_key`, the double-save guard) + `countedAt` (the phone's clock); §7.20 rewritten to the live shape; §5 / §13 counter mentions corrected. Prior, v154 (2026-11-02) — **Stock audit tables (Schema v27.78, run live 2026-11-02 by Smart Flow):** `stock_audits` / `stock_audit_counters` / `stock_audit_lines` (§7.20), the second no-trigger exception (§13), page keys `stock_audit_count` / `stock_audit_manage` and the page-key count corrected to 62 (§5). Prior, v153 (2026-10-24) — **SAMPLE mark (Schema v27.77, run live 2026-10-24 by the owner):** `orders.sampleAt` / `sampleById` (FK `orders_sampleById_fkey` ON DELETE SET NULL, relation `OrderSampleBy`, the tenth orders → users FK) — sample / unsample bill actions on Floor and the Tint Manager, SAMPLE badge on Floor, Picking and Tint (sql/2026-10-24-orders-sample.sql). Prior, v152 (2026-10-24) — **Split load phase 1 (Schema v27.76, run live 2026-10-24 by the owner):** `order_invoices` source `'load'` + `"loadParentId"` (composite FK to (id, "orderId"), RESTRICT), 2 CHECKs, UNIQUE (id, orderId), partial index (sql/2026-10-24-split-load-schema.sql); §7 heading fixed. Prior, v151 (2026-10-24) — **`chk_trip_activity_action` 18 → 20 (Schema v27.75, run live 2026-10-24 by the owner):** + `'ship_to_changed'` and `'stops_refreshed'` (sql/2026-10-24-trip-activity-ship-to-refresh.sql). Prior, v150 (2026-10-23) — **Add invoices P5-5 (Schema v27.74, PART 7 + 6c run live 2026-10-23 by the owner):** `trip_bill_copies` / `trip_redeliveries` `"orderInvoiceId"` NOT NULL and the per-OBD `(tripId, orderId)` uniques dropped — one copy and one re-delivery PER INVOICE ROW per trip; re-delivery 86 (…715) added beside 28 (…713) on trip 668; the PART 7 gate list is CLOSED. Prior, v149 (2026-10-19) — **Free-text ship-to (Schema v27.73, run live 2026-10-19 by the owner):** `"shipToText"` + `"shipToAreaId"` on `mo_orders` and `orders` (area required whenever text is set), `trip_drops."shipToText"` with the `t:` branch in `chk_trip_drops_key`, and the new table `ship_to_copies` (private bucket `ship-to-challans`). Prior, v148 (2026-10-19) — **Add invoices 6.1 (Schema v27.72, run live 2026-10-19 by the owner):** `order_status_logs."orderInvoiceIds"` int[] NOT NULL DEFAULT '{}' — the invoice rows a per-invoice hold / release named (writer `lib/order-invoices/hold.ts`, reader `activityForInvoice`). Prior, v147 (2026-10-17) — **Trip Sheets share chips (Schema v27.71, run live 2026-10-17 by Smart Flow):** `sales_officer_master."shareGroup"` (city1 | city2 | upc | project | city_both, NULL = not mapped) and the new table `trip_share_log` (one row per group share; `orderIds` snapshot), with three trip-child live triggers. Prior, v146 — **CI bill-to + SAP ship-to (Schema v27.70, run live 2026-10-17 by Smart Flow, read back 197/197 non-draft filled):** four nullable `text` columns on `ci_returns` (`billToCustomerCode`, `billToCustomerName`, `shipToCustomerCode`, `shipToCustomerName`), written by all four CI create paths and shown on every CI surface and register A/B by the 2026-10-17 owner ruling; `customerName` still snapshots the effective dealer. Prior, v145 (2026-10-15) — **Add invoices P5-2 (Schema v27.69, run live 2026-10-15 by the owner, PART 4 verify rows_true 0 · flag_mismatch 0):** `orders."partlyOnTrip"` boolean NOT NULL DEFAULT false + partial `orders_partly_on_trip_idx` — derived "some invoice on a stop, some on none", written only by `setRowsTrip` in its one `orders.update`, read by Floor arm 3 and the Tint Base cut-off so the board keeps its index plan (rows-based reads measured 60 ms vs 34 ms on the marker). Prior, v144 (2026-10-15) — **The OBD import tag (Schema v27.68, added live 2026-10-15 by the owner):** `orders."isObdImport"` boolean NOT NULL DEFAULT false — TRUE on a bill saved through the Import window's "OBD" paste (rule D.1b off, any shipping point; batch prefix `[obd-paste]`), on create and on re-import; sticky, sole writer `upsertObd` `markObdImport`. Prior, v143 (2026-10-13) — **Live feed for `order_invoice_lines` (Schema v27.67, run live 2026-10-13, verify 6/6):** three join-based functions `live_changes_order_invoice_lines_*` + three AFTER · STATEMENT triggers record entity `order` for the parent OBD through `order_invoices` (lines have no `orderId`), so a save that only moves tins between invoices refreshes every open Floor — needed since Phase 4 commit 1 puts per-invoice tins / litres / kg on the board row. Prior, v142 — **Add invoices lock rule → "split inside the trip"** (no schema change): new rows inherit seq 1's trip and hold; edit / undo only while all rows share one state; dispatched or any CI refused; copy / re-delivery links never block, their row is never deleted. first version of v27.66 code refused splitting any row on a trip/held/copied (3,679 of 3,728 blocked); owner chose 'split inside the trip — new rows inherit the OBD's trip and hold'. Do not revert. Prior, v141 (2026-10-12) — **v27.66 (Add invoices, the row is the dispatch unit):** `order_invoices` gains tripDropId / isHeld / heldAt / heldById / isDispatched / dispatchedAt / dispatchedById (back-filled for unsplit OBDs), copies / re-deliveries / CI gain `orderInvoiceId` ON DELETE RESTRICT, three trip live triggers; run live 2026-10-12 by the owner (PARTS 1, 2, 5, 3, 4, 6a, 8). Save used to delete + re-create manual rows; since v27.66 it edits in place — do not revert (RESTRICT FKs). Prior, v140 (2026-10-10) — **v27.65 (Add invoices live feed):** three statement-level `live_changes` child triggers on `order_invoices` (entity `order`, parent `orderId`), run live 2026-10-10 by the owner, verify 3/3; recorded in the chain and added to §13's trigger list. `order_invoice_lines` gets none on purpose (no `orderId`; every save / undo also writes `order_invoices`). Prior, v139 (2026-10-10) — **v27.64 (SO live-feed triggers):** nine statement-level `live_changes` config triggers on `sales_officer_master`, `sales_officer_aliases` and `customer_sales_officers` (the `route_master` shape, existing `live_changes_config_*` functions), run live 2026-10-10, verify 9/9; recorded in the chain and the §13 trigger list — `customer_sales_officers` had been read by Floor since 2026-10-06 with no trigger, gap closed. Prior, v138 (2026-10-10) — **v27.63 (Add invoices, Phase 1 — data only):** new tables `order_invoices` (every order has a seq-1 `sap` row mirroring `orders.invoiceNo`/`invoiceDate`; identity UNIQUE (orderId, seq)) and `order_invoice_lines` (split OBDs only), run live 2026-10-10 and back-filled 18,109 rows; written on every order create and invoice fill by `lib/order-invoices/sap-row.ts`, read by nothing yet, no live_changes trigger until a screen reads them; §7.3 lists both. orders.invoiceNo stays the SAP invoice; order_invoices seq 1 mirrors it. Prior, v137 (2026-10-10) — **v27.62 (sales officer aliases):** `sales_officer_master."displayName"`, the IMMUTABLE `so_alias_key(text)` and the `sales_officer_aliases` dictionary (normalised spelling → master row), run live 2026-10-10 and recorded in the chain and §7.1; no live_changes trigger until a screen reads it. Prior, v136 (2026-10-09) — **NTS Trips: 16 columns** (Diesel Amt, Trip Note; §12 Reports; no schema change). Prior, v135 (2026-10-09) — NTS Trips report. Prior, v134 (2026-10-07) — **v27.61 (Billing Print "Copy inv"):** `chk_trip_bill_copies_kind` gains `'invoice'` — billing copies invoice numbers of bills that have one, any picking state, held included, and the row counts toward Done like an OBD copy; run live 2026-10-07 as one guarded DO block, recorded in the chain, §7.16 and `schema.prisma`. Prior, v133 — **v27.60 (Challan Orders slice 1):** `orders."isChallanOrder"` / `"challanOrderId"` + the first three CHECKs on `orders`, table `challan_order_so_links`, the terminal stage `challan_linked` (workflowStage, not dispatchStatus) — run live by the owner 2026-10-06, recorded in the chain, §7.3, §13 and `schema.prisma`. Prior, v132 — **v27.59 (Floor SO column index):** `mo_orders_soNumber_idx`, a full btree on `mo_orders."soNumber"` (run by hand 2026-10-06), recorded in the chain, §7.6 and `schema.prisma`. Prior, v131 — **v27.58 (article no. on Approve):** `pick_assignments."articleCount"` integer NULL + `chk_pick_assignments_article_count` (1–999); §7.4's "every column is snake_case" corrected. Prior, v130 — **v27.57 (Orbit customers):** sequence `orb_customer_code_seq` (by hand, 2026-10-05), `customer_type_master` row 7 "Transporter", the ORB code rule on `delivery_point_master` (unique index already live, no DDL); §13 `$transaction` list re-counted. Prior, v129 — **v27.56 (Billing Print v2, data layer):** `trip_bill_copies` (one row per trip + bill whose OBD billing copied; UNIQUE (tripId, orderId) is the race guard), `trips.billingDoneAt/ById` (FK stored lowercase `trips_billingdonebyid_fkey`), `chk_trip_activity_action` → 18 values, three live-feed triggers, and the `invoices_copied` backfill — run live 2026-10-05 (`sql/2026-10-05-billing-print-v2.sql`). Print v2 drops "never a partial set" and the take-back lock on purpose — do not restore. Prior, v128 (2026-10-04) — **Freight Report (no schema change):** §12 Reports names the popup's three Trip reports and the Freight Report's kind order and date fallbacks. Prior, v127 (2026-10-04) — **v27.55 (freight manual dispatch time):** `freight_trips.manualDispatchAt` timestamptz(6) NULL, run by hand and verified 2026-10-04; required on every freight create/edit save, and Floor's PATCH now refuses a save that leaves its own `manualDispatchAt` null. Prior, v126 (2026-10-04) — **v27.54 (trip diesel + manual dispatch time):** `trips.dieselAmount` numeric(10,2) and `trips.manualDispatchAt` timestamptz(6), both nullable, plus `chk_trips_diesel_amount_nonneg`, run by hand 2026-10-04; the manual time is reports-only and never writes `dispatchedAt` or status; §7.16 updated. Prior, v125 (2026-10-03) — **v27.53 (trip re-delivery):** new table `trip_redeliveries`, `chk_trip_activity_action` 14 → 16 (`redelivery_added`, `redelivery_removed`), three live-feed triggers, run live 2026-10-03 11:25 IST (`sql/2026-10-03-trip-redelivery.sql`); §7.16 gains its row. Prior, v124 (2026-10-03) — **v27.52 (picking Direct Loading):** `orders.directLoadedAt/ById`, run live 2026-10-03 (`sql/2026-10-03-orders-direct-loaded.sql`). Prior, v123 (2026-10-03) — **Freight Trips canon (no schema change):** §3 and §10 name the two `<UniversalHeader />` exceptions (`/floor`, `/freight-trips`); §12 gains a Freight Trips entry → `CLAUDE_FREIGHT_TRIPS.md`. Prior, v122 (2026-10-02) — **v27.51 (Freight Trips):** `freight_trips`, `freight_trip_bills`, `freight_trip_activity`, run live 2026-10-02 (`sql/2026-10-02-freight-trips.sql`); no `live_changes` trigger by decision (§13). Prior, v121 (2026-10-02) — **v27.50 (who held a mail order):** `mo_orders.heldAt/heldById`, run live 2026-10-01 (`sql/2026-10-01-mo-orders-held-by.sql`). Prior, v120 (2026-10-01) — **v27.49 (SO drafts + favourites per SO):** `so_saved_drafts`, `so_live_drafts`, `so_fav_products`, `so_starred_dealers`, run live 2026-09-30 (`sql/2026-09-30-so-drafts-favourites.sql`, relabelled from its drafted v27.48). Prior, v119 (2026-09-30) — **v27.48 applied live** 2026-09-30 20:16 IST (75 triggers, TEST OK 6/0); tint step 3 server narrowing (`?screen=tint`, `live.feed.tint`, default off). Prior, v118 (2026-09-30) — **Live feed for Tint (challan trigger):** v27.48 (3 `trg_live_changes_delivery_challans_*` triggers → entity `order`; no CHECK change; independent of v27.47; SQL committed, PENDING — not yet applied). Prior, v117 (2026-09-30) — **Live feed for Billing (2b-i):** v27.47 (`chk_live_changes_entity` widened to `mail_order` + `so_tag`; 9 `trg_live_changes_*` triggers on `mo_orders`, `so_tags`, `pick_findings`; SQL committed, applied to live: pending). Prior, v116 (2026-09-30) — **Live feed step 4:** v27.46 (69 `trg_live_changes_*` triggers on 23 screen tables + the partial `order_status_logs_cancelled_created_idx`; SQL committed, applied to live: pending). Prior, v115 (2026-09-30) — **Live feed step 1:** v27.45 (`live_changes` + `live_feed_meta`, three statement triggers on `orders` that never fail the write; SQL `sql/2026-09-30-live-changes.sql` committed, applied to live: pending; nothing reads it yet) and v27.44 marked applied live 2026-09-30. Prior, v114 (2026-09-30) — **Access notebook triggers:** v27.44 (`bump_access_version()` + six `trg_access_version_*` triggers, `ACCESS_VERSION` / `ACCESS_CACHE` rows; SQL `sql/2026-09-30-access-notebook.sql`, applied live 2026-09-30 ~00:30 IST). Prior, v113 (2026-09-29) — **Sales-officer OTP login tables:** v27.43 (`so_order_access`, `so_login_codes`, `so_sessions`; run live and verified 2026-09-29, `sql/2026-09-29-so-login-tables.sql`); SO login is deliberately separate from NextAuth. Prior, v112 (2026-09-27) — **Billing Pick delete table:** v27.42 (`pick_delete_decisions`, run live and verified 2026-09-27, `docs/prompts/drafts/2026-09-27-pick-delete-table.sql`; live CHECK/index text quoted in the chain), plus the `idx_orders_sonumber` drift note in §7.12. Prior, v111 (2026-09-24) — **Billing CI/Hand marks:** v27.41 (`mo_orders.billOnlyAt/ById` + `handAt/ById`, `orders.handAt/ById`, `so_tags.fromMailOrder`, `trips.isHand`, partial index `mo_orders_billOnly_soNumber_idx`; run live and verified 2026-09-24, `sql/2026-09-24-billing-mo-actions.sql`), plus the known-gap line for the two unminted 2026-09-21 SQL files. Prior, v110 (2026-09-22) — **CI source 'floor':** v27.40 (`chk_ci_returns_source` + `'floor'`, run live 2026-09-22, recorded in `sql/2026-09-22-ci-source-floor.sql`). Prior, v109 (2026-09-22) — **SO tags:** v27.39 (`so_tags`, `so_tag_matches`, `chk_ci_returns_source` + `auto_bill_only`, `billing_telephonic` all-false access rows) run live and verified 2026-09-22; the tab that uses them is not built. Prior, v108 (2026-09-21) — **load plan v2 (step 2):** v27.38 (`load_plan_area_rate`, `load_plan_area_pair`, eight new Upcountry config keys) recorded on the day, not yet run live; §7.19 added with the rates-never-reach-the-browser rule and the new-area defaults. Prior, v107 (2026-09-19): **load plan config:** v27.37 (`load_plan_config`) recorded on the day, not yet run live, and §7.18 added. Prior, v106 (2026-09-19): **route clubs:** v27.36 minted on the day (`route_clubs` + `route_club_members`) and §7.17 added. Prior, v105 (2026-09-19): **canon sweep batch C1: eleven schema versions minted (v27.25 … v27.35) and §7.16 added for the trip module and `app_settings`; §5 brought to the 39 `PageKey`s; §12/§13/§15 reconciled to code and the 2026-09-18 live read.** Change log entry above. Prior, v104 (2026-09-08, second pass, same day) — **§4 gains the production database runtime settings, which had never been written down anywhere**, and §7.11 is corrected on both halves of what it said. **Slow queries are now logged** (`log_min_duration_statement = '2000'` on `postgres` AND `authenticator`) and **the app's role finally has a `statement_timeout`** (`'30s'` on `postgres`) — it had NONE while anon/authenticated/authenticator carried 3s/8s/8s, and a **300-second query appears in the 2026-09-07 outage log**. Both set at ROLE level because `ALTER DATABASE … SET` is REFUSED on Supabase; the escape hatch for maintenance is `SET statement_timeout = 0;` first, in the same tab. 🔴 **New landmine with its own line: restarting Supabase WIPES `pg_stat_statements`** — on 2026-09-07 the restart destroyed the only record of which query was slow, and the outage is unexplained as a direct result. Capture the diary BEFORE the restart. §4's depot-tools table also gains `Pull-TripReport.ps1`, which had never been listed in it. **§7.11 corrected twice over:** `sourceId` does **NOT** "change per pull" (74/74 identical across two live cycles; 6,779 rows, 6,779 distinct ascending ids) — that was the premise the entire 2026-07-06 delete-and-refill design rested on, and it also sat in `CLAUDE_TRIP_REPORT.md §2/§3`, fixed in the same pass; and the function is no longer "an atomic per-day delete+insert, not a row-level upsert" — since v27.24 it **is** a row-level upsert gated on `rowHash`. Column count 38 → **39**, live index names recorded (`trip_report_disdate_idx`, `trip_report_tripno_idx` — neither is Prisma's default and neither carries a `map:` yet), and the rule that matters most restated where a reader will hit it: **`fetchedAt` now means the data changed; `mirror_heartbeat."lastRunAt"` means the puller ran.** `docs/CLAUDE_TRIP_REPORT.md` goes to **v1.2 · Schema v27.24** in the same commit with all ten §8 corrections applied; `docs/ROADMAP.md`'s 38-column line corrected. **Schema stamp UNCHANGED at v27.24** — this pass is documentation only, no SQL and no schema edit. Prior, v103 (2026-09-08): **v27.24 MINTED, and minted ON THE DAY.** The trip mirror stopped rewriting unchanged rows: `trip_report."rowHash"` (md5 of the incoming row minus `sourceId`), a new `mirror_heartbeat` table, a new `trip_mirror_ping()`, and `mirror_trip_report_today` REPLACED in place — the temporary table gone, delete-and-refill replaced by a hash-gated upsert plus a delete of only what the batch no longer contains. SQL applied in the Supabase SQL Editor and verified 2026-09-08; this commit is the repo catching up to the database. The old body rewrote ~100 rows every ~62s round the clock (13,555 inserts / 13,438 deletes / **0 updates**) and created and dropped a 37-column temporary table ~1,390 times a day; steady state now writes nothing. 🔴 **One canonical claim was measured FALSE in the same pass and it was the premise the design turned on:** `CLAUDE_TRIP_REPORT.md §2/§3` say NTS reissues `sourceId` on every pull — it does not (74/74 identical across two live cycles; 6,779 rows, 6,779 distinct ids, ascending by date, no cross-day overlap). Had it been true, a frozen unchanged row could have collided with a new row on `trip_report_pkey` and the whole upsert approach would have been unsafe. Two unguarded edges in the old function were closed with it: the IST-midnight `max("disDate")` collision that would fail an entire cycle, and the NULL-`disDate` row that was insertable but never deletable. The return value stays the **deduped** count, not the changed count, so the untouched puller keeps logging `mirrored N rows for today` rather than a `0` indistinguishable from failure. ⚠ **The PowerShell side is Phase B and is BLOCKED on an unidentified host** — the live puller is not on this machine, which has no such process, no scheduled task, and a `log.txt` seven days stale while production took a write every 62 seconds. ⚠ **`CLAUDE_TRIP_REPORT.md` is NOT edited in this pass**: it owes ten corrections (puller path, the undocumented `modi_inv='FRT'` filter, the real 61–65s cadence, the two live index names, the `sourceId` falsehood, and more), listed in §8 of `docs/prompts/archive/2026-09/code-resume-2026-09-08-trip-mirror-rewrite.md`. Its schema stamp is still v27.13 and that is NORMAL, not a defect (router §4). Prior, v102 (2026-09-06): **the 2026-09-06 Tint and master-data conversions recorded** (`cd0ed055` → `fbbe30bd`, seven commits, all pushed). **Schema stamp UNCHANGED at v27.23: nothing schema-side moved.** Those seven commits ran no SQL, altered no table and touched no column — they moved gates from job titles to the ticks `user_page_access` has held since 2026-09-04, so §7 needed no edit and the stamp stays where it is. **§5 gains `ROLE_HREF_OVERRIDES` as a documented mechanism**: the same tick resolves to three different URLs by primary job title, and **11 of the 12 master-data pages render the SAME COMPONENT** — `/tint/manager/customers` uses `CustomersSplitView` exactly as `/admin/customers` does, so the three route groups are duplication, not variation. The stale "richer split view" sentence is corrected **and relocated** — it is a code comment at `lib/permissions.ts:117` and a ROADMAP bullet, both describing the *retired Support* copies; it was never in this §5, and the 2026-09-06 gate report that said it was is wrong on the location. §5 also records, SELECT-verified, that **the four `/dispatcher/*` master-data screens are reachable through the UI by NOBODY** — including by all three holders of the `dispatcher` role, who hold none of the four ticks — which is not a contradiction of §12's "they are LIVE": live and reachable are different claims. **§13 gains six entries and corrects one anchor.** 🔴 The three admin GETs (`areas`, `routes`, `sub-areas`) gate on **`customers`/`canEdit`, not `routes_areas`/`canView`, deliberately** — their only caller in the app is the missing-customer sheet on the Tint Manager board, the obvious key is held by the superuser alone and would have broken Chandresh's and Prakash's Assign flow, and *granting* it would have put a Routes admin screen in a tint manager's sidebar because `buildNavItems` reads the same tick. 🔴 **`requireRole` has no admin arm**, so an admin-only account is excluded from any gate whose array does not spell `admin` — it was redirecting the owner off four tint routes. 🔴 **The silent-403 pattern is recorded as ONE systemic issue, not three bugs**: `fetchAll` returns `[]` on any failure so a 403 and "nothing here" are indistinguishable, made worse by `requireRole` failing with a 307 into an HTML page that arrives 200 — three separate silent failures in one week (manual-entry modal, missing-customer dropdowns, the old permissions grid). 🔴 **`prisma/seed.ts` has never heard of `user_page_access` or `isSuperuser`** (grep: zero hits), so a wipe-and-reseed would rebuild the fallback and leave live access empty. Plus `sub-areas` CREATE now being looser than its own EDIT (a parked owner decision, not drift), and a second unswept bypass — `api/reports/tint-summary:33`, which is a multi-clause GRANT rather than a redundant wrapper and still admits Operations User to a report every other tint endpoint now refuses him. The `mrn/photo` anchor corrected from `:169-170` to `:167-168`. Record: `docs/prompts/archive/2026-09/code-update-2026-09-06-tint-and-master-data.md`. Prior, v101 (2026-09-06): **§3 gains one rule: a status STRING is not an enum — import the module vocabulary, never retype the literal.** Most status columns here are plain Prisma `String`s and several carry no CHECK, so a wrong literal is never rejected, it silently matches nothing. `status: { not: "done" }` sat in FOUR live tint routes meaning "not finished" while the real value was `tinting_done` and `"done"` had never been written once — the predicate matched every row ever created (fixed 2026-09-05/06; `CLAUDE_TINT.md §1.4`). §7.3 needed no further edit: its `tint_assignments` status block was already corrected to the verified-live set in `a0f9378b` and nothing since has moved it. Schema stamp UNCHANGED at v27.23 — the Tint Manager board rebuild minted no schema version and every field it added to a payload reads a column that already existed. Prior, v100 (2026-09-04): **THE ACCESS MODEL CHANGED. §5 is rewritten and now opens with a red block: access comes from `user_page_access` (one row per user per page key), a job title is a LABEL and a STARTING TEMPLATE that grants nothing, and `admin` is `users.isSuperuser`. The `ACCESS_SOURCE` panic button — both SQL statements, copy-paste ready — is at the top of §5 because somebody who has never seen it needs to find it in five seconds.** Two schema versions minted: **v27.22** `user_page_access` (§7.14, 1,053 rows = 39 users × 27 keys, parity-checked against the live role system at 0 diffs, which is why the cutover changed nobody's access) and **v27.23** `users.isSuperuser` (§7.15, 1 of 39 users, checked as flag OR role). §12 gains an **Admin → Access** entry, §11 records that `buildNavItems` kept its rule and changed its source — so `navItems[0]` Home must now be re-derived per PERSON, not per role — and §13 gains three landmines: the two-arm superuser rule (one account, and dropping the role arm is the one change that cannot be undone from inside the app), that `role_permissions` must NOT be dropped while the switch can be flipped back because it IS the rollback, and the 22 remaining `role !== "admin"` bypass sites that a second superuser would fall through. Numbers derived from the tree and live SELECTs, not from the brief — which said ~54 `requireRole` calls (58), 21 bypass sites (22) and 2026-08-31 for commit `0f56eede` (2026-08-30). Prior, v99 (2026-09-04): **§7.13 gained a COVERAGE block and §13 a deferral entry; no schema change, so the schema stamp holds at v27.21.** The old §7.13 line said the audit log was "wired at mint — 3 routes … the other 67 are §13"; both numbers were true on 2026-09-01 and neither survived 1b and 1c. The replacement is **derived, not quoted** — `grep -rn "logAdminAction({" app/` returns **43 call sites in 43 files**, one per route, matching 3 (`f00808c1`) + 32 (`e757ba78`/`2207aca4`) + 8 (`c3cf726b`). It also records the two sets that are NOT wired and why they differ: **14** excluded permanently (old `sku_master` family + Shade Master + dispatch-cutoffs — they retire with their screens) and **13** deferred by decision into the Sampling Library / MRN / Tint / Billing conversions, so those files are not edited twice. §13 carries the same warning in the place a later session will actually hit it: an unwired route looks identical whether it was missed or parked, and these were parked. The conventions the 43 share — entity naming, `entityId: null` for bulk, changed-fields-only diffs, one row per bulk run, naming a hidden second write in the summary — are written down for the first time, because until now they lived only in the wired routes. Also recorded: the census's §6c list A says "48 files" and enumerates **49**, which makes the real gap total **71**, not 70 (43 + 14 + 13 + 1 machine path); the draft is left unedited, being a record of its own date. The v27.18 chain entry's "the other 67 remain" clause is marked as history rather than current state. Prior, v98 (2026-09-03): **v27.21 (the CI module: `ci_reason_master` + `ci_returns` + `ci_return_lines`, five CHECKs, `orders_invoiceNo_idx`) MINTED LATE and back-dated to 2026-08-31**, written as a record because it is the SECOND time a module reached production without entering the version chain; `docs/CLAUDE_CI.md` v1.0 is its authority and no §7 block is owed, per the v27.20 ruling for MRN. §5 and §12 gained rows for **both** CI and MRN — neither module was in either index. 🔴 §12 records that `/ci` is URL-only because a `PAGE_NAV_MAP` entry at index ≤ 2 would steal `floor_supervisor`'s Home button from `/picking`. Earlier, in v97 — v27.19 (MRN photos + the `closed` status + `mrn_photos`) and v27.20 (the delivery split: `mrn_lines.deliveryNo` and its per-delivery unique index) recorded in the chain ON THE DAY, which is what the v27.16/17 entry exists to say was not done last time; the "a full §7 block for MRN is still owed" claim retired — `docs/CLAUDE_MRN.md` is now the authority. Earlier in v96: `admin_audit_log` minted (§7.13); the MISSING v27.16/v27.17 MRN entries bridged into the version chain; §5 mail_orders grant corrected (tint_manager is view+edit, live SELECT); three §13 landmines closed or corrected by the Mail Orders write-route fix*
