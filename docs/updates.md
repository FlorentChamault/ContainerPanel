# Mises à jour

ContainerPanel se met à jour vers la dernière **version publiée** : un tag git `vX.Y.Z` sur le dépôt d'origin de l'installation. Une installation ne suit jamais `main` automatiquement.

## Pour les utilisateurs

### Depuis le panel

**Admin Area > Mises à jour** affiche la version installée et la dernière version publiée. Quand une nouvelle version existe :

- la sidebar affiche le numéro de version à côté de l'entrée « Mises à jour » ;
- un event *info* « Mise à jour disponible » est créé, une seule fois par version.

Le bouton **Mettre à jour** lance la procédure décrite plus bas. Le panel est indisponible environ une minute ; les conteneurs des projets continuent de tourner.

### En ligne de commande

```bash
sudo /home/containerpanel/containerpanel/scripts/update.sh          # dernière version publiée
sudo /home/containerpanel/containerpanel/scripts/update.sh v0.2.0   # version précise (retour arrière compris)
```

Adaptez le chemin si vous avez installé ailleurs. La commande produit le même résultat que le bouton et fonctionne même si le panel ne répond plus.

### Ce que fait une mise à jour

1. **Vérifications.** Si des fichiers suivis par git ont été modifiés localement, la mise à jour est refusée pour ne pas les écraser.
2. **Récupération des tags** depuis l'origin, puis checkout du tag cible.
3. **`pnpm install` + `pnpm build`.** Ces deux commandes tournent sous l'utilisateur du service, pendant que l'ancienne version tourne encore. Si la compilation échoue, le code précédent est remis en place et le panel n'a jamais été interrompu.
4. **Arrêt de l'API et sauvegarde de la base.** La sauvegarde va dans `data/backups/` ; seules les 5 dernières sont gardées.
5. **Units systemd.** Elles sont regénérées depuis les templates de la nouvelle version (`scripts/containerpanel-*.template`) si ceux-ci ont changé. Les nouveaux déclencheurs (`.path`) sont activés.
6. **Redémarrage et contrôle de santé** sur `/health`.
7. **Retour arrière automatique.** Si la nouvelle version ne démarre pas, le code, la base et les units précédents sont restaurés, puis l'ancienne version redémarre.

Le déroulement est visible dans le panel. Il est aussi écrit dans `data/update/update.log` et dans `data/update/status.json`.

### Prérequis

- **Accès au dépôt.** L'utilisateur du service (`containerpanel`) doit pouvoir lire l'origin du dépôt. Pour un dépôt public cloné en HTTPS, il n'y a rien à faire. Pour un dépôt privé, il faut une clé de déploiement pour cet utilisateur.
- **Déclencheur systemd.** Le bouton a besoin de `containerpanel-update.path`, installé par `scripts/install.sh`. Pour une installation antérieure, installez-le une fois à la main (voir plus bas).
- **Après une mise à jour depuis la v0.3.1 ou avant**, lancez une fois `sudo scripts/install-units.sh` : l'ancien `update.sh` n'installe pas les déclencheurs ajoutés ensuite (redémarrage de Caddy depuis Admin Area > Services).

### Désactiver la vérification

Dans `.env` :

```bash
UPDATE_CHECK=false               # plus aucune vérification
UPDATE_CHECK_INTERVAL_HOURS=6    # fréquence, 6 h par défaut
```

La vérification se résume à un `git ls-remote --tags origin`. Aucune information sur l'installation n'est envoyée.

### Installer les déclencheurs sur une installation existante

```bash
cd /home/containerpanel/containerpanel   # dossier d'installation
sudo scripts/install-units.sh
```

Le script installe toutes les units depuis `scripts/containerpanel-*.template`, active l'API et les déclencheurs (`.path`). Il retire aussi l'ancienne règle `/etc/sudoers.d/containerpanel-caddy`, devenue inutile.

## Comment c'est construit

- **Le panel n'a aucun privilège supplémentaire.** Le service API tourne avec `NoNewPrivileges=true` et `ProtectSystem=strict` : il ne peut ni utiliser `sudo`, ni écrire hors de `data/`, ni démarrer une unit. Pour demander une mise à jour, il écrit seulement `data/update/request`. La path unit `containerpanel-update.path` démarre alors `containerpanel-update.service`, qui exécute `scripts/update.sh` en root. Le script supprime la demande dès son lancement. Le bouton « Redémarrer » de Caddy (Admin Area > Services) suit le même principe : `data/caddy-restart/request`, puis `containerpanel-caddy-restart.path` et `containerpanel-caddy-restart.service`, qui ne fait que `systemctl restart caddy`.
- **Le panel ne peut pas modifier le script.** Le dépôt est en lecture seule pour le processus sandboxé. La configuration git (`.git/config`, donc l'URL d'origin) l'est aussi. Le panel ne choisit ni la version, ni la source : le script prend toujours le plus grand tag `vX.Y.Z` de l'origin.
- **`update.sh` s'exécute depuis une copie temporaire.** Le checkout réécrit le fichier pendant que bash le lit.
- **Migrations de base versionnées.** Elles vivent dans `apps/api/src/db/migrate.ts` et sont numérotées par `PRAGMA user_version`. Chaque migration tourne dans une transaction.
  - L'API refuse de démarrer sur une base plus récente que son code : c'est le cas d'un retour arrière du code sans la base, et c'est pour ça que le script restaure la sauvegarde.
  - Une migration publiée n'est jamais modifiée, et aucune ne détruit de données.

### Limites connues

- **Front et API désynchronisés pendant le build.** Le build se fait sur place, dans le dossier d'installation. Pendant la compilation (10 à 20 s), Caddy peut servir le front de la nouvelle version alors que l'ancienne API tourne encore. Si la compilation échoue, le front précédent est recompilé.
- **Pas de retour arrière vers un schéma plus ancien.** Revenir à une version dont le schéma de base est plus ancien (`update.sh v0.1.0` après une migration) échoue proprement : l'ancienne version refuse la base, et le script la remet en place. Il faut alors restaurer à la main une sauvegarde de `data/backups/` faite avec cette version.

## Pour les mainteneurs : publier une version

1. **Migrations.** Si le schéma change, ajoutez une migration à la fin de `MIGRATIONS` (`apps/api/src/db/migrate.ts`). Ne modifiez jamais une migration déjà publiée.
2. **Numéro de version.** Montez-le dans les quatre `package.json` (racine, `apps/api`, `apps/web`, `packages/shared`) ; l'API lit celui de la racine.
3. **Tag.** La version est publiée sur `main` avec un tag annoté `vX.Y.Z`.

Seuls les tags de la forme exacte `vX.Y.Z` sont proposés : un `v0.2.0-rc1` est ignoré. Les installations voient la nouvelle version à leur prochaine vérification, ou tout de suite via « Vérifier maintenant ».
