"use client";

// Floor › On hold — the STATS PANEL above the toolbar (2026-11-30, owner;
// mockup docs/mockups/floor-hold/hold-by-division.html, Frame 1).
//
//   left   TOTAL ON HOLD · the litres, big · "{n} bills · {t} t"
//   right  one bar, a segment per division (highest litres first, the colours
//          of the Floor tab's division band — ship-to-blocks.tsx BAND_COLOURS),
//          and UNDER each segment, as wide as it and aligned to its left edge:
//          dot + code + name / litres / "{n} bills · {pct}%".
//
// The widths come from segmentWidths (min 18% so every label fits); the % in
// the text is the TRUE share, never the widened width. Everything is computed
// in lib/floor/hold-divisions.ts — the same figures the bands and the XLS use.
// It reads the rows the tab is showing (All / Today + search + flags).
// Nothing is drawn for an empty list — never a "0 L".

import { BAND_COLOURS } from "./ship-to-blocks";
import { segmentWidths, type HoldDivisionView } from "@/lib/floor/hold-divisions";

const whole = (n: number) => Math.round(n).toLocaleString("en-US");
const bills = (n: number) => `${n} ${n === 1 ? "bill" : "bills"}`;

/** "132 t" — "+" when some bill has no weight (a lower bound); null for none. */
function tonnes(kg: number, unknown: number): string | null {
  if (kg <= 0) return null;
  const t = kg / 1000;
  return `${t < 10 ? t.toFixed(1) : whole(t)}${unknown > 0 ? "+" : ""} t`;
}

export function HoldStats({ view }: { view: HoldDivisionView }) {
  const { divisions, total } = view;
  if (total.obds === 0) return null;
  const widths = segmentWidths(divisions);
  const t = tonnes(total.kg, total.kgUnknown);
  return (
    <div className="grid grid-cols-[220px_1fr] gap-7 border-b border-ink-100 bg-white px-[18px] pb-4 pt-[18px]">
      <div>
        <div className="text-[11px] font-semibold uppercase tracking-[0.06em] text-ink-500">Total on hold</div>
        <div className="mt-0.5 text-[32px] font-bold leading-[1.15] tracking-[-0.02em] tabular-nums text-ink-900">
          {whole(total.litres)}
          <span className="ml-1 text-[16px] font-semibold text-ink-500">L</span>
        </div>
        <div className="mt-0.5 text-[12.5px] tabular-nums text-ink-500">
          {bills(total.obds)}
          {t ? ` · ${t}` : ""}
        </div>
      </div>
      <div className="min-w-0">
        <div className="mb-3 mt-5 flex h-[10px] overflow-hidden rounded-[5px] bg-ink-50">
          {divisions.map((d, i) => (
            <i
              key={d.key}
              className={`block h-full ${i > 0 ? "border-l-2 border-white" : ""}`}
              style={{ width: `${widths[i]}%`, background: BAND_COLOURS[d.key].fg }}
              title={d.name}
            />
          ))}
        </div>
        <div className="flex">
          {divisions.map((d, i) => (
            <div key={d.key} className="flex min-w-0 flex-col gap-px pr-2.5" style={{ width: `${widths[i]}%` }}>
              <div className="flex min-w-0 items-center gap-1.5 text-[12px] text-ink-700">
                <span className="h-2 w-2 shrink-0 rounded-[2px]" style={{ background: BAND_COLOURS[d.key].fg }} />
                {d.key !== "other" && <span className="font-bold tabular-nums">{d.key}</span>}
                <span className="truncate">{d.name}</span>
              </div>
              <div className="text-[16px] font-semibold tabular-nums text-ink-900">
                {whole(d.litres)}
                <span className="ml-1 text-[12px] font-normal text-ink-500">L</span>
              </div>
              <div className="truncate text-[12px] tabular-nums text-ink-500">
                {bills(d.obds)} · {Math.round(d.pct)}%
              </div>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
