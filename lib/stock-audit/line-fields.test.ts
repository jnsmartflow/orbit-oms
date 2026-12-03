// lib/stock-audit/line-fields.test.ts — npx tsx --test lib/stock-audit/line-fields.test.ts
//
// The v27.82 label fields (condition, mfg, expiry) against the live CHECKs
// chk_sal_* plus the no-future-mfg rule, and the create / patch meaning of an
// ABSENT key. Pure — no database, no React.
//
// The PATCH cases apply the parsed data onto a stored row with a plain spread,
// which is exactly what Prisma does with the `data` object the route passes
// (a key that is not in it is not written).

import test from "node:test";
import assert from "node:assert/strict";
import {
  BATCH_CODE_MAX,
  EMPTY_LABEL,
  isExpired,
  istMonthIndex,
  labelDiff,
  labelOf,
  normaliseBatchCode,
  parseLineFields,
  type LineFields,
} from "./line-fields";

// 2026-12-02 10:00 IST → the current IST month is Dec 2026.
const NOW = new Date("2026-12-02T04:30:00Z");

const FULL = { condition: "leaky", mfgMonth: 6, mfgYear: 2026, expiryMonth: 5, expiryYear: 2028 };

function ok(r: ReturnType<typeof parseLineFields>): LineFields {
  assert.equal(r.ok, true, r.ok ? "" : `${r.field}: ${r.message}`);
  return (r as { ok: true; data: LineFields }).data;
}

function bad(r: ReturnType<typeof parseLineFields>, field: string): void {
  assert.equal(r.ok, false);
  if (!r.ok) {
    assert.equal(r.field, field);
    assert.ok(r.message.length > 0);
  }
}

test("old body (no new keys) on create → saves, all five NULL", () => {
  const d = ok(parseLineFields({ material: "X1", qty: "5" }, "create", NOW));
  assert.deepEqual(d, { condition: null, mfgMonth: null, mfgYear: null, expiryMonth: null, expiryYear: null, batchCode: null });
});

test("valid full body on create", () => {
  assert.deepEqual(ok(parseLineFields(FULL, "create", NOW)), { ...FULL, batchCode: null });
  for (const c of ["sound", "leaky", "damaged"]) {
    assert.equal(ok(parseLineFields({ condition: c }, "create", NOW)).condition, c);
  }
  // digit strings accepted, as validateQty accepts them
  const d = ok(parseLineFields({ mfgMonth: "06", mfgYear: "2026" }, "create", NOW));
  assert.equal(d.mfgMonth, 6);
  assert.equal(d.mfgYear, 2026);
});

test("explicit null on create → NULL", () => {
  const d = ok(parseLineFields({ condition: null, mfgMonth: null, mfgYear: null, expiryMonth: null, expiryYear: null, batchCode: null }, "create", NOW));
  assert.deepEqual(d, { condition: null, mfgMonth: null, mfgYear: null, expiryMonth: null, expiryYear: null, batchCode: null });
});

test("bad condition rejected", () => {
  for (const c of ["Sound", "LEAKY", "ok", "", 1, true, {}]) bad(parseLineFields({ condition: c }, "create", NOW), "condition");
});

test("bad months rejected (chk_sal_*_month 1…12)", () => {
  for (const m of [0, 13, -1, 1.5, "x", "", true]) {
    bad(parseLineFields({ mfgMonth: m, mfgYear: 2025 }, "create", NOW), "mfgMonth");
    bad(parseLineFields({ expiryMonth: m, expiryYear: 2027 }, "create", NOW), "expiryMonth");
  }
});

test("bad years rejected (chk_sal_*_year 2000…2100)", () => {
  for (const y of [1999, 2101, 26, 2025.5, "20x5"]) {
    bad(parseLineFields({ mfgMonth: 1, mfgYear: y }, "create", NOW), "mfgYear");
    bad(parseLineFields({ expiryMonth: 1, expiryYear: y }, "create", NOW), "expiryYear");
  }
  // the edges pass
  ok(parseLineFields({ mfgMonth: 1, mfgYear: 2000, expiryMonth: 12, expiryYear: 2100 }, "create", NOW));
});

test("half a pair rejected (chk_sal_*_pair), on create AND patch", () => {
  for (const mode of ["create", "patch"] as const) {
    bad(parseLineFields({ mfgMonth: 3 }, mode, NOW), "mfgYear");
    bad(parseLineFields({ mfgYear: 2025 }, mode, NOW), "mfgMonth");
    bad(parseLineFields({ expiryMonth: 3 }, mode, NOW), "expiryYear");
    bad(parseLineFields({ expiryYear: 2028 }, mode, NOW), "expiryMonth");
    bad(parseLineFields({ mfgMonth: 3, mfgYear: null }, mode, NOW), "mfgYear");
    bad(parseLineFields({ expiryMonth: null, expiryYear: 2028 }, mode, NOW), "expiryMonth");
  }
});

