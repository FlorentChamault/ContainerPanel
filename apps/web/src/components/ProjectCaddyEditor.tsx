import FileEditor from "./FileEditor";

export default function ProjectCaddyEditor({ projectId }: { projectId: string }) {
  return (
    <FileEditor
      title="containerpanel.caddy"
      path={`/api/projects/${projectId}/caddy`}
      rows={14}
      placeholder={"mon-site.example.com {\n  reverse_proxy 127.0.0.1:PORT\n}"}
      saveLabel="Enregistrer et appliquer"
      savedLabel="Appliqué"
      loadError="Impossible de charger la config Caddy."
      description={
        <>
          Config Caddy du projet (syntaxe Caddyfile, un ou plusieurs blocs de site — ex. un redirect www + le site
          principal). Enregistrée dans le fichier <code className="font-mono">containerpanel.caddy</code> du dossier
          du projet, importé par le Caddyfile principal. Validée avant application ; les erreurs (syntaxe, domaine
          déjà déclaré ailleurs) s'affichent ci-dessous sans rien casser.
        </>
      }
    />
  );
}
