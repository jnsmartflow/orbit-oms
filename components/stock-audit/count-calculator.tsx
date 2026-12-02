"use client";

// components/stock-audit/count-calculator.tsx — the entry screen for one
// count, NEW or EDIT. (The file keeps its old name; there is no calculator
// any more.)
//
// ORDER, top to bottom (owner, 2026-12-02, after an iPhone test): SKU card →
// Condition → Mfg → Expiry → Qty (pcs). The label comes BEFORE the qty so a
// counter working down the screen cannot skip it.
//
// 🔴 SUBMIT + CANCEL ARE A FIXED FOOTER, ALWAYS — never inline under the qty.
// The previous build drew them inline while the keyboard was up, and on iOS
// Submit jumped up between Qty and Condition, so counters tapped it and
// skipped the condition and the dates. Now the footer is a flex-none sibling
// of the scroll area, and the shell sizes the whole screen to
// `var(--vvh, 100vh)` while this is open (lib/hooks/use-vvh.ts, /po's
// mechanism), so with the keyboard up the footer sits just above it.
// The qty box is NOT auto-focused: the keyboard opens only when the counter
// reaches Qty.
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
//     (components/shared/month-year-picker.tsx): Mfg range "past" (this year
//     − 3 … this year, future months off), Expiry range "future" (this year …
//     + 10, past months off). "Not on label" clears the pair (sent as null).
//     A saved expiry before the current IST month shows a red "Expired" tag.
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
import { MonthYearPicker, type MonthYearRange } from "@/components/shared/month-year-picker";

const CONDITION_LABEL: Record<StockCondition, string> = { sound: "Sound", leaky: "Leaky", damaged: "Damaged" };

/** Selected state per condition — the status families (UI §2.1). */
const CONDITION_ON: Record<StockCondition, string> = {
  sound: "border-ok bg-ok-bg font-semibold text-ok-text",
  leaky: "border-warn bg-warn-bg font-semibold text-warn-text",
  damaged: "border-danger bg-danger-bg font-semibold text-danger-text",
};

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** "Aug 2026"; a half-picked pair says which half is missing. */
function shownValue(month: number | null, year: number | null): string {
  if (month !== null && year !== null) return `${MONTHS[month - 1]} ${year}`;
  if (month !== null) return `${MONTHS[month - 1]} · pick the year`;
  if (year !== null) return `${year} · pick the month`;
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
  // Read the clock once per mount (the MRN rule): a screen left open across
  // midnight keeps the rules it opened with.
  const now = useMemo(() => new Date(), []);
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
          onClick={() => setOpen(expanded ? null : which)}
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
              month={month}
              year={year}
              onMonth={(m) => setPair(which, m, year)}
              onYear={(y) => setPair(which, month, y)}
            />
            <div className="mt-2 flex gap-2">
              <button
                type="button"
                onClick={() => {
                  setPair(which, null, null);
                  setOpen(null);
                }}
                className="h-11 flex-1 rounded-[10px] border border-ink-100 bg-white text-[14px] font-semibold text-ink-700 active:bg-ink-50"
              >
                Not on label
              </button>
              <button
                type="button"
                onClick={() => setOpen(null)}
                className="h-11 flex-1 rounded-[10px] bg-ink-50 text-[14px] font-semibold text-ink-900 active:bg-ink-100"
              >
                Done
              </button>
            </div>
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
        {dateField("expiry", "Expiry", "future")}

        <label htmlFor="sc-qty" className="mb-2 mt-5 block text-[13px] text-ink-500">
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
            "h-16 w-full scroll-mb-4 rounded-[10px] border bg-white text-center text-[32px] font-semibold tabular-nums text-ink-900 outline-none",
            "focus:border-brand-600 focus:ring-2 focus:ring-brand-100",
            shownError ? "border-danger" : "border-ink-100",
          )}
        />
        <div className="mt-1.5 min-h-[18px] text-[13px] text-danger-text" aria-live="polite">
          {shownError}
        </div>

        <div className="min-h-[18px] text-[13px] text-danger-text" aria-live="polite">
          {labelError}
        </div>
      </div>

      {/* The footer — ALWAYS here, never inline (see the header). */}
      <div
        className="flex flex-none flex-col gap-2.5 border-t border-ink-100 bg-white px-4 pt-3"
        style={{ paddingBottom: "max(env(safe-area-inset-bottom, 0px), 12px)" }}
      >
        {error && (
          <p role="alert" className="rounded-[10px] bg-danger-bg px-3 py-2.5 text-[14px] text-danger-text">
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
          className="h-[48px] w-full rounded-[12px] text-[15px] font-semibold text-brand-700 active:bg-ink-50"
        >
          Cancel
        </button>
      </div>
    </div>
  );
}
