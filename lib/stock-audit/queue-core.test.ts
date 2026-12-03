// lib/stock-audit/queue-core.test.ts — npx tsx --test lib/stock-audit/queue-core.test.ts
//
// The stock-count offline queue's state transitions (Schema v27.80). Pure.

import test from "node:test";
import assert from "node:assert/strict";
import {
  applyOutcome,
  backoffMs,
  bannerFor,
  classifySend,
  dropConfirmed,
  editEntry,
  emptyQueue,
  enqueue,
  isQueueDoc,
  makeEntry,
  normaliseSentLines,
  markSending,
  nextToSend,
  removeEntry,
  retryEntry,
  reviveQueue,
  submittedCount,
  toStored,
  type QueueDoc,
} from "./queue-core";
import type { CountLine } from "./types";
import { parseLineFields } from "./line-fields";

const ID = (n: number): string => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

function entry(n: number, minute: number) {
  return makeEntry({
    clientId: ID(n),
    material: `52332${n}`,
    qty: 10 * n,
    inCatalog: true,
    skuDescription: "WEATHERCOAT WHITE",
    skuPack: "1L",
    countedAt: `2026-11-04T09:${String(minute).padStart(2, "0")}:00.000Z`,
  });
}

function doc(...ns: [number, number][]): QueueDoc {
  let d = emptyQueue(3, 7, "SA-0002");
  for (const [n, m] of ns) d = enqueue(d, entry(n, m));
  return d;
}

function line(id: number, clientId: string | null, isRemoved = false): CountLine {
  return {
    id,
    auditId: 7,
    material: "5233221",
    inCatalog: true,
    skuDescription: null,
    skuPack: null,
    qty: 1,
    clientId,
    countedAt: null,
    condition: null,
    mfgMonth: null,
    mfgYear: null,
    expiryMonth: null,
    expiryYear: null,
    batchCode: null,
    createdAt: "2026-11-04T09:00:00.000Z",
    updatedAt: "2026-11-04T09:00:00.000Z",
    isRemoved,
  };
}

test("enqueue: a new entry is waiting, attempts 0; a repeat clientId is ignored", () => {
  const d = doc([1, 5]);
  assert.equal(d.entries.length, 1);
  assert.equal(d.entries[0].state, "waiting");
  assert.equal(d.entries[0].attempts, 0);
  assert.equal(enqueue(d, entry(1, 9)).entries.length, 1);
});

test("makeEntry: not in catalog → notInCatalog true, no snapshot", () => {
  const e = makeEntry({ clientId: ID(1), material: "X1", qty: 5, inCatalog: false, skuDescription: "x", skuPack: "y", countedAt: "2026-11-04T09:00:00.000Z" });
  assert.equal(e.notInCatalog, true);
  assert.equal(e.skuDescription, null);
  assert.equal(e.skuPack, null);
});

test("nextToSend: the oldest waiting entry, skipping failed ones", () => {
  let d = doc([1, 30], [2, 10], [3, 20]);
  assert.equal(nextToSend(d)?.clientId, ID(2));
  d = applyOutcome(d, ID(2), classifySend({ ok: false, code: "INVALID", message: "" }));
  assert.equal(nextToSend(d)?.clientId, ID(3), "a failed entry never blocks the ones behind it");
});

test("send success removes the entry from the queue", () => {
  let d = doc([1, 1], [2, 2]);
  d = markSending(d, ID(1), "2026-11-04T09:10:00.000Z");
  d = applyOutcome(d, ID(1), classifySend({ ok: true }));
  assert.deepEqual(d.entries.map((e) => e.clientId), [ID(2)]);
});

test("NETWORK / TRY_AGAIN / UNKNOWN → back to waiting, attempts + 1", () => {
  for (const code of ["NETWORK", "TRY_AGAIN", "UNKNOWN"]) {
    let d = markSending(doc([1, 1]), ID(1), "2026-11-04T09:10:00.000Z");
    assert.equal(d.entries[0].state, "sending");
    d = applyOutcome(d, ID(1), classifySend({ ok: false, code, message: "" }));
    assert.equal(d.entries[0].state, "waiting", code);
    assert.equal(d.entries[0].attempts, 1, code);
    assert.equal(d.entries[0].lastTriedAt, "2026-11-04T09:10:00.000Z");
  }
});

