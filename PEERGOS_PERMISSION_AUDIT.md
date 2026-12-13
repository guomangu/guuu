# Audit des permissions Peergos — Cycle 71

## Portée et résultat

Revue statique des huit manifestes `peergos-app.json` et du code JavaScript
applicatif sous `assets/js/`. Les paquets vendored, `.env`, secrets, instance
Peergos, grants, bucket et médias n’ont pas été consultés. Aucun service n’a
été contacté.

Une seule permission de manifeste paraît sans usage dans le code examiné :
`EDIT_CHOSEN_FILE` dans PDF Studio. Le lecteur choisit et lit ses PDF, effectue
les opérations en mémoire, puis remet les octets de sortie à `/save/<nom>`.
Le handler n’écrit pas vers le chemin source sélectionné. `/save/` ouvre le
dialogue Peergos qui laisse l’utilisateur choisir une destination. La
proposition du Cycle 71 retire donc seulement `EDIT_CHOSEN_FILE` de ce
manifeste; elle conserve `READ_CHOSEN_FOLDER`.

## Sémantique officielle appliquée

La documentation officielle des [Custom Apps Peergos](https://book.peergos.org/features/apps.html)
décrit les permissions du manifeste ainsi :

- `STORE_APP_DATA` donne accès aux fichiers privés de l’application; les
  routes `/data/...` servent à les lire et les écrire.
- `EDIT_CHOSEN_FILE` permet de modifier le fichier choisi par l’utilisateur.
- `READ_CHOSEN_FOLDER` couvre la lecture du dossier choisi, du contexte de
  lancement et du picker de dossier ordinaire.
- Les dossiers accordés sont un consentement distinct à l’exécution :
  `/folders?persist=true` demande un grant de lecture durable et
  `write=true` demande l’écriture. Peergos précise qu’aucune permission de
  manifeste n’est requise pour demander ces grants; l’utilisateur approuve
  chaque dossier et peut révoquer le grant.
- `/save/<nom>` accepte un contenu et ouvre un dialogue de destination; ce n’est
  pas une écriture du fichier source choisi.

Par conséquent, un `PUT` seul ne prouve pas qu’une application a besoin de
`EDIT_CHOSEN_FILE` : un `PUT /data/...` relève des données privées de l’app, un
`PUT /folder/:grantId/...` relève du droit d’écriture du grant runtime, et un
`PUT /save/...` remet une sortie au dialogue de destination.

## Matrice code et manifeste — état initial avant correction

Cette première matrice décrit les permissions avant le changement du manifeste
PDF Studio. Elle sert à montrer le constat qui justifie la correction; elle ne
représente pas l’état final.

| Application | Permissions déclarées | Routes/opérations observées | Évaluation |
|---|---|---|---|
| Agenda (`peergos-calendar-view`) | `STORE_APP_DATA`, `READ_CHOSEN_FOLDER` | `GET/PUT /data/calendar.json`; picker ICS et lecture du chemin choisi; export `PUT /save/calendar.ics`; catalogue média en `GET` via `/folders?persist=true` et `/folder/:grantId/...`. | Cohérent. Le store privé est sous `STORE_APP_DATA`; les dossiers média sont lus avec un grant runtime; l’export choisit une destination. |
| Clip Studio (`peergos-clip-studio`) | `READ_CHOSEN_FOLDER` | Picker vidéo, lecture `GET` du chemin sélectionné; sortie `POST /save/<nom>`. Aucun `/data/` ni écriture vers le fichier source observée. | Cohérent avec la lecture du contenu choisi et l’export par dialogue; pas de permission d’édition nécessaire à `/save/`. |
| Comic Reader (`peergos-comic-reader`) | `READ_CHOSEN_FOLDER`, `STORE_APP_DATA` | Picker CBZ/ZIP et lecture de l’archive choisie; progression lue/écrite sous `/data/comics-progress.json`. | Cohérent : source en lecture, progression en espace privé d’app. |
| Kanban (`peergos-kanban`) | `EDIT_CHOSEN_FILE`, `STORE_APP_DATA` | Tableau choisi : lecture puis `PUT` au chemin `.kanban` issu du contexte `?path=`; tableau privé sous `/data/boards.json`; export séparé via `/save/<nom>`. | Cohérent : `EDIT_CHOSEN_FILE` sert à modifier le fichier Kanban choisi; le tableau privé utilise `STORE_APP_DATA`. |
| Media Center (`peergos-mediacenter`) | `STORE_APP_DATA`, `READ_CHOSEN_FOLDER` | Grants de lecture; `GET/PUT /data/catalog.json` et `/data/watch-progress.json`; upload demande `/folders?write=true`, puis exige un grant courant avec `write === true` avant de construire l’URL d’upload. | Cohérent. La permission d’écriture temporaire est le consentement du grant, pas `EDIT_CHOSEN_FILE`; catalog/progression relèvent de `STORE_APP_DATA`. |
| PDF Studio (`peergos-pdf-studio`) | `READ_CHOSEN_FOLDER`, `EDIT_CHOSEN_FILE` | `GET /file-picker?extension=pdf`, puis `GET` du chemin choisi; fusion, extraction, rotation, suppression de page et signature modifient une représentation en mémoire; sorties transmises avec `PUT /save/<nom>`. Aucun `PUT` vers le chemin source ni route `/data/` observé. | `READ_CHOSEN_FOLDER` conservé pour l’accès en lecture au PDF choisi. `EDIT_CHOSEN_FILE` paraît superflu et est le seul écart à retirer. |
| Podcaster (`peergos-podcaster`) | `READ_CHOSEN_FOLDER`, `STORE_APP_DATA` | Liste/choix de grants (`/grants/`, `/folders?persist=true`), lecture média via `/folder/:grantId/...`, progression sous `/data/audiobooks-state.json`. | Cohérent : grants en lecture distincts et état privé d’application. |
| Wiki (`peergos-wiki`) | `READ_CHOSEN_FOLDER`, `EDIT_CHOSEN_FILE` | Scan/lecture de grants et dossiers; sauvegarde d’un fichier directement choisi par `PUT` sur son chemin; écriture d’un grant uniquement lorsque `grant.write === true`; export alternatif via `/save/<nom>`. | Cohérent : `READ` couvre l’exploration; `EDIT` couvre le fichier choisi directement. L’écriture d’un grant reste soumise à son consentement runtime. |

### Permissions appliquées après intégration

Le manifeste PDF Studio a ensuite été corrigé : il déclare maintenant seulement
`READ_CHOSEN_FOLDER`. Les sept autres manifestes gardent exactement leurs
permissions initiales de la matrice ci-dessus.

| Application | Permissions appliquées après intégration |
|---|---|
| Agenda | `STORE_APP_DATA`, `READ_CHOSEN_FOLDER` |
| Clip Studio | `READ_CHOSEN_FOLDER` |
| Comic Reader | `READ_CHOSEN_FOLDER`, `STORE_APP_DATA` |
| Kanban | `EDIT_CHOSEN_FILE`, `STORE_APP_DATA` |
| Media Center | `STORE_APP_DATA`, `READ_CHOSEN_FOLDER` |
| PDF Studio | `READ_CHOSEN_FOLDER` |
| Podcaster | `READ_CHOSEN_FOLDER`, `STORE_APP_DATA` |
| Wiki | `READ_CHOSEN_FOLDER`, `EDIT_CHOSEN_FILE` |

L’audit ne conclut pas que toutes les permissions sont suffisantes pour toute
version Peergos. Il compare le contrat officiel publié et les routes visibles
du dépôt; la version serveur réellement déployée et les permissions affichées
à l’installation restent à confirmer sur une instance de test autorisée.
