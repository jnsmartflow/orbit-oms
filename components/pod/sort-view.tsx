"use client";

// components/pod/sort-view.tsx — Sort, after Save (mockup Sort.dc.html): ONLY
// the papers to keep aside — Ship-to file (amber square) and Resend file
// (pink). Nothing else. Papers the server refused are named at the top.

import type { PodPaper } from "@/lib/pod/types";
import { NOT_RECEIVED_PINK, PaperRow } from "./paper-card";
import type { CheckSaved } from "./check-bills";
import { PRIMARY_BTN, ScreenFooter, ScreenHeader } from "./trip-card";

function FileGroup({ label, colour, papers }: { label: string; colour: string; papers: PodPaper[] }): React.JSX.Element | null {
  if (papers.length === 0) return null;
  return (
    <section className="mt-4">
      <p className="mb-2 flex items-center gap-2 text-[14.5px] font-bold text-ink-900">
        <span className="inline-block h-3.5 w-3.5 rounded-[3px]" style={{ background: colour }} aria-hidden="true" />
        {label}
        <span className="rounded-full bg-ink-100 px-1.5 py-px text-[12px] text-ink-600">{papers.length}</span>
      </p>
      <div className="space-y-2">
        {papers.map((p) => (
          <PaperRow key={`${p.kind}:${p.ackId}`} paper={p} />
        ))}
      </div>
    </section>
  );
}

export function SortView({ saved, onDone }: { saved: CheckSaved; onDone: () => void }): React.JSX.Element {
  const { result, papers } = saved;
  return (
    <div className="flex h-full min-h-0 flex-col">
      <ScreenHeader title="Keep aside" subtitle={`${result.saved} saved`} />
      <div className="min-h-0 flex-1 overflow-y-auto bg-ink-25 px-4 pb-4">
        {result.conflicts.length > 0 && (
          <div className="mt-4 rounded-[12px] bg-danger-bg px-3 py-2.5 text-[13.5px] text-danger-text">
            <p className="font-semibold">
              {result.conflicts.length} not saved
            </p>
            <ul className="mt-1 space-y-0.5">
              {result.conflicts.map((c) => {
                const p = papers.get(c.ackId);
                return (
                  <li key={c.ackId}>
                    {p ? `${p.billToName} · ${p.invoiceNo ? `INV ${p.invoiceNo}` : `OBD ${p.obdNumber}`}` : `Paper ${c.ackId}`} — {c.message}
                  </li>
                );
              })}
            </ul>
          </div>
        )}
        <FileGroup label="Ship-to file" colour="#D97706" papers={result.sortShipTo} />
        <FileGroup label="Resend file" colour={NOT_RECEIVED_PINK} papers={result.sortResend} />
      </div>
      <ScreenFooter>
        <button type="button" onClick={onDone} className={PRIMARY_BTN}>
          Done
        </button>
      </ScreenFooter>
    </div>
  );
}
