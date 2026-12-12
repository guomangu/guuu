# Cycle 28 — reproductibilité Phase 4/5 depuis un export Git propre

## But et périmètre

Après la correction P3 du Cycle 27, auditer les suites Phase 4 et Phase 5 pour
les dépendances aux fichiers `.env`, artefacts ignorés, chemins de checkout,
processus externes, service/réseau et médias. Comparer les résultats d'un export
`git archive` temporaire à ceux de `main`. Aucun fichier `.env` local, fichier
ignoré, média utilisateur ou service ne doit être consulté ou modifié.

Le contrôle de régression inclut P3 et les tests du générateur public du Cycle
27. Phase 4 utilise des harnesses et réponses simulés; Phase 5 est filtrée pour
ne lancer que les tests de configuration synthétiques.

## Commit et environnement de l'export

- Commit exact passé à `git archive`: `480cf132f2f583f6c07e77a0fd81795d5f078b50`.
- L'export a été extrait dans un répertoire temporaire, sans `.env`.
- Les assets générés ignorés suivants étaient absents:
  `peergos-clip-studio/assets/js/media-limits.generated.js` et
  `peergos-mediacenter/assets/js/media-limits.generated.js`.
- Aucun fichier média utilisateur n'a été consulté ni modifié.
- Exception à l'absence de toucher aux artefacts ignorés: pour vérifier le
  chemin d'absence, `worker_tests` a supprimé temporairement l'asset généré
  ignoré Clip Studio qui préexistait dans son worktree. Son contenu n'a pas été
  lu. Le parent l'a ensuite restauré depuis la copie générée de `main` avec
  `cp -p`, sans afficher ni lire son contenu; l'asset est maintenant restauré
  dans `worker_tests`. Aucun `.env` n'a été lu. L'export `git archive` ne
  contenait pas ces artefacts.
- Les quatre suites sélectionnées donnent les mêmes comptes sur l'export et sur
  `main` au même code.

## Suites incluses et exclues

| Suite | Inclusion et raison | Commande | Export propre | Main |
|---|---|---|---:|---:|
| Media Center P3 | Contrôle du chemin généré sans exiger l'asset ignoré | `node --test peergos-mediacenter/tests/phase3.test.cjs` | PASS, 34/34 | PASS, 34/34 |
| Générateur public Cycle 27 | Lit `.env.example`, écrit seulement dans des répertoires temporaires | `python3 -B -m unittest discover -s tests/phase5 -p 'test_public_media_config.py' -v` | PASS, 2/2 | PASS, 2/2 |
| Phase 4 | Tests locaux; appels réseau et FFmpeg sont simulés par les harnesses | `node --test peergos-phase4-tests/*.test.cjs` | PASS, 112/112 | PASS, 112/112 |
| Phase 5 légère | Tests de configuration synthétiques, sans runner ni média | `python3 -B -m unittest discover -s tests/phase5 -p '*_config.py' -v` | PASS, 13/13 (2 + 11) | PASS, 13/13 (2 + 11) |

Le sous-ensemble Phase 5 comprend `test_public_media_config.py` et
`test_peergos_secure_config.py`. Sont exclus `test_media_resource_caps.py`
(tests de cgroup et FFmpeg réels), `test_run_peergos_podman.py` (sockets,
runner, cgroup et runtime) et l'intégralité de `test_ingest_media.py` (certains
chemins ouvrent `.env` par défaut, d'autres mockent le réseau ou appellent le
runner réel). Aucun service ni accès réseau n'a été lancé.

Phase 4 n'exécute pas FFmpeg: les harnesses de Clip Studio sont simulés. Son
contrôle d'intégrité statique lit toutefois le fichier WASM vendor versionné;
ce n'est ni une exécution FFmpeg ni un benchmark.

## Autres contrôles

| Contrôle | Commande | Résultat |
|---|---|---|
| Syntaxe JavaScript/CJS | `node --check` sur les fichiers concernés dans l'export et sur main | PASS, 8/8 |
| Compilation Python | `python3 -B -m py_compile` dans un export jetable | PASS, 4/4 |
| Whitespace | `git diff --check b1e1f0c..HEAD` | PASS avant intégration de ce rapport; à relancer après fusion |

## BrowserOS Neo

Cible unique: `https://guuu.fr/`, dans l'onglet existant et en lecture seule.
BrowserOS montre le panneau Peergos avec les onglets Connexion (sélectionné),
Mirror et Inscription, la case « Rester connecté » et le bouton « Connexion ».
Aucune interaction n'a été effectuée. L'app authentifiée reste inaccessible:
sa revue est bloquée faute de session de test. Aucun autre host ou domaine n'a
été visité.

## Benchmark et limites

L'estimation est I=7, A=9, E=2, soit S=31,5. La référence de pratique est la
documentation Node.js test runner déjà examinée au Cycle 27, notamment ses hooks
de nettoyage `after`; la licence MIT du projet Node.js est répertoriée dans
`BENCHMARKS.md`. Aucun code ni dépendance n'est repris.

Ce rapport ne certifie pas un runtime Peergos authentifié, l'installation des
Custom Apps, une API réelle, S3, l'upload ou la lecture d'un fichier média. Aucun
bucket, état Peergos, service ou média utilisateur n'a été touché.
