# Convention des dossiers média

Cette convention décrit la sortie locale de `ingest-media.py`. Elle reprend la structure de la section 6 de la spécification et ajoute des dossiers séparés par épisode pour permettre d'associer sans ambiguïté un fichier vidéo, ses sous-titres et `metadata.json`.

```text
Media/
├── Films/
│   └── Inception (2010)/
│       ├── Inception (2010).mp4
│       ├── poster.png                 # .jpg si c'est l'extension source
│       ├── backdrop.jpg               # .png si c'est l'extension source
│       ├── sub_fr.vtt
│       └── metadata.json
├── Series/
│   └── Severance (2022)/
│       ├── poster.jpg                 # .png si c'est l'extension source
│       ├── backdrop.png               # .jpg si c'est l'extension source
│       ├── metadata.json              # type=series
│       └── Saison 01/
│           └── S01E01 - Good News About Hell/
│               ├── S01E01 - Good News About Hell.mp4
│               ├── S01E01 - Good News About Hell.vtt
│               └── metadata.json      # type=episode
├── Musique/
│   └── Daft Punk/
│       └── Random Access Memories (2013)/
│           ├── cover.jpg
│           ├── 01 - Give Life Back to Music.flac
│           └── metadata.json          # type=music, par piste
├── Livres audio/
│   └── Le Hobbit/
│       ├── Le Hobbit.m4b
│       ├── cover.jpg
│       └── metadata.json              # type=audiobook
└── BD/
    └── Persepolis/
        ├── Persepolis.cbz
        ├── cover.jpg                  # facultative
        └── metadata.json              # type=comic
```

## Règles de nommage et de sûreté

- Les noms de dossier et de fichier sont des composants relatifs simples. Ils ne commencent pas par `/`, ne contiennent ni `..`, ni séparateur de chemin intégré, ni caractères de contrôle. Les titres TMDb sont nettoyés avant d'être utilisés comme noms; conserver l'identifiant de la source dans les métadonnées plutôt que dans le chemin.
- Le nom fourni par l'utilisateur reste la référence pour les fichiers originaux. La préparation produit une copie dans le dossier de sortie explicite; elle ne renomme, ne déplace ni ne supprime la source.
- Une destination déjà existante est une collision à signaler. Le comportement par défaut est de ne pas remplacer un fichier, une affiche ou des métadonnées existantes.
- Les affiches et fonds utilisent respectivement `poster.jpg` ou `poster.png`, et `backdrop.jpg` ou `backdrop.png`, selon l'extension de l'image fournie par TMDb. Le pipeline stdlib conserve ces octets et ne ré-encode pas les images; il accepte `.jpg`, `.jpeg` (nommé `.jpg`) et `.png`. Une autre extension d'image est ignorée plutôt que téléchargée sous une extension incorrecte. `metadata.json` donne le nom réel dans `posterFile` et `backdropFile`. Une image absente est omise; ne créer ni image factice ni champ de chemin qui ne correspond à aucun fichier. `cover.jpg` reste le nom conventionnel pour musique, livre audio et BD lorsqu'une couverture existe. Pour une BD, l'archive `.cbz` est le contenu principal et `cover.jpg` reste facultative.
- Les chemins dans `videoFile`, `audioFile`, `comicFile`, `coverFile`, `posterFile`, `backdropFile` et `subtitles[].file` sont relatifs au dossier contenant `metadata.json`, sans `/` initial ni remontée `..`.
- Les sous-titres sont des fichiers WebVTT `.vtt`. `subtitles[]` lie chaque piste à un fichier présent dans le même dossier avec une langue BCP 47 courte et un libellé lisible.
- Les images/métadonnées récupérées de TMDb doivent être identifiées dans `source`, avec fournisseur, ID de contenu, type de média et date de récupération quand ces valeurs sont disponibles. Les notices d'attribution TMDb doivent rester présentes dans le guide/outil qui consomme ces métadonnées.
- La sortie est un chemin local explicitement sélectionné par l'utilisateur. Il peut correspondre à un point de montage Peergos configuré et géré par celui-ci. Le pipeline n'installe pas de montage, ne synchronise pas et ne publie pas de données vers Peergos.

## Compatibilité du catalogue Peergos Media Center

Le scanner de `peergos-mediacenter` lit `metadata.json` dans un dossier et reconnaît `movie`, `series`, `episode` et `music`. Pour les vidéos, renseigner `videoFile`; pour `series`, placer ses sous-dossiers de saisons en dessous du dossier racine. Chaque dossier d'épisode porte son propre `metadata.json` et `videoFile`. Les pistes audio reconnues sont présentées comme `music`.

Le format de métadonnées permet aussi `audiobook` et `comic`. Pour `comic`, `comicFile` pointe vers l'archive `.cbz` principale et `coverFile` est facultatif. Le Media Center actuel n'indexe pas les BD et ne distingue pas les livres audio de la musique dans son interface. Leur présence dans ce schéma ne prétend pas ajouter ces vues à l'application.

## Dates pour le calendrier partagé

Les sidecars vidéo peuvent porter `releaseDate` pour un film ou `airDate` pour une série ou un épisode, toujours au format ISO strict `YYYY-MM-DD` entre `0001-01-01` et `9998-12-31` inclus. L'année 9999 est refusée pour garder une fin exclusive compatible avec FullCalendar. Le pipeline TMDb préserve la date cinéma d'un film et la première diffusion d'une série. Pour une date propre à un épisode, `ingest-media.py video --kind tv` accepte `--air-date YYYY-MM-DD`; sans cette option, aucune date d'épisode n'est inventée. Le scanner conserve ces valeurs valides dans ses entrées du catalogue.

Agenda lit seulement le `catalog.json` choisi par l'utilisateur dans le dossier partagé `/Media`. Il affiche les films avec `releaseDate` comme anniversaires annuels et les épisodes avec `airDate` (ou `releaseDate` pour les catalogues compatibles) comme événements uniques. Les entrées dont le type est absent/ambigu utilisent une date unique; les types explicitement audio/musique/BD et les dates mal formées sont ignorés. Voir [`MEDIA_RELEASE_CATALOG.md`](MEDIA_RELEASE_CATALOG.md) pour le contrat de lecture, l'intervalle affiché, les limites et l'isolation des événements privés.
