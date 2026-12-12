import { useEffect, useState, type FormEvent } from "react";
import { useNavigate } from "react-router-dom";
import type { GitAccessInput, Project, WordPressWizardResult } from "@containerpanel/shared";
import RepoAccess from "../components/git/RepoAccess";
import { Button, Checkbox, CodeBlock, ErrorText, Field, Input, PageHeader, Segmented, Select, StatusDot } from "../components/ui";
import { api, ApiError } from "../lib/api";

type Mode = "standard" | "wordpress";

export default function NewProject() {
  const [mode, setMode] = useState<Mode>("standard");

  return (
    <div>
      <PageHeader title="Nouveau projet" />
      <div className="mb-4">
        <Segmented
          mono={false}
          options={[
            { value: "standard" as Mode, label: "Projet standard" },
            { value: "wordpress" as Mode, label: "Template : WordPress" },
          ]}
          value={mode}
          onChange={setMode}
          ariaLabel="Type de projet"
        />
      </div>
      {mode === "standard" ? <StandardForm /> : <WordPressForm />}
    </div>
  );
}

function StandardForm() {
  const navigate = useNavigate();
  const [name, setName] = useState("");
  const [repoUrl, setRepoUrl] = useState("");
  const [access, setAccess] = useState<GitAccessInput>({ type: "server" });
  const [parentId, setParentId] = useState("");
  const [isGroup, setIsGroup] = useState(false);
  const [topLevelProjects, setTopLevelProjects] = useState<Project[]>([]);
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    api.get<Project[]>("/api/projects").then((all) => setTopLevelProjects(all.filter((p) => !p.parentId)));
  }, []);

  async function handleCreate(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setCreating(true);
    try {
      const project = await api.post<{ id: string }>("/api/projects", {
        name,
        repoUrl: repoUrl || undefined,
        access: repoUrl ? access : undefined,
        parentId: isGroup ? undefined : parentId || undefined,
        isGroup: isGroup || undefined,
      });
      navigate(`/projects/${project.id}`);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Erreur lors de la création du projet.");
    } finally {
      setCreating(false);
    }
  }

  return (
    <form onSubmit={handleCreate} className="max-w-lg space-y-4 rounded-md border border-slate-800 bg-slate-900 p-5">
      <Field label="Nom du projet" htmlFor="name">
        <Input id="name" required autoFocus placeholder="Mon projet" value={name} onChange={(e) => setName(e.target.value)} />
      </Field>

      <Field
        label="Dépôt Git (optionnel)"
        htmlFor="repoUrl"
        help="Si le dépôt contient déjà un docker-compose.yml, ses services seront détectés automatiquement."
      >
        <Input
          id="repoUrl"
          className="font-mono text-xs"
          placeholder="git@gitlab.com:org/projet.git"
          value={repoUrl}
          onChange={(e) => setRepoUrl(e.target.value)}
        />
      </Field>
      {repoUrl && <RepoAccess repoUrl={repoUrl} access={access} onChange={setAccess} />}

      <div className="space-y-1">
        <Checkbox
          label="Ce projet est un regroupement (parent)"
          checked={isGroup}
          onChange={(e) => {
            setIsGroup(e.target.checked);
            if (e.target.checked) setParentId("");
          }}
        />
        <p className="text-[11.5px] text-slate-400">
          Ex. "acme" qui regroupera "Site web", "API", "Back-office". Vous rattacherez ensuite les sous-projets à
          celui-ci depuis leur propre formulaire de création.
        </p>
      </div>

      {!isGroup && topLevelProjects.length > 0 && (
        <Field
          label="Fait partie de (optionnel)"
          htmlFor="parentId"
          help={'Regroupe ce projet sous un autre dans la liste (ex. "acme").'}
        >
          <Select id="parentId" value={parentId} onChange={(e) => setParentId(e.target.value)}>
            <option value="">— Aucun (projet indépendant) —</option>
            {topLevelProjects.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </Select>
        </Field>
      )}

      {error && <ErrorText pre>{error}</ErrorText>}
      <p className="text-[11.5px] text-slate-400">
        La création provisionne uniquement l'espace du projet (dossier, éventuel clone). Vous ajouterez ensuite un ou
        plusieurs services depuis la page du projet.
      </p>

      <Button type="submit" variant="primary" disabled={creating}>
        {creating ? "Création…" : "Créer"}
      </Button>
    </form>
  );
}

