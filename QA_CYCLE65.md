# Cycle 65 — Liens Markdown indépendants des cartes Kanban

## Constat et comportement visé

`renderMarkdown()` produit des liens natifs sûrs (`http:`, `https:` et
`mailto:`) dans la description des cartes. `makeCard()` place cette description
dans un `<article role="button">` qui ouvre l’éditeur au clic et intercepte
`Enter`/`Space`. L’activation d’un lien peut donc ouvrir l’éditeur et son
activation clavier par `Enter` est empêchée.

Le correctif laisse l’article sans `role`, `tabindex` ni handler clavier, et
ajoute une action « Modifier » distincte, nommée et activable par clic,
`Enter` et `Space`. Le clic sur une surface de carte non interactive continue
d’ouvrir l’éditeur; le handler ignore explicitement les cibles contenues dans
`a` ou `button`. Les liens de description restent des ancres natives; leur clic
ou activation par `Enter` ne doit pas être annulé ni ouvrir l’éditeur. `Space`
sur une ancre ne doit pas ouvrir l’éditeur. Un contour de focus opaque utilise
`var(--accent)` pour rester visible sur surface blanche en thème clair. Aucun
parcours de lien ou ouverture du dialogue ne doit envoyer de PUT.

## Comparaison conceptuelle

- [WAI-ARIA APG — Link Pattern](https://www.w3.org/WAI/ARIA/apg/patterns/link/)
  décrit un lien comme une référence interactive et recommande d’utiliser une
  ancre HTML native avec `href`; `Enter` active le lien.
- [WAI-ARIA APG — Button Pattern](https://www.w3.org/WAI/ARIA/apg/patterns/button/)
  distingue l’action du lien et décrit `Enter`/`Space` pour l’activation du
  bouton qui a le focus.
- [ARIA in HTML](https://www.w3.org/TR/html-aria/) précise que les éléments
  avec `role="button"` suivent les restrictions de descendants interactifs
  d’un bouton natif.
- [WHATWG HTML — `button`](https://html.spec.whatwg.org/multipage/form-elements.html#the-button-element)
  interdit les descendants interactifs dans le contenu d’un bouton natif.

Références conceptuelles uniquement; aucun code ni style externe n’est repris.
Score du jalon : **I=9, A=10, E=3, S=(I×A)/E=30**.

## Vérifications automatisées

Validations après intégration sur `main` :

| Périmètre | Commande/scénario | Résultat |
|---|---|---|
| Kanban ciblé | Test indépendant Cycle65 | PASS, 1/1 |
| Agrégat Phase 4 | `node --test peergos-phase4-tests/*.test.cjs` | PASS, 156/156 sur 9 fichiers |
| Syntaxe | `node --check peergos-kanban/assets/js/app.js && node --check peergos-phase4-tests/phase4.test.cjs` | PASS |
| Diff intégré depuis le checkpoint | `git diff --check 0bc14e3..HEAD` | PASS |

Le test ciblé et l’agrégat Phase 4 sont des comptes séparés; ils ne sont pas
additionnés. La couverture confirme l’arbre sémantique et les noms accessibles, les actions
click/Enter/Space de Modifier, le clic sur surface non interactive, l’activation
des liens, le non-effet de Space sur une ancre, le contour visible, l’absence
d’édition involontaire et zéro PUT.

## Revue BrowserOS Neo

PASS dans l’onglet local existant 17, preview
`/apps/kanban/?path=%2Fshare%2Fcycle65.kanban`, avec API mémoire synthétique
en lecture seule. L’arbre montre un article sans `role`/`tabindex`, le bouton
Modifier nommé et trois ancres (HTTP, HTTPS, mailto). Clic et Enter sur Modifier
ouvrent le dialogue; Space l’active nativement avec `page.press(' ')`. Le clic
sur la surface non interactive ouvre aussi l’éditeur. Les clics/keydown
synthétiques cancelables sur les ancres et Space ne sont pas annulés
(`defaultPrevented=false`), n’ouvrent pas l’éditeur et ne naviguent pas.
L’alias BrowserOS `Space` émet `key=''`; le parcours Space a donc utilisé le
caractère espace réel avec `page.press(' ')`, et cet artefact d’alias n’est pas
un défaut produit.

La revue confirme le focus clavier visible : palette claire forcée
temporairement dans le DOM, carte blanche `rgb(255,255,255)`, contour solide de
3 px `rgb(75,97,209)`, `:focus-visible=true`, contraste **5,34:1**. Les tokens
ont ensuite été restaurés. Le mock a compté **GET=1, PUT=0, autres=0**; un seul
onglet local a été utilisé. Serveurs preview/mock arrêtés et état du mock jeté.
Aucun domaine externe n’a été suivi; aucune instance Peergos, grant, média ou
stockage distant n’a été utilisé.

## Limites

Les tests simulés et le preview local ne prouvent pas le comportement dans une
instance Peergos authentifiée. Une revue read-only avait relevé un contour de
focus semi-transparent à contraste faible; Cycle65 le remplace par
`var(--accent)` opaque et BrowserOS mesure 5,34:1 sur fond blanc dans le thème
clair. Aucun lien externe n’a réellement été suivi; les comportements de lien
ont été testés par événements cancelables synthétiques afin de conserver le
mock en lecture seule.
