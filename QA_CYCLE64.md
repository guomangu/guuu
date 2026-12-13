# Cycle 64 — Actions clavier indépendantes dans les cartes média

## Besoin et comportement visé

Chaque carte média propose deux actions : ouvrir les détails et lire le média.
Le comportement précédent plaçait `button.card-play` à l’intérieur d’un
`article` portant `role="button"` et `tabindex="0"`. Son gestionnaire clavier
interceptait `Enter` et `Space` depuis tous les descendants et ouvrait les
détails, ce qui détournait l’action Lire et empêchait l’activation native du
bouton.

Le changement intégré donne à la carte un wrapper non interactif et expose les
actions Détails et Lire comme contrôles frères, correctement nommés. Le clic,
`Enter` et `Space` sur chacun doivent déclencher uniquement l’action de ce
contrôle. Le clic sur l’image/la surface de détail peut continuer d’ouvrir les
détails, mais aucun contrôle ne doit être imbriqué dans un autre contrôle.

## Comparaison conceptuelle

Le [WAI-ARIA APG, Button Pattern](https://www.w3.org/WAI/ARIA/apg/patterns/button/)
décrit `Enter` et `Space` comme moyens d’activer le bouton qui a le focus.
[ARIA in HTML](https://www.w3.org/TR/html-aria/) applique les restrictions de
descendants interactifs aux éléments portant `role="button"`; le
[HTML Living Standard](https://html.spec.whatwg.org/multipage/form-elements.html#the-button-element)
interdit également les descendants interactifs dans le contenu d’un bouton
natif. Ces références inspirent la structure sémantique et le contrat de
clavier; aucun code ni style externe n’est repris.

Score : **I=8, A=10, E=3, S=(I×A)/E≈26,7**.

## Vérifications automatisées

Résultats sur `main` intégré :

| Périmètre | Commande/scénario | Résultat |
|---|---|---|
| Tests ciblés des cartes | `node --test --test-name-pattern='Media Center cards expose independent, keyboard-operable Details and Play controls' peergos-mediacenter/tests/phase3.test.cjs` | PASS, **8/8** |
| Phase 3 Media Center | `node --test peergos-mediacenter/tests/phase3.test.cjs` | PASS, **129/129** |
| Agrégat Phase 4 | `node --test peergos-phase4-tests/*.test.cjs` | PASS, **155/155 sur 9 fichiers**, 0 échec/skip |
| Syntaxe | `node --check` sur `app.js`, `scanner.js` et `phase3.test.cjs` | PASS |
| Diff intégré depuis le checkpoint | `git diff --check 1fb1997..HEAD` | PASS |

Les tests de carte vérifient l’absence de contrôle interactif imbriqué, les
noms accessibles distincts et l’activation exclusive de Détails ou Lire par
clic, `Enter` et `Space`. Ces activations ne provoquent aucun PUT. Les runs
ciblé et P3 ont eu lieu après intégration du frontend dans la branche de tests;
aucun changement de tests n’a suivi le run P3. Le compte ciblé, Phase 3 et
l’agrégat Phase 4 sont des périmètres distincts et ne s’additionnent pas.

## Revue BrowserOS Neo

**PASS — onglet 17 réutilisé**, `http://127.0.0.1:18892/`, avec API mock en
mémoire, read-only pour le run final. Les observations :

- Clic, `Enter` et `Space` sur Détails ouvrent la vue Détails.
- Clic, `Enter` et `Space` sur Lire ouvrent le Lecteur sans ouvrir Détails.
- Les noms accessibles des deux contrôles sont distincts; après ouverture,
  l’en-tête visible de la vue reçoit le focus avec un contour `solid` de 3 px.
- Le mock renvoie 9 GET et 0 PUT pendant le parcours final. Son GET de scan
  racine répond 503; les 3 titres synthétiques préchargés restent visibles.

Pendant la mise en place initiale, le premier mock a reçu un PUT
`catalog.json` déclenché par le scan automatique au démarrage. Ce run a été
arrêté, son état temporaire sur disque purgé, puis le parcours final a été
rejoué avec le mock mémoire read-only. Le compte final ci-dessus est donc
distinct de cet événement de setup. Aucun média utilisateur, grant réel,
service Peergos ou stockage distant n’a été utilisé.

## Limites

Les résultats de navigateur/API synthétiques ne prouvent pas le comportement
d’une instance Peergos authentifiée ni ne testent une écriture réelle.
