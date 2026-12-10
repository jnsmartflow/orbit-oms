import type { Metadata, Viewport } from "next";
import { auth } from "@/lib/auth";
import { redirect } from "next/navigation";
import { checkAnyPermission, getAllPermissionsForRoles, buildNavItems } from "@/lib/permissions";
import { RoleSidebarProvider } from "@/components/shared/role-sidebar-provider";
import type { RoleSidebarRole } from "@/components/shared/role-sidebar";
import { PodShell } from "@/components/pod/pod-shell";

export const dynamic = "force-dynamic";

// Pale masthead (#F5F3FF, CLAUDE_UI §59.8) → dark status-bar glyphs. Copied
// from app/ci/page.tsx; themeColor lives on the VIEWPORT export (Next 14).
export const metadata: Metadata = {
  appleWebApp: { capable: true, title: "Orbit", statusBarStyle: "default" },
};

export const viewport: Viewport = {
  themeColor: "#F5F3FF",
};

// /pod — POD Tracker, the phone app (step 3: our own Local / Upcountry trips).
//
// ⚠ NO layout.tsx, for the CI reason: RoleLayoutClient's workflowTabs /
// activeTabKey / onTabChange / hideBar are CLIENT state inside PodShell.
//
// Gate: pod_tracker canView (admin / superuser arms via checkAnyPermission).
// canEdit gates every press, server-side in app/api/pod/*. The page gate stops
// the SCREEN; the API gate stops the DATA. Neither replaces the other.
// middleware.ts keeps /pod private (the "/po" public prefix would match it).

function getInitials(name: string): string {
  return name.split(" ").map((w) => w[0]).join("").toUpperCase().slice(0, 2);
}

export default async function PodPage() {
  const session = await auth();
  if (!session?.user) redirect("/login");

  const roles = session.user.roles ?? [session.user.role];
  const primaryRole = session.user.role;

  if (!(await checkAnyPermission(roles, "pod_tracker", "canView"))) redirect("/unauthorized");
  const canEdit = await checkAnyPermission(roles, "pod_tracker", "canEdit");

  const allPerms = await getAllPermissionsForRoles(roles);
  const navItems = buildNavItems(allPerms, primaryRole, {
    attendanceTestUser: session.user.attendanceTestUser,
    rolloutStage: session.user.rolloutStage,
  });
  const seen = new Set<string>();
  const dedupedNavItems = navItems.filter((item) => {
    if (seen.has(item.pageKey)) return false;
    seen.add(item.pageKey);
    return true;
  });

  const userName = session.user.name ?? "User";

  return (
    <RoleSidebarProvider>
      <PodShell
        role={primaryRole as RoleSidebarRole}
        userName={userName}
        userInitials={getInitials(userName)}
        navItems={dedupedNavItems}
        canEdit={canEdit}
      />
    </RoleSidebarProvider>
  );
}
