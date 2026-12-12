# Cycle 28 — reproductibilité Phase 4/5 depuis un export Git propre

## But et périmètre

Après la correction P3 du Cycle 27, auditer les suites Phase 4 et Phase 5 pour
les dépendances aux fichiers `.env`, artefacts ignorés, chemins de checkout,
processus externes, service/réseau et médias. Comparer les résultats d'un export
`git archive` temporaire à ceux de `main`. Aucun fichier `.env` local, fichier
ignoré, média utilisateur ou service ne doit être consulté ou modifié.

Le contrôle de régression inclut P3 et les tests du générateur public du Cycle
27. Les tests de Phase 4 doivent rester synthétiques; le sous-ensemble Phase 5
retenu doit être listé individuellement après l'audit.

## Commit et environnement de l'export

- Commit exact passé à `git archive`: **à renseigner après le gel de `main`**.
- Répertoire d'extraction: temporaire, supprimé après les tests.
- Vérifications d'absence à consigner: `.env`, fichiers générés ignorés et
  données média.
- Résultats concordants entre l'export propre et `main`: **à renseigner**.

## Suites incluses et exclues

| Suite | Inclusion et raison | Commande / résultat export propre | Résultat main |
|---|---|---|---|
| Media Center P3 | Contrôle du chemin généré sans exiger l'asset ignoré | À renseigner | À renseigner |
| Tests générateur Cycle 27 | `.env.example`, sorties temporaires, valeurs allowlistées | À renseigner | À renseigner |
| Phase 4 | Tests d'interface locaux avec dépendances simulées | À renseigner | À renseigner |
| Phase 5 légère | Modules synthétiques explicitement audités | À renseigner | À renseigner |

Sont exclus: exécution réelle FFmpeg/ffprobe, tests cgroup et pression/stress,
traitement ou inspection des médias utilisateur, et commandes qui démarrent un
service ou contactent le réseau. Les tests exclus et leur fichier/classe doivent
être nommés dans le bilan final plutôt que lancés « par défaut ».

## Autres contrôles

| Contrôle | Commande | Résultat |
|---|---|---|
| Syntaxe JavaScript/CJS | `node --check` sur les fichiers concernés | À renseigner |
| Compilation Python sans bytecode suivi | `python3 -B -m py_compile` sur les fichiers concernés | À renseigner |
| Tests Python synthétiques | commandes Phase 5 retenues ci-dessus | À renseigner |
| Whitespace | `git diff --check` | À renseigner |

## BrowserOS Neo

Cible unique: `https://guuu.fr/`, page déjà ouverte si possible; lecture seule,
aucune interaction. État de la connexion BrowserOS, écran réellement visible et
limite éventuelle d'authentification: **à renseigner après la revue**. Aucun
autre domaine n'est autorisé pour ce jalon.

## Benchmark et limites

L'estimation est I=7, A=9, E=2, soit S=31,5. La référence de pratique est la
documentation Node.js test runner déjà examinée au Cycle 27, notamment ses hooks
de nettoyage `after`; la licence MIT du projet Node.js est répertoriée dans
`BENCHMARKS.md`. Aucun code ni dépendance n'est repris.

Ce rapport ne certifie pas un runtime Peergos authentifié, l'installation des
Custom Apps, une API réelle, S3, l'upload ou la lecture d'un fichier média.
