import type { ReactNode } from "react";

export type StatusTone = "ok" | "warn" | "crit" | "neutral";

const DOT: Record<StatusTone, string> = {
  ok: "bg-ok ring-[3px] ring-ok/15",
  warn: "bg-warn",
  crit: "bg-crit",
  neutral: "bg-slate-500",
};

const TEXT: Record<StatusTone, string> = {
  ok: "text-ok",
  warn: "text-warn",
  crit: "text-crit",
  neutral: "text-slate-400",
};

/** Point d'état + libellé mono. Le libellé est obligatoire : la couleur seule ne porte jamais l'information. */
export function StatusDot({ tone, children, pulse = false }: { tone: StatusTone; children?: ReactNode; pulse?: boolean }) {
  return (
    <span className={`inline-flex items-center gap-1.5 font-mono text-[11.5px] ${TEXT[tone]}`}>
      <i className={`h-[7px] w-[7px] shrink-0 rounded-full ${DOT[tone]} ${pulse ? "animate-pulse" : ""}`} />
      {children}
    </span>
  );
}

/** Badge mono bordé (regroupement, type…). */
export function Tag({ children, className = "" }: { children: ReactNode; className?: string }) {
  return (
    <span
      className={`inline-flex items-center rounded border border-slate-700 px-1.5 py-px align-middle font-mono text-2xs font-normal text-slate-400 ${className}`}
    >
      {children}
    </span>
  );
}

/** Statut d'un service Docker (`running` / `exited` / `not_created`), affiné par son healthcheck s'il en a un. */
export function serviceStatusTone(status: string, health: string | null = null): StatusTone {
  if (status === "running") return health === "unhealthy" ? "crit" : health === "starting" ? "warn" : "ok";
  if (status === "exited") return "crit";
  return "neutral";
}

export function serviceStatusLabel(status: string, health: string | null = null): string {
  if (status === "running" && health) return health;
  return status === "not_created" ? "non créé" : status;
}

/** Tonalité d'un compteur « N / M running » : tout tourne → ok, partiel ou un service unhealthy → warn, rien → crit, aucun service → neutre. */
export function runningTone(running: number, total: number, unhealthy = 0): StatusTone {
  if (total === 0) return "neutral";
  if (unhealthy > 0) return "warn";
  if (running === total) return "ok";
  return running > 0 ? "warn" : "crit";
}
