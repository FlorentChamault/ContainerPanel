import { useCallback, useEffect, useState, type ReactNode } from "react";
import { Link, NavLink, Outlet, matchPath, useLocation } from "react-router-dom";
import { Layers, LayoutGrid, LogOut, Plus, Search, type LucideIcon } from "lucide-react";
import type { SystemHealth, UpdateInfo } from "@containerpanel/shared";
import { useAuth } from "../auth/AuthContext";
import CommandPalette, { PALETTE_SHORTCUT, usePaletteShortcut } from "./CommandPalette";
import { useEventsBadge } from "../hooks/useEventsBadge";
import { ProjectsProvider, orderedProjects, useProjects } from "../hooks/useProjects";
import { api } from "../lib/api";
import { ADMIN_SECTIONS } from "../lib/navigation";
import { ButtonLink, StatusDot } from "./ui";

const HEALTH_POLL_MS = 15000;
const UPDATE_POLL_MS = 30 * 60 * 1000;

export default function DashboardLayout() {
  return (
    <ProjectsProvider>
      <div className="grid min-h-screen grid-cols-[216px_minmax(0,1fr)]">
        <Sidebar />
        <div className="min-w-0">
          <Topbar />
          <main className="max-w-[1280px] px-6 pb-12 pt-5">
            <Outlet />
          </main>
        </div>
      </div>
    </ProjectsProvider>
  );
}

function navClasses(isActive: boolean, sub = false) {
  return `flex items-center gap-2.5 rounded-[5px] ${sub ? "px-2.5 py-[5px] text-[12.5px]" : "px-2.5 py-[7px]"} ${
    isActive ? "bg-accent-muted text-accent" : "text-slate-400 hover:bg-slate-900 hover:text-slate-200"
  }`;
}

function NavItem({
  to,
  icon: Icon,
  end,
  children,
  trailing,
}: {
  to: string;
  icon: LucideIcon;
  end?: boolean;
  children: ReactNode;
  trailing?: ReactNode;
}) {
  return (
    <NavLink to={to} end={end} className={({ isActive }) => navClasses(isActive)}>
      <Icon size={15} strokeWidth={2} className="shrink-0" />
      <span className="truncate">{children}</span>
      {trailing !== undefined && trailing !== null && (
        <span className="ml-auto font-mono text-[11px] text-slate-500">{trailing}</span>
      )}
    </NavLink>
  );
}

/** Pastille du nombre d'events non vus (rouge si au moins un `critical`, ambre sinon). */
function EventsBadgePill({ count, level }: { count: number; level: "critical" | "warning" }) {
  const label =
    count > 1
      ? `${count} nouveaux events ${level === "critical" ? "dont au moins un critique" : "warning"}`
      : `1 nouvel event ${level === "critical" ? "critique" : "warning"}`;
  return (
    <span
      title={label}
      className={`inline-block min-w-[18px] rounded-full px-1.5 text-center font-mono text-2xs font-semibold leading-[16px] text-slate-950 ${
        level === "critical" ? "bg-crit" : "bg-warn"
      }`}
    >
      <span aria-hidden="true">{count > 99 ? "99+" : count}</span>
      <span className="sr-only">{label}</span>
    </span>
  );
}

function NavGroupLabel({ children }: { children: ReactNode }) {
  return <div className="px-2.5 pb-1.5 pt-3 text-2xs uppercase tracking-widest text-slate-500">{children}</div>;
}

