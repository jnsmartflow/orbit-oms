import { redirect } from "next/navigation";
import { auth } from "@/lib/auth";
import { getLandingPath, NO_PAGES_PATH } from "@/lib/permissions";
import { SignOutButton } from "@/components/shared/sign-out-button";

export const dynamic = "force-dynamic";

// Where login sends someone no page opens for (lib/permissions.ts resolveLanding).
// Reloading after the admin adds a tick moves them on by itself.
export default async function NoPagesPage() {
  const session = await auth();
  if (!session?.user) redirect("/login");

  const landing = await getLandingPath(session);
  if (landing !== NO_PAGES_PATH) redirect(landing);

  return (
    <main className="flex min-h-screen items-center justify-center bg-ink-25 px-4">
      <div className="w-full max-w-sm rounded-xl border border-ink-100 bg-white p-6 text-center">
        <h1 className="text-[20px] font-bold tracking-[-0.02em] text-ink-900">
          No pages assigned yet
        </h1>
        <p className="mt-2 text-[13px] leading-relaxed text-ink-500">
          Your account is set up, but no pages have been given to you. Ask the admin to tick
          your pages, then reload.
        </p>
        {session.user.name && (
          <p className="mt-3 text-[12px] text-ink-400">
            Signed in as <span className="font-semibold text-ink-600">{session.user.name}</span>
          </p>
        )}
        <div className="mt-5 flex items-center justify-center gap-3">
          {/* A plain GET form: a full page load with no client JS. */}
          <form action={NO_PAGES_PATH} method="get">
            <button
              type="submit"
              className="inline-flex h-8 items-center rounded-lg bg-brand-600 px-4 text-sm font-semibold text-white hover:bg-brand-700"
            >
              Reload
            </button>
          </form>
          <SignOutButton />
        </div>
      </div>
    </main>
  );
}
