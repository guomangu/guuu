# Cycle 79 — préflight CLI sans effet de bord

## Contrat de préflight

La commande `tools/run_peergos_podman.py --preflight [--env-file PATH]`
évalue la disponibilité et les mesures de ressources sans démarrer le runtime.
Le CLI partage l’évaluation pure `compute_startup_assessment(...compute_startup_budget args) -> ResourceAssessment`, dont les champs sont `ready`, `budget`, `ram_ready`, `cpu_ready`, `required_available_bytes` et `shortfall_bytes`. La collecte
`preflight_resources(values, proc_root, cgroup_root, sleeper) -> PreflightDiagnostics`
alimente le diagnostic avec les racines système et le sleeper injectables.

La sortie standard n’accepte que la liste blanche suivante : `status` (`READY`
ou `BLOCKED`), RAM effective, requise et manquante en MiB, candidats
`memory.max`/`memory.high` en MiB, budget CPU et indicateur de plancher, palier
de swap et part associée. Aucun autre champ de configuration ni détail brut de
processus n’appartient à ce contrat.

| Code de sortie | Résultat contractuel |
|---:|---|
| `0` | `READY` — préflight admissible |
| `1` | `BLOCKED` — ressources insuffisantes |
| `2` | `Preflight: ERROR` — configuration ou mesure invalide/indisponible |

Le calcul d’évaluation est pur et partagé avec le chemin de démarrage. La
collecte des mesures swap reste complète même lorsque la RAM mesurée est déjà
sous le minimum. Le chemin `--preflight` ne lance ni Podman ni sonde de port,
n’effectue aucune écriture de configuration et ne lance aucune requête réseau.

## Évaluation des ressources et décision d’exploitation

Le checkpoint historique du Cycle 74 reposait sur un snapshot passif de
**2 277,5 MiB** effectifs contre **2 560 MiB** requis, soit un déficit
d’environ **282,5 MiB**. Le hard visé dans ce checkpoint était de **768 MiB**
avec la part de 30 %.

Une seule invocation réelle et read-only de
`python3 tools/run_peergos_podman.py --preflight` a ensuite renvoyé le code **0**
(`READY`) avec **2 009,9 MiB** effectifs, **853,3 MiB** requis et un déficit de
**0 MiB**. Elle a annoncé les candidats `memory.max` **602 MiB** et
`memory.high` **301 MiB**, un budget CPU de **2,000 cœurs** sans plancher,
ainsi que la pression swap `severe` et une part de **15 %**.

Cette exécution a évalué un profil et un seuil requis différents du checkpoint
historique de 768 MiB hard / 2 560 MiB disponibles. Elle ne signifie ni que le
seuil historique a été modifié, ni que les deux instantanés sont comparables à
paramètres égaux. Le préflight n’a pas démarré Peergos et son résultat `READY`
ne prouve pas la disponibilité du runtime. Aucun démarrage n’a été permis; le
Cycle 74 reste **BLOCKED**.

## Validation et limites

Après intégration, la commande ciblée
`python3 -B -m unittest tests.phase5.test_peergos_resource_preflight tests.phase5.test_run_peergos_podman tests.phase5.test_project_validation_runner -v`
a passé **93 tests**. La suite Phase 5 sûre, exécutée séparément avec
`python3 -B -m unittest -v tests.phase5.test_phase5_ingestion_runner tests.phase5.test_public_media_config tests.phase5.test_peergos_secure_config tests.phase5.test_peergos_resource_preflight`, a passé **27 tests**. Ces périmètres se recouvrent via le module preflight et ne s’additionnent pas.

La commande `--preflight` ci-dessus correspond à une exécution réelle unique
des mesures passives. Le CLI a lu en interne la configuration sélectionnée et
les mesures hôte de `/proc` et du cgroup, en lecture seule. Aucun contenu de
configuration ni secret n’a été affiché et aucun fichier n’a été modifié. La
commande n’a lancé ni Podman, ni runtime, ni systemd, ni sonde de port, ni
opération réseau. Son code 0 atteste uniquement l’admissibilité selon le profil
évalué pendant cette invocation.

Les autres validations de ce cycle sont des tests synthétiques. Aucun accès S3,
grant, média ou appareil n’a eu lieu. La revue BrowserOS n’est pas applicable à
ce cycle CLI. Les tests et l’évaluation `READY` ne valident pas un démarrage
Peergos, l’application des limites par Podman ni la disponibilité du runtime ou
de l’hôte.

## Sources primaires déjà référencées dans le dépôt

- [Podman `update`](https://docs.podman.io/en/stable/markdown/podman-update.1.html) — sémantique des options de mise à jour et réservation mémoire.
- [Linux cgroup v2, documentation noyau 6.6](https://docs.kernel.org/6.6/admin-guide/cgroup-v2.html) — interfaces `memory.high`, `memory.max` et `cpu.max`.
- [Linux `page_counter.c`, commit 6eb9466](https://linux.googlesource.com/linux/kernel/git/torvalds/linux/%2B/6eb9466f75c175c44520954be7bf501fb5628f99/mm/page_counter.c) et [Linux `memcontrol.c`, même commit](https://linux.googlesource.com/linux/kernel/git/torvalds/linux/%2B/6eb9466f75c175c44520954be7bf501fb5628f99/mm/memcontrol.c) — traitement des limites mémoire et alignement aux pages.

Ces références documentent les interfaces générales; elles ne démontrent pas
une disponibilité runtime ou un démarrage Peergos sur l’hôte.
