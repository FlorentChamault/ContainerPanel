# Templates de projet

Un dossier par type de projet (`php`, `node`, `python`, `static`), chacun
contenant les templates Handlebars utilisés par le moteur de génération
(M2) pour produire `Dockerfile` et `docker-compose.yml` dans
`data/projects/<slug>/`.

Convention attendue par le générateur (`apps/api/src/projects/generator.ts`,
à créer en M2) :

```
templates/<type>/Dockerfile.hbs
templates/<type>/docker-compose.yml.hbs
```
