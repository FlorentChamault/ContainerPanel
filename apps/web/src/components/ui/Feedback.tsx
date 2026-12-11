import type { ReactNode } from "react";

export function Loading({ label = "Chargement…" }: { label?: string }) {
  return <p className="text-[13px] text-slate-400">{label}</p>;
}

export function EmptyState({ children }: { children: ReactNode }) {
  return <p className="px-3.5 py-6 text-center text-[13px] text-slate-400">{children}</p>;
}

/** Message d'erreur. `pre` conserve les retours à la ligne (erreurs de validation Caddy/compose). */
export function ErrorText({ children, pre = false }: { children: ReactNode; pre?: boolean }) {
  if (pre) {
    return (
      <pre className="whitespace-pre-wrap rounded-md border border-crit/35 bg-crit/10 p-2.5 font-mono text-xs text-crit">
        {children}
      </pre>
    );
  }
  return <p className="text-[13px] text-crit">{children}</p>;
}

/** Bloc de code / sortie de commande (fond slate-950, mono). */
export function CodeBlock({ children, className = "" }: { children: ReactNode; className?: string }) {
  return (
    <pre
      className={`whitespace-pre-wrap break-words rounded-md border border-slate-800 bg-slate-950 p-3 font-mono text-xs leading-relaxed text-slate-300 ${className}`}
    >
      {children}
    </pre>
  );
}
