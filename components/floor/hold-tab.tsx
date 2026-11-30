"use client";

// Floor Control — the On-hold tab (design §8, mockup 01-board.html `holdTbl` +
// the hold-pane branch of render()). A TABLE in the main area, not cards in the
// rail: "the list can reach 100+, which is why it is a table … the rail only ever
// holds work he will finish today." (design §8)
//
// DEALER GROUPS (2026-10-30, owner; mockup
// docs/mockups/floor-hold/hold-dealer-groups.html, layout (a)). The age bands
// and the Recent-first / Oldest-first toggle are GONE from this view: the list
// is one group per dealer (stopKey — lib/floor/hold-groups.ts), each under a
// ship-to block header copied from ship-to-blocks.tsx, the dealer with the
// newest hold on top and the newest hold first inside. The toolbar's
// [ All | Today · N ] shows only bills held today (IST) by a recorded hold event.
//
// BY DIVISION (2026-11-30, owner; mockup docs/mockups/floor-hold/hold-by-division.html).
// A stats panel (hold-stats.tsx) above the toolbar, and the Floor tab's own
// DivisionBand above each division's dealer groups. Divisions AND the dealer
// groups inside them are now ordered by litres, highest first (this tab only —
// the newest-hold order above survives as the tie-break). Grouping, totals and
// order: lib/floor/hold-divisions.ts, shared with Export XLS. "Bills" = OBDs.
//
// The rows are drawn by the SHARED held-bills table, components/floor/hold-table.tsx,
// with its OPT-IN floor look (`look="floor"`, the SO / Area / Vol-KG columns,
// `columnWidths`, `showSelectAll={false}`). Freight Trips uses the same table
// with none of those and is unchanged. Everything Floor-only stays HERE: the
// groups, the Today filter, the release bar (bulk selection), row click →
// detail panel, and Export XLS (app/api/floor/hold/export, lib/floor/hold-workbook.ts —
// built on the server; the old Export PDF, pdf-preview.tsx + hold-pdf.ts, is unmounted).
//
// "Held since" reads FloorHoldRow.heldSince — the real wall-clock hold moment,
// derived on the read side (lib/floor/queries.ts getFloorHold + hold-log.ts), NOT
// orders.heldAt (the arrival date). An approximated value carries a "~" so it can
// never read as a recorded one.

import { useEffect, useMemo, useState } from "react";
import { Building2, FileSpreadsheet } from "lucide-react";
import { FloorSkeleton } from "./floor-skeleton";
import { HoldBar } from "./hold-bar";
import { HoldTable, type HoldColumn } from "./hold-table";
import { shipMarkers } from "./floor-table";
import { formatLitres, formatWeightKg, sumLitres, sumWeightKg } from "./status-pill";
import { drawRowsOf, narrowToInvoiceIds } from "@/lib/floor/invoice-rows";
import {
  holdKeysOf,
  holdUnits,
  isAllHoldKeysSelected,
  isPartialUnit,
  toggleAllHoldKeys,
  toggleKey,
  type FloorDeskKey,
  type SelectionUnit,
} from "@/lib/floor/selection";
import { isHeldToday, type HoldDealerGroup } from "@/lib/floor/hold-groups";
import { buildHoldDivisions } from "@/lib/floor/hold-divisions";
import { HoldStats } from "./hold-stats";
import { DivisionBand } from "./ship-to-blocks";
import { countArticles } from "@/lib/floor/format";
import type { FloorHoldRow } from "@/lib/floor/types";
import type { DispatchWindow } from "@/components/floor/dispatch-slot-picker";

/** The On hold tab's columns (owner 2026-10-30): the dealer is the group
 *  header, so no Ship to; no Type. */
const FLOOR_HOLD_COLUMNS: HoldColumn[] = ["obd", "invoice", "so", "area", "volKg", "article", "heldSince", "heldBy"];
/** Shares of the row after the 3% tick (sum 97) — sized so "1,020 L / 1,356 kg"
 *  and "Ajay Vansia" fit whole at 1,100px. */
