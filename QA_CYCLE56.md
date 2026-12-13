# Cycle 56 — Pagination des cartes Media Center

## Constat et décision

Les vues Films, Séries, Musique et Recherche créent actuellement une carte
DOM pour chaque résultat, et « Reprendre la lecture » rend toutes les entrées
reprenables. Sur un catalogue pouvant atteindre 10 000 éléments, ces vues
peuvent fabriquer beaucoup plus de nœuds que l’écran ne peut en montrer.

Le Cycle 56 limite chaque grille paginée à 48 cartes et conserve les titres,
filtres et résultats complets dans le catalogue. Le panneau « Reprendre » est
limité aux 12 positions de lecture les plus récentes; « Voir toutes les reprises »
ouvre une vue paginée pour accéder aux autres checkpoints, qui restent aussi
dans leur bibliothèque et via la recherche. Les changements de catégorie ou de
requête réinitialisent la page. Les commandes de pagination annoncent le
nombre/page et exposent leurs états aux technologies d’assistance.

La décision reprend le principe de pagination de la file d’import du Cycle 12,
qui affiche 100 lignes par page; une grille média utilise des pages de 48 cartes
afin de garder un nombre modeste d’éléments visibles. Score : **I=9, A=10,
E=4, S=(I×A)/E=22,5**. Aucune dépendance ou implémentation externe n’est
retenue.

## Vérification automatisée intégrée

| Périmètre | Commande | Résultat |
|---|---|---|
| Tests ciblés Media Center Phase 3 | `node --test peergos-mediacenter/tests/phase3.test.cjs` | PASS, **89/89**, 0 échec/skip |
| Agrégat Phase 4 | `node --test peergos-phase4-tests/*.test.cjs` | PASS, **155/155**, 0 échec/skip |
| Vérifications ciblées pagination/CSS | Assertions de pagination et visibilité incluses dans Phase 3 | PASS, **2/2** (déjà compris dans P3) |
| Syntaxe application | `node --check peergos-mediacenter/assets/js/app.js` | PASS |
| Syntaxe test Phase 3 | `node --check peergos-mediacenter/tests/phase3.test.cjs` | PASS |
| Syntaxe scanner | `node --check peergos-mediacenter/assets/js/scanner.js` | PASS |
| Patch intégré depuis le checkpoint | `git diff --check 7fa639a..HEAD` | PASS |

P3 et P4 sont des comptes de périmètres distincts; la suite agrégée Phase 4
recouvre des suites ciblées et les totaux ne sont pas additionnés. La suite
Phase 3 instrumente environ 130 éléments synthétiques, vérifie au maximum
48 cartes par grille, le total et la navigation de toutes les pages, le reset à
la page 1 pour les catégories/requêtes, ainsi que 12 cartes maximum dans la
rangée Reprendre. Les 80 reprises synthétiques restent disponibles dans la vue
« Voir toutes les reprises ». Aucun fichier ni média vidéo n’est créé.

## Revue BrowserOS Neo

**PASS — un onglet BrowserOS Neo**, `http://127.0.0.1:18892/`, avec API locale
synthétique. Le cache contenait 130 films et 80 positions de reprise; la route
de scan a renvoyé un 503 synthétique afin de laisser le catalogue mock inchangé,
et aucun PUT n’a été émis. Films et Recherche ont montré 48 cartes maximum par
page : pour les films, `1–48 sur 130 · Page 1 sur 3` puis
`49–96 sur 130 · Page 2 sur 3`; une nouvelle requête à 10 résultats est revenue
à `1–10 sur 10 · Page 1 sur 1`. « Voir toutes les reprises » a affiché les 80
titres sur 2 pages (48 puis 32); l’accueil en montre les 12 positions les plus
récentes. Sur une grille de plusieurs pages, le bouton de direction indisponible
à la première ou dernière page reste visible mais désactivé. Quand une seule
page suffit, les deux boutons sont masqués, calculés `display:none` après la
correction CSS et absents de l’arbre d’accessibilité.

Le viewport mobile mesuré par CDP est de **390×844**; la media query mobile
était active, la navigation restait visible et la grille utilisait 2 colonnes.
Une capture mobile a été consultée. Durant les interactions, console
`error`/`warning`, `window.error` et `unhandledrejection` : **0**. Aucun service,
endpoint, compte, grant, média ou stockage Peergos réel n’a été utilisé; l’API,
le cache et les titres étaient synthétiques.

## Limites

Les fixtures et appels API sont synthétiques. Le parcours ne valide pas les
performances d’une bibliothèque Peergos réelle ni la persistance distante. Le
viewport mobile vérifié est celui de 390×844; les autres dimensions ne sont pas
couvertes par cette revue BrowserOS. Aucun format de catalogue n’est modifié.
