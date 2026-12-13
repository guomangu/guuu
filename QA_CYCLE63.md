# Cycle 63 — Focus après l’ouverture et le retour des détails

## Besoin et comportement visé

`setView()` masque la vue précédente et affiche la nouvelle, mais ne place pas
le focus dans le contenu affiché. Après activation d’une carte, le focus peut
donc rester sur un élément de la vue masquée. Le cycle vise à focaliser
`#detail-title` à l’ouverture des détails puis à reprendre le contexte d’origine
après Retour ou Escape : `#library-title` depuis la Bibliothèque, `#search-input`
depuis une recherche, et `#hero-title` depuis l’Accueil sans recherche.

Les titres ciblés utilisent `tabindex="-1"` pour rester hors de l’ordre Tab, et
reçoivent un indicateur de focus visible. Catégorie, page et requête sont
préservées. « Fermer » reste un retour à l’Accueil; Retour du lecteur garde le
parcours Détails → Lecteur → Détails. Le focus ne doit provoquer ni rerendu
complet ni écriture de progression.

## Comparaison conceptuelle

Le [WAI-ARIA APG, exemple de navigation SPA](https://www.w3.org/TR/2021/NOTE-wai-aria-practices-1.2-20211129/examples/treeview/treeview-navigation.html)
décrit le placement du focus au début du nouveau contenu — idéalement son titre
de niveau 1 — lorsque l’utilisateur doit ensuite interagir avec ce contenu.
Le [module WAI Rich Applications](https://2021-11nov-06--wai-website.netlify.app/curricula/developer-modules/rich-applications/)
recommande également de placer le focus de façon appropriée quand un écran SPA
change. Ces références inspirent le comportement seulement : aucun code, style
ou dépendance externe n’est repris.

Score : **I=7, A=10, E=3, S=(I×A)/E≈23,3**.

## Vérifications automatisées

| Périmètre | Commande/scénario | Résultat |
|---|---|---|
| Tests ciblés focus | P3 `name-pattern` pour les transitions de focus | PASS, **6/6** |
| Phase 3 Media Center | `node --test peergos-mediacenter/tests/phase3.test.cjs` | PASS, **121/121** |
| Agrégat Phase 4 | `node --test peergos-phase4-tests/*.test.cjs` | PASS, **155/155 sur 9 fichiers**, 0 échec/skip |
| Vérifications syntaxe | `node --check` sur `app.js`, `scanner.js` et `phase3.test.cjs` | PASS |
| Patch intégré depuis le checkpoint | `git diff --check 6e732d8..HEAD` | PASS |

Le compte ciblé, le compte Phase 3 et l’agrégat Phase 4 sont des périmètres
séparés et ne s’additionnent pas; l’agrégat peut recouvrir des tests ciblés.

## Revue BrowserOS Neo

**PASS — onglet 17 réutilisé**, `http://127.0.0.1:18892/`, avec mock local
sur `:3334/peergos-api/v0` et 53 entrées synthétiques. La racine de scan mock
répond 404; le catalogue en cache de 53 titres reste affiché. Observations :

- Clic sur une carte Home → `#detail-title`; Retour → `#hero-title`.
- Films page 2 (`49–53 sur 53 · Page 2 sur 2`) → Détails → Escape : focus sur
  `#library-title`, catégorie/page conservées.
- Recherche `Cycle63 Fixture`, page 2 → activation clavier Enter → Détails →
  Escape : focus sur `#search-input`; requête et page conservées.
- Détails → Lecteur : `#player-title`; Retour au détail : `#detail-title`.
  « Fermer » revient à Home. Escape hors Détails ne change ni vue ni focus.
- Les titres de vue observés (`#detail-title`, `#hero-title`,
  `#library-title` et `#player-title`) sont visibles, ont `tabIndex=-1` et un
  contour calculé `solid` de 3 px; ils restent hors de l’ordre Tab. Le champ
  natif `#search-input` conserve `tabIndex=0` et présente son style de focus
  visible lorsqu’il reçoit le focus au retour de recherche.

L’état du mock contient seulement `catalog.json` préchargé, sans
`watch-progress.json`; aucun PUT n’a été observé. Aucune API/grant Peergos,
média utilisateur ou persistance distante n’a été utilisée.

## Limites

Cette validation synthétique ne couvre pas les permissions ni le comportement
runtime d’une instance Peergos réelle, les médias utilisateur ou le stockage
à distance.