test("future mfg rejected (IST month); this month and the past pass", () => {
  bad(parseLineFields({ mfgMonth: 1, mfgYear: 2027 }, "create", NOW), "mfgMonth");
  ok(parseLineFields({ mfgMonth: 12, mfgYear: 2026 }, "create", NOW));
  ok(parseLineFields({ mfgMonth: 11, mfgYear: 2026 }, "create", NOW));
  // Future EXPIRY is normal.
  ok(parseLineFields({ expiryMonth: 12, expiryYear: 2030 }, "create", NOW));
});

test("IST month boundary: 30 Nov 19:00 UTC is already 1 Dec in IST", () => {
  const lateNovUtc = new Date("2026-11-30T19:00:00Z");
  assert.equal(istMonthIndex(lateNovUtc), 2026 * 12 + 12);
  ok(parseLineFields({ mfgMonth: 12, mfgYear: 2026 }, "create", lateNovUtc));
});

const STORED = { qty: 10, condition: "damaged", mfgMonth: 4, mfgYear: 2026, expiryMonth: 4, expiryYear: 2028 };

test("PATCH with qty only → no label key in the data, stored values kept", () => {
  const d = ok(parseLineFields({ material: "X1", qty: "12" }, "patch", NOW));
  assert.deepEqual(d, {});
  assert.deepEqual({ ...STORED, qty: 12, ...d }, { ...STORED, qty: 12 });
});

test("PATCH with explicit null clears; other absent keys kept", () => {
  const d = ok(parseLineFields({ qty: "10", condition: null, expiryMonth: null, expiryYear: null }, "patch", NOW));
  assert.deepEqual(d, { condition: null, expiryMonth: null, expiryYear: null });
  assert.deepEqual({ ...STORED, ...d }, { ...STORED, condition: null, expiryMonth: null, expiryYear: null });
});

test("PATCH with a new value replaces only that field", () => {
  const d = ok(parseLineFields({ condition: "sound" }, "patch", NOW));
  assert.deepEqual({ ...STORED, ...d }, { ...STORED, condition: "sound" });
});

test("undefined counts as absent (JSON never sends it, but a spread can)", () => {
  assert.deepEqual(ok(parseLineFields({ condition: undefined, mfgMonth: undefined }, "patch", NOW)), {});
});

// ── Expiry must be later than mfg (owner, 2026-12-02) ───────────────────────

test("create: expiry later than mfg passes; same month or earlier rejected", () => {
  ok(parseLineFields({ mfgMonth: 6, mfgYear: 2026, expiryMonth: 7, expiryYear: 2026 }, "create", NOW));
  ok(parseLineFields({ mfgMonth: 12, mfgYear: 2025, expiryMonth: 1, expiryYear: 2026 }, "create", NOW));
  bad(parseLineFields({ mfgMonth: 6, mfgYear: 2026, expiryMonth: 6, expiryYear: 2026 }, "create", NOW), "expiryMonth");
  bad(parseLineFields({ mfgMonth: 6, mfgYear: 2026, expiryMonth: 5, expiryYear: 2026 }, "create", NOW), "expiryMonth");
  bad(parseLineFields({ mfgMonth: 1, mfgYear: 2026, expiryMonth: 12, expiryYear: 2025 }, "create", NOW), "expiryMonth");
});

test("create: only one of mfg / expiry set → no comparison", () => {
  ok(parseLineFields({ mfgMonth: 6, mfgYear: 2026 }, "create", NOW));
  ok(parseLineFields({ expiryMonth: 1, expiryYear: 2021 }, "create", NOW));
});

test("patch: a body sending only expiry is checked against the STORED mfg", () => {
  bad(parseLineFields({ expiryMonth: 3, expiryYear: 2026 }, "patch", NOW, STORED), "expiryMonth");
  ok(parseLineFields({ expiryMonth: 5, expiryYear: 2026 }, "patch", NOW, STORED));
});

test("patch: a body sending only mfg is checked against the STORED expiry", () => {
  bad(parseLineFields({ mfgMonth: 10, mfgYear: 2026 }, "patch", NOW, { ...STORED, expiryMonth: 9, expiryYear: 2026 }), "expiryMonth");
  ok(parseLineFields({ mfgMonth: 10, mfgYear: 2026 }, "patch", NOW, STORED));
});

test("patch: clearing mfg removes the comparison; qty-only edit is not re-checked into failure", () => {
  ok(parseLineFields({ mfgMonth: null, mfgYear: null, expiryMonth: 1, expiryYear: 2020 }, "patch", NOW, STORED));
  ok(parseLineFields({ qty: "3" }, "patch", NOW, STORED));
});

// ── Phone helpers ───────────────────────────────────────────────────────────

