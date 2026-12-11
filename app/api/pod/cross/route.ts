import { podGate, podJson } from "@/lib/pod/gate";
import { getCrossBoard } from "@/lib/pod/cross";

export const dynamic = "force-dynamic";

// GET /api/pod/cross?q= — the Cross / IGT tab's three lists (From transporter,
// Send to depot, Hand bills) and its Pending count. With q: bill no / OBD /
// dealer / trip, ALL time (Received / Sent items included). pod_tracker
// canView. READ-ONLY — no row is ever made on a read (lib/pod/cross.ts).
export async function GET(req: Request) {
  const gate = await podGate("canView");
  if (!gate.ok) return gate.response;
  const q = (new URL(req.url).searchParams.get("q") ?? "").slice(0, 60);
  return podJson(await getCrossBoard(q));
}
