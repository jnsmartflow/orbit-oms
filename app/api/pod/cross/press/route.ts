import { podError, podGate, podJson, readJson } from "@/lib/pod/gate";
import { parseListPressBody, pressListItem } from "@/lib/pod/cross";

export const dynamic = "force-dynamic";

// POST /api/pod/cross/press — one Received (Sent) / Pending press on the
// Cross / IGT tab. Body { section: "transporter"|"hand"|"send",
// orderInvoiceId (transporter / hand) | ackId (send), result:
// "received"|"pending" }. pod_tracker canEdit. The list rule is re-derived on
// the server; never writes orders (lib/pod/cross.ts).
export async function POST(req: Request) {
  const gate = await podGate("canEdit");
  if (!gate.ok) return gate.response;
  const body = parseListPressBody(await readJson(req));
  if (body === null) return podError(400, "INVALID", "Invalid press");
  const out = await pressListItem(gate.userId, body);
  if (!out.ok) return podError(out.status, out.code, out.message);
  return podJson(out.result);
}
