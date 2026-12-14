# Cycle 111 — Audit statique des huit Custom Apps

## Portée et résultat

Audit effectué sur le commit `e9f7150` dans le worktree `worker_db`. Les huit manifestes sont du JSON valide, déclarent `schemaVersion: 1`, une version `1.0.0-initial`, `launchable: true` et un `displayName` unique correspondant à l’application. Les huit fichiers `assets/index.html` existent. Aucun manifeste ne déclare d’icône et aucune référence d’icône n’a été relevée dans les pages.

Les permissions et noms de manifeste attendus par le packager sont :

| Dossier | `displayName` | Permissions déclarées |
| --- | --- | --- |
| `peergos-mediacenter` | `Peergos_MediaCenter` | `READ_CHOSEN_FOLDER`, `STORE_APP_DATA` |
| `peergos-pdf-studio` | `Peergos_PDF_Studio` | `READ_CHOSEN_FOLDER` |
| `peergos-kanban` | `Peergos_Kanban` | `EDIT_CHOSEN_FILE`, `STORE_APP_DATA` |
| `peergos-clip-studio` | `Peergos_Clip_Studio` | `READ_CHOSEN_FOLDER` |
| `peergos-calendar-view` | `Peergos_Agenda` | `READ_CHOSEN_FOLDER`, `STORE_APP_DATA` |
| `peergos-podcaster` | `Peergos_Podcaster` | `READ_CHOSEN_FOLDER`, `STORE_APP_DATA` |
| `peergos-comic-reader` | `Peergos_Comics` | `READ_CHOSEN_FOLDER`, `STORE_APP_DATA` |
| `peergos-wiki` | `Peergos_Wiki` | `READ_CHOSEN_FOLDER`, `EDIT_CHOSEN_FILE` |

Le validateur existant `python3 tools/audit_peergos_permissions.py` passe pour les huit manifestes. Il vérifie aussi les routes/grants documentés, mais précise que les grants runtime restent à vérifier séparément.

## Références et dépendances

Les huit points d’entrée HTML et leurs références HTML directes ont été contrôlés par résolution locale. Les imports ES statiques de Calendar (`ical.min.js`, `event-color.mjs`, `media-catalog-client.mjs`, `media-catalog.mjs`) sont relatifs au dossier de l’app. Les dépendances vendues de PDF Studio, Clip Studio, Calendar et Comic Reader sont locales sous `assets/vendor/`; les notices/libellés de licence correspondants sont listés dans l’allowlist ci-dessous.

Deux scripts publics générés sont des exceptions attendues à l’inventaire suivi par Git :

- Media Center : `peergos-mediacenter/assets/js/media-limits.generated.js`;
- Clip Studio : `peergos-clip-studio/assets/js/media-limits.generated.js`.

Ils sont référencés par les deux `index.html`, ignorés par Git et produits par `tools/build_public_media_config.py`. Le staging doit les générer **dans les dossiers de sortie** à l’aide de l’allowlist de ce générateur et des seules valeurs publiques de `.env.example`. Ne pas lire ni copier `.env`, ne pas écrire ces fichiers dans les apps sources et ne pas inclure d’autre configuration. Le générateur expose `build(env_path=..., outputs=(...))` pour choisir ces chemins de staging sans toucher aux fichiers sources.

Aucun lien `<script>`, `<link>`, import ES ou `url()` CSS vers un domaine externe n’a été trouvé dans les références statiques analysées. Les appels `fetch()` des apps construisent les routes API Peergos localement (base relative `/peergos-api/v0` par défaut, ou base d’API Peergos explicitement configurée); ils ne constituent pas une dépendance CDN. La chaîne `https://guuu.invalid/` présente dans le client du catalogue Agenda sert de base synthétique au parseur quand il n’y a pas d’origine de navigateur et n’est pas demandée au réseau. Kanban et Wiki peuvent afficher des liens fournis par les documents saisis; leur navigation éventuelle est une action de l’utilisateur, pas une ressource runtime chargée par la page.

Cet audit statique ne prouve pas l’absence de tout accès réseau construit dynamiquement à l’exécution, ni la compatibilité des workers/WASM ou de la CSP Peergos réelle.

## Allowlist source observée