const FLOOR_HOLD_WIDTHS: Partial<Record<HoldColumn, number>> = {
  obd: 15,
  invoice: 13,
  so: 13,
  area: 11,
  volKg: 9,
  article: 11,
  heldSince: 11,
  heldBy: 14,
};

export function HoldTab({
  rows,
  loading,
  error,
  scope,
  windows,
  onRelease,
  onOpenDetail,
  menuOpen,
  onMenuOpenChange,
  onOpenOffFloor,
  focusOrderId = null,
}: {
  rows: FloorHoldRow[] | null;
  loading: boolean;
  error: string | null;
  scope: string;
  windows: DispatchWindow[];
  /**
   * PER INVOICE (6.1): units, not ids — a split OBD's ticked held invoices
   * (`invoiceRowIds`, released per invoice, no slot) or a whole bill
   * (`invoiceRowIds` null — the slot release, as before). date / windowId are
   * null only when every unit is per invoice and no slot was picked.
   */
  onRelease: (units: SelectionUnit[], date: string | null, windowId: number | null) => Promise<void>;
  /** With the invoice's seq when a drawn invoice row of a split OBD was clicked (6.1). */
  onOpenDetail: (id: number, invoiceSeq?: number) => void;
  /** The bar's ··· More — owned by floor-page, the single Esc owner. */
  menuOpen: boolean;
  onMenuOpenChange: (open: boolean) => void;
  /**
   * Open the Cancel / Raise CI form on these held bills. `keepTicked` is called
   * once a request goes through, with the bills that did NOT go — the only ones
   * left ticked. The selection is this tab's own, which is why it is handed in.
   */
  onOpenOffFloor: (rows: FloorHoldRow[], keepTicked: (orderIds: number[]) => void, units?: SelectionUnit[]) => void;
  /** The bill a search jump is landing on (floor-page searchFocus). When the
   *  Today filter would hide it, the filter switches back to All. */
  focusOrderId?: number | null;
}) {
  const [todayOnly, setTodayOnly] = useState(false);
  // orderIds, plus `inv:<id>` for a split OBD's held invoices (6.1).
  const [selection, setSelection] = useState<Set<FloorDeskKey>>(new Set());
  const [busy, setBusy] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [exportError, setExportError] = useState<string | null>(null);

  // A stable clock for this render pass — every age computation on screen agrees.
  const now = useMemo(() => new Date(), [rows]);
  const list = useMemo(() => rows ?? [], [rows]);
  const todayRows = useMemo(() => list.filter((r) => isHeldToday(r, now)), [list, now]);
  // What is ON SCREEN. Selection, the bar and every action read this, never the
  // whole list — a tick hidden by the Today filter must not be released.
  const shown = todayOnly ? todayRows : list;
  // BY DIVISION (2026-11-30): divisions, then their dealer groups, both by
  // litres — the panel, the bands and the groups all read this one view.
  const view = useMemo(() => buildHoldDivisions(shown), [shown]);

  // A search jump onto a bill Today would hide → back to All, so it can be lit.
  useEffect(() => {
    if (focusOrderId !== null && todayOnly && !todayRows.some((r) => r.orderId === focusOrderId)) setTodayOnly(false);
  }, [focusOrderId, todayOnly, todayRows]);

  // Counts stay in OBDs (owner, 2026-10-19): one unit per OBD, whole or part.
  const units = holdUnits(selection, shown);
  const unitIds = new Set(units.map((u) => u.orderId));
  const selectedRows = shown.filter((r) => unitIds.has(r.orderId));
  const selectedIds = selectedRows.map((r) => r.orderId);
  // The bar's figures — the same two helpers' meaning as the Floor tab's bar.
  const selectedArticles = countArticles(selectedRows.map((r) => r.articleTag)).pieces;
  const selectedRoutes = new Set(selectedRows.map((r) => r.route ?? "\u0000unrouted")).size;
  // L / kg (2026-10-30) — the Floor bar's rule (floor-page selectedLoadRows): a
  // partly-ticked split OBD counts only its TICKED held invoices; gift = 0;
  // a missing weight makes the kg a lower bound.
  const unitByOrder = new Map(units.map((u) => [u.orderId, u] as const));
  const selectedLoadRows = selectedRows.map((r) => narrowToInvoiceIds(r, unitByOrder.get(r.orderId)?.invoiceRowIds ?? null));
  const selectionWeight = sumWeightKg(selectedLoadRows);
  const clear = () => setSelection(new Set());
  // The menu lives on the bar; when the ticks go, the bar goes, and the menu
  // must not come back "open" with the next tick.
  useEffect(() => {
    if (selectedIds.length === 0 && menuOpen) onMenuOpenChange(false);
  }, [selectedIds.length, menuOpen, onMenuOpenChange]);

  // Switching to Today drops the ticks it hides (they could not be seen to be released).
  const showToday = (on: boolean) => {
    setTodayOnly(on);
    if (on) {
      const visible = new Set(todayRows.flatMap(holdKeysOf));
      setSelection((s) => new Set(Array.from(s).filter((k) => visible.has(k))));
    }
  };

  const doRelease = async (date: string | null, windowId: number | null) => {
    if (units.length === 0) return;
    setBusy(true);
    try {
      await onRelease(units, date, windowId);
      clear();
    } finally {
      setBusy(false);
    }
  };

  // Export XLS (2026-10-30) — the server builds the file (lib/floor/hold-workbook.ts,
  // `xlsx` never reaches the browser) for this scope and view; search / filters
  // are not applied. A failure says so beside the button — never silent.
  const exportXls = async () => {
    setExporting(true);
    setExportError(null);
    try {
      const qs = new URLSearchParams({ view: todayOnly ? "today" : "all", scope });
      const res = await fetch(`/api/floor/hold/export?${qs.toString()}`, { cache: "no-store" });
      if (!res.ok) {
        const body = (await res.json().catch(() => null)) as { error?: string } | null;
        throw new Error(body?.error ?? `HTTP ${res.status}`);
      }
      const blob = await res.blob();
      const name =
        /filename="([^"]+)"/.exec(res.headers.get("Content-Disposition") ?? "")?.[1] ??
        `OnHold_${todayOnly ? "Today" : "All"}.xlsx`;
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = name;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (e) {
      setExportError(`Export failed — ${e instanceof Error ? e.message : "try again"}`);
    } finally {
      setExporting(false);
    }
  };

  const segBtn = (on: boolean) => `px-[11px] text-[11px] ${on ? "bg-white font-semibold text-gray-900" : "text-gray-500"}`;

  return (
    <div className="relative flex min-h-0 flex-1 flex-col">
      {/* Stats panel (2026-11-30) — what the list below shows. */}
      {!loading && !error && <HoldStats view={view} />}
      {/* Toolbar — All / Today + Export XLS. */}
      <div className="flex items-center gap-2 border-b border-gray-200 bg-[#fcfcfd] px-3.5 py-[7px]">
        {!loading && !error && (
          <span className="text-[11px] text-gray-400">
            {todayOnly ? `${shown.length} of ${list.length} on hold` : `${list.length} on hold`}
            {scope !== "All" ? ` · ${scope}` : ""}
          </span>
        )}
        <span className="ml-auto flex items-center gap-2">
          <span className="flex h-[27px] overflow-hidden rounded-[6px] border border-gray-200 bg-gray-50">
            <button type="button" onClick={() => showToday(false)} className={segBtn(!todayOnly)}>
              All
            </button>
            <button
              type="button"
              onClick={() => showToday(true)}
              className={segBtn(todayOnly)}
              title="Put on hold today (IST). Bills with a ~ approximate or unknown hold date are not counted."
            >
              Today · <span className="tabular-nums">{todayRows.length}</span>
            </button>
          </span>
          {exportError && (
            <span role="alert" className="text-[11px] text-danger-text">
              {exportError}
            </span>
          )}
          <button
            type="button"
            onClick={() => void exportXls()}
            disabled={shown.length === 0 || exporting}
            title={`Download the ${todayOnly ? "Today" : "All"} list as .xlsx (search and filters not applied)`}
            className="flex h-[27px] items-center gap-1.5 rounded-[6px] border border-gray-200 bg-white px-[10px] text-[11px] text-gray-500 hover:border-gray-300 hover:text-gray-700 disabled:cursor-not-allowed disabled:bg-gray-100 disabled:text-gray-400"
          >
            <FileSpreadsheet size={12} />
            {exporting ? "Exporting…" : "Export XLS"}
          </button>
        </span>
      </div>
      {todayOnly && list.length > 0 && (
        <div className="border-b border-[#f0f0f0] bg-ink-25 px-3.5 py-1.5 text-[11px] text-ink-500">
          Only bills held today. ~ dates excluded.
        </div>
      )}

      {/* Body. Room at the bottom while the bar is up, so it never covers the
          last rows. */}
      <div className={`min-h-0 flex-1 overflow-y-auto ${selectedIds.length > 0 ? "pb-[84px]" : ""}`}>
        {loading ? (
          <FloorSkeleton variant="floor" />
        ) : error ? (
          <div className="px-5 py-14 text-center text-[11.5px] text-gray-400">Couldn&rsquo;t load the hold list. {error}</div>
        ) : list.length === 0 ? (
          <div className="px-5 py-14 text-center">
            <div className="text-[28px] leading-none text-[#22c55e]">✓</div>
            <h4 className="mt-2 text-[13px] font-semibold text-gray-900">
              {scope !== "All" ? `Nothing on hold for ${scope}` : "Nothing on hold"}
            </h4>
            <p className="mt-1.5 text-[11.5px] leading-relaxed text-gray-400">Everything is either on the floor or waiting for you.</p>
          </div>
        ) : shown.length === 0 ? (
          <div className="px-5 py-14 text-center">
            <div className="text-[28px] leading-none text-[#22c55e]">✓</div>
            <h4 className="mt-2 text-[13px] font-semibold text-gray-900">Nothing put on hold today.</h4>
            <p className="mt-1.5 text-[11.5px] leading-relaxed text-gray-400">
              Bills with a ~ approximate or unknown hold date are never counted as today.
            </p>
            <button
              type="button"
              onClick={() => showToday(false)}
              className="mt-1.5 text-[11.5px] font-semibold text-brand-700 hover:underline"
            >
              Show all {list.length} on hold
            </button>
          </div>
        ) : (
          view.divisions.map((d, di) => (
            <div key={d.key}>
              <DivisionBand band={d} first={di === 0} />
              {d.groups.map((g) => (
                <div key={g.key}>
                  <DealerHeader
                    group={g}
                    selection={selection}
                    onToggleAll={() => setSelection((s) => toggleAllHoldKeys(s, g.rows))}
                  />
                  <HoldTable
                    rows={g.rows}
                    now={now}
                    selection={selection}
                    perInvoice
                    look="floor"
                    columns={FLOOR_HOLD_COLUMNS}
                    columnWidths={FLOOR_HOLD_WIDTHS}
                    showSelectAll={false}
                    onToggleKey={(k) => setSelection((s) => toggleKey(s, k))}
                    onToggleRow={(id) => setSelection((s) => toggleKey(s, id))}
                    onToggleAll={(rs) => setSelection((s) => toggleAllHoldKeys(s, rs))}
                    onOpenRow={onOpenDetail}
                  />
                </div>
              ))}
            </div>
          ))
        )}
      </div>

      {selectedIds.length > 0 && (
        <HoldBar
          count={selectedIds.length}
          articles={selectedArticles}
          routes={selectedRoutes}
          litres={formatLitres(sumLitres(selectedLoadRows))}
          weight={formatWeightKg(selectionWeight.kg)}
          weightIsPartial={selectionWeight.unknown > 0}
          windows={windows}
          busy={busy}
          onRelease={doRelease}
          onClear={clear}
          menuOpen={menuOpen}
          onMenuOpenChange={onMenuOpenChange}
          slotOptional={units.length > 0 && units.every(isPartialUnit)}
          // 6.3: a partial tick raises a CI per held invoice (the form offers
          // no Cancel), so the item is no longer greyed.
          onOffFloor={() =>
            onOpenOffFloor(
              selectedRows,
              (ids) => setSelection(new Set(shown.filter((r) => ids.includes(r.orderId)).flatMap(holdKeysOf))),
              units,
            )
          }
        />
      )}

    </div>
  );
}

