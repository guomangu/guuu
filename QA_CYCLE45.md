# QA Cycle 45 — Isolation des tests concurrents

## Portée

Rendre hermétiques les tests qui exécutent `run_program` ou couvrent le
verrou de processus média. Les scénarios unitaires doivent remplacer les
frontières processus/systemd; les tests qui exercent le verrou réel doivent
utiliser des répertoires de verrou temporaires privés. Aucun changement de
`ingest-media.py` ou du chemin global de verrouillage de production n'est
prévu pour ce jalon.

Le déclencheur est un run parallèle du Cycle 44 : deux invocations ont
partagé `/tmp/guuu-ffmpeg-<uid>.lock`. Une a reçu `BlockingIOError` avant
`systemd-run`; un rerun séquentiel du module ingestion a réussi 74/74. Les
résultats précédents motivent le cycle, mais les validations Cycle45 restent
à exécuter et ne sont pas présumées ici.

## Critères de régression

- Deux processus pointant vers le même répertoire de verrou privé montrent
  séparément la contention attendue sur le même fichier `flock`.
- Deux exécutions indépendantes utilisant des répertoires temporaires distincts
  acquièrent leur verrou simultanément, sans se contaminer.
- Les tests `run_program` synthétiques substituent les frontières `Popen`,
  commande systemd et gestion du scope; aucun service ou processus réel n'est
  lancé par les tests unitaires.
- Le chemin normal relâche le verrou, et le comportement de contention est
  encore exercé sans toucher au verrou global de l'utilisateur.

## Commandes et résultats

Commandes exécutées depuis la racine du dépôt `guuu` sur `main` après
l'intégration des tests (`619d026`, merge `c402f6d`). Le venv de validation
est `/home/gamo/ecotonomica/workspace/.worktrees/guuu/worker_tests/.venv-cycle43-audit`.

Tests ciblés :

```sh
/home/gamo/ecotonomica/workspace/.worktrees/guuu/worker_tests/.venv-cycle43-audit/bin/python -m unittest -v \
  tests.phase5.test_ingest_media.FfmpegTests.test_run_program_uses_limited_runner_and_stops_timed_out_scope \
  tests.phase5.test_ingest_media.FfmpegTests.test_native_runner_fails_closed_when_systemd_cgroup_runner_is_unavailable \
  tests.phase5.test_ingest_media.FfmpegTests.test_media_process_lock_preserves_same_directory_contention \
  tests.phase5.test_ingest_media.FfmpegTests.test_media_process_lock_isolated_directories_allow_parallel_processes
```

Résultat : **4/4 réussis**.

Module ingestion, run isolé :

```sh
/home/gamo/ecotonomica/workspace/.worktrees/guuu/worker_tests/.venv-cycle43-audit/bin/python -m unittest -v tests.phase5.test_ingest_media
```

Résultat : **76/76 réussis**. Deux processus simultanés et indépendants
ont chacun exécuté la commande suivante et terminé à **76/76** :

```sh
/home/gamo/ecotonomica/workspace/.worktrees/guuu/worker_tests/.venv-cycle43-audit/bin/python -m unittest -q tests.phase5.test_ingest_media
```

Autres validations :

- `python3 -m py_compile ingest-media.py tests/phase5/test_ingest_media.py` : **PASS**.
- `/home/gamo/ecotonomica/workspace/.worktrees/guuu/worker_tests/.venv-cycle43-audit/bin/python -m pip check` : **PASS**, aucune dépendance cassée.
- `git diff --check 1192e31..HEAD` : **PASS**.
- L'installation/préparation avec le Python système a échoué parce que `jsonschema` n'y était pas installé. Les vérifications finales ont été effectuées avec le venv `.venv-cycle43-audit`, qui inclut les dépendances du lock JSON Schema dev/test.
- Commit des tests : `619d026`; commit d'intégration sur `main` : `c402f6d`; ce rapport complète le commit documentaire préparatoire `7417d90`.

## Limites

Aucun `.env`, média utilisateur, vrai FFmpeg, `systemd-run`, cgroup, service,
réseau produit, Peergos, S3 ou bucket n'est nécessaire ou autorisé pour ces
tests. La revue d'interface n'est pas requise : le cycle cible exclusivement
le harnais backend. L'orchestrateur a enregistré le checkpoint Cycle45 en
`DONE` dans `ROADMAP.md` au commit `c90fb41`.