Politique recommandée : copier uniquement le manifeste, les chemins listés ci-dessous et, lorsqu’il existe, le fichier de notices à la racine. Générer séparément les deux scripts publics indiqués plus haut. Ne pas copier `tests/`, `README.md`, `.gitignore`, `.env*`, `peergos-data/`, les caches ou les fichiers non listés. Les licences sous `assets/vendor/` font partie de l’allowlist runtime à livrer avec leur dépendance.

```text
peergos-mediacenter/
  peergos-app.json
  assets/css/app.css
  assets/index.html
  assets/js/app.js
  assets/js/global-nav.js
  assets/js/peergos-client.js
  assets/js/scanner.js
  assets/js/upload-queue.js
  assets/js/upload-session-store.js
  [généré dans le staging] assets/js/media-limits.generated.js

peergos-pdf-studio/
  peergos-app.json
  THIRD_PARTY_NOTICES.md
  assets/css/app.css
  assets/index.html
  assets/js/app.js
  assets/js/global-nav.js
  assets/js/resource-budget.js
  assets/vendor/pdf-lib.min.js

peergos-kanban/
  peergos-app.json
  assets/board.kanban
  assets/css/app.css
  assets/index.html
  assets/js/app.js
  assets/js/global-nav.js

peergos-clip-studio/
  peergos-app.json
  THIRD_PARTY_NOTICES.md
  assets/css/app.css
  assets/index.html
  assets/js/app.js
  assets/js/global-nav.js
  [généré dans le staging] assets/js/media-limits.generated.js
  assets/vendor/ffmpeg/814.ffmpeg.js
  assets/vendor/ffmpeg/FFMPEG-CORE-LICENSE.md
  assets/vendor/ffmpeg/FFMPEG-WASM-MIT.txt
  assets/vendor/ffmpeg/ffmpeg-core.js
  assets/vendor/ffmpeg/ffmpeg-core.wasm
  assets/vendor/ffmpeg/ffmpeg.js

peergos-calendar-view/
  peergos-app.json
  THIRD_PARTY_NOTICES.md
  assets/css/app.css
  assets/index.html
  assets/js/app.js
  assets/js/event-color.mjs
  assets/js/global-nav.js
  assets/js/media-catalog-client.mjs
  assets/js/media-catalog.mjs
  assets/vendor/FULLCALENDAR-CORE-LICENSE.md
  assets/vendor/FULLCALENDAR-LICENSE.md
  assets/vendor/ICALJS-LICENSE.txt
  assets/vendor/fullcalendar-locales-all.global.min.js
  assets/vendor/fullcalendar.global.min.js
  assets/vendor/ical.min.js

peergos-podcaster/
  peergos-app.json
  assets/css/app.css
  assets/index.html
  assets/js/app.js
  assets/js/global-nav.js

peergos-comic-reader/
  peergos-app.json
  THIRD_PARTY_NOTICES.md
  assets/css/app.css
  assets/index.html
  assets/js/app.js
  assets/js/global-nav.js
  assets/js/image-limits.js
  assets/js/page-resource-window.js
  assets/js/progress-store.js
  assets/js/resource-budget.js
  assets/vendor/jszip.min.js

peergos-wiki/
  peergos-app.json
  assets/css/app.css
  assets/index.html
  assets/js/app.js
  assets/js/global-nav.js
```

L’allowlist représente 71 fichiers sources présents et suivis au moment de l’audit; avec les deux scripts générés en staging, le contenu attendu des huit dossiers est de 73 fichiers. Le packager devra vérifier le nombre réel et les empreintes du résultat après copie/génération plutôt que se fier uniquement à ce compte documentaire.

## Commandes et limites

Commandes exécutées, sans réseau ni écriture de données applicatives :

- lecture des `peergos-app.json` et inventaire `git ls-files` des huit apps;
- validation des références HTML/CSS/imports ES locaux par script Python en lecture seule;
- `python3 tools/audit_peergos_permissions.py` — PASS, 8 manifests;
- inspection des fichiers `THIRD_PARTY_NOTICES.md` et noms de licences.

Aucun dossier Peergos réel, grant, média, bucket S3, `.env`, compte ou runtime n’a été ouvert. Le staging n’a pas été créé par cet audit. Les permissions ne sont pas un test de grants runtime, et le comportement de la version Peergos réelle reste non vérifié.
