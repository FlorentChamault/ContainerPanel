import FileEditor from "./FileEditor";

export default function ComposeFileEditor({ projectId }: { projectId: string }) {
  return (
    <FileEditor
      title="docker-compose.yml"
      path={`/api/projects/${projectId}/compose-file`}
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
  );
}
