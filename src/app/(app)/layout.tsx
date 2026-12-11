import { requireProfile } from "@/lib/auth";
import { Header } from "@/components/header";

export default async function AppLayout({ children }: { children: React.ReactNode }) {
  const profile = await requireProfile();

  return (
    <div style={{ minHeight: "100vh" }}>
      <Header profile={profile} />
      <main className="page">
        <div className="feed-glow" aria-hidden />
        {children}
      </main>
    </div>
  );
}
