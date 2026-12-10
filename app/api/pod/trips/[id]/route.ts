import { parsePodId, podError, podGate, podJson } from "@/lib/pod/gate";
import { getPodTripDetail } from "@/lib/pod/queries";

export const dynamic = "force-dynamic";

// GET /api/pod/trips/[id] — one trip's papers, for Open trip (To Driver) and
// Check bills (From Driver, Edit from Done). pod_tracker canView. Read-only:
// bills not yet given come back as previews (ackId null), nothing is written.
export async function GET(_req: Request, { params }: { params: { id: string } }) {
  const gate = await podGate("canView");
  if (!gate.ok) return gate.response;
  const tripId = parsePodId(params.id);
  if (tripId === null) return podError(400, "INVALID", "Invalid trip id");
  const detail = await getPodTripDetail(tripId);
  if (!detail) return podError(404, "NOT_OUR_TRIP", "Not a Local / Upcountry trip");
  return podJson(detail);
}
