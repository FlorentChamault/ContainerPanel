import { type FormEvent, useCallback, useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { Plus, RefreshCw } from "lucide-react";
import type { CaddySite, EditedFile, Service } from "@containerpanel/shared";
import { useProjects } from "../hooks/useProjects";
import { api, ApiError } from "../lib/api";
import { extractCaddyDomains } from "../lib/caddyDomains";
import { Button, Checkbox, EmptyState, ErrorText, Field, IconButton, Input, Loading, Panel, PanelHeader, Select, StatusDot, Table, Td, Th, Tr } from "./ui";

const DAY = 86_400_000;
const message = (err: unknown) => (err instanceof ApiError ? err.message : "L'opération a échoué.");

/** Sites servis par Caddy à cet instant, et ajout d'un domaine sans écrire de Caddyfile. */
export default function CaddySites() {
  const { projects, refresh: refreshProjects } = useProjects();
  const [sites, setSites] = useState<CaddySite[] | null>(null);
  const [adding, setAdding] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setError(null);
    try {
      setSites(await api.get<CaddySite[]>("/api/system/caddy/sites"));
    } catch (err) {
      setError(message(err));
    }
  }, []);
  useEffect(() => void load(), [load]);

  const owner = (host: string) =>
    projects.find((p) => extractCaddyDomains(p.caddyConfig).some((d) => d.replace(/^https?:\/\//, "").replace(/(?!^):\d+$/, "") === host));

  return (
    <Panel>
      <PanelHeader
        title="Sites"
        description="Ce que Caddy sert à cet instant, projets et Caddyfile principal réunis."
        actions={
          <>
            {!adding && (
              <Button size="sm" onClick={() => setAdding(true)}>
                <Plus size={13} />
                Ajouter un domaine
              </Button>
            )}
            <IconButton label="Actualiser" onClick={load}>
              <RefreshCw size={14} />
            </IconButton>
          </>
        }
      />
      {adding && (
        <AddSite
          onClose={() => setAdding(false)}
          onAdded={() => {
            setAdding(false);
            void refreshProjects();
            void load();
          }}
        />
      )}
      {error && <div className="p-3.5"><ErrorText>{error}</ErrorText></div>}
      {sites === null ? (
        !error && <div className="p-3.5"><Loading /></div>
      ) : sites.length === 0 ? (
        <EmptyState>Aucun site.</EmptyState>
      ) : (
        <Table>
          <thead>
            <tr>
              <Th>Domaine</Th>
              <Th>Destination</Th>
              <Th>Projet</Th>
              <Th>Certificat</Th>
            </tr>
          </thead>
          <tbody>
            {sites.map((s) => {
              const project = owner(s.host);
              return (
                <Tr key={`${s.host} ${s.https}`}>
                  <Td className="break-all font-mono text-[11.5px]">
                    {/[*:]/.test(s.host) ? s.host : (
                      <a href={`${s.https ? "https" : "http"}://${s.host}`} target="_blank" rel="noreferrer" className="text-accent hover:underline">
                        {s.host}
                      </a>
                    )}
                  </Td>
                  <Td>
                    {s.upstreams.map((u) => (
                      <div key={u.address}>
                        <StatusDot tone={u.up ? "ok" : "crit"}>
                          {u.address}
                          {!u.up && " · ne répond pas"}
                        </StatusDot>
                      </div>
                    ))}
                    {s.redirect && <span className="break-all text-xs text-slate-400">redirige vers {s.redirect}</span>}
                    {s.files && <div className="text-xs text-slate-400">fichiers statiques</div>}
                    {!s.redirect && !s.files && s.upstreams.length === 0 && <span className="text-slate-500">—</span>}
                  </Td>
                  <Td>{project ? <Link to={`/projects/${project.id}`} className="hover:underline">{project.name}</Link> : <span className="text-slate-500">Caddyfile principal</span>}</Td>
                  <Td className="whitespace-nowrap"><Certificate site={s} /></Td>
                </Tr>
              );
            })}
          </tbody>
        </Table>
      )}
    </Panel>
  );
}

function Certificate({ site }: { site: CaddySite }) {
  if (!site.https) return <span className="text-xs text-slate-500">HTTP seul</span>;
  if (/[*:]/.test(site.host)) return <span className="text-slate-500">—</span>;
  if (!site.certificateExpiresAt) return <StatusDot tone="crit">aucun</StatusDot>;
  const days = Math.floor((Date.parse(site.certificateExpiresAt) - Date.now()) / DAY);
  // Caddy renouvelle de lui-même bien avant : en dessous d'une semaine, il n'y arrive pas.
  return <StatusDot tone={days < 0 ? "crit" : days < 7 ? "warn" : "ok"}>{days < 0 ? "expiré" : `encore ${days} j`}</StatusDot>;
}

function AddSite({ onClose, onAdded }: { onClose: () => void; onAdded: () => void }) {
  const { projects } = useProjects();
  const [projectId, setProjectId] = useState("");
  const [services, setServices] = useState<Service[]>([]);
  const [port, setPort] = useState("");
  const [domain, setDomain] = useState("");
  const [www, setWww] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!projectId) return;
    let cancelled = false;
    setServices([]);
    setPort("");
    api.get<Service[]>(`/api/projects/${projectId}/services`).then(
      (all) => {
        if (cancelled) return;
        const reachable = all.filter((s) => s.port !== null);
        setServices(reachable);
        setPort(reachable[0] ? String(reachable[0].port) : "");
      },
      (err) => !cancelled && setError(message(err)),
    );
    return () => {
      cancelled = true;
    };
  }, [projectId]);

  const host = domain.trim().toLowerCase();
  const block = `${host} {\n\tencode zstd gzip\n\treverse_proxy 127.0.0.1:${port}\n}\n${www ? `\nwww.${host} {\n\tredir https://${host}{uri} permanent\n}\n` : ""}`;

  async function submit(e: FormEvent) {
    e.preventDefault();
    setPending(true);
    setError(null);
    try {
      const path = `/api/projects/${projectId}/caddy`;
      const { content, version } = await api.get<EditedFile>(path);
      await api.put(path, { content: content.trim() ? `${content.trimEnd()}\n\n${block}` : block, version });
      onAdded();
    } catch (err) {
      setError(message(err));
      setPending(false);
    }
  }

  return (
    <form onSubmit={submit} className="space-y-3 border-b border-slate-800 p-3.5">
      <div className="grid gap-3 md:grid-cols-3">
        <Field label="Projet" htmlFor="site-project">
          <Select id="site-project" required value={projectId} onChange={(e) => setProjectId(e.target.value)}>
            <option value="">Choisir…</option>
            {projects.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
          </Select>
        </Field>
        <Field label="Service" htmlFor="site-port" help={projectId && services.length === 0 ? "Aucun service ne publie de port." : undefined}>
          <Select id="site-port" required value={port} onChange={(e) => setPort(e.target.value)}>
            {services.map((s) => <option key={s.name} value={String(s.port)}>{s.name} (port {s.port})</option>)}
          </Select>
        </Field>
        <Field label="Domaine" htmlFor="site-domain" help="Il doit déjà pointer vers ce serveur.">
          <Input
            id="site-domain"
            required
            value={domain}
            onChange={(e) => setDomain(e.target.value)}
            placeholder="app.example.com"
            pattern="\s*([A-Za-z0-9]([A-Za-z0-9\-]*[A-Za-z0-9])?\.)+[A-Za-z0-9\-]{2,}\s*"
            title="Un nom de domaine, sans https:// ni chemin"
            className="font-mono"
          />
        </Field>
      </div>
      <Checkbox label="Rediriger aussi www vers ce domaine" checked={www} onChange={(e) => setWww(e.target.checked)} />
      {error && <ErrorText pre>{error}</ErrorText>}
      <div className="flex gap-2">
        <Button type="submit" variant="primary" disabled={pending || !port}>{pending ? "Application…" : "Ajouter et appliquer"}</Button>
        <Button variant="ghost" onClick={onClose} disabled={pending}>Annuler</Button>
      </div>
    </form>
  );
}
