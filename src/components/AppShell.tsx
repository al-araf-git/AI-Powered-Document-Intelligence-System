"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useEffect, useState, type ReactNode } from "react";
import { api } from "@/lib/client";
import { cx } from "./ui";

type User = { id: string; name: string; email: string; role: string };

const NAV = [
  { href: "/dashboard", label: "Dashboard" },
  { href: "/upload", label: "Upload" },
  { href: "/documents", label: "Documents" },
  { href: "/review", label: "Review queue" },
  { href: "/compare", label: "Cross-check" },
];

export function Logo({ light = false }: { light?: boolean }) {
  return (
    <span className="flex items-center gap-2.5">
      <span className="relative flex h-9 w-9 items-center justify-center rounded-lg bg-navy-800 text-white shadow-sm">
        <svg viewBox="0 0 24 24" className="h-5 w-5" fill="none" stroke="currentColor" strokeWidth="1.8">
          <path d="M7 3h7l5 5v13H7z" strokeLinejoin="round" />
          <path d="M14 3v5h5M10 13h6M10 17h4" strokeLinecap="round" />
        </svg>
        <span className="absolute -right-1 -bottom-1 h-3 w-3 rounded-full border-2 border-white bg-accent" />
      </span>
      <span className={cx("text-lg leading-none font-extrabold tracking-tight", light ? "text-white" : "text-navy-900")}>
        Doc<span className="text-accent">Intel</span>
      </span>
    </span>
  );
}

export function AppShell({ children }: { children: ReactNode }) {
  const pathname = usePathname();
  const router = useRouter();
  const [user, setUser] = useState<User | null>(null);
  const [mode, setMode] = useState<string>("");
  const [open, setOpen] = useState(false);

  useEffect(() => {
    api<{ user: User }>("/api/auth/me").then((r) => setUser(r.user)).catch(() => {});
    api<{ extractor: string }>("/api/stats").then((r) => setMode(r.extractor)).catch(() => {});
  }, []);

  async function logout() {
    await api("/api/auth/logout", { method: "POST" }).catch(() => {});
    router.replace("/login");
    router.refresh();
  }

  return (
    <div className="min-h-screen">
      <div className="bg-navy-950 text-[12px] text-slate-300">
        <div className="mx-auto flex max-w-7xl items-center justify-between px-4 py-1.5 sm:px-6">
          <span>Accounts payable · Document processing</span>
          {mode && (
            <span className="flex items-center gap-1.5">
              <span className={cx("h-1.5 w-1.5 rounded-full", mode === "llm" ? "bg-leaf" : "bg-accent")} />
              Extraction: {mode === "llm" ? "AI model" : "rule based"}
            </span>
          )}
        </div>
      </div>

      <header className="sticky top-0 z-30 border-b border-slate-200 bg-white/95 backdrop-blur">
        <div className="mx-auto flex h-16 max-w-7xl items-center gap-6 px-4 sm:px-6">
          <Link href="/dashboard">
            <Logo />
          </Link>

          <nav className="hidden flex-1 items-center gap-1 rounded-full border border-slate-200 bg-slate-50 p-1 lg:flex">
            {NAV.map((n) => {
              const active = pathname === n.href || pathname.startsWith(`${n.href}/`);
              return (
                <Link
                  key={n.href}
                  href={n.href}
                  className={cx(
                    "rounded-full px-3.5 py-1.5 text-sm font-medium whitespace-nowrap transition",
                    active ? "bg-navy-800 text-white shadow-sm" : "text-slate-600 hover:text-navy-900",
                  )}
                >
                  {n.label}
                </Link>
              );
            })}
          </nav>

          <div className="ml-auto flex items-center gap-3">
            {user && (
              <div className="hidden text-right sm:block">
                <p className="text-sm leading-tight font-semibold text-navy-900">{user.name}</p>
                <p className="text-xs text-slate-500 capitalize">{user.role}</p>
              </div>
            )}
            <button
              onClick={logout}
              className="hidden rounded-full border border-slate-200 px-3.5 py-1.5 text-sm font-medium whitespace-nowrap text-slate-600 hover:border-slate-300 hover:text-navy-900 sm:block"
            >
              Sign out
            </button>
            <button className="rounded-lg p-2 text-navy-900 lg:hidden" onClick={() => setOpen((o) => !o)} aria-label="Menu">
              <svg viewBox="0 0 24 24" className="h-6 w-6" fill="none" stroke="currentColor" strokeWidth="2">
                <path d="M4 7h16M4 12h16M4 17h16" strokeLinecap="round" />
              </svg>
            </button>
          </div>
        </div>

        {open && (
          <nav className="border-t border-slate-100 px-4 pb-3 lg:hidden">
            {NAV.map((n) => (
              <Link
                key={n.href}
                href={n.href}
                onClick={() => setOpen(false)}
                className={cx(
                  "block rounded-lg px-3 py-2 text-sm font-medium",
                  pathname.startsWith(n.href) ? "bg-navy-50 text-navy-900" : "text-slate-600",
                )}
              >
                {n.label}
              </Link>
            ))}
            <button onClick={logout} className="mt-1 block w-full rounded-lg px-3 py-2 text-left text-sm text-slate-600">
              Sign out
            </button>
          </nav>
        )}
      </header>

      <main className="mx-auto max-w-7xl px-4 py-8 sm:px-6">{children}</main>

      <footer className="border-t border-slate-200 bg-white">
        <div className="mx-auto flex max-w-7xl flex-col gap-1 px-4 py-5 text-xs text-slate-500 sm:flex-row sm:justify-between sm:px-6">
          <span>DocIntel — invoice extraction &amp; validation</span>
          <span>Uploaded files are stored privately on this server.</span>
        </div>
      </footer>
    </div>
  );
}
