"use client";

// components/shared/month-year-picker.tsx — the year-on-top / months-below
// tap grid, extracted from components/mrn/line-sheet.tsx `DateBlock`
// (2026-12-02) so MRN and the stock count share one picker.
//
//   range="past"   — this year − 3 … this year; months AFTER the current month
//                    are disabled in the current year. MRN's manufacturing
//                    date (and the stock count's Mfg). This is DateBlock's
//                    behaviour exactly — same years, same disabled months,
//                    same classes.
//   range={{ from, to }} — an explicit year span, EVERY month enabled (no
//                    greying in any year). The stock count's Expiry (last
//                    year … its owner-set cap): expired stock must be
//                    recordable, so nothing is off. The caller owns the span.
//
// "Now" is the IST month (Asia/Kolkata), read ONCE per mount — a sheet left
// open across midnight keeps the lists it opened with, so a month already
// chosen is never disabled mid-edit.
//
// The picker is CONTROLLED and has no open/close of its own: a tap calls
// onMonth / onYear and that is all. Whatever wraps it decides what a tap
// means (MRN: set the batch's month or year; the stock count: a month tap
// sets the value and closes). MRN's behaviour is therefore untouched by
// anything the stock count does with it. (DateBlock read the device's local
// clock; on a phone set to IST the two are the same month.)
//
// Layout: years in rows of four on a tinted band (#f6f8f9), then the twelve
// months, 4 × 3. Every cell 46px, centred, tabular. The right border is
// dropped on column 4 and the bottom border on the last month row, so the
// outer border is never doubled; the LAST year row's bottom rule is the darker
// outer colour so the band reads as separate from the months. With one year
// row (range "past") this renders exactly what DateBlock rendered — checked
// byte-for-byte against the original (390 renders) on 2026-12-02, twice. Selected is
// #1d2939 with white bold text. (Hex kept as DateBlock had it, so MRN's sheet
// does not change by a pixel.)

import { useMemo } from "react";

export type MonthYearRange = "past" | { from: number; to: number };

/** The current year and month in Asia/Kolkata. */
export function istNow(now: Date): { year: number; month: number } {
  const parts = new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Kolkata", year: "numeric", month: "numeric" }).formatToParts(now);
  return {
    year: Number(parts.find((p) => p.type === "year")?.value),
    month: Number(parts.find((p) => p.type === "month")?.value),
  };
}

/** The years a range offers, oldest first. */
export function rangeYears(range: MonthYearRange, thisYear: number): number[] {
  const out: number[] = [];
  const [from, to] = range === "past" ? [thisYear - 3, thisYear] : [range.from, range.to];
  for (let y = from; y <= to; y++) out.push(y);
  return out;
}

/** Is month `m` of `year` pickable in this range? (`year` null → all are.) */
export function monthEnabled(range: MonthYearRange, m: number, year: number | null, cur: { year: number; month: number }): boolean {
  if (range !== "past") return true; // an explicit span greys nothing
  if (year !== cur.year) return true;
  return m <= cur.month;
}

export function MonthYearPicker({
  range,
  month,
  year,
  onMonth,
  onYear,
  yearsOneRow = false,
  now: nowProp,
}: {
  range: MonthYearRange;
  month: number | null;
  year: number | null;
  onMonth: (m: number) => void;
  onYear: (y: number) => void;
  /**
   * Put EVERY year on one row of equal cells (the stock count's 6-year Expiry
   * span, so the months never drop out of view). Default false = the four-
   * per-row band above, which is what MRN renders — byte-identical to the
   * original DateBlock (re-checked 390/390, 2026-12-02).
   */
  yearsOneRow?: boolean;
  /** Tests only — defaults to the clock, read once per mount. */
  now?: Date;
}): React.JSX.Element {
  const now = useMemo(() => nowProp ?? new Date(), [nowProp]);
  const cur = istNow(now);
  const years = rangeYears(range, cur.year);
  const yearRows = Math.ceil(years.length / 4);
  // Blank cells finish a short last year row (a span that is not a multiple of four). None for "past".
  const fillers = yearRows * 4 - years.length;

  const cell =
    "h-[46px] flex items-center justify-center font-semibold tabular-nums border-r border-b border-[#e6eaee]";

  const monthButtons = Array.from({ length: 12 }, (_, i) => i + 1).map((m) => {
    const on = month === m;
    const disabled = !monthEnabled(range, m, year, cur);
    return (
      <button
        key={m}
        type="button"
        disabled={disabled}
        aria-pressed={on}
        aria-label={`Month ${m}`}
        onClick={() => onMonth(m)}
        className={
          cell +
          " text-[15.5px] " +
          (m % 4 === 0 ? "border-r-0 " : "") +
          (m >= 9 ? "border-b-0 " : "") +
          (on
            ? "bg-[#1d2939] font-bold text-white"
            : disabled
              ? "cursor-not-allowed bg-[#fbfcfd] text-[#d6dade]"
              : "bg-white text-[#475467]")
        }
      >
        {m}
      </button>
    );
  });

  if (yearsOneRow) {
    // One row of N equal year cells, then the same 4 × 3 months. The years'
    // bottom rule is the darker outer colour, as in the default band.
    return (
      <div className="overflow-hidden rounded-[12px] border border-[#dfe3e8]">
        <div className="grid" style={{ gridTemplateColumns: `repeat(${years.length}, minmax(0, 1fr))` }}>
          {years.map((y, i) => {
            const on = year === y;
            return (
              <button
                key={y}
                type="button"
                aria-pressed={on}
                onClick={() => onYear(y)}
                className={
                  cell +
                  " border-b-[#dfe3e8] text-[14.5px] tracking-[0.01em] " +
                  (i === years.length - 1 ? "border-r-0 " : "") +
                  (on ? "bg-[#1d2939] font-bold text-white" : "bg-[#f6f8f9] text-[#475467]")
                }
              >
                {y}
              </button>
            );
          })}
        </div>
        <div className="grid grid-cols-4">{monthButtons}</div>
      </div>
    );
  }

  return (
    <div className="grid grid-cols-4 overflow-hidden rounded-[12px] border border-[#dfe3e8]">
      {years.map((y, i) => {
        const on = year === y;
        const lastRow = Math.floor(i / 4) === yearRows - 1;
        return (
          <button
            key={y}
            type="button"
            aria-pressed={on}
            onClick={() => onYear(y)}
            className={
              cell +
              " text-[14.5px] tracking-[0.01em] " +
              // The year band's bottom rule is the DARKER outer colour, so the
              // band reads as separated from the months rather than as a
              // fourth month row.
              (lastRow ? "border-b-[#dfe3e8] " : "") +
              (i % 4 === 3 ? "border-r-0 " : "") +
              (on ? "bg-[#1d2939] font-bold text-white" : "bg-[#f6f8f9] text-[#475467]")
            }
          >
            {y}
          </button>
        );
      })}
      {Array.from({ length: fillers }, (_, i) => (
        <div
          key={`f${i}`}
          aria-hidden="true"
          className={cell + " border-b-[#dfe3e8] bg-[#f6f8f9] " + (i === fillers - 1 ? "border-r-0" : "")}
        />
      ))}

      {monthButtons}
    </div>
  );
}
