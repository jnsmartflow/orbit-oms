"use client";

// components/pod/from-driver.tsx — the From Driver tab: trips given but with a
// paper still open. A trip whose only open papers are "with driver" is the
// amber card — it stays here until every one of them is marked.

import type { PodTripCard } from "@/lib/pod/types";
import { ListNote, NavSpacer, PRIMARY_BTN, TripCardBox } from "./trip-card";

export function FromDriverTab({
  trips,
  canEdit,
  onCheck,
}: {
  trips: PodTripCard[];
  canEdit: boolean;
  onCheck: (tripId: number) => void;
}): React.JSX.Element {
  if (trips.length === 0) return <ListNote>No trips to check.</ListNote>;
  return (
    <div className="space-y-2.5 px-4 py-3">
      {trips.map((t) => {
        const amber = t.withDriverCount > 0 && t.toCheckCount === 0;
        return (
          <TripCardBox key={t.tripId} trip={t} tone={amber ? "amber" : "plain"}>
            {t.toCheckCount > 0 && (
              <p className="mt-1.5 text-[13px] font-semibold text-ink-700">
                {t.toCheckCount} to check
              </p>
            )}
            {t.withDriverCount > 0 && (
              <p className="mt-1.5 rounded-[8px] bg-warn-bg px-2 py-1 text-[13px] font-semibold text-warn-text">
                {t.withDriverCount} {t.withDriverCount === 1 ? "bill" : "bills"} still with {t.driverName ?? "the driver"}
              </p>
            )}
            <button type="button" onClick={() => onCheck(t.tripId)} className={`${PRIMARY_BTN} mt-3`}>
              {canEdit ? "Check bills" : "View bills"}
            </button>
          </TripCardBox>
        );
      })}
      <NavSpacer />
    </div>
  );
}
