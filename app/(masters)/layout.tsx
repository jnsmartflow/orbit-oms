import { auth } from "@/lib/auth";
import { isSuperuser } from "@/lib/rbac";
import { redirect } from "next/navigation";
import { getAllPermissionsForRoles, buildNavItems } from "@/lib/permissions";
import { RoleSidebarProvider } from "@/components/shared/role-sidebar-provider";
import { RoleLayoutClient } from "@/components/shared/role-layout-client";
import type { RoleSidebarRole } from "@/components/shared/role-sidebar";

export const dynamic = "force-dynamic";

// /masters/* — master-data screens for people who are NOT superusers (2026-11-26).
//
// Why this group exists: buildNavItems sends every role without a
// ROLE_HREF_OVERRIDES entry to /admin/*, and app/(admin)/admin/layout.tsx is
// requireSuperuser — so a billing_operator holding the customers tick was
// bounced to /unauthorized before the page's own tick check could run.
//
// 🔴 This layout is deliberately NOT a gate: session only, no role, no tick.
// EVERY page under it carries its own checkPermission. A new page here needs one.
//
// Quick fix scoped to customers + vehicles. The full per-person access
// restructure (skus, routes_areas, retiring the duplicate route groups) is a
// later session.

function getInitials(name: string): string {
  return name.split(" ").map((w) => w[0]).join("").toUpperCase().slice(0, 2);
}

export default async function MastersLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const session = await auth();
  if (!session?.user) redirect("/login");

  const roles       = session.user.roles ?? [session.user.role];
  const primaryRole = session.user.role;

  const allPerms = await getAllPermissionsForRoles(roles);
  const navItems = buildNavItems(allPerms, primaryRole, {
    attendanceTestUser: session.user.attendanceTestUser,
    rolloutStage:       session.user.rolloutStage,
    isSuperuser:        isSuperuser(session),
  });

  const seen = new Set<string>();
  const dedupedNavItems = navItems.filter(item => {
    if (seen.has(item.pageKey)) return false;
    seen.add(item.pageKey);
    return true;
  });

  const userName     = session.user.name ?? "User";
  const userInitials = getInitials(userName);

  return (
    <RoleSidebarProvider>
      <RoleLayoutClient
        role={primaryRole as RoleSidebarRole}
        userName={userName}
        userInitials={userInitials}
        navItems={dedupedNavItems}
      >
        {children}
      </RoleLayoutClient>
    </RoleSidebarProvider>
  );
}
