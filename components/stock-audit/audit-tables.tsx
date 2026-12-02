"use client";

// components/stock-audit/audit-tables.tsx — the desk's three tables: SKU
// summary, one SKU's ledger, per-person progress (everyone with live lines).
//
// CLAUDE_UI §27 fixed table standard: table-layout fixed, a <colgroup> of
// percentage widths, 32px header / 36px rows, 10px uppercase header, 11px data,
// SKU codes in mono, ellipsis on overflow. (CORE §3 cites this as "§40" — a
// stale section number; §27 is the standard.)
//
// PHASE 1 HAS NO BOOK STOCK: no Book / Variance columns, no status tags beyond
// "Not in catalog". v27.79 (2026-11-03): a line is ONE qty, always pieces.
// The SKU summary keeps its "Total pcs" label; the field behind it is `qty`.
//
// v27.82 (2026-12-02) — condition / mfg / expiry:
//   • SKU summary: Sound / Leaky / Damaged pcs after Total. Total stays the
//     FULL count; NULL-condition lines (every pre-v27.82 line) are in Total
//     only, so the three can sum to less. Leaky in warn-text, Damaged in
//     danger-text, only when > 0; zeros in ink-400. A totals row sums every
//     column of the rows SHOWN (search filters them) with summary.ts sumRows —
//     the per-SKU numbers themselves come from queries.ts, never re-added here.
//   • Ledger: Counted by · Condition (chip, "—" when NULL) · Mfg · Expiry
//     ("Expired" in danger when before the current IST month) · Qty · Time.

import { cn } from "@/lib/utils";
import type { CounterProgress, SkuLedger, SkuSummaryRow } from "@/lib/stock-audit/types";
import { isExpired, isStockCondition, type StockCondition } from "@/lib/stock-audit/line-fields";
import { sumRows } from "@/lib/stock-audit/summary";
import { fmtDateTime } from "./audit-api";
import { fmtPcs } from "./count-api";

const TH = "h-8 px-3.5 text-left text-[10px] font-medium uppercase tracking-[0.05em] text-ink-400 border-b border-ink-100 whitespace-nowrap overflow-hidden text-ellipsis";
const TD = "h-9 px-3.5 text-[11px] text-ink-600 border-b border-ink-50 whitespace-nowrap overflow-hidden text-ellipsis";
const NUM = "text-right tabular-nums";
const MONO = "font-mono";

function Table({ widths, head, children }: { widths: string[]; head: React.ReactNode; children: React.ReactNode }): React.JSX.Element {
  return (
    <div className="overflow-hidden rounded-[10px] border border-ink-100 bg-white">
      <table style={{ width: "100%", borderCollapse: "collapse", tableLayout: "fixed" }}>
        <colgroup>
          {widths.map((w, i) => (
            <col key={i} style={{ width: w }} />
          ))}
        </colgroup>
        <thead className="bg-ink-25">{head}</thead>
        <tbody>{children}</tbody>
      </table>
    </div>
  );
}

