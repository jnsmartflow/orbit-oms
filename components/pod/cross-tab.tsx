"use client";

// components/pod/cross-tab.tsx — the Cross / IGT tab (step 4): three plain
// lists, one screen, oldest first — FROM TRANSPORTER (by trip), SEND TO DEPOT
// (Cross / IGT dealer · OBD bill), HAND BILLS. One press per bill: Received
// (Sent) — solid green, as on Check bills — or Pending, a plain outline (the
// default, not an alarm). No PDF / courier steps (mockup Cross.dc.html's
// toggles are dropped on purpose). Received / Sent items leave after a day;
// the search reaches all time.

import { useEffect, useState } from "react";
import { Search } from "lucide-react";
import type { PodCrossBoard, PodListGroup, PodListItem, PodListPressResult, PodListSection } from "@/lib/pod/types";
import { fmtDay, podPost, type PodApiError } from "./api";
import { RECEIVED_GREEN } from "./paper-card";
import { ListNote, NavSpacer } from "./trip-card";

const SECTION_TITLE: Record<PodListSection, string> = {
  transporter: "From transporter",
  send: "Send to depot",
  hand: "Hand bills",
};

function pendingIn(groups: PodListGroup[]): number {
  return groups.reduce((n, g) => n + g.items.filter((i) => i.answer === "pending").length, 0);
}

function ListCard({
  item,
  canEdit,
  busy,
  error,
  onPress,
}: {
  item: PodListItem;
  canEdit: boolean;
  busy: boolean;
  error: string | undefined;
  onPress: (result: "received" | "pending") => void;
}): React.JSX.Element {
  const done = item.answer === "received";
  const yes = item.section === "send" ? "Sent" : "Received";
  return (
    <div className="rounded-[14px] border border-ink-100 bg-white p-3">
      <div className="flex items-baseline justify-between gap-2">
        <p className="min-w-0 truncate text-[15px] font-semibold text-ink-900">{item.billToName}</p>
        <p className="flex-none text-[12.5px] text-ink-500">{fmtDay(item.billDate)}</p>
      </div>
      <p className="text-[13px] tabular-nums text-ink-600">
        {item.invoiceNo ? `INV ${item.invoiceNo}` : `OBD ${item.obdNumber}`}
        {item.section !== "transporter" && item.tripNumber ? <span className="text-ink-400"> · {item.tripNumber}</span> : null}
      </p>
      <div className="mt-3 grid grid-cols-2 gap-2">
        <button
          type="button"
          disabled={!canEdit || busy}
          aria-pressed={done}
          onClick={() => onPress("received")}
          className="min-h-[48px] rounded-[10px] border text-[15px] font-semibold disabled:opacity-60"
          style={done ? { background: RECEIVED_GREEN, borderColor: RECEIVED_GREEN, color: "#fff" } : { background: "#fff", borderColor: "#E4E2EC", color: "#4A4759" }}
        >
          {yes}
        </button>
        <button
          type="button"
          disabled={!canEdit || busy}
          aria-pressed={!done}
          onClick={() => onPress("pending")}
          className={`min-h-[48px] rounded-[10px] border bg-white text-[15px] font-semibold disabled:opacity-60 ${
            done ? "border-ink-100 text-ink-500" : "border-ink-900 text-ink-900"
          }`}
        >
          Pending
        </button>
      </div>
      {error && <p className="mt-2 text-[13px] text-danger-text">{error}</p>}
    </div>
  );
}

export function CrossTab({
  board,
  error,
  q,
  onQ,
  canEdit,
  onItem,
}: {
  board: PodCrossBoard | null;
  error: string | null;
  q: string;
  onQ: (q: string) => void;
  canEdit: boolean;
  /** A press landed — the shell swaps the item in place and refetches. */
  onItem: (item: PodListItem) => void;
}): React.JSX.Element {
  const [text, setText] = useState(q);
  const [busy, setBusy] = useState<string | null>(null);
  const [errors, setErrors] = useState<Record<string, string>>({});

  useEffect(() => setText(q), [q]);
  useEffect(() => {
    const id = window.setTimeout(() => {
      const t = text.trim();
      if (t !== q && (t.length >= 2 || t === "")) onQ(t);
    }, 350);
    return () => window.clearTimeout(id);
  }, [text, q, onQ]);

  async function press(item: PodListItem, result: "received" | "pending") {
    if (item.answer === result) return;
    setBusy(item.key);
    setErrors((e) => {
      const next = { ...e };
      delete next[item.key];
      return next;
    });
    try {
      const body =
        item.section === "send"
          ? { section: item.section, ackId: item.ackId, result }
          : { section: item.section, orderInvoiceId: item.orderInvoiceId, result };
      const res = await podPost<PodListPressResult>("/api/pod/cross/press", body);
      onItem(res.item);
    } catch (e) {
      setErrors((prev) => ({ ...prev, [item.key]: (e as PodApiError).message }));
    } finally {
      setBusy(null);
    }
  }

  const sections: Array<[PodListSection, PodListGroup[]]> = board
    ? [
        ["transporter", board.transporter],
        ["send", board.send],
        ["hand", board.hand],
      ]
    : [];
  const empty = board !== null && sections.every(([, gs]) => gs.length === 0);

  return (
    <div className="px-4 py-3">
      <label className="flex items-center gap-2 rounded-[12px] border border-ink-100 bg-white px-3">
        <Search className="h-4 w-4 flex-none text-ink-400" aria-hidden="true" />
        <input
          type="search"
          value={text}
          onChange={(e) => setText(e.target.value)}
          placeholder="Bill no, dealer or trip"
          aria-label="Search Cross / IGT bills"
          className="min-h-[44px] w-full bg-transparent text-[15px] text-ink-900 outline-none"
        />
      </label>
      {error && <p className="mt-2 text-[13px] text-danger-text">{error}</p>}
      {!board && !error && <ListNote>Loading…</ListNote>}
      {board && board.startFrom === null && <ListNote>POD Tracker has not started yet.</ListNote>}
      {board && board.startFrom !== null && empty && <ListNote>{q ? "Nothing found." : "Nothing pending."}</ListNote>}
      {sections.map(([section, groups]) =>
        groups.length === 0 ? null : (
          <section key={section} className="mt-4">
            <p className="mb-2 flex items-center gap-2 text-[12px] font-semibold uppercase tracking-wide text-ink-500">
              {SECTION_TITLE[section]}
              <span className="rounded-full bg-ink-100 px-1.5 py-px text-[11.5px] text-ink-600">{pendingIn(groups)}</span>
            </p>
            <div className="space-y-4">
              {groups.map((g) => (
                <div key={g.key}>
                  {(groups.length > 1 || section === "transporter") && (
                    <div className="mb-1.5 flex items-baseline justify-between gap-2">
                      <p className="min-w-0 truncate text-[14px] font-bold text-ink-900">{g.title}</p>
                      <p className="flex-none text-[12.5px] text-ink-500">
                        {g.subtitle ? `${g.subtitle} · ` : ""}
                        {g.items.length}
                      </p>
                    </div>
                  )}
                  <div className="space-y-2">
                    {g.items.map((item) => (
                      <ListCard
                        key={item.key}
                        item={item}
                        canEdit={canEdit}
                        busy={busy === item.key}
                        error={errors[item.key]}
                        onPress={(r) => void press(item, r)}
                      />
                    ))}
                  </div>
                </div>
              ))}
            </div>
          </section>
        ),
      )}
      <NavSpacer />
    </div>
  );
}
