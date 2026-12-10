import { parsePodId, podError, podGate, podJson, readJson } from "@/lib/pod/gate";
import { parseCheckBody, saveTripCheck } from "@/lib/pod/check";

export const dynamic = "force-dynamic";

// POST /api/pod/trips/[id]/check — Save on Check bills (and Edit from Done).
// Body { answers: [{ ackId, kind: "delivery"|"ride", result: "received"|
// "not_received", reason?, remark? }] }. pod_tracker canEdit — the same tick
// covers edits after Done (decision 1); each edit is logged as 'edited'.
// Answers its own conflicts per paper in the 200 body; never writes orders.
export async function POST(req: Request, { params }: { params: { id: string } }) {
  const gate = await podGate("canEdit");
  if (!gate.ok) return gate.response;
  const tripId = parsePodId(params.id);
  if (tripId === null) return podError(400, "INVALID", "Invalid trip id");
  const answers = parseCheckBody(await readJson(req));
  if (answers === null) return podError(400, "INVALID", "Invalid answers");
  const out = await saveTripCheck(tripId, gate.userId, answers);
  if (!out.ok) return podError(out.status, out.code, out.message);
  return podJson(out.result);
}
