import { useState, type FormEvent } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { CATALOG, DEFAULT_APP_PORT, DEFAULT_VERSION, TYPE_VERSIONS, type CatalogId, type ProjectType } from "@containerpanel/shared";
import CatalogForm from "../components/CatalogForm";
import SshKeyBox from "../components/SshKeyBox";
import { Button, ErrorText, Field, Input, PageHeader, SectionTitle, Select } from "../components/ui";
import { api, ApiError } from "../lib/api";

const TYPES: { value: ProjectType; label: string; description: string }[] = [
  { value: "php", label: "PHP", description: "php:*-apache" },
  { value: "node", label: "Node.js", description: "node:*-alpine, npm install + node index.js" },
  { value: "python", label: "Python", description: "python:*-slim, pip install + python app.py" },
  { value: "static", label: "Static", description: "nginx:alpine, fichiers HTML/CSS/JS" },
];

export default function AddService() {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const [type, setType] = useState<ProjectType | null>(null);
  const [catalogId, setCatalogId] = useState<CatalogId | null>(null);
  const [name, setName] = useState("");
  const [path, setPath] = useState("");
  const [repoUrl, setRepoUrl] = useState("");
  const [version, setVersion] = useState("");
  const [appPort, setAppPort] = useState("");
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState<string | null>(null);

  function selectType(t: ProjectType) {
    setType(t);
    setVersion(DEFAULT_VERSION[t] ?? "");
    setAppPort(DEFAULT_APP_PORT[t] ? String(DEFAULT_APP_PORT[t]) : "");
  }

  async function handleCreate(e: FormEvent) {
    e.preventDefault();
    if (!type) return;
    setError(null);
    setCreating(true);
    try {
      await api.post(`/api/projects/${id}/services`, {
        name,
        type,
        path: path || undefined,
        repoUrl: repoUrl || undefined,
        version: version || undefined,
        appPort: appPort || undefined,
      });
      navigate(`/projects/${id}`);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Erreur lors de la création du service.");
    } finally {
      setCreating(false);
    }
  }

  if (id && catalogId) return <CatalogForm projectId={id} template={catalogId} onBack={() => setCatalogId(null)} />;

  if (!type) {
    return (
      <div>
        <PageHeader title="Quel service voulez-vous ajouter ?" />
        <SectionTitle hint="votre code, dans un conteneur">Application</SectionTitle>
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
          {TYPES.map((t) => (
            <Choice key={t.value} label={t.label} description={t.description} onClick={() => selectType(t.value)} />
          ))}
        </div>
        <div className="mt-6">
          <SectionTitle hint="prêt à l'emploi, mots de passe générés">Base de données et stockage</SectionTitle>
        </div>
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
          {(Object.keys(CATALOG) as CatalogId[]).map((key) => (
            <Choice key={key} label={CATALOG[key].label} description={CATALOG[key].description} onClick={() => setCatalogId(key)} />
          ))}
        </div>
      </div>
    );
  }

  const versions = TYPE_VERSIONS[type];
  const needsAppPort = DEFAULT_APP_PORT[type] !== undefined;

  return (
    <div>
      <PageHeader title={`Nouveau service ${TYPES.find((t) => t.value === type)?.label}`} />
      <form onSubmit={handleCreate} className="max-w-lg space-y-4 rounded-md border border-slate-800 bg-slate-900 p-5">
        <Field label="Nom du service" htmlFor="name">
          <Input
            id="name"
            required
            autoFocus
            placeholder="web, api, worker..."
            pattern="[a-z0-9-]+"
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
        </Field>

        <Field label="Dossier du code (relatif au projet)" htmlFor="path">
          <Input
            id="path"
            className="font-mono text-xs"
            placeholder={name ? `services/${name}` : "services/<nom>"}
            value={path}
            onChange={(e) => setPath(e.target.value)}
          />
        </Field>

        {versions.length > 0 && (
          <Field label={`Version ${TYPES.find((t) => t.value === type)?.label}`} htmlFor="version">
            <Select id="version" value={version} onChange={(e) => setVersion(e.target.value)}>
              {versions.map((v) => (
                <option key={v} value={v}>
                  {v}
                </option>
              ))}
            </Select>
          </Field>
        )}

        {needsAppPort && (
          <Field label="Port d'écoute de l'appli (dans le conteneur)" htmlFor="appPort">
            <Input
              id="appPort"
              type="number"
              min={1}
              max={65535}
              className="font-mono"
              value={appPort}
              onChange={(e) => setAppPort(e.target.value)}
            />
          </Field>
        )}

        <Field label="Dépôt Git (optionnel)" htmlFor="repoUrl">
          <Input
            id="repoUrl"
            className="font-mono text-xs"
            placeholder="git@gitlab.com:org/service.git"
            value={repoUrl}
            onChange={(e) => setRepoUrl(e.target.value)}
          />
        </Field>
        <SshKeyBox collapsedByDefault />

        {error && <ErrorText>{error}</ErrorText>}

        <div className="flex gap-2 pt-1">
          <Button onClick={() => setType(null)}>Retour</Button>
          <Button type="submit" variant="primary" disabled={creating}>
            {creating ? "Création…" : "Créer"}
          </Button>
        </div>
      </form>
    </div>
  );
}

function Choice({ label, description, onClick }: { label: string; description: string; onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="rounded-md border border-slate-800 bg-slate-900 p-3.5 text-left transition-colors hover:border-accent/60 hover:bg-row-hover"
    >
      <div className="font-semibold">{label}</div>
      <div className="mt-1 font-mono text-[11px] text-slate-400">{description}</div>
    </button>
  );
}
