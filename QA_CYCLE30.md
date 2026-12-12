# Cycle 30 — Sondes systemd différées dans les tests de plafonds média

## Objectif et périmètre

À l’import, `tests/phase5/test_media_resource_caps.py` appelait `has_systemd_user_manager()`. Cette sonde consultait `/sys/fs/cgroup/cgroup.controllers` et exécutait `systemctl --user show-environment`, même quand seul un cas unitaire synthétique était demandé. Le changement est limité aux tests : l’aptitude réelle à utiliser systemd est évaluée uniquement lors de l’exécution des intégrations concernées. Les contrôles conditionnels restent attachés à ces intégrations. Aucun plafond ni code de production n’est modifié.

Le test lance un interpréteur Python enfant réservé à ce contrôle. Dans cet enfant, il force `sys.platform` à Linux, simule `systemd-run` et `systemctl` disponibles, puis installe des gardes sur `Path.is_file` (pour compter la consultation du contrôleur cgroup exact) et sur `subprocess.run`/`Popen` (qui incrémentent le compteur et échouent). L’import frais du module doit terminer avec `IMPORT_OK_WITHOUT_SYSTEM_PROBE process_invocations=0 cgroup_probes=0`. L’unique processus attendu est le harnais qui démarre l’interpréteur enfant; l’import testé n’en lance aucun.

## Liste explicite des tests

Les tests synthétiques retenus sont les 14 cas existants suivants, plus le nouveau contrôle d’import, soit **15 tests** au total :

- `ModuleImportIsolationTests.test_import_does_not_probe_systemd_or_start_process`
- `CgroupLimitTests.test_child_verifier_accepts_only_matching_finite_memory_swap_and_cpu_caps`
- `HostMemoryGateTests.test_memavailable_parser_reads_bytes_and_rejects_bad_telemetry`
- `HostMemoryGateTests.test_host_budget_accepts_exact_cap_plus_reserve_and_reports_one_byte_short`
- `HostMemoryGateTests.test_low_or_invalid_host_telemetry_refuses_before_systemd_run`
- `IngestLimitTests.test_dotenv_media_values_are_allowlisted_and_process_values_override`
- `IngestLimitTests.test_media_limit_defaults_and_hard_bounds`
- `IngestLimitTests.test_input_size_is_checked_before_probe_or_ffmpeg`
- `IngestLimitTests.test_encoding_uses_bounded_threads_timeout_and_output_size`
- `IngestLimitTests.test_remux_copy_avoids_encoder_thread_overhead`
- `IngestLimitTests.test_output_at_the_hard_cap_is_discarded_and_temp_file_removed`
- `PublicMediaConfigTests.test_public_allowlist_packages_only_integer_media_caps`
- `PublicMediaConfigTests.test_public_builder_rejects_shell_syntax_duplicates_and_oversized_chunks`
- `PublicMediaConfigTests.test_checked_in_example_uses_conservative_documented_caps`
- `ComposeResourceConfigTests.test_peergos_uses_effective_jvm_and_container_caps`

Commande explicite depuis `tests/phase5` :

```sh
python3 -B -m unittest -v \
  test_media_resource_caps.ModuleImportIsolationTests.test_import_does_not_probe_systemd_or_start_process \
  test_media_resource_caps.CgroupLimitTests.test_child_verifier_accepts_only_matching_finite_memory_swap_and_cpu_caps \
  test_media_resource_caps.HostMemoryGateTests.test_memavailable_parser_reads_bytes_and_rejects_bad_telemetry \
  test_media_resource_caps.HostMemoryGateTests.test_host_budget_accepts_exact_cap_plus_reserve_and_reports_one_byte_short \
  test_media_resource_caps.HostMemoryGateTests.test_low_or_invalid_host_telemetry_refuses_before_systemd_run \
  test_media_resource_caps.IngestLimitTests.test_dotenv_media_values_are_allowlisted_and_process_values_override \
  test_media_resource_caps.IngestLimitTests.test_media_limit_defaults_and_hard_bounds \
  test_media_resource_caps.IngestLimitTests.test_input_size_is_checked_before_probe_or_ffmpeg \
  test_media_resource_caps.IngestLimitTests.test_encoding_uses_bounded_threads_timeout_and_output_size \
  test_media_resource_caps.IngestLimitTests.test_remux_copy_avoids_encoder_thread_overhead \
  test_media_resource_caps.IngestLimitTests.test_output_at_the_hard_cap_is_discarded_and_temp_file_removed \
  test_media_resource_caps.PublicMediaConfigTests.test_public_allowlist_packages_only_integer_media_caps \
  test_media_resource_caps.PublicMediaConfigTests.test_public_builder_rejects_shell_syntax_duplicates_and_oversized_chunks \
  test_media_resource_caps.PublicMediaConfigTests.test_checked_in_example_uses_conservative_documented_caps \
  test_media_resource_caps.ComposeResourceConfigTests.test_peergos_uses_effective_jvm_and_container_caps
```

## Résultats

- Commit du correctif tests : `bd98fcd`, fusionné dans `main` par `5d0e373`.
- Commit exact exporté par `git archive` : `5d0e3733e508cc21d54bdd733f9f183843b8290e`.
- Commande explicite des 15 chemins listés plus haut : **15/15 PASS** sur l’export `git archive` extrait en `TemporaryDirectory`, sans `.env`, et **15/15 PASS** sur le worktree `worker_tests` synchronisé au même commit `main`, également sans `.env`.
- Garde d’import : PASS dans les deux environnements; sortie `IMPORT_OK_WITHOUT_SYSTEM_PROBE process_invocations=0 cgroup_probes=0`. Les préconditions Linux/systemd sont simulées, les appels `subprocess.run` et `Popen` sont gardés, et le chemin cgroup n’est pas sondé.
- Les fixtures et répertoires d’export sont créés dans `TemporaryDirectory` et nettoyés à la fin; `-B` évite la création de fichiers bytecode. Aucun fichier local `.env` n’a été lu.

Les deux tests `test_actual_*` de `CgroupLimitTests` et le test `HostMemoryGateTests.test_runtime_headroom_drop_kills_and_confirms_scope_inactive` sont exclus. Aucun test qui démarre le runtime systemd/cgroup/FFmpeg n’est lancé. Les tests de configuration n’ouvrent pas le `.env` local; leurs valeurs et sorties de test sont synthétiques ou limités aux fichiers versionnés explicitement ciblés. Aucun réseau, service, API, Peergos, S3 ou média utilisateur n’est utilisé.

## BrowserOS Neo

Lecture seule sur l’onglet existant et l’URL unique `https://guuu.fr/`. Écran observé exactement : titre d’onglet « Peergos », puis « Connexion », « Mirror », « Inscription », « Rester connecté », « Connexion ». Aucune interaction n’a été effectuée. L’application protégée par connexion ne peut pas être revue sans session de test; aucun autre domaine n’a été consulté.

## Limites

Cette validation couvre uniquement l’import du module et les tests synthétiques listés. Les tests réels systemd/cgroup/FFmpeg, les contrôles de tête RAM runtime et toute validation média restent non exécutés. Le blocage de validation réelle reste distinct et inchangé.
