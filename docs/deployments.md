# Déploiement depuis Git

Un projet créé depuis un dépôt Git peut se mettre à jour d'un clic (bouton **Déployer**), ou tout seul à chaque `git push`.

## Accès à un dépôt privé

À la création du projet, ou plus tard dans **Settings > Dépôt Git** :

| Accès | Adresse du dépôt | Quand le choisir |
| --- | --- | --- |
| Public ou clé du panel | `https://…` ou `git@…` | Dépôt public, ou clé SSH du panel déjà ajoutée au dépôt |
| **Clé dédiée** | `git@…` | Recommandé pour un dépôt privé. La clé n'ouvre que ce projet. |
| Jeton d'accès | `https://…` | Quand SSH est bloqué, ou qu'une clé de déploiement n'est pas possible |

- **Clé dédiée :** ajoutez la clé affichée au dépôt, en lecture seule. GitHub : *Settings > Deploy keys*. GitLab : *Settings > Repository > Deploy keys*. GitHub refuse qu'une même clé serve à deux dépôts : c'est pour cela qu'il en faut une par projet.
- **Jeton :** limitez-le à la lecture du dépôt. GitHub : jeton *fine-grained*, permission *Contents* en lecture seule. GitLab : portée `read_repository`.

« Tester l'accès » vérifie avant d'enregistrer. Un accès refusé ne remplace jamais celui qui fonctionne.

## Déploiement automatique

1. Dans **Settings > Déploiement automatique**, cliquez sur « Activer ». Copiez l'adresse et le secret : le secret n'est affiché qu'une fois.
2. Créez le webhook dans le dépôt, sur l'évènement « push » :

| | Où | Secret |
| --- | --- | --- |
| GitHub | *Settings > Webhooks > Add webhook* | Champ *Secret* |
| GitLab | *Settings > Webhooks* | Champ *Secret token* |
| Gitea, Forgejo | *Paramètres > Déclencheurs web > Gitea* | Champ *Secret* |

3. Faites un push. L'onglet **Déploiements** montre l'avancement. Si rien ne se passe, la page des réglages affiche le dernier appel reçu et ce que le panel en a fait.

Seul un push sur la **branche suivie** (celle du clone, affichée dans les réglages) déclenche un déploiement. Plusieurs push rapprochés n'en donnent qu'un, avec le dernier commit.

Le panel doit être joignable depuis Internet par GitHub ou GitLab. Si vous filtrez les accès dans Caddy, laissez passer `/api/webhooks/git/*` : un appel sans le bon secret est refusé.

## Ce que fait un déploiement

1. `git pull`, en avance rapide uniquement.
2. Vérification du `docker-compose.yml` et des ports.
3. Construction des images, avec le cache : seul ce qui a changé est refait.
4. Recréation des **seuls services concernés** : image, configuration, `.env`, ou fichiers du dépôt montés dans le conteneur. Une base de données n'est pas touchée par un push sur le code.
5. Attente que chaque service démarre, et que son healthcheck réussisse s'il en a un.

Un service en [remplacement sans coupure](healthchecks.md) est remplacé de cette façon, sans interrompre le trafic.

Si le pull, la vérification ou la construction échoue, aucun conteneur n'est remplacé : l'ancienne version continue de tourner. Après l'étape 4, un service classique qui ne démarre pas reste en échec. Seul le remplacement sans coupure garde l'ancienne version dans ce cas.

Un seul déploiement tourne à la fois pour tout le panel ; les autres attendent.

## Historique

L'onglet **Déploiements** garde les 50 derniers de chaque projet : commit, auteur, origine (push ou bouton), durée, résultat et journal complet. Chaque résultat crée aussi un évènement, envoyé dans les [notifications](notifications.md).

## Quand un déploiement est refusé

| Message | Que faire |
| --- | --- |
| Des fichiers ont été modifiés sur le serveur | Commitez ces changements, ou mettez-les de côté avec `git stash`. Les nouveaux fichiers comptent aussi : ajoutez ceux propres au serveur à `.git/info/exclude`. Le panel n'écrase jamais un travail local. |
| La branche a divergé | L'historique a été réécrit (*force push*), ou un commit existe seulement sur le serveur. À régler à la main, en SSH. |
| Port(s) en conflit | Changez le port dans le `docker-compose.yml` du dépôt. |

Pour revenir en arrière, faites un `git revert` et un push : l'ancien code est redéployé comme n'importe quelle version.

## Limites

- Le panel suit la branche du clone. Il n'y a pas de choix de branche dans l'interface.
- Un service ajouté avec son propre dépôt Git, dans un sous-dossier du projet, n'est pas couvert par le webhook.
- Un service dont l'image vient d'un registre (`image: mon-app:${VERSION}`) n'est recréé que si l'image ou la version change : pensez à changer la version. Le déploiement ne télécharge pas une nouvelle image publiée sous un tag déjà présent sur le serveur.

## Où sont les secrets

Les jetons et les secrets de webhook sont dans `data/secrets/git/`, les clés dédiées dans `data/ssh/projects/`, lisibles par le seul utilisateur du panel. Ils ne sont écrits ni dans la base, ni dans le dépôt cloné, ni dans les journaux. Supprimer le projet les supprime.
