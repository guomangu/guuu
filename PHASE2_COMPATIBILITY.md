# Compatibilité Peergos — Phase 2

État vérifié le 11 décembre 2026 à partir de la documentation officielle
[Custom Apps](https://book.peergos.org/features/apps.html), du dépôt
[Peergos/example-apps](https://github.com/Peergos/example-apps) et de la
[spécification du projet](sp_cification_technique_peergos_drive_media_center%20(1).md).
Cette note vérifie les contrats Peergos décrits par la documentation; elle ne
prouve pas le fonctionnement d'une instance ni de chaque application tierce.

## Contrats vérifiés

| Sujet | Contrat documenté | Conséquence pour guuu |
| --- | --- | --- |
| Format d'une app | Fichiers HTML/JS/CSS dans un dossier; manifeste obligatoire `peergos-app.json`; point d'entrée `assets/index.html`. | Garder chaque app autonome dans son dossier et vérifier son manifeste avant import. |
| Champs du manifeste | `schemaVersion` vaut actuellement 1; `displayName` ≤ 25 caractères alphanumériques, tirets ou underscores; `description` ≤ 100 caractères; `author` ≤ 32 caractères; `version` au format `Major.Minor.Patch-Suffix`. `fileExtensions`, `mimeTypes`, `fileTypes`, `launchable`, `folderAction`, `libraryFolders`, `newFileExtensions` et `permissions` sont documentés. | Valider chaque valeur et ne poser `libraryFolders` que sur une app `folderAction` qui doit aussi être lançable sans contexte dossier. Un nouveau type de fichier demande un placeholder vide dans `assets/`. |
| Permissions du manifeste | La documentation énumère `STORE_APP_DATA`, `EDIT_CHOSEN_FILE`, `READ_CHOSEN_FOLDER`, `EXCHANGE_MESSAGES_WITH_FRIENDS`, `USE_MAILBOX`, `MANAGE_CONTACTS`, `ACCESS_PROFILE_PHOTO`, `CSP_UNSAFE_EVAL`. | Les trois permissions de stockage/édition/lecture prévues par le projet sont des noms documentés. N'ajouter les permissions que si le parcours les exige. `CSP_UNSAFE_EVAL` permet à l'app d'utiliser `eval()` et doit être évitée sauf besoin établi. |
| Choix de dossiers / grants | Les grants sont accordés à l'exécution par un dialogue Peergos; aucune permission de manifeste ne leur est dédiée. `GET /peergos-api/v0/folders?persist=true` demande un grant persistant. `GET /peergos-api/v0/grants/` liste les grants; les routes `/folder/:grantId/...` adressent des chemins relatifs. | Demander l'accord utilisateur au moment nécessaire, réutiliser seulement les grants non stale, et ne jamais reconstruire un chemin depuis le champ d'affichage `path`. Pour écrire dans un grant, demander `write=true` et contrôler la réponse. |
| Fichiers / données privées | `GET/POST/PUT/DELETE/PATCH /peergos-api/v0/data/...` s'applique à l'espace de données privé de l'app. `PUT` ou `POST /peergos-api/v0/save/<nom>` ouvre un dialogue de sauvegarde. | Le catalogue et l'état de lecture de Media Center peuvent être gardés dans `data/`. Le bouton de sauvegarde explicite peut employer `/save/`; un fichier choisi est différent des données privées de l'app. |
| Pickers et dossiers | `GET /peergos-api/v0/folders` propose le sélecteur de dossiers; les paramètres `persist` et `write` demandent des grants. `GET /peergos-api/v0/file-picker` accepte `extension`. Les dossiers autorisés sont listés sous `/peergos-api/v0/folder/:grantId/`. | Les parcours PDF avec file picker, l'indexation de dossiers approuvés et l'accès média sont cohérents avec les API documentées, sous réserve de tester la version Peergos déployée. |
| Streaming | La documentation précise que les URLs de fichiers d'un grant fonctionnent directement dans le balisage HTML et que les requêtes Range/streaming sont prises en charge. | Le `<video>` HTML5 peut utiliser une URL de fichier accordé; tester réellement les formats et le seek avec serveur/navigateur cibles. Le support codec reste une contrainte navigateur, pas une promesse du contrat Peergos. |
| Thème / langue | `theme` et `lang` sont transmis comme paramètres d'URL; le fallback de langue est `navigator.language`. | Compatible avec les vues prévues dans la spec; prévoir le fallback décrit. |
| Chat | L'API `/peergos-api/v0/chat/` est documentée pour créer et lire les conversations de l'app. | La présence de l'API ne valide pas à elle seule le jeu multiplayer proposé; l'usage, la confidentialité et les limites doivent être vérifiés avant de le présenter comme une fonction acquise. |

## Écarts et précautions dans la spécification

- Les routes `/grants/`, `/folders`, `/folder/:grantId/...`, `/data/`,
  `/file-picker`, `/save/` et `/chat/` citées dans la spec ont des équivalents
  dans la documentation officielle. Cependant, le détail des réponses de
  certains exemples a évolué; s'appuyer sur le contrat actuel ci-dessus et
  tester avec la version de serveur réellement choisie.
- `READ_CHOSEN_FOLDER` n'est pas le droit qui autorise un grant persistant: le
  dialogue de grant est le consentement utilisateur séparé. La spec ne doit pas
  suggérer que le manifeste suffit à accéder automatiquement à `/Media`.
- Une app de lecture seule ne devrait pas demander `EDIT_CHOSEN_FILE` ou
  `write=true`; une app n'a besoin de `STORE_APP_DATA` que si elle conserve un
  état dans son espace privé Peergos.
- L'instruction de la spec promet l'absence de toute requête réseau externe.
  La documentation décrit une CSP restrictive, mais indique aussi que les
  navigateurs n'appliquent pas encore la restriction CSP à WebRTC. Peergos
  recommande donc de n'installer que des apps de confiance. La CSP ne remplace
  pas l'audit du code, des origines chargées et des dépendances.
- La spécification de Phase 3 décrit un bouton de copie de chemin FUSE. Aucun
  chemin local FUSE/WebDAV n'est fourni par l'API Custom Apps documentée; le
  montage relève du client natif et dépend de sa configuration. Ne pas traiter
  ce bouton comme une intégration web Peergos vérifiée.
- Le protocole d'installation documenté consiste à placer/téléverser le
  répertoire de l'app, puis à installer son manifeste via le menu contextuel.
  L'installation automatique des 15 modules, la présence de leurs dossiers et
  leur compatibilité ne découlent pas de ce protocole; elles sont suivies dans
  l'inventaire catalogue et l'audit de licences.

## Règles de préparation recommandées

1. N'importer que les dossiers effectivement présents et dont la licence et
   les composants embarqués sont vérifiés séparément.
2. Conserver les permissions d'origine des apps officielles sauf modification
   justifiée par une fonction demandée; afficher et examiner les permissions
   avant installation, comme le recommande le README officiel.
3. Pour chaque app préparée, garder sa provenance, son commit/tag source, son
   manifeste et les licences de ses dépendances; ne pas transformer un lien
   README en preuve qu'une fonction (HEIC, codec, synchronisation ou coffre)
   est intégrée et testée.
4. Tester les appels API et chemins de fichiers dans une instance Peergos
   contrôlée avant de déclarer une app installable. Aucun serveur Peergos n'est
   configuré dans ce jalon.

## Références officielles

- [Documentation Custom Apps Peergos](https://book.peergos.org/features/apps.html)
- [Catalogue officiel Peergos/example-apps](https://github.com/Peergos/example-apps)
- [Guide d'installation des apps (README du catalogue)](https://github.com/Peergos/example-apps/blob/main/README.md)
- [Interface web Peergos](https://github.com/Peergos/web-ui)
