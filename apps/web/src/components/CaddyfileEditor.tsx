import FileEditor from "./FileEditor";

export default function CaddyfileEditor() {
  return (
    <FileEditor
      title="Caddyfile principal"
      path="/api/system/caddyfile"
      rows={24}
      saveLabel="Enregistrer et appliquer"
      savedLabel="Appliqué"
      reloadLabel="Recharger depuis le disque"
      loadError="Impossible de charger le Caddyfile."
      description={
        <>
          Config globale de Caddy (fichier de démarrage + blocs additionnels — domaines/redirections qui ne sont pas
          liés à un service précis). Validée avant application ; les erreurs de syntaxe s'affichent ci-dessous sans
          rien casser. Le bloc « ContainerPanel : imports des projets » est géré automatiquement (une ligne{" "}
          <code className="font-mono">import</code> par projet) : il est régénéré à chaque enregistrement, inutile de
          l'éditer.
        </>
      }
    />
  );
}
