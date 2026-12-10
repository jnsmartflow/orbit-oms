// lib/pod/gate.ts — the one gate every /api/pod route uses (the stock-audit
// gate pattern). pod_tracker canView for reads, canEdit for every press.
// checkAnyPermission carries the admin / superuser arms and the per-user ticks
// (CORE §5). The user id comes from the session, never from a body.
//
// Every refusal is { error, code } — the phone branches on `code`.
// 🔴 SERVER-ONLY.

import { NextResponse } from "next/server";
import { auth } from "@/lib/auth";
import { checkAnyPermission } from "@/lib/permissions";
import type { PodErrorBody, PodErrorCode } from "./types";

export function podError(status: number, code: PodErrorCode, error: string): NextResponse {
  const body: PodErrorBody = { error, code };
  return NextResponse.json(body, { status, headers: { "Cache-Control": "no-store" } });
}

export function podJson(body: unknown): NextResponse {
  return NextResponse.json(body, { headers: { "Cache-Control": "no-store" } });
}

export type PodGate = { ok: true; userId: number } | { ok: false; response: NextResponse };

export async function podGate(action: "canView" | "canEdit"): Promise<PodGate> {
  const session = await auth();
  if (!session?.user) return { ok: false, response: podError(401, "UNAUTHORIZED", "Unauthorized") };
  const roles = session.user.roles ?? [session.user.role];
  if (!(await checkAnyPermission(roles, "pod_tracker", action))) {
    return { ok: false, response: podError(403, "FORBIDDEN", "Forbidden") };
  }
  const userId = Number(session.user.id);
  if (!Number.isInteger(userId) || userId <= 0) {
    return { ok: false, response: podError(500, "FORBIDDEN", "Invalid session user id") };
  }
  return { ok: true, userId };
}

/** A positive integer route param, or null. */
export function parsePodId(raw: string): number | null {
  if (!/^[0-9]+$/.test(raw)) return null;
  const id = Number(raw);
  return Number.isSafeInteger(id) && id > 0 ? id : null;
}

export async function readJson(req: Request): Promise<unknown> {
  try {
    return await req.json();
  } catch {
    return null;
  }
}
