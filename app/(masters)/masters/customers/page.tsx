import { auth } from "@/lib/auth";
import { redirect } from "next/navigation";
import { checkPermission, getPagePermissions } from "@/lib/permissions";
import { isSuperuser } from "@/lib/rbac";
import { prisma } from "@/lib/prisma";
import { CustomersSplitView } from "@/components/admin/customers-split-view";

export const dynamic = 'force-dynamic';

// /masters/customers (2026-11-26) — the SAME screen as /admin/customers, for
// people who hold the customers tick but are not superusers (the /admin layout
// is requireSuperuser). This page IS the gate: app/(masters)/layout.tsx checks
// only for a session. Keep the data load in step with /admin/customers.
export default async function MastersCustomersPage() {
  const session = await auth();
  if (!session?.user) redirect("/login");
  const allowed = await checkPermission(session.user.role, "customers", "canView");
  if (!allowed) redirect("/unauthorized");
  const perms = await getPagePermissions(session.user.role, "customers");

  const [customers, total, areas, subAreas, salesOfficers, routes, deliveryTypes, soGroups, contactRoles, customerTypes, premisesTypes] =
    await Promise.all([
      prisma.delivery_point_master.findMany({
        take:    25,
        orderBy: { customerName: "asc" },
        include: {
          area:              { select: { id: true, name: true } },
          subArea:           { select: { id: true, name: true } },
          salesOfficerGroup: { select: { id: true, name: true } },
          premisesType:      { select: { id: true, name: true } },
        },
      }),
      prisma.delivery_point_master.count(),
      prisma.area_master.findMany({
        orderBy: { name: "asc" },
        select:  { id: true, name: true, deliveryType: { select: { id: true, name: true } }, primaryRoute: { select: { id: true, name: true } } },
      }),
      prisma.sub_area_master.findMany({ orderBy: { name: "asc" }, select: { id: true, name: true, areaId: true } }),
      prisma.sales_officer_master.findMany({
        where: { isActive: true }, orderBy: { name: "asc" }, select: { id: true, name: true, phone: true },
      }),
      prisma.route_master.findMany({
        where: { isActive: true }, orderBy: { name: "asc" }, select: { id: true, name: true },
      }),
      prisma.delivery_type_master.findMany({ orderBy: { name: "asc" }, select: { id: true, name: true } }),
      prisma.sales_officer_group.findMany({
        where:   { isActive: true },
        orderBy: { name: "asc" },
        include: { salesOfficer: { select: { id: true, name: true } } },
      }),
      prisma.contact_role_master.findMany({
        where: { isActive: true }, orderBy: { name: "asc" }, select: { id: true, name: true },
      }),
      prisma.customer_type_master.findMany({
        orderBy: { name: "asc" }, select: { id: true, name: true },
      }),
      prisma.premises_type_master.findMany({
        orderBy: { name: "asc" }, select: { id: true, name: true },
      }),
    ]);

  return (
    <CustomersSplitView
      initialCustomers={customers.map((c) => ({
        id:                c.id,
        customerCode:      c.customerCode,
        customerName:      c.customerName,
        area:              c.area,
        subArea:           c.subArea,
        salesOfficerGroup: c.salesOfficerGroup,
        premisesType:      c.premisesType ?? null,
        customerRating:    c.customerRating,
        isKeyCustomer:     c.isKeyCustomer,
        isActive:          c.isActive,
      }))}
      initialTotal={total}
      areas={areas}
      subAreas={subAreas}
      salesOfficers={salesOfficers}
      routes={routes}
      deliveryTypes={deliveryTypes}
      soGroups={soGroups.map((g) => ({
        id:           g.id,
        name:         g.name,
        salesOfficer: g.salesOfficer,
      }))}
      contactRoles={contactRoles}
      customerTypes={customerTypes}
      premisesTypes={premisesTypes}
      canEdit={perms.canEdit}
      canImport={perms.canImport}
      // Orbit customers stay superuser-only (2026-10-05 rule). POST
      // /api/admin/customers re-checks isSuperuser, so this only hides the form.
      allowOrbitCreate={isSuperuser(session)}
    />
  );
}
