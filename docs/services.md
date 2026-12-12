# Catalogue de services et terminal

## Ajouter une base de données ou un stockage

Dans un projet, **Ajouter un service** propose, en plus de vos applications :

| Service | Versions |
| --- | --- |
| PostgreSQL | 18, 17, 16 |
| MySQL | 8.4, 9.7 |
| Redis | 8, 7.4 |
| Stockage S3 ([RustFS](https://rustfs.com)) | 1.0.7 |

Le panel génère les mots de passe, crée le volume, ajoute un healthcheck, démarre le service, puis affiche de quoi s'y connecter. Les variables sont écrites dans le `.env` du projet, où vous les retrouverez.

Pour utiliser la base depuis une application du même projet, passez-lui l'adresse complète dans le `docker-compose.yml` :

```yaml
services:
  web:
    environment:
      - DATABASE_URL=${POSTGRES_URL}
```

Le nom exact de la variable est affiché après la création. Il dépend du nom du service.

### Bon à savoir

- **Rien n'est ouvert sur Internet.** Les autres services du projet joignent la base par son nom. « Publier sur 127.0.0.1 » sert seulement à un tunnel SSH, ou à donner un domaine au stockage S3 avec Caddy.
- **Projet suivi par Git :** si le `docker-compose.yml` vient du dépôt, le service est ajouté dans un `docker-compose.override.yml` propre au serveur et ignoré par Git. Les déploiements continuent de fonctionner.
- **Projets regroupés :** une case permet de rendre la base accessible aux autres projets du regroupement, par leur réseau partagé.
- **Supprimer puis recréer** un service du même nom retrouve son mot de passe et ses données, tant que le volume et le `.env` n'ont pas été supprimés.
- **Changer un mot de passe dans le `.env` ne suffit pas** pour PostgreSQL et MySQL : il n'est lu qu'à la première initialisation. Changez-le d'abord dans la base.
- **Sauvegardes :** PostgreSQL et MySQL sont sauvegardés par un dump, Redis et le stockage S3 par une copie de leur volume (voir [backups.md](backups.md)).

### Pourquoi pas MinIO ?

Le projet MinIO est archivé et ses images Docker ne sont plus publiées. RustFS le remplace, avec la même API S3 : les bibliothèques et outils S3 fonctionnent sans changement.

## Terminal

L'onglet **Terminal** d'un projet, ou l'icône d'un service, ouvre un shell dans le conteneur (`bash` s'il existe, sinon `sh`). C'est l'équivalent de `docker exec -it`.

- L'ouverture est notée dans le [journal d'audit](security.md). Les commandes tapées ne le sont pas.
- Le terminal se ferme à la déconnexion, après 30 minutes sans activité, ou si Caddy recharge sa configuration. « Rouvrir » en démarre un nouveau.
- Dix terminaux peuvent être ouverts en même temps.
- Une image sans shell (*distroless*, `scratch`) ne peut pas en ouvrir.
- Ce que vous modifiez dans le conteneur, hors volumes, disparaît quand il est recréé.
