import Link from "next/link";
import type { ComponentProps, ReactNode } from "react";

export function cx(...c: (string | false | null | undefined)[]) {
  return c.filter(Boolean).join(" ");
}

type ButtonProps = ComponentProps<"button"> & { variant?: "primary" | "secondary" | "ghost" | "danger"; size?: "sm" | "md" };

const variants = {
  primary: "bg-accent text-white hover:bg-accent-600 shadow-sm shadow-accent/20",
  secondary: "border border-navy-800 text-navy-800 hover:bg-navy-50",
  ghost: "text-slate-600 hover:bg-slate-100",
  danger: "border border-red-200 text-red-700 hover:bg-red-50",
};

export function Button({ variant = "primary", size = "md", className, ...props }: ButtonProps) {
  return (
    <button
      {...props}
      className={cx(
        "inline-flex items-center justify-center gap-2 rounded-full font-semibold transition disabled:cursor-not-allowed disabled:opacity-50",
        size === "sm" ? "px-3.5 py-1.5 text-xs" : "px-5 py-2.5 text-sm",
        variants[variant],
        className,
      )}
    />
  );
}

export function ButtonLink({
  href,
  variant = "primary",
  children,
  className,
}: {
  href: string;
  variant?: keyof typeof variants;
  children: ReactNode;
  className?: string;
}) {
  return (
    <Link
      href={href}
      className={cx(
        "inline-flex items-center justify-center gap-2 rounded-full px-5 py-2.5 text-sm font-semibold transition",
        variants[variant],
        className,
      )}
    >
      {children}
    </Link>
  );
}

const STATUS: Record<string, { label: string; cls: string }> = {
  queued: { label: "Queued", cls: "bg-slate-100 text-slate-600 ring-slate-200" },
  processing: { label: "Processing", cls: "bg-navy-50 text-navy-700 ring-navy-100" },
  processed: { label: "Processed", cls: "bg-leaf-50 text-leaf ring-green-200" },
  valid: { label: "Valid", cls: "bg-leaf-50 text-leaf ring-green-200" },
  reviewed: { label: "Reviewed", cls: "bg-leaf-50 text-leaf ring-green-200" },
  needs_review: { label: "Needs review", cls: "bg-amber-50 text-amber-700 ring-amber-200" },
  failed: { label: "Failed", cls: "bg-red-50 text-red-700 ring-red-200" },
  error: { label: "Error", cls: "bg-red-50 text-red-700 ring-red-200" },
  warning: { label: "Warning", cls: "bg-amber-50 text-amber-700 ring-amber-200" },
};

export function StatusBadge({ status, className }: { status: string; className?: string }) {
  const s = STATUS[status] ?? { label: status, cls: "bg-slate-100 text-slate-600 ring-slate-200" };
  return (
    <span className={cx("inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-xs font-semibold ring-1 ring-inset", s.cls, className)}>
      {status === "processing" && <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-navy-700" />}
      {s.label}
    </span>
  );
}

export function Pill({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <span className={cx("inline-flex items-center rounded-full bg-slate-100 px-2.5 py-0.5 text-xs font-medium text-slate-600", className)}>
      {children}
    </span>
  );
}

export function Progress({ value, tone = "navy" }: { value: number; tone?: "navy" | "accent" | "leaf" }) {
  const color = tone === "accent" ? "bg-accent" : tone === "leaf" ? "bg-leaf" : "bg-navy-700";
  return (
    <div className="h-1.5 w-full overflow-hidden rounded-full bg-slate-100">
      <div className={cx("h-full rounded-full transition-all duration-500", color)} style={{ width: `${Math.max(0, Math.min(100, value))}%` }} />
    </div>
  );
}

export function PageHeader({
  eyebrow,
  title,
  description,
  actions,
}: {
  eyebrow?: string;
  title: string;
  description?: ReactNode;
  actions?: ReactNode;
}) {
  return (
    <div className="mb-6 flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
      <div>
        {eyebrow && <p className="mb-1 text-xs font-bold tracking-[0.14em] text-accent uppercase">{eyebrow}</p>}
        <h1 className="text-2xl font-bold tracking-tight text-navy-900">{title}</h1>
        {description && <p className="mt-1 max-w-2xl text-sm text-slate-500">{description}</p>}
      </div>
      {actions && <div className="flex flex-wrap gap-2">{actions}</div>}
    </div>
  );
}

export function Card({ title, actions, children, className, bodyClass }: {
  title?: ReactNode;
  actions?: ReactNode;
  children: ReactNode;
  className?: string;
  bodyClass?: string;
}) {
  return (
    <section className={cx("card", className)}>
      {(title || actions) && (
        <header className="flex items-center justify-between gap-3 border-b border-slate-100 px-5 py-3.5">
          <h2 className="text-sm font-bold text-navy-900">{title}</h2>
          {actions}
        </header>
      )}
      <div className={bodyClass ?? "p-5"}>{children}</div>
    </section>
  );
}

export function Empty({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <div className="px-6 py-12 text-center">
      <p className="font-semibold text-navy-900">{title}</p>
      {children && <div className="mt-1 text-sm text-slate-500">{children}</div>}
    </div>
  );
}

export function Alert({ tone = "error", children }: { tone?: "error" | "info" | "success"; children: ReactNode }) {
  const cls =
    tone === "error"
      ? "border-red-200 bg-red-50 text-red-800"
      : tone === "success"
        ? "border-green-200 bg-leaf-50 text-green-800"
        : "border-navy-100 bg-navy-50 text-navy-800";
  return <div className={cx("rounded-lg border px-4 py-3 text-sm", cls)}>{children}</div>;
}

export function Spinner({ className }: { className?: string }) {
  return (
    <span
      className={cx("inline-block h-4 w-4 animate-spin rounded-full border-2 border-current border-r-transparent", className)}
      aria-label="Loading"
    />
  );
}

export function KindIcon({ kind }: { kind: string }) {
  const map: Record<string, [string, string]> = {
    pdf: ["PDF", "bg-red-50 text-red-600"],
    image: ["IMG", "bg-sky-50 text-sky-700"],
    spreadsheet: ["XLS", "bg-leaf-50 text-leaf"],
    csv: ["CSV", "bg-emerald-50 text-emerald-700"],
  };
  const [label, cls] = map[kind] ?? ["FILE", "bg-slate-100 text-slate-600"];
  return <span className={cx("inline-flex h-8 w-10 shrink-0 items-center justify-center rounded-md text-[10px] font-bold", cls)}>{label}</span>;
}

export function DuplicateBadge({ exactCopy = false, count = 0 }: { exactCopy?: boolean; count?: number }) {
  if (!exactCopy && !count) return null;
  const label = exactCopy ? "Duplicate file" : count > 1 ? `${count} duplicates` : "Duplicate";
  return (
    <span className="inline-flex items-center gap-1 rounded-full bg-red-600 px-2.5 py-0.5 text-xs font-semibold text-white">
      <svg viewBox="0 0 20 20" className="h-3 w-3" fill="currentColor" aria-hidden>
        <path d="M7 3h8a2 2 0 0 1 2 2v8h-2V5H7zM3 7a2 2 0 0 1 2-2h7a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z" />
      </svg>
      {label}
    </span>
  );
}
