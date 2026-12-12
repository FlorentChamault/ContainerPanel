# Healthchecks et remplacement sans coupure

## État réel des services

Quand un service a un [healthcheck Docker](https://docs.docker.com/reference/compose-file/services/#healthcheck), le panel affiche son résultat à la place de `running` :

| État | Signification |
| --- | --- |
| `healthy` | Le service répond. |
| `starting` | Le conteneur vient de démarrer, son état n'est pas encore connu. |
| `unhealthy` | Le conteneur tourne, mais le service ne répond plus. Un évènement est créé et envoyé dans les [notifications](notifications.md). |

Les services créés depuis le panel ont un healthcheck par défaut, qui vérifie que l'application écoute sur son port. Pour un projet importé, ajoutez le vôtre dans `docker-compose.yml` :

```yaml
services:
  web:
    healthcheck:
      # La commande s'exécute dans le conteneur : elle doit exister dans l'image.
      test: ["CMD", "wget", "-qO-", "http://127.0.0.1:3000/health"]
      interval: 10s
      timeout: 5s
      retries: 3
      start_period: 60s   # temps de démarrage, pendant lequel un échec ne compte pas
```

Choisissez une route qui ne répond que si l'application est vraiment prête (base joignable, migrations passées) : c'est sur elle que repose le remplacement sans coupure.

## Remplacement sans coupure

Sans cette option, un rebuild ou un redémarrage coupe le service le temps que le nouveau conteneur démarre. Elle s'active service par service, dans **Settings > Remplacement sans coupure**. Le service doit avoir un healthcheck et recevoir du trafic de Caddy.

Le bouton **Rebuild** ou **Redémarrer** du service suit alors ces étapes :

1. La nouvelle version démarre à côté de l'ancienne, sur un port temporaire.
2. Quand elle est `healthy`, Caddy lui envoie le trafic. Les requêtes déjà en cours se terminent sur l'ancienne (30 s au plus).
3. Le conteneur normal est recréé sur son port habituel.
4. Quand il est `healthy` à son tour, Caddy y revient et le conteneur temporaire est supprimé.

Si la nouvelle version n'est pas saine, rien n'est remplacé : l'ancienne reste en service, et la page du projet affiche la raison et les derniers logs. Vos fichiers (`docker-compose.yml`, config Caddy) ne sont jamais modifiés.

Le bouton **Rebuild** du projet entier en profite aussi, pour les services dont aucun service classique ne dépend. Le bouton **Redémarrer** du projet entier reste classique.

### Avant de l'activer

Deux versions de l'application tournent ensemble un moment. Vérifiez que :

- **La base accepte les deux versions.** Une migration qui supprime ou renomme une colonne casse l'ancienne version pendant la bascule. Faites-la en deux livraisons : d'abord le code qui n'utilise plus la colonne, ensuite sa suppression.
- **L'application supporte de tourner en double.** Une tâche planifiée interne peut s'exécuter deux fois. Un fichier verrouillé ou une base SQLite dans un volume peut bloquer la seconde instance.
- **Le serveur a assez de mémoire** pour les deux conteneurs.

### Limites

- Seul le trafic qui passe par Caddy est protégé. Les autres conteneurs du projet, qui joignent le service par son nom, voient une courte coupure à l'étape 3.
- Les connexions WebSocket sont coupées à chaque bascule : le client doit savoir se reconnecter.