test("AUDIT_CLOSED → failed{closed}, KEPT; retry does not revive it; remove (discard) does", () => {
  let d = applyOutcome(doc([1, 1]), ID(1), classifySend({ ok: false, code: "AUDIT_CLOSED", message: "closed" }));
  assert.equal(d.entries.length, 1);
  assert.equal(d.entries[0].state, "failed");
  assert.equal(d.entries[0].fail?.kind, "closed");
  assert.equal(nextToSend(d), null);
  d = retryEntry(d, ID(1));
  assert.equal(d.entries[0].state, "failed", "no retry on an audit-closed entry");
  d = editEntry(d, ID(1), 99);
  assert.equal(d.entries[0].qty, 10, "no edit on an audit-closed entry");
  assert.equal(removeEntry(d, ID(1)).entries.length, 0);
});

test("NOT_IN_CATALOG → failed{confirm}; confirm resends as Not in catalog", () => {
  let d = applyOutcome(doc([1, 1]), ID(1), classifySend({ ok: false, code: "NOT_IN_CATALOG", message: "" }));
  assert.equal(d.entries[0].fail?.kind, "confirm");
  d = retryEntry(d, ID(1), true);
  assert.equal(d.entries[0].state, "waiting");
  assert.equal(d.entries[0].fail, undefined);
  assert.equal(d.entries[0].notInCatalog, true);
  assert.equal(d.entries[0].inCatalog, false);
  assert.equal(d.entries[0].skuDescription, null);
});

test("INVALID / NOT_FOUND / CLIENT_ID_CONFLICT → failed{other}; tap = retry", () => {
  for (const code of ["INVALID", "NOT_FOUND", "CLIENT_ID_CONFLICT"]) {
    let d = applyOutcome(doc([1, 1]), ID(1), classifySend({ ok: false, code, message: "" }));
    assert.equal(d.entries[0].fail?.kind, "other", code);
    d = retryEntry(d, ID(1));
    assert.equal(d.entries[0].state, "waiting", code);
  }
});

test("401 / 403 / WRONG_USER → pause; the entry stays waiting", () => {
  const reasons = { UNAUTHORIZED: "auth", FORBIDDEN: "forbidden", WRONG_USER: "wrong_user" } as const;
  for (const [code, reason] of Object.entries(reasons)) {
    const o = classifySend({ ok: false, code, message: "" });
    assert.deepEqual(o, { kind: "pause", reason });
    const d = applyOutcome(markSending(doc([1, 1]), ID(1), "t"), ID(1), o);
    assert.equal(d.entries[0].state, "waiting");
    assert.equal(d.entries[0].attempts, 0);
  }
});

test("reload: a stored 'sending' comes back as 'waiting'; toStored never writes 'sending'", () => {
  const sending = markSending(doc([1, 1]), ID(1), "t");
  assert.equal(toStored(sending).entries[0].state, "waiting");
  const raw = JSON.parse(JSON.stringify(sending)) as unknown; // as if a tab died mid-send
  assert.ok(isQueueDoc(raw));
  assert.equal(reviveQueue(raw as QueueDoc).entries[0].state, "waiting");
});

test("revive drops entries of an unknown shape, keeps the good ones", () => {
  const d = doc([1, 1]);
  const raw = { ...d, entries: [...d.entries, { clientId: "nope" }] } as unknown as QueueDoc;
  assert.equal(reviveQueue(raw).entries.length, 1);
  assert.equal(isQueueDoc({ v: 2 }), false);
});

test("edit / remove of a waiting entry change only the phone copy; not while sending", () => {
  let d = doc([1, 1]);
  d = editEntry(d, ID(1), 77);
  assert.equal(d.entries[0].qty, 77);
  assert.equal(d.entries[0].clientId, ID(1), "same clientId after an edit");
  const s = markSending(d, ID(1), "t");
  assert.equal(editEntry(s, ID(1), 5).entries[0].qty, 77);
  assert.equal(removeEntry(s, ID(1)).entries.length, 1);
  assert.equal(removeEntry(d, ID(1)).entries.length, 0);
});

test("merge: entries already on the server are dropped (lost reply); a sending one is kept", () => {
  let d = doc([1, 1], [2, 2], [3, 3]);
  d = markSending(d, ID(3), "t");
  const next = dropConfirmed(d, [ID(1).toUpperCase(), null, ID(3)]);
  assert.deepEqual(next.entries.map((e) => e.clientId), [ID(2), ID(3)]);
});

test("submittedCount: server lines + queued entries the server does not hold", () => {
  const d = doc([1, 1], [2, 2]);
  assert.equal(submittedCount(d.entries, null), 2);
  assert.equal(submittedCount(d.entries, [line(10, null), line(11, ID(1))]), 3);
});

test("submittedCount: a REMOVED line is not counted, but still marks its queued entry as held", () => {
  const d = doc([1, 1], [2, 2]);
  // line 11 holds ID(1) and was removed: ID(1) is not counted twice, line 11 not at all.
  assert.equal(submittedCount(d.entries, [line(10, null), line(11, ID(1), true)]), 2);
});

