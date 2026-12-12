import { useEffect, useState } from "react";
import { api } from "../lib/api";
import FileEditor from "./FileEditor";
import { CodeBlock, Panel, PanelHeader } from "./ui";

export default function ComposeFileEditor({ projectId }: { projectId: string }) {
  const path = `/api/projects/${projectId}/compose-file`;
  const [override, setOverride] = useState<string | null>(null);

  useEffect(() => {
    api.get<{ override: string | null }>(path).then(
      (file) => setOverride(file.override),
      () => {},
    );
  }, [path]);

  return (
    <>
      <FileEditor
        title="docker-compose.yml"
        path={path}
        rows={18}
        checkable
        loadError="Impossible de charger le docker-compose.yml."
        description={
          <>
            docker-compose.yml du projet, édité directement. Vérifié par docker compose avant d'être enregistré : un fichier
            invalide ne remplace jamais l'actuel. Le changement s'applique aux conteneurs au prochain démarrage ou rebuild.
          </>
        }
      />
      {override && (
        <Panel>
          <PanelHeader
            title="docker-compose.override.yml"
            description="Chargé en plus du fichier ci-dessus. Le panel y range les services ajoutés à un projet Git, pour ne pas modifier le fichier du dépôt."
          />
          <CodeBlock className="m-3.5">{override}</CodeBlock>
        </Panel>
      )}
    </>
  );
}
