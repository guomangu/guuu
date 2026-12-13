# Cycle 57 — Cache de bibliothèque Media Center

## Changement intégré

`renderLibrary` réutilise la liste dérivée (filtrée et triée) pendant les
changements de page. Elle est recalculée quand l’identité de `state.items`, la
catégorie ou le tri change, et reste cohérente après remplacement du catalogue
par cache ou scan. La section « Reprendre » suit l’objet/version de
`state.progress`. Le cache préserve les résultats et leur ordre : le tri
`resume` utilise `updatedAt` décroissant et le tri `title` reste alphabétique.
Frontend `7692c3a` intégré par `e9aac0d`; tests `d8c2b89` intégrés par
`0dd6ed7`.

## Comparaison interne

Le Cycle 55 pré-calcule un index des fichiers par dossier afin de réduire les
parcours répétés lors du scan. Le Cycle 56 borne le rendu des cartes Media
Center à 48 résultats par page et la rangée de reprise à 12 éléments. Le
Cycle 57 évite de refaire le filtrage et le tri de tout le catalogue quand
seule la page affichée change, tout en invalidant le cache sur les changements
de catalogue, catégorie, tri et progression pertinents.

Score : **I=7, A=10, E=2, S=(I×A)/E=35**. Cette évaluation est interne. Aucun
code ni dépendance externe n’est retenu.

## Vérifications automatisées intégrées

Les tests instrumentent `filter`/`sort` : le premier rendu calcule la liste,
alors que la page suivante la réutilise; un nouveau catalogue, un tri ou une
catégorie différente et une mise à jour de progression invalident les vues
correspondantes. Les tests vérifient l’ordre et les résultats conservés.

| Périmètre | Commande ou preuve | Résultat |
|---|---|---|
| Test ciblé cache | Ciblé Media Center | PASS, **1/1** |
| Tests Media Center Phase 3 | `node --test peergos-mediacenter/tests/phase3.test.cjs` | PASS, **90/90**, 0 échec/skip |
| Agrégat Phase 4 | `node --test peergos-phase4-tests/*.test.cjs` | PASS, **155/155**, 0 échec/skip |
| Vérifications de syntaxe | `node --check` sur `scanner.js`, `app.js`, `phase3.test.cjs` | PASS |
| Patch intégré depuis le checkpoint | `git diff --check 6b25690..HEAD` | PASS |

Les résultats ciblé, P3 et agrégat P4 sont des comptes de périmètres séparés
et ne sont pas additionnés; l’agrégat peut recouvrir des tests ciblés.

## Revue BrowserOS Neo

**PASS — un onglet local réutilisé**, `http://127.0.0.1:18892/`, avec API et
données synthétiques (130 films, 80 reprises). Deux pages de films ont montré
48 cartes chacune, avec les statuts `1–48 sur 130` puis `49–96 sur 130`. Le tri
par titre commence par « Synthetic Media 001 » et le tri récent par le titre
« 130 ». Une recherche a été parcourue jusqu’à sa seconde page. Le panneau
« Reprendre » de l’accueil affiche 12 entrées; la vue paginée affiche les 80
entrées en 48 puis 32.

Le viewport CDP était de **390×844**, avec `documentWidth=390`. Console
`error`/`warning` et exceptions : **0**. Statistiques API mock : `writes: 0`,
`grants/catalog/progress: 2/1/1`; le scan a renvoyé un 503 synthétique pour
préserver le cache. Aucun service Peergos réel, grant, média, secret ou bucket
S3 n’a été utilisé.

## Limites

La revue utilise uniquement des données et une API synthétiques : elle ne
mesure pas une bibliothèque réelle et ne prouve pas l’accès ou la persistance
Peergos. Le viewport mobile couvert est 390×844; les autres dimensions ne sont
pas vérifiées par cette revue.
