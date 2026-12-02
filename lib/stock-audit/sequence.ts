// lib/stock-audit/sequence.ts — the per-counter COUNT SEQUENCE (2026-12-02):
// every line one counter entered in one audit, in the order they counted it,
// numbered #1, #2, … Used to locate goods on the shelf: when one count looks
// wrong, the lines counted just before and after it were on the same shelf.
//
// 🔴 THE ONE OWNER of this order. The desk's counter view, the ledger's
// before/after panel, the ledger's own row order, the XLS "Lines" sheet's time
// tie-break and the phone's Submitted numbers ALL call this file. Nothing
// re-implements the ordering — a second copy would number the same line
// differently on the desk and on the counter's phone.
//
// 🔴 PURE + CLIENT-SAFE — no Prisma, no React, no xlsx. Times are ISO strings
// WITH an offset (the wire shape; the server converts its Dates first), so
// Date.parse is safe on every host (CORE §3, the Date.parse landmine).
//
// RULES (owner, 2026-12-02):
//   1. ORDER — countedAt ASC (the phone's clock at Submit); when countedAt is
//      NULL (55 lines saved before 4 Nov) the server's createdAt stands in;
//      tie-break id ASC. A line still queued on the phone has no id yet and
//      sorts after any server line with the same time.
//   2. SEQ NUMBER — position among the counter's LIVE lines in that audit.
//      Derived at read time, never stored. Removed lines get NO number and do
//      not consume one, so a removal renumbers everything after it.
//   3. REMOVED lines keep their place in the order (greyed on screen) but
//      have seq null.
//   4. CLOCK WARNING — a counter is flagged when ANY line's countedAt is LATER
//      than its createdAt by MORE than 5 minutes: the phone's clock runs fast
//      (a count cannot reach the server before it was made). countedAt
//      EARLIER than createdAt is NEVER flagged — that is the offline queue or
//      weak signal doing its job.
//   5. FALLBACK — a row whose time came from createdAt is marked (`atFallback`)
//      so screens can show "≈" before it.

export interface SeqItem {
  /** Server line id; null for an entry still queued on the phone. */
  id: number | null;
  /** The phone's clock at Submit (ISO with offset), or null. */
  countedAt: string | null;
  /** The server's receive time (ISO), or null for a queued entry. */
  createdAt: string | null;
  isRemoved: boolean;
}

export interface Sequenced<T extends SeqItem> {
  item: T;
  /** #n among the counter's live lines; null for a removed line. */
  seq: number | null;
  /** The time the order used: countedAt, else createdAt. */
  at: string | null;
  /** true when `at` is the createdAt fallback (show "≈"). */
  atFallback: boolean;
}

/** The phone's clock may run this far ahead before the counter is flagged. */
export const CLOCK_AHEAD_LIMIT_MS = 5 * 60 * 1000;

function timeMs(r: SeqItem): number {
  const s = r.countedAt ?? r.createdAt;
  if (s === null) return Number.POSITIVE_INFINITY;
  const ms = Date.parse(s);
  return Number.isFinite(ms) ? ms : Number.POSITIVE_INFINITY;
}

/** Rule 1 as a comparator: time ASC, then id ASC (no id = last). */
export function compareSeq(a: SeqItem, b: SeqItem): number {
  const d = timeMs(a) - timeMs(b);
  if (d !== 0 && !Number.isNaN(d)) return d < 0 ? -1 : 1;
  if (a.id === b.id) return 0;
  if (a.id === null) return 1;
  if (b.id === null) return -1;
  return a.id - b.id;
}

/** Order + number one counter's lines in one audit (Rules 1–3, 5). */
export function sequence<T extends SeqItem>(items: readonly T[]): Sequenced<T>[] {
  const sorted = [...items].sort(compareSeq);
  let n = 0;
  return sorted.map((item) => {
    const seq = item.isRemoved ? null : ++n;
    return { item, seq, at: item.countedAt ?? item.createdAt, atFallback: item.countedAt === null };
  });
}

/**
 * Rule 4. The largest amount (in whole minutes, rounded) by which a line's
 * countedAt is LATER than its createdAt, when that exceeds 5 minutes; else
 * null. Lines without both times are skipped; an EARLIER countedAt never counts.
 */
export function clockAheadMinutes(items: readonly SeqItem[]): number | null {
  let worst = 0;
  for (const r of items) {
    if (r.countedAt === null || r.createdAt === null) continue;
    const gap = Date.parse(r.countedAt) - Date.parse(r.createdAt);
    if (Number.isFinite(gap) && gap > CLOCK_AHEAD_LIMIT_MS && gap > worst) worst = gap;
  }
  return worst > 0 ? Math.round(worst / 60_000) : null;
}

/** The before/after window around one row of an ordered list: up to `n`
 *  rows each side (removed rows included — they are part of the shelf walk). */
export function seqWindow<T>(rows: readonly T[], index: number, n = 5): { before: T[]; at: T | null; after: T[] } {
  if (index < 0 || index >= rows.length) return { before: [], at: null, after: [] };
  return {
    before: rows.slice(Math.max(0, index - n), index),
    at: rows[index],
    after: rows.slice(index + 1, index + 1 + n),
  };
}

// ── The phone's Submitted numbers ───────────────────────────────────────────

/** What the phone knows about one of its server lines. */
export interface PhoneSentLine {
  id: number;
  countedAt: string | null;
  createdAt: string;
  isRemoved: boolean;
  clientId: string | null;
}

/** What the phone knows about one entry still in its queue. */
export interface PhoneQueuedEntry {
  clientId: string;
  countedAt: string;
}

/**
 * The phone's #n for each of its entries in ONE audit — server lines (from
 * GET my-lines, removed ones included) and queued entries the server does not
 * hold yet, numbered together so a queued entry gets its number at once and
 * keeps it after it is sent (same countedAt). Keys: `l<id>` for a server line,
 * `q<clientId>` for a queued entry. Removed lines map to null.
 */
export function numberMyEntries(
  lines: readonly PhoneSentLine[],
  queued: readonly PhoneQueuedEntry[],
): Map<string, number | null> {
  const held = new Set<string>();
  for (const l of lines) if (l.clientId) held.add(l.clientId.toLowerCase());
  type Row = SeqItem & { key: string };
  const rows: Row[] = lines.map((l) => ({
    key: `l${l.id}`,
    id: l.id,
    countedAt: l.countedAt,
    createdAt: l.createdAt,
    isRemoved: l.isRemoved,
  }));
  for (const e of queued) {
    if (held.has(e.clientId.toLowerCase())) continue; // the server line is the same entry
    rows.push({ key: `q${e.clientId}`, id: null, countedAt: e.countedAt, createdAt: null, isRemoved: false });
  }
  const out = new Map<string, number | null>();
  for (const s of sequence(rows)) out.set(s.item.key, s.seq);
  return out;
}
