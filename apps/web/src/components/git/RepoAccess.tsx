import { useState } from "react";
import type { GitAccessInput, GitKey, RepoCheck } from "@containerpanel/shared";
import { api, ApiError } from "../../lib/api";
import CopyBlock from "../CopyBlock";
import SshKeyBox from "../SshKeyBox";
import { Button, ErrorText, Field, Input, Segmented, StatusDot } from "../ui";

const MODES: { value: GitAccessInput["type"]; label: string }[] = [
  { value: "server", label: "Public ou clé du panel" },
  { value: "deploy-key", label: "Clé dédiée" },
  { value: "token", label: "Jeton d'accès" },
];

const isHttp = (url: string) => /^https?:\/\//i.test(url.trim());

/** Comment le panel lit un dépôt : clé SSH commune, clé propre au projet ou jeton HTTPS. Teste l'accès à la demande. */
export default function RepoAccess({
  repoUrl,
  access,
  onChange,
}: {
  repoUrl: string;
  access: GitAccessInput;
  onChange: (access: GitAccessInput) => void;
}) {
  const [key, setKey] = useState<GitKey | null>(null);
  const [check, setCheck] = useState<RepoCheck | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  function change(next: GitAccessInput) {
    setCheck(null);
    setError(null);
    onChange(next);
  }

  async function run(action: () => Promise<void>) {
    setPending(true);
    setError(null);
    setCheck(null);
    try {
      await action();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "L'opération a échoué.");
    } finally {
      setPending(false);
    }
  }

  const createKey = () =>
    run(async () => {
      const created = key ?? (await api.post<GitKey>("/api/git/keys"));
      setKey(created);
      onChange({ type: "deploy-key", keyId: created.id });
    });

  function selectMode(mode: GitAccessInput["type"]) {
    if (mode === "server") change({ type: "server" });
    else if (mode === "token") change({ type: "token", token: "" });
    else void createKey();
  }

  const ready = repoUrl.trim().length > 2 && (access.type !== "token" || access.token !== "");

  return (
    <div className="space-y-2.5 rounded-md border border-slate-800 bg-slate-950/50 p-3">
      <div className="space-y-1">
        <div className="text-xs text-slate-400">Accès au dépôt</div>
        <Segmented mono={false} options={MODES} value={access.type} onChange={selectMode} ariaLabel="Accès au dépôt" />
      </div>

      {access.type === "server" && !isHttp(repoUrl) && <SshKeyBox collapsedByDefault />}

      {access.type === "deploy-key" && key && (
        <>
          <p className="text-[11.5px] text-slate-400">
            Ajoutez cette clé au dépôt, en lecture seule : GitHub, <em>Settings &gt; Deploy keys</em> ; GitLab,{" "}
            <em>Settings &gt; Repository &gt; Deploy keys</em>. Elle ne sert qu'à ce projet, et demande l'adresse SSH du dépôt (git@…).
          </p>
          <CopyBlock value={key.publicKey} />
        </>
      )}

      {access.type === "token" && (
        <>
          <p className="text-[11.5px] text-slate-400">
            Jeton limité à la lecture de ce dépôt (GitHub : <em>Contents, read-only</em> ; GitLab : <em>read_repository</em>), avec l'adresse
            en https://. Il reste sur ce serveur, hors de la base de données et du dossier du projet.
          </p>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Jeton" htmlFor="git-token">
              <Input
                id="git-token"
                type="password"
                autoComplete="off"
                className="font-mono text-xs"
                value={access.token}
                onChange={(e) => change({ ...access, token: e.target.value })}
              />
            </Field>
            <Field label="Nom d'utilisateur (optionnel)" htmlFor="git-username">
              <Input
                id="git-username"
                autoComplete="off"
                className="font-mono text-xs"
                placeholder="seulement pour un deploy token"
                value={access.username ?? ""}
                onChange={(e) => change({ ...access, username: e.target.value || undefined })}
              />
            </Field>
          </div>
        </>
      )}

      <div className="flex flex-wrap items-center gap-3">
        <Button
          size="sm"
          disabled={pending || !ready}
          onClick={() => run(async () => setCheck(await api.post<RepoCheck>("/api/git/check", { repoUrl, access })))}
        >
          {pending ? "Un instant…" : "Tester l'accès"}
        </Button>
        {check?.ok && <StatusDot tone="ok">accès OK{check.branch && ` · branche ${check.branch}`}</StatusDot>}
      </div>
      {(error ?? check?.error) && <ErrorText pre>{error ?? check?.error}</ErrorText>}
    </div>
  );
}
