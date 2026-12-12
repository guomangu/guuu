# Phase 5 — Metadata, provenance et dépendances

## Format de métadonnées

Chaque média préparé peut recevoir un `metadata.json` adjacent. Sa structure est définie dans [`ingest-metadata.schema.json`](ingest-metadata.schema.json), JSON Schema Draft 2020-12, version de format `schemaVersion: 1`. Les champs consommés par le catalogue Media Center restent compatibles avec son scanner (`type`, `title`, `year`, `releaseDate`, `airDate`, `overview`, `genres`, `rating`, `durationMinutes`, `cast`, `videoFile`, `subtitles`). `releaseDate` est réservé aux films et `airDate` aux séries/épisodes; chaque date doit être une date civile ISO réelle `YYYY-MM-DD` entre `0001-01-01` et `9998-12-31` inclus. L'année 9999 est refusée pour garder une fin exclusive compatible avec FullCalendar. Le schéma ajoute des données de provenance, de série/épisode, de musique, de livre audio et de BD.

Pour un film, `type` vaut `movie`, et `videoFile` nomme le fichier préparé. Le pipeline TMDb préserve sa date de sortie exacte dans `releaseDate`. Pour une série, le dossier parent porte `type: series` et `airDate` indique la première diffusion de la série fournie par TMDb; chaque dossier d'épisode porte `type: episode`, `seriesTitle`, `seasonNumber`, `episodeNumber` et son propre `videoFile`. Une date propre à l'épisode peut être fournie avec `--air-date YYYY-MM-DD` lors de la préparation TV ou écrite dans son sidecar. Ne recopiez pas la première diffusion de la série dans les sidecars d'épisodes. Les pistes musicales utilisent `type: music` et `audioFile`; les livres audio utilisent `type: audiobook` avec `audioFile`. Un sidecar d'audiobook peut aussi contenir `chapters`, un tableau optionnel limité à 100 objets `{title, startSeconds}`. Le champ n'est permis que pour un audiobook; titres et temps sont validés par le schéma.

L'extraction des marqueurs de chapitre intégrés est explicite : `ingest-media.py stage --category audiobooks --extract-chapters` l'ajoute au sidecar uniquement pour un fichier `.m4b`. Elle utilise localement `ffprobe` sous les plafonds de ressources du pipeline, sans réencoder le son ni modifier le fichier source. Un livre sans marqueur exploitable reste lisible et son sidecar ne reçoit pas de tableau `chapters`. Les fichiers déjà présents dans Peergos et non préparés par cette option continuent de prendre en charge les chapitres ajoutés manuellement dans leur sidecar. Les BD utilisent `type: comic` avec `comicFile` obligatoire (archive `.cbz` principale) et `coverFile` facultatif; le Media Center actuel ne présente pas encore de vues dédiées aux BD ou aux livres audio.

Le contrat de lecture du calendrier est précisé dans [`MEDIA_RELEASE_CATALOG.md`](MEDIA_RELEASE_CATALOG.md) : le Media Center propage ces champs dans `catalog.json`, et Agenda ne lit que les dates valides des films et des épisodes.

Les valeurs source sont des données de contenu, pas des licences transférées. Un enregistrement TMDb peut inclure par exemple `source: {"provider":"TMDb","id":27205,"mediaType":"movie","url":"https://www.themoviedb.org/movie/27205","retrievedAt":"2026-12-11T00:00:00Z"}`. N'inclure dans un exemple réel que des identifiants et dates réellement consultés; les valeurs ci-dessus ne sont données qu'à titre de structure. La clé API n'est jamais un champ du JSON.

## TMDb : attribution et limites d'usage

