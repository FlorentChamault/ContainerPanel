import { useEffect, useState, type FormEvent } from "react";
import { useNavigate } from "react-router-dom";
import { CATALOG, type CatalogId, type CatalogOptions, type CatalogResult } from "@containerpanel/shared";
import { api, ApiError } from "../lib/api";
import CopyBlock from "./CopyBlock";
import { Button, Checkbox, CodeBlock, ErrorText, Field, Input, PageHeader, Select, StatusDot } from "./ui";

/** Ajout d'un service du catalogue, puis ses informations de connexion. */
export default function CatalogForm({ projectId, template, onBack }: { projectId: string; template: CatalogId; onBack: () => void }) {
  const { label, defaultName, versions } = CATALOG[template];
  const [name, setName] = useState(defaultName);
  const [version, setVersion] = useState(versions[0]);
  const [publish, setPublish] = useState(template === "s3");
  const [shareNetwork, setShareNetwork] = useState(false);
  const [sharedNetwork, setSharedNetwork] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<CatalogResult | null>(null);

  useEffect(() => {
    api.get<CatalogOptions>(`/api/projects/${projectId}/catalog`).then(
      (options) => {
        setSharedNetwork(options.sharedNetwork);
        setShareNetwork(options.sharedNetwork !== null);
      },
      () => {},
    );
  }, [projectId]);

  async function handleCreate(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setCreating(true);
    try {
      setResult(await api.post<CatalogResult>(`/api/projects/${projectId}/catalog`, { template, name, version, publish, shareNetwork }));
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Erreur lors de la création du service.");
    } finally {
      setCreating(false);
    }
  }

  if (result) return <CatalogRecap projectId={projectId} template={template} result={result} />;

  return (
    <div>
      <PageHeader title={`Nouveau service ${label}`} />
      <form onSubmit={handleCreate} className="max-w-lg space-y-4 rounded-md border border-slate-800 bg-slate-900 p-5">
        <Field label="Nom du service" htmlFor="name" help="C'est aussi l'adresse par laquelle les autres services du projet le joignent.">
          <Input id="name" required autoFocus pattern="[a-z][a-z0-9\-]*" maxLength={32} value={name} onChange={(e) => setName(e.target.value)} />
        </Field>
        {versions.length > 1 && (
          <Field label="Version" htmlFor="version">
            <Select id="version" value={version} onChange={(e) => setVersion(e.target.value)}>
              {versions.map((v) => (
                <option key={v} value={v}>
                  {v}
                </option>
              ))}
            </Select>
          </Field>
        )}
        {sharedNetwork && (
          <Checkbox
            label="Accessible aussi depuis les autres projets du regroupement"
            checked={shareNetwork}
            onChange={(e) => setShareNetwork(e.target.checked)}
          />
        )}
        <div className="space-y-1">
          <Checkbox label="Publier sur 127.0.0.1" checked={publish} onChange={(e) => setPublish(e.target.checked)} />
          <p className="ml-[22px] text-[11.5px] text-slate-400">
            {template === "s3"
              ? "Nécessaire pour donner un domaine au stockage ou à sa console avec Caddy."
              : "Seulement pour y accéder depuis votre poste par un tunnel SSH. Inutile pour les services du projet."}{" "}
            Jamais joignable directement depuis Internet.
          </p>
        </div>
        {error && <ErrorText pre>{error}</ErrorText>}
        <div className="flex gap-2 pt-1">
          <Button onClick={onBack} disabled={creating}>
            Retour
          </Button>
          <Button type="submit" variant="primary" disabled={creating}>
            {creating ? "Création… (téléchargement de l'image)" : "Créer et démarrer"}
          </Button>
        </div>
      </form>
    </div>
  );
}

function CatalogRecap({ projectId, template, result }: { projectId: string; template: CatalogId; result: CatalogResult }) {
  const navigate = useNavigate();
  const published = result.ports.filter((p) => p.published);
  const url = result.variables.find((v) => v.name.endsWith("_URL"));
  // Ce qu'un autre service du projet doit recevoir.
  const example = url
    ? `    environment:\n      - DATABASE_URL=\${${url.name}}`.replace("DATABASE_URL", template === "redis" ? "REDIS_URL" : "DATABASE_URL")
    : `    environment:\n${result.variables.map((v) => `      - ${v.name}=\${${v.name}}`).join("\n")}`;

  return (
    <div className="max-w-2xl space-y-4">
      <PageHeader title={`${CATALOG[template].label} : ${result.service}`} />
      {result.startError ? (
        <ErrorText pre>{`Le service est ajouté mais n'a pas démarré :\n${result.startError}`}</ErrorText>
      ) : (
        <StatusDot tone="ok">service créé et démarré</StatusDot>
      )}
      <div className="space-y-3 rounded-md border border-slate-800 bg-slate-900 p-5">
        <p className="text-xs text-slate-400">
          {result.reused
            ? "Le .env du projet contenait déjà ces variables : elles ont été gardées."
            : "Variables ajoutées au .env du projet, où vous les retrouverez."}
        </p>
        {result.variables.map((v) => (
          <CopyBlock key={v.name} label={v.name} value={v.value} />
        ))}
      </div>
      <div className="space-y-3 rounded-md border border-slate-800 bg-slate-900 p-5 text-xs text-slate-400">
        <p>
          Dans ce projet, l'adresse du service est{" "}
          <code className="font-mono text-slate-200">
            {result.host}:{result.ports[0].inside}
          </code>
          .
          {result.sharedHost && (
            <>
              {" "}
              Depuis les autres projets du regroupement :{" "}
              <code className="font-mono text-slate-200">
                {result.sharedHost}:{result.ports[0].inside}
              </code>
              .
            </>
          )}
        </p>
        {published.length > 0 && (
          <p>
            Depuis le serveur :{" "}
            {published.map((p, i) => (
              <span key={p.inside}>
                {i > 0 && ", "}
                {p.label} <code className="font-mono text-slate-200">127.0.0.1:{p.published}{p.path}</code>
              </span>
            ))}
            .
          </p>
        )}
        <div className="space-y-1">
          <p>Pour l'utiliser, ajoutez à un autre service du docker-compose.yml :</p>
          <CodeBlock>{example}</CodeBlock>
        </div>
        <p>
          Service ajouté dans <code className="font-mono text-slate-200">{result.file}</code>.
        </p>
      </div>
      <Button variant="primary" onClick={() => navigate(`/projects/${projectId}`)}>
        Voir le projet
      </Button>
    </div>
  );
}
