# Cycle 67 — État du tri annoncé dans Media Center

## Constat et comportement visé

Dans `peergos-mediacenter/assets/index.html`, les boutons natifs Récents et
Titre sont regroupés sous « Trier les médias ». Le tri courant est déjà reflété
visuellement par `.is-active`, et l’état initial est `state.sort = 'recent'`,
mais aucun bouton n’expose sa sélection via `aria-pressed`.

Le cycle doit annoncer le tri initial par Récents `aria-pressed="true"` et
Titre `aria-pressed="false"`. Après un clic sur l’autre bouton, les valeurs
basculent pour que le bouton activé seul ait `aria-pressed="true"`; cette
synchronisation doit rester cohérente au chargement comme après chaque
activation. Les deux libellés restent constants, les boutons HTML natifs
conservent leurs activations clavier Entrée/Espace, le comportement visuel
`.is-active` reste en place et l’ordre de résultats pour chaque tri reste celui
du comportement existant. Le tri ne provoque aucun PUT.

Score : **I=7, A=10, E=2, S=(I×A)/E=35**.

## Comparaison conceptuelle

WAI-ARIA APG Button Pattern décrit le bouton toggle comme un contrôle à deux
états annoncé via `aria-pressed`; le libellé d’un toggle reste constant au
changement d’état. Les boutons natifs activés par Entrée/Espace sont conservés.
Cette guidance est une comparaison conceptuelle seulement; aucun exemple ni
code n’est repris.

## Vérifications automatisées

Résultats intégrés sur `main` :

| Périmètre | Commande/scénario | Résultat |
|---|---|---|
| État du tri ciblé | `Media Center caches derived category and resume lists until their source identity or sort changes` | PASS, 1/1 |
| Phase 3 Media Center | `node --test peergos-mediacenter/tests/phase3.test.cjs` | PASS, 130/130; 0 échec/skip |
| Agrégat Phase 4 | `node --test --test-reporter=spec peergos-phase4-tests/*.test.cjs` | PASS, 156/156 sur 9 fichiers; 0 échec/skip |
| Syntaxe | `node --check peergos-mediacenter/assets/js/app.js && node --check peergos-mediacenter/tests/phase3.test.cjs` | PASS |
| Diff intégré depuis le checkpoint | `git diff --check 60843aa..HEAD` | PASS |

La couverture confirme Récents vrai/Titre faux au premier affichage; les valeurs
inversées après clic, Entrée et Espace; exactement un bouton vrai après chaque
activation; les libellés constants, `.is-active` aligné, les activations de
boutons natifs et l’ordre actuel pour chaque tri; et zéro PUT. Le test ciblé,
la Phase 3 complète et l’agrégat Phase 4 sont des comptes séparés, non
additionnés.

## Revue BrowserOS Neo

PASS dans l’onglet local existant 17, preview
`http://127.0.0.1:18892/?theme=light&lang=fr`, avec catalogue synthétique et
API mémoire read-only. Le groupe accessible « Trier les médias » expose les
deux boutons natifs `type=button`. Au premier affichage Récents est actif et
`aria-pressed=true`, Titre est inactif et `aria-pressed=false`. La suite
observée est : clic Titre → tri alpha `alpha, middle, zulu`; Entrée Récents →
tri récent `zulu, middle, alpha`; Espace Titre → `alpha, middle, zulu`; Espace
Récents revient au tri `recent`; Entrée Titre revient au tri `title`. À chaque
étape exactement un bouton porte `aria-pressed=true` et il correspond à
`.is-active`; les libellés restent constants et l’ordre attendu correspond au
tri sélectionné.

Le mock renvoie 503 synthétique au scan racine afin de garder le catalogue de
test. Il compte **PUT=0 et autres writes=0**. Un seul onglet a été utilisé; le
preview/mock ont été arrêtés. Aucun Peergos réel, grant, média utilisateur,
secret ou stockage S3/distant n’a été utilisé.

## Limites

Un mock local ne démontre pas le comportement dans une session Peergos
authentifiée. La source WAI-ARIA APG est utilisée pour la sémantique du toggle
seulement; aucun code ni exemple externe n’est repris.
