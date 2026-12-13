# Cycle 47 — Actualisation des preuves fonctionnelles

## Audit

`FUNCTIONAL_STATUS.md` conservait, dans sa synthèse automatisée, des comptes
Phase 3, Phase 4 et Phase 5 tirés des Cycles 20–23. Ces chiffres étaient
historiques et ne décrivaient pas les validations plus récentes. Le Cycle 47
remplace cette synthèse par des résultats reliés à leurs rapports, commandes,
commits et périmètres respectifs. Aucun test produit n'a été relancé pour
modifier ces preuves.

## Preuves automatisées référencées

| Date/cycle source | Suite et résultat | Rapport et périmètre |
|---|---|---|
| Cycle 28 — clôture `2026-12-12 21:47:55+01:00` selon `ROADMAP.md` | Media Center Phase 3 : **34/34**; Phase 4 : **112/112**. Chaque résultat est aussi observé sur l'export propre et sur `main` au même code. | [`QA_CYCLE28.md`](QA_CYCLE28.md), export `git archive` `480cf132f2f583f6c07e77a0fd81795d5f078b50`. Les commandes sont `node --test peergos-mediacenter/tests/phase3.test.cjs` et `node --test peergos-phase4-tests/*.test.cjs`. Le rapport ne donne pas une heure distincte pour ces commandes; la date indiquée est l'horodatage de clôture du cycle. |
| Cycle 46 — clôture `2026-12-13 05:13:58+01:00` selon `ROADMAP.md` | Tests du runner : **7/7**; module `tests.phase5.test_ingest_media` : **76/76**. Ce sont deux résultats séparés. | [`QA_PHASE5.md`](QA_PHASE5.md). Le runner a été exécuté par chemin absolu depuis un répertoire externe sur une archive propre du commit `24da7be`; il a installé le lock dev/test, lancé uniquement le module d'ingestion et nettoyé le venv. La date indiquée est celle de clôture du cycle, et non une heure d'exécution enregistrée dans le rapport. |

Ces nombres ne sont ni additionnés ni présentés comme une seule exécution. Les
comptes P3/P4 proviennent du Cycle 28; les 7 tests du runner et les 76 tests
d'ingestion proviennent du Cycle 46. Le résultat **76/76** couvre uniquement
`tests.phase5.test_ingest_media`, pas la totalité des modules Phase 5.

Pour distinguer les autres périmètres, [`QA_CYCLE41.md`](QA_CYCLE41.md)
rapporte une découverte Phase 5 distincte : **147 tests, 0 échec, 0 erreur,
2 ignorés**, avec `CgroupIntegrationTests` explicitement exclue et les deux
skips indépendants de cette exclusion. Ce résultat n'est pas combiné aux
76/76 du Cycle 46; il ne représente pas non plus une validation d'intégration
cgroup. Les modules de limites de ressources ont leurs propres rapports et
conditions d'exécution.

## BrowserOS, UI et limites runtime

La revue BrowserOS la plus récente repérée dans les rapports `QA_CYCLE*.md` est
celle de [`QA_CYCLE42.md`](QA_CYCLE42.md). Elle utilise le preview statique
local `http://127.0.0.1:18889/` et vérifie l'affichage du Media Center puis la
navigation vers Films et Musique. L'API n'était pas lancée et aucun stockage
ni média n'a été touché. Le rapport n'indique pas d'horodatage distinct pour
la navigation; la Roadmap date la clôture du Cycle 42 au
`2026-12-13 03:34:08+01:00`.

Le contrôle distant de [`QA_CYCLE29.md`](QA_CYCLE29.md), clôturé le
`2026-12-12 21:59:17+01:00` selon `ROADMAP.md`, porte aussi sur
`https://guuu.fr/` en lecture seule et sans interaction. Il décrit le panneau
de connexion Peergos, sans formulaire soumis ni application authentifiée. Le
rapport ne donne pas d'horodatage distinct pour la revue. Cette observation
n'est pas une validation des huit apps sur une session authentifiée. Les
rapports des Cycles 29 et 42 ne démontrent ni l'authentification Peergos, ni
l'existence ou les droits d'un grant, ni l'upload, la lecture ou la
synchronisation d'un média réel.

Le Cycle 47 est documentaire : aucune revue BrowserOS, aucun test, aucun
service ni média n'a été exécuté. Le blocage runtime/authentification et
l'absence de validation d'un grant ou stockage réel restent ouverts. Aucun
`.env`, secret, fichier média, Peergos, S3 ou bucket n'a été consulté.

## Vérification documentaire

La révision porte sur la traçabilité et la séparation des preuves dans
`FUNCTIONAL_STATUS.md`, `BENCHMARKS.md` et ce rapport. Aucun chiffre de test
n'est extrapolé à partir d'une autre suite. `git diff --check` est exécuté
après intégration des documents.

Score du jalon : **I=5, A=10, E=1, S=(I×A)/E=50**. Les changements ne
modifient ni les fonctionnalités ni les résultats des suites citées.
