# Reverse proxy — Caddy (natif)

Caddy tourne **nativement** sur l'hôte (paquet apt officiel, service systemd
`caddy`), au même titre que l'API — pas de conteneur. Conséquence directe :
Caddy n'est plus sur un réseau Docker partagé avec les conteneurs de projet,
il ne peut donc pas résoudre `container_name:port` via le DNS embarqué de
Docker.

**Chaque projet publie son port applicatif sur `127.0.0.1:<port>` uniquement**
(jamais `0.0.0.0`, pour ne pas court-circuiter le proxy). Caddy route ensuite
vers `127.0.0.1:<port>`. Le port est alloué par le backend dans la plage
`PROJECT_PORT_RANGE_START`–`PROJECT_PORT_RANGE_END` (voir `.env.example`).

## Bootstrap vs. dynamique

- `proxy/Caddyfile.template` définit uniquement le strict nécessaire au
  démarrage : binding de l'Admin API en loopback (`127.0.0.1:2019`, jamais
  exposée publiquement) et le site du panel lui-même (`PANEL_DOMAIN`,
  fichiers statiques du build React + reverse proxy `/api/*` vers l'API en
  local).
- La config Caddy de chaque **projet** vit dans son propre dossier, dans
  `data/projects/<slug>/containerpanel.caddy` (ou
  `data/projects/<parent>/<slug>/containerpanel.caddy` pour un sous-projet),
  éditable depuis l'onglet Caddy du projet. Le Caddyfile principal
  l'importe via un bloc délimité par des marqueurs, régénéré par l'API à
  chaque création/suppression/déplacement de projet :

  ```
  # >>> ContainerPanel : imports des projets (bloc géré automatiquement, ne pas éditer) >>>
  import /home/containerpanel/containerpanel/data/projects/mon-projet/containerpanel.caddy
  # <<< ContainerPanel <<<
  ```

  Tout le reste du fichier appartient à l'admin. Chaque écriture est validée
  par `/adapt` (qui résout aussi les imports) avant d'être persistée puis
  appliquée par `/load`. Caddy relit tout depuis le disque au démarrage :
  un `systemctl restart caddy` ne perd plus rien.
- Le fichier s'appelle `containerpanel.caddy` et non `Caddyfile` pour ne pas
  entrer en collision avec un `Caddyfile` versionné dans le dépôt cloné. Il
  est ajouté à `.git/info/exclude`, sinon `pullRepo` le verrait comme une
  modification locale et refuserait de rafraîchir.
- Un même domaine ne peut être déclaré qu'une fois : s'il est à la fois dans
  le Caddyfile principal et dans un projet, Caddy refuse la config
  (`ambiguous site definition`), et rien n'est écrit.
- TLS automatique (Let's Encrypt) géré nativement par Caddy dès qu'un domaine
  public est ajouté à la config, aucune étape manuelle.
