// lib/import-upsert/tinting.ts
//
// isTinting for an AUTO-IMPORT line, computed on the server. Pure, no DB access.
//
// An exact port of the depot script's Get-Tinting (docs/Powershell/Auto-Import-v3.ps1 :370-378,
// identical in Auto-Import-v2.ps1 :200-208), with ONE deliberate change: the SMU gate is keyed on
// the SMU CODE (via smuNameFromCode → DIVISION_TO_SMU) instead of the name Breakwalls sends, which
// has read "Deco" for every division since 12 Nov 2026. With no code, or a code the map lacks, the
// sent name is used — exactly what the script tested.
//
// The script's rule, ported verbatim:
//   1. SMU not "Decorative Projects" / "Retail Offtake"  → false
//   2. the line's SKU DESCRIPTION, uppercased, CONTAINS any keyword (substring, no word
//      boundary)                                          → true
//   3. otherwise                                          → false
//
// NOT the SAP paths' rule (the Z007 item category). Those paths do not call this.

import { smuNameFromCode } from "./smu-name";

/** The two SMU names the script's gate lets through (Get-Tinting line 1). */
export const TINTING_SMU_NAMES: ReadonlyArray<string> = ["Decorative Projects", "Retail Offtake"];

// 2026-11-27: copied from depot PC Master\tinting-keywords.txt (TINT, GENRIC, GENERIC, GEN).
// The server list is now the source of truth for auto-import. If the PC file changes, update this too.
// Verbatim — GENRIC/GENERIC are redundant under GEN; keep them anyway, the file has them.
export const TINTING_KEYWORDS: ReadonlyArray<string> = ["TINT", "GENRIC", "GENERIC", "GEN"];

export function isTintingLine(
  smuCode:        string | null | undefined,
  sentSmuName:    string | null | undefined,
  skuDescription: string | null | undefined,
): boolean {
  const smu = smuNameFromCode(smuCode, sentSmuName);
  if (smu === null || !TINTING_SMU_NAMES.includes(smu)) return false;
  const upper = (skuDescription ?? "").trim().toUpperCase();
  for (const kw of TINTING_KEYWORDS) {
    if (upper.includes(kw)) return true;
  }
  return false;
}
