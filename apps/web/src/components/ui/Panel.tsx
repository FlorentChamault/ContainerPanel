import type { ReactNode } from "react";

/** Carte de base : fond slate-900, bordure slate-800, coins 6 px. */
export function Panel({
  children,
  className = "",
  tone = "default",
}: {
  children: ReactNode;
  className?: string;
  /** "danger" : bordure rouge atténuée (zone de suppression). */
  tone?: "default" | "danger";
}) {
  const border = tone === "danger" ? "border-crit/35" : "border-slate-800";
  return <div className={`rounded-md border ${border} bg-slate-900 ${className}`}>{children}</div>;
}

/** En-tête de panneau : titre de section à gauche, actions à droite, bordure basse. */
export function PanelHeader({
  title,
  description,
  actions,
  className = "",
}: {
  title: ReactNode;
  description?: ReactNode;
  actions?: ReactNode;
  className?: string;
}) {
  return (
    <div className={`flex flex-wrap items-center justify-between gap-3 border-b border-slate-800 px-3.5 py-2.5 ${className}`}>
      <div className="min-w-0">
        <SectionLabel>{title}</SectionLabel>
        {description && <p className="mt-1 text-xs text-slate-400">{description}</p>}
      </div>
      {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
    </div>
  );
}

/** Petit titre en capitales espacées (utilisé dans les en-têtes de panneau et de section). */
export function SectionLabel({ children, className = "" }: { children: ReactNode; className?: string }) {
  return <h2 className={`text-[11px] font-medium uppercase tracking-widest text-slate-400 ${className}`}>{children}</h2>;
}

/** Titre de section posé sur le fond de page, avec sous-titre et actions optionnels. */
export function SectionTitle({
  children,
  hint,
  actions,
}: {
  children: ReactNode;
  hint?: ReactNode;
  actions?: ReactNode;
}) {
  return (
    <div className="mb-2.5 flex flex-wrap items-center justify-between gap-3">
      <SectionLabel>
        {children}
        {hint && <span className="ml-1.5 normal-case tracking-normal text-slate-500">· {hint}</span>}
      </SectionLabel>
      {actions && <div className="flex items-center gap-2">{actions}</div>}
    </div>
  );
}

/** En-tête de page : titre 17 px + zone d'actions. */
export function PageHeader({ title, meta, actions }: { title: ReactNode; meta?: ReactNode; actions?: ReactNode }) {
  return (
    <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
      <h1 className="text-[17px] font-semibold">{title}</h1>
      {(meta || actions) && (
        <div className="flex items-center gap-3">
          {meta && <span className="font-mono text-[11px] text-slate-500">{meta}</span>}
          {actions}
        </div>
      )}
    </div>
  );
}
