import { podGate, podJson } from "@/lib/pod/gate";
import { getPodBoard } from "@/lib/pod/queries";

export const dynamic = "force-dynamic";

// GET /api/pod/board — the POD Tracker phone's three lists (To Driver, From
// Driver, Done) and so its tab counts: ONE fetch drives both, so the cards and
// the badges can never disagree. pod_tracker canView. Read-only.
export async function GET() {
  const gate = await podGate("canView");
  if (!gate.ok) return gate.response;
  return podJson(await getPodBoard());
}
