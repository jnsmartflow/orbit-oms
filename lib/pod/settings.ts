// lib/pod/settings.ts — POD Tracker's two app_settings rows
// (sql/2026-12-10-pod-settings.sql, Schema v27.85). Editable by SQL only.
//
//   pod.startFrom    "value" = 'YYYY-MM-DD' (IST) — the first trip date the
//                    tracker covers. NULL / not a real date = NOT STARTED: no
//                    bill_acks row is ever made (decision 5). isEnabled ignored.
//   pod.tripAutoAdd  isEnabled — step 4. Read here so step 4 has one home.
// 🔴 SERVER-ONLY.

import { prisma } from "@/lib/prisma";
import { POD_SETTING_START_FROM, POD_SETTING_TRIP_AUTO_ADD } from "./vocab";

/** 'YYYY-MM-DD' that is a real calendar date, else null. PURE. */
export function parseStartFrom(value: string | null | undefined): string | null {
  const v = value?.trim() ?? "";
  if (!/^\d{4}-\d{2}-\d{2}$/.test(v)) return null;
  const d = new Date(`${v}T00:00:00Z`);
  if (Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== v) return null;
  return v;
}

/** The date as trips."tripDate" (@db.Date) compares: UTC midnight of that day. */
export function startFromDate(startFrom: string): Date {
  return new Date(`${startFrom}T00:00:00Z`);
}

/** The start as an instant: IST midnight of that day (for timestamps like orders.handAt). */
export function startFromInstant(startFrom: string): Date {
  return new Date(`${startFrom}T00:00:00+05:30`);
}

export async function getPodStartFrom(): Promise<string | null> {
  const row = await prisma.app_settings.findUnique({
    where: { settingKey: POD_SETTING_START_FROM },
    select: { value: true },
  });
  return parseStartFrom(row?.value);
}

export async function getPodTripAutoAdd(): Promise<boolean> {
  const row = await prisma.app_settings.findUnique({
    where: { settingKey: POD_SETTING_TRIP_AUTO_ADD },
    select: { isEnabled: true },
  });
  return row?.isEnabled === true;
}
