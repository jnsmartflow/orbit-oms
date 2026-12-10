"use client";

// components/pod/check-bills.tsx — Check bills (mockup Check.dc.html).
//   mode "check"  From Driver: the papers still OPEN on this trip.
//   mode "edit"   Done → Edit: every paper of the trip, pre-filled with its
//                 stored answer; only the ones changed are sent, and each is
//                 logged as 'edited' by the server.
// Two groups, plain grey headings + counts: DELIVERED ON THIS TRIP, FOR SIGN
// ONLY (ack-only rides). Save posts the answers; the server answers per paper
// and returns only the papers to keep aside (→ Sort).

import { useEffect, useMemo, useState } from "react";
import { POD_REASON, POD_STATUS } from "@/lib/pod/vocab";
import type { PodCheckAnswer, PodCheckResult, PodPaper } from "@/lib/pod/types";
import { podPost, type PodApiError } from "./api";
import { CheckCard, NOT_RECEIVED_PINK, PaperRow, RECEIVED_GREEN, paperKey, type PaperAnswer } from "./paper-card";
import { ListNote, PRIMARY_BTN, SECONDARY_BTN, ScreenFooter, ScreenHeader, SectionHead, tripPeople, tripTitle } from "./trip-card";
import { useTripDetail } from "./use-trip-detail";

const BLANK: PaperAnswer = { result: null, reason: null, remark: "" };

function initialAnswer(p: PodPaper): PaperAnswer {
  if (p.open) {
    // A paper still with the driver comes back pre-set: most days it still is.
    if (p.status === POD_STATUS.WITH_DRIVER) return { result: "not_received", reason: POD_REASON.WITH_DRIVER, remark: p.remark ?? "" };
    return BLANK;
  }
  if (p.answered === null) return BLANK;
  return { result: p.answered, reason: p.answered === "not_received" ? p.reason : null, remark: p.remark ?? "" };
}

function same(a: PaperAnswer, b: PaperAnswer): boolean {
  return a.result === b.result && a.reason === b.reason && a.remark.trim() === b.remark.trim();
}

export interface CheckSaved {
  result: PodCheckResult;
  /** Papers by ack id, to name the conflicts on the Sort screen. */
  papers: Map<number, PodPaper>;
}