function Sidebar() {
  const { email, logout } = useAuth();
  const { projects, summary } = useProjects();
  const [hostname, setHostname] = useState<string | null>(null);
  const update = useUpdateInfo();

  useEffect(() => {
    api
      .get<{ hostname: string }>("/api/system/stats")
      .then((s) => setHostname(s.hostname))
      .catch(() => setHostname(null));
  }, []);

  const health = useSystemHealth();
  const eventsBadge = useEventsBadge();
  const byId = new Map(projects.map((p) => [p.id, p]));

  return (
    <aside className="sticky top-0 flex h-screen flex-col border-r border-slate-800 bg-slate-950">
      <Link to="/" className="flex items-center gap-2.5 border-b border-slate-800 px-4 pb-3.5 pt-4">
        <span className="grid h-[26px] w-[26px] place-items-center rounded-md bg-accent font-mono text-xs font-bold text-accent-fg">cp</span>
        <span className="min-w-0">
          <b className="block text-[13px] font-semibold">ContainerPanel</b>
          <span className="block truncate font-mono text-2xs text-slate-500">
            {[update ? `v${update.currentVersion}` : null, hostname].filter(Boolean).join(" · ") || "\u00a0"}
          </span>
        </span>
      </Link>

      <nav className="flex-1 overflow-y-auto px-2 py-3" aria-label="Navigation principale">
        <NavGroupLabel>Workspace</NavGroupLabel>
        <NavItem to="/" icon={LayoutGrid} end>
          Dashboard
        </NavItem>
        <NavItem to="/projects" icon={Layers} end trailing={projects.length || undefined}>
          Projets
        </NavItem>
        {projects.length > 0 && (
          <div className="mb-1 ml-[25px] border-l border-slate-800 pl-1.5">
            {orderedProjects(projects).map(({ project: p }) => {
              const parent = p.parentId ? byId.get(p.parentId) : undefined;
              return (
                <NavLink key={p.id} to={`/projects/${p.id}`} className={({ isActive }) => navClasses(isActive, true)}>
                  <span className="truncate">
                    {parent && <span className="text-slate-500">{parent.name} / </span>}
                    {p.name}
                  </span>
                </NavLink>
              );
            })}
          </div>
        )}

        <NavGroupLabel>Admin Area</NavGroupLabel>
        {ADMIN_SECTIONS.map((s) => (
          <NavItem
            key={s.to}
            to={s.to}
            icon={s.icon}
            trailing={
              s.to === "/admin/events" && eventsBadge.level ? (
                <EventsBadgePill count={eventsBadge.count} level={eventsBadge.level} />
              ) : s.to === "/admin/updates" && update?.updateAvailable ? (
                <span className="text-accent" title={`${update.latestVersion} disponible`}>
                  {update.latestVersion}
                </span>
              ) : undefined
            }
          >
            {s.label}
          </NavItem>
        ))}
      </nav>

      <dl className="space-y-1 border-t border-slate-800 px-4 py-2.5 font-mono text-[11px]">
        <HealthRow label="docker" status={health?.docker} />
        <HealthRow label="caddy" status={health?.caddy} />
        <div
          className="flex justify-between gap-2"
          title={summary ? `Conteneurs de l'hôte (tous) : ${summary.hostContainers.running} / ${summary.hostContainers.total} running` : undefined}
        >
          <dt className="text-slate-500">services</dt>
          <dd className="text-slate-300">{summary ? `${summary.services.running} / ${summary.services.total}` : "—"}</dd>
        </div>
      </dl>

      <div className="flex items-center justify-between gap-2 border-t border-slate-800 px-4 py-3 text-xs text-slate-400">
        <span className="truncate" title={email ?? undefined}>
          {email}
        </span>
        <button
          type="button"
          onClick={() => logout()}
          aria-label="Déconnexion"
          title="Déconnexion"
          className="shrink-0 rounded p-1 text-slate-400 hover:text-slate-100"
        >
          <LogOut size={15} />
        </button>
      </div>
    </aside>
  );
}

