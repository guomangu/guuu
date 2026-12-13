# QA Cycle 44 — Horodatages de provenance

## Portée

Vérification du champ facultatif `source.retrievedAt` entre le producteur
TMDb, le validateur runtime de `ingest-media.py` et le schéma Draft 2020-12.
Le travail utilise uniquement des sidecars/fichiers synthétiques et un
producteur TMDb mocké. Aucun `.env`, média utilisateur, FFmpeg réel, service,
réseau produit, Peergos, S3 ou bucket n'est utilisé.

## Contrat retenu

Le profil du projet accepte une date complète suivie de `T` ou `t`, une heure
`HH:MM:SS` (fraction de seconde facultative) et un offset obligatoire `Z`,
`z` ou `±HH:MM`. Les heures vont de 00 à 23, minutes/secondes de 00 à 59,
offsets de 00:00 à 23:59. Les formes sans fuseau, heures/offsets impossibles
et dates calendaires impossibles sont refusées. Le runtime conserve la chaîne
d'origine; son parser standard sert à vérifier l'existence de la date, de
l'heure et de l'offset. Le pattern exclut aussi l'année `0000`, car la plage
représentable par `datetime` est 1 à 9999; une fixture confirme le refus runtime.

RFC 3339 permet les secondes intercalaires. La fixture documentée
`1990-12-31T23:59:60Z` est syntaxiquement valide selon §5.8, mais
`datetime.fromisoformat` lève `ValueError`. Le profil applicatif exclut donc
intentionnellement `:60` au schéma et au runtime; le producteur courant
`datetime.now(timezone.utc).isoformat()` n'émet pas de seconde intercalaire.
Le [NIST](https://www.nist.gov/pml/time-and-frequency-division/time-services/leap-second-and-ut1-utc-information)
confirme l'insertion de la fixture 2016. Les `T/t` et `Z/z` minuscules sont
acceptés selon RFC 3339 §5.6. `-00:00` est accepté et préservé; [RFC 9557
§2.2](https://www.rfc-editor.org/rfc/rfc9557.html#section-2.2) l'interprète
comme `Z` (heure UTC connue, offset local inconnu).

`format: date-time` demeure annotationnel dans la configuration Draft de test
sans dépendance optionnelle. Le schéma impose la forme lexicale, les plages
de champs et l'offset avec `pattern`; les tests de runtime vérifient les dates
et heures réelles via la fonction stdlib. Aucune assertion JSON Schema ne
prétend valider le calendrier par le seul `format`. Le comportement est fondé
sur [RFC 3339 §§5.6–5.8](https://datatracker.ietf.org/doc/html/rfc3339) et sur
la [documentation jsonschema des formats](https://python-jsonschema.readthedocs.io/en/stable/validate/#validating-formats).

## Cas vérifiés

- Valeurs acceptées : `Z`, offset positif/négatif, fractions et marqueurs
  minuscules; timestamp réellement produit par `tmdb_metadata` avec réponses
  mockées puis validé comme sidecar.
- Refus : timestamp naïf, année `0000`, date impossible (ex. 30 février),
  heure `24:00`, minute/seconde `60`, offset `+24:00` et leap-second RFC
  explicite (`1990-12-31T23:59:60Z`).
- Le schéma Draft 2020-12 passe `check_schema`; tests couvrent son `pattern`
  et appellent séparément le validateur runtime pour les dates réelles.

## Commandes et résultats

Sur `main`, après intégration du schéma, runtime et tests :

```sh
PYTHONPATH=tests/phase5 \
  /home/gamo/ecotonomica/workspace/.worktrees/guuu/worker_tests/.venv-cycle43-audit/bin/python \
  -m unittest -v test_ingest_media.MetadataTimestampCycle44Tests \
  test_ingest_media.SchemaTests
```

Résultat : **9/9 tests réussis**.

```sh
/home/gamo/ecotonomica/workspace/.worktrees/guuu/worker_tests/.venv-cycle43-audit/bin/python \
  -m unittest tests.phase5.test_ingest_media -v
```

Le premier run lancé simultanément avec celui du worker a eu **1 échec et
1 erreur**, tous deux dus à la contention du verrou global
`/tmp/guuu-ffmpeg-<uid>.lock`; aucun `systemd-run` n'a été exécuté. Le rerun
isolé sur `main` a réussi : **74/74 tests** en 16,438 s.

Autres validations :

- `python3 -m py_compile ingest-media.py tests/phase5/test_ingest_media.py` : **PASS**.
- `/home/gamo/ecotonomica/workspace/.worktrees/guuu/worker_tests/.venv-cycle43-audit/bin/python -m pip check` : **PASS**, `No broken requirements found`.
- `git diff --check 32eb243..HEAD` sur `main` après intégration code/schema/tests : **PASS**.
- `git diff --check` dans le worktree docs : **PASS**; le contrôle final de `main` sera relancé après fusion de ce rapport.

Revue UI : non requise; aucun fichier d'interface n'est modifié. Le jalon
reste `IN_PROGRESS` jusqu'au checkpoint explicite de l'orchestrateur.