export function CheckBills({
  tripId,
  mode,
  canEdit,
  onBack,
  onSaved,
}: {
  tripId: number;
  mode: "check" | "edit";
  canEdit: boolean;
  onBack: () => void;
  onSaved: (saved: CheckSaved) => void;
}): React.JSX.Element {
  const { detail, error, loading } = useTripDetail(tripId);
  const [answers, setAnswers] = useState<Record<string, PaperAnswer>>({});
  const [busy, setBusy] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);

  // The papers this screen shows.
  const { delivery, rides, readOnly } = useMemo(() => {
    if (!detail) return { delivery: [] as PodPaper[], rides: [] as PodPaper[], readOnly: [] as PodPaper[] };
    const notGiven = new Set([...detail.pullResend, ...detail.pullShipTo].map((p) => p.ackId));
    const withRow = detail.delivery.filter((p) => p.ackId !== null);
    const givenRides = detail.rides.filter((p) => p.ackId !== null && !notGiven.has(p.ackId));
    if (mode === "check") {
      return {
        delivery: withRow.filter((p) => p.open),
        rides: givenRides.filter((p) => p.open),
        readOnly: [] as PodPaper[],
      };
    }
    return {
      delivery: withRow.filter((p) => !p.onLaterTrip),
      rides: givenRides,
      readOnly: withRow.filter((p) => p.onLaterTrip),
    };
  }, [detail, mode]);

  const initial = useMemo(() => {
    const m: Record<string, PaperAnswer> = {};
    for (const p of [...delivery, ...rides]) m[paperKey(p)] = initialAnswer(p);
    return m;
  }, [delivery, rides]);

  useEffect(() => {
    setAnswers(initial);
  }, [initial]);

  const all = [...delivery, ...rides];
  const answerOf = (p: PodPaper) => answers[paperKey(p)] ?? BLANK;
  const cR = all.filter((p) => answerOf(p).result === "received").length;
  const cN = all.filter((p) => answerOf(p).result === "not_received").length;
  const left = all.length - cR - cN;

  // What Save sends: every answered OPEN paper, and every CHANGED answered one.
  const toSend = all.filter((p) => {
    const a = answerOf(p);
    if (a.result === null) return false;
    return p.open || !same(a, initial[paperKey(p)] ?? BLANK);
  });
  const missingReason = toSend.filter((p) => answerOf(p).result === "not_received" && answerOf(p).reason === null);
  const canSave = canEdit && !busy && toSend.length > 0 && missingReason.length === 0;

  function set(p: PodPaper, a: PaperAnswer) {
    setAnswers((prev) => ({ ...prev, [paperKey(p)]: a }));
  }

  function markAllReceived() {
    setAnswers((prev) => {
      const next = { ...prev };
      for (const p of all) next[paperKey(p)] = { result: "received", reason: null, remark: "" };
      return next;
    });
  }

  async function save() {
    setBusy(true);
    setSaveError(null);
    const body: { answers: PodCheckAnswer[] } = {
      answers: toSend.map((p) => {
        const a = answerOf(p);
        return a.result === "received"
          ? { ackId: p.ackId as number, kind: p.kind, result: "received" }
          : { ackId: p.ackId as number, kind: p.kind, result: "not_received", reason: a.reason ?? undefined, remark: a.remark.trim() || null };
      }),
    };
    try {
      const result = await podPost<PodCheckResult>(`/api/pod/trips/${tripId}/check`, body);
      const papers = new Map<number, PodPaper>();
      for (const p of all) if (p.ackId !== null) papers.set(p.ackId, p);
      onSaved({ result, papers });
    } catch (e) {
      setSaveError((e as PodApiError).message);
      setBusy(false);
    }
  }

  const title = detail ? `${mode === "edit" ? "Edit" : "Check"} ${tripTitle(detail.trip)}` : "Check bills";
  const subtitle = detail ? `${tripPeople(detail.trip)} · ${all.length} ${all.length === 1 ? "bill" : "bills"}` : undefined;

  return (
    <div className="flex h-full min-h-0 flex-col">
      <ScreenHeader title={title} subtitle={subtitle} onBack={onBack} />
      <div className="min-h-0 flex-1 overflow-y-auto bg-ink-25 px-4 pb-4">
        {error && <p className="mt-4 text-[14px] text-danger-text">{error}</p>}
        {loading && !detail && <ListNote>Loading…</ListNote>}
        {detail && all.length === 0 && readOnly.length === 0 && <ListNote>Nothing to check on this trip.</ListNote>}
        {detail && all.length > 0 && canEdit && (
          <button type="button" onClick={markAllReceived} disabled={busy} className={`${SECONDARY_BTN} mt-3 w-full`}>
            Mark all received
          </button>
        )}
        {delivery.length > 0 && (
          <>
            <SectionHead label="Delivered on this trip" count={delivery.length} />
            <div className="space-y-2.5">
              {delivery.map((p) => (
                <CheckCard key={paperKey(p)} paper={p} answer={answerOf(p)} onChange={(a) => set(p, a)} disabled={!canEdit || busy} />
              ))}
            </div>
          </>
        )}
        {rides.length > 0 && (
          <>
            <SectionHead label="For sign only" count={rides.length} />
            <div className="space-y-2.5">
              {rides.map((p) => (
                <CheckCard key={paperKey(p)} paper={p} answer={answerOf(p)} onChange={(a) => set(p, a)} disabled={!canEdit || busy} />
              ))}
            </div>
          </>
        )}
        {readOnly.length > 0 && (
          <>
            <SectionHead label="On a later trip" count={readOnly.length} />
            <div className="space-y-2">
              {readOnly.map((p) => (
                <PaperRow key={paperKey(p)} paper={p} />
              ))}
            </div>
          </>
        )}
      </div>
      {detail && all.length > 0 && canEdit && (
        <ScreenFooter>
          <div className="mb-2 flex items-center gap-3 text-[13.5px] font-semibold">
            <span style={{ color: RECEIVED_GREEN }}>{cR} received</span>
            <span style={{ color: NOT_RECEIVED_PINK }}>{cN} not received</span>
            {left > 0 && <span className="text-ink-500">{left} left</span>}
          </div>
          {missingReason.length > 0 && <p className="mb-2 text-[13px] text-danger-text">Pick a reason for every bill not received.</p>}
          {saveError && <p className="mb-2 text-[13px] text-danger-text">{saveError}</p>}
          <button type="button" disabled={!canSave} onClick={() => void save()} className={PRIMARY_BTN}>
            {busy ? "Saving…" : "Save"}
          </button>
        </ScreenFooter>
      )}
    </div>
  );
}
