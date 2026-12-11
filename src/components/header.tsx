import { LogOut } from "lucide-react";
import { signOut } from "@/app/actions/auth";
import { ROLE_LABELS } from "@/lib/roles";
import type { UserRole } from "@/lib/database.types";

export function Header({
  profile,
}: {
  profile: { full_name: string; initials: string; role: UserRole };
}) {
  return (
    <header className="topbar">
      <div className="topbar-inner">
        <a href="/scout" style={{ display: "flex", alignItems: "center", gap: 10, textDecoration: "none" }}>
          <div className="logo-mark">Q</div>
          <div style={{ lineHeight: 1.15 }}>
            <div style={{ fontFamily: "var(--font-heading)", fontWeight: 700, fontSize: 16, letterSpacing: "-0.02em" }}>
              Qualix Scout
            </div>
            <div style={{ fontSize: 12, color: "var(--color-neutral-500)" }}>Qualix Solutions</div>
          </div>
        </a>

        <div style={{ display: "flex", alignItems: "center", gap: 12, marginLeft: "auto" }}>
          <div className="avatar">{profile.initials}</div>
          <div style={{ lineHeight: 1.25 }}>
            <div style={{ fontSize: 14, fontWeight: 600 }}>{profile.full_name}</div>
            <div style={{ fontSize: 12, color: "var(--color-neutral-500)" }}>{ROLE_LABELS[profile.role]}</div>
          </div>
          <form action={signOut}>
            <button type="submit" className="btn btn-ghost icon-btn" aria-label="Sign out" title="Sign out">
              <LogOut size={16} />
            </button>
          </form>
        </div>
      </div>
    </header>
  );
}