test("labelOf: an old line with none of the keys reads as empty", () => {
  assert.deepEqual(labelOf({ id: 1, material: "X", qty: 3 }), EMPTY_LABEL);
  assert.deepEqual(labelOf(null), EMPTY_LABEL);
  assert.deepEqual(labelOf({ condition: "bogus", mfgMonth: 13, mfgYear: "2026" }), EMPTY_LABEL);
  assert.deepEqual(labelOf(FULL), { ...FULL, batchCode: null });
  // half a pair reads as empty (the server would refuse it on every send)
  assert.deepEqual(labelOf({ mfgMonth: 13, mfgYear: 2026 }), EMPTY_LABEL);
  assert.deepEqual(labelOf({ expiryYear: 2028 }), EMPTY_LABEL);
});

test("labelDiff: only changed keys; a pair travels whole; clearing sends null", () => {
  const before = labelOf(FULL);
  assert.deepEqual(labelDiff(before, before), {});
  assert.deepEqual(labelDiff(before, { ...before, condition: "sound" }), { condition: "sound" });
  assert.deepEqual(labelDiff(before, { ...before, mfgMonth: 7 }), { mfgMonth: 7, mfgYear: 2026 });
  assert.deepEqual(labelDiff(before, { ...before, expiryMonth: null, expiryYear: null }), { expiryMonth: null, expiryYear: null });
});

test("isExpired: before the current IST month only", () => {
  assert.equal(isExpired(11, 2026, NOW), true);
  assert.equal(isExpired(12, 2026, NOW), false); // this month — not yet
  assert.equal(isExpired(1, 2027, NOW), false);
  assert.equal(isExpired(null, null, NOW), false);
});

// ── v27.83 batch code (chk_sal_batch_code: NULL or length 1…30) ──────────────

test("batch code: no key on create → NULL (old queued entries still save)", () => {
  assert.equal(ok(parseLineFields({ material: "X1", qty: "5", condition: "sound" }, "create", NOW)).batchCode, null);
});

test("batch code: trimmed, then UPPER-cased", () => {
  assert.equal(ok(parseLineFields({ batchCode: "  t2026 " }, "create", NOW)).batchCode, "T2026");
  assert.equal(ok(parseLineFields({ batchCode: "0801" }, "create", NOW)).batchCode, "0801"); // a string — zeros kept
  assert.equal(ok(parseLineFields({ batchCode: "ab-12/x" }, "patch", NOW)).batchCode, "AB-12/X");
});

test("batch code: blank after the trim → NULL; explicit null → NULL", () => {
  assert.equal(ok(parseLineFields({ batchCode: "   " }, "create", NOW)).batchCode, null);
  assert.equal(ok(parseLineFields({ batchCode: "" }, "create", NOW)).batchCode, null);
  assert.equal(ok(parseLineFields({ batchCode: null }, "create", NOW)).batchCode, null);
});

test("batch code: 30 characters pass; 31 rejected on create and patch with a clear message", () => {
  assert.equal(BATCH_CODE_MAX, 30);
  assert.equal(ok(parseLineFields({ batchCode: "A".repeat(30) }, "create", NOW)).batchCode, "A".repeat(30));
  // surrounding spaces do not count
  assert.equal(ok(parseLineFields({ batchCode: ` ${"A".repeat(30)} ` }, "create", NOW)).batchCode, "A".repeat(30));
  bad(parseLineFields({ batchCode: "A".repeat(31) }, "create", NOW), "batchCode");
  bad(parseLineFields({ batchCode: "A".repeat(31) }, "patch", NOW), "batchCode");
  const r = normaliseBatchCode("A".repeat(31));
  assert.equal(r.ok, false);
  if (!r.ok) assert.match(r.message, /30 characters/);
});

test("batch code: not text → rejected", () => {
  bad(parseLineFields({ batchCode: 801 }, "create", NOW), "batchCode");
  bad(parseLineFields({ batchCode: true }, "patch", NOW), "batchCode");
});

test("batch code PATCH: qty only KEEPS the stored code; explicit null CLEARS it", () => {
  const stored = { ...STORED, batchCode: "T2026" };
  const keep = ok(parseLineFields({ material: "X1", qty: "12" }, "patch", NOW, STORED));
  assert.equal("batchCode" in keep, false);
  assert.deepEqual({ ...stored, qty: 12, ...keep }, { ...stored, qty: 12 });
  const clear = ok(parseLineFields({ qty: "12", batchCode: null }, "patch", NOW, STORED));
  assert.deepEqual(clear, { batchCode: null });
  assert.equal({ ...stored, ...clear }.batchCode, null);
});

test("batch code phone helpers: labelOf normalises / empties; labelDiff sends only a change", () => {
  assert.equal(labelOf({ batchCode: " b12 " }).batchCode, "B12");
  assert.equal(labelOf({ batchCode: "X".repeat(31) }).batchCode, null);
  assert.equal(labelOf({ batchCode: 12 }).batchCode, null);
  const before = labelOf({ ...FULL, batchCode: "B12" });
  assert.deepEqual(labelDiff(before, before), {});
  assert.deepEqual(labelDiff(before, { ...before, batchCode: "B13" }), { batchCode: "B13" });
  assert.deepEqual(labelDiff(before, { ...before, batchCode: null }), { batchCode: null });
});
