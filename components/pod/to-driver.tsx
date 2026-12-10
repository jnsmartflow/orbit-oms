"use client";

// components/pod/to-driver.tsx — the To Driver tab: our L / U trips with
// papers still to hand over. A trip carrying ack-only papers opens "Open trip"
// (pull them from the file first); a trip with none is given from the card.

import { useState } from "react";
import type { PodTripCard } from "@/lib/pod/types";
import { podPost, type PodApiError } from "./api";
import { ListNote, NavSpacer, PRIMARY_BTN, SECONDARY_BTN, TripCardBox } from "./trip-card";

export function ToDriverTab({
  trips,
  started,
  canEdit,
  onOpen,
  onChanged,
}: {
  trips: PodTripCard[];
  started: boolean;
  canEdit: boolean;
  onOpen: (tripId: number) => void;
  onChanged: () => void;
}): React.JSX.Element {
  const [busy, setBusy] = useState<number | null>(null);
  const [error, setError] = useState<{ tripId: number; message: string } | null>(null);

  if (!started) return <ListNote>POD Tracker has not started yet.</ListNote>;
  if (trips.length === 0) return <ListNote>No trips to hand over.</ListNote>;

  async function give(tripId: number) {
    setBusy(tripId);
    setError(null);
    try {
      await podPost(`/api/pod/trips/${tripId}/give`);
      onChanged();
    } catch (e) {
      setError({ tripId, message: (e as PodApiError).message });
      onChanged();
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="space-y-2.5 px-4 py-3">
      <p className="text-[13px] font-semibold text-ink-500">
        {trips.length} {trips.length === 1 ? "trip" : "trips"} to hand over
      </p>
      {trips.map((t) => (
        <TripCardBox key={t.tripId} trip={t}>
          <div className="mt-3">
            {t.ackCount > 0 ? (
              <button type="button" onClick={() => onOpen(t.tripId)} className={`${SECONDARY_BTN} w-full`}>
                Open trip
              </button>
            ) : (
              <div className="flex gap-2">
                <button type="button" onClick={() => onOpen(t.tripId)} className={SECONDARY_BTN}>
                  Bills
                </button>
                {canEdit && (
                  <button type="button" disabled={busy !== null} onClick={() => void give(t.tripId)} className={`${PRIMARY_BTN} flex-1`}>
                    {busy === t.tripId ? "Saving…" : "Given to driver"}
                  </button>
                )}
              </div>
            )}
          </div>
          {error?.tripId === t.tripId && <p className="mt-2 text-[13px] text-danger-text">{error.message}</p>}
        </TripCardBox>
      ))}
      <NavSpacer />
    </div>
  );
}
