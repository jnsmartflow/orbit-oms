"use client";

// components/pod/trip-out.tsx — "Open trip", before handover (mockup
// TripOut.dc.html): the ack-only papers to pull from the file, grouped Resend
// file / Ship-to file, then the trip's delivery bills. Given to driver makes
// the paper rows and stamps the rides (POST .../give).

import { useState } from "react";
import { POD_REASON_LABEL } from "@/lib/pod/vocab";
import { podPost, type PodApiError } from "./api";
import { PaperRow } from "./paper-card";
import { ListNote, PRIMARY_BTN, ScreenFooter, ScreenHeader, SectionHead, tripPeople, tripTitle } from "./trip-card";
import { useTripDetail } from "./use-trip-detail";

export function TripOut({
  tripId,
  canEdit,
  onBack,
  onGiven,
}: {
  tripId: number;
  canEdit: boolean;
  onBack: () => void;
  onGiven: () => void;
}): React.JSX.Element {
  const { detail, error, loading } = useTripDetail(tripId);
  const [busy, setBusy] = useState(false);
  const [giveError, setGiveError] = useState<string | null>(null);

  async function give() {
    setBusy(true);
    setGiveError(null);
    try {
      await podPost(`/api/pod/trips/${tripId}/give`);
      onGiven();
    } catch (e) {
      setGiveError((e as PodApiError).message);
      setBusy(false);
    }
  }

  const pullCount = detail ? detail.pullResend.length + detail.pullShipTo.length : 0;
  const total = detail ? detail.delivery.length + pullCount : 0;

  return (
    <div className="flex h-full min-h-0 flex-col">
      <ScreenHeader
        title={detail ? tripTitle(detail.trip) : "Trip"}
        subtitle={detail ? `${tripPeople(detail.trip)} · ${detail.trip.deliveryTypeName}` : undefined}
        onBack={onBack}
      />
      <div className="min-h-0 flex-1 overflow-y-auto bg-ink-25 px-4 pb-4">
        {error && <p className="mt-4 text-[14px] text-danger-text">{error}</p>}
        {loading && !detail && <ListNote>Loading…</ListNote>}
        {detail && (
          <>
            {pullCount > 0 && (
              <div className="mt-4 rounded-[14px] border border-[#F59E0B] bg-warn-bg p-3">
                <p className="text-[14.5px] font-bold text-warn-text">
                  Pull {pullCount === 1 ? "this paper" : `these ${pullCount} papers`} from the file
                </p>
                {detail.pullResend.length > 0 && (
                  <>
                    <SectionHead label="Resend file" count={detail.pullResend.length} />
                    <div className="space-y-2">
                      {detail.pullResend.map((p) => (
                        <PaperRow key={p.ackId} paper={p} note={p.reason ? `Last reason: ${POD_REASON_LABEL[p.reason]}` : undefined} />
                      ))}
                    </div>
                  </>
                )}
                {detail.pullShipTo.length > 0 && (
                  <>
                    <SectionHead label="Ship-to file" count={detail.pullShipTo.length} />
                    <div className="space-y-2">
                      {detail.pullShipTo.map((p) => (
                        <PaperRow key={p.ackId} paper={p} />
                      ))}
                    </div>
                  </>
                )}
              </div>
            )}
            <SectionHead label="Delivery bills" count={detail.delivery.length} />
            <div className="space-y-2">
              {detail.delivery.map((p) => (
                <PaperRow key={`${p.ackId ?? "p"}-${p.orderInvoiceId}`} paper={p} />
              ))}
            </div>
            {!detail.started && <p className="mt-4 text-[13px] text-ink-500">This trip is before POD Tracker started.</p>}
          </>
        )}
      </div>
      {detail && canEdit && detail.canGive && (
        <ScreenFooter>
          {giveError && <p className="mb-2 text-[13px] text-danger-text">{giveError}</p>}
          <button type="button" disabled={busy} onClick={() => void give()} className={PRIMARY_BTN}>
            {busy ? "Saving…" : `Given to driver · ${total} ${total === 1 ? "bill" : "bills"}`}
          </button>
        </ScreenFooter>
      )}
    </div>
  );
}
