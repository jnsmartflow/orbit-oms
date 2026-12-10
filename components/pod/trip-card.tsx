"use client";

// components/pod/trip-card.tsx — one trip card (To Driver, From Driver, Done)
// and the small frame pieces every POD screen shares.

import { ArrowLeft } from "lucide-react";
import { MOBILE_NAV_CLEARANCE } from "@/components/shared/mobile-shell";
import type { PodTripCard } from "@/lib/pod/types";

export function tripTitle(t: PodTripCard): string {
  return t.routeLabel ? `${t.tripNumber} · ${t.routeLabel}` : t.tripNumber;
}

export function tripPeople(t: PodTripCard): string {
  return [t.driverName ?? "No driver", t.vehicleNo].filter(Boolean).join(" · ");
}

export function TripCardBox({
  trip,
  children,
  tone = "plain",
}: {
  trip: PodTripCard;
  children?: React.ReactNode;
  tone?: "plain" | "amber";
}): React.JSX.Element {
  return (
    <div className={`rounded-[14px] border bg-white p-3 ${tone === "amber" ? "border-[#F59E0B]" : "border-ink-100"}`}>
      <div className="flex items-baseline justify-between gap-2">
        <p className="min-w-0 truncate text-[15.5px] font-bold text-ink-900">{tripTitle(trip)}</p>
        <p className="flex-none text-[13px] font-semibold text-ink-600">
          {trip.billCount} {trip.billCount === 1 ? "bill" : "bills"}
          {trip.ackCount > 0 && <span className="ml-1 text-[#B45309]">+{trip.ackCount} ack</span>}
        </p>
      </div>
      <p className="mt-0.5 text-[13px] text-ink-500">
        {tripPeople(trip)} · {trip.deliveryTypeName}
      </p>
      {children}
    </div>
  );
}

/** Spacer so the last card clears the bottom tab bar (phone only). */
export function NavSpacer(): React.JSX.Element {
  return <div className="md:hidden" style={{ height: MOBILE_NAV_CLEARANCE }} aria-hidden="true" />;
}

export function ListNote({ children }: { children: React.ReactNode }): React.JSX.Element {
  return <p className="px-4 py-12 text-center text-[14px] text-ink-400">{children}</p>;
}

export function SectionHead({ label, count }: { label: string; count?: number }): React.JSX.Element {
  return (
    <p className="mb-2 mt-4 flex items-center gap-2 text-[12px] font-semibold uppercase tracking-wide text-ink-500">
      {label}
      {count !== undefined && <span className="rounded-full bg-ink-100 px-1.5 py-px text-[11.5px] text-ink-600">{count}</span>}
    </p>
  );
}

/** Header of a full-screen step (Open trip, Check bills, Sort): back + title. */
export function ScreenHeader({
  title,
  subtitle,
  onBack,
  right,
}: {
  title: string;
  subtitle?: string;
  onBack?: () => void;
  right?: React.ReactNode;
}): React.JSX.Element {
  return (
    <div className="flex flex-none items-center gap-2 border-b border-ink-100 bg-[#F5F3FF] px-2 py-2.5" style={{ paddingTop: "max(10px, env(safe-area-inset-top))" }}>
      {onBack ? (
        <button type="button" onClick={onBack} aria-label="Back" className="flex h-10 w-10 items-center justify-center rounded-full text-ink-700 active:bg-white/60">
          <ArrowLeft className="h-5 w-5" />
        </button>
      ) : (
        <span className="w-2" />
      )}
      <div className="min-w-0 flex-1">
        <h1 className="truncate text-[16.5px] font-bold text-ink-900">{title}</h1>
        {subtitle && <p className="truncate text-[12.5px] text-ink-500">{subtitle}</p>}
      </div>
      {right}
    </div>
  );
}

/** Bottom action bar of a full-screen step. */
export function ScreenFooter({ children }: { children: React.ReactNode }): React.JSX.Element {
  return (
    <div className="flex-none border-t border-ink-100 bg-white px-4 pt-3" style={{ paddingBottom: "max(12px, env(safe-area-inset-bottom))" }}>
      {children}
    </div>
  );
}

export const PRIMARY_BTN =
  "flex min-h-[48px] w-full items-center justify-center rounded-[12px] bg-brand-600 px-4 text-[15.5px] font-semibold text-white disabled:opacity-50";
export const SECONDARY_BTN =
  "flex min-h-[44px] items-center justify-center rounded-[10px] border border-ink-200 bg-white px-3 text-[14px] font-semibold text-ink-900 disabled:opacity-50";
