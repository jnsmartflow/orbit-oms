# code-update-2026-11-26 — `/masters` quick fix: tick-gated Customers + Vehicles for non-admin users

**Status:** SHIPPED — commit `548105b4` on main (verify against `git log` at consolidation, per session-end rule 9). Owner smoke-tested by hand 2026-11-26: all checks passed.
**Merge targets at consolidation:** `CLAUDE_CORE.md §5` (access model / `ROLE_HREF_OVERRIDES`), `§12` (routes), `ROADMAP.md` (restructure entry below), `CLAUDE.md` router (new `app/(masters)/` route group).

---

## 1. Problem

A non-admin (primary role `billing_operator`) given the `customers` / `vehicles` ticks on `/admin/access` clicked the sidebar item and landed on `/unauthorized`.

## 2. Root cause (diagnosis 2026-11-26)

- `buildNavItems` (`lib/permissions.ts`) picks the master-data href by **primary job title**. `ROLE_HREF_OVERRIDES` only has `tint_manager`, `operation_manager`, `dispatcher`. Every other role falls through to `/admin/*`.
- `app/(admin)/admin/layout.tsx:16` runs `requireSuperuser` — admits superuser or admin role only. So the page's own tick check (`checkPermission(customers, canView)`) was never reached.
- Behind that: vehicles `[id]` PATCH and every `/import` route were `requireSuperuser`, and used `redirect()` inside an API handler (client got HTML, not a 403).
- ⚠ The `/admin` layout gate must **not** be loosened: ~20 admin pages (users, roles, settings/hide, system-config, slots, slot-rules, dispatch-cutoffs, removed-orders, load-plan-check, tint-manager, import, and the minor master lists) have **no gate of their own** and rely on it entirely. Only `access`, `permissions`, `so-access` also check in-page.

## 3. What shipped

| File | Change |
|---|---|
| `app/(masters)/layout.tsx` | **New route group.** Session required (else `/login`); no role or tick check; draws the role sidebar (same pattern as the mail-orders layout). |
| `app/(masters)/masters/customers/page.tsx` | New. `checkPermission(customers, canView)` else `/unauthorized`. Renders `CustomersSplitView`; `canEdit` / `canImport` from the person's ticks; `allowOrbitCreate` only for superuser. |
| `app/(masters)/masters/vehicles/page.tsx` | New. `checkPermission(vehicles, canView)`. Renders `VehiclesTable` with `canEdit` / `canImport` from ticks. |
| `lib/permissions.ts` | `NavUserFlags` gains optional `isSuperuser`. New `MASTERS_HREF_DEFAULTS` (customers + vehicles only). `buildNavItems` href order: role override → `/admin/*` for admin/superuser → `/masters/*`. |
| `app/api/admin/vehicles/[id]/route.ts` | PATCH: `requireSuperuser` → `vehicles.canEdit`. |
| `app/api/admin/vehicles/import/route.ts` | POST: `requireSuperuser` → `vehicles.canImport`. |
| `app/api/admin/customers/import/route.ts` | POST: `requireSuperuser` → `customers.canImport`. `ORB-` codes still rejected row by row — import cannot create Orbit customers. |

All three APIs now return JSON **401** (no session) / **403** (missing tick) — no `redirect()`. Each carries: *"Tick-gated 2026-11-26 (was requireSuperuser). Do not revert."* Both import ticks are grantable on `/admin/access` (`ACTION_PAGES.canImport`).

**Unchanged on purpose:** `/admin` layout gate; Orbit-customer create in customers POST (still superuser-only); `/tint/manager/*`; `/dispatcher/*`; SKUs and Routes/Areas hrefs and APIs.

### Sidebar href for Customers / Vehicles after this change

| Primary role | Href |
|---|---|
| admin, superuser | `/admin/customers`, `/admin/vehicles` (unchanged) |
| tint_manager, operation_manager | `/tint/manager/*` (unchanged) |
| dispatcher | `/dispatcher/*` (unchanged — opens with no sidebar, older `CustomersTable`) |
| billing_operator, operations, logistics, ops_admin, floor_supervisor, picker, support, tint_operator | `/masters/customers`, `/masters/vehicles` |

Side effect: only the `/masters` layout passes `isSuperuser`. The `/import` layout passes no role, so an admin there sees `/masters/*` links — harmless, those pages admit admin.

## 4. Still open (→ ROADMAP)

- [ ] **SKUs and Routes/Areas** — a non-admin with those ticks still gets `/unauthorized`. Also: skus/routes/areas/sub-areas `[id]` PATCH + imports and the 3 SKU-sheet reference GETs are still `requireSuperuser`. `/admin/skus`, `/admin/routes`, `/admin/vehicles` pass no `canEdit`/`canImport` (buttons default to shown); Areas/Sub-areas tables take no permission props; `/admin/sub-areas` page has no gate. Left for the restructure.
- [ ] 🔴 **Per-person access restructure (owner decision 2026-11-26).** Every page, button and action gets its own tick, grouped; job title stops deciding access anywhere (`ROLE_HREF_OVERRIDES`, `ROLE_REDIRECTS`, `requireRole`, client role allow-lists). `/admin` stays system-only, and each admin page gets its own superuser check (second lock). One address per screen — `/masters/*` is the first instance; `/admin`, `/tint/manager`, `/dispatcher` master-data copies redirect then archive (retirement playbook). Starts with a full read-only discovery session — brief drafted 2026-11-26, not yet run. Supersedes ROADMAP "P2 — The four `/dispatcher/*` master-data screens: retire them" and folds in "Step 7: landing page per user".
- [ ] Fix the stale comment at `lib/permissions.ts:127` in the restructure pass (already in ROADMAP).