function WordPressForm() {
  const [siteName, setSiteName] = useState("");
  const [domain, setDomain] = useState("");
  const [adminUser, setAdminUser] = useState("admin");
  const [adminPassword, setAdminPassword] = useState("");
  const [adminEmail, setAdminEmail] = useState("");
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<WordPressWizardResult | null>(null);

  async function handleCreate(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setCreating(true);
    try {
      setResult(
        await api.post<WordPressWizardResult>("/api/projects/wordpress", {
          siteName,
          domain,
          adminUser,
          adminPassword,
          adminEmail,
        }),
      );
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Erreur lors du provisionnement WordPress.");
    } finally {
      setCreating(false);
    }
  }

  if (result) return <WordPressRecap result={result} />;

  return (
    <form onSubmit={handleCreate} className="max-w-lg space-y-4 rounded-md border border-slate-800 bg-slate-900 p-5">
      <p className="text-xs text-slate-400">
        Provisionne un site WordPress prêt à l'emploi : conteneurs WordPress + MySQL dédiés, installation
        automatique, route Caddy pour le domaine. Prend une à deux minutes.
      </p>

      <Field label="Nom du site" htmlFor="siteName">
        <Input id="siteName" required autoFocus placeholder="Mon blog" value={siteName} onChange={(e) => setSiteName(e.target.value)} />
      </Field>

      <Field
        label="Domaine (DNS)"
        htmlFor="domain"
        help="Doit déjà pointer vers ce serveur pour que Caddy obtienne un certificat HTTPS."
      >
        <Input
          id="domain"
          required
          className="font-mono text-xs"
          placeholder="blog.example.com"
          value={domain}
          onChange={(e) => setDomain(e.target.value)}
        />
      </Field>

      <Field label="Utilisateur admin WordPress" htmlFor="adminUser">
        <Input id="adminUser" required value={adminUser} onChange={(e) => setAdminUser(e.target.value)} />
      </Field>

      <Field label="Mot de passe admin" htmlFor="adminPassword">
        <Input
          id="adminPassword"
          type="password"
          required
          minLength={8}
          value={adminPassword}
          onChange={(e) => setAdminPassword(e.target.value)}
        />
      </Field>

      <Field label="Email admin" htmlFor="adminEmail">
        <Input id="adminEmail" type="email" required value={adminEmail} onChange={(e) => setAdminEmail(e.target.value)} />
      </Field>

      {error && <ErrorText>{error}</ErrorText>}

      <Button type="submit" variant="primary" disabled={creating}>
        {creating ? "Provisionnement… (peut prendre une minute)" : "Créer le site WordPress"}
      </Button>
    </form>
  );
}

function WordPressRecap({ result }: { result: WordPressWizardResult }) {
  const navigate = useNavigate();

  return (
    <div className="max-w-lg space-y-4 rounded-md border border-ok/35 bg-slate-900 p-5">
      <div>
        <StatusDot tone="ok">Site WordPress prêt</StatusDot>
        <a
          href={result.siteUrl}
          target="_blank"
          rel="noreferrer"
          className="mt-1 block font-mono text-[13px] text-accent hover:underline"
        >
          {result.siteUrl}
        </a>
      </div>

      <div className="space-y-1">
        <div className="text-2xs uppercase tracking-wider text-slate-400">Accès admin</div>
        <CodeBlock>
          {`URL : ${result.siteUrl}/wp-admin
Utilisateur : ${result.adminUser}
Mot de passe : ${result.adminPassword}
Email : ${result.adminEmail}`}
        </CodeBlock>
      </div>

      <div className="space-y-1">
        <div className="text-2xs uppercase tracking-wider text-slate-400">Base de données</div>
        <CodeBlock>
          {`Hôte : ${result.dbHost}
Base : ${result.dbName}
Utilisateur : ${result.dbUser}
Mot de passe : ${result.dbPassword}
Mot de passe root : ${result.dbRootPassword}`}
        </CodeBlock>
      </div>

      <p className="text-xs text-warn">
        Ces identifiants ne seront plus affichés ensuite — notez-les maintenant (retrouvables dans le .env du projet).
      </p>

      <Button variant="primary" onClick={() => navigate(`/projects/${result.projectId}`)}>
        Voir le projet
      </Button>
    </div>
  );
}