test("normaliseSentLines: an OLD stored copy without isRemoved / labels / clientId still loads", () => {
  const old = [{ id: 5, auditId: 7, material: "X1", inCatalog: true, skuDescription: "d", skuPack: "1L", qty: 3, createdAt: "2026-11-01T09:00:00.000Z", updatedAt: "2026-11-01T09:00:00.000Z" }];
  const out = normaliseSentLines(old);
  assert.ok(out);
  assert.equal(out?.length, 1);
  assert.equal(out?.[0].isRemoved, false);
  assert.equal(out?.[0].clientId, null);
  assert.equal(out?.[0].countedAt, null);
  assert.equal(out?.[0].condition, null);
  assert.equal(out?.[0].mfgMonth, null);
});

test("normaliseSentLines: keeps isRemoved true; drops malformed rows; non-array → null", () => {
  const out = normaliseSentLines([{ ...line(1, ID(1)), isRemoved: true }, { nope: 1 }, null, "x"]);
  assert.equal(out?.length, 1);
  assert.equal(out?.[0].isRemoved, true);
  assert.equal(normaliseSentLines({}), null);
  assert.equal(normaliseSentLines(null), null);
});

test("backoff 3 → 6 → 12 → 24 → 48 → 60 s cap, ±20%", () => {
  const mid = (): number => 0.5;
  assert.deepEqual([1, 2, 3, 4, 5, 6, 7, 20].map((n) => backoffMs(n, mid)), [3000, 6000, 12000, 24000, 48000, 60000, 60000, 60000]);
  assert.equal(backoffMs(1, () => 0), 2400);
  assert.ok(backoffMs(6, () => 0.999999) <= 72000);
});

test("banner", () => {
  const base = { pending: 0, failedOther: 0, failedClosed: 0, paused: null, networkDown: false, recovered: false, persistent: true };
  assert.equal(bannerFor(base), null);
  assert.equal(bannerFor({ ...base, pending: 4, networkDown: true })?.text, "No signal · 4 waiting");
  assert.equal(bannerFor({ ...base, pending: 4, recovered: true })?.text, "Back online · sending 4");
  const signedOut = bannerFor({ ...base, pending: 2, paused: "auth" });
  assert.equal(signedOut?.text, "Signed out · 2 waiting");
  assert.equal(signedOut?.signIn, true);
  assert.equal(bannerFor({ ...base, failedClosed: 3 })?.text, "3 not sent — audit closed");
  assert.equal(bannerFor({ ...base, persistent: false })?.tone, "warn");
});

// ── v27.82 label fields ─────────────────────────────────────────────────────

const LABEL = { condition: "leaky" as const, mfgMonth: 6, mfgYear: 2026, expiryMonth: 5, expiryYear: 2028, batchCode: "0801A" };
const NO_LABEL = { condition: null, mfgMonth: null, mfgYear: null, expiryMonth: null, expiryYear: null, batchCode: null };

test("reviveQueue: an entry stored BEFORE v27.82 (no label keys) is kept, label empty", () => {
  const old = {
    clientId: ID(9), material: "X9", qty: 4, notInCatalog: false, inCatalog: true,
    skuDescription: "d", skuPack: "1L", countedAt: "2026-11-04T09:00:00.000Z",
    state: "waiting", attempts: 0, lastTriedAt: null,
  };
  const doc = reviveQueue({ v: 1, userId: 3, auditId: 7, auditNumber: "SA-0002", entries: [old] } as never);
  assert.equal(doc.entries.length, 1);
  assert.equal(nextToSend(doc)?.clientId, ID(9));
  assert.deepEqual({ ...doc.entries[0] }, { ...old, ...NO_LABEL });
});

test("reviveQueue: a malformed label field never drops the count — it reads as empty", () => {
  const bad = {
    clientId: ID(8), material: "X8", qty: 2, notInCatalog: false, inCatalog: true,
    skuDescription: "d", skuPack: null, countedAt: "2026-11-04T09:00:00.000Z",
    state: "waiting", attempts: 0, lastTriedAt: null, condition: "wet", mfgMonth: 13, mfgYear: 2026,
  };
  const doc = reviveQueue({ v: 1, userId: 3, auditId: 7, auditNumber: "SA-0002", entries: [bad] } as never);
  assert.equal(doc.entries.length, 1);
  assert.equal(doc.entries[0].condition, null);
  assert.equal(doc.entries[0].mfgMonth, null);
  assert.equal(doc.entries[0].mfgYear, null);
});

