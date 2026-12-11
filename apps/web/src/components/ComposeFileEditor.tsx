import FileEditor from "./FileEditor";

export default function ComposeFileEditor({ projectId }: { projectId: string }) {
  return (
    <FileEditor
      title="docker-compose.yml"
      path={`/api/projects/${projectId}/compose-file`}
      rows={18}
      loadError="Impossible de charger le docker-compose.yml."
      description={
        <>
          docker-compose.yml du projet, édité directement. Validé (docker compose config) avant écriture — le fichier
          précédent est restauré si la nouvelle version est invalide. Le changement ne s'applique aux conteneurs qu'au
          prochain démarrage/redémarrage.
        </>
      }
    />
  );
}