function useSystemHealth(): SystemHealth | null {
  const [health, setHealth] = useState<SystemHealth | null>(null);
  useEffect(() => {
    let cancelled = false;
    const load = () =>
      api
        .get<SystemHealth>("/api/system/health")
        .then((h) => !cancelled && setHealth(h))
        .catch(() => !cancelled && setHealth(null));
    load();
    const timer = setInterval(load, HEALTH_POLL_MS);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, []);
  return health;
}

function HealthRow({ label, status }: { label: string; status: SystemHealth["docker"] | undefined }) {
  const title = !status ? undefined : status.ok ? (status.version ? `${label} ${status.version}` : `${label} joignable`) : (status.error ?? undefined);
  return (
    <div className="flex justify-between gap-2" title={title}>
      <dt className="text-slate-500">{label}</dt>
      <dd>
        {!status ? (
          <span className="text-slate-500">—</span>
        ) : (
          <StatusDot tone={status.ok ? "ok" : "crit"}>{status.ok ? "up" : "down"}</StatusDot>
        )}
      </dd>
    </div>
  );
}

/** Version installée + nouvelle version éventuelle (vérification faite côté API toutes les quelques heures). */
function useUpdateInfo(): UpdateInfo | null {
  const [info, setInfo] = useState<UpdateInfo | null>(null);
  useEffect(() => {
    let cancelled = false;
    const load = () =>
      api
        .get<UpdateInfo>("/api/system/update")
        .then((i) => !cancelled && setInfo(i))
        .catch(() => {});
    load();
    const timer = setInterval(load, UPDATE_POLL_MS);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, []);
  return info;
}

function useBreadcrumb(): ReactNode[] {
  const { pathname } = useLocation();
  const { projects } = useProjects();

  if (pathname === "/") return ["Dashboard"];
  if (pathname === "/projects") return ["Projets"];
  if (pathname === "/projects/new") return [<Link key="p" to="/projects">Projets</Link>, "Nouveau projet"];

  const projectMatch = matchPath("/projects/:id/*", pathname);
  if (projectMatch?.params.id) {
    const project = projects.find((p) => p.id === projectMatch.params.id);
    const parent = project?.parentId ? projects.find((p) => p.id === project.parentId) : undefined;
    const crumbs: ReactNode[] = [<Link key="p" to="/projects">Projets</Link>];
    if (parent) crumbs.push(<Link key="parent" to={`/projects/${parent.id}`}>{parent.name}</Link>);
    if (pathname.endsWith("/services/new")) {
      crumbs.push(<Link key="self" to={`/projects/${projectMatch.params.id}`}>{project?.name ?? "…"}</Link>, "Nouveau service");
    } else {
      crumbs.push(project?.name ?? "…");
    }
    return crumbs;
  }

  const admin = ADMIN_SECTIONS.find((s) => pathname.startsWith(s.to));
  if (pathname.startsWith("/admin")) return ["Admin Area", admin?.label ?? ""];
  return [];
}

function Topbar() {
  const crumbs = useBreadcrumb();
  const [paletteOpen, setPaletteOpen] = useState(false);
  const togglePalette = useCallback(() => setPaletteOpen((o) => !o), []);
  const closePalette = useCallback(() => setPaletteOpen(false), []);
  usePaletteShortcut(togglePalette);

  return (
    <header className="sticky top-0 z-10 flex h-[52px] items-center gap-4 border-b border-slate-800 bg-slate-950/85 px-6 backdrop-blur">
      <nav aria-label="Fil d'Ariane" className="flex min-w-0 items-center gap-1.5 truncate text-slate-400">
        {crumbs.map((c, i) => (
          <span key={i} className="flex items-center gap-1.5">
            {i > 0 && <span className="text-slate-600">/</span>}
            <span className={i === crumbs.length - 1 ? "font-medium text-slate-100" : "hover:text-slate-200"}>{c}</span>
          </span>
        ))}
      </nav>
      <div className="ml-auto flex items-center gap-4">
        <button
          type="button"
          onClick={() => setPaletteOpen(true)}
          aria-label={`Recherche rapide (${PALETTE_SHORTCUT})`}
          aria-haspopup="dialog"
          className="flex h-8 w-[220px] items-center gap-2 rounded-md border border-slate-800 bg-slate-900 px-2.5 text-left text-slate-500 hover:border-slate-700 hover:text-slate-400"
        >
          <Search size={13} aria-hidden="true" />
          <span className="flex-1 truncate">Rechercher…</span>
          <kbd className="rounded border border-slate-700 px-1 font-mono text-2xs text-slate-400">{PALETTE_SHORTCUT}</kbd>
        </button>
        <span title="Les métriques et statuts se rafraîchissent toutes les 5 secondes">
          <StatusDot tone="ok">
            <span className="text-slate-400">live · 5s</span>
          </StatusDot>
        </span>
        <ButtonLink to="/projects/new" variant="primary">
          <Plus size={14} strokeWidth={2.5} />
          Nouveau projet
        </ButtonLink>
      </div>
      <CommandPalette open={paletteOpen} onClose={closePalette} />
    </header>
  );
}
