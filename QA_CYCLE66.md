# Cycle 66 — État courant annoncé dans la navigation Media Center

## Constat et comportement visé

Dans `peergos-mediacenter/assets/index.html`, la navigation primaire contient
les boutons Accueil, Films, Séries et Musique. `setView()` dans
`peergos-mediacenter/assets/js/app.js` synchronise aujourd’hui la classe
`is-active`, mais n’expose pas le même état par `aria-current`. Les lecteurs
d’écran ne reçoivent donc pas l’information de navigation que l’interface
montre visuellement.

Le cycle doit synchroniser `aria-current="page"` avec le seul bouton qui
correspond à l’écran et à la catégorie actifs : Accueil, Films, Séries ou
Musique. Dans Détails et Lecteur, aucun bouton de navigation primaire ne doit
être marqué courant. La catégorie Reprendre n’a pas d’entrée dans cette
navigation : aucun bouton ne doit donc être courant lorsque cette catégorie est
affichée. Le comportement visuel `is-active`, les changements de vue et les
contrats d’écriture restent inchangés.

Score : **I=6, A=10, E=2, S=(I×A)/E=30**.

## Comparaison conceptuelle

La navigation globale du projet marque déjà son lien d’application courant avec
`aria-current="page"` dans le HTML statique. WAI-ARIA 1.2 définit `aria-current`
comme l’élément courant d’un ensemble lié, recommande de ne signaler qu’un
seul élément courant et précise qu’une valeur absente équivaut à l’état faux.
Cette guidance sert ici de comparaison conceptuelle; aucun code ou exemple
n’est repris.

## Vérifications automatisées

Validations après intégration sur `main` :

| Périmètre | Commande/scénario | Résultat |
|---|---|---|
| État courant ciblé | Test d’état `aria-current` | PASS, 1/1 |
| Phase 3 Media Center | `node --test peergos-mediacenter/tests/phase3.test.cjs` | PASS, 130/130 (68 suites) |
| Agrégat Phase 4 | `node --test peergos-phase4-tests/*.test.cjs` | PASS, 156/156 sur 9 fichiers; 0 échec/skip |
| Syntaxe | `node --check peergos-mediacenter/assets/js/app.js && node --check peergos-mediacenter/tests/phase3.test.cjs` | PASS |
| Diff intégré depuis le checkpoint | `git diff --check 2a125ee..HEAD` | PASS |

Le test ciblé, la Phase 3 complète et l’agrégat Phase 4 sont des comptes
séparés et ne sont pas additionnés. La couverture vérifie un unique
`aria-current="page"` pour Accueil, Films, Séries et Musique; aucun état courant
pour Détails, Lecteur et Reprendre; la classe visuelle `.is-active` inchangée;
et zéro PUT induit par la navigation.

## Revue BrowserOS Neo

PASS dans l’onglet BrowserOS Neo local existant 17 à
`http://127.0.0.1:18892/?theme=light&lang=fr`, avec catalogue, progression et
grants synthétiques en mémoire. L’arbre accessible expose la navigation
Bibliothèque et ses quatre boutons. Home, Films, Séries et Musique exposent
chacun un unique `aria-current="page"` correspondant à `.is-active`. Détails,
Lecteur, retour Lecteur→Détails et Reprendre ont `aria-current`=0 et
`.is-active`=0.

Le mock renvoie volontairement 503 à la lecture du dossier racine afin de
conserver le catalogue préchargé et renvoie 404 synthétique au fichier média.
Le compteur final est **PUT=0 et autres writes=0**. Une première tentative a
seulement échoué à localiser le bouton par le nom `Lire` au lieu du nom
accessible `▶ Lire`; le parcours a été relancé avec le nom exact et a réussi,
sans erreur produit ni écriture. Preview et mock ont ensuite été arrêtés.
Aucun Peergos réel, grant, média, secret ou stockage S3/distant n’a été utilisé.

## Limites

Une UI de prévisualisation et ses mocks ne démontrent pas le comportement dans
une session Peergos authentifiée. La source WAI-ARIA est utilisée comme guidance
normative sur la sémantique de l’attribut; aucune implémentation externe n’est
reprise.
