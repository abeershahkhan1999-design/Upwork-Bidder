import { LoginForm } from "./login-form";
import { Logo } from "@/components/logo";

export default async function LoginPage({
  searchParams,
}: {
  searchParams: Promise<{ error?: string }>;
}) {
  const { error } = await searchParams;
  const notOnTeam = error === "not-on-team";
  const linkExpired = error === "link-expired";

  return (
    <div
      style={{
        position: "relative",
        minHeight: "100vh",
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        padding: "var(--space-8) var(--space-6)",
      }}
    >
      <div className="rise" style={{ width: "min(420px, 100%)" }}>
        <div style={{ marginBottom: "var(--space-8)" }}>
          <Logo size={32} />
        </div>

        <h1 style={{ fontSize: 34, lineHeight: 1.1, marginBottom: "var(--space-2)" }}>
          Sign in
        </h1>
        <p style={{ margin: "0 0 var(--space-6)", color: "var(--color-neutral-600)" }}>
          Enter your Qualix email — we&apos;ll send a link that signs you in. No passwords.
        </p>

        {linkExpired && (
          <p style={{ color: "var(--color-accent-2-600)", fontSize: 13, margin: "0 0 var(--space-3)" }}>
            That link expired. Request a new one below.
          </p>
        )}
        <LoginForm notOnTeam={notOnTeam} />
      </div>
    </div>
  );
}
