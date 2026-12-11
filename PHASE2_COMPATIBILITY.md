# Compatibilité Peergos — Phase 2

Vérification statique effectuée le 11 décembre 2026 contre la [documentation officielle Custom Apps](https://book.peergos.org/features/apps.html) consultée ce jour, le [catalogue Peergos/example-apps](https://github.com/Peergos/example-apps) sur sa branche `main`, et la spécification produit locale. La documentation ne publie pas de numéro de version serveur associé à ces contrats. Cette note décrit ce qui est documenté; elle ne prouve pas le comportement d'une version de serveur ou d'une application donnée.

## Contrats documentés

| Sujet | Contrat observé dans la documentation | Conséquence pour guuu |
| --- | --- | --- |
| Paquet d'application | Répertoire d'assets HTML/JavaScript/CSS, manifeste obligatoire `peergos-app.json`, entrée `assets/index.html`; le sous-dossier `data/` est l'espace privé de l'app. | Livrer chaque application comme dossier autonome. Vérifier son paquet réellement produit avant de l'importer. |
| Champs du manifeste | `schemaVersion` vaut actuellement 1; `displayName` est limité à 25 caractères (alphanumériques, tiret, soulignement), `description` à 100 caractères et `author` à 32. La documentation décrit `version` au format `Major.Minor.Patch-Suffix`, ainsi que les champs `fileExtensions`, `mimeTypes`, `fileTypes`, `launchable`, `folderAction`, `libraryFolders`, `appIcon`, `template`, `tile`, `newFileExtensions` et `permissions`. | Valider chaque manifeste contre les règles documentées. `libraryFolders` est optionnel pour `folderAction` et autorise un lancement depuis le Launcher sans contexte de dossier, sur les dossiers déjà accordés. Pour `newFileExtensions`, créer aussi le fichier placeholder vide demandé sous `assets/`. |
| Permissions | Liste publiée : `STORE_APP_DATA`, `EDIT_CHOSEN_FILE`, `READ_CHOSEN_FOLDER`, `EXCHANGE_MESSAGES_WITH_FRIENDS`, `USE_MAILBOX`, `MANAGE_CONTACTS`, `ACCESS_PROFILE_PHOTO`, `CSP_UNSAFE_EVAL`. La dernière permet à l'app d'utiliser `eval()`. | Ne déclarer que les droits nécessaires à la fonction réelle. Éviter `CSP_UNSAFE_EVAL` sauf justification examinée. Les permissions ne remplacent pas le consentement d'accès aux dossiers. |
| Sélecteur et grants | `GET /peergos-api/v0/folders` ouvre le sélecteur. Sans `write` ou `persist`, il retourne les chemins choisis; `?persist=true` ou `?write=true` demande plutôt un grant. La réponse contient les valeurs effectivement approuvées (`grantId`, `write`, `persist`, `granted`, `stale`); annulation = tableau vide. `GET /peergos-api/v0/grants/` liste les grants et `DELETE /peergos-api/v0/grants/:grantId` en retire un. | Inspecter la réponse de chaque demande et vérifier les flags effectivement approuvés. Utiliser uniquement `grantId` pour les URLs, jamais le champ `path` qui est destiné à l'affichage et absent pour un grant stale. |
| Ressources accordées | `/peergos-api/v0/folder/:grantId/<chemin-relatif>` adresse les fichiers par chemin relatif. `GET` lit un fichier ou liste `{files, subFolders}`; `PUT` crée/remplace, `POST` crée avec nom généré, `POST?type=directory` crée un dossier, `PATCH` ajoute avec `X-Update-Range: append`, `DELETE` supprime. Les changements sur un grant lecture seule échouent en 403; grant stale/chemin absent en 404; grant inconnu ou chemin interdit en 400. | Construire les URLs avec des segments relatifs validés; ne pas relancer en boucle sur un 404 de grant stale. Demander `write=true` seulement pour les actions qui écrivent dans le dossier. |
| Espace privé et sauvegarde | `/peergos-api/v0/data/...` cible uniquement les fichiers privés de l'app. La documentation spécifie `GET`, `POST`, `PUT`, `DELETE` et `PATCH` (append). `PUT` ou `POST /peergos-api/v0/save/<nom>` ouvre un dialogue de sauvegarde avec le contenu dans le corps. | Index et progression privés peuvent aller dans `data/` avec `STORE_APP_DATA`. `/save/` est une action de sauvegarde choisie par l'utilisateur, pas le moyen de modifier un fichier du grant. |
| Pickers | `GET /peergos-api/v0/file-picker?extension=...` filtre le sélecteur de fichiers; la réponse réussie est un tableau contenant le chemin sélectionné. `GET /folders` supporte aussi `multiple=false` pour ne choisir qu'un dossier. | Après le sélecteur, contrôler le tableau retourné (y compris l'annulation). Le picker seul ne constitue pas un grant persistant. |
| Streaming | Une URL de fichier sous `/folder/:grantId/` peut être utilisée directement dans le balisage HTML. La documentation affirme que les requêtes Range et le streaming y fonctionnent comme pour tout autre fichier. | L'API Peergos documente l'accès Range; les codecs, le conteneur, le seek réel et les sous-titres dépendent encore du navigateur, du serveur et des fichiers de test. |
| Thème et langue | Les paramètres d'URL `theme` et `lang` sont documentés. `lang` peut être absent sur d'anciennes versions; la doc recommande `navigator.language` comme repli. | Lire les paramètres à l'exécution et prévoir le repli pour la langue. Les valeurs transmises doivent être testées avec la version déployée. |
| Chat | La documentation décrit les API Chat V0 (`/peergos-api/v0/chat/`) et V1 (`/peergos-api/v1/chat/`), avec méthodes et payloads différents. | La présence des routes ne valide pas à elle seule une fonction multiplayer. L'app doit choisir explicitement une version d'API et tester les opérations requises. |
| Isolation et réseau | Les apps sont servies sur un hostname dédié, dans un processus de navigateur séparé, avec CSP destinée à bloquer les requêtes externes. La même documentation signale explicitement que CSP ne bloque pas encore WebRTC dans les navigateurs cités et conseille de n'installer que des apps de confiance. | Ne pas interpréter la CSP comme preuve d'absence de fuite réseau. Auditer le code, les ressources et les dépendances effectivement livrés; ne pas déclarer « zéro requête externe » sans vérification runtime. |

