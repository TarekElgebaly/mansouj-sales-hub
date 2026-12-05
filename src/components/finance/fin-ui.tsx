// Small shared building blocks for the finance screens: calm, roomy, mobile-first.
import type { ReactNode } from "react";
import { cn } from "@/lib/utils";
import { egp } from "@/lib/format";

export function Stat({
  label,
  value,
  hint,
  tone,
  big,
  money = true,
  onClick,
}: {
  label: string;
  value: number | string | null | undefined;
  hint?: ReactNode;
  tone?: "default" | "good" | "warn" | "bad" | "muted";
  big?: boolean;
  money?: boolean;
  onClick?: () => void;
}) {
  const shown = value == null || value === "" ? "—" : money ? egp(Number(value)) : String(value);
  return (
    <div
      onClick={onClick}
      className={cn(
        "rounded-xl border bg-card p-4",
        onClick && "cursor-pointer hover:bg-muted/40 transition-colors",
        big && "col-span-2",
      )}
    >
      <div className="text-xs text-muted-foreground">{label}</div>
      <div
        className={cn(
          "mt-1 font-semibold tabular-nums tracking-tight",
          big ? "text-3xl" : "text-xl",
          tone === "good" && "text-emerald-600",
          tone === "warn" && "text-amber-600",
          tone === "bad" && "text-destructive",
          tone === "muted" && "text-muted-foreground",
        )}
      >
        {shown}
      </div>
      {hint ? <div className="mt-1 text-xs text-muted-foreground">{hint}</div> : null}
    </div>
  );
}

export function Section({
  title,
  subtitle,
  action,
  children,
}: {
  title: string;
  subtitle?: ReactNode;
  action?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section className="space-y-3">
      <div className="flex flex-wrap items-end justify-between gap-2">
        <div>
          <h3 className="text-base font-semibold">{title}</h3>
          {subtitle ? <p className="text-xs text-muted-foreground">{subtitle}</p> : null}
        </div>
        {action}
      </div>
      {children}
    </section>
  );
}

export function Note({ children }: { children: ReactNode }) {
  return (
    <details className="rounded-lg border border-dashed px-3 py-2 text-xs text-muted-foreground">
      <summary className="cursor-pointer select-none">إزاي بنحسب؟ · How it's calculated</summary>
      <div className="mt-2 space-y-1 leading-relaxed">{children}</div>
    </details>
  );
}

export function Chip({
  children,
  tone = "default",
}: {
  children: ReactNode;
  tone?: "default" | "warn" | "bad" | "good";
}) {
  return (
    <span
      className={cn(
        "inline-flex items-center gap-1 rounded-full border px-3 py-1 text-xs",
        tone === "warn" &&
          "border-amber-300 bg-amber-50 text-amber-800 dark:bg-amber-950 dark:text-amber-200",
        tone === "bad" && "border-destructive/40 bg-destructive/10 text-destructive",
        tone === "good" &&
          "border-emerald-300 bg-emerald-50 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-200",
      )}
    >
      {children}
    </span>
  );
}

export function Empty({ children }: { children: ReactNode }) {
  return (
    <div className="rounded-lg border border-dashed p-6 text-center text-sm text-muted-foreground">
      {children}
    </div>
  );
}
