# QA Phase 5 — Pipeline d’ingestion des médias

## Résultat

Validation statique et unitaire réussie pour le CLI local `ingest-media.py`, son schéma metadata et ses sorties simulées. La suite ne contacte pas TMDb, ne lance pas `ffmpeg`/`ffprobe` sur un média et ne synchronise rien vers Peergos.

## Validations reproductibles

Depuis la racine du dépôt :

```sh
python3 -m unittest discover -s tests/phase5 -v
python3 -m py_compile ingest-media.py tests/phase5/test_ingest_media.py
python3 -m json.tool ingest-metadata.schema.json >/dev/null
git diff --check
```

Résultats observés le 11 décembre 2026 :

- `python3 -m unittest discover -s tests/phase5 -v` : **26 tests réussis**, 0 échec, en 0,020 s.
- `py_compile` du CLI et du module de tests : réussite.
- Parsing JSON du schéma : réussite.
- `git diff --check` : réussite.

La suite utilise des réponses HTTP, des flux `ffprobe`, des sorties `ffmpeg` et des entrées de staging synthétiques. Elle couvre les codecs remux/transcode, `-movflags +faststart`, l’extraction SRT vers WebVTT, l’authentification TMDb v3 et la rédaction de la clé, les chemins explicites, la traversée et les liens symboliques, les limites d’année, les sorties de films/séries/épisodes, les fichiers annexes du schéma, la préservation des sources, l’absence d’écrasement et le nettoyage des fichiers temporaires lors d’échecs.

Le JSON Schema est parsé et les champs/objets produits par les tests sont contrôlés par la suite maison. Le paquet `jsonschema` n’est pas installé; le schéma Draft 2020-12 n’a donc pas été exécuté contre un validateur JSON Schema complet.

## Runtime et dépendances

- Python observé : `3.14.10`; le CLI utilise uniquement la bibliothèque standard, sans dépendance Python externe ni lockfile de paquets.
- `ffmpeg` et `ffprobe` sont présents sur le `PATH` de l’environnement QA, tous deux en version `8.1.4`. Le projet ne les installe ni ne les épingle. La licence précise d’un binaire FFmpeg dépend de la configuration de build de la machine; aucun binaire n’est fourni dans ce dépôt.
- Aucun traitement réel de fichier média, aucune exécution réelle FFmpeg/ffprobe et aucun contrôle matériel, débit, HDR ou codec optionnel n’ont été réalisés.

## TMDb : provenance, attribution et limites

Le CLI utilise les endpoints TMDb API v3 documentés pour rechercher puis obtenir les détails des films et séries. La clé v3 est lue depuis `TMDB_API_KEY`, ajoutée au paramètre de requête `api_key` sur les appels HTTPS, n’est pas une option CLI et ne doit pas être imprimée. Les tests emploient une clé factice uniquement dans un mock. L’accès réel, la validité d’une clé, les limites de débit et les téléchargements d’images n’ont pas été testés.

La [FAQ officielle TMDb](https://developer.themoviedb.org/docs/faq) indique que l’API développeur est gratuite pour un usage non commercial avec attribution; l’usage commercial doit être discuté avec TMDb. Elle demande le logo TMDb pour identifier l’usage de l’API, la mention « This product uses the TMDB API but is not endorsed or certified by TMDB. » et un placement dans une zone About/Credits. Le CLI expose cette mention et les liens via `--about`; il ne livre ni n’affiche le logo approuvé. Le guide d’utilisation signale que toute application distribuée ou présentée avec l’API doit utiliser le logo approuvé et non modifié, disponible via la [page officielle des logos et attributions](https://www.themoviedb.org/about/logos-attribution). Aucun logo ni contenu tiers n’a été copié dans le dépôt.

Sources API officielles : [authentification applicative](https://developer.themoviedb.org/docs/authentication-application), [recherche et détails](https://developer.themoviedb.org/docs/search-and-query-for-details), [construction des URLs d’images](https://developer.themoviedb.org/docs/image-basics). Ces pages décrivent les endpoints et formats utilisés; elles ne constituent pas une validation des droits de redistribution d’une affiche ou d’une métadonnée particulière. Vérifier les conditions TMDb applicables au cas d’usage, notamment avant une exploitation commerciale ou redistribution.

## Essais bloqués / non réalisés

- Accès réel à TMDb, autorisation de la clé, téléchargement d’affiches/fonds, quotas et disponibilité du service.
- Traitement de médias réels avec les codecs installés, compatibilité du conteneur produit dans un lecteur navigateur, qualité visuelle/sonore et durée d’encodage.
- Écriture et synchronisation vers un montage Peergos, publication, déploiement ou validation d’une instance Peergos. Le CLI n’appelle aucun service Peergos et n’initie aucune synchronisation.
- Validation d’un logo TMDb approuvé dans une interface applicative; `--about` ne fait qu’exposer le texte et les liens d’attribution.
