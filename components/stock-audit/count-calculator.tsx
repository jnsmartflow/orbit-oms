"use client";

// components/stock-audit/count-calculator.tsx — the one-box qty entry, for a
// NEW line and for an EDIT. (The file keeps its old name; there is no
// calculator any more.)
//
// v27.79 (Smart Flow, 2026-11-03): pick SKU → type ONE number, "Qty (pcs)" →
// Submit. No Pieces/Cartons, no stack/depth/rows/pcs-per-carton/loose — the
// counter does the maths off the app. Qty is ALWAYS pieces. An edit changes
// the qty only (the SKU is the line's own).
//
// 🔴 THE RULE IS lib/stock-audit/calc.ts validateQty — the SAME one the
// server runs on the body. Submit is enabled only for a qty it accepts.
//
// ⚠ THE FOOTER FOLLOWS keyboardOpen, NEVER FOCUS (CLAUDE_UI §55). With the
// keyboard down, Submit/Cancel sit in a fixed footer in the thumb zone (the
// shell hides the tab bar while this is open — hideBar). With the keyboard UP
// the footer is not drawn and the same two buttons render inline under the
// box instead, so Submit is reachable without dismissing the keyboard. Never
// both at once.
//
// LABEL FIELDS (v27.82, 2026-12-02) — under the qty: Condition (Sound /
// Leaky / Damaged, ONE per entry; a NEW count defaults to Sound and must have
// one), Mfg and Expiry (month + year DROPDOWNS only, no typing; each optional,
// month and year together or neither — "Clear" empties both).
//   · Mfg years: IST year − 5 … this year; months after the current IST month
//     are disabled in the current year.
//   · Expiry years: − 5 … + 5 — past is allowed, to record expired stock; an
//     expiry before the current IST month shows a red "Expired" tag.
// 🔴 THE RULES ARE lib/stock-audit/line-fields.ts parseLineFields — the SAME
// function the server runs (ranges, pairs, no future mfg, expiry later than
// mfg). Submit is enabled only when it accepts the label.

import { useEffect, useMemo, useRef, useState } from "react";
import { cn } from "@/lib/utils";
import { useKeyboardOpen } from "@/lib/hooks/use-keyboard-open";
import { validateQty } from "@/lib/stock-audit/calc";
import {
  STOCK_CONDITIONS,
  isExpired,
  maxMfgMonth,
  parseLineFields,
  pickerYears,
  type LabelValues,
  type StockCondition,
} from "@/lib/stock-audit/line-fields";