function EmptyRow({ cols, text }: { cols: number; text: string }): React.JSX.Element {
  return (
    <tr>
      <td colSpan={cols} className="px-3.5 py-6 text-center text-[12px] text-ink-400">
        {text}
      </td>
    </tr>
  );
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

function monthYear(month: number | null, year: number | null): string | null {
  return month !== null && year !== null && month >= 1 && month <= 12 ? `${MONTHS[month - 1]} ${year}` : null;
}

const CONDITION_TEXT: Record<StockCondition, string> = { sound: "Sound", leaky: "Leaky", damaged: "Damaged" };
/** The status families (UI §2.1) — the same colours as the phone. */
const CONDITION_CHIP: Record<StockCondition, string> = {
  sound: "bg-ok-bg text-ok-text",
  leaky: "bg-warn-bg text-warn-text",
  damaged: "bg-danger-bg text-danger-text",
};

/** A condition pcs cell: coloured only when > 0, zeros in ink-400. */
function condCell(n: number, tone: "sound" | "leaky" | "damaged", bold = false): React.JSX.Element {
  const colour =
    n === 0 ? "text-ink-400" : tone === "leaky" ? "text-warn-text" : tone === "damaged" ? "text-danger-text" : "text-ink-900";
  return <td className={cn(TD, NUM, colour, bold && "font-semibold")}>{fmtPcs(n)}</td>;
}

export function NotInCatalogTag(): React.JSX.Element {
  return (
    <span className="ml-1.5 rounded-full bg-warn-bg px-1.5 py-px align-middle font-sans text-[10px] font-semibold text-warn-text">
      Not in catalog
    </span>
  );
}

export function SkuSummaryTable({
  rows,
  emptyText,
  onOpen,
}: {
  rows: SkuSummaryRow[];
  emptyText: string;
  onOpen: (material: string) => void;
}): React.JSX.Element {
  const totals = sumRows(rows);
  return (
    <Table
      widths={["14%", "30%", "8%", "10%", "10%", "10%", "10%", "8%"]}
      head={
        <tr>
          <th className={TH}>SKU</th>
          <th className={TH}>Description</th>
          <th className={TH}>Pack</th>
          <th className={cn(TH, "text-right")}>Total pcs</th>
          <th className={cn(TH, "text-right")}>Sound pcs</th>
          <th className={cn(TH, "text-right")}>Leaky pcs</th>
          <th className={cn(TH, "text-right")}>Damaged pcs</th>
          <th className={cn(TH, "text-right")}>Lines</th>
        </tr>
      }
    >
      {rows.length === 0 ? (
        <EmptyRow cols={8} text={emptyText} />
      ) : (
        rows.map((r) => (
          <tr key={r.material} onClick={() => onOpen(r.material)} className="cursor-pointer hover:bg-ink-25">
            <td className={cn(TD, MONO, "font-medium text-ink-900")}>
              {r.material}
              {!r.inCatalog && <NotInCatalogTag />}
            </td>
            <td className={cn(TD, "font-medium text-ink-900")}>{r.description ?? "—"}</td>
            <td className={TD}>{r.pack ?? "—"}</td>
            <td className={cn(TD, NUM, "font-semibold text-ink-900")}>{fmtPcs(r.qty)}</td>
            {condCell(r.soundQty, "sound")}
            {condCell(r.leakyQty, "leaky")}
            {condCell(r.damagedQty, "damaged")}
            <td className={cn(TD, NUM)}>{r.lines}</td>
          </tr>
        ))
      )}
      {rows.length > 0 && (
        <tr className="bg-ink-25">
          <td className={cn(TD, "font-semibold text-ink-900")} colSpan={3}>
            Total · {rows.length} SKU{rows.length === 1 ? "" : "s"}
          </td>
          <td className={cn(TD, NUM, "font-semibold text-ink-900")}>{fmtPcs(totals.qty)}</td>
          {condCell(totals.soundQty, "sound", true)}
          {condCell(totals.leakyQty, "leaky", true)}
          {condCell(totals.damagedQty, "damaged", true)}
          <td className={cn(TD, NUM, "font-semibold text-ink-900")}>{totals.lines}</td>
        </tr>
      )}
    </Table>
  );
}

export function LedgerTable({ ledger }: { ledger: SkuLedger }): React.JSX.Element {
  const now = new Date();
  return (
    <Table
      widths={["22%", "13%", "12%", "17%", "12%", "24%"]}
      head={
        <tr>
          <th className={TH}>Counted by</th>
          <th className={TH}>Condition</th>
          <th className={TH}>Mfg</th>
          <th className={TH}>Expiry</th>
          <th className={cn(TH, "text-right")}>Qty</th>
          <th className={TH}>Time</th>
        </tr>
      }
    >
      {ledger.rows.length === 0 ? (
        <EmptyRow cols={6} text="Nobody has counted this SKU yet" />
      ) : (
        ledger.rows.map((r) => {
          const mfg = monthYear(r.mfgMonth, r.mfgYear);
          const exp = monthYear(r.expiryMonth, r.expiryYear);
          const expired = isExpired(r.expiryMonth, r.expiryYear, now);
          return (
            <tr key={r.lineId}>
              <td className={cn(TD, "font-medium text-ink-900")}>{r.countedByName}</td>
              <td className={TD}>
                {isStockCondition(r.condition) ? (
                  <span className={cn("rounded-full px-1.5 py-px text-[10px] font-semibold", CONDITION_CHIP[r.condition])}>
                    {CONDITION_TEXT[r.condition]}
                  </span>
                ) : (
                  <span className="text-ink-400">—</span>
                )}
              </td>
              <td className={cn(TD, "tabular-nums", mfg ? "text-ink-900" : "text-ink-400")}>{mfg ?? "—"}</td>
              <td className={cn(TD, "tabular-nums", exp ? (expired ? "text-danger-text" : "text-ink-900") : "text-ink-400")}>
                {exp ?? "—"}
                {expired && <span className="ml-1 font-semibold">Expired</span>}
              </td>
              <td className={cn(TD, NUM, "text-ink-900")}>{fmtPcs(r.qty)}</td>
              {/* v27.80: the phone's count time (an offline entry can arrive
                  later); lines saved before v27.80 fall back to createdAt. */}
              <td className={cn(TD, "text-ink-400")}>{fmtDateTime(r.countedAt ?? r.createdAt)}</td>
            </tr>
          );
        })
      )}
      <tr className="bg-ink-25">
        <td className={cn(TD, "font-semibold text-ink-900")} colSpan={4}>
          Total
        </td>
        <td className={cn(TD, NUM, "font-semibold text-ink-900")}>{fmtPcs(ledger.qty)}</td>
        <td className={TD} />
      </tr>
    </Table>
  );
}

export function ProgressTable({ rows }: { rows: CounterProgress[] }): React.JSX.Element {
  return (
    <Table
      widths={["40%", "15%", "20%", "25%"]}
      head={
        <tr>
          <th className={TH}>Counter</th>
          <th className={cn(TH, "text-right")}>Lines</th>
          <th className={cn(TH, "text-right")}>Pieces</th>
          <th className={TH}>Last entry</th>
        </tr>
      }
    >
      {rows.length === 0 ? (
        <EmptyRow cols={4} text="No counts yet" />
      ) : (
        rows.map((r) => (
          <tr key={r.userId}>
            <td className={cn(TD, "font-medium text-ink-900")}>{r.name || `User ${r.userId}`}</td>
            <td className={cn(TD, NUM)}>{r.lines}</td>
            <td className={cn(TD, NUM, "text-ink-900")}>{fmtPcs(r.pieces)}</td>
            <td className={cn(TD, r.lastEntryAt ? "" : "text-ink-400")}>
              {r.lastEntryAt ? fmtDateTime(r.lastEntryAt) : "No entries yet"}
            </td>
          </tr>
        ))
      )}
    </Table>
  );
}
