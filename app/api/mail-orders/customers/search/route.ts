import { NextResponse } from "next/server";
import { auth } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { loadInactiveCodesSafe, resolveSaturnCode } from "@/lib/customers/saturn-codes";

export const dynamic = "force-dynamic";

export async function GET(req: Request): Promise<NextResponse> {
  const session = await auth();
  if (!session?.user) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const { searchParams } = new URL(req.url);
  const q = searchParams.get("q")?.trim() ?? "";

  if (q.length < 2) {
    return NextResponse.json(
      { error: "Query must be at least 2 characters" },
      { status: 400 },
    );
  }

  const rows = await prisma.mo_customer_keywords.findMany({
    where: {
      OR: [
        { keyword: { contains: q, mode: "insensitive" } },
        { customerName: { contains: q, mode: "insensitive" } },
        { customerCode: { startsWith: q } },
      ],
    },
    take: 50,
  });

  // Inactive safety net (2026-12-06): a keyword row whose master row is
  // INACTIVE is never offered. The master steps below are active-only already.
  const inactive = await loadInactiveCodesSafe("Customer Search");

  // Deduplicate by customerCode — keep first per code, max 20
  const seen = new Set<string>();
  const customers: {
    customerCode: string;
    customerName: string;
    area: string | null;
    deliveryType: string | null;
    route: string | null;
  }[] = [];

  for (const row of rows) {
    if (seen.has(row.customerCode) || inactive.has(row.customerCode)) continue;
    seen.add(row.customerCode);
    customers.push({
      customerCode: row.customerCode,
      customerName: row.customerName,
      area: row.area,
      deliveryType: row.deliveryType,
      route: row.route,
    });
    if (customers.length >= 20) break;
  }

  // JSW customer-code switch (2026-12-06) — a digits-only query also searches
  // the master, in the same order as matchCustomer's Step 0: by NEW code prefix
  // (dealers not on the keyword list), then by OLD (Saturn) code prefix.
  // Returns NEW codes only, never the old code. Master-only dealers carry the
  // master's area name and null delivery type / route (the picker shows those
  // as blank, exactly as a keyword row with nulls). Sequential awaits; a
  // failure here keeps the keyword results.
  if (/^\d+$/.test(q) && customers.length < 20) {
    try {
      const select = { customerCode: true, customerName: true, area: { select: { name: true } } } as const;
      const byNew = await prisma.delivery_point_master.findMany({
        where: { customerCode: { startsWith: q }, isActive: true },
        select, orderBy: { customerCode: "asc" }, take: 20,
      });
      const byOld = await prisma.delivery_point_master.findMany({
        where: { saturnCustomerCode: { startsWith: q }, isActive: true },
        select, orderBy: { saturnCustomerCode: "asc" }, take: 20,
      });
      // A full OLD code of a deactivated duplicate shop → the row it was folded
      // into (customer_dedupe_map), e.g. 768119 → 81042472 Delight Paints.
      const folded = /^\d{6,7}$/.test(q) && byOld.length === 0 ? await resolveSaturnCode(q) : null;
      if (folded) byOld.push({ customerCode: folded.customerCode, customerName: folded.customerName, area: { name: "" } });
      // 6–8 digit codes only — the same guard as matchCustomer: the master also
      // holds "0" (DUMMY) and a 10-digit phone number used as a code.
      const extra = [...byNew, ...byOld].filter((m) => /^\d{6,8}$/.test(m.customerCode) && !seen.has(m.customerCode));
      // A dealer that IS on the keyword list keeps its keyword row (area /
      // delivery type / route) even when found through the master.
      const kwRows = extra.length > 0
        ? await prisma.mo_customer_keywords.findMany({
            where: { customerCode: { in: extra.map((m) => m.customerCode) } },
          })
        : [];
      const kwByCode = new Map<string, (typeof kwRows)[number]>();
      for (const k of kwRows) if (!kwByCode.has(k.customerCode)) kwByCode.set(k.customerCode, k);
      for (const m of extra) {
        if (customers.length >= 20) break;
        if (seen.has(m.customerCode)) continue;
        seen.add(m.customerCode);
        const k = kwByCode.get(m.customerCode);
        customers.push({
          customerCode: m.customerCode,
          customerName: k?.customerName ?? m.customerName,
          area: k ? k.area : (m.area?.name || null),
          deliveryType: k?.deliveryType ?? null,
          route: k?.route ?? null,
        });
      }
    } catch (err) {
      console.error("[Customer Search] master / saturn lookup failed — keyword results only", err);
    }
  }

  return NextResponse.json({ customers });
}
