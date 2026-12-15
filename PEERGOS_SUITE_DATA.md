# Données privées et permissions de la suite Peergos GUUU

## Identité de l’application

Peergos isole chaque Custom App sous une origine propre, calculée à partir du
chemin de l’application. L’espace `/peergos-api/v0/data/` est privé à cette
identité. La suite GUUU installée comme une seule Custom App aura donc un nouvel
espace de données. Elle ne peut pas lire les espaces privés des huit anciennes
applications, même si leurs fichiers sont empaquetés comme modules dans la
suite. L’installation de la suite ne supprime ni ne modifie les anciennes apps
ou leurs espaces. [Documentation Peergos sur les Custom Apps](https://book.peergos.org/features/apps.html).

Les accès aux dossiers sont des grants attribués à une application et à un
dossier. La suite devra retrouver ses propres grants et, si nécessaire, demander
à l’utilisateur de choisir et autoriser à nouveau ses dossiers dans la boîte de
dialogue Peergos. Il ne faut pas copier de `grantId` depuis une ancienne app.
Le manifeste combiné donne à la suite la capacité de demander les droits
`READ_CHOSEN_FOLDER`, `EDIT_CHOSEN_FILE` et `STORE_APP_DATA`; les dialogues de
grant restent nécessaires pour chaque dossier.

## État persistant observé dans le code source

Les clés ci-dessous ont été recherchées dans les clients des huit applications.
Les fichiers exposés via `/data/` sont dans l’espace privé de l’app. Un fichier
portant le même nom dans un dossier choisi reste un fichier distinct.

| Module | Données privées `/peergos-api/v0/data/` | Autre état observé |
| --- | --- | --- |
| Media Center | `catalog.json`, `watch-progress.json` | Racine FUSE en `localStorage` sous `guuu.media-center.fuse-mount-root.v1`; reprise de file d’import en `sessionStorage` sous `guuu.media-upload-session.v1` et ses clés index/élément. |
| PDF Studio | Aucune clé `/data/` trouvée | Modifications et export en cours restent dans le navigateur jusqu’à l’export. |
| Kanban | `boards.json` | Un tableau `.kanban` ouvert est un fichier du dossier Peergos choisi, distinct du tableau privé. |
| Clip Studio | Aucune clé `/data/` ou stockage web trouvé | Fichier vidéo, montage et résultat avant export sont en mémoire navigateur/WASM. |
| Agenda | `calendar.json` | `catalog.json` lu par le module Media Catalog est un fichier du dossier explicitement choisi, pas la clé privée `catalog.json` du Media Center. |
| Podcaster | `audiobooks-state.json` | Dossiers/grants lus par l’API native Peergos. |
| Comics | `comics-progress.json` | Images/pages chargées pour la lecture restent un état de session. |
| Wiki | Aucune clé `/data/` trouvée | Notes lues et enregistrées comme fichiers Markdown dans les dossiers choisis; modifications non sauvegardées sont en mémoire. |

Les noms sont actuellement distincts dans l’espace privé partagé de la suite.
Tous les modules de la suite auront toutefois accès au même espace privé grâce
à `STORE_APP_DATA`. Il faudra donc préfixer les nouvelles clés par l’identifiant
du module et conserver cette vérification pour éviter qu’un module futur
n’écrase une clé existante.

## Écritures concurrentes des données privées

Agenda, Kanban et Podcaster utilisent l’ETag renvoyé par Peergos lors de la
lecture de leur fichier privé. Après une écriture, ils relisent le contenu et
vérifient qu’il correspond exactement à celui envoyé avant de réutiliser son
ETag. Une réponse HTTP 412 ou une divergence bloque les écritures jusqu’au
rechargement des données. Si une version existante ne fournit pas d’ETag,
l’application refuse de la remplacer.

L’API Peergos 1.46 applique `If-Match` à `/data/`. Elle ne fournit pas de
création conditionnelle pour un fichier absent. Deux premières écritures
simultanées restent donc susceptibles de se remplacer. Les fichiers choisis
dans un dossier utilisent les autorisations et dialogues natifs de Peergos,
sans garantie supplémentaire de comparaison de version par ces modules.

## Limites de reprise et de migration

- Les anciens grants et leurs identifiants ne sont pas portables vers la suite;
  l’utilisateur les réaccorde depuis l’interface Peergos.
- Les fichiers privés `catalog.json`, `watch-progress.json`, `boards.json`,
  `calendar.json`, `audiobooks-state.json` et `comics-progress.json` restent
  dans l’espace privé de l’application qui les a écrits. Aucune copie ni
  conversion automatique n’est effectuée.
- `localStorage` est rattaché à l’origine du navigateur; la nouvelle origine de
  la suite ne voit pas la préférence FUSE de l’ancienne app. Elle peut être
  configurée à nouveau.
- `sessionStorage` est limité à la session et au contexte de navigation. La file
  d’import du Media Center n’est pas migrée; l’interface native de l’ancienne
  app reste distincte tant qu’elle est installée.
- Aucun identifiant de grant, chemin secret ou état de transfert n’est recopié.
  Une migration future exigerait un export explicite, visible et vérifié par
  l’utilisateur dans chaque ancienne app, puis un import au format validé dans
  la suite. Cette migration n’est pas incluse ici.