La FAQ officielle TMDb indique que l'accès API gratuit est destiné à un usage non commercial et exige d'attribuer TMDb comme source des données et/ou images. Elle exige le logo TMDb et l'avis exact « This product uses the TMDB API but is not endorsed or certified by TMDB. », dans une section de type About/Credits. Le logo doit rester secondaire au nom de l'application et ne pas suggérer une approbation. Employer un logo approuvé issu de la [page officielle des logos et attributions](https://www.themoviedb.org/about/logos-attribution), sans modifier son aspect. Toute mise en service doit afficher cet avis dans les crédits de l'interface d'ingestion/catalogue qui utilise les données; le champ de provenance des JSON et cette documentation seuls ne remplacent pas cette attribution dans l'application.

Sources officielles consultées le 11 décembre 2026 :

- [FAQ officielle TMDb — API, attribution et notice](https://developer.themoviedb.org/docs/faq)
- [Authentification application TMDb](https://developer.themoviedb.org/docs/authentication-application) — l'authentification API v3 par clé utilise le paramètre de requête `api_key`. L'en-tête Bearer est une méthode distincte qui utilise le « API Read Access Token », pas la clé v3 `TMDB_API_KEY` attendue par ce CLI. La clé reste fournie par l'environnement et ne doit jamais être imprimée.
- [Recherche puis détails TMDb](https://developer.themoviedb.org/docs/search-and-query-for-details)
- [Construction des URLs d'image](https://developer.themoviedb.org/docs/image-basics) — utiliser `base_url`, une taille disponible et le chemin d'image retourné, plutôt qu'une supposition figée.
- [Recherche et affiches de films](https://developer.themoviedb.org/reference/search-movie), [recherche de séries](https://developer.themoviedb.org/reference/search-tv), [images de films](https://developer.themoviedb.org/reference/movie-images) et [images de séries](https://developer.themoviedb.org/reference/tv-series-images).

Comme la clé v3 se trouve dans la query string, toute journalisation doit masquer la valeur `api_key` dans l'URL brute et dans ses paramètres. Les messages d'erreur et chaînes d'exception provenant d'une requête doivent également être expurgés avant affichage ou journalisation; ils ne doivent pas réémettre URL, query ni secret.

La FAQ rappelle que les données et images exposées par l'API ne sont pas revendiquées comme propriété de TMDb; elle ne confère pas une licence générale de redistribution. L'utilisateur doit vérifier les conditions applicables à son projet, notamment avant tout usage commercial ou redistribution. Ce pipeline ne constitue ni une vérification de droits ni une garantie de disponibilité des images.

## Dépendances et licences

Le contrat de ce jalon ne nécessite pas de paquet Python tiers : l'accès HTTPS, JSON, validation des paramètres, fichiers temporaires et déplacements atomiques sont disponibles dans la bibliothèque standard. FFmpeg et ffprobe sont des exécutables externes, versions installées par l'utilisateur; leur code/licence/distribution ne sont pas embarqués par le projet. Les options de compilation de FFmpeg déterminent les codecs effectivement disponibles. Cette documentation ne certifie pas leur présence ou leur exécution sur l'hôte.

| Composant | Version/pin du projet | Provenance | Licence / limites |
| --- | --- | --- | --- |
| Python standard library | Aucune dépendance externe déclarée | Distribution Python locale | Licence de Python; aucune copie de bibliothèque ajoutée au dépôt |
| `ffmpeg` | Version fournie par l'utilisateur, non épinglée ici | Installation système | Licence et codecs varient selon le build; vérifier la distribution installée |
| `ffprobe` | Version fournie par l'utilisateur, non épinglée ici | Fourni avec FFmpeg | Même provenance/licence que le build FFmpeg local |
| API / images TMDb | Service distant, aucun client tiers | API v3 officielle | Conditions TMDb; attribution obligatoire et droits commerciaux à vérifier séparément |

Le pipeline ne peut ni installer FFmpeg, ni déterminer à lui seul si un binaire local est redistribuable. Les tests de Phase 5 doivent mocker les appels HTTP, ffprobe et ffmpeg; ils ne constituent pas une validation des exécutables ou de l'API réelle.
