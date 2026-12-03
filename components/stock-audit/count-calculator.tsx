"use client";

// components/stock-audit/count-calculator.tsx — the entry screen for one
// count, NEW or EDIT. (The file keeps its old name; there is no calculator
// any more.)
//
// LAYOUT (owner, 2026-12-02, after three iPhone tests):
//   • a SCROLLING middle — "✕ Change SKU" (Cancel), SKU card → Condition →
//     Mfg → Expiry → Batch code (v27.83). The label comes first so a counter working down the
//     screen cannot skip it.
//   • a SHORT fixed bottom bar, two rows, so with the keyboard up the middle
//     still shows what was picked:
//       1. a one-line summary — the condition chip in its colour, "Mfg Jul
//          2026", "Exp —" (truncates);
//       2. Qty input (left, ~45%, placeholder "Qty pcs") + Submit (right).
//     A reason line appears between them ONLY when Submit is off for a label
//     reason or the save failed — no reserved height.
//   • opening a date grid scrolls the MIDDLE area (never the window) so the
//     whole grid sits above the bottom bar. One grid open at a time.
// The page itself never scrolls while this is open: the shell sizes its root
// to `var(--vvh, 100vh)` and locks html/body (lib/hooks/use-vvh.ts — /po's
// height write plus the page lock a shelled screen needs), so when Qty is
// tapped the bottom bar rides on top of the keyboard and only the middle
// scrolls. (Before: the document under the shell was taller than the phone,
// iOS scrolled it to reveal Qty, and the whole screen — masthead included —
// slid up under the status bar with a blank band above the keyboard.)
// Qty is NOT auto-focused: the keyboard opens only when the counter taps it.
//
// v27.79: Qty is ONE number, ALWAYS pieces (lib/stock-audit/calc.ts
// validateQty — the server's rule). An edit keeps the line's own SKU.
//
// LABEL FIELDS (v27.82):
//   · Condition — Sound / Leaky / Damaged, ONE per entry. A NEW count starts on
//     Sound and must have one. Selected colours are the status families:
//     Sound = ok, Leaky = warn, Damaged = danger; unselected is ink.
//   · Mfg / Expiry — optional, month + year only. A row shows "Aug 2026" or
//     "Tap to pick"; tapping it opens the MRN tap grid
//     (components/shared/month-year-picker.tsx). FEWER TAPS (owner): the
//     grid opens on the saved year, or the CURRENT IST year when empty;
//     tapping a year only switches the year shown (nothing is saved yet);
//     tapping a MONTH sets month + that year and closes the grid. So a label
//     in the current year is 2 taps (row, month), any other year 3. "Not on
//     label" clears the pair (sent as null) and closes. A month and its year
//     are therefore always set together — no half pair can be built here.
//       Mfg    — range "past": this year − 3 … this year, future months off.
//       Expiry — this year − 3 … EXPIRY_LAST_YEAR, four per row like Mfg,
//                NO month greyed out (expired stock must be recordable).
//                A saved expiry before the current IST month shows a red
//                "Expired" tag.
//   · Batch code (v27.83) — optional text box after Expiry: capitals, no
//     autocorrect / spellcheck, max 30, one line. Shown upper-case as typed
//     (CSS); the value sent is normaliseBatchCode's (trim + UPPER, blank →
//     null) — the server runs the same function and is the authority.
//     Focusing it scrolls ONLY the middle area (again once the keyboard has
//     shrunk --vvh) so the box sits above the bottom bar; the page lock in
//     lib/hooks/use-vvh.ts is untouched.
// 🔴 THE RULES ARE lib/stock-audit/line-fields.ts parseLineFields — the SAME
// function the server runs (pairs, ranges, no future mfg, expiry later than
// mfg). Submit is enabled only when it accepts the label.
//
// Every value comes from the props at MOUNT: the shell remounts this screen
// for each new count (condition Sound, dates and batch blank) and for each
// edit (the saved values).

