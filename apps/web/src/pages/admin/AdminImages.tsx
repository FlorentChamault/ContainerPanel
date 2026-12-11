import { useEffect, useState } from "react";
import type { DockerImageSummary } from "@containerpanel/shared";
import { Trash2 } from "lucide-react";
import { Button, EmptyState, ErrorText, IconButton, Loading, PageHeader, Panel, PanelHeader, Table, Td, Th, Tr } from "../../components/ui";
import { api, ApiError } from "../../lib/api";
import { formatBytes } from "../../lib/format";

export default function AdminImages() {
  const [images, setImages] = useState<DockerImageSummary[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState<string | null>(null);
  const [pruning, setPruning] = useState(false);

  async function load() {
    setError(null);
    try {
      setImages(await api.get<DockerImageSummary[]>("/api/system/images"));
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Impossible de charger les images.");
    }
  }

  useEffect(() => {
    load();
  }, []);

  async function handlePrune() {
    setError(null);
    setPruning(true);
    try {
      await api.post("/api/system/images/prune");
      await load();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Échec du nettoyage.");
    } finally {
      setPruning(false);
    }
  }

  async function handleRemove(id: string) {
    if (!confirm(`Supprimer l'image ${id} ?`)) return;
    setError(null);
    setPending(id);
    try {
      await api.delete(`/api/system/images/${id}`);
      await load();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Échec de la suppression.");
    } finally {
      setPending(null);
    }
  }

  return (
    <div className="space-y-3">
      <PageHeader title="Images" />
      <p className="text-xs text-slate-400">
        Toutes les images Docker de la machine, tous projets confondus. Le nettoyage ne retire que les images
        « dangling » (non taggées, laissées par des rebuilds) — jamais une image encore référencée par un service.
      </p>

      {error && <ErrorText>{error}</ErrorText>}

      {images === null ? (
        <Loading />
      ) : (
        <Panel>
          <PanelHeader
            title={`${images.length} image${images.length > 1 ? "s" : ""}`}
            actions={
              <Button
                size="sm"
                onClick={handlePrune}
                disabled={pruning}
                title="docker image prune -f (images non taggées uniquement)"
              >
                {pruning ? "Nettoyage…" : "Nettoyer les images inutilisées"}
              </Button>
            }
          />
          {images.length === 0 ? (
            <EmptyState>Aucune image.</EmptyState>
          ) : (
            <Table>
              <thead>
                <tr>
                  <Th>Image</Th>
                  <Th>ID</Th>
                  <Th>Taille</Th>
                  <Th>Créée</Th>
                  <Th className="w-10" />
                </tr>
              </thead>
              <tbody>
                {images.map((img) => (
                  <Tr key={img.id}>
                    <Td className="font-mono text-[11.5px]">
                      {img.repository}:{img.tag}
                    </Td>
                    <Td className="font-mono text-[11px] text-slate-400">{img.id.replace("sha256:", "").slice(0, 12)}</Td>
                    <Td className="whitespace-nowrap font-mono text-[11.5px]">{formatBytes(img.sizeBytes)}</Td>
                    <Td className="text-slate-400">{img.createdSince}</Td>
                    <Td className="text-right">
                      <IconButton
                        label={`Supprimer l'image ${img.repository}:${img.tag}`}
                        tone="danger"
                        onClick={() => handleRemove(img.id)}
                        disabled={pending === img.id}
                      >
                        <Trash2 size={14} />
                      </IconButton>
                    </Td>
                  </Tr>
                ))}
              </tbody>
            </Table>
          )}
        </Panel>
      )}
    </div>
  );
}
