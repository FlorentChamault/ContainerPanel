import { useEffect, useState, type FormEvent } from "react";
import type { GitAccessInput, ProjectGit } from "@containerpanel/shared";
import { api, ApiError } from "../../lib/api";
import CopyBlock from "../CopyBlock";
import { Button, ErrorText, Field, Input, Loading, Panel, PanelHeader, StatusDot } from "../ui";
import RepoAccess from "./RepoAccess";

const ACCESS_LABEL: Record<GitAccessInput["type"], string> = {
  server: "dépôt public ou clé SSH du panel",
  "deploy-key": "clé dédiée à ce projet",
  token: "jeton d'accès",
};

/** Réglages Git d'un projet : accès au dépôt et déploiement automatique par webhook. */
export default function GitPanel({ projectId, onRepoChange }: { projectId: string; onRepoChange: (repoUrl: string) => void }) {
  const [git, setGit] = useState<ProjectGit | null>(null);
  const [editing, setEditing] = useState<{ repoUrl: string; access: GitAccessInput } | null>(null);
  const [secret, setSecret] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const load = () => api.get<ProjectGit>(`/api/projects/${projectId}/git`).then(setGit);
    load().catch((err) => setError(err instanceof ApiError ? err.message : "Impossible de lire les réglages Git."));
    // Pour voir arriver la livraison de test du webhook.
    const interval = setInterval(() => load().catch(() => {}), 5000);
    return () => clearInterval(interval);
  }, [projectId]);

  async function run(action: () => Promise<void>) {
    setPending(true);
    setError(null);
    try {
      await action();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "L'opération a échoué.");
    } finally {
      setPending(false);
    }
  }

  function saveAccess(e: FormEvent) {
    e.preventDefault();
    void run(async () => {
      const updated = await api.put<ProjectGit>(`/api/projects/${projectId}/git/access`, editing);
      setGit(updated);
      setEditing(null);
      onRepoChange(updated.repoUrl);
    });
  }

  const enableWebhook = () =>
    run(async () => {
      if (git?.webhook.enabled && !confirm("Créer un nouveau secret ? L'ancien cessera de fonctionner : il faudra le remplacer dans GitHub ou GitLab.")) return;
      const result = await api.post<{ secret: string; git: ProjectGit }>(`/api/projects/${projectId}/git/webhook`);
      setSecret(result.secret);
      setGit(result.git);
    });

  const disableWebhook = () =>
    run(async () => {
      if (!confirm("Désactiver le déploiement automatique ? Son adresse ne répondra plus.")) return;
      setGit(await api.delete<ProjectGit>(`/api/projects/${projectId}/git/webhook`));
      setSecret(null);
    });

  if (!git) return <Panel className="p-3.5">{error ? <ErrorText>{error}</ErrorText> : <Loading />}</Panel>;
  const { webhook } = git;

  return (
    <>
      <Panel>
        <PanelHeader
          title="Dépôt Git"
          actions={
            !editing && (
              <Button size="sm" onClick={() => setEditing({ repoUrl: git.repoUrl, access: { type: "server" } })}>
                Modifier l'accès
              </Button>
            )
          }
        />
        <div className="space-y-3 p-3.5 text-[13px]">
          {editing ? (
            <form onSubmit={saveAccess} className="max-w-2xl space-y-3">
              <Field label="Adresse du dépôt" htmlFor="git-url">
                <Input
                  id="git-url"
                  required
                  className="font-mono text-xs"
                  value={editing.repoUrl}
                  onChange={(e) => setEditing({ ...editing, repoUrl: e.target.value })}
                />
              </Field>
              <RepoAccess repoUrl={editing.repoUrl} access={editing.access} onChange={(access) => setEditing((current) => current && { ...current, access })} />
              <p className="text-[11.5px] text-slate-400">L'accès est testé avant d'être enregistré : s'il échoue, l'ancien reste en place.</p>
              <div className="flex gap-2">
                <Button type="submit" variant="primary" disabled={pending}>
                  {pending ? "Vérification…" : "Enregistrer"}
                </Button>
                <Button variant="ghost" onClick={() => setEditing(null)} disabled={pending}>
                  Annuler
                </Button>
              </div>
            </form>
          ) : (
            <dl className="grid grid-cols-[110px_minmax(0,1fr)] gap-x-3 gap-y-1.5 text-xs">
              <dt className="text-slate-400">Adresse</dt>
              <dd className="break-all font-mono">{git.repoUrl}</dd>
              <dt className="text-slate-400">Branche suivie</dt>
              <dd className="font-mono">{git.branch ?? "aucune"}</dd>
              <dt className="text-slate-400">Version</dt>
              <dd>
                {git.commit ? (
                  <>
                    <span className="font-mono">{git.commit.sha.slice(0, 8)}</span> {git.commit.subject}
                  </>
                ) : (
                  "inconnue"
                )}
              </dd>
              <dt className="text-slate-400">Accès</dt>
              <dd>{ACCESS_LABEL[git.access.type]}</dd>
            </dl>
          )}
          {!editing && git.access.publicKey && <CopyBlock label="Clé publique de ce projet" value={git.access.publicKey} />}
          {error && <ErrorText pre>{error}</ErrorText>}
        </div>
      </Panel>

      <Panel>
        <PanelHeader
          title="Déploiement automatique"
          description="À chaque push sur la branche suivie, le projet est mis à jour sans rien cliquer."
          actions={
            webhook.enabled ? (
              <>
                <Button size="sm" onClick={enableWebhook} disabled={pending}>
                  Nouveau secret
                </Button>
                <Button size="sm" variant="danger" onClick={disableWebhook} disabled={pending}>
                  Désactiver
                </Button>
              </>
            ) : (
              <Button size="sm" variant="primary" onClick={enableWebhook} disabled={pending}>
                Activer
              </Button>
            )
          }
        />
        <div className="space-y-3 p-3.5 text-xs">
          {!webhook.enabled ? (
            <p className="text-slate-400">
              Désactivé. Le panel doit être joignable depuis Internet pour que GitHub, GitLab ou Gitea puisse l'appeler.
            </p>
          ) : (
            <>
              <CopyBlock label="Adresse du webhook" value={`${window.location.origin}${webhook.path}`} />
              {secret && (
                <>
                  <CopyBlock label="Secret (affiché une seule fois)" value={secret} />
                  <ul className="list-disc space-y-1 pl-4 text-slate-400">
                    <li>
                      GitHub : <em>Settings &gt; Webhooks &gt; Add webhook</em>, coller l'adresse et le secret, garder l'évènement « push ».
                    </li>
                    <li>
                      GitLab : <em>Settings &gt; Webhooks</em>, coller l'adresse, mettre le secret dans <em>Secret token</em>, cocher « Push events ».
                    </li>
                    <li>
                      Gitea, Forgejo : <em>Paramètres &gt; Déclencheurs web &gt; Gitea</em>, coller l'adresse et le secret.
                    </li>
                  </ul>
                </>
              )}
              {webhook.lastDelivery ? (
                <p className="text-slate-300">
                  Dernier appel reçu le {new Date(webhook.lastDelivery.at).toLocaleString()} : {webhook.lastDelivery.outcome}
                </p>
              ) : (
                <StatusDot tone="neutral">aucun appel reçu depuis le démarrage du panel</StatusDot>
              )}
            </>
          )}
        </div>
      </Panel>
    </>
  );
}
