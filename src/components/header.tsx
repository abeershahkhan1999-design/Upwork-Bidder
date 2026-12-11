"use client";

import { Power } from "lucide-react";
import { signOut } from "@/app/actions/auth";
import { ROLE_LABELS } from "@/lib/roles";
import type { UserRole } from "@/lib/database.types";

export function Header({
  profile,
}: {
  profile: { full_name: string; initials: string; role: UserRole };
}) {
  return (
    <div style={{ position: "sticky", top: 0, zIndex: 20, padding: "var(--space-4) var(--space-6) var(--space-2)" }}>
      <div
        style={{
          maxWidth: 1240,
          margin: "0 auto",
          display: "flex",
          alignItems: "center",
          gap: "var(--space-4)",
          flexWrap: "wrap",
          padding: "10px 10px 10px var(--space-4)",
          borderRadius: 999,
          background: "var(--color-surface)",
          boxShadow: "var(--shadow-md)",
        }}
      >
        <div style={{ display: "flex", alignItems: "center", gap: 11, marginRight: "var(--space-4)" }}>
          <div
            style={{
              width: 44,
              height: 44,
              borderRadius: 13,
              background: "var(--color-accent)",
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              fontFamily: "var(--font-heading)",
              fontWeight: 700,
              color: "var(--color-on-accent)",
              flexShrink: 0,
            }}
          >
            Q
          </div>
          <div>
            <div style={{ fontFamily: "var(--font-heading)", fontWeight: 700, fontSize: 17, lineHeight: 1, whiteSpace: "nowrap" }}>
              Qualix Solutions
            </div>
            <div style={{ display: "flex", alignItems: "center", gap: 6, marginTop: 3 }}>
              <span style={{ width: 4, height: 4, borderRadius: "50%", background: "var(--color-accent-2)" }} />
              <span
                style={{
                  fontSize: 9,
                  fontWeight: 600,
                  letterSpacing: "0.2em",
                  textTransform: "uppercase",
                  color: "var(--color-neutral-600)",
                }}
              >
                Qualix Scout
              </span>
            </div>
          </div>
        </div>

        <div style={{ display: "flex", alignItems: "center", gap: 10, marginLeft: "auto" }}>
          <div
            style={{
              width: 32,
              height: 32,
              borderRadius: "50%",
              background: "var(--color-accent-300)",
              color: "var(--color-accent-800)",
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              fontSize: 12,
              fontWeight: 700,
              flexShrink: 0,
            }}
          >
            {profile.initials}
          </div>
          <div style={{ lineHeight: 1.2 }}>
            <div style={{ fontSize: 13, fontWeight: 600 }}>{profile.full_name}</div>
            <div style={{ fontSize: 11, color: "var(--color-neutral-600)" }}>{ROLE_LABELS[profile.role]}</div>
          </div>
          <form action={signOut}>
            <button type="submit" className="btn btn-ghost btn-sm" aria-label="Sign out" style={{ padding: 8 }}>
              <Power size={16} strokeWidth={2.75} />
            </button>
          </form>
        </div>
      </div>
    </div>
  );
}
