# QA Cycle 41 — Test déterministe du garde mémoire runtime

## Résultat

Le Cycle 41 corrige le séquencement du test du garde mémoire. Le test fournit
désormais un échantillon suffisant pendant le contrôle initial du budget CPU,
puis simule la baisse de mémoire après le démarrage du faux processus. Un
second test démontre qu'un manque de mémoire au précontrôle refuse le travail
avant de prendre le verrou, créer une scope ou démarrer un enfant.

Le commit `a1510ae`, intégré sur `main` par `4e8ab3c`, ne modifie que
`tests/phase5/test_media_resource_caps.py`. `ingest-media.py` et le
comportement runtime de production n'ont pas changé. La séquence et les
processus de ces régressions sont simulés; aucun `systemd-run`, processus
FFmpeg, cgroup ou service réel n'a été lancé.

## Couverture ciblée

Avec un plafond mémoire de 268435456 octets et une réserve de 536870912
octets, le test runtime utilise les échantillons `[805306368, 805306368,
536870911]`. Les deux premiers permettent le précontrôle et l'attente CPU
initiale; le troisième déclenche le refus après le faux spawn. Le faux
processus lève un timeout au premier `wait`; les mocks vérifient ensuite
l'arrêt et l'inactivité de la scope, la fin du lanceur, puis seulement la
libération du verrou. L'assertion couvre le message d'erreur réellement
produit par le contrôle plafond-plus-réserve.

Le test `test_preflight_headroom_refusal_never_locks_or_starts_a_child`
vérifie séparément qu'une valeur inférieure au besoin de 805306368 octets ne
prend pas de verrou, n'appelle pas la commande de scope, ne crée aucun enfant
et ne commence pas l'attente CPU.

## Validations exécutées sur `main`

Tests ciblés :

```sh
PYTHONPATH=tests/phase5 python3 -m unittest \
  test_media_resource_caps.HostMemoryGateTests.test_runtime_headroom_drop_kills_and_confirms_scope_inactive \
  test_media_resource_caps.HostMemoryGateTests.test_preflight_headroom_refusal_never_locks_or_starts_a_child
```

Résultat : **2 tests, OK**, aucun skip.

Le module de limites mémoire a été exécuté en excluant explicitement la
classe `CgroupIntegrationTests` :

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

Résultat : **38 tests, 0 échec, 0 erreur, 0 skip**.

Découverte complète de Phase 5, avec la même exclusion explicite de la
classe d'intégration cgroup :

```sh
python3 -m venv /tmp/guuu-cycle41-venv
/tmp/guuu-cycle41-venv/bin/python -m pip install -r tests/requirements-schema-test.txt

PYTHONPATH=tests/phase5 /tmp/guuu-cycle41-venv/bin/python - <<'PY'
import io
import unittest

all_tests = unittest.TestLoader().discover('tests/phase5', pattern='test_*.py')

def flatten(suite):
    for test in suite:
        if isinstance(test, unittest.TestSuite):
            yield from flatten(test)
        elif 'CgroupIntegrationTests' not in test.id():
            yield test

result = unittest.TextTestRunner(stream=io.StringIO(), verbosity=1).run(unittest.TestSuite(flatten(all_tests)))
print(f"Ran {result.testsRun}; failures={len(result.failures)}; errors={len(result.errors)}; skipped={len(result.skipped)}")
for test, trace in result.failures + result.errors:
    print(test.id())
    print(trace.strip().splitlines()[-1])
raise SystemExit(not result.wasSuccessful())
PY
```

Le venv `/tmp/guuu-cycle41-venv` utilise les dépendances épinglées dans
`tests/requirements-schema-test.txt`. Résultat : **147 tests, 0 échec,
0 erreur, 2 ignorés**, code retour 0. `CgroupIntegrationTests` est exclue,
pas comptée comme skip; les deux skips du rapport sont indépendants de cette
exclusion.

Validations statiques :

- `python3 -m py_compile ingest-media.py tests/phase5/test_media_resource_caps.py` — réussi.
- `git diff --check 6850b45..HEAD` — réussi après intégration du test.

## Limites

Les chemins d'arrêt du processus et de nettoyage de scope sont vérifiés par
des doubles de test; ce résultat ne remplace pas un essai d'intégration sur
systemd/cgroup réel. La classe `CgroupIntegrationTests`, FFmpeg et les scopes
réels n'ont pas été lancés. Aucun `.env`, média utilisateur ou service
externe n'a été utilisé. Une faiblesse distincte de fermeture de descripteur
dans `_media_process_lock` après certaines erreurs `OSError` reste un
candidat séparé documenté dans `BENCHMARKS.md`; aucun correctif de production
n'est inclus au Cycle 41.

Le score du jalon demeure **I=8, A=9, E=2, S=36**. Le Cycle 41 reste
`IN_PROGRESS` en attente du checkpoint de l'orchestrateur.
