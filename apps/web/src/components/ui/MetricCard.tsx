import type { ReactNode } from "react";
import { SEVERITY } from "../../lib/chartColors";
import LineChart from "../LineChart";
import { Panel } from "./Panel";
import { StatusDot } from "./Status";

// Mêmes seuils que l'ancien Gauge.tsx : > 70 % attention, > 90 % critique.
export function severity(pct: number): "accent" | "warn" | "crit" {
  return pct > 90 ? "crit" : pct > 70 ? "warn" : "accent";
}

const TEXT = { accent: "text-accent", warn: "text-warn", crit: "text-crit" } as const;
const BG = { accent: "bg-accent", warn: "bg-warn", crit: "bg-crit" } as const;
const LABEL = { accent: "normal", warn: "élevé", crit: "critique" } as const;

const SEGMENTS = 20;

/** Carte de métrique instantanée : grand chiffre, barre à 20 segments, détail, mini-sparkline. */
export function MetricCard({
  label,
  value,
  detail,
  spark,
}: {
  label: string;
  value: number;
  detail: ReactNode;
  spark?: { x: number; y: number }[];
}) {
  const pct = Math.min(100, Math.max(0, value));
  const sev = severity(pct);
  const lit = Math.round((pct / 100) * SEGMENTS);

  return (
    <Panel className="p-3.5">
      <div className="flex items-center justify-between">
        <span className="text-2xs uppercase tracking-wider text-slate-400">{label}</span>
        <StatusDot tone={sev === "accent" ? "ok" : sev}>{LABEL[sev]}</StatusDot>
      </div>
      <div className={`mt-1 font-mono text-[28px] font-medium leading-tight tracking-tight ${TEXT[sev]}`}>
        {pct.toFixed(0)}
        <span className="ml-0.5 text-sm text-slate-400">%</span>
      </div>
      <div className="my-2.5 grid grid-cols-[repeat(20,minmax(0,1fr))] gap-0.5" aria-hidden>
        {Array.from({ length: SEGMENTS }, (_, i) => (
          <i key={i} className={`h-1.5 rounded-[1px] ${i < lit ? BG[sev] : "bg-slate-800"}`} />
        ))}
      </div>
      <div className="font-mono text-[11px] text-slate-400">{detail}</div>
      {spark && spark.length > 1 && (
        <div className="mt-2.5">
          <LineChart points={spark} height={32} color={SEVERITY[sev]} axis={false} maxY={100} />
        </div>
      )}
    </Panel>
  );
}

/** Panneau de graphe : titre à gauche, valeur courante à droite, graphe dessous. */
export function ChartPanel({ title, value, children }: { title: ReactNode; value?: ReactNode; children: ReactNode }) {
  return (
    <Panel className="p-3.5">
      <div className="mb-2 flex items-baseline justify-between gap-3">
        <span className="text-2xs uppercase tracking-wider text-slate-400">{title}</span>
        {value && <span className="font-mono text-xs">{value}</span>}
      </div>
      {children}
    </Panel>
  );
}
