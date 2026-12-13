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

## Commandes et résultats — à renseigner après exécution sur `main`

- Tests ciblés de verrou et de processus : **à confirmer**.
- Module `tests.phase5.test_ingest_media` (run isolé) : **à confirmer**.
- `python3 -m py_compile ingest-media.py tests/phase5/test_ingest_media.py` : **à confirmer**.
- `.../.venv-cycle43-audit/bin/python -m pip check` : **à confirmer**.
- `git diff --check` : **à confirmer**.
- HEAD principal, commit docs, état propre et synchronisation des worktrees : **à confirmer**.

## Limites

Aucun `.env`, média utilisateur, vrai FFmpeg, `systemd-run`, cgroup, service,
réseau produit, Peergos, S3 ou bucket n'est nécessaire ou autorisé pour ces
tests. La revue d'interface n'est pas requise : le cycle cible exclusivement
le harnais backend. Le statut Cycle45 reste `IN_PROGRESS` jusqu'au checkpoint
de l'orchestrateur principal.
