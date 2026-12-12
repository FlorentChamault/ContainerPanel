# Installation

Le panel (API + Caddy) tourne **nativement** sur l'hôte (systemd + paquets
apt) — pas en conteneur. Docker reste nécessaire, mais uniquement pour faire
tourner les **projets gérés** (PHP/Node/Python/Static), pas ContainerPanel
lui-même.

## Pré-requis

- Ubuntu 22.04+/24.04 ou Debian 11+/12+, accès root (sudo).
- Un serveur avec les ports 80 et 443 accessibles depuis Internet (pour
  Let's Encrypt via Caddy).
- Un nom de domaine pour le panel (ex. `containerpanel.example.com`)
  pointant (A/AAAA) vers l'IP du serveur **avant** l'installation, sinon la
  validation TLS automatique échouera.

## Installation automatique

```bash
git clone https://github.com/FlorentChamault/ContainerPanel.git /tmp/containerpanel-src
cd /tmp/containerpanel-src
sudo CONTAINERPANEL_DOMAIN=containerpanel.example.com ./scripts/install.sh
```

Clonez en **HTTPS** (pas en SSH) : le dépôt copié dans le dossier
d'installation garde cette adresse comme origin, et l'utilisateur système
`containerpanel` doit pouvoir y lire les nouvelles versions sans clé pour que
les mises à jour fonctionnent.

Le script :
1. Installe Docker Engine + le plugin Compose (pour les projets gérés).
2. Installe Node.js 20, pnpm (via corepack), et Caddy (dépôt apt officiel).
3. Crée l'utilisateur système dédié `containerpanel` (home
   `/home/containerpanel`, membre du groupe `docker`, sans login interactif).
4. Clone/actualise ContainerPanel dans `/home/containerpanel/containerpanel`.
5. Génère `.env` (secret de session aléatoire, domaine, chemins).
6. Installe les dépendances et build l'API + le frontend (`pnpm build`).
7. Installe et démarre le service systemd `containerpanel-api`, ainsi que
   les déclencheurs de mise à jour et de redémarrage de Caddy
   (`containerpanel-update.path`, `containerpanel-caddy-restart.path`) via
   `scripts/install-units.sh`.
8. Génère `/etc/caddy/Caddyfile` pour le domaine du panel et recharge Caddy
   (TLS automatique).
9. Ouvre les ports 22/80/443 via `ufw` s'il est actif.

## Après installation

1. Éditer `/home/containerpanel/containerpanel/.env` pour définir
   `ADMIN_EMAIL` / `ADMIN_PASSWORD`.
2. Redémarrer le service : `systemctl restart containerpanel-api`.
3. Accéder au dashboard sur `https://<PANEL_DOMAIN>/`.
4. Activer la double authentification dans **Admin Area > Sécurité** : le panel
   donne un accès complet au serveur (voir [`docs/security.md`](security.md)).

## Commandes utiles

```bash
systemctl status containerpanel-api     # état du service API
journalctl -u containerpanel-api -f     # logs en direct
systemctl status caddy                  # état du reverse proxy
```

## Mise à jour

Depuis le panel : **Admin Area > Mises à jour**. Ou en ligne de commande :

```bash
sudo /home/containerpanel/containerpanel/scripts/update.sh
```

La base est sauvegardée avant chaque mise à jour, et la version précédente est
remise en place automatiquement si la nouvelle ne démarre pas. Détails dans
[`docs/updates.md`](updates.md).
