# Spécification Technique : Plateforme E2EE « Drive + Google Workspace + Media Center » sur Peergos

**Version :** 1.1  
**Cible :** Agent de développement autonome / Ingénierie DevOps & Fullstack  
**Objectif :** Déployer une instance auto-hébergée **Peergos** adossée à un stockage objet **S3**, configurée comme alternative complète à **Google Workspace / Drive** (bureautique, markdown/wiki, schémas, PDF, kanban, agenda, coffre-fort, photos) et dotée d'une expérience **Media Center type Jellyfin** (films, séries, musique, livres audio, BD/mangas) chiffrée de bout en bout (*Zero-Knowledge*).

---

## 1. Architecture Globale & Contraintes Cryptographiques

### 1.1 Topologie du système

```text
+-----------------------------------------------------------------------------------+
|                        CLIENT (Navigateur / Desktop / Mobile)                     |
|                                                                                   |
|  +-------------------------------------+   +-----------------------------------+  |
|  |     Interface Web Peergos (Drive)   |   |    Client Natif (FUSE / WebDAV)   |  |
|  |  +-------------------------------+  |   |  - Montage disque local chiffré   |  |
|  |  | Sandbox Custom Apps (iframes) |  |   |  - Lecture directe MKV 4K / DTS   |  |
|  |  | sha256(path).domaine.tld      |  |   |    via MPV / VLC (blocs 5 Mio)    |  |
|  |  | - Media Center (Jellyfin UI)  |  |   |  - Pont CalDAV / CardDAV          |  |
|  |  | - Studio Vidéo / Audio / BD   |  |   +-----------------+-----------------+  |
|  |  | - Suite Office / PDF / Kanban |  |                     |                    |
|  |  +---------------+---------------+  |                     |                    |
|  +------------------|------------------+                     |                    |
+---------------------|----------------------------------------|--------------------+
                      | HTTPS (Wildcard TLS)                   | HTTPS / P2P
                      v                                        v
+-----------------------------------------------------------------------------------+
|                    REVERSE PROXY (Caddy / Nginx + TLS Wildcard)                   |
|              Routage : domaine.tld  ET  *.domaine.tld  -->  :8000                 |
+-----------------------------------------+-----------------------------------------+
                                          |
                                          v
+-----------------------------------------------------------------------------------+
|                        SERVEUR PEERGOS (Conteneur JVM)                            |
|  - Port 8000 (API HTTP / UI)  |  - Port 4001 TCP/UDP (Routage P2P libp2p)         |
|  - Aucun accès aux clés privées ni aux métadonnées en clair                       |
+-----------------------------------------+-----------------------------------------+
                                          |
                                          v  (Blocs chiffrés de 5 Mio)
+-----------------------------------------------------------------------------------+
|                   STOCKAGE OBJET S3 (AWS / Scaleway / MinIO / B2)                 |
|             Données 100 % chiffrées côté client avant transmission                |
+-----------------------------------------------------------------------------------+
```

### 1.2 Règles impératives de conception (Contraintes Peergos)

L'agent de développement doit respecter strictement les trois invariants suivants lors de l'implémentation :

1. **Isolation par sous-domaine Wildcard (`*.domaine.tld`) :** Chaque *Custom App* Peergos s'exécute dans une *iframe* isolée sur un sous-domaine déterministe `https://<sha256(chemin_app)>.<domaine>`. Sans certificat TLS Wildcard valide, aucun module ni lecteur média ne peut démarrer.
2. **Politique CSP stricte (Zéro requête externe / Zéro CDN) :** Le bac à sable des *Custom Apps* bloque toute requête réseau sortante (TMDb, OMDb, `unpkg`, `jsdelivr`, Google Fonts) afin d'empêcher l'exfiltration de données. **Conséquence directe :** toutes les bibliothèques JS/CSS/WASM tierces (`pdf-lib`, `ffmpeg.wasm`, `JSZip`, `FullCalendar` / `Schedule-X`) doivent être téléchargées lors du build et **embarquées localement dans le dossier `assets/vendor/`** de chaque application. Toutes les métadonnées médias doivent être pré-générées avant leur envoi sur Peergos.
3. **Absence de transcodage côté serveur :** Le serveur ne voit que des blocs chiffrés. Le streaming vidéo dans le navigateur repose sur l'interception des requêtes **HTTP Range** par le *Service Worker* local de Peergos (par blocs de `5 Mio`). Les vidéos destinées à la lecture web doivent être encodées dans des formats compatibles HTML5 (`MP4` / `H.264` + `AAC`) ou lues via `vlc.js`, tandis que les fichiers bruts lourds (`MKV 4K HEVC/DTS`) sont lus nativement via le montage client **FUSE/WebDAV**.

