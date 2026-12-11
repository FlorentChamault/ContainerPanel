# Sécurité

ContainerPanel administre des conteneurs Docker et la configuration d'un reverse proxy : une faille peut donner la main sur le serveur. Merci de signaler les vulnérabilités **en privé**.

## Signaler une vulnérabilité

Utilisez **[Report a vulnerability](https://github.com/FlorentChamault/ContainerPanel/security/advisories/new)** (onglet *Security* du dépôt). N'ouvrez pas d'issue publique.

Merci d'indiquer :
- la version concernée (Admin Area > Mises à jour) ;
- les étapes pour reproduire, et l'impact constaté ou supposé ;
- si possible, une piste de correction.

Vous recevrez une première réponse sous 7 jours. Le correctif est publié dans une nouvelle version, installable depuis le panel, et l'avis de sécurité est rendu public une fois le correctif disponible.

## Versions maintenues

Seule la dernière version publiée reçoit des correctifs de sécurité. Mettez à jour depuis **Admin Area > Mises à jour**, ou avec `sudo scripts/update.sh`.
