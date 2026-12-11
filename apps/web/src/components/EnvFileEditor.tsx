import FileEditor from "./FileEditor";

export default function EnvFileEditor({ projectId }: { projectId: string }) {
  return (
    <FileEditor
      title=".env"
      path={`/api/projects/${projectId}/env`}
      rows={10}
      placeholder="MA_VARIABLE=valeur"
      loadError="Impossible de charger le .env."
      description={
        <>
          Fichier .env à la racine du projet, lu par docker compose (substitution de variables dans le
          docker-compose.yml, ou via env_file). Redémarrez les services concernés pour appliquer un changement — la
          sauvegarde seule ne touche pas les conteneurs déjà démarrés.
        </>
      }
    />
  );
}
