# Tâches planifiées

L'onglet **Tâches** d'un projet lance une commande dans un de ses services, à heures fixes : nettoyage, envoi d'e-mails, import, `php artisan schedule:run`… Rien n'est ajouté au conteneur ni au crontab du serveur : le panel sert d'horloge.

## Créer une tâche

1. Choisissez le **service** et écrivez la **commande**, comme vous la taperiez dans son terminal. Elle est exécutée par `sh`.
2. Choisissez la **fréquence**, ou une expression cron à cinq champs. Les prochains passages s'affichent pendant la saisie, à l'heure du serveur.
3. Lancez-la une première fois à la main avec ▶ et lisez sa sortie.

| Où la lancer | Quand le choisir |
| --- | --- |
| **Conteneur en marche** (par défaut) | Commande courte. Le service doit tourner à l'heure prévue. |
| **Conteneur temporaire** | Traitement long ou gourmand, ou service normalement arrêté. Même image, mêmes variables et volumes ; le conteneur est retiré à la fin. |

Expressions utiles :

| Expression | Passage |
| --- | --- |
| `*/15 * * * *` | Toutes les 15 minutes |
| `30 4 * * *` | Chaque jour à 4 h 30 |
| `0 8 * * 1-5` | À 8 h, du lundi au vendredi |
| `0 3 1 * *` | Le 1er du mois à 3 h |

Si le jour du mois **et** le jour de la semaine sont remplis, l'un ou l'autre suffit, comme avec cron.

## Ce qu'il faut savoir

- **Une tâche ne se chevauche pas.** Si la précédente n'est pas finie, le passage est sauté.
- **Pas de rattrapage.** Un passage prévu pendant que le panel était arrêté est perdu.
- **Pendant un déploiement ou une restauration du projet,** la tâche attend la fin.
- **Durée maximale :** 60 minutes par défaut. Au-delà, la commande est arrêtée avec tout ce qu'elle a lancé.
- **Historique :** les 30 dernières exécutions, avec le premier mébioctet de leur sortie.
- **Alertes :** une commande qui se termine avec un code différent de 0 crée un avertissement. Si elle échoue en boucle, vous n'en recevez qu'un, puis un message quand elle réussit de nouveau.
- Le service doit contenir un shell : une image *distroless* ou `scratch` n'en a pas.
