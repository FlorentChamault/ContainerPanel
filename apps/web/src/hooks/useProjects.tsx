import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from "react";
import { useLocation } from "react-router-dom";
import type { ContainersSummary, Project } from "@containerpanel/shared";
import { api } from "../lib/api";

interface ProjectsState {
  projects: Project[];
  loading: boolean;
  refresh: () => Promise<void>;
  /** Compteurs running/total par projet et pour l'hôte (`null` tant que pas chargé ou si Docker ne répond pas). */
  summary: ContainersSummary | null;
}

const SUMMARY_POLL_MS = 5000;

const ProjectsContext = createContext<ProjectsState | null>(null);

/**
 * Liste des projets partagée par la sidebar, le fil d'Ariane et la page Projets, pour ne pas
 * refaire le même GET dans chaque composant. Rechargée à chaque changement de page (création,
 * suppression ou rattachement d'un projet se terminent tous par une navigation). Le résumé des
 * conteneurs, lui, est rafraîchi en continu (un seul `docker ps -a` côté API).
 */
export function ProjectsProvider({ children }: { children: ReactNode }) {
  const [projects, setProjects] = useState<Project[]>([]);
  const [loading, setLoading] = useState(true);
  const [summary, setSummary] = useState<ContainersSummary | null>(null);
  const { pathname } = useLocation();

  const refresh = useCallback(async () => {
    try {
      setProjects(await api.get<Project[]>("/api/projects"));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    refresh();
  }, [pathname, refresh]);

  useEffect(() => {
    let cancelled = false;
    const load = () =>
      api
        .get<ContainersSummary>("/api/system/containers-summary")
        .then((s) => !cancelled && setSummary(s))
        .catch(() => !cancelled && setSummary(null));
    load();
    const timer = setInterval(load, SUMMARY_POLL_MS);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [pathname]);

  return <ProjectsContext.Provider value={{ projects, loading, refresh, summary }}>{children}</ProjectsContext.Provider>;
}

export function useProjects(): ProjectsState {
  const ctx = useContext(ProjectsContext);
  if (!ctx) throw new Error("useProjects must be used within ProjectsProvider");
  return ctx;
}

/** Projets de premier niveau, chacun suivi de ses sous-projets (ordre d'affichage de la sidebar et de la liste). */
export function orderedProjects(projects: Project[]): { project: Project; depth: 0 | 1 }[] {
  const out: { project: Project; depth: 0 | 1 }[] = [];
  for (const p of projects.filter((x) => !x.parentId)) {
    out.push({ project: p, depth: 0 });
    for (const c of projects.filter((x) => x.parentId === p.id)) out.push({ project: c, depth: 1 });
  }
  return out;
}
