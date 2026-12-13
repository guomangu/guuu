# Cycle 59 — Actualisation de la rangée Reprendre

## Constat et résultat

La rangée « Reprendre » restait périmée après `persistProgress`, car sa liste
dérivée n’était pas actualisée avec la progression persistée. De même,
`setView(home)` n’actualisait pas la rangée au retour à l’accueil. Le correctif
fait maintenant refléter les dernières transitions de progression dans cette
vue.

## Comparaison interne

Le Cycle 52 rend la sauvegarde de la progression fiable : chargement fail-closed,
relecture/fusion sûre et écritures sérialisées. Le Cycle 57 invalide les listes
dérivées du Media Center lorsque l’objet/version de `state.progress` change.
Le Cycle 59 vérifie que la rangée « Reprendre » affiche bien l’état actualisé
après sauvegarde et au retour à l’accueil.

Score : **I=7, A=10, E=2, S=(I×A)/E=35**. Comparaison interne uniquement; aucune
dépendance ni implémentation externe n’est retenue.

## Vérifications automatisées intégrées

| Périmètre | Commande ou preuve | Résultat |
|---|---|---|
| Tests ciblés combinés | Vérifications de rafraîchissement reprise | PASS, **7/7** |
| Tests Media Center Phase 3 | `node --test peergos-mediacenter/tests/phase3.test.cjs` | PASS, **97/97** |
| Agrégat Phase 4 | `node --test peergos-phase4-tests/*.test.cjs` | PASS, **155/155** |
| Vérifications de syntaxe | `node --check` sur `app.js`, `scanner.js` et `peergos-mediacenter/tests/phase3.test.cjs` | PASS |
| Vérification du patch intégré | `git diff --check` | PASS |

Les comptes ciblés, P3 et P4 décrivent des périmètres séparés et ne
s’additionnent pas; l’agrégat P4 peut recouvrir des tests ciblés.

## Revue BrowserOS Neo

**PASS — un onglet local unique**, `http://127.0.0.1:18892/`, avec API
synthétique. Après pause de Film A à 42 s, le retour à l’accueil affiche Film A
et Film B dans l’ordre récent. Après la fin de Film A à 120 s, l’accueil retire
A et conserve B.

Les statistiques de l’API mock indiquent `progress_put=2` (une pause et une
fin; aucun PUT lié au rendu), `catalog_put=1`, `folder_get=2` et
`real_service=false`. La capture BrowserOS a dépassé le contexte; aucun visuel
n’est donc archivé ni présenté. La revue est documentée avec les observations
textuelles du parcours. Le preview a été arrêté après la vérification.

## Limites

La revue utilise une API et des données synthétiques; elle ne valide pas la
persistance réelle Peergos. Aucune capture d’écran n’a pu être conservée ou
inspectée, donc le rapport décrit uniquement les états textuels observés.
