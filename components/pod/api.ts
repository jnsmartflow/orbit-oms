// components/pod/api.ts — the phone's fetch helpers for app/api/pod/*.
// Every refusal comes back as { error, code } (lib/pod/gate.ts); a thrown
// PodApiError carries both so a screen can branch on the code.

import type { PodErrorBody } from "@/lib/pod/types";

export class PodApiError extends Error {
  constructor(message: string, readonly code: string, readonly status: number) {
    super(message);
  }
}

async function handle<T>(res: Response): Promise<T> {
  if (res.ok) return (await res.json()) as T;
  let body: Partial<PodErrorBody> = {};
  try {
    body = (await res.json()) as Partial<PodErrorBody>;
  } catch {
    /* not JSON — a login redirect or a proxy error */
  }
  if (res.status === 401) {
    window.location.href = "/login";
  }
  throw new PodApiError(body.error ?? `Request failed (${res.status})`, body.code ?? "ERROR", res.status);
}

export async function podGet<T>(url: string): Promise<T> {
  return handle<T>(await fetch(url, { cache: "no-store" }));
}

export async function podPost<T>(url: string, body?: unknown): Promise<T> {
  return handle<T>(
    await fetch(url, {
      method: "POST",
      headers: body === undefined ? undefined : { "Content-Type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    }),
  );
}

// ── formatting (IST) ─────────────────────────────────────────────────────────

/** ISO → "08 Dec" (IST). */
export function fmtDay(iso: string | null): string {
  if (!iso) return "";
  return new Date(iso).toLocaleDateString("en-GB", { day: "2-digit", month: "short", timeZone: "Asia/Kolkata" });
}

/** 'YYYY-MM-DD' (a calendar date) → "Wed, 9 Dec". */
export function fmtTripDate(ymd: string): string {
  return new Date(`${ymd}T00:00:00Z`).toLocaleDateString("en-GB", {
    weekday: "short",
    day: "numeric",
    month: "short",
    timeZone: "UTC",
  });
}

/** ISO → "9 Dec, 10:12 am" (IST). */
export function fmtStamp(iso: string | null): string {
  if (!iso) return "";
  return new Date(iso).toLocaleString("en-IN", {
    day: "numeric",
    month: "short",
    hour: "numeric",
    minute: "2-digit",
    timeZone: "Asia/Kolkata",
  });
}

export function ordinal(n: number): string {
  const s = n % 100 >= 11 && n % 100 <= 13 ? "th" : n % 10 === 1 ? "st" : n % 10 === 2 ? "nd" : n % 10 === 3 ? "rd" : "th";
  return `${n}${s}`;
}
