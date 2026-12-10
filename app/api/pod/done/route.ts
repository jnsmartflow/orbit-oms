import { podGate, podJson } from "@/lib/pod/gate";
import { searchPodDone } from "@/lib/pod/queries";

export const dynamic = "force-dynamic";

// GET /api/pod/done?q= — Done tab search: bill no / OBD / dealer / trip
// number, ALL time (the board's Done list is the last 7 days). pod_tracker
// canView. Read-only. A blank q answers an empty list.
export async function GET(req: Request) {
  const gate = await podGate("canView");
  if (!gate.ok) return gate.response;
  const q = (new URL(req.url).searchParams.get("q") ?? "").slice(0, 60);
  return podJson({ trips: await searchPodDone(q) });
}
