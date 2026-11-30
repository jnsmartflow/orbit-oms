// npx tsx --test lib/floor/hold-divisions.test.ts — On hold by division (2026-11-30)
import { test } from "node:test";
import assert from "node:assert/strict";
import { buildHoldDivisions, divisionLabel, holdDivisionKey, segmentWidths } from "./hold-divisions";
import type { FloorHoldRow } from "./types";

let nextId = 1;
function row(p: { smuCode: string | null; litres: number | null; kg?: number | null; stopKey: string; gift?: boolean; held?: string }): FloorHoldRow {
  const id = nextId++;
  return {
    orderId: id,
    obdNumber: `OBD${id}`,
    smuCode: p.smuCode,
    volumeLitres: p.litres,
    weightKg: p.kg === undefined ? (p.litres ?? 0) * 1.3 : p.kg,
    isGift: p.gift ?? false,
    stopKey: p.stopKey,
    dealerName: p.stopKey,
    heldSince: p.held ?? "2026-11-29T05:00:00.000Z",
    invoiceRows: [],
  } as unknown as FloorHoldRow;
}

const sum = (xs: number[]) => xs.reduce((s, x) => s + x, 0);

test("76, 10 and null share the Other band; 70/74/77 their own", () => {
  assert.equal(holdDivisionKey({ smuCode: "70" }), "70");
  assert.equal(holdDivisionKey({ smuCode: "74" }), "74");
  assert.equal(holdDivisionKey({ smuCode: "77" }), "77");
  assert.equal(holdDivisionKey({ smuCode: "76" }), "other");
  assert.equal(holdDivisionKey({ smuCode: "10" }), "other");
  assert.equal(holdDivisionKey({ smuCode: null }), "other");
  assert.equal(holdDivisionKey({}), "other");
});

test("divisions and dealers sorted by litres; totals are the sum of the divisions", () => {
  const rows = [
    row({ smuCode: "70", litres: 100, stopKey: "a" }),
    row({ smuCode: "70", litres: 300, stopKey: "b" }),
    row({ smuCode: "70", litres: 50, stopKey: "a" }),
    row({ smuCode: "74", litres: 900, stopKey: "c" }),
    row({ smuCode: "76", litres: 20, stopKey: "d" }),
    row({ smuCode: null, litres: 10, kg: null, stopKey: "e" }),
    row({ smuCode: "77", litres: 0, gift: true, stopKey: "f" }),
  ];
  const v = buildHoldDivisions(rows);
  assert.deepEqual(v.divisions.map((d) => d.key), ["74", "70", "other", "77"]);
  assert.deepEqual(v.divisions[1].groups.map((g) => g.key), ["b", "a"]);
  assert.equal(v.total.obds, 7);
  assert.equal(v.total.litres, 1380);
  assert.equal(sum(v.divisions.map((d) => d.obds)), v.total.obds);
  assert.equal(sum(v.divisions.map((d) => d.litres)), v.total.litres);
  assert.equal(v.total.kgUnknown, 1);
  assert.ok(Math.abs(sum(v.divisions.map((d) => d.pct)) - 100) < 1e-9);
});

test("segment widths: ≥ min, sum 100, proportional above the min", () => {
  const w = segmentWidths([{ litres: 53700 }, { litres: 42114 }, { litres: 3000 }]);
  assert.ok(Math.abs(sum(w) - 100) < 1e-9);
  assert.equal(w[2], 18);
  assert.ok(w.every((x) => x >= 18));
  assert.ok(Math.abs(w[0] / w[1] - 53700 / 42114) < 1e-9);
});

test("segment widths: zero total → equal, never NaN; empty → []", () => {
  assert.deepEqual(segmentWidths([{ litres: 0 }, { litres: 0 }]), [50, 50]);
  assert.deepEqual(segmentWidths([]), []);
  const one = segmentWidths([{ litres: 5 }]);
  assert.deepEqual(one, [100]);
  const z = segmentWidths([{ litres: 100 }, { litres: 0 }, { litres: 0 }, { litres: 0 }]);
  assert.ok(z.every((x) => Number.isFinite(x) && x >= 18));
  assert.ok(Math.abs(sum(z) - 100) < 1e-9);
});

test("division labels for the XLS", () => {
  assert.deepEqual(divisionLabel("70"), { code: "70", name: "Deco Retail" });
  assert.deepEqual(divisionLabel("76"), { code: "76", name: "Distributor" });
  assert.deepEqual(divisionLabel("10"), { code: "10", name: "Deco (unmapped)" });
  assert.deepEqual(divisionLabel(null), { code: "", name: "No division" });
});
