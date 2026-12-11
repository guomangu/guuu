# Peergos Podcaster

Standalone HTML5 audio player for MP3, M4A, OGG, OPUS and M4B files. It requests a persistent **read-only** folder grant only after the user presses **Choisir un dossier**. Existing active grants may be scanned at app startup. Progress, bookmarks and notes are stored in the app-private `audiobooks-state.json` file using the documented Peergos data API.

The app also opens a file or folder supplied in Peergos' documented `?path=` launch context. Folder scans use the documented Drive `GET` contract. URLs for remembered grants use the grant ID and relative paths; the grant's display path is never used to build a URL.

The player uses browser audio codecs. Embedded M4B chapters are not extracted; an optional neighboring `metadata.json` may provide a `chapters` array with `title` and `startSeconds`. A real Peergos server is required to validate grants, streaming and private-data persistence.
