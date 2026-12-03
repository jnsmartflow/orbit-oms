// lib/stock-audit/line-fields.ts — the v27.82 label fields of a stock count
// entry: condition, mfg month/year, expiry month/year. Turns a POST / PATCH
// body into the columns to write, or a per-field error.
//
// 🔴 PURE — no Prisma, no server imports, no React (the phone may import it).
//
// 🔴 ABSENT IS NOT AN ERROR. Entries queued on phones before v27.82 carry none
// of these keys and must still save — never fail, never vanish (owner,
// 2026-12-02). So:
//   create — a key absent from the body → NULL.
//   patch  — a key absent from the body → NOT WRITTEN (the stored value stays);
//            a key present as null → cleared.
// The phone REQUIRES a condition on new entries (default "sound"); the server
// deliberately does not.
//
// 🔴 IT MUST MATCH THE LIVE CHECKS (Schema v27.82, CORE §7.20):
//   chk_sal_condition  condition IS NULL OR condition IN ('sound','leaky','damaged')
//   chk_sal_*_month    month 1…12        chk_sal_*_year   year 2000…2100
//   chk_sal_*_pair     month IS NULL = year IS NULL
// PLUS one rule the database cannot hold: mfg may not be after the current
// IST month (a CHECK on now() would age badly; the MRN year-guard precedent).
// A month and its year always travel together — sending one without the other
// is refused, even on an edit (half a pair is never merged with a stored half).
//
// ⚠ EXPIRY IS TYPED, NEVER DERIVED. No "+24 months from mfg" helper here or
// anywhere — see the mrn_line_batches.bestBefore* note in prisma/schema.prisma.
// When the row ends up with both, expiry must be LATER than mfg (owner,
// 2026-12-02) — strictly, so the same month is refused. No CHECK holds this.
//
// BATCH CODE (v27.83, 2026-12-03): optional free text typed off the label.
// normaliseBatchCode is the ONE normaliser: trim, then UPPER-case; blank → NULL;
// more than BATCH_CODE_MAX characters → refused. Mirrors the live CHECK
//   chk_sal_batch_code  "batchCode" IS NULL OR length 1…30
// Same absent / null meaning as the other label fields (create → NULL, patch →
// kept; explicit null → cleared). Never a number — "0801" keeps its zero.

export const STOCK_CONDITIONS = ["sound", "leaky", "damaged"] as const;
export type StockCondition = (typeof STOCK_CONDITIONS)[number];

export const YEAR_MIN = 2000;
export const YEAR_MAX = 2100;
/** chk_sal_batch_code — at most 30 characters (Postgres length(), so counted
 *  in characters, not UTF-16 units). */
export const BATCH_CODE_MAX = 30;

export interface LineFields {
  condition?: StockCondition | null;
  mfgMonth?: number | null;
  mfgYear?: number | null;
  expiryMonth?: number | null;
  expiryYear?: number | null;
  /** v27.83 — trimmed + upper-cased, never blank. */
  batchCode?: string | null;
}

/** A line's mfg / expiry as stored — what a PATCH that omits them keeps. */
export interface StoredDates {
  mfgMonth: number | null;
  mfgYear: number | null;
  expiryMonth: number | null;
  expiryYear: number | null;
}

export type LineFieldsResult =
  | { ok: true; data: LineFields }
  | { ok: false; field: string; message: string };

export function isStockCondition(v: unknown): v is StockCondition {
  return typeof v === "string" && (STOCK_CONDITIONS as readonly string[]).includes(v);
}

/** A whole number, or a digits-only string (as calc.ts validateQty accepts). */
function toInt(raw: unknown): number | null {
  if (typeof raw === "number") return Number.isInteger(raw) ? raw : null;
  if (typeof raw === "string") {
    const s = raw.trim();
    return /^[0-9]{1,6}$/.test(s) ? Number(s) : null;
  }
  return null;
}

/** The current month in Asia/Kolkata, as year * 12 + month. */
export function istMonthIndex(now: Date): number {
  const parts = new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Kolkata", year: "numeric", month: "numeric" }).formatToParts(now);
  const y = Number(parts.find((p) => p.type === "year")?.value);
  const m = Number(parts.find((p) => p.type === "month")?.value);
  return y * 12 + m;
}

export type BatchCodeResult = { ok: true; value: string | null } | { ok: false; message: string };

