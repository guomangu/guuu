# Cycle 31 — Tests hermétiques du lanceur Podman Peergos

## Objectif et périmètre

La suite `tests/phase5/test_run_peergos_podman.py` avait été exclue au Cycle 28
par prudence à cause de sa couverture de ports, commandes Podman et limites
cgroup. L'audit vérifie si ses tests utilisent des frontières injectées et des
fichiers temporaires, puis exécute uniquement ces cas sous des gardes qui
interdisent processus et sockets réels. Le runner de production et ses plafonds
ne sont pas modifiés. Aucun `.env` local, Podman, `ss`, systemd, socket réseau,
conteneur, cgroup, service, API, bucket ou média n'est utilisé.

## Résultat de l'audit

La suite contient **37 tests** : 25 dans `PeergosPodmanRunnerTests` et 12 dans
`PeergosResourceGateTests`. Tous sont unitaires : les appels Podman/`ss`/`cat`
sont fournis par un `command_runner` simulé; les ports sont résolus par un faux
`getaddrinfo`; les parcours `main` patchent les contrôles de ports et de
ressources; les tests resource gate utilisent un `proc_root` temporaire, un
`sleeper` injecté et `os.sysconf` patché. Les `.env.synthetic` existent
uniquement sous `TemporaryDirectory`. Aucun appel processus ou réseau n'est
nécessaire à l'import du module ou aux cas sélectionnés.

## Liste explicite des tests inclus

Les 37 méthodes suivantes constituent le sous-ensemble hermétique à exécuter :

### `PeergosPodmanRunnerTests` (25)

- `test_parse_size_accepts_binary_units_and_rejects_ambiguous_values`
- `test_port_check_rejects_an_active_tcp_listener_on_requested_host_and_port`
- `test_port_check_ignores_time_wait_and_accepts_a_closed_port`
- `test_port_check_rejects_wildcard_listener_for_specific_host_binding`
- `test_port_check_rejects_specific_listener_when_requested_binding_is_wildcard`
- `test_port_check_ignores_listener_on_different_specific_address`
- `test_port_check_rejects_udp_listener_from_ss_udp_table`
- `test_port_check_fails_closed_if_ss_is_missing_or_returns_error`
- `test_port_check_fails_closed_on_malformed_ss_output`
- `test_ss_parser_preserves_interface_scopes_in_observed_endpoint_forms`
- `test_interface_scoped_udp_listener_collides_only_on_its_configured_port`
- `test_scoped_ipv6_udp_listener_matches_configured_host_and_port`
- `test_ss_parser_rejects_malformed_or_invalid_interface_scopes`
- `test_run_argv_contains_only_allowlisted_runtime_values_and_resource_caps`
- `test_dry_run_uses_synthetic_env_and_never_exposes_s3_values`
- `test_dry_run_rejects_missing_or_unsynchronized_config_without_creating_or_rewriting`
- `test_memory_swap_must_be_at_least_memory`
- `test_runner_rejects_missing_or_insecure_config`
- `test_runner_rejects_invalid_memory_cpu_image_and_java_options`
- `test_cgroup_verification_reads_memory_swap_and_cpu_files`
- `test_cgroup_mismatch_or_unreadable_values_fail_closed`
- `test_image_cgroup_preflight_runs_before_config_and_server_without_secrets_or_mounts`
- `test_image_cgroup_mismatch_never_starts_peergos_or_generates_config`
- `test_preview_port_collision_refuses_runtime_before_config_or_server`
- `test_post_start_cgroup_mismatch_gracefully_stops_container`

### `PeergosResourceGateTests` (12)

- `test_isolated_swap_in_under_rate_and_cumulative_caps_is_accepted_over_ten_seconds`
- `test_rate_boundary_is_allowed_but_more_than_64_kib_per_second_is_rejected`
- `test_cumulative_swap_in_above_one_mibibyte_is_rejected`
- `test_low_swap_in_every_interval_is_accepted_over_ten_seconds`
- `test_swap_out_at_per_interval_and_cumulative_limits_is_accepted`
- `test_swap_out_rate_above_64_kib_per_second_is_rejected_with_observed_rate`
- `test_swap_out_cumulative_total_above_one_mibibyte_is_rejected`
- `test_large_swap_out_is_rejected_even_when_swap_in_is_zero`
- `test_memavailable_below_two_gib_is_rejected_at_each_sample`
- `test_decreasing_swap_counters_are_rejected`
- `test_missing_swap_counter_is_rejected`
- `test_malformed_swap_counter_is_rejected`

## Garde et commande

Le `setUp` des deux classes installe un garde qui fait échouer la suite si une
invocation de processus ou l'ouverture d'une socket réelle est demandée. Les
tests de port remplacent `getaddrinfo` par leur faux resolver et les commandes
`ss`/Podman/`cat` passent par `command_runner`. Le garde reste actif pendant
l'import dynamique du runner dans chaque test. Les tests utilisent
`TemporaryDirectory`; les données et sorties temporaires sont retirées au
nettoyage.

```sh
python3 -B -m unittest -v test_run_peergos_podman
```

Résultats au commit `79cf699e1069c0086fb4b1c97c3ef46797ce0f15` : la commande
explicite de la liste complète passe **37/37** sur l'export `git archive`
extrait en `TemporaryDirectory`, sans `.env`, puis **37/37** sur le worktree
`worker_tests` synchronisé au même commit `main`, également sans `.env`. Le
test worker est intégré par `bf251c899bf7635876909844475b4d075463b9ff`.
Aucune méthode n'a été exclue. Les suites sont exécutées sous le garde
anti-processus/socket; Podman, `ss`, systemd, conteneur et cgroup réel ne sont
pas appelés. Les répertoires temporaires sont nettoyés automatiquement.

La syntaxe Python de `tests/phase5/test_run_peergos_podman.py` et
`tools/run_peergos_podman.py` a été compilée avec `py_compile.compile`,
`doraise=True` et un chemin `cfile` dans un `TemporaryDirectory` : **2/2 PASS**.
Les sorties `.pyc` sont nettoyées avec le répertoire temporaire. `git diff
--check` passe sur les changements du worker; le contrôle final d'intégration
est effectué après fusion.

## BrowserOS Neo

Revue strictement en lecture seule de l'onglet existant et de l'URL unique
`https://guuu.fr/`. Écran observé exactement : titre « Peergos », puis
« Connexion », « Mirror », « Inscription », « Rester connecté », « Connexion ».
Aucune interaction n'a été effectuée. Aucun autre domaine n'a été consulté.

## Benchmark et limites

La comparaison avec la documentation officielle Python `unittest.mock` et la
Python Software Foundation License Version 2 est répertoriée dans
`BENCHMARKS.md`. Aucun code ou paquet externe n'est repris ou ajouté. Cette QA
ne certifie pas Podman réel, le runtime Peergos, les sockets, systemd/cgroup,
les services ou un accès stockage. Le blocage de validation réelle reste
séparé.
