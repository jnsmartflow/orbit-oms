"use client";

// components/pod/done-tab.tsx — the Done tab: trips fully checked in the last
// 7 days (from the board), and a search that reaches all time
// (/api/pod/done?q=). Each card shows the given / checked stamps and the
// number of edits; Edit reopens Check bills (every change logged 'edited').
// A search hit on an I / C or Hand trip has no Check bills: it opens the
// Cross / IGT tab searched for that trip (step 4 e4).

import { useEffect, useState } from "react";
import { Search } from "lucide-react";
import type { PodTripCard } from "@/lib/pod/types";
import { fmtStamp, podGet } from "./api";
import { ListNote, NavSpacer, SECONDARY_BTN, TripCardBox } from "./trip-card";

export function DoneTab({
  trips,
  canEdit,
  onEdit,
  onOpenCross,
}: {
  trips: PodTripCard[];
  canEdit: boolean;
  onEdit: (tripId: number) => void;
  onOpenCross: (tripNumber: string) => void;
}): React.JSX.Element {
  const [q, setQ] = useState("");
  const [found, setFound] = useState<PodTripCard[] | null>(null);
  const [searching, setSearching] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const term = q.trim();
    if (term.length < 2) {
      setFound(null);
      setError(null);
      return;
    }
    let live = true;
    const id = window.setTimeout(async () => {
      setSearching(true);
      try {
        const res = await podGet<{ trips: PodTripCard[] }>(`/api/pod/done?q=${encodeURIComponent(term)}`);
        if (live) {
          setFound(res.trips);
          setError(null);
        }
      } catch (e) {
        if (live) setError(e instanceof Error ? e.message : "Search failed");
      } finally {
        if (live) setSearching(false);
      }
    }, 350);
    return () => {
      live = false;
      window.clearTimeout(id);
    };
  }, [q]);

  const list = found ?? trips;

  return (
    <div className="px-4 py-3">
      <label className="flex items-center gap-2 rounded-[12px] border border-ink-100 bg-white px-3">
        <Search className="h-4 w-4 flex-none text-ink-400" aria-hidden="true" />
        <input
          type="search"
          value={q}
          onChange={(e) => setQ(e.target.value)}
          placeholder="Bill no, dealer or trip"
          aria-label="Search done trips"
          className="min-h-[44px] w-full bg-transparent text-[15px] text-ink-900 outline-none"
        />
      </label>
      {error && <p className="mt-2 text-[13px] text-danger-text">{error}</p>}
      {searching && <p className="mt-2 text-[13px] text-ink-400">Searching…</p>}
      {list.length === 0 ? (
        <ListNote>{found ? "Nothing found." : "No trips checked in the last 7 days."}</ListNote>
      ) : (
        <div className="mt-3 space-y-2.5">
          {list.map((t) => (
            <TripCardBox key={t.tripId} trip={t}>
              <div className="mt-2 space-y-0.5 text-[12.5px] text-ink-600">
                {t.givenAt && (
                  <p>
                    Given {fmtStamp(t.givenAt)}
                    {t.givenBy ? ` · ${t.givenBy}` : ""}
                  </p>
                )}
                {t.checkedAt && (
                  <p>
                    Checked {fmtStamp(t.checkedAt)}
                    {t.checkedBy ? ` · ${t.checkedBy}` : ""}
                  </p>
                )}
                {t.editCount > 0 && (
                  <p className="font-semibold text-[#B45309]">
                    {t.editCount} {t.editCount === 1 ? "edit" : "edits"}
                  </p>
                )}
              </div>
              {t.tripKind === "our" ? (
                <button type="button" onClick={() => onEdit(t.tripId)} className={`${SECONDARY_BTN} mt-3 w-full`}>
                  {canEdit ? "Edit" : "View"}
                </button>
              ) : (
                <button type="button" onClick={() => onOpenCross(t.tripNumber)} className={`${SECONDARY_BTN} mt-3 w-full`}>
                  Open in Cross / IGT
                </button>
              )}
            </TripCardBox>
          ))}
        </div>
      )}
      <NavSpacer />
    </div>
  );
}
