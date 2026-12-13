# QA Cycle 43 — Contrat du sidecar metadata

## Portée

Audit du contrat entre `ingest-metadata.schema.json`, le validateur
`_validated_metadata` et les producteurs vidéo, musique, audiobook et comic.
Le travail est limité au schéma, au runtime CLI et à des fixtures synthétiques
ou pipelines producteurs mockés. Aucun `.env`, média utilisateur, FFmpeg réel,
service, réseau produit, Peergos, S3 ou bucket n'est utilisé.

## Corrections attendues

- Aligner les bornes runtime de chaînes, tableaux, entiers et chemins sûrs avec
  le schéma; les refus ont lieu avant publication, copie ou transcodage selon
  le chemin.
- Canoniser en sortie les entiers JSON mathématiquement entiers et les ISBN
  compacts; accepter les durées décimales finies non négatives.
- Requérir le contexte complet d'un épisode, accepter E00, interdire les
  fichiers directs sur une entrée `series`, imposer un texte de crédits et au
  moins un chapitre d'audiobook.
- Restreindre les titres de piste aux textes non blancs et exclure les
  contrôles C0/C1 des titres de piste et chapitre; aligner la syntaxe des
  références de fichier, URLs HTTPS et ISBN de sortie.
- Garder la validation Draft 2020-12 dans l'environnement de test uniquement;
  aucune dépendance de validation n'est importée par `ingest-media.py`.

## Matrice des écarts et décisions

| Cas | Observation avant correction | Contrat retenu / vérification attendue |
|---|---|---|
| Producteur vidéo manuel ou TMDb mocké : `title`/`originalTitle` de 301 caractères | Sidecar publiable hors du maximum 300. | Rejet avant publication ou transcodage; la limite runtime concorde avec le schéma. |
| Staging comic/audiobook : auteur, artiste ou narrateur de 301; langue de 36 | Le producteur pouvait dépasser les maxima de 300/35. | Rejet avant publication; les champs valides restent compatibles. |
| Genres, casting, overview | Les bornes de longueur, nombre et unicité du schéma n'étaient pas toutes réappliquées. | Tester valeurs limites, dépassements, doublons et absence de sidecar invalide. |
| Numériques entiers représentés en `1.0` | Le type `integer` JSON Schema inclut les valeurs mathématiquement intégrales; booléens ne doivent pas être considérés entiers. | Canoniser les représentations intégrales en `int`; rejeter booléen, fraction, non-fini et hors bornes. `durationMinutes` admet un nombre fini fractionnaire ≥0. |
| Épisode sans contexte / E00; type `series` avec fichier | Runtime et schéma divergeaient sur les champs requis, la saison/épisode 0 et les références fichier d'une série. | Épisode exige `videoFile`, `seriesTitle`, `seasonNumber`, `episodeNumber`; E00 admis; `series` refuse `videoFile` et `audioFile`. |
| ISBN espacé/tireté à l'entrée | Le staging pouvait conserver une valeur non conforme à la représentation du schéma. | Acceptation si l'ISBN compact est valide puis sortie compacte canonique; valider la sortie contre le schéma. |
| Références de fichiers | Risque de chemins absolus, antislash, composants vides ou `..`, contrôles C0/C1 et dépassement de longueur. | Chemins relatifs imbriqués sûrs permis; longueur maximale 255; chemins dangereux rejetés sur média, sous-titres et piste. |
| Sources et crédits | `source.id` chaîne vide et URL insuffisamment validée; `credits` sans texte pouvait différer du runtime. | ID chaîne non vide; URLs runtime HTTPS strictes; `credits.text` requis et ≤500; schéma décrit les éléments sérialisables. |
| Chapitres et pistes | `chapters: []` était schéma-valide mais rejeté; l'ordre temporel et l'unicité normalisée de piste sont inter-éléments. | Chapitres 1–100 et temps finis strictement croissants; titres de chapitre excluent C0/C1. Le runtime conserve l'unicité des pistes après NFC/casefold et exige la piste racine en première position. |