import { useEffect, useMemo, useRef, useState } from "react";
import { X } from "lucide-react";
import { cn } from "@/lib/utils";
import { validateQty } from "@/lib/stock-audit/calc";
import {
  BATCH_CODE_MAX,
  STOCK_CONDITIONS,
  isExpired,
  normaliseBatchCode,
  parseLineFields,
  type LabelValues,
  type StockCondition,
} from "@/lib/stock-audit/line-fields";
import { MonthYearPicker, istNow, type MonthYearRange } from "@/components/shared/month-year-picker";

const CONDITION_LABEL: Record<StockCondition, string> = { sound: "Sound", leaky: "Leaky", damaged: "Damaged" };

/** Selected state per condition — the status families (UI §2.1). */
const CONDITION_ON: Record<StockCondition, string> = {
  sound: "border-ok bg-ok-bg font-semibold text-ok-text",
  leaky: "border-warn bg-warn-bg font-semibold text-warn-text",
  damaged: "border-danger bg-danger-bg font-semibold text-danger-text",
};

/** The summary-line chip, per condition — the same status families. */
const CONDITION_CHIP: Record<StockCondition, string> = {
  sound: "bg-ok-bg text-ok-text",
  leaky: "bg-warn-bg text-warn-text",
  damaged: "bg-danger-bg text-danger-text",
};

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/**
 * The LAST year the Expiry grid offers. 🔴 OWNER-SET CAP (2026-12-02), not a
 * rule of the data: the server and the database accept any expiry year
 * 2000…2100 (chk_sal_expiry_year). Raise it here when the owner says so.
 * The grid runs from this IST year − 3 to this; once that start passes the
 * cap the grid shows the start year alone rather than nothing.
 */
const EXPIRY_LAST_YEAR = 2030;

/** "Aug 2026", or "Tap to pick" when empty (a pair is set whole, never half). */
function shownValue(month: number | null, year: number | null): string {
  if (month !== null && year !== null) return `${MONTHS[month - 1]} ${year}`;
  return "Tap to pick";
}

/** Scroll the MIDDLE area (only) so `field` sits inside it, above the bottom
 *  bar. scrollBy on the scroll container — never scrollIntoView, which would
 *  also move the window (useVvh's page lock must stay its only owner). */
function bringIntoArea(area: HTMLElement | null, field: HTMLElement | null): void {
  if (!area || !field) return;
  const a = area.getBoundingClientRect();
  const f = field.getBoundingClientRect();
  const PAD = 8;
  let delta = 0;
  if (f.bottom > a.bottom - PAD) delta = f.bottom - (a.bottom - PAD);
  // Never push the field's own row above the top edge.
  if (f.top - delta < a.top + PAD) delta = f.top - (a.top + PAD);
  if (delta !== 0) area.scrollBy({ top: delta, behavior: "smooth" });
}

/** The SKU being counted. */
export interface CalcSku {
  material: string;
  description: string | null;
  pack: string | null;
  inCatalog: boolean;
}

interface Props {
  sku: CalcSku;
  /** "" for a new line; the saved qty as a string for an edit. */
  initialQty: string;
  submitLabel: "Submit" | "Update";
  busy: boolean;
  /** A save error to show above the buttons (network, closed …). */
  error: string | null;
  /** v27.82 — the label as it starts (a new count: condition "sound", dates blank). */
  initialLabel: LabelValues;
  /** A NEW count must have a condition; an edit of an old line may leave it empty. */
  requireCondition: boolean;
  onSubmit: (qty: string, label: LabelValues) => void;
  onCancel: () => void;
}

type Which = "mfg" | "expiry";

