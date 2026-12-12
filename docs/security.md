# Sécurité du panel

Le panel peut lancer n'importe quel conteneur et modifier la configuration de Caddy. **Un accès au panel équivaut à un accès root au serveur.** Activez la double authentification dès qu'il est joignable depuis Internet.

## Double authentification

**Admin Area > Sécurité > Activer.** Le panel redemande le mot de passe, affiche un QR code à scanner, puis demande un premier code. Toute application TOTP convient : Aegis, 2FAS, Google Authenticator, 1Password, Bitwarden…

- Dix **codes de secours** sont affichés une seule fois. Chacun remplace une fois le code du téléphone. Gardez-les hors du serveur.
- L'activation et la désactivation déconnectent tous les autres appareils.
- Un code déjà utilisé est refusé, même dans ses 30 secondes de validité.

### Téléphone et codes de secours perdus

Avec un accès SSH au serveur, supprimez le réglage. Le mot de passe suffit alors pour se connecter, sans redémarrage :

```bash
sudo rm /home/containerpanel/containerpanel/data/secrets/two-factor.json
```

Réactivez ensuite la double authentification avec le nouveau téléphone.

### « Code incorrect » alors qu'il est bon

Le code dépend de l'heure. Vérifiez que le serveur (`timedatectl`) et le téléphone sont à l'heure : l'écart toléré est de 30 secondes.

## Essais de connexion

- Une adresse IP est bloquée 15 minutes après 5 échecs (mot de passe ou code). En IPv6, c'est tout le bloc /64.
- Après 20 codes faux en 15 minutes, toutes adresses confondues, l'étape du code est bloquée pour tout le monde. Cela n'arrive que si quelqu'un connaît le mot de passe : changez-le.
- Les deux cas créent un event et partent dans les [notifications](notifications.md).

Les compteurs sont en mémoire : `sudo systemctl restart containerpanel-api` les remet à zéro, si vous vous êtes bloqué vous-même.

L'adresse retenue est celle que voit Caddy. Si le serveur est derrière un proxy (Cloudflare, par exemple), tous les visiteurs partagent l'adresse du proxy, sauf si l'option [`trusted_proxies`](https://caddyserver.com/docs/caddyfile/options#trusted-proxies) de Caddy est réglée.

## Journal d'audit

**Admin Area > Sécurité** liste les connexions, les échecs et chaque action faite depuis le panel : date, compte, adresse IP, cible, résultat. Afficher les secrets d'un `.env` ou le mot de passe d'un dépôt de sauvegarde y figure aussi. Ni les mots de passe ni le contenu des fichiers n'y sont notés.

Les entrées sont gardées un an. Elles sont aussi écrites dans journald, où le panel ne peut pas les effacer :

```bash
journalctl -u containerpanel-api -o cat | grep '"msg":"audit"'
```

## Secrets des `.env`

L'éditeur reçoit le fichier avec les valeurs sensibles remplacées par `••••••••`. Une valeur laissée masquée n'est pas modifiée à l'enregistrement. Le bouton « Afficher les valeurs » les demande au serveur, et l'action est notée dans le journal.

Seules les valeurs manifestement sans risque restent visibles (nombres, `true`/`false`, `NODE_ENV`, `*_HOST`, `*_PORT`…) ; dans le doute, une valeur est masquée.

**Limite :** un secret écrit directement dans le `docker-compose.yml` n'est pas masqué. Placez-le dans le `.env` et écrivez `${NOM}` dans le compose.

Les réglages du panel (`ADMIN_PASSWORD`, `SESSION_SECRET`…) ne sont jamais transmis aux projets. Un `docker-compose.yml` qui utilise `${ADMIN_PASSWORD}` reçoit la valeur du `.env` de son projet.

## Demandes venues d'un autre site

Une action envoyée par une page qui n'est pas celle du panel est refusée (403), même si vous êtes connecté et même si cette page est sur un sous-domaine voisin, comme un projet hébergé ici. Si vous placez un autre proxy devant Caddy, il doit conserver l'en-tête `Host` d'origine, sinon toutes les actions sont refusées.

## Terminal et webhooks

- **Terminal :** il donne un shell dans un conteneur, avec les droits de ce conteneur. Chaque ouverture est notée dans le journal d'audit ; les commandes tapées ne le sont pas. Il se ferme quand la session du panel est fermée.
- **Webhooks Git :** `/api/webhooks/git/…` est, avec la connexion, la seule adresse du panel qui répond sans session. Chaque appel doit prouver qu'il connaît le secret du projet, et ne peut que déclencher le déploiement de la branche déjà suivie. Quiconque peut pousser sur cette branche peut exécuter du code sur le serveur : protégez-la dans GitHub ou GitLab.

## Où sont les secrets du panel

Dans `data/secrets/` (double authentification, notifications, jetons Git et secrets de webhook), `data/ssh/` (clés SSH du panel et des projets) et `data/restic/` (sauvegardes), lisibles par le seul utilisateur du panel. Ils sont inclus dans la sauvegarde du panel, qui est chiffrée.