/**
 * The ONE batch-code normaliser (server and phone): null → null; a string is
 * trimmed and UPPER-cased; blank after the trim → null; over BATCH_CODE_MAX
 * characters → refused. Anything that is not a string or null is refused.
 */
export function normaliseBatchCode(raw: unknown): BatchCodeResult {
  if (raw === null) return { ok: true, value: null };
  if (typeof raw !== "string") return { ok: false, message: "Batch code must be text" };
  const v = raw.trim().toUpperCase();
  if (v === "") return { ok: true, value: null };
  if (Array.from(v).length > BATCH_CODE_MAX) {
    return { ok: false, message: `Batch code must be ${BATCH_CODE_MAX} characters or fewer` };
  }
  return { ok: true, value: v };
}

type PairResult =
  | { ok: true; present: false }
  | { ok: true; present: true; month: number | null; year: number | null }
  | { ok: false; field: string; message: string };

function readPair(body: Record<string, unknown>, mKey: string, yKey: string, label: string): PairResult {
  const hasM = mKey in body && body[mKey] !== undefined;
  const hasY = yKey in body && body[yKey] !== undefined;
  if (!hasM && !hasY) return { ok: true, present: false };
  if (hasM !== hasY) {
    return { ok: false, field: hasM ? yKey : mKey, message: `${label}: send the month and the year together` };
  }
  const rm = body[mKey];
  const ry = body[yKey];
  if (rm === null && ry === null) return { ok: true, present: true, month: null, year: null };
  if (rm === null || ry === null) {
    return { ok: false, field: rm === null ? mKey : yKey, message: `${label}: enter both the month and the year, or neither` };
  }
  const month = toInt(rm);
  if (month === null || month < 1 || month > 12) {
    return { ok: false, field: mKey, message: `${label} month must be 1 to 12` };
  }
  const year = toInt(ry);
  if (year === null || year < YEAR_MIN || year > YEAR_MAX) {
    return { ok: false, field: yKey, message: `${label} year must be ${YEAR_MIN} to ${YEAR_MAX}` };
  }
  return { ok: true, present: true, month, year };
}

/**
 * Validate the label fields of a body. `mode` decides what an ABSENT key
 * means: "create" → NULL, "patch" → leave it out (keep the stored value).
 * `now` is injectable for tests. `stored` (patch only) is the line's current
 * mfg / expiry, used for the expiry-after-mfg rule when the body leaves one
 * side out.
 */
export function parseLineFields(
  body: Record<string, unknown>,
  mode: "create" | "patch",
  now: Date = new Date(),
  stored?: StoredDates,
): LineFieldsResult {
  const data: LineFields = {};

  // Condition
  if ("condition" in body && body.condition !== undefined) {
    const c = body.condition;
    if (c === null) data.condition = null;
    else if (isStockCondition(c)) data.condition = c;
    else return { ok: false, field: "condition", message: "Condition must be sound, leaky or damaged" };
  } else if (mode === "create") {
    data.condition = null;
  }

  // Mfg — never after the current IST month.
  const mfg = readPair(body, "mfgMonth", "mfgYear", "Mfg");
  if (!mfg.ok) return mfg;
  if (mfg.present) {
    if (mfg.month !== null && mfg.year !== null && mfg.year * 12 + mfg.month > istMonthIndex(now)) {
      return { ok: false, field: "mfgMonth", message: "Mfg cannot be in the future" };
    }
    data.mfgMonth = mfg.month;
    data.mfgYear = mfg.year;
  } else if (mode === "create") {
    data.mfgMonth = null;
    data.mfgYear = null;
  }

  // Expiry — typed, any month in range (it is normally in the future).
  const exp = readPair(body, "expiryMonth", "expiryYear", "Expiry");
  if (!exp.ok) return exp;
  if (exp.present) {
    data.expiryMonth = exp.month;
    data.expiryYear = exp.year;
  } else if (mode === "create") {
    data.expiryMonth = null;
    data.expiryYear = null;
  }

  // Batch code (v27.83) — free text, normalised here and nowhere else.
  if ("batchCode" in body && body.batchCode !== undefined) {
    const b = normaliseBatchCode(body.batchCode);
    if (!b.ok) return { ok: false, field: "batchCode", message: b.message };
    data.batchCode = b.value;
  } else if (mode === "create") {
    data.batchCode = null;
  }

  // Expiry must be LATER than mfg (strictly — the same month is refused) when
  // the row ends up with both. On a patch the side the body leaves out is the
  // STORED one, so an edit that sends only expiry is still checked against
  // the mfg already on the line.
  const mfgIdx = monthIndex(
    "mfgMonth" in data ? data.mfgMonth : stored?.mfgMonth,
    "mfgYear" in data ? data.mfgYear : stored?.mfgYear,
  );
  const expIdx = monthIndex(
    "expiryMonth" in data ? data.expiryMonth : stored?.expiryMonth,
    "expiryYear" in data ? data.expiryYear : stored?.expiryYear,
  );
  if (mfgIdx !== null && expIdx !== null && expIdx <= mfgIdx) {
    return { ok: false, field: "expiryMonth", message: "Expiry must be later than Mfg" };
  }

  return { ok: true, data };
}

