import { requireProfile } from "@/lib/auth";
import { createClient } from "@/lib/supabase/server";
import { Header } from "@/components/header";
import { SideNav } from "@/components/sidenav";

export default async function AppLayout({ children }: { children: React.ReactNode }) {
  const profile = await requireProfile();
  const supabase = await createClient();
  const { count } = await supabase
    .from("scout_searches")
    .select("id", { count: "exact", head: true })
    .eq("active", true);

  return (
    <div style={{ minHeight: "100vh" }}>
      <Header profile={profile} />
      <div className="shell">
        <SideNav activeSearches={count ?? 0} />
        <main className="page">
          <div className="feed-glow" aria-hidden />
          {children}
        </main>
      </div>
    </div>
  );
}
