# Cycle 58 — Éviter un rendu d’accueil redondant

## Changement intégré

Le code supprime l’appel redondant à `renderHome` qui suivait le chargement des
données. La page d’accueil est rendue une fois pour chaque transition d’état de
scan ou de progression, tout en conservant les résultats du scan et les
éléments de reprise visibles. Code `ed47e05`; tests `c08004f`, avec correction
cross-realm `002cdc3`.

Benchmark interne : le Cycle 57 réutilise la liste filtrée/triée de la
bibliothèque entre deux pages. Le Cycle 58 applique cette réduction de travail
au rendu de l’accueil, pour éviter de redériver sa liste deux fois après une
transition de progression. Score : **I=6, A=10, E=2, S=(I×A)/E=30**. Aucune
dépendance ni implémentation externe n’est retenue.

## Vérifications automatisées intégrées

| Périmètre | Commande ou preuve | Résultat |
|---|---|---|
| Test ciblé « Media Center renders home once per scan/progress state transition » | Test ciblé Media Center | PASS, **6/6** |
| Tests Media Center Phase 3 | `node --test peergos-mediacenter/tests/phase3.test.cjs` | PASS, **96/96**, 0 échec/skip |
| Agrégat Phase 4 | `node --test peergos-phase4-tests/*.test.cjs` | PASS, **155/155**, 0 échec/skip |
| Vérifications de syntaxe | `node --check` sur `app.js`, `scanner.js` et `peergos-mediacenter/tests/phase3.test.cjs` | PASS |
| Patch intégré depuis le checkpoint | `git diff --check 8f9112d..HEAD` | PASS |

Ces commandes ont été exécutées sur `main` au commit intégré `4e5a086`. Le test
ciblé couvre le rendu initial prêt, le rechargement réussi avec reprise visible,
une erreur de chargement, un 404 valide et un catalogue vide avec 404.
Le compte ciblé, P3 et l’agrégat P4 sont des périmètres séparés et ne
s’additionnent pas; l’agrégat peut recouvrir des tests ciblés.

## Revue BrowserOS Neo

**PASS — un onglet local réutilisé**, `http://127.0.0.1:18892/`, avec API
synthétique. Le premier GET de progression a renvoyé 503, puis un second a
renvoyé 200 avec une position de reprise; les résultats du scan et le titre à
reprendre sont restés visibles. Deux scans de dossiers synthétiques ont été
observés (chargement initial et clic de rescan) et deux PUT locaux du catalogue.
L’essai n’a utilisé aucun service Peergos, grant, média, secret ou bucket S3.

## Limites

Les parcours et compteurs utilisent une API locale mock et des données
synthétiques; les deux PUT ne valident pas la persistance distante. Cette revue
vérifie la visibilité UI et le nombre de scans observés, mais n’est pas un
benchmark de performance sur un catalogue ou backend réel.