/** year * 12 + month, or null unless both are set. */
function monthIndex(month: number | null | undefined, year: number | null | undefined): number | null {
  return month != null && year != null ? year * 12 + month : null;
}

// ── Phone helpers (v27.82 phone side) ───────────────────────────────────────
// Kept here, beside the rules, so the phone's pickers and the server can never
// disagree about a range or a month.

/** The label fields as the phone holds them — every one always present.
 *  v27.83 adds batchCode (the sixth). */
export interface LabelValues {
  condition: StockCondition | null;
  mfgMonth: number | null;
  mfgYear: number | null;
  expiryMonth: number | null;
  expiryYear: number | null;
  batchCode: string | null;
}

export const EMPTY_LABEL: LabelValues = {
  condition: null,
  mfgMonth: null,
  mfgYear: null,
  expiryMonth: null,
  expiryYear: null,
  batchCode: null,
};

function intOrNull(v: unknown, min: number, max: number): number | null {
  return typeof v === "number" && Number.isInteger(v) && v >= min && v <= max ? v : null;
}

/**
 * Read the label fields off anything — a server line, a queued entry, or an
 * OLD copy saved on the phone before v27.82 / v27.83 that lacks the keys. A
 * missing or malformed value is EMPTY (null), never an error.
 */
export function labelOf(src: unknown): LabelValues {
  if (src === null || typeof src !== "object") return { ...EMPTY_LABEL };
  const o = src as Record<string, unknown>;
  // A pair is ALL OR NOTHING: half a pair would be refused by the server on
  // every send and leave a queued count stuck, so a lone half reads as empty.
  let mfgMonth = intOrNull(o.mfgMonth, 1, 12);
  let mfgYear = intOrNull(o.mfgYear, YEAR_MIN, YEAR_MAX);
  if (mfgMonth === null || mfgYear === null) mfgMonth = mfgYear = null;
  let expiryMonth = intOrNull(o.expiryMonth, 1, 12);
  let expiryYear = intOrNull(o.expiryYear, YEAR_MIN, YEAR_MAX);
  if (expiryMonth === null || expiryYear === null) expiryMonth = expiryYear = null;
  // A batch code that would not pass the server reads as empty too.
  const batch = normaliseBatchCode(o.batchCode ?? null);
  return {
    condition: isStockCondition(o.condition) ? o.condition : null,
    mfgMonth,
    mfgYear,
    expiryMonth,
    expiryYear,
    batchCode: batch.ok ? batch.value : null,
  };
}

/** Every changed key, for a PATCH. A pair goes as a PAIR when either half
 *  changed (the server refuses half a pair); a cleared value goes as null. */
export function labelDiff(before: LabelValues, after: LabelValues): Partial<LabelValues> {
  const out: Partial<LabelValues> = {};
  if (before.condition !== after.condition) out.condition = after.condition;
  if (before.mfgMonth !== after.mfgMonth || before.mfgYear !== after.mfgYear) {
    out.mfgMonth = after.mfgMonth;
    out.mfgYear = after.mfgYear;
  }
  if (before.expiryMonth !== after.expiryMonth || before.expiryYear !== after.expiryYear) {
    out.expiryMonth = after.expiryMonth;
    out.expiryYear = after.expiryYear;
  }
  if (before.batchCode !== after.batchCode) out.batchCode = after.batchCode;
  return out;
}

/** Expired = the expiry month is BEFORE the current IST month (this month is
 *  not yet expired). False when no expiry is set. */
export function isExpired(month: number | null, year: number | null, now: Date): boolean {
  if (month === null || year === null) return false;
  return year * 12 + month < istMonthIndex(now);
}