`format: date` est explicitement vérifié par `FormatChecker` avec le validateur
Draft 2020-12 épinglé; `format: uri` et `format: date-time` restent des
annotations dans cette configuration. Le runtime parse les dates et timestamps
et impose aux URLs un HTTPS valide sans identifiants, espace, antislash ou
contrôle, avec hôte et port valides. Ces vérifications runtime plus strictes
ne sont pas revendiquées comme une validation `uri`/`date-time` du checker.

## Commandes et résultats intégrés

### Résultats rapportés par les worktrees spécialisés

Le worker_tests a exécuté dans son worktree :

```sh
PYTHONPATH=tests/phase5 .venv-cycle43-audit/bin/python -m unittest -v \
  test_ingest_media.MetadataDifferentialCycle43Tests \
  test_ingest_media.SchemaTests
```

Résultat : **14 tests, 0 échec, 0 erreur, 0 ignoré** (10 nouveaux tests
Cycle 43 et 4 `SchemaTests`). Ce groupe vérifie les cas différentiels
synthétiques et le contrat Draft 2020-12, dont les fixtures de producteurs
mockés. Le worker a aussi exécuté
`python3 -m py_compile tests/phase5/test_ingest_media.py`, `git diff --check`
et `.venv-cycle43-audit/bin/python -m pip check`; les trois ont réussi, avec
`No broken requirements found` pour `pip check`.

Le worker_backend rapporte que `python3 -m py_compile ingest-media.py` et
`git diff --check` ont réussi dans son worktree. Son harness synthétique a
confirmé les refus avant copie/transcodage et la canonicalisation de l'ISBN
et des entiers; ce résultat n'est pas présenté comme une exécution de la suite
Phase 5 sur `main`.

### Résultats d'intégration `main`

Le premier run a révélé deux assertions préexistantes de Cycle 39 qui
attendaient le rejet de `trackNumber`/`discNumber` représentés par `1.0`. Le
contrat Cycle 43 accepte ces valeurs mathématiquement entières et les canonise
en `int`; le test était obsolète. Après mise à jour des assertions (commit
test `7652b46`), le rerun du module ingestion sur `main` a réussi :

```sh
/home/gamo/ecotonomica/workspace/.worktrees/guuu/worker_tests/.venv-cycle43-audit/bin/python \
  -m unittest tests.phase5.test_ingest_media -v
```

Résultat : **69 tests, 0 échec, 0 erreur, 0 ignoré**. Le targeted Cycle 43 et
`SchemaTests` exécuté sur `main` a aussi réussi **14/14** :

```sh
PYTHONPATH=tests/phase5 \
  /home/gamo/ecotonomica/workspace/.worktrees/guuu/worker_tests/.venv-cycle43-audit/bin/python \
  -m unittest -v test_ingest_media.MetadataDifferentialCycle43Tests \
  test_ingest_media.SchemaTests
```

Ces comptes couvrent le module ingestion concerné; ils ne sont pas présentés
comme une découverte de tous les modules Phase 5.

Vérifications finales sur `main` après intégration :

- Module d'ingestion Phase 5 (`tests.phase5.test_ingest_media`) : **69/69**;
  tests Cycle 43 et `SchemaTests` : **14/14**.
- `python3 -m py_compile ingest-media.py tests/phase5/test_ingest_media.py` : **réussi**.
- `/home/gamo/ecotonomica/workspace/.worktrees/guuu/worker_tests/.venv-cycle43-audit/bin/python -m pip check` : **réussi**, `No broken requirements found`.
- `git diff --check d357d85..HEAD` sur `main`, après intégration des livrables : **réussi**.
- `main` et les quatre worktrees : **propres et synchronisés au même commit** après fusion.
- Revue UI : **non requise**; le worker frontend a confirmé en lecture seule
  l'absence de changement d'interface ou de contrat client.

## Limites d'exécution

Les suites de tous les autres modules Phase 5 n'ont pas été découvertes ni
exécutées dans ce cycle; le critère ciblé d'ingestion et de validation du
schéma a été couvert. La revue formelle utilise uniquement des documents JSON
synthétiques; elle ne valide ni une bibliothèque média réelle, ni un service,
ni un bucket. L'état de ce rapport et de Cycle 43 reste `IN_PROGRESS` jusqu'au
checkpoint explicite de l'orchestrateur.
