# Matrice fonctionnelle — plateforme guuu

## Portée et état actuel

Cette matrice compare les huit apps du dépôt au cahier des charges, aux handlers visibles, aux routes Peergos et aux suites existantes. L'inventaire HTML initial compte environ 57 boutons statiques; il exclut les contrôles créés à l'exécution (notamment les cartes et colonnes Kanban) et les contrôles natifs audio/vidéo.

`IMPLÉMENTÉ / NON TESTÉ` signifie que le code et son handler existent, mais qu'aucun parcours de navigateur relié à Peergos ne l'a validé. `BLOQUÉ` signifie que l'environnement actuel ne fournit pas l'API/permission nécessaire. Les résultats unitaires ou simulés ne prouvent pas le fonctionnement runtime.

Les suites relancées après les cycles 6 et 7 passent : Media Center P3 **17/17**, apps complémentaires P4 **27/27**, ingestion P5 **29/29**, preview API **28/28**, `node --check` sur 20 fichiers JS/CJS et `git diff --check`. Le rapport historique `QA_PHASE4.md` contient un compte plus ancien; les nombres ci-dessus sont ceux des suites courantes.

Le preview allowlisté expose le Media Center à `/` et les sept autres apps sous `/apps/<slug>/`; l’API de test se trouve sur `api.guuu.fr`, avec son origine configurée dans `.env`. BrowserOS a chargé les huit routes en 200 sans erreur console. Le Media Center et les apps observent des réponses Peergos simulées; un événement Agenda a été créé via l’UI et persisté dans l’état temporaire. PDF Studio a exercé fusion, export, extraction, suppression, rotation et signatures sur une fixture PDF synthétique de deux pages; l’état des exports a été vidé. Les autres sélecteurs de fichiers sont encore vides. Aucun accès à une instance réelle Peergos ou au MKV n’a eu lieu.

## Apps, contrôles et intégrations

| App | Contrôles et actions présents | API / stockage | État, écarts et preuves |
|---|---|---|---|
| **Media Center** | Accueil, Films, Séries, Musique; recherche; tris; détails; Lire/Plus d'infos; Scanner; choix de dossier; précédent/fermer. Les 18 boutons statiques ont des handlers. Sous-titres VTT natifs, reprise et progression sont codés. | `GET /grants/`, `GET /folders?persist=true`, `GET /folder/...`, `GET/PUT /data/catalog.json`, `GET/PUT /data/watch-progress.json`; lecture HTML5 depuis le chemin du grant. | Routes, recherches et lectures API de preview exercées; le catalogue simulé est vide. Aucun scan ou média réel. L'erreur vidéo reste générique : pas de branche dédiée `MEDIA_ERR_SRC_NOT_SUPPORTED`, d'action VLC.js ni de copie de chemin FUSE. Les saisons sont rendues en groupes titrés plutôt qu'en onglets. |
| **PDF Studio** | Ajouter un PDF, fusionner, exporter, extraire une plage, supprimer/pivoter une page, effacer/insérer une signature dessinée ou saisie; 9 boutons statiques. | `GET /file-picker?extension=pdf`, lecture `/folder/...`, sauvegarde `/save/<nom>`. `pdf-lib` local. | Le manifeste déclare `READ_CHOSEN_FOLDER` et `EDIT_CHOSEN_FILE`. BrowserOS a exercé tous les traitements avec une fixture de deux pages; 4 GET et 7 PUT ont répondu 200, les pages exportées ont été vérifiées avec `pdfinfo`. L'alternative clavier annonce les erreurs de saisie; aucune permission ou écriture Peergos réelle n'a été testée. |
| **Kanban** | Nouveau tableau, exporter, ajouter colonne; contrôles dynamiques renommer/supprimer colonne, ajouter/modifier/supprimer carte; glisser-déposer; dialogue avec statut, Markdown, étiquette, couleur et échéance. | Tableau privé `GET/PUT /data/boards.json`; ouverture/écriture d'un fichier `.kanban`; export `/save/<nom>.kanban`. | La route et le GET `boards.json` sont vus dans BrowserOS; P4 couvre surtout contrats/statique. Description conservée comme texte brut (`textContent`), donc le Markdown saisi n'est pas rendu comme formaté. Les mutations des cartes n'ont pas encore été exercées dans le navigateur. |
| **Clip Studio** | Choisir dans Peergos; traiter après chargement du moteur; début/fin, opération et nom de sortie. Opérations exposées : découpe/remux MP4 et extraction MP3. | Picker `?extension=mp4,mkv,avi,mov,webm`, lecture same-origin, sauvegarde `/save/<nom>`; FFmpeg WASM mono-thread local. | Arguments et exports couverts statiquement par P4; FFmpeg n'a pas été exécuté dans un navigateur. L'interface n'offre pas l'extraction AAC annoncée dans la spécification; CSP, codecs et mémoire restent à valider. |
| **Agenda** | Depuis Peergos, export ICS, nouvel événement, fermeture/annulation/suppression/enregistrement; 7 boutons statiques et champs d'événement. Récurrences complètes sont traitées dans Cycle 1. | `/data/calendar.json`, `/file-picker?extension=ics`, lecture `/file/...`, `/save/calendar.ics`. | BrowserOS a vérifié création et sauvegarde d'un événement via PUT/GET 200; état ensuite vidé. Aucun Peergos réel. Pas de sélection de couleur d'événement. L'affichage facultatif du `catalog.json` média n'est pas intégré. |
| **Podcaster** | Choisir dossier, Scanner, −15 s, +30 s, vitesse 1×–2×, minuterie 15/30/45/60 min, ajouter un signet annoté; contrôles de lecture natifs. | `/grants/`, `/folders?persist=true`, `/data/audiobooks-state.json`, lecture du média via grant. | La route et GET grants/état sont vus sur BrowserOS; les contrôles de lecture ne sont pas encore exercés avec un livre audio. Le README indique que les chapitres M4B embarqués ne sont pas extraits; seules les chapitres dans un sidecar `metadata.json` sont prises en charge. |
| **Comic Reader** | Ouvrir archive, page précédente/suivante, enregistrer progression; modes page simple/double/continu et sens LTR/RTL via sélecteurs. | Picker `?extension=cbz%2Czip`, JSZip local, `/data/comics-progress.json`. | P4 valide un aller-retour ZIP simulé, pas l'affichage navigateur. Modes, pagination, tri naturel et limites d'archives sont présents; rendu RTL, grands fichiers, CSP et persistance Peergos restent à tester. |
| **Wiki** | Ouvrir dossier, autoriser écriture, nouvelle note, enregistrer, actualiser, enregistrer sous; recherche et sélection de fichiers. | `/grants/`, `/folders...`, lecture de notes, `PUT` dans le dossier autorisé, `/save/<nom>.md`. | Le README confirme la navigation, édition et aperçu sûrs. L'aperçu Markdown est un sous-ensemble (titres, listes et citations), sans moteur CommonMark complet. Picker, permission d'écriture et sauvegarde Peergos non testés. |