---

## 2. Déploiement Infrastructure (Serveur, Reverse Proxy & S3)

### 2.1 Prérequis Réseau et DNS

* **Enregistrements DNS requis :**
  * `A` : `drive.exemple.com` -> `<IP_SERVEUR>`
  * `A` : `*.drive.exemple.com` -> `<IP_SERVEUR>`
* **Ports pare-feu à ouvrir :**
  * `80/tcp` et `443/tcp` (HTTP/HTTPS + défi ACME)
  * `4001/tcp` et `4001/udp` (Réseau pair-à-pair Peergos)
* **Dimensionnement minimal recommandé :** `2 vCPU`, `2 Go RAM` (JVM Peergos), `20 Go SSD` (cache local et base de pointeurs mutables).

### 2.2 Fichier `docker-compose.yml` (Peergos + Caddy Wildcard TLS)

L'agent doit générer l'arborescence d'infrastructure `/opt/peergos-stack/` avec les fichiers suivants :

```yaml
version: "3.8"

services:
  peergos:
    image: ghcr.io/peergos/web-ui:master
    container_name: peergos-server
    restart: unless-stopped
    ports:
      - "4001:4001/tcp"
      - "4001:4001/udp"
    expose:
      - "8000"
    volumes:
      - ./peergos-data:/opt/peergos/data
    environment:
      - JAVA_OPTS=-Xmx1536m -Xms512m
    command: >
      daemon
      -listen-host 0.0.0.0
      -port 8000
      -public-domain ${PEERGOS_DOMAIN}
      -public-server true
      -authed-s3-reads true
      -direct-s3-writes true
      -s3.bucket ${S3_BUCKET}
      -s3.region ${S3_REGION}
      -s3.region.endpoint ${S3_ENDPOINT}
      -s3.accessKey ${S3_ACCESS_KEY}
      -s3.secretKey ${S3_SECRET_KEY}
      -max-users ${PEERGOS_MAX_USERS:-5}
      -default-quota ${PEERGOS_DEFAULT_QUOTA:-2199023255552}

  caddy:
    image: caddy:2-alpine
    container_name: peergos-proxy
    restart: unless-stopped
    ports:
      - "80:80"
      - "443:443"
    environment:
      - PEERGOS_DOMAIN=${PEERGOS_DOMAIN}
      - DNS_API_TOKEN=${DNS_API_TOKEN}
    volumes:
      - ./Caddyfile:/etc/caddy/Caddyfile:ro
      - ./caddy-data:/data
      - ./caddy-config:/config
    depends_on:
      - peergos
```

### 2.3 Configuration Reverse Proxy (`Caddyfile`)

*Note pour l'agent : Adapter le fournisseur DNS (ex. `cloudflare`, `ovh`, `scaleway`) selon l'environnement cible pour résoudre le challenge ACME `DNS-01` obligatoire pour les certificats Wildcard.*

```caddyfile
{$PEERGOS_DOMAIN}, *.{$PEERGOS_DOMAIN} {
    tls {
        dns cloudflare {$DNS_API_TOKEN}
    }

    request_body {
        max_size 50MB
    }

    reverse_proxy peergos:8000 {
        header_up Host {host}
        header_up X-Real-IP {remote_host}
        header_up X-Forwarded-For {remote_host}
        header_up X-Forwarded-Proto {scheme}
    }
}
```

---

## 3. Modules Officiels Prêts à l'Emploi (`Peergos/example-apps`)

L'agent doit cloner le dépôt officiel `https://github.com/Peergos/example-apps` et préparer l'installation des **15 modules existants** ci-dessous pour couvrir les fonctions multimédias, bureautiques, graphiques et ludiques de base :

