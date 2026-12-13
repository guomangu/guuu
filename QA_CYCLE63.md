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
| Tests ciblés focus | Click/Enter, Retour/Escape depuis Accueil, Bibliothèque page 2 et Recherche page 2; focus visible et contexte conservé; Détails→Lecteur→Détails; Escape hors Détails sans effet; aucun PUT | EN ATTENTE |
| Phase 3 Media Center | `node --test peergos-mediacenter/tests/phase3.test.cjs` | EN ATTENTE |
| Agrégat Phase 4 | `node --test peergos-phase4-tests/*.test.cjs` | EN ATTENTE |
| Vérifications syntaxe | `node --check` sur `app.js`, `scanner.js` et `phase3.test.cjs` | EN ATTENTE |
| Patch intégré depuis le checkpoint | `git diff --check <checkpoint>..HEAD` | EN ATTENTE |

Les comptes ciblés, Phase 3 et agrégat Phase 4 seront rapportés séparément; ils
ne seront pas additionnés si leurs suites se recouvrent.

## Revue BrowserOS Neo

**EN ATTENTE** — un seul onglet de preview local réutilisé avec API mock et
données synthétiques. Le parcours vérifiera l’ouverture des détails par clic et
clavier, les retours Home/Bibliothèque page 2/Recherche page 2, le point de
focus actif, le focus visible et le retour Détails depuis le lecteur. Aucune
API, permission/grant ou persistance Peergos réelle ne sera utilisée.

## Limites

Les tests et le parcours BrowserOS n’ont pas encore été exécutés pour ce cycle.
La revue ne validera pas les permissions ni le comportement runtime d’une
instance Peergos réelle, les médias utilisateur ou le stockage distant.
