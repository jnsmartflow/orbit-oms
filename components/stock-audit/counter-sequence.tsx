"use client";

// components/stock-audit/counter-sequence.tsx — the desk's COUNT SEQUENCE
// (2026-12-02): one counter's lines in the order they counted them, #1, #2 …
// Use: when one count looks wrong, the lines counted just before and after it
// were on the same shelf.
//
//   • CounterSequenceView — the full list, opened from a Progress row (or from
//     a ledger's Before / after → "Open full list ›", scrolled to that row).
//     Header: name · audit · lines · pcs · first → last, the amber clock tag;
//     "‹ All counters"; a search box that filters THIS list in the browser
//     (numbers do not change — they are the counter's, not the filter's).
//   • BeforeAfterPanel — under the ledger: that counter's 5 rows before the
//     entry, the entry (highlighted) and 5 after, removed rows included.
//
// 🔴 THE ORDER AND THE NUMBERS COME FROM THE SERVER, which builds them with
// lib/stock-audit/sequence.ts (getCounterSequence). Nothing here sorts or
// numbers; the window is sequence.ts seqWindow. Removed rows: greyed, struck
// through, "Removed" in the # column, out of every total.
//
// v27.83 — the full list has a Batch column after Expiry ("—" when null);
// the Before / after panel keeps its nine columns (SeqTable showBatch).
//
// CLAUDE_UI §27 fixed table standard (via audit-tables.tsx Table).

import { useEffect, useMemo, useRef } from "react";
import { cn } from "@/lib/utils";
import type { CounterSeqRow, CounterSequence } from "@/lib/stock-audit/types";
import { isExpired } from "@/lib/stock-audit/line-fields";
import { seqWindow } from "@/lib/stock-audit/sequence";
import { ClockAheadTag, ConditionChip, MONO, NUM, NotInCatalogTag, TD, TH, Table, monthYear } from "./audit-tables";
import { fmtDateTime } from "./audit-api";
import { fmtPcs } from "./count-api";

/** "02 Dec, 09:05:12" in IST — the sequence needs seconds. */
export function fmtSeqTime(iso: string): string {
  return new Date(iso).toLocaleString("en-IN", {
    timeZone: "Asia/Kolkata",
    day: "2-digit",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  });
}

const WIDTHS = ["7%", "15%", "11%", "24%", "7%", "7%", "9%", "9%", "11%"];
/** With the v27.83 Batch column (the full list only). */
const WIDTHS_BATCH = ["6%", "14%", "11%", "19%", "6%", "7%", "9%", "9%", "11%", "8%"];

function SeqTable({
  rows,
  highlightId,
  rowRef,
  emptyText,
  showBatch = false,
}: {
  rows: readonly CounterSeqRow[];
  highlightId: number | null;
  rowRef?: (lineId: number, el: HTMLTableRowElement | null) => void;
  emptyText: string;
  /** v27.83 — add the Batch column after Expiry (the full list; not the panel). */
  showBatch?: boolean;
}): React.JSX.Element {
  const now = new Date();
  return (
    <Table
      widths={showBatch ? WIDTHS_BATCH : WIDTHS}
      head={
        <tr>
          <th className={cn(TH, "text-right")}>#</th>
          <th className={TH}>Counted at</th>
          <th className={TH}>SKU</th>
          <th className={TH}>Description</th>
          <th className={TH}>Pack</th>
          <th className={cn(TH, "text-right")}>Qty</th>
          <th className={TH}>Condition</th>
          <th className={TH}>Mfg</th>
          <th className={TH}>Expiry</th>
          {showBatch && <th className={TH}>Batch</th>}
        </tr>
      }
    >
      {rows.length === 0 ? (
        <tr>
          <td colSpan={showBatch ? 10 : 9} className="px-3.5 py-6 text-center text-[12px] text-ink-400">
            {emptyText}
          </td>
        </tr>
      ) : (
        rows.map((r) => {
          const mfg = monthYear(r.mfgMonth, r.mfgYear);
          const exp = monthYear(r.expiryMonth, r.expiryYear);
          const expired = isExpired(r.expiryMonth, r.expiryYear, now);
          const gone = r.isRemoved;
          return (
            <tr
              key={r.lineId}
              ref={rowRef ? (el) => rowRef(r.lineId, el) : undefined}
              className={cn(r.lineId === highlightId && "bg-brand-50", gone && "text-ink-400")}
            >
              <td className={cn(TD, NUM, gone ? "text-ink-400" : "font-semibold text-ink-900")}>
                {gone ? "Removed" : r.seq}
              </td>
              <td className={cn(TD, "tabular-nums", gone && "text-ink-400 line-through")}>
                {r.atFallback && <span title="No phone time on this line — the server's receive time is shown">≈ </span>}
                {fmtSeqTime(r.at)}
              </td>
              <td className={cn(TD, MONO, gone ? "text-ink-400 line-through" : "font-medium text-ink-900")}>
                {r.material}
                {!r.inCatalog && !gone && <NotInCatalogTag />}
              </td>
              <td className={cn(TD, gone ? "text-ink-400 line-through" : "text-ink-900")}>{r.description ?? "—"}</td>
              <td className={cn(TD, gone && "text-ink-400 line-through")}>{r.pack ?? "—"}</td>
              <td className={cn(TD, NUM, gone ? "text-ink-400 line-through" : "text-ink-900")}>{fmtPcs(r.qty)}</td>
              <td className={cn(TD, gone && "opacity-50")}>
                <ConditionChip condition={r.condition} />
              </td>
              <td className={cn(TD, "tabular-nums", gone || !mfg ? "text-ink-400" : "text-ink-900")}>{mfg ?? "—"}</td>
              <td
                className={cn(
                  TD,
                  "tabular-nums",
                  gone || !exp ? "text-ink-400" : expired ? "text-danger-text" : "text-ink-900",
                )}
              >
                {exp ?? "—"}
                {expired && !gone && <span className="ml-1 font-semibold">Expired</span>}
              </td>
              {showBatch && (
                <td className={cn(TD, gone || !r.batchCode ? "text-ink-400" : cn(MONO, "text-ink-900"))}>
                  {r.batchCode ?? "—"}
                </td>
              )}
            </tr>
          );
        })
      )}
    </Table>
  );
}

