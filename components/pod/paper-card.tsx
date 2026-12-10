"use client";

// components/pod/paper-card.tsx — one paper (a bill's signed copy), as the
// mockups draw it (docs/mockups/pod-tracker/Check.dc.html — the settled style):
// dealer (BILL-TO) name left, bill date top right; "INV <no>", or "OBD <no>"
// when there is no invoice yet; tags; on Check bills two 48 px buttons.
//
// Tag colours (step 3 prompt): amber OUTLINE + pin "Ship-to: X" · solid amber
// #D97706 + pen "Dealer sign · X" · dark #1F2937 "Resend · Nth time".
// 🔴 Never teal (IGT in Orbit) or blue.

import { MapPin, PenLine, RotateCcw } from "lucide-react";
import { POD_REASON_LABEL, POD_REASONS, POD_REMARK_MAX, type PodReason } from "@/lib/pod/vocab";
import type { PodPaper } from "@/lib/pod/types";
import { fmtDay, ordinal } from "./api";

export const RECEIVED_GREEN = "#059669";
export const NOT_RECEIVED_PINK = "#DB2777";
const AMBER = "#D97706";
const DARK = "#1F2937";

export function paperKey(p: Pick<PodPaper, "kind" | "ackId" | "orderInvoiceId">): string {
  return `${p.kind}:${p.ackId ?? `oi${p.orderInvoiceId}`}`;
}

export function PaperTags({ paper }: { paper: PodPaper }): React.JSX.Element | null {
  const tags: React.ReactNode[] = [];
  if (paper.kind === "ride" && paper.signPaper) {
    tags.push(
      <span key="sign" className="inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[12px] font-semibold text-white" style={{ background: AMBER }}>
        <PenLine className="h-3 w-3" aria-hidden="true" />
        Dealer sign{paper.shipToName ? ` · ${paper.shipToName}` : ""}
      </span>,
    );
  } else if (paper.kind === "ride" && paper.resendTimes !== null) {
    tags.push(
      <span key="resend" className="inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[12px] font-semibold text-white" style={{ background: DARK }}>
        <RotateCcw className="h-3 w-3" aria-hidden="true" />
        Resend · {ordinal(paper.resendTimes)} time
      </span>,
    );
  } else if (paper.needsBillToSign) {
    tags.push(
      <span key="ship" className="inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[12px] font-semibold" style={{ borderColor: AMBER, color: "#B45309" }}>
        <MapPin className="h-3 w-3" aria-hidden="true" />
        Ship-to: {paper.shipToName ?? "other party"}
      </span>,
    );
  }
  if (tags.length === 0) return null;
  return <div className="mt-1.5 flex flex-wrap gap-1.5">{tags}</div>;
}

export function PaperHead({ paper }: { paper: PodPaper }): React.JSX.Element {
  return (
    <>
      <div className="flex items-baseline justify-between gap-2">
        <p className="min-w-0 truncate text-[15px] font-semibold text-ink-900">{paper.billToName}</p>
        <p className="flex-none text-[12.5px] text-ink-500">{fmtDay(paper.billDate)}</p>
      </div>
      <p className="text-[13px] tabular-nums text-ink-600">
        {paper.invoiceNo ? `INV ${paper.invoiceNo}` : `OBD ${paper.obdNumber}`}
      </p>
    </>
  );
}

/** A plain paper row (Open trip, Sort). */
export function PaperRow({ paper, note }: { paper: PodPaper; note?: string }): React.JSX.Element {
  return (
    <div className="rounded-[12px] border border-ink-100 bg-white px-3 py-2.5">
      <PaperHead paper={paper} />
      <PaperTags paper={paper} />
      {note && <p className="mt-1 text-[12.5px] text-ink-500">{note}</p>}
    </div>
  );
}

export interface PaperAnswer {
  result: "received" | "not_received" | null;
  reason: PodReason | null;
  remark: string;
}

/** A Check bills card: Received / Not received, then the reasons. */
export function CheckCard({
  paper,
  answer,
  onChange,
  disabled,
  error,
}: {
  paper: PodPaper;
  answer: PaperAnswer;
  onChange: (a: PaperAnswer) => void;
  disabled: boolean;
  error?: string;
}): React.JSX.Element {
  const isR = answer.result === "received";
  const isN = answer.result === "not_received";
  const name = `reason-${paperKey(paper)}`;
  return (
    <div className="rounded-[14px] border border-ink-100 bg-white p-3">
      <PaperHead paper={paper} />
      <PaperTags paper={paper} />
      <div className="mt-3 grid grid-cols-2 gap-2">
        <button
          type="button"
          disabled={disabled}
          aria-pressed={isR}
          onClick={() => onChange({ result: "received", reason: null, remark: "" })}
          className="min-h-[48px] rounded-[10px] border text-[15px] font-semibold disabled:opacity-60"
          style={isR ? { background: RECEIVED_GREEN, borderColor: RECEIVED_GREEN, color: "#fff" } : { background: "#fff", borderColor: "#E4E2EC", color: "#4A4759" }}
        >
          Received
        </button>
        <button
          type="button"
          disabled={disabled}
          aria-pressed={isN}
          onClick={() => onChange({ result: "not_received", reason: answer.reason, remark: answer.remark })}
          className="min-h-[48px] rounded-[10px] border text-[15px] font-semibold disabled:opacity-60"
          style={isN ? { background: NOT_RECEIVED_PINK, borderColor: NOT_RECEIVED_PINK, color: "#fff" } : { background: "#fff", borderColor: "#E4E2EC", color: "#4A4759" }}
        >
          Not received
        </button>
      </div>
      {isN && (
        <fieldset className="mt-3" disabled={disabled}>
          <legend className="mb-1 text-[12px] font-semibold uppercase tracking-wide text-ink-500">Reason</legend>
          <div className="grid grid-cols-2 gap-1.5">
            {POD_REASONS.map((r) => (
              <label
                key={r}
                className={`flex min-h-[44px] items-center gap-2 rounded-[10px] border px-3 text-[14px] ${
                  answer.reason === r ? "border-ink-900 bg-ink-50 font-semibold text-ink-900" : "border-ink-100 text-ink-700"
                }`}
              >
                <input
                  type="radio"
                  name={name}
                  checked={answer.reason === r}
                  onChange={() => onChange({ ...answer, reason: r })}
                  className="h-4 w-4 accent-ink-900"
                />
                {POD_REASON_LABEL[r]}
              </label>
            ))}
          </div>
          <label className="mt-2 block text-[12px] font-semibold uppercase tracking-wide text-ink-500">
            Remark
            <input
              type="text"
              value={answer.remark}
              maxLength={POD_REMARK_MAX}
              onChange={(e) => onChange({ ...answer, remark: e.target.value })}
              className="mt-1 block w-full rounded-[10px] border border-ink-100 px-3 py-2.5 text-[15px] font-normal normal-case tracking-normal text-ink-900"
            />
          </label>
        </fieldset>
      )}
      {error && <p className="mt-2 text-[13px] text-danger-text">{error}</p>}
    </div>
  );
}