test("makeEntry: carries the label; omitted → empty", () => {
  const base = { clientId: ID(1), material: "X1", qty: 5, inCatalog: true, skuDescription: "x", skuPack: "y", countedAt: "2026-11-04T09:00:00.000Z" };
  assert.deepEqual(labelOfEntry(makeEntry({ ...base, label: LABEL })), LABEL);
  assert.deepEqual(labelOfEntry(makeEntry(base)), NO_LABEL);
});

test("editEntry: qty + label rewritten on the phone copy; no label arg keeps the old one", () => {
  let d = enqueue(emptyQueue(3, 7, "SA-0002"), makeEntry({ clientId: ID(1), material: "X1", qty: 5, inCatalog: true, skuDescription: "x", skuPack: "y", countedAt: "2026-11-04T09:00:00.000Z", label: LABEL }));
  d = editEntry(d, ID(1), 6);
  assert.deepEqual(labelOfEntry(d.entries[0]), LABEL);
  d = editEntry(d, ID(1), 7, { ...LABEL, condition: "sound", expiryMonth: null, expiryYear: null });
  assert.equal(d.entries[0].qty, 7);
  assert.deepEqual(labelOfEntry(d.entries[0]), { ...LABEL, condition: "sound", expiryMonth: null, expiryYear: null });
});

function labelOfEntry(e: { condition: unknown; mfgMonth: unknown; mfgYear: unknown; expiryMonth: unknown; expiryYear: unknown; batchCode: unknown }) {
  return { condition: e.condition, mfgMonth: e.mfgMonth, mfgYear: e.mfgYear, expiryMonth: e.expiryMonth, expiryYear: e.expiryYear, batchCode: e.batchCode };
}

// ── v27.83 batch code ───────────────────────────────────────────────────────

test("reviveQueue: a v27.82 entry WITHOUT batchCode loads, sends, and the server stores NULL", () => {
  const old = {
    clientId: ID(7), material: "X7", qty: 3, notInCatalog: false, inCatalog: true,
    skuDescription: "d", skuPack: "1L", countedAt: "2026-12-02T09:00:00.000Z",
    state: "waiting", attempts: 0, lastTriedAt: null,
    condition: "sound", mfgMonth: 6, mfgYear: 2026, expiryMonth: null, expiryYear: null,
  };
  const d = reviveQueue({ v: 1, userId: 3, auditId: 7, auditNumber: "SA-0002", entries: [old] } as never);
  assert.equal(d.entries.length, 1);
  const e = nextToSend(d);
  assert.equal(e?.clientId, ID(7));
  assert.equal(e?.batchCode, null);
  assert.equal(e?.condition, "sound");
  assert.equal(e?.mfgMonth, 6);
  // What the sender posts for it (use-count-queue: the label keys as stored) is accepted.
  const body = { material: e?.material, qty: String(e?.qty), condition: e?.condition, mfgMonth: e?.mfgMonth, mfgYear: e?.mfgYear, expiryMonth: e?.expiryMonth, expiryYear: e?.expiryYear, batchCode: e?.batchCode };
  const r = parseLineFields(body, "create", new Date("2026-12-03T04:30:00Z"));
  assert.equal(r.ok, true);
  if (r.ok) assert.equal(r.data.batchCode, null);
});

test("reviveQueue: a stored batch code is normalised; an over-long one reads as empty, the count kept", () => {
  const base = {
    clientId: ID(6), material: "X6", qty: 3, notInCatalog: false, inCatalog: true,
    skuDescription: "d", skuPack: "1L", countedAt: "2026-12-03T09:00:00.000Z",
    state: "waiting", attempts: 0, lastTriedAt: null,
  };
  const d1 = reviveQueue({ v: 1, userId: 3, auditId: 7, auditNumber: "SA-0002", entries: [{ ...base, batchCode: " t2026 " }] } as never);
  assert.equal(d1.entries[0].batchCode, "T2026");
  const d2 = reviveQueue({ v: 1, userId: 3, auditId: 7, auditNumber: "SA-0002", entries: [{ ...base, batchCode: "X".repeat(31) }] } as never);
  assert.equal(d2.entries.length, 1);
  assert.equal(d2.entries[0].batchCode, null);
});

test("normaliseSentLines: an old copy without batchCode reads it as null", () => {
  const out = normaliseSentLines([{ id: 5, auditId: 7, material: "X1", inCatalog: true, skuDescription: "d", skuPack: "1L", qty: 3, condition: "sound", createdAt: "2026-12-01T09:00:00.000Z", updatedAt: "2026-12-01T09:00:00.000Z" }]);
  assert.equal(out?.[0].batchCode, null);
  assert.equal(out?.[0].condition, "sound");
});
