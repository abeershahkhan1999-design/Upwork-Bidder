"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { Briefcase, ListChecks, Search } from "lucide-react";

const LINKS = [
  { href: "/scout", label: "Jobs", hint: "New jobs from your searches", icon: Briefcase },
  { href: "/searches", label: "Searching", hint: "Saved searches Claude runs", icon: Search },
  { href: "/rules", label: "Rules", hint: "How jobs are picked and sorted", icon: ListChecks },
];

export function SideNav({ activeSearches }: { activeSearches: number }) {
  const path = usePathname();
  return (
    <nav className="sidenav" aria-label="Sections">
      {LINKS.map(({ href, label, hint, icon: Icon }) => {
        const active = path === href || path.startsWith(`${href}/`);
        return (
          <Link key={href} href={href} className={`sidenav-link${active ? " sidenav-link--on" : ""}`} aria-current={active ? "page" : undefined}>
            <span className="sidenav-icon">
              <Icon size={17} />
            </span>
            <span className="sidenav-text">
              <span className="sidenav-label">
                {label}
                {href === "/searches" && <span className="sidenav-count">{activeSearches}</span>}
              </span>
              <span className="sidenav-hint">{hint}</span>
            </span>
          </Link>
        );
      })}
    </nav>
  );
}
