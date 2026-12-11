import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useNavigate } from "react-router-dom";
import { CornerDownLeft, FolderGit2, LayoutGrid, Layers, Plus, Search, type LucideIcon } from "lucide-react";
import { orderedProjects, useProjects } from "../hooks/useProjects";
import { extractCaddyDomains } from "../lib/caddyDomains";
import { ADMIN_SECTIONS } from "../lib/navigation";

interface PaletteItem {
  id: string;
  group: "Projets" | "Pages" | "Admin Area";
  label: string;
  /** Texte secondaire mono (slug, domaines). */
  detail?: string;
  icon: LucideIcon;
  to: string;
  /** Texte normalisé sur lequel porte la recherche. */
  haystack: string;
}

const MAX_RESULTS = 30;

/** Minuscules, sans accents : « évènements » trouve « evenements ». */
function normalize(text: string): string {
  return text.normalize("NFD").replace(/\p{Diacritic}/gu, "").toLowerCase();
}

export const isMac = typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform);
export const PALETTE_SHORTCUT = isMac ? "⌘K" : "Ctrl K";

/**
 * Raccourci global ⌘K / Ctrl+K : ouvre ou ferme la palette.
 */
export function usePaletteShortcut(toggle: () => void) {
  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (e.key.toLowerCase() === "k" && (e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey) {
        e.preventDefault();
        toggle();
      }
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [toggle]);
}

/**
 * Palette de navigation : recherche côté client sur les projets (nom, slug, domaines) et les
 * pages / sections Admin. Flèches pour se déplacer, Entrée pour ouvrir, Échap pour fermer.
 */
