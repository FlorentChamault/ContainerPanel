import { Suspense, lazy, useCallback, useEffect, useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { ExternalLink, Hammer, Play, Plus, RefreshCw, Rocket, RotateCw, ScrollText, Square, SquareTerminal, Trash2 } from "lucide-react";
import type { GitDeployment, Project, ProjectImageSummary, ProjectServicesMetrics, Service, VolumeSummary } from "@containerpanel/shared";
import ProjectBackups from "../components/backups/ProjectBackups";
import ComposeFileEditor from "../components/ComposeFileEditor";
import EnvFileEditor from "../components/EnvFileEditor";
import Deployments, { isActive } from "../components/git/Deployments";
import GitPanel from "../components/git/GitPanel";
import LineChart from "../components/LineChart";
import NetworkPanel from "../components/NetworkPanel";
import ProjectCaddyEditor from "../components/ProjectCaddyEditor";
import ZeroDowntimePanel from "../components/ZeroDowntimePanel";
import {
  Button,
  ButtonLink,
  ChartPanel,
  CodeBlock,
  EmptyState,
  ErrorText,
  IconButton,
  Loading,
  MiniBars,
  Panel,
  PanelHeader,
  Segmented,
  Select,
  StatusDot,
  Table,
  Tabs,
  Tag,
  Td,
  Th,
  Tr,
  runningTone,
  serviceStatusLabel,
  serviceStatusTone,
} from "../components/ui";
import { useProjects } from "../hooks/useProjects";
import { api, ApiError } from "../lib/api";
import { extractCaddyDomains } from "../lib/caddyDomains";
import { CHART } from "../lib/chartColors";
import { formatBytes } from "../lib/format";

const TerminalView = lazy(() => import("../components/TerminalView"));

const POLL_MS = 5000;

interface ServiceMetricSample {
  ts: string;
  cpuPercent: number;
  memBytes: number;
  netRxBps: number;
  netTxBps: number;
}

type MainTab = "containers" | "deployments" | "settings" | "backups" | "monitoring" | "logs" | "terminal";

const TABS: { id: MainTab; label: string }[] = [
  { id: "containers", label: "Containers" },
  { id: "deployments", label: "Déploiements" },
  { id: "settings", label: "Settings" },
  { id: "backups", label: "Sauvegardes" },
  { id: "monitoring", label: "Monitoring" },
  { id: "logs", label: "Logs" },
  { id: "terminal", label: "Terminal" },
];

export default function ProjectDetail() {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const [project, setProject] = useState<Project | null>(null);
  const { projects: allProjects, refresh: refreshProjects } = useProjects();
  const [editingParent, setEditingParent] = useState(false);
  const [services, setServices] = useState<Service[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState<string | null>(null);
  const [mainTab, setMainTab] = useState<MainTab>("containers");
  const [selectedService, setSelectedService] = useState<string | null>(null);
  const [logs, setLogs] = useState<string | null>(null);
  const [metrics, setMetrics] = useState<ServiceMetricSample[]>([]);
  const [composePending, setComposePending] = useState(false);
  const [pulling, setPulling] = useState(false);
  const [pullResult, setPullResult] = useState<string | null>(null);
  const [deployments, setDeployments] = useState<GitDeployment[]>([]);
  const [rebuilding, setRebuilding] = useState<string | null>(null);
  const [volumes, setVolumes] = useState<VolumeSummary[]>([]);
  const [images, setImages] = useState<ProjectImageSummary[]>([]);
  const [pruningImages, setPruningImages] = useState(false);
  const [serviceMetrics, setServiceMetrics] = useState<ProjectServicesMetrics | null>(null);

  async function refreshServices() {
    if (!id) return;
    setServices(await api.get<Service[]>(`/api/projects/${id}/services`));
  }

  const hasRepo = !!project?.repoUrl;
  const refreshDeployments = useCallback(async () => {
    if (id && hasRepo) setDeployments(await api.get<GitDeployment[]>(`/api/projects/${id}/deployments`));
  }, [id, hasRepo]);

  useEffect(() => {
    setDeployments([]);
    refreshDeployments().catch(() => {});
    const interval = setInterval(() => refreshDeployments().catch(() => {}), POLL_MS);
    return () => clearInterval(interval);
  }, [refreshDeployments]);

  async function refreshServiceMetrics() {
    if (!id) return;
    setServiceMetrics(await api.get<ProjectServicesMetrics>(`/api/projects/${id}/services-metrics?points=24`).catch(() => null));
  }

  async function refreshImages() {
    if (!id) return;
    setImages(await api.get<ProjectImageSummary[]>(`/api/projects/${id}/images`));
  }

  useEffect(() => {
    if (!id || mainTab !== "containers") return;
    api.get<VolumeSummary[]>(`/api/projects/${id}/volumes`).then(setVolumes);
    refreshImages();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id, mainTab, services]);

  async function handlePruneImages() {
    setError(null);
    setPruningImages(true);
    try {
      await api.post(`/api/projects/${id}/images/prune`);
      await refreshImages();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Échec du nettoyage des images.");
    } finally {
      setPruningImages(false);
    }
  }

  useEffect(() => {
    if (!id) return;
    api.get<Project>(`/api/projects/${id}`).then(setProject);
    refreshServices();
    // Erreur ignorée : la prochaine lecture rattrapera une coupure passagère.
    const interval = setInterval(() => refreshServices().catch(() => {}), POLL_MS);
    return () => clearInterval(interval);
    // refreshServices est recréée à chaque rendu : l'ajouter relancerait l'intervalle en boucle.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id]);

  useEffect(() => {
    if (!id || mainTab !== "containers") return;
    refreshServiceMetrics();
    const interval = setInterval(refreshServiceMetrics, POLL_MS);
    return () => clearInterval(interval);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id, mainTab]);

  useEffect(() => {
    if (selectedService && services.some((s) => s.name === selectedService)) return;
    setSelectedService(services[0]?.name ?? null);
  }, [services, selectedService]);

  async function saveParent(parentId: string) {
    setError(null);
    try {
      const updated = await api.patch<Project>(`/api/projects/${id}`, { parentId: parentId || null });
      setProject(updated);
      setEditingParent(false);
      await refreshProjects();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Erreur lors de la mise à jour du parent.");
    }
  }

  async function toggleIsGroup() {
    if (!project) return;
    setError(null);
    try {
      setProject(await api.patch<Project>(`/api/projects/${id}`, { isGroup: !project.isGroup }));
      await refreshProjects();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Erreur lors de la mise à jour.");
    }
  }

  useEffect(() => {
    if (mainTab !== "logs" || !id || !selectedService) return;
    let cancelled = false;
    setLogs(null);
    async function poll() {
      try {
        const data = await api.get<{ logs: string }>(`/api/projects/${id}/services/${selectedService}/logs`);
        if (!cancelled) setLogs(data.logs);
      } catch (err) {
        if (!cancelled) setLogs(err instanceof ApiError ? err.message : "Erreur de récupération des logs.");
      }
    }
    poll();
    const interval = setInterval(poll, 3000);
    return () => {
      cancelled = true;
      clearInterval(interval);
    };
  }, [mainTab, id, selectedService]);

  useEffect(() => {
    if (mainTab !== "monitoring" || !id || !selectedService) return;
    let cancelled = false;
    async function poll() {
      const data = await api.get<ServiceMetricSample[]>(`/api/projects/${id}/services/${selectedService}/metrics?range=1h`);
      if (!cancelled) setMetrics(data);
    }
    poll();
    const interval = setInterval(poll, POLL_MS);
    return () => {
      cancelled = true;
      clearInterval(interval);
    };
  }, [mainTab, id, selectedService]);

  async function runAction(name: string, action: "start" | "stop" | "restart") {
    setError(null);
    setPending(name);
    try {
      await api.post(`/api/projects/${id}/services/${name}/${action}`);
      await refreshServices();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : `Erreur (${action}).`);
    } finally {
      setPending(null);
    }
  }

  async function handleRebuild(name: string) {
    setError(null);
    setRebuilding(name);
    try {
      await api.post(`/api/projects/${id}/services/${name}/rebuild`);
      await refreshServices();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Erreur lors du rebuild.");
    } finally {
      setRebuilding(null);
    }
  }

  async function handleDeleteService(name: string) {
    if (!confirm(`Supprimer le service "${name}" ? Le conteneur sera détruit (le code reste sur disque).`)) return;
    await api.delete(`/api/projects/${id}/services/${name}`);
    await refreshServices();
  }

  async function runComposeAction(action: "up" | "restart" | "rebuild" | "down" | "down-flush") {
    if (action === "down-flush") {
      const ok = confirm(
        "Tout supprimer (conteneurs + images + volumes) ? Les données stockées dans les volumes de ce projet " +
          "(bases de données, etc.) seront perdues définitivement.",
      );
      if (!ok) return;
    }
    setError(null);
    setComposePending(true);
    try {
      await api.post(`/api/projects/${id}/compose/${action}`);
      await refreshServices();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : `Erreur (${action}).`);
    } finally {
      setComposePending(false);
    }
  }

  async function handleDeleteProject() {
    if (!confirm("Supprimer ce projet ? Tous les conteneurs et fichiers seront détruits définitivement.")) return;
    await api.delete(`/api/projects/${id}`);
    navigate("/projects");
  }

  async function handlePull() {
    setError(null);
    setPullResult(null);
    setPulling(true);
    try {
      const data = await api.post<{ output: string }>(`/api/projects/${id}/git/pull`);
      setPullResult(data.output || "Déjà à jour.");
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Erreur lors du rafraîchissement.");
    } finally {
      setPulling(false);
    }
  }

  async function handleDeploy() {
    setError(null);
    setPullResult(null);
    try {
      await api.post<GitDeployment>(`/api/projects/${id}/deployments`);
      await refreshDeployments();
      setMainTab("deployments");
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Erreur lors du déploiement.");
    }
  }

  if (!project) return <Loading />;

  const hasChildren = allProjects.some((p) => p.parentId === project.id);
  const children = allProjects.filter((p) => p.parentId === project.id);
  const parentProject = allProjects.find((p) => p.id === project.parentId);
  const siblings = project.parentId ? allProjects.filter((p) => p.parentId === project.parentId) : [];
  const domains = [...new Set(extractCaddyDomains(project.caddyConfig))];

  const running = services.filter((s) => s.status === "running").length;
  const unhealthy = services.filter((s) => s.health === "unhealthy").length;
  const stackTone = runningTone(running, services.length, unhealthy);
  const activeDeployment = deployments.find(isActive);
  const deploying = !!activeDeployment || services.some((s) => s.deployment?.state === "running");

  function openService(tab: "logs" | "terminal", serviceName: string) {
    setSelectedService(serviceName);
    setMainTab(tab);
  }

  const SERVICE_GRID =
    "grid grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)_minmax(0,.7fr)_minmax(0,.8fr)_minmax(0,.8fr)_196px] items-center gap-3";

  return (
    <div className="space-y-5">
      {/* ---------- En-tête ---------- */}
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="min-w-0">
          <Link to="/projects" className="text-xs text-slate-400 hover:text-slate-200">
            ← Projets
          </Link>
          <h1 className="mt-1 text-[17px] font-semibold">
            {parentProject && <span className="text-slate-500">{parentProject.name} / </span>}
            {project.name}
            {project.isGroup && <Tag className="ml-2">regroupement</Tag>}
          </h1>
          <div className="mt-1 flex flex-wrap items-center gap-x-2 font-mono text-[11.5px] text-slate-400">
            <span>{project.slug}</span>
            {project.repoUrl && (
              <>
                <span className="text-slate-600">·</span>
                <span className="break-all">{project.repoUrl}</span>
              </>
            )}
            {domains.map((d) => (
              <span key={d} className="flex items-center gap-2">
                <span className="text-slate-600">·</span>
                <a href={`https://${d}`} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-accent hover:underline">
                  {d}
                  <ExternalLink size={11} />
                </a>
              </span>
            ))}
          </div>
          {siblings.length > 1 && (
            <ProjectPills label="Sous-projets" projects={siblings} currentId={project.id} />
          )}
          {hasChildren && <ProjectPills label="Contient" projects={children} currentId={project.id} />}
        </div>
        <div className="flex items-center gap-2">
          {project.repoUrl && (
            <>
              <Button
                onClick={handlePull}
                disabled={pulling || deploying}
                title="Récupère le code sans toucher aux conteneurs (git pull --ff-only)"
              >
                <RefreshCw size={13} className={pulling ? "animate-spin" : ""} />
                {pulling ? "Rafraîchissement…" : "git pull"}
              </Button>
              <Button onClick={handleDeploy} disabled={deploying} title="Récupère le code, construit ce qui a changé et recrée les services concernés">
                <Rocket size={13} className={activeDeployment ? "animate-pulse" : ""} />
                {activeDeployment ? "Déploiement en cours…" : "Déployer"}
              </Button>
            </>
          )}
          <ButtonLink to={`/projects/${id}/services/new`} variant="primary">
            <Plus size={14} strokeWidth={2.5} />
            Ajouter un service
          </ButtonLink>
        </div>
      </div>

      {pullResult !== null && <CodeBlock>{pullResult}</CodeBlock>}

      <Tabs tabs={TABS.filter((t) => t.id !== "deployments" || hasRepo)} value={mainTab} onChange={setMainTab} />

      {error && <ErrorText>{error}</ErrorText>}

      {/* ---------- Containers ---------- */}
      {mainTab === "containers" && (
        <div className="space-y-5">
          <Panel>
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-800 px-3.5 py-2.5">
              <StatusDot tone={stackTone}>
                {services.length === 0 ? "aucun service" : `${running} / ${services.length} running`}
                {unhealthy > 0 && ` · ${unhealthy} unhealthy`}
              </StatusDot>
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="mr-1 text-xs text-slate-400">Stack complet</span>
                <Button size="sm" onClick={() => runComposeAction("up")} disabled={composePending || deploying} title="docker compose up -d">
                  <Play size={12} /> Tout démarrer
                </Button>
                <Button size="sm" onClick={() => runComposeAction("restart")} disabled={composePending || deploying} title="docker compose restart">
                  <RotateCw size={12} /> Redémarrer
                </Button>
                <Button
                  size="sm"
                  onClick={() => runComposeAction("rebuild")}
                  disabled={composePending || deploying}
                  title="docker compose build --no-cache && docker compose up -d"
                >
                  <Hammer size={12} /> Rebuild
                </Button>
                <Button size="sm" onClick={() => runComposeAction("down")} disabled={composePending || deploying} title="docker compose down">
                  <Square size={11} /> Arrêter
                </Button>
                <Button
                  size="sm"
                  variant="danger"
                  onClick={() => runComposeAction("down-flush")}
                  disabled={composePending || deploying}
                  title="docker compose down --rmi all --volumes"
                >
                  Tout supprimer (images + volumes)
                </Button>
              </div>
            </div>

            {services.length === 0 ? (
              <EmptyState>
                Aucun service pour le moment. Ajoutez-en un, ou déposez un docker-compose.yml directement dans le dossier du
                projet.
              </EmptyState>
            ) : (
              <>
                <div className={`${SERVICE_GRID} border-b border-slate-800 px-3.5 py-2 text-2xs uppercase tracking-wider text-slate-500`}>
                  <span>Service</span>
                  <span>Statut</span>
                  <span>Port</span>
                  <span>CPU</span>
                  <span>Mémoire</span>
                  <span className="sr-only">Actions</span>
                </div>
                {services.map((s) => {
                  const isRunning = s.status === "running";
                  const replacing = s.deployment?.state === "running";
                  const busy = pending === s.name || deploying;
                  const points = serviceMetrics?.services[s.name] ?? [];
                  const last = points.at(-1);
                  // Un point plus vieux que 3 ticks de collecte n'est plus « l'instant présent ».
                  const fresh =
                    isRunning && !!last && !!serviceMetrics && Date.now() - new Date(last.ts).getTime() < 3 * serviceMetrics.intervalMs;
                  return (
                    <div key={s.name} className={`${SERVICE_GRID} border-b border-slate-800 px-3.5 py-3 last:border-b-0 hover:bg-row-hover`}>
                      <div className="min-w-0">
                        <div className="font-semibold">{s.name}</div>
                        <div className="truncate font-mono text-[11px] text-slate-400" title={s.image}>
                          {s.image}
                        </div>
                      </div>
                      <div>
                        {replacing ? (
                          <StatusDot tone="warn" pulse>
                            remplacement
                          </StatusDot>
                        ) : (
                          <StatusDot tone={serviceStatusTone(s.status, s.health)}>{serviceStatusLabel(s.status, s.health)}</StatusDot>
                        )}
                      </div>
                      <div className="font-mono">
                        {s.port ? (
                          <a
                            href={`http://127.0.0.1:${s.port}`}
                            target="_blank"
                            rel="noreferrer"
                            title="Accès direct local"
                            className="inline-flex items-center gap-1 text-accent hover:underline"
                          >
                            :{s.port}
                            <ExternalLink size={11} />
                          </a>
                        ) : (
                          <span className="text-slate-500">—</span>
                        )}
                      </div>
                      <ServiceMetricCell
                        value={fresh && last ? `${last.cpuPercent.toFixed(1)} %` : null}
                        values={points.map((p) => p.cpuPercent)}
                        color={CHART.cpu}
                        floor={5}
                      />
                      <ServiceMetricCell
                        value={fresh && last ? formatBytes(last.memBytes) : null}
                        values={points.map((p) => p.memBytes)}
                        color={CHART.mem}
                      />
                      <div className="flex justify-end gap-1">
                        {isRunning && (
                          <IconButton label="Redémarrer" onClick={() => runAction(s.name, "restart")} disabled={busy}>
                            <RotateCw size={14} />
                          </IconButton>
                        )}
                        <IconButton
                          label={rebuilding === s.name ? "Rebuild en cours…" : "Rebuild"}
                          title="Rebuild : docker compose build --no-cache && up -d"
                          onClick={() => handleRebuild(s.name)}
                          disabled={rebuilding === s.name || busy}
                        >
                          <Hammer size={14} className={rebuilding === s.name ? "animate-pulse" : ""} />
                        </IconButton>
                        {isRunning ? (
                          <IconButton label="Arrêter" onClick={() => runAction(s.name, "stop")} disabled={busy}>
                            <Square size={13} />
                          </IconButton>
                        ) : (
                          <IconButton label="Démarrer" tone="ok" onClick={() => runAction(s.name, "start")} disabled={busy}>
                            <Play size={14} />
                          </IconButton>
                        )}
                        <IconButton label="Logs" onClick={() => openService("logs", s.name)}>
                          <ScrollText size={14} />
                        </IconButton>
                        <IconButton label="Terminal" onClick={() => openService("terminal", s.name)} disabled={!isRunning}>
                          <SquareTerminal size={14} />
                        </IconButton>
                        <IconButton label="Supprimer le service" tone="danger" onClick={() => handleDeleteService(s.name)} disabled={busy}>
                          <Trash2 size={14} />
                        </IconButton>
                      </div>
                      {replacing && <p className="col-span-full text-xs text-warn">{s.deployment?.step}…</p>}
                      {s.deployment?.state === "success" && s.deployment.finishedAt && (
                        <p className="col-span-full text-xs text-slate-400">
                          Remplacé sans coupure le {new Date(s.deployment.finishedAt).toLocaleString()}.
                        </p>
                      )}
                      {s.deployment?.state === "failed" && (
                        <div className="col-span-full">
                          <ErrorText pre>{s.deployment.message}</ErrorText>
                        </div>
                      )}
                    </div>
                  );
                })}
              </>
            )}
          </Panel>

          {(images.length > 0 || volumes.length > 0) && (
            <div className="grid grid-cols-1 gap-3 xl:grid-cols-2">
              {images.length > 0 && (
                <Panel>
                  <PanelHeader
                    title="Images"
                    actions={
                      <Button
                        size="sm"
                        onClick={handlePruneImages}
                        disabled={pruningImages}
                        title="Retire les images dangling laissées par les rebuilds de ce projet"
                      >
                        {pruningImages ? "Nettoyage…" : "Nettoyer les images inutilisées"}
                      </Button>
                    }
                  />
                  <Table>
                    <thead>
                      <tr>
                        <Th>Service</Th>
                        <Th>Image</Th>
                        <Th>ID</Th>
                        <Th>Taille</Th>
                      </tr>
                    </thead>
                    <tbody>
                      {images.map((img) => (
                        <Tr key={img.service}>
                          <Td>{img.service}</Td>
                          <Td className="font-mono text-[11.5px]">{img.image}</Td>
                          <Td className="font-mono text-[11px] text-slate-400">{img.id ?? "non tirée"}</Td>
                          <Td className="whitespace-nowrap font-mono text-[11.5px]">
                            {img.sizeBytes !== null ? formatBytes(img.sizeBytes) : "—"}
                          </Td>
                        </Tr>
                      ))}
                    </tbody>
                  </Table>
                </Panel>
              )}

              {volumes.length > 0 && (
                <Panel>
                  <PanelHeader title="Volumes" />
                  <Table>
                    <thead>
                      <tr>
                        <Th>Nom</Th>
                        <Th>Statut</Th>
                        <Th>Point de montage</Th>
                      </tr>
                    </thead>
                    <tbody>
                      {volumes.map((v) => (
                        <Tr key={v.key}>
                          <Td className="font-mono text-[11.5px]">{v.name}</Td>
                          <Td>
                            <StatusDot tone={v.exists ? "ok" : "neutral"}>{v.exists ? "créé" : "pas encore créé"}</StatusDot>
                          </Td>
                          <Td className="break-all font-mono text-[11.5px] text-slate-400">{v.mountpoint ?? "—"}</Td>
                        </Tr>
                      ))}
                    </tbody>
                  </Table>
                </Panel>
              )}
            </div>
          )}
        </div>
      )}

      {/* ---------- Déploiements ---------- */}
      {mainTab === "deployments" && id && <Deployments projectId={id} deployments={deployments} />}

      {/* ---------- Settings ---------- */}
      {mainTab === "settings" && id && (
        <div className="space-y-5">
          {hasRepo && <GitPanel projectId={id} onRepoChange={(repoUrl) => setProject((p) => p && { ...p, repoUrl })} />}
          <EnvFileEditor projectId={id} />
          <ProjectCaddyEditor projectId={id} />
          <ComposeFileEditor projectId={id} />

          {(project.isGroup || hasChildren) && <NetworkPanel projectId={id} />}

          {services.length > 0 && (
            <ZeroDowntimePanel
              projectId={id}
              services={services}
              onChange={(updated) => setServices((list) => list.map((s) => (s.name === updated.name ? updated : s)))}
            />
          )}

          <Panel>
            <PanelHeader title="Regroupement" />
            <div className="p-3.5 text-[13px]">
              {hasChildren ? (
                <p className="text-xs text-slate-400">
                  Ce projet regroupe {children.length} sous-projet(s) — il ne peut pas lui-même avoir de parent.
                </p>
              ) : (
                <div className="space-y-3">
                  <label className="flex cursor-pointer items-center gap-2">
                    <input
                      type="checkbox"
                      checked={project.isGroup}
                      onChange={toggleIsGroup}
                      className="h-3.5 w-3.5 rounded border-slate-600 bg-slate-950 accent-accent"
                    />
                    <span>Ce projet est un regroupement (parent)</span>
                  </label>
                  {!project.isGroup && (
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-slate-400">Fait partie de :</span>
                      {editingParent ? (
                        <>
                          <Select
                            autoFocus
                            defaultValue={project.parentId ?? ""}
                            onChange={(e) => saveParent(e.target.value)}
                            className="w-auto py-1 text-xs"
                          >
                            <option value="">— Aucun —</option>
                            {allProjects
                              .filter((p) => !p.parentId && p.id !== project.id)
                              .map((p) => (
                                <option key={p.id} value={p.id}>
                                  {p.name}
                                </option>
                              ))}
                          </Select>
                          <Button variant="ghost" size="sm" onClick={() => setEditingParent(false)}>
                            Annuler
                          </Button>
                        </>
                      ) : (
                        <>
                          <span className="font-medium">{parentProject ? parentProject.name : "aucun"}</span>
                          <Button variant="ghost" size="sm" onClick={() => setEditingParent(true)}>
                            modifier
                          </Button>
                        </>
                      )}
                    </div>
                  )}
                </div>
              )}
            </div>
          </Panel>

          <Panel tone="danger">
            <div className="flex flex-wrap items-center justify-between gap-3 p-3.5">
              <div>
                <div className="font-medium text-crit">Supprimer le projet</div>
                <p className="mt-0.5 text-xs text-slate-400">
                  Tous les services, conteneurs, routes et le dossier du projet seront détruits définitivement.
                </p>
              </div>
              <Button variant="danger" onClick={handleDeleteProject}>
                <Trash2 size={13} />
                Supprimer le projet
              </Button>
            </div>
          </Panel>
        </div>
      )}

      {/* ---------- Sauvegardes ---------- */}
      {mainTab === "backups" && id && <ProjectBackups projectId={id} projectName={project.name} />}

      {/* ---------- Monitoring, Logs & Terminal ---------- */}
      {(mainTab === "monitoring" || mainTab === "logs" || mainTab === "terminal") &&
        (services.length === 0 ? (
          <Panel>
            <EmptyState>Aucun service.</EmptyState>
          </Panel>
        ) : (
          <div className="space-y-3">
            {selectedService && (
              <Segmented
                options={services.map((s) => s.name)}
                value={selectedService}
                onChange={setSelectedService}
                ariaLabel="Service"
              />
            )}

            {mainTab === "monitoring" && (
              <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
                <MetricChart title="CPU (%)" color={CHART.cpu} metrics={metrics} pick={(m) => m.cpuPercent} format={(v) => `${v.toFixed(1)} %`} />
                <MetricChart title="Mémoire" color={CHART.mem} metrics={metrics} pick={(m) => m.memBytes} format={(v) => formatBytes(v)} />
                <MetricChart
                  title="Réseau ↓ RX"
                  color={CHART.rx}
                  metrics={metrics}
                  pick={(m) => m.netRxBps}
                  format={(v) => `${formatBytes(v)}/s`}
                />
                <MetricChart
                  title="Réseau ↑ TX"
                  color={CHART.tx}
                  metrics={metrics}
                  pick={(m) => m.netTxBps}
                  format={(v) => `${formatBytes(v)}/s`}
                />
              </div>
            )}

            {mainTab === "terminal" && id && selectedService && (
              <Suspense fallback={<Loading />}>
                <TerminalView projectId={id} service={selectedService} />
              </Suspense>
            )}

            {mainTab === "logs" && (
              <Panel>
                <PanelHeader title={`Logs · ${selectedService ?? ""}`} />
                <pre className="max-h-[60vh] overflow-auto whitespace-pre-wrap break-words rounded-b-md bg-slate-950 px-3.5 py-3 font-mono text-[11.5px] leading-relaxed text-slate-300">
                  {logs ?? "Chargement…"}
                </pre>
              </Panel>
            )}
          </div>
        ))}
    </div>
  );
}

function ProjectPills({ label, projects, currentId }: { label: string; projects: Project[]; currentId: string }) {
  return (
    <div className="mt-2.5 flex flex-wrap items-center gap-1">
      <span className="mr-1 text-xs text-slate-400">{label}</span>
      {projects.map((p) => (
        <Link
          key={p.id}
          to={`/projects/${p.id}`}
          className={`rounded px-2 py-0.5 text-xs ${
            p.id === currentId
              ? "bg-row-hover text-slate-100 shadow-[inset_0_0_0_1px_theme(colors.slate.700)]"
              : "text-slate-400 hover:text-slate-200"
          }`}
        >
          {p.name}
        </Link>
      ))}
    </div>
  );
}

function MetricChart({
  title,
  color,
  metrics,
  pick,
  format,
}: {
  title: string;
  color: string;
  metrics: ServiceMetricSample[];
  pick: (m: ServiceMetricSample) => number;
  format: (v: number) => string;
}) {
  const last = metrics[metrics.length - 1];
  return (
    <ChartPanel title={title} value={last && <span style={{ color }}>{format(pick(last))}</span>}>
      <LineChart points={metrics.map((m) => ({ x: new Date(m.ts).getTime(), y: pick(m) }))} color={color} height={110} />
    </ChartPanel>
  );
}

/** Cellule CPU / mémoire d'une ligne de service : valeur courante (si fraîche) + mini-barres de l'historique récent. */
function ServiceMetricCell({ value, values, color, floor }: { value: string | null; values: number[]; color: string; floor?: number }) {
  if (value === null) return <span className="font-mono text-slate-500">—</span>;
  return (
    <div className="min-w-0">
      <div className="font-mono text-[11.5px]">{value}</div>
      <MiniBars values={values} color={color} floor={floor} />
    </div>
  );
}