| # | Catégorie | Module | Dossier source | Rôle dans la plateforme | Permissions clés |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **1** | Vidéo | **VLC.js** | `vlc.js` | Lecteur vidéo WebAssembly (libVLC) pour décoder côté navigateur les formats non supportés par HTML5 (`.mkv`, `.avi`). | `READ_CHOSEN_FOLDER` |
| **2** | Musique | **Audio Player** | `audio-player` | Lecteur musical par dossier avec lecture enchaînée et mémorisation persistante (`persist=true`). | `READ_CHOSEN_FOLDER` |
| **3** | Musique | **Webamp** | `webamp` | Lecteur audio haute-fidélité (clone Winamp 2 WASM) avec égaliseur 10 bandes, playlists et skins `.wsz` (FLAC/MP3/OGG). | `READ_CHOSEN_FOLDER` |
| **4** | Photos | **Album** | `album` | Galerie photo par dossier avec génération et cache de miniatures chiffrées. | `READ_CHOSEN_FOLDER`, `STORE_APP_DATA` |
| **5** | Photos | **PhotoRoll** | `photoroll` | Photothèque chronologique unifiée (équivalent Google Photos) avec support natif du format Apple `HEIC`. | `READ_CHOSEN_FOLDER`, `STORE_APP_DATA` |
| **6** | Photos | **Image Slideshow** | `image-slideshow` | Mode diaporama plein écran pour diffusion continue sur téléviseur ou écran connecté. | `READ_CHOSEN_FOLDER` |
| **7** | Photos | **TUI Image Editor** | `tui-image-editor` | Retouche photo complète dans le navigateur (recadrage, filtres, texte, floutage). | `EDIT_CHOSEN_FILE` |
| **8** | Vie privée | **Metadata Scrubber** | `media-metadata-scrubber` | Suppression des métadonnées EXIF (coordonnées GPS, appareil, date) avant partage de photos/vidéos. | `EDIT_CHOSEN_FILE` |
| **9** | Bureautique | **WebOffice** | `weboffice` | Suite bureautique complète (LibreOffice / ZetaJS WASM) éditant `.docx`, `.xlsx`, `.pptx`, `.odt` sans serveur externe. | `EDIT_CHOSEN_FILE`, `CSP_UNSAFE_EVAL` |
| **10** | Notes | **TUI Markdown** | `tui-markdown-editor` | Éditeur Markdown WYSIWYG riche avec tableaux, blocs de code et check-lists (base pour espace Wiki/Notion). | `EDIT_CHOSEN_FILE` |
| **11** | Notes | **Plain Notes** | `plain-notes` | Prise de notes rapides enregistrant chaque fiche en fichier `.txt` standard dans le Drive. | Aucune (sélecteur natif) |
| **12** | Schémas | **tldraw** | `tldraw` | Tableau blanc collaboratif et éditeur de diagrammes `.tldr` (équivalent Google Drawings / Jamboard). | `EDIT_CHOSEN_FILE` |
| **13** | Sécurité | **Passwords** | `passwords` | Coffre-fort chiffré (Argon2id + AES-256) compatible import/export **Bitwarden** et **KeePassXC** (`.kdbx`). | `STORE_APP_DATA` |
| **14** | Lecture | **Ebook Reader** | `ebookreader` | Liseuse intégrée pour consulter les ouvrages `.epub` directement dans le navigateur. | `READ_CHOSEN_FOLDER` |
| **15** | Détente | **JS-DOSBox / WebXDC** | `jsdosbox` | Émulateur MS-DOS (jeux `.zip` sur le Drive) et mini-jeux multijoueurs tour par tour chiffrés via `/peergos-api/v0/chat/`. | `READ_CHOSEN_FOLDER` |

**Procédure d'installation d'un module dans Peergos :**
1. Copier le répertoire du module (contenant `peergos-app.json` et `assets/index.html`) dans le Drive de l'utilisateur (ex. `/Apps/<nom-module>`).
2. Depuis l'interface web Peergos, ouvrir le menu contextuel sur `peergos-app.json` -> **Install App**.

---

## 4. Spécification de la Custom App Principale « Peergos Media Center » (Expérience Jellyfin)

Pour offrir une véritable interface de type **Jellyfin / Netflix** par-dessus les dossiers chiffrés de Peergos, l'agent doit développer une *Custom App* dédiée nommée `peergos-mediacenter`.

### 4.1 Structure du répertoire de l'application

```text
peergos-mediacenter/
├── peergos-app.json          # Manifeste obligatoire Peergos
└── assets/
    ├── index.html            # Point d'entrée unique (SPA)
    ├── css/
    │   └── app.css           # Styles sombres type Jellyfin (Grilles, Hero banner, Lecteur)
    └── js/
        ├── peergos-client.js # Wrapper pour l'API /peergos-api/v0/
        ├── scanner.js        # Indexation récursive des dossiers accordés + cache JSON
        ├── player.js         # Lecteur HTML5 Range + sous-titres VTT + sauvegarde progression
        └── app.js            # Contrôleur UI (Accueil, Films, Séries, Musique, Détails)
```