const CONDITION_LABEL: Record<StockCondition, string> = { sound: "Sound", leaky: "Leaky", damaged: "Damaged" };
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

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
  /** v27.82 — the label as it starts (a new count: condition "sound"). */
  initialLabel: LabelValues;
  /** A NEW count must have a condition; an edit of an old line may leave it empty. */
  requireCondition: boolean;
  onSubmit: (qty: string, label: LabelValues) => void;
  onCancel: () => void;
}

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
  // Read the clock once per mount (the MRN DateBlock rule): a sheet left open
  // across midnight keeps the lists it opened with.
  const now = useMemo(() => new Date(), []);
  const [touched, setTouched] = useState(false);
  const keyboardOpen = useKeyboardOpen();
  const inputRef = useRef<HTMLInputElement | null>(null);

  // Focus the box on open (autoFocus alone is unreliable after a tap on iOS).
  useEffect(() => {
    const t = setTimeout(() => inputRef.current?.focus(), 50);
    return () => clearTimeout(t);
  }, []);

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

  const actions = (
    <div className="flex flex-col gap-2.5">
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
  );

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 pb-6 pt-4">
        <div className="font-mono text-[17px] font-bold text-ink-900">{sku.material}</div>
        <div className="mb-5 text-[13px] text-ink-500">
          {sku.inCatalog ? `${sku.description ?? ""}${sku.pack ? ` · ${sku.pack}` : ""}` : "Not in catalog"}
        </div>

        <label htmlFor="sc-qty" className="mb-2 block text-[13px] text-ink-500">
          Qty (pcs)
        </label>
        <input
          id="sc-qty"
          ref={inputRef}
          inputMode="numeric"
          pattern="[0-9]*"
          autoComplete="off"
          autoFocus
          enterKeyHint="done"
          value={qty}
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
            "h-16 w-full rounded-[10px] border bg-white text-center text-[32px] font-semibold tabular-nums text-ink-900 outline-none",
            "focus:border-brand-600 focus:ring-2 focus:ring-brand-100",
            shownError ? "border-danger" : "border-ink-100",
          )}
        />

        <div className="mt-1.5 min-h-[18px] text-[13px] text-danger-text" aria-live="polite">
          {shownError}
        </div>

        {keyboardOpen && <div className="mt-2">{actions}</div>}

        <div className="mt-4">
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
                    on ? "border-data-slate bg-ink-25 font-semibold text-ink-900" : "border-ink-100 bg-white text-ink-500",
                  )}
                >
                  {CONDITION_LABEL[c]}
                </button>
              );
            })}
          </div>
        </div>

        <MonthYearPicker
          id="sc-mfg"
          title="Mfg"
          month={label.mfgMonth}
          year={label.mfgYear}
          years={pickerYears("mfg", now)}
          maxMonth={maxMfgMonth(label.mfgYear, now)}
          expired={false}
          onChange={(m, y) => setLabel((l) => ({ ...l, mfgMonth: m, mfgYear: y }))}
        />
        <MonthYearPicker
          id="sc-exp"
          title="Expiry"
          month={label.expiryMonth}
          year={label.expiryYear}
          years={pickerYears("expiry", now)}
          maxMonth={12}
          expired={isExpired(label.expiryMonth, label.expiryYear, now)}
          onChange={(m, y) => setLabel((l) => ({ ...l, expiryMonth: m, expiryYear: y }))}
        />

        <div className="mt-2 min-h-[18px] text-[13px] text-danger-text" aria-live="polite">
          {labelError}
        </div>
      </div>

      {!keyboardOpen && (
        <div
          className="flex-none border-t border-ink-100 bg-white px-4 pt-3"
          style={{ paddingBottom: "max(env(safe-area-inset-bottom, 0px), 12px)" }}
        >
          {actions}
        </div>
      )}
    </div>
  );
}

/** Month + year dropdowns (no free typing) with a Clear link. Months above
 *  `maxMonth` are disabled. A stored year outside the list (an old line) is
 *  still offered so the select can show it. */
function MonthYearPicker({
  id,
  title,
  month,
  year,
  years,
  maxMonth,
  expired,
  onChange,
}: {
  id: string;
  title: string;
  month: number | null;
  year: number | null;
  years: number[];
  maxMonth: number;
  expired: boolean;
  onChange: (month: number | null, year: number | null) => void;
}): React.JSX.Element {
  const yearList = year !== null && !years.includes(year) ? [...years, year].sort((a, b) => a - b) : years;
  const select =
    "h-12 w-full rounded-[10px] border border-ink-100 bg-white px-3 text-[16px] text-ink-900 outline-none focus:border-brand-600";
  return (
    <div className="mt-4">
      <div className="mb-2 flex items-center gap-2">
        <span className="text-[13px] text-ink-500">{title} (optional)</span>
        {expired && (
          <span className="rounded-full bg-danger-bg px-2 py-0.5 text-[11.5px] font-semibold text-danger-text">Expired</span>
        )}
        {(month !== null || year !== null) && (
          <button
            type="button"
            onClick={() => onChange(null, null)}
            className="ml-auto text-[13px] font-semibold text-brand-700"
          >
            Clear
          </button>
        )}
      </div>
      <div className="grid grid-cols-2 gap-2">
        <select
          id={`${id}-month`}
          aria-label={`${title} month`}
          value={month ?? ""}
          onChange={(e) => onChange(e.target.value === "" ? null : Number(e.target.value), year)}
          className={select}
        >
          <option value="">Month</option>
          {MONTHS.map((name, i) => (
            <option key={name} value={i + 1} disabled={i + 1 > maxMonth}>
              {String(i + 1).padStart(2, "0")} · {name}
            </option>
          ))}
        </select>
        <select
          id={`${id}-year`}
          aria-label={`${title} year`}
          value={year ?? ""}
          onChange={(e) => onChange(month, e.target.value === "" ? null : Number(e.target.value))}
          className={select}
        >
          <option value="">Year</option>
          {yearList.map((y) => (
            <option key={y} value={y}>
              {y}
            </option>
          ))}
        </select>
      </div>
    </div>
  );
}