/**
 * The dealer group's header — ShipToBlockHeader's look (ship-to-blocks.tsx),
 * copied, not imported: that one reads board rows and desk keys, this one hold
 * rows and HOLD keys (holdKeysOf — a split OBD's held invoices only). Tick ·
 * name · ★ · site · → ship-to changed · billed to; on the right only
 * "{n} bills · {L} L" (owner 2026-10-30; gift litres excluded, as sumLitres).
 */
function DealerHeader({
  group,
  selection,
  onToggleAll,
}: {
  group: HoldDealerGroup;
  selection: ReadonlySet<FloorDeskKey>;
  onToggleAll: () => void;
}) {
  const { rows } = group;
  const allOn = isAllHoldKeysSelected(selection, rows);
  const someOn = !allOn && rows.some((r) => holdKeysOf(r).some((k) => selection.has(k)));
  const isKeyCustomer = rows.some((r) => r.isKeyCustomer);
  const isSite = rows.some((r) => shipMarkers(r).isSite);
  // v27.81 — any DRAWN row's ship-to (a held part with its own redirect counts);
  // equal to rows.some(r => r.isShipToOverride) while every part inherits.
  const isRedirect = rows.some((r) => drawRowsOf(r).some((d) => d.ship.isShipToOverride));
  // Billed to — said once when every site bill names the same bill-to.
  const billedTos = new Set(rows.filter((r) => shipMarkers(r).isSite).map((r) => r.billToName ?? ""));
  const billedTo = isSite && billedTos.size === 1 ? Array.from(billedTos)[0] || null : null;
  const litres = sumLitres(rows);
  return (
    <div className="flex flex-wrap items-baseline gap-[9px] border-b border-[#e7e7ee] pb-[7px] pl-3.5 pr-[18px] pt-5">
      <input
        type="checkbox"
        aria-label={`Select every held bill for ${group.name}`}
        className="h-[13px] w-[13px] shrink-0 cursor-pointer self-center accent-brand-600"
        checked={allOn}
        ref={(el) => {
          if (el) el.indeterminate = someOn;
        }}
        onChange={onToggleAll}
      />
      <span className="text-[16px] font-semibold text-[#1a1a22]">{group.name}</span>
      {isKeyCustomer && (
        <span className="text-[13px]" style={{ color: "#f59e0b" }} title="Key customer">
          ★
        </span>
      )}
      {isSite && (
        <span title="Site" className="self-center">
          <Building2 size={13} style={{ color: "#475569" }} />
        </span>
      )}
      {isRedirect && (
        <span className="self-center rounded-[5px] bg-[#f3edff] px-[7px] py-[2px] text-[10.5px] font-bold text-[#6d28d9]">
          → ship-to changed
        </span>
      )}
      {billedTo !== null && (
        <span className="text-[12.5px] text-[#96969f]">
          billed to <b className="font-semibold text-[#55556a]">{billedTo}</b>
        </span>
      )}
      <span className="ml-auto whitespace-nowrap text-[12.5px] tabular-nums text-[#96969f]">
        <b className="font-semibold text-[#55556a]">{rows.length}</b> {rows.length === 1 ? "bill" : "bills"} ·{" "}
        <b className="font-semibold text-[#55556a]">{formatLitres(litres)}</b> L
      </span>
    </div>
  );
}
