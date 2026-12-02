// lib/stock-audit/sequence.test.ts — npx tsx --test lib/stock-audit/sequence.test.ts
//
// The per-counter count sequence: order, numbering, removed lines, the clock
// flag and the phone's numbering of sent + queued entries. Pure.

import test from "node:test";
import assert from "node:assert/strict";
import { clockAheadMinutes, numberMyEntries, seqWindow, sequence, type SeqItem } from "./sequence";

const T = (hhmmss: string): string => `2026-12-02T${hhmmss}.000Z`;

function L(id: number, countedAt: string | null, createdAt: string, isRemoved = false): SeqItem {
  return { id, countedAt, createdAt, isRemoved };
}

const ids = (xs: { item: SeqItem }[]): (number | null)[] => xs.map((x) => x.item.id);
const seqs = (xs: { seq: number | null }[]): (number | null)[] => xs.map((x) => x.seq);

test("orders by countedAt (the phone's clock), not by id or arrival", () => {
  // id 3 was counted first but arrived last (offline).
  const s = sequence([L(1, T("09:05:00"), T("09:05:01")), L(2, T("09:06:00"), T("09:06:01")), L(3, T("09:01:00"), T("09:40:00"))]);
  assert.deepEqual(ids(s), [3, 1, 2]);
  assert.deepEqual(seqs(s), [1, 2, 3]);
});

test("NULL countedAt falls back to createdAt, and is marked", () => {
  const s = sequence([L(1, T("09:10:00"), T("09:10:00")), L(2, null, T("09:05:00")), L(3, T("09:20:00"), T("09:20:00"))]);
  assert.deepEqual(ids(s), [2, 1, 3]);
  assert.equal(s[0].atFallback, true);
  assert.equal(s[0].at, T("09:05:00"));
  assert.equal(s[1].atFallback, false);
});

test("same time → id ASC", () => {
  const s = sequence([L(9, T("09:00:00"), T("09:00:00")), L(4, T("09:00:00"), T("09:00:00")), L(7, T("09:00:00"), T("09:00:00"))]);
  assert.deepEqual(ids(s), [4, 7, 9]);
});

test("removed lines keep their place, get NO number, and do not consume one", () => {
  const s = sequence([
    L(1, T("09:00:00"), T("09:00:00")),
    L(2, T("09:01:00"), T("09:01:00"), true),
    L(3, T("09:02:00"), T("09:02:00")),
    L(4, T("09:03:00"), T("09:03:00")),
  ]);
  assert.deepEqual(ids(s), [1, 2, 3, 4]);
  assert.deepEqual(seqs(s), [1, null, 2, 3]);
});

test("numbers renumber after a removal", () => {
  const before = sequence([L(1, T("09:00:00"), T("09:00:00")), L(2, T("09:01:00"), T("09:01:00")), L(3, T("09:02:00"), T("09:02:00"))]);
  assert.deepEqual(seqs(before), [1, 2, 3]);
  const after = sequence([L(1, T("09:00:00"), T("09:00:00"), true), L(2, T("09:01:00"), T("09:01:00")), L(3, T("09:02:00"), T("09:02:00"))]);
  assert.deepEqual(seqs(after), [null, 1, 2]);
});

test("clock flag: only countedAt LATER than createdAt by > 5 min; never earlier", () => {
  // Offline: counted 09:00, arrived 10:30 — normal, never flagged.
  assert.equal(clockAheadMinutes([L(1, T("09:00:00"), T("10:30:00"))]), null);
  // Exactly 5 min ahead — not more than 5, not flagged.
  assert.equal(clockAheadMinutes([L(1, T("09:05:00"), T("09:00:00"))]), null);
  // 7.4 and 12.6 min ahead — flagged with the LARGEST, rounded.
  assert.equal(clockAheadMinutes([L(1, T("09:07:24"), T("09:00:00")), L(2, T("09:12:36"), T("09:00:00"))]), 13);
  // NULL countedAt is skipped.
  assert.equal(clockAheadMinutes([L(1, null, T("09:00:00"))]), null);
});

test("seqWindow: up to 5 each side, clipped at the ends", () => {
  const rows = Array.from({ length: 20 }, (_, i) => i);
  assert.deepEqual(seqWindow(rows, 10), { before: [5, 6, 7, 8, 9], at: 10, after: [11, 12, 13, 14, 15] });
  assert.deepEqual(seqWindow(rows, 1), { before: [0], at: 1, after: [2, 3, 4, 5, 6] });
  assert.deepEqual(seqWindow(rows, 99), { before: [], at: null, after: [] });
});

test("phone: queued entries are numbered TOGETHER with sent lines", () => {
  const lines = [
    { id: 11, countedAt: T("09:00:00"), createdAt: T("09:00:01"), isRemoved: false, clientId: "a" },
    { id: 12, countedAt: T("09:02:00"), createdAt: T("09:02:01"), isRemoved: true, clientId: "b" },
    { id: 13, countedAt: T("09:04:00"), createdAt: T("09:04:01"), isRemoved: false, clientId: "c" },
  ];
  const queued = [
    { clientId: "q1", countedAt: T("09:03:00") }, // between 12 and 13
    { clientId: "q2", countedAt: T("09:05:00") }, // last
    { clientId: "C", countedAt: T("09:04:00") }, // already on the server as id 13 — not twice
  ];
  const m = numberMyEntries(lines, queued);
  assert.equal(m.get("l11"), 1);
  assert.equal(m.get("l12"), null);
  assert.equal(m.get("qq1"), 2);
  assert.equal(m.get("l13"), 3);
  assert.equal(m.get("qq2"), 4);
  assert.equal(m.has("qC"), false);
});

test("phone and desk agree: a queued entry keeps its number once sent", () => {
  const sentLines = [{ id: 1, countedAt: T("09:00:00"), createdAt: T("09:00:00"), isRemoved: false, clientId: "a" }];
  const onPhone = numberMyEntries(sentLines, [{ clientId: "b", countedAt: T("09:01:00") }]);
  const afterSend = numberMyEntries(
    [...sentLines, { id: 2, countedAt: T("09:01:00"), createdAt: T("09:30:00"), isRemoved: false, clientId: "b" }],
    [],
  );
  assert.equal(onPhone.get("qb"), afterSend.get("l2"));
  const desk = sequence([L(1, T("09:00:00"), T("09:00:00")), L(2, T("09:01:00"), T("09:30:00"))]);
  assert.equal(desk[1].seq, afterSend.get("l2"));
});
