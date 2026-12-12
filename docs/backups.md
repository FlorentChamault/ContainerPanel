# Sauvegardes et restauration

ContainerPanel sauvegarde vos projets avec [restic](https://restic.net) : chiffré, dédupliqué, vers un stockage compatible S3, Google Drive, Dropbox ou un dossier du serveur. Rien à installer : restic tourne dans un conteneur Docker, le temps de l'opération.

## Mise en route

1. Dans **Admin Area > Backups**, ajoutez une destination : Cloudflare R2, Backblaze B2, Scaleway, AWS, un autre service compatible S3, [Google Drive ou Dropbox](#google-drive-et-dropbox), ou un dossier du serveur.
2. **Copiez le mot de passe du dépôt hors du serveur.** Les sauvegardes sont chiffrées avec lui. Si vous perdez le serveur et ce mot de passe, elles sont illisibles, pour vous comme pour nous.
3. Activez la planification et choisissez combien de sauvegardes conserver.
4. Lancez « Tout sauvegarder » une première fois et vérifiez le résultat.

Chaque sauvegarde est envoyée à toutes les destinations actives. Un dossier sur le même disque que vos projets protège d'une erreur de manipulation, pas d'une panne : ajoutez au moins une destination distante.

## Google Drive et Dropbox

Le panel se connecte avec **votre propre application** Google ou Dropbox, gratuite et à créer une seule fois : aucun intermédiaire n'a accès à vos fichiers. Il doit être ouvert par son domaine en HTTPS. L'adresse de redirection à recopier est affichée dans le formulaire ; elle a la forme `https://<votre panel>/admin/backups`.

**Google Drive**

1. Sur [console.cloud.google.com](https://console.cloud.google.com), créez un projet et activez l'**API Google Drive**.
2. Dans **Google Auth Platform**, configurez l'application en type **Externe**, puis, dans **Audience**, publiez-la **En production**. En mode « Test », Google coupe l'accès au bout de 7 jours et les sauvegardes s'arrêtent.
3. Dans **Clients**, créez un client de type **Application Web** avec l'adresse de redirection, puis copiez son ID et son code secret dans le panel.

Le panel ne demande que l'accès aux fichiers qu'il crée (`drive.file`) : il ne peut pas lire le reste de votre Drive.

**Dropbox**

1. Sur [dropbox.com/developers/apps](https://www.dropbox.com/developers/apps), créez une application **Scoped access**, accès **App folder** : elle ne voit que son propre dossier.
2. Onglet **Permissions** : cochez `account_info.read`, `files.metadata.read`, `files.metadata.write`, `files.content.read` et `files.content.write`, puis **Submit**. À faire avant de vous connecter.
3. Onglet **Settings** : ajoutez l'adresse de redirection, puis copiez l'App key et l'App secret dans le panel.

À savoir :

- Ces services sont plus lents qu'un stockage S3 et limitent le nombre de requêtes. Pour plusieurs dizaines de gigaoctets, préférez R2 ou B2.
- Si l'accès est révoqué ou expire, les sauvegardes échouent et vous êtes prévenu. Utilisez alors **Reconnecter** à côté de la destination : le dépôt et son mot de passe ne changent pas.
- Ne renommez pas et ne triez pas les fichiers du dossier : le dépôt deviendrait illisible.
- La première connexion construit une petite image Docker (restic et rclone), puis crée le dépôt : comptez quelques minutes.

## Ce qui est sauvegardé

| Élément | Méthode |
| --- | --- |
| Dossier du projet (code, `.env`, `docker-compose.yml`, config Caddy) | Copie, sans `node_modules`, `.venv`, `__pycache__`, `.pnpm-store`, `.turbo` ni `.next/cache` |
| PostgreSQL (dont PostGIS, pgvector, TimescaleDB), MySQL, MariaDB en marche | Dump à chaud avec les outils du conteneur, toutes les bases du serveur, sans interruption |
| Base de données arrêtée | Copie de son volume |
| Autres volumes nommés | Copie à chaud ; chacun peut être exclu |
| Le panel (base, `.env`, Caddyfile, clés SSH, accès Git des projets, réglages des sauvegardes, des notifications et de la double authentification) | Copie, activable dans la planification |

Les nouveaux projets sont inclus automatiquement. L'onglet **Sauvegardes** d'un projet montre exactement ce qui est couvert, et signale ce qui ne l'est pas : les volumes anonymes et les dossiers montés depuis l'extérieur du projet.

À savoir :

- **Les volumes sont copiés pendant que les services tournent.** Pour des fichiers déposés par des utilisateurs, c'est sans risque. Pour une application qui écrit sa propre base dans un volume (SQLite, Redis, Qdrant…), la copie peut tomber au milieu d'une écriture.
- **MySQL et MariaDB :** les comptes créés à la main ne sont pas dans le dump. Ceux définis par les variables du `docker-compose.yml` sont recréés par l'image. Sans mot de passe root connu (`MYSQL_RANDOM_ROOT_PASSWORD`), seules les bases visibles par `MYSQL_USER` sont sauvegardées.
- **Espace disque :** les dumps passent par `data/restic/staging`, puis sont supprimés. Il faut donc un espace libre équivalent à la taille des bases d'un projet, plus 1 Gio.

En cas de problème lors d'une sauvegarde planifiée, un évènement est créé, avec un e-mail si le SMTP est configuré.

## Restaurer un projet

Dans l'onglet **Sauvegardes** du projet, choisissez une sauvegarde, puis « Restaurer… » et les éléments voulus.

1. L'état actuel est d'abord sauvegardé, sauf si vous décochez l'option. Si cette sauvegarde échoue, rien n'est modifié.
2. Les services du projet sont arrêtés, les éléments choisis sont remplacés, puis les services qui tournaient redémarrent.

- Une **base** est supprimée puis recréée depuis son dump. Les rôles PostgreSQL existants gardent leur mot de passe actuel.
- Un **volume** retrouve exactement son contenu d'origine : les fichiers ajoutés depuis sont supprimés.
- Les **fichiers du projet** sont remplacés, mais ceux ajoutés depuis sont conservés. Si l'ancienne config Caddy est refusée, l'actuelle est gardée.

**Projet supprimé :** créez un projet avec le même nom. Ses sauvegardes réapparaissent dans l'onglet ; restaurez tout, fichiers compris.

## Repartir sur un nouveau serveur

1. Installez ContainerPanel ([INSTALL.md](INSTALL.md)).
2. Dans **Admin Area > Backups**, ajoutez la même destination (pour Google Drive et Dropbox, avec la même application et le même dossier), en renseignant le **mot de passe du dépôt** que vous avez conservé.
3. Recréez chaque projet avec son nom d'origine, puis restaurez-le, fichiers compris.

Les réglages du panel (`.env`, Caddyfile, clé SSH) se récupèrent à la main avec restic :

```bash
export RESTIC_PASSWORD='mot de passe du dépôt'
export AWS_ACCESS_KEY_ID='…' AWS_SECRET_ACCESS_KEY='…'
mkdir -p recup
docker run --rm -e RESTIC_PASSWORD -e AWS_ACCESS_KEY_ID -e AWS_SECRET_ACCESS_KEY \
  -v "$PWD/recup:/recup" restic/restic:0.19.1 \
  -r s3:https://ENDPOINT/BUCKET/PREFIXE restore latest --tag panel --target /recup
```

Ce dépôt est un dépôt restic standard : toutes vos sauvegardes restent lisibles sans ContainerPanel.

## Fichiers et variables

- `data/restic/config.json` (lisible par le seul utilisateur du panel) : destinations, clés d'accès, jetons Google et Dropbox, mots de passe des dépôts.
- `data/restic/repo` : dépôt local par défaut.
- `BACKUP_DIR` et `RESTIC_IMAGE`, dans `.env`, changent le dossier de travail et la version de restic.
