import { useEffect, useState, type ReactNode } from "react";
import { api, ApiError } from "../lib/api";
import { Button, ErrorText, Loading, Panel, PanelHeader, StatusDot, TextArea } from "./ui";

/**
 * Éditeur d'un fichier texte exposé par l'API en `GET`/`PUT { content }` (.env, docker-compose.yml,
 * Caddyfile…). La validation éventuelle se fait côté API ; l'erreur renvoyée est affichée telle quelle.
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
}) {
  const [content, setContent] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);

  async function load() {
    setError(null);
    try {
      const data = await api.get<{ content: string }>(path);
      setContent(data.content);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : loadError);
    }
  }

  useEffect(() => {
    load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [path]);

  async function handleSave() {
    if (content === null) return;
    setError(null);
    setSaved(false);
    setSaving(true);
    try {
      await api.put(path, { content });
      setSaved(true);
      setTimeout(() => setSaved(false), 3000);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Erreur lors de l'enregistrement.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <Panel>
      <PanelHeader
        title={title}
        actions={
          content !== null && (
            <>
              {saved && <StatusDot tone="ok">{savedLabel}</StatusDot>}
              <Button variant="ghost" size="sm" onClick={load}>
                {reloadLabel}
              </Button>
              <Button variant="primary" size="sm" onClick={handleSave} disabled={saving}>
                {saving ? "Enregistrement…" : saveLabel}
              </Button>
            </>
          )
        }
      />
      <div className="space-y-2.5 p-3.5">
        <p className="text-xs text-slate-400">{description}</p>
        {content === null ? (
          error ? <ErrorText pre>{error}</ErrorText> : <Loading />
        ) : (
          <>
            <TextArea
              rows={rows}
              value={content}
              onChange={(e) => setContent(e.target.value)}
              spellCheck={false}
              placeholder={placeholder}
            />
            {error && <ErrorText pre>{error}</ErrorText>}
          </>
        )}
      </div>
    </Panel>
  );
}
