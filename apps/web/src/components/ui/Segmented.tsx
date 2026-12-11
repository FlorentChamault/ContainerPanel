/** Sélecteur compact (plages 1h/6h/24h, filtres, choix d'un service). */
export function Segmented<T extends string>({
  options,
  value,
  onChange,
  mono = true,
  ariaLabel,
}: {
  options: readonly T[] | { value: T; label: string }[];
  value: T;
  onChange: (value: T) => void;
  mono?: boolean;
  ariaLabel?: string;
}) {
  const items = (options as (T | { value: T; label: string })[]).map((o) =>
    typeof o === "string" ? { value: o, label: o } : o,
  );
  return (
    <div role="group" aria-label={ariaLabel} className="inline-flex flex-wrap gap-0.5 rounded-md border border-slate-800 bg-slate-900 p-0.5">
      {items.map((o) => {
        const active = o.value === value;
        return (
          <button
            key={o.value}
            type="button"
            aria-pressed={active}
            onClick={() => onChange(o.value)}
            className={`rounded px-2.5 py-0.5 ${mono ? "font-mono text-[11px]" : "text-xs"} ${
              active ? "bg-row-hover text-slate-100 shadow-[inset_0_0_0_1px_theme(colors.slate.700)]" : "text-slate-400 hover:text-slate-200"
            }`}
          >
            {o.label}
          </button>
        );
      })}
    </div>
  );
}

/** Onglets soulignés (page projet). */
export function Tabs<T extends string>({
  tabs,
  value,
  onChange,
}: {
  tabs: { id: T; label: string }[];
  value: T;
  onChange: (id: T) => void;
}) {
  return (
    <div role="tablist" className="flex gap-5 border-b border-slate-800">
      {tabs.map((t) => {
        const active = t.id === value;
        return (
          <button
            key={t.id}
            role="tab"
            type="button"
            aria-selected={active}
            onClick={() => onChange(t.id)}
            className={`-mb-px border-b-2 py-2.5 text-[13px] ${
              active ? "border-accent text-slate-100" : "border-transparent text-slate-400 hover:text-slate-200"
            }`}
          >
            {t.label}
          </button>
        );
      })}
    </div>
  );
}
