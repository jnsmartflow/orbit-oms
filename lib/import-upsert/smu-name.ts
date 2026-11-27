// lib/import-upsert/smu-name.ts
//
// SMU NAME for the two paths that receive a name AND a code side by side:
// auto-json (processAutoImportRows) and the manual template (handlePreview).
// Pure, no DB access.
//
// 2026-11-27: Breakwalls sends SMU='Deco' for every division since 12 Nov 2026 — name is derived
// from SMU Code. Do not revert to copying hr['SMU'].
//
// Rule: a code in DIVISION_TO_SMU wins → its mapped name. Any other code (e.g. "10", which the
// map deliberately lacks) or no code → the sent name, unchanged, so a genuine "10"/"Deco" bill
// stays "Deco" exactly as production holds it today (SMU_CODE_BY_NAME maps it back to "10").
//
// This is NOT resolveSmuFromDivision: that one returns null for an unknown code, and the two SAP
// paths (.xlsx + paste, via upsertObd) rely on that. It is left untouched.

import { DIVISION_TO_SMU } from "./types";

export function smuNameFromCode(
  smuCode: string | null | undefined,
  sentName: string | null | undefined,
): string | null {
  const code = (smuCode ?? "").trim();
  const mapped = code ? DIVISION_TO_SMU[code] : undefined;
  if (mapped) return mapped.smu;
  const name = (sentName ?? "").trim();
  return name ? name : null;
}
