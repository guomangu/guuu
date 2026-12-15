# Cycle 121 — contrôles automatisés du candidat 119

Le 15 décembre 2026, sur le worktree de tests, les contrôles suivants ont été
exécutés sans accès au serveur de production.

- `python3 -B -m unittest -v tests.test_assemble_peergos_native_jar tests.test_peergos_launcher_cycle119` — 16 tests réussis. Le test du lanceur applique le patch sur les sources amont épinglées et exécute les contrôles Node du lanceur, des permissions et des associations.
- `python3 -B -m unittest -v tests.test_peergos_suite` — 13 tests réussis. Ils couvrent notamment les huit modules, l’inventaire et les refus de ressources ou de permissions invalides.
- `python3 -B tools/audit_peergos_permissions.py` — audit réussi pour les huit manifestes et la suite.
- `git diff --check` — réussi.

L’empreinte SHA-256 du patch `integrations/peergos-web-ui/cycle119.patch` est
`5f68e302e2cb4693177d96ddfc1f105d10559747a4026386e67ecdad0cbb5ed0`.
Le JAR candidat local contrôlé a pour SHA-256
`b6e8b32b3e78d85ba46a60665c48c7d5907c1617228a7fd2bb7d889cdf047d95`.
Son archive contient 29 965 entrées, passe le contrôle CRC et contient la
ressource `webroot/apps/sandbox/sandbox.js`.

Ces contrôles vérifient les artefacts et les régressions locales. Ils ne
prouvent pas la résolution DNS du nom réel, TLS, le routage Host, les grants
runtime ou la persistance S3. Vérifier ces points séparément après déploiement
sur des données de test autorisées. Le JAR et les secrets restent hors Git.