## Écarts et limites de la spécification produit

- Les routes `/grants/`, `/folders`, `/folder/:grantId/...`, `/data/`, `/file-picker`, `/save/` et `/chat/` ont des contrats documentés. Les exemples de la spécification n'explicitent pas toujours toutes les méthodes, les réponses d'annulation ou les permissions effectives; suivre les règles ci-dessus et vérifier la version serveur retenue.
- `READ_CHOSEN_FOLDER` autorise la lecture du dossier choisi ou du dossier de contexte tant que l'app est ouverte. Ce droit ne crée pas automatiquement un grant persistant. Le dialogue de grant est le consentement distinct de l'utilisateur.
- Une app de lecture seule ne devrait pas demander `EDIT_CHOSEN_FILE` ou un grant avec `write=true`. `STORE_APP_DATA` ne se justifie que si l'app conserve des données dans son espace privé.
- Les chemins FUSE/WebDAV locaux ne font pas partie du contrat documenté des Custom Apps. Un bouton « copier le chemin local FUSE » ne peut fonctionner qu'avec un chemin/configuration fourni séparément par le client natif.
- Le protocole d'installation du catalogue est manuel (téléverser le dossier, puis choisir **Install App** sur `peergos-app.json`). Il ne prouve ni l'existence des 15 modules demandés, ni leurs licences, ni leur compatibilité; ces points sont audités séparément dans `PHASE2_CATALOG.md`, `PHASE2_LICENSES.md` et `PHASE2_MANIFESTS.md`.

## Préparation recommandée

1. Importer seulement une application présente et dont la provenance, la licence et les dépendances ont été examinées séparément.
2. Garder la provenance, le commit/tag, le manifeste et les avis de licence de chaque composant embarqué.
3. Contrôler les permissions affichées et demander le consentement de dossier uniquement lorsque la fonction en a besoin.
4. Tester les routes, les erreurs, les grants révoqués/stale, le streaming, le CSP et les parcours réels sur une instance Peergos de test avant de déclarer les apps compatibles ou installables.

## Vérifications non effectuées dans cette phase

Aucune instance Peergos ni aucun compte de test n'était configuré. L'installation des applications, le consentement/révocation de grants, les réponses runtime, le streaming/seek, les codecs, les sous-titres, l'inspection réseau/CSP/WebRTC et les parcours UI restent à exécuter. Cette note n'affirme pas ces résultats.

## Références

- [Documentation officielle Custom Apps Peergos](https://book.peergos.org/features/apps.html) — manifeste, permissions, isolation, API Drive, grants, pickers, streaming et Chat; consultée le 11 décembre 2026.
- [Peergos/example-apps — branche main](https://github.com/Peergos/example-apps) et [README d'installation](https://github.com/Peergos/example-apps/blob/main/README.md).
- [Spécification produit guuu](sp_cification_technique_peergos_drive_media_center%20(1).md).
