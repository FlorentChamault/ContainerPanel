import { useCallback, useEffect, useState, type ReactNode } from "react";
import type { EditedFile, FileCheck } from "@containerpanel/shared";
import { api, ApiError } from "../lib/api";
import FileDiff from "./FileDiff";
import { Button, ErrorText, Loading, Panel, PanelHeader, StatusDot, TextArea } from "./ui";

/**
 * Éditeur d'un fichier texte exposé par l'API en `GET`/`PUT` (.env, docker-compose.yml, Caddyfile…).
 * L'enregistrement passe toujours par une comparaison avec la version du serveur. `checkable` : l'API
 * vérifie le contenu avant (`POST <path>/check`) ; sinon elle le valide à l'enregistrement.
 */
export default function FileEditor({
  title,
  path,
  description,
  rows,
  placeholder,
  saveLabel = "Enregistrer",
  savedLabel = "Enregistré",
  reloadLabel = "Recharger",
  loadError,
  checkable = false,
  extraActions,
}: {
  title: ReactNode;
  path: string;
  description: ReactNode;
  rows: number;
  placeholder?: string;
  saveLabel?: string;
  savedLabel?: string;
  reloadLabel?: string;
  loadError: string;
  checkable?: boolean;
  /** Boutons propres à un fichier (ex. afficher les secrets du .env). */
  extraActions?: (editor: {
    base: EditedFile;
    draft: EditedFile;
    dirty: boolean;
    reload: () => Promise<void>;
    /** Change le texte affiché sans le compter comme une modification. */
    reveal: (base: string, draft: string) => void;
    onError: (message: string) => void;
  }) => ReactNode;
}) {
  // Version du serveur telle qu'affichée : la référence de la comparaison.
  const [base, setBase] = useState<EditedFile | null>(null);
  const [content, setContent] = useState("");
  const [check, setCheck] = useState<FileCheck | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);

  const load = useCallback(async () => {
    setError(null);
    setCheck(null);
    try {
      const file = await api.get<EditedFile>(path);
      setBase(file);
      setContent(file.content);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : loadError);
    }
  }, [path, loadError]);

  useEffect(() => {
    load();
  }, [load]);

  async function run(action: () => Promise<void>, fallback: string) {
    setError(null);
    setPending(true);
    try {
      await action();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : fallback);
    } finally {
      setPending(false);
    }
  }

  const dirty = base !== null && content !== base.content;
  const reviewing = check !== null;

  const review = () =>
    run(async () => {
      setSaved(false);
      setCheck(checkable ? await api.post<FileCheck>(`${path}/check`, { content, version: base!.version }) : { error: null, warnings: [] });
    }, "Impossible de vérifier le fichier.");

  const save = () =>
    run(async () => {
      const file = await api.put<EditedFile>(path, { content, version: base!.version });
      setBase(file);
      setContent(file.content);
      setCheck(null);
      setSaved(true);
      setTimeout(() => setSaved(false), 3000);
    }, "Erreur lors de l'enregistrement.");

  function reload() {
    if (dirty && !confirm("Abandonner vos modifications ?")) return;
    return load();
  }

  return (
    <Panel>
      <PanelHeader
        title={title}
        actions={
          base !== null && (
            <>
              {saved && <StatusDot tone="ok">{savedLabel}</StatusDot>}
              {reviewing ? (
                <>
                  <Button variant="ghost" size="sm" onClick={() => [setCheck(null), setError(null)]} disabled={pending}>
                    Continuer l'édition
                  </Button>
                  <Button variant="primary" size="sm" onClick={save} disabled={pending || check.error !== null}>
                    {pending ? "Enregistrement…" : saveLabel}
                  </Button>
                </>
              ) : (
                <>
                  {extraActions?.({
                    base,
                    draft: { content, version: base.version },
                    dirty,
                    reload: load,
                    reveal: (newBase, draft) => {
                      setError(null);
                      setBase({ ...base, content: newBase });
                      setContent(draft);
                    },
                    onError: setError,
                  })}
                  <Button variant="ghost" size="sm" onClick={reload}>
                    {reloadLabel}
                  </Button>
                  <Button variant="primary" size="sm" onClick={review} disabled={pending || !dirty}>
                    {pending ? "Vérification…" : "Vérifier les changements"}
                  </Button>
                </>
              )}
            </>
          )
        }
      />
      <div className="space-y-2.5 p-3.5">
        <p className="text-xs text-slate-400">{description}</p>
        {base === null ? (
          error ? <ErrorText pre>{error}</ErrorText> : <Loading />
        ) : (
          <>
            {reviewing ? (
              <>
                {check.error !== null && <ErrorText pre>{check.error}</ErrorText>}
                {check.warnings.map((w) => (
                  <p key={w} className="text-[13px] text-warn">
                    {w}
                  </p>
                ))}
                <FileDiff before={base.content} after={content} />
              </>
            ) : (
              <TextArea
                rows={rows}
                value={content}
                onChange={(e) => setContent(e.target.value)}
                spellCheck={false}
                placeholder={placeholder}
                aria-label={typeof title === "string" ? title : undefined}
              />
            )}
            {error && <ErrorText pre>{error}</ErrorText>}
          </>
        )}
      </div>
    </Panel>
  );
}