export function CounterSequenceView({
  seq,
  error,
  query,
  onQuery,
  focusLineId,
  onBack,
}: {
  seq: CounterSequence | null;
  error: string | null;
  query: string;
  onQuery: (q: string) => void;
  /** Scroll to + highlight this line once loaded (from "Open full list ›"). */
  focusLineId: number | null;
  onBack: () => void;
}): React.JSX.Element {
  const rowEls = useRef(new Map<number, HTMLTableRowElement>());
  const needle = query.trim().toUpperCase();
  const shown = useMemo(() => {
    const rows = seq?.rows ?? [];
    if (needle === "") return rows;
    return rows.filter((r) => r.material.includes(needle) || (r.description ?? "").toUpperCase().includes(needle));
  }, [seq, needle]);

  // Land on the row we came for (desk: scrolling the page is fine here).
  useEffect(() => {
    if (focusLineId === null || !seq) return;
    const el = rowEls.current.get(focusLineId);
    if (el) el.scrollIntoView({ block: "center" });
  }, [focusLineId, seq]);

  return (
    <div>
      <button type="button" onClick={onBack} className="mb-2 text-[13px] font-semibold text-brand-700 hover:underline">
        ‹ All counters
      </button>
      {error && <p className="mb-2 text-[13px] text-danger-text">{error}</p>}
      {!seq && !error && <p className="text-[13px] text-ink-400">Loading…</p>}
      {seq && (
        <>
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2.5">
            <div>
              <h3 className="text-[15px] font-semibold text-ink-900">
                {seq.name}
                {seq.clockAheadMin !== null && <ClockAheadTag minutes={seq.clockAheadMin} />}
              </h3>
              <p className="text-[12px] text-ink-500">
                {seq.auditNumber} · {fmtPcs(seq.lines)} {seq.lines === 1 ? "line" : "lines"} · {fmtPcs(seq.pieces)} pcs
                {seq.firstAt && seq.lastAt && ` · ${fmtDateTime(seq.firstAt)} → ${fmtDateTime(seq.lastAt)}`}
              </p>
            </div>
            <input
              type="text"
              value={query}
              onChange={(e) => onQuery(e.target.value)}
              placeholder="Filter this list — SKU or description"
              className="h-9 w-[280px] rounded-md border border-ink-100 bg-white px-3 text-[13px] text-ink-900 outline-none focus:border-brand-600"
            />
          </div>
          {needle !== "" && (
            <p className="mb-2 text-[12px] text-ink-500">
              {shown.length} of {seq.rows.length} rows match — numbers are this counter&apos;s, not the filter&apos;s.
            </p>
          )}
          <SeqTable
            rows={shown}
            highlightId={focusLineId}
            rowRef={(id, el) => {
              if (el) rowEls.current.set(id, el);
              else rowEls.current.delete(id);
            }}
            emptyText={seq.rows.length === 0 ? "No lines" : "No row matches the filter"}
            showBatch
          />
        </>
      )}
    </div>
  );
}

export function BeforeAfterPanel({
  seq,
  error,
  lineId,
  onOpenFull,
  onClose,
}: {
  seq: CounterSequence | null;
  error: string | null;
  lineId: number;
  onOpenFull: () => void;
  onClose: () => void;
}): React.JSX.Element {
  const index = seq ? seq.rows.findIndex((r) => r.lineId === lineId) : -1;
  const w = seq ? seqWindow(seq.rows, index, 5) : null;
  const rows = w && w.at ? [...w.before, w.at, ...w.after] : [];
  return (
    <div className="mt-4 rounded-[10px] border border-ink-100 bg-white p-3.5">
      <div className="mb-2.5 flex flex-wrap items-center justify-between gap-2">
        <div className="text-[13px] font-semibold text-ink-900">
          Before / after{seq ? ` — ${seq.name}` : ""}
          {seq?.clockAheadMin != null && <ClockAheadTag minutes={seq.clockAheadMin} />}
          <span className="ml-2 text-[12px] font-normal text-ink-500">5 counted before and after this entry</span>
        </div>
        <div className="flex gap-3">
          {seq && (
            <button type="button" onClick={onOpenFull} className="text-[12px] font-semibold text-brand-700 hover:underline">
              Open full list ›
            </button>
          )}
          <button type="button" onClick={onClose} className="text-[12px] font-semibold text-ink-500 hover:text-ink-900">
            Close
          </button>
        </div>
      </div>
      {error && <p className="text-[13px] text-danger-text">{error}</p>}
      {!seq && !error && <p className="text-[13px] text-ink-400">Loading…</p>}
      {seq && (
        <SeqTable
          rows={rows}
          highlightId={lineId}
          emptyText="This entry is no longer in the counter's list — refresh the ledger."
        />
      )}
    </div>
  );
}
