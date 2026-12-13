# QA Phase 5 — Pipeline d’ingestion des médias

## Point d’entrée reproductible (Cycle 46)

Commande canonique pour la suite hermétique d’ingestion :

```sh
python3 tools/test_phase5_ingestion.py
```

Elle peut aussi être lancée depuis n’importe quel répertoire en donnant le
chemin absolu du script. Le point d’entrée déduit la racine depuis son propre
emplacement, crée un environnement virtuel temporaire isolé, installe
uniquement le lock dev/test
[`tests/requirements-schema-test.txt`](tests/requirements-schema-test.txt),
puis lance exclusivement `tests.phase5.test_ingest_media` avec l’interpréteur
de ce venv. Il n’active aucun shell et supprime le venv temporaire après la
réussite comme après une erreur.

La phase `pip install` peut nécessiter un accès réseau à l’index de paquets
pour récupérer les dépendances de test verrouillées. Cet accès concerne
uniquement le bootstrap dev/test; le test n’effectue aucune requête produit.
Les suites unitaires du point d’entrée, qui vérifient la commande, la
propagation des codes d’erreur et le nettoyage, se lancent séparément :

```sh
python3 -m unittest -v tests.phase5.test_phase5_ingestion_runner
```

Validations complémentaires depuis la racine du dépôt :

```sh
python3 -m py_compile ingest-media.py tools/test_phase5_ingestion.py tests/phase5/test_phase5_ingestion_runner.py tests/phase5/test_ingest_media.py
python3 -m json.tool ingest-metadata.schema.json >/dev/null
git diff --check
```

### Résultats Cycle 46

- `python3 -m unittest -v tests.phase5.test_phase5_ingestion_runner` : **7/7 réussis**.
- Lancement du script par chemin absolu depuis un répertoire externe sur une archive Git propre de `24da7be` : installation du lock réussie, module `tests.phase5.test_ingest_media` **76/76**, code retour **0**.
- Les roues et métadonnées disponibles ont utilisé le cache pip; l'accès éventuel à l'index n'a pas été mesuré. Les cinq distributions du lock ont été installées : `attrs==26.1.0`, `jsonschema==4.26.0`, `jsonschema-specifications==2025.9.1`, `referencing==0.37.0` et `rpds-py==2026.9.1`.
- La suite runner vérifie la suppression du venv temporaire après succès et après échec d'installation ou de tests, ainsi que la propagation des codes de retour. Après l'exécution sur l'archive, aucun dossier `guuu-phase5-ingestion-*` ne restait.
- `python3 -m py_compile ingest-media.py tools/test_phase5_ingestion.py tests/phase5/test_phase5_ingestion_runner.py tests/phase5/test_ingest_media.py` : **PASS**.
- `git diff --check 07e6aab..HEAD` : **PASS**.

Ce point d’entrée n’exécute que le module `tests.phase5.test_ingest_media`.
Il ne représente pas la totalité des modules Phase 5 : les tests de ressources,
configuration Peergos/Podman et preview nécessitent leurs propres commandes et
garde-fous et ne sont ni lancés ni déclarés passants ici.
Cycle46 n’a lu aucun `.env`, n’a traité aucun média réel, n’a lancé aucun
`ffmpeg`/`ffprobe`, `systemd-run`, cgroup ou service, et n’a contacté aucun
endpoint produit, Peergos, S3 ou bucket. L’accès réseau éventuellement requis
est uniquement celui de pip pour le lock test-only.

## Portée de la suite d’ingestion et dépendances

Le module cible utilise des réponses HTTP, des flux `ffprobe`, des sorties
`ffmpeg` et des entrées de staging synthétiques. Il couvre les codecs
remux/transcode, `-movflags +faststart`, l’extraction SRT vers WebVTT,
l’authentification TMDb v3 mockée, les chemins, la traversée et les liens
symboliques, les limites metadata, la préservation des sources, l’absence
d’écrasement et le nettoyage des temporaires. Aucun binaire média n’est lancé.

Le validateur JSON Schema Draft 2020-12 est une dépendance dev/test décrite
exclusivement par le lock `tests/requirements-schema-test.txt`; le runner
l’installe dans le venv jetable. Le CLI `ingest-media.py` ne dépend que de la
bibliothèque standard et n’importe pas `jsonschema`. Les résultats historiques
de la suite initiale de 26 tests du 11 décembre 2026 ne décrivent pas la suite
actuelle et ne constituent pas une validation des autres modules Phase 5.

- Le CLI n’installe ni n’épingle `ffmpeg` ou `ffprobe`; aucun binaire n’est fourni dans le dépôt. La licence d’un binaire FFmpeg dépend de sa configuration de build.
- Aucun traitement réel de fichier, contrôle de matériel, débit, HDR ou codec optionnel n’est couvert par cette suite hermétique.

## TMDb : provenance, attribution et limites

Le CLI utilise les endpoints TMDb API v3 documentés pour rechercher puis obtenir les détails des films et séries. La clé v3 est lue depuis `TMDB_API_KEY`, ajoutée au paramètre de requête `api_key` sur les appels HTTPS, n’est pas une option CLI et ne doit pas être imprimée. Les tests emploient une clé factice uniquement dans un mock. L’accès réel, la validité d’une clé, les limites de débit et les téléchargements d’images n’ont pas été testés.

La [FAQ officielle TMDb](https://developer.themoviedb.org/docs/faq) indique que l’API développeur est gratuite pour un usage non commercial avec attribution; l’usage commercial doit être discuté avec TMDb. Elle demande le logo TMDb pour identifier l’usage de l’API, la mention « This product uses the TMDB API but is not endorsed or certified by TMDB. » et un placement dans une zone About/Credits. Le CLI expose cette mention et les liens via `--about`; il ne livre ni n’affiche le logo approuvé. Le guide d’utilisation signale que toute application distribuée ou présentée avec l’API doit utiliser le logo approuvé et non modifié, disponible via la [page officielle des logos et attributions](https://www.themoviedb.org/about/logos-attribution). Aucun logo ni contenu tiers n’a été copié dans le dépôt.

Sources API officielles : [authentification applicative](https://developer.themoviedb.org/docs/authentication-application), [recherche et détails](https://developer.themoviedb.org/docs/search-and-query-for-details), [construction des URLs d’images](https://developer.themoviedb.org/docs/image-basics). Ces pages décrivent les endpoints et formats utilisés; elles ne constituent pas une validation des droits de redistribution d’une affiche ou d’une métadonnée particulière. Vérifier les conditions TMDb applicables au cas d’usage, notamment avant une exploitation commerciale ou redistribution.

## Essais bloqués / non réalisés

- Accès réel à TMDb, autorisation de la clé, téléchargement d’affiches/fonds, quotas et disponibilité du service.
- Traitement de médias réels avec les codecs installés, compatibilité du conteneur produit dans un lecteur navigateur, qualité visuelle/sonore et durée d’encodage.
- Écriture et synchronisation vers un montage Peergos, publication, déploiement ou validation d’une instance Peergos. Le CLI n’appelle aucun service Peergos et n’initie aucune synchronisation.
- Validation d’un logo TMDb approuvé dans une interface applicative; `--about` ne fait qu’exposer le texte et les liens d’attribution.