export default function CommandPalette({ open, onClose }: { open: boolean; onClose: () => void }) {
  const navigate = useNavigate();
  const { projects } = useProjects();
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLUListElement>(null);
  const returnFocusRef = useRef<HTMLElement | null>(null);

  const items = useMemo<PaletteItem[]>(() => {
    const byId = new Map(projects.map((p) => [p.id, p]));
    const projectItems: PaletteItem[] = orderedProjects(projects).map(({ project: p }) => {
      const parent = p.parentId ? byId.get(p.parentId) : undefined;
      const domains = [...new Set(extractCaddyDomains(p.caddyConfig))];
      const label = parent ? `${parent.name} / ${p.name}` : p.name;
      return {
        id: `project:${p.id}`,
        group: "Projets",
        label,
        // Le slug n'apporte rien quand il est identique au nom affiché.
        detail: [...(p.slug !== p.name ? [p.slug] : []), ...domains].join(" · ") || undefined,
        icon: FolderGit2,
        to: `/projects/${p.id}`,
        haystack: normalize([label, p.slug, ...domains].join(" ")),
      };
    });
    const pages: PaletteItem[] = [
      { id: "page:dashboard", group: "Pages", label: "Dashboard", icon: LayoutGrid, to: "/", haystack: "dashboard tableau de bord" },
      { id: "page:projects", group: "Pages", label: "Projets", icon: Layers, to: "/projects", haystack: "projets projects" },
      {
        id: "page:new-project",
        group: "Pages",
        label: "Nouveau projet",
        icon: Plus,
        to: "/projects/new",
        haystack: "nouveau projet creer new project",
      },
    ];
    const admin: PaletteItem[] = ADMIN_SECTIONS.map((s) => ({
      id: `admin:${s.to}`,
      group: "Admin Area",
      label: s.label,
      icon: s.icon,
      to: s.to,
      haystack: normalize(`${s.label} admin ${s.keywords}`),
    }));
    return [...projectItems, ...pages, ...admin];
  }, [projects]);

  const results = useMemo(() => {
    const terms = normalize(query).split(/\s+/).filter(Boolean);
    if (terms.length === 0) return items.slice(0, MAX_RESULTS);
    // Tous les mots doivent apparaître ; les libellés qui commencent par la requête remontent en tête.
    const q = terms.join(" ");
    return items
      .filter((it) => terms.every((t) => it.haystack.includes(t)))
      .map((it, index) => ({ it, index, rank: normalize(it.label).startsWith(q) ? 0 : 1 }))
      .sort((a, b) => a.rank - b.rank || a.index - b.index)
      .slice(0, MAX_RESULTS)
      .map((r) => r.it);
  }, [items, query]);

  useEffect(() => {
    if (!open) return;
    returnFocusRef.current = document.activeElement as HTMLElement | null;
    setQuery("");
    setActive(0);
    // Après le rendu du portail.
    requestAnimationFrame(() => inputRef.current?.focus());
    return () => returnFocusRef.current?.focus?.();
  }, [open]);

  useEffect(() => setActive(0), [query]);

  // Échap ferme la palette même si le focus a quitté le champ.
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose]);

  useEffect(() => {
    listRef.current?.querySelector<HTMLElement>(`[data-index="${active}"]`)?.scrollIntoView({ block: "nearest" });
  }, [active]);

  if (!open) return null;

  function go(item: PaletteItem | undefined) {
    if (!item) return;
    onClose();
    navigate(item.to);
  }

  function onKeyDown(e: React.KeyboardEvent) {
    if (e.key === "ArrowDown") {
      e.preventDefault();
      setActive((i) => (results.length ? (i + 1) % results.length : 0));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setActive((i) => (results.length ? (i - 1 + results.length) % results.length : 0));
    } else if (e.key === "Home") {
      e.preventDefault();
      setActive(0);
    } else if (e.key === "End") {
      e.preventDefault();
      setActive(Math.max(results.length - 1, 0));
    } else if (e.key === "Enter") {
      e.preventDefault();
      go(results[active]);
    } else if (e.key === "Tab") {
      // Un seul élément focalisable dans la boîte : le focus reste sur le champ.
      e.preventDefault();
    }
  }

  const activeId = results[active] ? `palette-opt-${active}` : undefined;

  return createPortal(
    <div className="fixed inset-0 z-50 flex items-start justify-center bg-slate-950/70 px-4 pt-[12vh]" onMouseDown={onClose}>
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Recherche rapide"
        className="w-full max-w-[560px] overflow-hidden rounded-md border border-slate-700 bg-slate-900"
        onMouseDown={(e) => {
          e.stopPropagation();
          // Garde le focus dans le champ : les flèches et Entrée continuent de fonctionner après un clic.
          if (e.target !== inputRef.current) e.preventDefault();
        }}
        onKeyDown={onKeyDown}
      >
        <div className="flex items-center gap-2.5 border-b border-slate-800 px-3.5">
          <Search size={15} className="shrink-0 text-slate-400" aria-hidden="true" />
          <input
            ref={inputRef}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Projet, slug, domaine, section…"
            role="combobox"
            aria-expanded="true"
            aria-controls="palette-results"
            aria-activedescendant={activeId}
            aria-autocomplete="list"
            className="h-11 w-full bg-transparent text-[13.5px] text-slate-100 placeholder:text-slate-500 focus:outline-none focus-visible:outline-none focus-visible:ring-0"
          />
          <kbd className="shrink-0 rounded border border-slate-700 px-1.5 font-mono text-2xs text-slate-400">Échap</kbd>
        </div>

        <ul ref={listRef} id="palette-results" role="listbox" aria-label="Résultats" className="max-h-[360px] overflow-y-auto py-1.5">
          {results.length === 0 && <li className="px-3.5 py-6 text-center text-slate-400">Aucun résultat pour « {query} ».</li>}
          {results.map((item, i) => {
            const showGroup = i === 0 || results[i - 1].group !== item.group;
            const Icon = item.icon;
            const selected = i === active;
            return (
              <li key={item.id} role="presentation">
                {showGroup && (
                  <div role="presentation" className="px-3.5 pb-1 pt-2 text-2xs uppercase tracking-widest text-slate-500">
                    {item.group}
                  </div>
                )}
                <div
                  id={`palette-opt-${i}`}
                  data-index={i}
                  role="option"
                  aria-selected={selected}
                  onMouseMove={() => setActive(i)}
                  onClick={() => go(item)}
                  className={`mx-1.5 flex cursor-pointer items-center gap-2.5 rounded-[5px] px-2 py-[7px] ${
                    selected ? "bg-accent-muted text-accent" : "text-slate-300"
                  }`}
                >
                  <Icon size={14} className="shrink-0" aria-hidden="true" />
                  <span className="shrink-0 truncate">{item.label}</span>
                  {item.detail && (
                    <span className={`min-w-0 truncate font-mono text-[11px] ${selected ? "text-accent/80" : "text-slate-500"}`}>
                      {item.detail}
                    </span>
                  )}
                  {selected && <CornerDownLeft size={13} className="ml-auto shrink-0" aria-hidden="true" />}
                </div>
              </li>
            );
          })}
        </ul>

        <div className="flex gap-4 border-t border-slate-800 px-3.5 py-2 font-mono text-2xs text-slate-500">
          <span>↑↓ naviguer</span>
          <span>↵ ouvrir</span>
          <span>échap fermer</span>
        </div>
      </div>
    </div>,
    document.body,
  );
}
