# Cycle 121 — préparation du candidat avec DNS générique

## Validation automatisée

`python3 -B tools/run_validation.py` a réussi sur la branche principale, 10 suites
sur 10. Les audits ciblés de permissions, de syntaxe et de construction passent.
Le patch 119 a pour SHA-256
`5f68e302e2cb4693177d96ddfc1f105d10559747a4026386e67ecdad0cbb5ed0`.
Le JAR candidat local a pour SHA-256
`b6e8b32b3e78d85ba46a60665c48c7d5907c1617228a7fd2bb7d889cdf047d95`.
Les détails figurent dans [les tests](QA_TESTS_CYCLE121.md),
[l’audit UI](QA_UI_CYCLE121.md) et [l’audit stockage](QA_STORAGE_CYCLE121.md).

## Revue BrowserOS Neo — passée sur une instance isolée

L’instance temporaire `http://localhost:8000` utilisait le candidat 119 et un
compte synthétique. Le manifeste 1.0.1 a été installé par le dialogue Peergos.
Le menu latéral affichait les huit modules. Media Center, PDF Studio, Kanban,
Clip Studio, Agenda, Podcaster, Comics & Manga et Wiki ont affiché leur contenu
dans le bac à sable. Le dialogue de protection du changement de module est apparu
lors des transitions concernées et la navigation a repris après confirmation.
L’onglet et le service temporaires ont été fermés après la revue.

Cette revue couvre l’ouverture et la navigation. Elle ne prouve pas les
transferts volumineux, les codecs, toutes les opérations de chaque module ou
la persistance S3 de production. Aucune intervention sur la production n’a été
effectuée par la QA.

## Mise en service

La configuration générique est annoncée par l’utilisateur. Vérifier le DNS,
TLS avec SNI et le routage Host sur le nom réel d’isolation avant la validation
en ligne. Le [runbook](RUNBOOK_RELEASE_CYCLE121.md) détaille les contrôles de
bascule et de retour arrière. Les sources officielles Peergos et Podman ont été
consultées le 15 décembre 2026. AnythingLLM n’est pas configuré dans la session.
