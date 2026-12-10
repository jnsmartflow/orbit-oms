import { parsePodId, podError, podGate, podJson } from "@/lib/pod/gate";
import { giveTripToDriver } from "@/lib/pod/give";

export const dynamic = "force-dynamic";

// POST /api/pod/trips/[id]/give — "Given to driver". Makes the trip's paper
// rows (bill_acks) and stamps the ack-only rides riding it (lib/pod/give.ts).
// pod_tracker canEdit. No body. Never writes orders.
export async function POST(_req: Request, { params }: { params: { id: string } }) {
  const gate = await podGate("canEdit");
  if (!gate.ok) return gate.response;
  const tripId = parsePodId(params.id);
  if (tripId === null) return podError(400, "INVALID", "Invalid trip id");
  const out = await giveTripToDriver(tripId, gate.userId);
  if (!out.ok) return podError(out.status, out.code, out.message);
  return podJson(out.result);
}