export function CountCalculator({
  sku,
  initialQty,
  submitLabel,
  busy,
  error,
  initialLabel,
  requireCondition,
  onSubmit,
  onCancel,
}: Props): React.JSX.Element {
  const [qty, setQty] = useState(initialQty);
  const [label, setLabel] = useState<LabelValues>(initialLabel);
  /** v27.83 — the batch box as typed; normalised only when read (below). */
  const [batchText, setBatchText] = useState<string>(initialLabel.batchCode ?? "");
  const [batchFocused, setBatchFocused] = useState(false);
  const [open, setOpen] = useState<Which | null>(null);
  /** The year the open grid is showing — not saved until a month is tapped. */
  const [shownYear, setShownYear] = useState<number>(0);
  // Read the clock once per mount (the MRN rule): a screen left open across
  // midnight keeps the rules it opened with.
  const now = useMemo(() => new Date(), []);
  const thisYear = istNow(now).year;
  // Expiry: this IST year − 3 … the cap (2023–2030 in 2026). The start moves
  // with the year, as Mfg's does; four per row, like Mfg (two rows today).
  const expiryRange: MonthYearRange = {
    from: thisYear - 3,
    to: Math.max(EXPIRY_LAST_YEAR, thisYear - 3),
  };
  const [touched, setTouched] = useState(false);

  // Opening a grid: scroll the MIDDLE area so the whole field (row + grid +
  // "Not on label") is inside it, i.e. above the bottom bar. scrollBy on the
  // scroll container only — never scrollIntoView, which would also move the
  // window (the page lock in lib/hooks/use-vvh.ts must stay the only owner).
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const fieldRefs = useRef<Record<Which, HTMLDivElement | null>>({ mfg: null, expiry: null });
  const batchRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (open === null) return;
    const raf = requestAnimationFrame(() => bringIntoArea(scrollRef.current, fieldRefs.current[open]));
    return () => cancelAnimationFrame(raf);
  }, [open]);

  // Batch box focused: bring it into the middle area now, and again whenever
  // the visual viewport shrinks (the keyboard opening resizes --vvh, so the
  // middle area gets shorter AFTER the focus). Middle area only — the window
  // stays pinned by useVvh.
  useEffect(() => {
    if (!batchFocused) return;
    let raf = requestAnimationFrame(() => bringIntoArea(scrollRef.current, batchRef.current));
    const again = (): void => {
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(() => bringIntoArea(scrollRef.current, batchRef.current));
    };
    const vv = typeof window !== "undefined" ? window.visualViewport : null;
    vv?.addEventListener("resize", again);
    // Fallback for a browser without visualViewport events: after the keyboard animation.
    const t = window.setTimeout(again, 350);
    return () => {
      cancelAnimationFrame(raf);
      window.clearTimeout(t);
      vv?.removeEventListener("resize", again);
    };
  }, [batchFocused]);

  const result = validateQty(qty);
  const shownError = touched && !result.ok ? result.message : "";

  // The label as it will be sent: the batch box through the ONE normaliser.
  const batch = normaliseBatchCode(batchText);
  const fullLabel: LabelValues = { ...label, batchCode: batch.ok ? batch.value : null };
  // The server's own rule set, on the whole label (batch as typed, so a bad
  // one shows its reason here instead of vanishing).
  const parsed = parseLineFields({ ...label, batchCode: batchText }, "create", now);
  const labelError =
    requireCondition && label.condition === null ? "Pick a condition" : parsed.ok ? "" : parsed.message;
  const canSubmit = result.ok && labelError === "" && !busy;

  function submit(): void {
    setTouched(true);
    if (!canSubmit) return;
    onSubmit(qty, fullLabel);
  }

  function setPair(which: Which, month: number | null, year: number | null): void {
    setLabel((l) =>
      which === "mfg" ? { ...l, mfgMonth: month, mfgYear: year } : { ...l, expiryMonth: month, expiryYear: year },
    );
  }

  /** Open a grid on its saved year, or the current IST year when empty. */
  function openGrid(which: Which): void {
    const saved = which === "mfg" ? label.mfgYear : label.expiryYear;
    setShownYear(saved ?? thisYear);
    setOpen(which);
  }

  function dateField(which: Which, title: string, range: MonthYearRange): React.JSX.Element {
    const month = which === "mfg" ? label.mfgMonth : label.expiryMonth;
    const year = which === "mfg" ? label.mfgYear : label.expiryYear;
    const expanded = open === which;
    const expired = which === "expiry" && isExpired(month, year, now);
    const empty = month === null && year === null;
    return (
      <div
        className="mt-5"
        ref={(el) => {
          fieldRefs.current[which] = el;
        }}
      >
        <button
          type="button"
          aria-expanded={expanded}
          onClick={() => (expanded ? setOpen(null) : openGrid(which))}
          className="flex h-12 w-full items-center justify-between gap-2 rounded-[10px] border border-ink-100 bg-white px-3 text-left"
        >
          <span className="text-[13px] text-ink-500">{title}</span>
          <span className="flex min-w-0 items-center gap-2">
            {expired && (
              <span className="rounded-full bg-danger-bg px-2 py-0.5 text-[11.5px] font-semibold text-danger-text">Expired</span>
            )}
            <span className={cn("truncate text-[15px] tabular-nums", empty ? "text-ink-400" : "font-semibold text-ink-900")}>
              {shownValue(month, year)}
            </span>
          </span>
        </button>
        {expanded && (
          <div className="mt-2">
            <MonthYearPicker
              range={range}
              // The saved month is highlighted only in its own year.
              month={shownYear === year ? month : null}
              year={shownYear}
              onYear={(y) => setShownYear(y)}
              onMonth={(m) => {
                setPair(which, m, shownYear);
                setOpen(null);
              }}
            />
            <button
              type="button"
              onClick={() => {
                setPair(which, null, null);
                setOpen(null);
              }}
              className="mt-2 h-11 w-full rounded-[10px] border border-ink-100 bg-white text-[14px] font-semibold text-ink-700 active:bg-ink-50"
            >
              Not on label
            </button>
          </div>
        )}
      </div>
    );
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div ref={scrollRef} className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 pb-6 pt-2">
        {/* Cancel lives here now (owner): the bottom bar keeps only Qty + Submit. */}
        <button
          type="button"
          onClick={onCancel}
          disabled={busy}
          className="mb-2 inline-flex h-9 items-center gap-1 text-[14px] font-semibold text-brand-700 disabled:text-ink-400"
        >
          <X className="h-4 w-4" aria-hidden="true" />
          {submitLabel === "Update" ? "Cancel edit" : "Change SKU"}
        </button>

        {/* SKU card */}
        <div className="rounded-[12px] border border-ink-100 bg-ink-25 px-3.5 py-3">
          <div className="font-mono text-[17px] font-bold text-ink-900">{sku.material}</div>
          <div className="text-[13px] text-ink-500">
            {sku.inCatalog ? `${sku.description ?? ""}${sku.pack ? ` · ${sku.pack}` : ""}` : "Not in catalog"}
          </div>
        </div>

        <div className="mt-5">
          <div className="mb-2 text-[13px] text-ink-500">Condition</div>
          <div className="grid grid-cols-3 gap-2" role="radiogroup" aria-label="Condition">
            {STOCK_CONDITIONS.map((c) => {
              const on = label.condition === c;
              return (
                <button
                  key={c}
                  type="button"
                  role="radio"
                  aria-checked={on}
                  onClick={() => setLabel((l) => ({ ...l, condition: c }))}
                  className={cn(
                    "h-12 rounded-[10px] border text-[15px]",
                    on ? CONDITION_ON[c] : "border-ink-100 bg-white text-ink-500",
                  )}
                >
                  {CONDITION_LABEL[c]}
                </button>
              );
            })}
          </div>
        </div>

        {dateField("mfg", "Mfg", "past")}
        {dateField("expiry", "Expiry", expiryRange)}

        {/* v27.83 — batch code, optional, typed. */}
        <div className="mt-5" ref={batchRef}>
          <label htmlFor="sc-batch" className="mb-2 block text-[13px] text-ink-500">
            Batch code (optional)
          </label>
          <input
            id="sc-batch"
            type="text"
            autoCapitalize="characters"
            autoCorrect="off"
            autoComplete="off"
            spellCheck={false}
            maxLength={BATCH_CODE_MAX}
            enterKeyHint="done"
            placeholder="Leave blank if none"
            value={batchText}
            onFocus={() => {
              setOpen(null);
              setBatchFocused(true);
            }}
            onBlur={() => setBatchFocused(false)}
            onChange={(e) => setBatchText(e.target.value.replace(/[\r\n]/g, ""))}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                e.currentTarget.blur();
              }
            }}
            className={cn(
              // 16px+: no iOS zoom on focus. Upper-case shown by CSS so the caret never jumps.
              "h-12 w-full rounded-[10px] border border-ink-100 bg-white px-3 font-mono text-[16px] font-semibold uppercase text-ink-900 outline-none",
              "placeholder:font-sans placeholder:font-normal placeholder:normal-case placeholder:text-ink-400",
              "focus:border-brand-600 focus:ring-2 focus:ring-brand-100",
            )}
          />
        </div>
      </div>

      {/* The bottom bar — summary line, then Qty + Submit. Never scrolls; rides the keyboard. */}
      <div
        className="flex flex-none flex-col gap-2 border-t border-ink-100 bg-white px-4 pt-2"
        style={{ paddingBottom: "max(env(safe-area-inset-bottom, 0px), 10px)" }}
      >
        <SummaryLine label={fullLabel} now={now} />

        {/* Why Submit is off (a label reason, or a qty the box refused), or why the save failed. */}
        {(error || labelError || shownError) && (
          <p role="alert" className="truncate text-[12.5px] text-danger-text" aria-live="polite">
            {error || shownError || labelError}
          </p>
        )}

        <div className="flex items-stretch gap-2">
          <input
            id="sc-qty"
            aria-label="Qty (pcs)"
            placeholder="Qty pcs"
            inputMode="numeric"
            pattern="[0-9]*"
            autoComplete="off"
            enterKeyHint="done"
            value={qty}
            onFocus={() => setOpen(null)}
            onChange={(e) => {
              setTouched(true);
              setQty(e.target.value.replace(/[^0-9]/g, "").slice(0, 10));
            }}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                submit();
              }
            }}
            className={cn(
              // 22px: above the 16px iOS zoom threshold.
              "h-12 w-[45%] min-w-0 rounded-[10px] border bg-white px-3 text-center text-[22px] font-semibold tabular-nums text-ink-900 outline-none placeholder:text-[16px] placeholder:font-normal placeholder:text-ink-400",
              "focus:border-brand-600 focus:ring-2 focus:ring-brand-100",
              shownError ? "border-danger" : "border-ink-100",
            )}
          />
          <button
            type="button"
            onClick={submit}
            disabled={!canSubmit}
            className="h-12 min-w-0 flex-1 rounded-[12px] bg-brand-600 text-[16px] font-semibold text-white active:bg-brand-700 disabled:bg-ink-100 disabled:text-ink-400"
          >
            {busy ? "Saving…" : submitLabel}
          </button>
        </div>
      </div>
    </div>
  );
}