### 4.2 Manifeste obligatoire (`peergos-app.json`)

L'agent doit respecter strictement les contraintes de longueur imposées par Peergos (`displayName` <= 25 chars alphanumériques/tirets/underscores, `description` <= 100 chars, `author` <= 32 chars) :

```json
{
  "schemaVersion": 1,
  "displayName": "Peergos_MediaCenter",
  "version": "1.0.0-initial",
  "description": "Interface Media Center type Jellyfin pour films, series et musique E2EE.",
  "author": "SelfHostedAdmin",
  "launchable": true,
  "folderAction": true,
  "libraryFolders": true,
  "fileExtensions": ["mp4", "webm", "mkv", "mp3", "flac", "ogg", "m4a"],
  "fileTypes": ["video", "audio"],
  "permissions": [
    "STORE_APP_DATA",
    "READ_CHOSEN_FOLDER"
  ]
}
```

### 4.3 Contrat d'API Interne Peergos (`/peergos-api/v0/`)

Toutes les interactions entre une *Custom App* et le Drive chiffré passent par `fetch()` vers `/peergos-api/v0/` (intercepté par le *Service Worker* de la sandbox) :

#### A. Gestion des dossiers accordés (`Granted Folders`)
```javascript
// 1. Récupérer les accès persistants existants au démarrage
const res = await fetch('/peergos-api/v0/grants/');
const grants = await res.json();
const activeGrants = grants.filter(g => !g.stale);

// 2. Demander l'accès persistant au dossier /Media si absent
if (activeGrants.length === 0) {
  const pickerRes = await fetch('/peergos-api/v0/folders?persist=true');
  const newGrants = await pickerRes.json();
  // Retourne [{ grantId, path, write, persist, granted, stale }]
}
```

#### B. Exploration de l'arborescence et Streaming direct
* **Lister le contenu d'un sous-dossier :**
  `GET /peergos-api/v0/folder/<grantId>/<chemin_relatif>/`
  *Réponse JSON :* `{ "files": ["film.mp4", "poster.jpg", "metadata.json"], "subFolders": ["Saison 01"] }`
* **Lire un fichier JSON de métadonnées :**
  `GET /peergos-api/v0/folder/<grantId>/<chemin_relatif>/metadata.json`
* **Afficher une jaquette (`poster.jpg` / `backdrop.jpg`) :**
  `<img src="/peergos-api/v0/folder/${grantId}/${path}/poster.jpg" loading="lazy" />`
* **Diffuser une vidéo avec avance rapide (*HTTP Range*) :**
  ```html
  <video controls preload="metadata">
    <source src="/peergos-api/v0/folder/${grantId}/${path}/film.mp4" type="video/mp4" />
    <track kind="subtitles" srclang="fr" label="Français" src="/peergos-api/v0/folder/${grantId}/${path}/sub_fr.vtt" default />
  </video>
  ```

#### C. Persistance de l'index et de la reprise de lecture (`STORE_APP_DATA`)
* **Sauvegarder l'index du catalogue (`catalog.json`) :** `PUT /peergos-api/v0/data/catalog.json`
* **Sauvegarder l'avancement de lecture (`watch-progress.json`) :** `PUT /peergos-api/v0/data/watch-progress.json`
  ```json
  {
    "items": {
      "Films/Inception (2010)/Inception.mp4": {
        "positionSeconds": 3420,
        "durationSeconds": 8880,
        "updatedAt": 1765480000000,
        "completed": false
      }
    }
  }
  ```

### 4.4 Exigences fonctionnelles de l'interface UI (`assets/index.html`)

L'agent doit implémenter les vues suivantes en Vanilla JS / CSS moderne (sans dépendance CDN externe) :
1. **Détection automatique du thème et de la langue Peergos :** Lire les paramètres URL `?theme=dark-mode` et `?lang=fr` transmis à l'iframe.
2. **Écran d'accueil (Dashboard Jellyfin-like) :**
   * Bannière *Hero* mettant en avant un film aléatoire avec son `backdrop.jpg`, note, année et bouton « Lire ».
   * Carrousel **« Reprendre la lecture »** alimenté par `watch-progress.json` avec barre de progression visuelle sur chaque carte.
   * Carrousels **« Derniers Films ajoutés »**, **« Séries TV »** et **« Musique »**.
   * Barre de recherche instantanée (filtrage par titre, genre, année, acteur sur `catalog.json`) et bouton **« Scanner la bibliothèque »** pour réindexer les nouveaux fichiers.
