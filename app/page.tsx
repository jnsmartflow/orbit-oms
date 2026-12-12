import { auth } from "@/lib/auth";
import { redirect } from "next/navigation";
import { getLandingPath } from "@/lib/permissions";

export const dynamic = 'force-dynamic';

export default async function Home() {
  const session = await auth();

  if (session?.user?.role) {
    redirect(await getLandingPath(session));
  }

  redirect("/login");
}
