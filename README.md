# ContainerPanel

Panel web auto-hébergé pour gérer ses projets Docker personnels (PHP, Node.js, Python, statique) sur un serveur Ubuntu/Debian. Inspiré de CloudPanel, mais orienté conteneurs plutôt que vhosts.

## Fonctionnalités

- **Projets.** Un projet est un dossier avec son `docker-compose.yml` et peut contenir plusieurs services.
  - On le crée vide, à partir d'un modèle par langage, ou depuis un dépôt git. Les dépôts privés s'ouvrent avec une clé de déploiement ou un jeton propre au projet.
  - Les projets peuvent être regroupés sous un projet parent, avec un réseau Docker partagé.
- **Services.**
  - Démarrer, arrêter, redémarrer, reconstruire et supprimer, service par service ou pour toute la stack.
  - Logs en direct, avec recherche, filtre des erreurs, période et export (voir [`docs/maintenance.md`](docs/maintenance.md)).
  - CPU et mémoire par service, images et volumes du projet.
  - Terminal dans le navigateur, pour ouvrir un shell dans un conteneur sans passer par SSH.
- **Déploiement depuis Git.** Un `git push` sur GitHub, GitLab, Gitea ou Forgejo met le projet à jour : seuls les services concernés sont recréés, et chaque déploiement garde son commit, son résultat et son journal (voir [`docs/deployments.md`](docs/deployments.md)).
- **Catalogue de services.** PostgreSQL, MySQL, Redis et stockage S3 en un clic, avec mots de passe générés, volume et healthcheck (voir [`docs/services.md`](docs/services.md)).
- **Tâches planifiées.** Une commande lancée à heures fixes dans un service, avec historique, sortie et alerte en cas d'échec (voir [`docs/tasks.md`](docs/tasks.md)).
- **Domaines et HTTPS.** Chaque projet a son fichier Caddy, importé par le Caddyfile principal. La configuration est validée avant d'être appliquée à chaud, avec un certificat TLS automatique.
- **Édition en ligne** du `.env`, du `docker-compose.yml` et de la configuration Caddy. Chaque fichier est vérifié et comparé à la version actuelle avant d'être enregistré, et les secrets du `.env` restent masqués.
- **Sécurité.** Double authentification (TOTP), blocage après plusieurs échecs de connexion, et journal d'audit des connexions et des actions (voir [`docs/security.md`](docs/security.md)).
- **Supervision.**
  - Tableau de bord système (CPU, mémoire, disque, réseau), historique sur 1, 6 ou 24 h, et trafic réseau par projet.
  - Alertes sur Discord, Slack, Telegram, ntfy ou par e-mail : seuil dépassé, service arrêté ou défaillant, sauvegarde échouée (voir [`docs/notifications.md`](docs/notifications.md)).
- **Recherche rapide** avec ⌘K / Ctrl+K.
- **Rebuild sans coupure.** Le panel affiche le healthcheck Docker de chaque service, et peut attendre que la nouvelle version soit saine avant de basculer le trafic (voir [`docs/healthchecks.md`](docs/healthchecks.md)).
- **Sauvegardes chiffrées et restauration.** Bases (PostgreSQL, MySQL, MariaDB), volumes et fichiers, planifiés vers un stockage S3, Google Drive, Dropbox ou un dossier du serveur (voir [`docs/backups.md`](docs/backups.md)).
- **Entretien du serveur.** Nettoyage des images, du cache et des volumes inutilisés, à la main ou chaque nuit, alertes avant que le disque soit plein, et liste des ports ouverts (voir [`docs/maintenance.md`](docs/maintenance.md)).
- **Mises à jour en un clic.** Elles installent la dernière version publiée. La base est sauvegardée avant, et la version précédente est remise en place automatiquement si la nouvelle ne démarre pas (voir [`docs/updates.md`](docs/updates.md)).

## Architecture

Le panel lui-même tourne **nativement** sur l'hôte, en service systemd, et non dans un conteneur. Docker sert uniquement à faire tourner les projets gérés.

- **API :** Node.js/TypeScript, Fastify, SQLite (Drizzle ORM). Elle pilote Docker par la CLI `docker` / `docker compose`.
- **Interface :** React, Vite et Tailwind CSS. Le build statique est servi par Caddy.
- **Reverse proxy :** Caddy natif, rechargé à chaud via son Admin API.

```
apps/api/        API Fastify
apps/web/        Interface React
packages/shared/ Types et schémas Zod partagés entre l'API et l'interface
templates/       Fichiers de départ par type de projet
proxy/           Caddyfile.template et notes sur l'Admin API de Caddy
scripts/         install.sh, update.sh et units systemd
docs/            Installation, mises à jour
```

## Installation

Ubuntu 22.04+ ou Debian 11+, avec un nom de domaine qui pointe déjà vers le serveur :

```bash
git clone https://github.com/FlorentChamault/ContainerPanel.git /tmp/containerpanel-src
cd /tmp/containerpanel-src
sudo CONTAINERPANEL_DOMAIN=panel.example.com ./scripts/install.sh
```

Le script installe Docker Engine avec le plugin Compose, Node.js 20, pnpm et Caddy. Il crée l'utilisateur système `containerpanel`, compile le panel, puis l'expose en HTTPS. Le détail et les étapes qui suivent l'installation sont dans [`docs/INSTALL.md`](docs/INSTALL.md).

## Développement

```bash
pnpm install
cp .env.example .env    # SESSION_SECRET (32 caractères min.), ADMIN_EMAIL, ADMIN_PASSWORD
pnpm dev:api            # http://127.0.0.1:3000
pnpm dev:web            # http://localhost:5173
pnpm typecheck && pnpm test && pnpm build
```

Les tests (Vitest) tournent avec une base SQLite temporaire, sans démon Docker ni Caddy. Ils demandent `git` et `ssh-keygen`. Ceux qui vérifient un `docker-compose.yml` demandent la commande `docker compose` et sont ignorés si elle est absente.

## Licence

ContainerPanel est distribué sous licence [GNU AGPL-3.0](LICENSE). Vous pouvez l'utiliser, le modifier et le redistribuer. Si vous proposez une version modifiée à d'autres utilisateurs au travers d'un réseau, vous devez leur donner accès à son code source.

Copyright (C) 2026 FlorentChamault