3. **Vue Détails (Film ou Série) :** Affichage de `poster.jpg`, synopsis, durée, genres, casting, et sélecteur d'onglets par `Saison XX` pour les séries.
4. **Lecteur Vidéo & Audio Intégré :**
   * Sauvegarde automatique de la position (`currentTime`) toutes les 15 secondes dans `watch-progress.json`.
   * Sélecteur de pistes de sous-titres `.vtt` détectées dans le dossier du média.
   * Bouton de bascule **« Ouvrir dans VLC.js »** ou **« Copier le chemin local FUSE »** en cas d'erreur de décodage codec (`MEDIA_ERR_SRC_NOT_SUPPORTED`).

---

## 5. Spécifications des 6 Custom Apps Complémentaires à Générer

Pour combler les manques fonctionnels entre Peergos et un écosystème complet **Google Workspace + Media Center**, l'agent autonome doit développer **6 applications complémentaires autonomes** dans `/Apps/`.

**Règle commune obligatoire :** Chaque dépendance tierce doit être vendored (copiée en local dans `assets/vendor/`) lors du build afin de fonctionner hors-ligne et sous la politique CSP stricte de Peergos.

### 5.1 `peergos-pdf-studio` — Boîte à Outils PDF Complète
* **Objectif :** Équivalent privé d'iLovePDF / Adobe Acrobat web pour manipuler des documents administratifs sans jamais les exposer hors du navigateur.
* **Bibliothèque locale à embarquer :** `pdf-lib` (`assets/vendor/pdf-lib.min.js`).
* **Manifeste (`peergos-app.json`) :**
  * `displayName`: `"Peergos_PDF_Studio"`
  * `fileExtensions`: `["pdf"]`, `mimeTypes`: `["application/pdf"]`
  * `launchable`: `true`, `permissions`: `["EDIT_CHOSEN_FILE", "READ_CHOSEN_FOLDER"]`
* **Fonctionnalités requises :**
  * Fusionner plusieurs PDF sélectionnés via `/peergos-api/v0/file-picker?extension=pdf`.
  * Extraire une plage de pages, supprimer des pages ou pivoter des pages à 90°/180°.
  * Dessiner une signature manuscrite sur un canvas HTML5 et l'incruster en image PNG sur une page donnée.
  * Sauvegarder le résultat via `/peergos-api/v0/save/document-modifie.pdf`.

### 5.2 `peergos-kanban` — Gestionnaire de Projets Kanban & Watchlist
* **Objectif :** Tableau Kanban (`À faire / En cours / Terminé`) pour piloter les projets personnels, listes partagées ou la *Watchlist* de films/séries à voir.
* **Bibliothèque locale :** Aucune (100 % Vanilla JS + HTML5 Drag & Drop API).
* **Manifeste (`peergos-app.json`) :**
  * `displayName`: `"Peergos_Kanban"`
  * `fileExtensions`: `["kanban"]`, `newFileExtensions`: `[{"extension": "kanban", "name": "Tableau Kanban"}]`
  * `launchable`: `true`, `permissions`: `["EDIT_CHOSEN_FILE", "STORE_APP_DATA"]`
* **Fonctionnalités requises :**
  * Création de colonnes personnalisables, cartes avec étiquettes couleur, date d'échéance, description Markdown et glisser-déposer.
  * Double mode de stockage : ouverture/édition directe de fichiers `.kanban` partageables avec des contacts Peergos (`EDIT_CHOSEN_FILE`) ou tableaux privés persistés dans `/peergos-api/v0/data/boards.json`.

