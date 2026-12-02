"use client";

// components/stock-audit/count-calculator.tsx — the entry screen for one
// count, NEW or EDIT. (The file keeps its old name; there is no calculator
// any more.)
//
// LAYOUT (owner, 2026-12-02, after two iPhone tests):
//   • a SCROLLING middle — SKU card → Condition → Mfg → Expiry. The label
//     comes first so a counter working down the screen cannot skip it.
//   • a FIXED bottom bar — Qty (pcs), then Submit, then Cancel.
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
//       Expiry — last year … EXPIRY_LAST_YEAR, NO month greyed out (expired
//                stock must be recordable). A saved expiry before the
//                current IST month shows a red "Expired" tag.
// 🔴 THE RULES ARE lib/stock-audit/line-fields.ts parseLineFields — the SAME
// function the server runs (pairs, ranges, no future mfg, expiry later than
// mfg). Submit is enabled only when it accepts the label.
//
// Every value comes from the props at MOUNT: the shell remounts this screen
// for each new count (condition Sound, dates blank) and for each edit (the
// saved values).

import { useMemo, useState } from "react";
import { cn } from "@/lib/utils";
import { validateQty } from "@/lib/stock-audit/calc";
import {
  STOCK_CONDITIONS,
  isExpired,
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

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/**
 * The LAST year the Expiry grid offers. 🔴 OWNER-SET CAP (2026-12-02), not a
 * rule of the data: the server and the database accept any expiry year
 * 2000…2100 (chk_sal_expiry_year). Raise it here when the owner says so.
 * The grid runs from LAST YEAR (IST) to this; once last year passes the cap
 * the grid shows last year alone rather than nothing.
 */
const EXPIRY_LAST_YEAR = 2030;

/** "Aug 2026", or "Tap to pick" when empty (a pair is set whole, never half). */
function shownValue(month: number | null, year: number | null): string {
  if (month !== null && year !== null) return `${MONTHS[month - 1]} ${year}`;
  return "Tap to pick";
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
  const [open, setOpen] = useState<Which | null>(null);
  /** The year the open grid is showing — not saved until a month is tapped. */
  const [shownYear, setShownYear] = useState<number>(0);
  // Read the clock once per mount (the MRN rule): a screen left open across
  // midnight keeps the rules it opened with.
  const now = useMemo(() => new Date(), []);
  const thisYear = istNow(now).year;
  const expiryRange: MonthYearRange = {
    from: thisYear - 1,
    to: Math.max(EXPIRY_LAST_YEAR, thisYear - 1),
  };
  const [touched, setTouched] = useState(false);

  const result = validateQty(qty);
  const shownError = touched && !result.ok ? result.message : "";

  // The server's own rule set, on the whole label.
  const parsed = parseLineFields({ ...label }, "create", now);
  const labelError =
    requireCondition && label.condition === null ? "Pick a condition" : parsed.ok ? "" : parsed.message;
  const canSubmit = result.ok && labelError === "" && !busy;

  function submit(): void {
    setTouched(true);
    if (!canSubmit) return;
    onSubmit(qty, label);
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
      <div className="mt-5">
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
      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 pb-6 pt-4">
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
      </div>

      {/* The bottom bar — Qty, Submit, Cancel. Never scrolls; rides the keyboard. */}
      <div
        className="flex flex-none flex-col border-t border-ink-100 bg-white px-4 pt-3"
        style={{ paddingBottom: "max(env(safe-area-inset-bottom, 0px), 12px)" }}
      >

        <label htmlFor="sc-qty" className="mb-1.5 block text-[13px] text-ink-500">
          Qty (pcs)
        </label>
        <input
          id="sc-qty"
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
            // 32px: well above the 16px iOS zoom threshold.
            "h-14 w-full rounded-[10px] border bg-white text-center text-[32px] font-semibold tabular-nums text-ink-900 outline-none",
            "focus:border-brand-600 focus:ring-2 focus:ring-brand-100",
            shownError ? "border-danger" : "border-ink-100",
          )}
        />
        {/* Why Submit is off: the qty, else the label. One line, never both. */}
        <div className="mb-1.5 mt-1 min-h-[18px] text-[13px] text-danger-text" aria-live="polite">
          {shownError || labelError}
        </div>

        {error && (
          <p role="alert" className="mb-2.5 rounded-[10px] bg-danger-bg px-3 py-2.5 text-[14px] text-danger-text">
            {error}
          </p>
        )}
        <button
          type="button"
          onClick={submit}
          disabled={!canSubmit}
          className="h-[52px] w-full rounded-[12px] bg-brand-600 text-[16px] font-semibold text-white active:bg-brand-700 disabled:bg-ink-100 disabled:text-ink-400"
        >
          {busy ? "Saving…" : submitLabel}
        </button>
        <button
          type="button"
          onClick={onCancel}
          disabled={busy}
          className="mt-1 h-[44px] w-full rounded-[12px] text-[15px] font-semibold text-brand-700 active:bg-ink-50"
        >
          Cancel
        </button>
      </div>
    </div>
  );
}
