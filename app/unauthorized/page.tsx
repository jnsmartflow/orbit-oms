import Link from "next/link";
import { auth } from "@/lib/auth";
import { getLandingPath } from "@/lib/permissions";
import { SignOutButton } from "@/components/shared/sign-out-button";

export const dynamic = 'force-dynamic';

export default async function UnauthorizedPage() {
  const session = await auth();
  const role = session?.user?.role;
  const homeHref = role ? await getLandingPath(session) : "/login";
  const homeLinkLabel = role ? "Go to my dashboard" : "Back to login";

  return (
    <main className="flex min-h-screen flex-col items-center justify-center gap-4 text-center px-4">
      <div className="space-y-2">
        <h1 className="text-2xl font-bold text-gray-900">Access Denied</h1>
        <p className="text-gray-500 max-w-sm">
          You do not have permission to view this page.
        </p>
        {role && (
          <p className="text-sm text-gray-400">
            Signed in as <span className="font-medium capitalize text-gray-600">{role.replace("_", " ")}</span>
          </p>
        )}
      </div>
      <div className="flex flex-wrap items-center justify-center gap-3">
        <Link
          href={homeHref}
          className="inline-flex items-center rounded-md border border-gray-200 bg-white px-4 py-2 text-sm font-medium text-gray-900 shadow-sm hover:bg-gray-50"
        >
          {homeLinkLabel}
        </Link>
        {role && <SignOutButton />}
      </div>
    </main>
  );
}