/** One line: the condition chip in its colour, then Mfg, Exp and (v27.83)
 *  "B {code}" when there is one. Truncates — never wraps. */
function SummaryLine({ label, now }: { label: LabelValues; now: Date }): React.JSX.Element {
  const mfg = label.mfgMonth !== null && label.mfgYear !== null ? `${MONTHS[label.mfgMonth - 1]} ${label.mfgYear}` : "—";
  const exp =
    label.expiryMonth !== null && label.expiryYear !== null ? `${MONTHS[label.expiryMonth - 1]} ${label.expiryYear}` : "—";
  const expired = isExpired(label.expiryMonth, label.expiryYear, now);
  return (
    <div className="flex min-w-0 items-center gap-2 text-[12.5px] tabular-nums text-ink-500">
      {label.condition ? (
        <span className={cn("flex-none rounded-full px-2 py-0.5 text-[11.5px] font-semibold", CONDITION_CHIP[label.condition])}>
          {CONDITION_LABEL[label.condition]}
        </span>
      ) : (
        <span className="flex-none rounded-full bg-ink-50 px-2 py-0.5 text-[11.5px] font-semibold text-ink-500">No condition</span>
      )}
      <span className="min-w-0 truncate">
        Mfg <span className="font-semibold text-ink-900">{mfg}</span>
        {" · "}
        Exp <span className={cn("font-semibold", expired ? "text-danger-text" : "text-ink-900")}>{exp}</span>
        {expired && <span className="text-danger-text"> · Expired</span>}
        {/* v27.83 — last, so the one-line truncate cuts it first. */}
        {label.batchCode && (
          <>
            {" · "}B <span className="font-mono font-semibold text-ink-900">{label.batchCode}</span>
          </>
        )}
      </span>
    </div>
  );
}
