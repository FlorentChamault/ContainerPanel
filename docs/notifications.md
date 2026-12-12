# Notifications

Le panel envoie ses events vers Discord, Slack, Telegram ou ntfy. Tout se règle dans **Admin Area > Notifications**. Un message de test part avant l'ajout : s'il échoue, le canal n'est pas enregistré.

| Service | Ce qu'il faut |
| --- | --- |
| **Discord** | Paramètres du salon > Intégrations > Webhooks > Nouveau webhook > Copier l'URL |
| **Slack** | Une application sur [api.slack.com/apps](https://api.slack.com/apps) avec « Incoming Webhooks » activé, puis l'URL du webhook |
| **Telegram** | Un bot créé avec [@BotFather](https://t.me/BotFather) (jeton) et l'identifiant de la conversation |
| **ntfy** | L'adresse d'un sujet, sur [ntfy.sh](https://ntfy.sh) ou votre propre serveur |

**Telegram, trouver l'identifiant :** envoyez un message au bot, puis ouvrez `https://api.telegram.org/bot<jeton>/getUpdates`. C'est le nombre `chat.id`, négatif pour un groupe.

**ntfy.sh :** toute personne qui connaît le nom du sujet peut lire vos messages. Choisissez un nom long et impossible à deviner, ou protégez le sujet avec un jeton d'accès.

## Ce qui est envoyé

| Niveau | Exemples |
| --- | --- |
| Urgence | Service arrêté ou défaillant, sauvegarde ou restauration échouée, disque au-dessus du seuil critique |
| Avertissement | CPU ou mémoire au-dessus du seuil, disque au-dessus du premier seuil, tâche planifiée échouée, adresse bloquée après des échecs de connexion, double authentification désactivée |
| Info | Retour à la normale, nouvelle version disponible |

Chaque canal a son niveau minimal. Un seuil système n'alerte que s'il est dépassé pendant 5 mesures de suite (2 min 30 par défaut), pour ignorer les pics d'un build. Les seuils du disque se règlent dans **Admin Area > Stockage** (voir [maintenance.md](maintenance.md)).

Un envoi qui échoue est retenté deux fois. Si cela ne suffit pas, l'erreur s'affiche à côté du canal. Le message est alors perdu, mais l'event reste dans **Admin Area > Events**.

Le panel ne peut pas prévenir de sa propre panne, ni de celle du serveur. Pour cela, surveillez `https://<votre panel>/` depuis l'extérieur (Uptime Kuma sur une autre machine, par exemple).

## E-mail

L'envoi par SMTP se règle dans le `.env` du panel (`SMTP_*` et `ALERT_EMAIL_TO`), suivi d'un redémarrage du service.
