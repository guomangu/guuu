# QA Cycle 42 — Fermeture sûre du descripteur de verrou média

## Résultat

Le commit backend `f920dec` corrige la fermeture du descripteur dans
`_media_process_lock`; il est intégré sur `main` par `b7244a4`. Le commit de
régressions `d245454` est intégré par `e7cadda`. Pour tout échec post-`open`,
le descripteur non acquis est consommé et fermé une seule fois. La cause
principale est conservée lorsque la fermeture échoue aussi. L'ouverture qui
échoue avant de produire un fd ne déclenche aucune fermeture. Une acquisition
réussie garde le descripteur ouvert jusqu'à la libération normale.

## Cas couverts

La suite `MediaProcessLockTests` utilise des mocks pour `open`, `fstat`,
`fchmod`, `flock` et `close`. Elle couvre :

- `OSError` post-open de `fstat`, `fchmod` et `flock`, avec une fermeture
  unique et conservation de l'exception d'origine;
- erreur de `close` secondaire après un échec de `fstat`, sans second appel
  à `close` ni remplacement de la cause principale;
- `BlockingIOError` de contention, avec fermeture unique et message
  d'occupation;
- métadonnées non sûres (fichier non régulier ou mauvais propriétaire),
  fermées avant le refus et sans `fchmod`/`flock`;
- acquisition réussie, maintien du fd, puis `LOCK_UN` et fermeture normale;
- erreur de `open` avant obtention d'un fd, sans tentative de fermeture.

## Validations exécutées sur `main`

Six cas ciblés :

```sh
PYTHONPATH=tests/phase5 python3 -m unittest \
  test_media_resource_caps.MediaProcessLockTests.test_post_open_fstat_fchmod_and_flock_errors_close_once_and_preserve_cause \
  test_media_resource_caps.MediaProcessLockTests.test_fstat_error_survives_close_error_without_a_second_close \
  test_media_resource_caps.MediaProcessLockTests.test_busy_lock_closes_open_descriptor_once \
  test_media_resource_caps.MediaProcessLockTests.test_unsafe_lock_metadata_closes_descriptor_once \
  test_media_resource_caps.MediaProcessLockTests.test_successful_acquisition_retains_descriptor_until_release \
  test_media_resource_caps.MediaProcessLockTests.test_open_error_before_fd_never_closes
```

Résultat : **6 tests, OK**, aucun skip.

Le module resource caps a été exécuté en excluant explicitement
`CgroupIntegrationTests` :

```sh
PYTHONPATH=tests/phase5 python3 - <<'PY'
import io
import unittest
import test_media_resource_caps

all_tests = unittest.defaultTestLoader.loadTestsFromModule(test_media_resource_caps)

def flatten(suite):
    for test in suite:
        if isinstance(test, unittest.TestSuite):
            yield from flatten(test)
        elif 'CgroupIntegrationTests' not in test.id():
            yield test

result = unittest.TextTestRunner(stream=io.StringIO(), verbosity=1).run(unittest.TestSuite(flatten(all_tests)))
print(f'Ran {result.testsRun}; failures={len(result.failures)}; errors={len(result.errors)}; skipped={len(result.skipped)}')
for test, trace in result.failures + result.errors:
    print(test.id())
    print(trace.strip().splitlines()[-1])
raise SystemExit(not result.wasSuccessful())
PY
```

Résultat : **44 tests, 0 échec, 0 erreur, 0 skip**.

Les tests d'ingestion Phase 5 ont été lancés avec le venv du lock JSON Schema :

```sh
/tmp/guuu-cycle42-venv/bin/python -m unittest tests.phase5.test_ingest_media -v
```

Résultat : **59/59 réussis**.

Validations statiques :

- `python3 -m py_compile ingest-media.py tests/phase5/test_media_resource_caps.py` — réussi.
- `git diff --check 67c8bf1..HEAD` — réussi après intégration du code et des tests.

## Revue exploratoire BrowserOS

**Statut : PASSÉE**, sur le preview statique local uniquement :
`http://127.0.0.1:18889/`. La vue d'accessibilité a montré le Media Center;
la navigation vers Films puis Musique a affiché les régions attendues. L'API
n'était pas lancée et aucun stockage ni média n'a été touché. Les listes
vides et les actions d'import désactivées sont attendues dans ce test
statique. Le serveur preview et l'onglet BrowserOS ont été fermés après la
revue.

## Limites

Ces tests valident le flux de descripteur avec des doubles; ils ne vérifient
pas le comportement du noyau lors d'un vrai verrouillage de fichier ou d'une
erreur matérielle de `close`. `CgroupIntegrationTests`, systemd, cgroup,
FFmpeg, processus média, API et stockage réel n'ont pas été lancés. Seul le
serveur de preview statique local décrit ci-dessus a été utilisé. Aucun
`.env`, média utilisateur ou appel réseau produit n'a été utilisé. La
validation couvre les deux modules Phase 5 indiqués, pas toute la suite de
tests du dépôt.

Le choix et le score sont documentés dans `BENCHMARKS.md` : **I=3, A=8,
E=1, S=24**. Le Cycle 42 reste `IN_PROGRESS` jusqu'au checkpoint de
l'orchestrateur.
