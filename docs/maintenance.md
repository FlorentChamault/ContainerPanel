# Entretien du serveur

## Stockage

**Admin Area > Stockage** montre ce qui remplit le disque et ce qui peut partir. N'est proposé que ce dont aucun conteneur, même arrêté, aucun projet du panel et aucune sauvegarde ne se sert.

| Élément | Risque |
| --- | --- |
| Images laissées par d'anciens builds | Aucun |
| Cache de build | Aucun : le prochain build est plus long, une fois |
| Images inutilisées | Faible : elles se retéléchargent ou se reconstruisent, si leur source existe toujours |
| Conteneurs arrêtés, hors projets du panel | Ce qui a été écrit dans le conteneur, hors volumes, est perdu |
| Volumes orphelins | **Définitif.** Il peut s'agir d'une ancienne base de données : utilisez « Voir le contenu » avant |

Si le `docker-compose.yml` d'un projet est invalide, le panel ne peut pas savoir ce qu'il utilise. La suppression des volumes et des images nommées est alors bloquée jusqu'à sa correction.

**Un projet géré hors du panel** et arrêté avec `docker compose down` n'a plus de conteneur : ses volumes paraissent orphelins. Son nom est affiché à côté de chaque volume.

Le nettoyage tourne sur le serveur : la page affiche son avancement, et vous pouvez la quitter. Un seul nettoyage est possible à la fois, qu'il soit manuel ou automatique, et aucun ne démarre pendant un déploiement ou une sauvegarde. Le résultat du dernier, erreurs comprises, reste affiché en haut de la page.

### Nettoyage automatique

Désactivé par défaut. Une fois activé, il passe chaque nuit à 4 h 30, et dès qu'un disque dépasse un seuil. Il retire les images laissées par d'anciens builds, le cache de build non utilisé depuis 14 jours (réglable) et, si vous le demandez, les images inutilisées du même âge. **Jamais un volume ni un conteneur.**

### Alertes disque

Deux seuils, 80 % et 90 % par défaut. Vous êtes prévenu une fois par seuil dépassé, puis au retour à la normale. Voir [notifications.md](notifications.md).

## Logs

L'onglet **Logs** d'un projet réunit tous ses services, ou un seul.

- **Rechercher :** les mots doivent tous être dans la ligne, sans tenir compte des majuscules. `-mot` exclut une ligne : `timeout -healthcheck`.
- **Erreurs :** garde les lignes qui ressemblent à une erreur (`error`, `fatal`, `exception`, HTTP 5xx…). C'est une aide au tri, pas une garantie.
- **Voir autour :** cliquez sur l'heure d'une ligne pour lire ce qui s'est passé une minute avant et après, sans filtre.
- **Exporter :** télécharge tout le journal correspondant aux filtres, sans limite de lignes.

Une recherche parcourt les 200 000 dernières lignes de chaque service. Le panel le signale quand un journal est plus long : choisissez alors une date de fin, ou exportez.

Docker ne garde que les logs du conteneur actuel : ils disparaissent quand il est recréé. Par défaut, il ne limite pas non plus leur taille. Pour éviter qu'un service bavard remplisse le disque, ajoutez à son bloc dans le `docker-compose.yml` :

```yaml
    logging:
      options: { max-size: "20m", max-file: "5" }
```

## Pare-feu

**Admin Area > Pare-feu** liste les ports joignables de l'extérieur, le programme derrière chacun et les règles UFW. La page est en lecture seule : les règles se changent en SSH, avec la commande `ufw`.

- **Docker passe avant UFW.** Un port publié avec `"6379:6379"` est ouvert à tout Internet, même si UFW le bloque. Publiez-le sur `"127.0.0.1:6379:6379"`. Les services créés par le panel le font déjà.
- Le pare-feu de votre hébergeur, s'il y en a un, n'est pas visible d'ici : un port affiché « ouvert à tous » peut être bloqué plus haut.

Si la page signale un déclencheur inactif, lancez `sudo scripts/install-units.sh` dans le dossier du panel.