## Backlog priorisé

Scores estimés selon `S = (I × A) / E`; toutes les idées restent alignées (A ≥ 5). Ces priorités n'affirment pas que les parcours Peergos sont déjà testés.

| Priorité | Lacune | I | A | E | S | Validation prévue |
|---:|---|---:|---:|---:|---:|---|
| 1 | Ajouter un fallback compréhensible aux erreurs codec (`MEDIA_ERR_SRC_NOT_SUPPORTED`) et évaluer VLC.js ou un chemin FUSE configurable | 10 | 10 | 3 | 33,3 | Erreur simulée, copie de chemin; décision VLC fondée sur licence/poids |
| 2 | Ajouter l'option d'extraction AAC dans Clip Studio | 7 | 9 | 2 | 31,5 | Tests d'arguments FFmpeg et rendu du sélecteur; essai court sur fixture |
| 3 | Rendre le texte Markdown des cartes Kanban lisible et sûr | 6 | 10 | 2 | 30 | Cas Markdown/XSS et parcours de carte simulé |
| 4 | Ajouter la couleur des événements Agenda | 5 | 10 | 2 | 25 | Édition, persistance ICS/app-data et import/export simulés |
| 5 | Ajouter le sélecteur de saison dans le Media Center et clarifier le fallback codec | 4 | 8 | 2 | 16 | Interaction détails/saisons et états sans médias |
| 6 | Importer les chapitres M4B embarqués ou documenter clairement la limite | 6 | 9 | 4 | 13,5 | Cas M4B/sidecar et commandes audio |
| 7 | Ajouter l'affichage facultatif du catalogue média dans Agenda | 4 | 8 | 3 | 10,7 | Fixture `catalog.json` en lecture seule |
| 8 | Compléter l'aperçu Wiki au-delà du sous-ensemble Markdown si le besoin produit le justifie | 5 | 8 | 4 | 10 | Rendu sûr de blocs/inline; sans CDN |

## Critères d'acceptation avant le test média final

1. Chaque contrôle statique et dynamique est associé à un résultat observable; les états désactivés sont expliqués par leur précondition.
2. Les suites couvrent les interactions locales et des API Peergos simulées; BrowserOS vérifie chaque app via une route de prévisualisation dédiée, toujours sur `guuu.fr`.
3. Le MKV est utilisé seulement après achèvement et fusion des parcours Media Center/Clip Studio; les originaux ne sont jamais modifiés et les exports vont vers une destination de test explicite.
4. Les tests avec mocks ne sont pas présentés comme une validation sur une vraie instance Peergos. La préparation de production reste bloquée sans image Peergos/Caddy vérifiée, paramètres S3, domaine et compte de test.
