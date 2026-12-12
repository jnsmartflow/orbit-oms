# Code update 2026-12-12: VL06G values on the manual SAP import

Canon target: `CLAUDE_IMPORT.md` §3.1, §3.4, §3.5, §5, §8 (rules 1, 1b, 2, 8). No schema change.

**History:** until 2026-12-12 manual import kept only IN53 / LF.

From 2026-12-12 the depot pastes SAP VL06G instead of VL06F: same 19 columns, same order, different
values. Applies to **Paste from SAP** and **SAP file (.xlsx)** only. Auto-import never reaches this code.

## What changed

| # | Value | Rule now | Where |
|---|---|---|---|
| 1 | Shipping point | `IN53` or `2A61`. `DEPOT_SHIPPING_POINT` is now the list `DEPOT_SHIPPING_POINTS`. A delivery that mixes points is still skipped whole | `lib/sap-parser/types.ts`, `group-rows.ts` (D.1b) |
| 2 | Delivery type | `LF` or `ZZLF` (`SALES_DELIVERY_TYPES`). `ZLR` returns still drop | `types.ts`, `group-rows.ts` (D.1), `apply-rules.ts` (`classifyRow`) |
| 3 | Item category | `ZZTN` is a known non-tint category. `Z007` is still the only tint one; `ZZRE` unchanged | `types.ts`, `apply-rules.ts` |
| 4 | Leading zero | A purely numeric Delivery / Reference Document under 10 digits is padded to 10 | `lib/sap-parser/vl06g.ts` (new) |
| 5 | Description | "Â" + non-breaking space, or a stray one, becomes a space; runs of spaces become one | `vl06g.ts` |

- `normaliseVl06gRows` runs on the flat rows BEFORE `groupRows`, so grouping, the existing-order lookup,
  the preload maps and `upsertObd` all use the 10-digit number.
- 🔴 **Returns are not padded.** D.1 finds them by `delivery.length < 10`; a padded 8400xxxx would get
  past it. Their skip entry shows the raw number.
- **The ODB paste is unchanged.** It shares these stages, so the route passes `acceptVl06g: !obdMode`.
  An ODB paste of a VL06G list therefore still drops every ZZLF bill.

## Verified 2026-12-12

- Sample VL06G list (11 rows), before: 0 kept, 11 dropped. After: 6 kept (2 bills), 5 ZLR dropped, no
  warnings. Same result through an `.xlsx` with numeric cells. ODB card: same output before and after.
- Three bills auto-import created on 2026-12-11, re-read in 9-digit form through the real parser and
  `upsertObd({ dryRun: true })`: all matched the existing order, none would be created again.
- VL06F fixture (`scripts/_compare-paste-vs-xlsx.ts`): all checks pass.

## Addendum, same day: tab-separated list, and why the 10:22 paste skipped everything

- **Production was still on the old code.** The Vercel build of `8c7e524b` failed at 07:31 IST, so the old
  LF-only rule ran: 50 rows, 21 OBDs, all 21 `non-LF return` (BATCH-20261212-001 and -002). The commit
  itself builds cleanly. Check the deploy status, not only the push.
- **Tab-separated list now read.** `readPaste` split on "|" only, so SAP's text-with-tabs copy was refused
  with "no header row was found". `splitCells` (`lib/sap-paste/read-paste.ts`) now also splits on tabs:
  one leading tab is dropped, and a row exactly one cell short is read as a blank Batch. Header text
  `DChl` in place of `Dv` was never a problem; that column's title is not checked.
- **Thousands commas.** The paste already read "16,000" as 16000. The `.xlsx` reader gave 16 for a TEXT
  cell; `toNum` (`lib/sap-parser/cells.ts`) now strips commas.
- Today's list: 16 kept, 5 ZLR dropped, SMU resolved from RE / PJ / OF. Open point 1 below is closed for
  lists that carry `DChl`.

## Open

1. **Division.** The sample carries `DP` in column 4, not RE/PJ/DT/OF. `DP` is not in `DIVISION_TO_SMU`,
   so a NEW bill with it gets no SMU: no engine slot, no auto challan. The preview shows
   "unmapped SMU division: DP". An existing bill keeps its SMU.
2. **POD.** `POD_HOME_WAREHOUSE` (`lib/pod/vocab.ts`) is still only `IN53`, and its comment names the old
   constant. A `2A61` bill tagged by the ODB paste would be classed as another depot's. Normal pastes are
   not affected, because that rule also needs `isObdImport`.
