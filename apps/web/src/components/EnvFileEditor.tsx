import { useState } from "react";
import { Eye, EyeOff } from "lucide-react";
import { type EditedFile, MASKED_VALUE } from "@containerpanel/shared";
import { api, ApiError } from "../lib/api";
import FileEditor from "./FileEditor";
import { Button } from "./ui";

export default function EnvFileEditor({ projectId }: { projectId: string }) {
  const path = `/api/projects/${projectId}/env`;
  const [revealed, setRevealed] = useState(false);
  // Renvoie un texte avec ses vraies valeurs.
  const unmask = async (file: EditedFile) => (await api.post<EditedFile>(`${path}/reveal`, file)).content;

  return (
    <FileEditor
      title=".env"
      path={path}
      rows={10}
      checkable
      placeholder="MA_VARIABLE=valeur"
      loadError="Impossible de charger le .env."
      description={
        <>
          Fichier .env à la racine du projet, lu par docker compose (substitution de variables dans le
          docker-compose.yml, ou via env_file). Les valeurs sensibles restent sur le serveur : laissez{" "}
          <code className="font-mono">{MASKED_VALUE}</code> pour ne pas y toucher, ou remplacez-le par la nouvelle valeur. Redémarrez
          les services concernés pour appliquer un changement.
        </>
      }
      extraActions={({ base, draft, dirty, reload, reveal, onError }) => {
        async function show() {
          try {
            const shown = await unmask(draft);
            // La référence passe elle aussi en clair, sinon la comparaison
            // montrerait chaque secret comme modifié.
            reveal(dirty ? await unmask(base) : shown, shown);
            setRevealed(true);
          } catch (err) {
            onError(err instanceof ApiError ? err.message : "Impossible d'afficher les valeurs.");
          }
        }
        if (draft.content.includes(MASKED_VALUE)) {
          return (
            <Button variant="ghost" size="sm" title="Noté dans le journal d'audit" onClick={show}>
              <Eye size={13} />
              Afficher les valeurs
            </Button>
          );
        }
        return (
          revealed &&
          !dirty && (
            <Button variant="ghost" size="sm" onClick={() => [setRevealed(false), reload()]}>
              <EyeOff size={13} />
              Masquer
            </Button>
          )
        );
      }}
    />
  );
}
