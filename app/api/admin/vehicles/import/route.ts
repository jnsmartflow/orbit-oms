import { NextResponse } from "next/server";
import { auth } from "@/lib/auth";
import { checkAnyPermission } from "@/lib/permissions";
import { prisma } from "@/lib/prisma";
import { logAdminAction } from "@/lib/audit/log";

export const dynamic = "force-dynamic";

export async function POST(req: Request) {
  const session = await auth();
  if (!session?.user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  // Tick-gated 2026-11-26 (was requireSuperuser). Do not revert.
  // vehicles.canImport, in the shape of the sibling POST /api/admin/vehicles. Both
  // superuser arms live inside checkAnyPermission. The old redirect() handed
  // fetch() an HTML page instead of a JSON refusal; this answers 403 JSON.
  const roles = session.user.roles ?? [session.user.role];
  const allowed = await checkAnyPermission(roles, "vehicles", "canImport");
  if (!allowed) return NextResponse.json({ error: "Permission denied" }, { status: 403 });

  const body = await req.json() as { rows: Record<string, string>[] };
  const rows = body.rows ?? [];

  if (rows.length === 0) {
    return NextResponse.json({ imported: 0, skipped: 0, failed: 0, errors: [] });
  }

  // Resolve transporter names → IDs
  const transporters = await prisma.transporter_master.findMany({
    select: { id: true, name: true },
  });
  const transporterMap = new Map(
    transporters.map((t) => [t.name.toLowerCase(), t.id])
  );

  const data = [];
  for (const r of rows) {
    const vehicleNo = r.vehicleno?.trim().toUpperCase();
    if (!vehicleNo) continue;

    const transporterName = r.transporter?.trim();
    const transporterId = transporterName
      ? transporterMap.get(transporterName.toLowerCase())
      : undefined;
    if (!transporterId) continue;

    const capacityKg = parseFloat(r.capacitykg ?? "");
    if (isNaN(capacityKg) || capacityKg <= 0) continue;

    const maxCustomersRaw = r.maxcustomers?.trim();
    const maxCustomers = maxCustomersRaw ? parseInt(maxCustomersRaw, 10) : null;

    data.push({
      vehicleNo,
      category:            r.category?.trim() ?? "",
      capacityKg,
      deliveryTypeAllowed: r.deliverytypeallowed?.trim() ?? "",
      transporterId,
      driverName:          r.drivername?.trim()  || null,
      driverPhone:         r.driverphone?.trim() || null,
      maxCustomers:        maxCustomers && !isNaN(maxCustomers) ? maxCustomers : null,
      isActive:            true,
    });
  }

  const result = await prisma.vehicle_master.createMany({
    data,
    skipDuplicates: true,
  });

  const imported = result.count;
  const skipped  = data.length - imported;

  // ONE line for the whole upload (audit RULE 6). `rejected` is rows this
  // parser dropped silently (`continue`) — bad number, unknown transporter,
  // bad capacity — which the response itself never reports.
  await logAdminAction({
    userId: parseInt(session!.user.id, 10),
    entity: "vehicles",
    entityId: null,
    action: "import",
    summary:
      `imported ${imported} vehicle(s) (${skipped} skipped, ` +
      `${rows.length - data.length} rejected) from ${rows.length} row(s)`,
    after: { rows: rows.length, imported, skipped, rejected: rows.length - data.length },
  });

  return NextResponse.json({ imported, skipped, failed: 0, errors: [] });
}