### 5.3 `peergos-clip-studio` — Studio de Découpe & Conversion Vidéo Navigateur
* **Objectif :** Éditeur vidéo léger exécuté 100 % côté client pour découper un extrait, remuxer un `.mkv` en `.mp4` ou extraire une piste audio MP3 sans quitter Peergos.
* **Bibliothèque locale à embarquer :** `@ffmpeg/ffmpeg` + `@ffmpeg/core` en mode **single-thread** (`assets/vendor/ffmpeg/` — obligatoire car les iframes Peergos n'ont pas forcément les en-têtes `Cross-Origin-Embedder-Policy` requis pour `SharedArrayBuffer`).
* **Manifeste (`peergos-app.json`) :**
  * `displayName`: `"Peergos_Clip_Studio"`
  * `fileExtensions`: `["mp4", "mkv", "avi", "mov", "webm"]`
  * `launchable`: `true`, `permissions`: `["READ_CHOSEN_FOLDER"]`
* **Fonctionnalités requises :**
  * Sélection d'un timecode de début et de fin (`-ss` / `-to`) avec copie de flux sans perte (`-c copy`).
  * Conversion rapide de conteneur (`MKV -> MP4` avec `-movflags +faststart`) et extraction audio (`-> MP3 / AAC`).
  * Exportation directe vers le Drive via `POST /peergos-api/v0/save/<nom_export>.mp4`.

### 5.4 `peergos-calendar-view` — Agenda Visuel & Planificateur de Sorties
* **Objectif :** Offrir une interface type **Google Agenda** (vues Mois, Semaine, Jour, Agenda) par-dessus des fichiers `.ics` stockés dans le Drive, avec intégration optionnelle des dates de sortie médias.
* **Bibliothèque locale à embarquer :** `FullCalendar` (`assets/vendor/fullcalendar.global.min.js`) + parseur léger `ical.js` (`assets/vendor/ical.min.js`).
* **Manifeste (`peergos-app.json`) :**
  * `displayName`: `"Peergos_Agenda"`
  * `fileExtensions`: `["ics"]`, `launchable`: `true`, `libraryFolders`: `true`
  * `permissions`: `["STORE_APP_DATA", "READ_CHOSEN_FOLDER"]`
* **Fonctionnalités requises :**
  * Création, modification et suppression d'événements avec codes couleur, récurrences et export/import standard `.ics` compatible avec le pont CalDAV natif de Peergos.
  * Lecture optionnelle en lecture seule du fichier `catalog.json` (si partagé dans un dossier commun `/Media`) pour afficher sur le calendrier les sorties d'épisodes ou anniversaires de films.

### 5.5 `peergos-podcaster` — Lecteur de Livres Audio & Podcasts
* **Objectif :** Lecteur audio spécialisé pour les contenus longs (`.m4b`, `.mp3`, `.ogg` de plusieurs heures) avec mémorisation précise de la position et chapitrage.
* **Bibliothèque locale :** Aucune (Web Audio API + HTML5 `<audio>` natif).
* **Manifeste (`peergos-app.json`) :**
  * `displayName`: `"Peergos_Podcaster"`
  * `fileExtensions`: `["m4b", "mp3", "ogg", "opus", "m4a"]`
  * `launchable`: `true`, `folderAction`: `true`, `libraryFolders`: `true`
  * `permissions`: `["STORE_APP_DATA", "READ_CHOSEN_FOLDER"]`
* **Fonctionnalités requises :**
  * Sauvegarde automatique de la position à la seconde près toutes les 10 secondes dans `/peergos-api/v0/data/audiobooks-state.json`.
  * Boutons de saut rapide (`-15s` / `+30s`), contrôle de vitesse (`1.0x`, `1.25x`, `1.5x`, `1.75x`, `2.0x`), minuterie de mise en veille (*Sleep Timer*) et marque-pages horodatés annotables.

### 5.6 `peergos-comic-reader` — Liseuse de BD, Comics & Mangas
* **Objectif :** Liseuse dédiée aux archives illustrées (`.cbz`, `.zip`) stockées dans le Drive.
* **Bibliothèque locale à embarquer :** `JSZip` (`assets/vendor/jszip.min.js`).
* **Manifeste (`peergos-app.json`) :**
  * `displayName`: `"Peergos_Comics"`
  * `fileExtensions`: `["cbz", "zip"]`
  * `launchable`: `true`, `folderAction`: `true`, `libraryFolders`: `true`
  * `permissions`: `["STORE_APP_DATA", "READ_CHOSEN_FOLDER"]`
* **Fonctionnalités requises :**
  * Décompression en mémoire côté client via `JSZip` et tri naturel alphanumérique des planches (`001.jpg`, `002.png`, `010.webp`).
  * Trois modes d'affichage : **Page simple**, **Double-page** (BD franco-belge) et **Défilement vertical continu** (Webtoon / Manga), plus sens de lecture gauche-droite ou droite-gauche (Manga).
  * Sauvegarde de la dernière page lue par album dans `/peergos-api/v0/data/comics-progress.json`.

*(Note sur l'extension Wiki pour `tui-markdown-editor` : L'agent peut également dupliquer le dossier `tui-markdown-editor` vers `peergos-wiki` en ajoutant `"libraryFolders": true` et `"READ_CHOSEN_FOLDER"` afin d'afficher une arborescence latérale permanente du dossier `/Notes` pour naviguer entre les fiches Markdown comme dans Notion/Obsidian.)*

---

## 6. Pipeline d'Ingestion & Préparation des Médias (CLI / Automation)

Puisque la sandbox web Peergos interdit les appels réseau externes, un script d'ingestion côté poste client ou serveur de pré-traitement (`ingest-media.py`) doit préparer les médias avant leur synchronisation vers Peergos.

### 6.1 Convention d'arborescence standardisée dans le Drive

```text
/
├── Apps/                          # Dossiers des 15 modules officiels + 7 Custom Apps générées
├── Documents/                     # Fichiers Office (.docx/.xlsx), PDF, tableaux .kanban
├── Notes/                         # Base de connaissances Markdown (.md) et schémas (.tldr)
└── Media/
    ├── Films/
    │   └── Inception (2010)/
    │       ├── Inception (2010).mp4   # Encodé H.264 + AAC (lecture web instantanée)
    │       ├── sub_fr.vtt             # Sous-titres convertis en WebVTT
    │       ├── poster.jpg             # Affiche verticale (ratio 2:3, ~500x750px)
    │       ├── backdrop.jpg           # Fond horizontal (ratio 16:9, ~1280x720px)
    │       └── metadata.json          # Métadonnées extraites de TMDb
    ├── Series/
    │   └── Severance (2022)/
    │       ├── poster.jpg
    │       ├── backdrop.jpg
    │       ├── metadata.json
    │       └── Saison 01/
    │           ├── S01E01 - Good News About Hell.mp4
    │           ├── S01E01 - Good News About Hell.vtt
    │           └── S01E01.json
    ├── Musique/
    │   └── Daft Punk/
    │       └── Random Access Memories (2013)/
    │           ├── cover.jpg
    │           └── 01 - Give Life Back to Music.flac
    ├── Podcasts/                  # Livres audio (.m4b) et épisodes (.mp3)
    └── BD/                        # Bandes dessinées et mangas (.cbz)
```

### 6.2 Schéma du fichier `metadata.json`

```json
{
  "type": "movie",
  "title": "Inception",
  "originalTitle": "Inception",
  "year": 2010,
  "overview": "Dom Cobb est un voleur expérimenté dans l'art périlleux de l'extraction...",
  "genres": ["Action", "Science-Fiction", "Aventure"],
  "rating": 8.4,
  "durationMinutes": 148,
  "cast": ["Leonardo DiCaprio", "Joseph Gordon-Levitt", "Elliot Page"],
  "videoFile": "Inception (2010).mp4",
  "subtitles": [
    { "lang": "fr", "label": "Français", "file": "sub_fr.vtt" }
  ]
}
```

### 6.3 Règles de transcodage FFmpeg (Compatibilité Navigateur vs Qualité)

L'agent doit implémenter dans le script d'ingestion la logique FFmpeg suivante :

1. **Cas A — Vidéo déjà en `H.264` et Audio en `AAC` (Remuxage sans perte en ~5 secondes) :**
   ```bash
   ffmpeg -i input.mkv -c:v copy -c:a copy -movflags +faststart output.mp4
   ```
2. **Cas B — Vidéo en `H.264`, mais Audio en `AC3` / `E-AC3` / `DTS` (Copie vidéo + conversion audio AAC stéréo compatible navigateur) :**
   ```bash
   ffmpeg -i input.mkv -c:v copy -c:a aac -b:a 256k -ac 2 -movflags +faststart output.mp4
   ```
3. **Cas C — Vidéo en `HEVC (H.265)` ou `AV1` destinée au streaming web mobile/navigateur :**
   ```bash
   ffmpeg -i input.mkv -c:v libx264 -crf 20 -preset medium -pix_fmt yuv420p -c:a aac -b:a 256k -ac 2 -movflags +faststart output.mp4
   ```
4. **Extraction et conversion des sous-titres internes `.srt` en `.vtt` :**
   ```bash
   ffmpeg -i input.mkv -map 0:s:0 sub_fr.vtt
   ```
*(Note : L'option `-movflags +faststart` est obligatoire : elle déplace l'atome `moov` au début du fichier MP4 afin que Peergos puisse démarrer la lecture dès le premier bloc de `5 Mio` sans lire la fin du fichier.)*

---

## 7. Configuration Client Hybride (FUSE, WebDAV, CalDAV/CardDAV & Mobile)

Pour compléter l'interface web et permettre la lecture de fichiers `MKV 4K HDR / DTS` non transcodés ainsi que la synchronisation Drive :

1. **Client Desktop & Montage FUSE (Linux / Windows / macOS) :**
   * **Linux (Flatpak) :**
     ```bash
     flatpak remote-add --if-not-exists peergos https://flatpak.peergos.org/peergos.flatpakrepo
     flatpak install -y peergos org.peergos.Peergos
     ```
   * **Montage système :** Activer le montage FUSE (`gvfs-fuse` sous Linux ou lecteur virtuel sous Windows) depuis le client Peergos. Les lecteurs **MPV** et **VLC** peuvent ouvrir directement les fichiers du répertoire monté ; seul le flux lu est déchiffré bloc par bloc à la volée.
2. **Synchronisation Agenda & Contacts (CalDAV / CardDAV) :**
   * Activer le pont local dans le client Desktop Peergos (`http://localhost:8000` / pont DAV) pour connecter Thunderbird, GNOME Calendar/Contacts ou DAVx5 sur Android.
3. **Client Mobile Android :**
   * Installer l'application officielle Peergos Android pour activer la sauvegarde automatique des photos/vidéos caméra (consultables ensuite via le module `photoroll` ou `album`) et la synchronisation bidirectionnelle de dossiers locaux.

---

## 8. Plan d'Exécution & Checklist de Validation pour l'Agent Autonome

L'agent doit exécuter les phases suivantes dans l'ordre et valider chaque critère avant de passer à l'étape suivante :

* [ ] **Phase 1 — Infrastructure & Sécurité :**
  * Générer `.env`, `docker-compose.yml` et `Caddyfile`.
  * Démarrer la stack et vérifier la validité du certificat TLS Wildcard sur `https://<domaine>` et `https://test.<domaine>`.
  * Créer le compte administrateur et vérifier l'écriture d'un fichier test dans le bucket S3 (confirmer l'absence de noms ou contenus en clair sur S3).
* [ ] **Phase 2 — Déploiement des 15 Modules Officiels :**
  * Cloner `https://github.com/Peergos/example-apps`.
  * Importer et installer les 15 modules listés en Section 3 dans `/Apps/` (incluant `tui-markdown-editor`, `tldraw`, `tui-image-editor`, `media-metadata-scrubber` et `jsdosbox`).
* [ ] **Phase 3 — Développement de `peergos-mediacenter` :**
  * Générer `peergos-app.json` et l'ensemble des fichiers frontend sous `assets/` (zéro requête externe, 100 % autonome).
  * Valider le flux d'autorisation `/peergos-api/v0/grants/`, le scan d'arborescence, la persistance `watch-progress.json` et la lecture vidéo avec avance rapide (*Range*).
* [ ] **Phase 4 — Développement des 6 Custom Apps Complémentaires (Workspace & Média étendu) :**
  * Télécharger en local (`assets/vendor/`) les bibliothèques requises (`pdf-lib`, `ffmpeg.wasm` single-thread, `FullCalendar` + `ical.js`, `JSZip`) et vérifier l'absence totale d'appels CDN externes dans le code source.
  * Générer et installer `peergos-pdf-studio`, `peergos-kanban`, `peergos-clip-studio`, `peergos-calendar-view`, `peergos-podcaster`, `peergos-comic-reader` (ainsi que la variante `peergos-wiki` de `tui-markdown-editor`).
* [ ] **Phase 5 — Pipeline d'Ingestion :**
  * Implémenter `ingest-media.py` (appel API TMDb côté poste d'ingestion pour générer `metadata.json`, `poster.jpg`, `backdrop.jpg` + conversion FFmpeg `-movflags +faststart` + génération `.vtt`).
  * Tester l'ingestion d'un film, d'une saison de série, d'un livre audio `.m4b` et d'une BD `.cbz` vers `/Media/` via le point de montage Peergos.
* [ ] **Phase 6 — Validation End-to-End :**
  * Ouvrir `Peergos_MediaCenter` depuis le Launcher Peergos, accorder l'accès persistant à `/Media`, vérifier l'affichage des jaquettes, lancer la lecture d'un film, effectuer un saut à 50 % de la durée, fermer l'application, la rouvrir et confirmer la reprise exacte à la seconde enregistrée.
  * Valider le fonctionnement hors-CDN de chacune des 6 *Custom Apps* complémentaires (fusion PDF, glisser-déposer Kanban, découpe vidéo WASM, création d'événement `.ics`, reprise podcast et lecture double-page `.cbz`).