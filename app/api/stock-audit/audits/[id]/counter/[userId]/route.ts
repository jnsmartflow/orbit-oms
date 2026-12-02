import { NextResponse } from "next/server";
import { loadAuditForManager, parseId, saError, stockAuditGate } from "@/lib/stock-audit/gate";
import { getCounterSequence } from "@/lib/stock-audit/queries";

export const dynamic = "force-dynamic";

// GET /api/stock-audit/audits/[id]/counter/[userId] — one counter's COUNT
// SEQUENCE in one audit: every line they entered, in the order they counted
// it, numbered #1, #2 … (lib/stock-audit/sequence.ts). Removed lines are
// included in their place with no number. Gate: stock_audit_manage canView —
// the same as the ledger route.
export async function GET(_req: Request, { params }: { params: { id: string; userId: string } }): Promise<NextResponse> {
  const gate = await stockAuditGate("canView");
  if (!gate.ok) return gate.response;
  const auditId = parseId(params.id);
  if (auditId === null) return saError(400, "INVALID", "Invalid audit id");
  const userId = parseId(params.userId);
  if (userId === null) return saError(400, "INVALID", "Invalid user id");

  const load = await loadAuditForManager(auditId, { requireOpen: false });
  if (!load.ok) return load.response;

  const seq = await getCounterSequence(auditId, userId);
  if (seq === null) return saError(404, "NOT_FOUND", "Counter not found");
  return NextResponse.json(seq, { headers: { "Cache-Control": "no-store" } });
}
