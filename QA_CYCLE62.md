# Cycle 62 — Retour clavier des détails

## Besoin audité et comportement candidat

Le Cycle 61 restaure la vue source avec le contrôle `detail-back`. Le candidat
Cycle 62 donne le même résultat à l’action clavier Escape, en réutilisant un
chemin commun `returnFromDetails()` : il agit seulement quand
`state.activeView === 'details'`, puis revient à `state.detailReturnView` si
cette vue est `home` ou `library`, et revient à Home en solution de repli.

Escape hors Détails (Accueil, Bibliothèque ou Lecteur) ne doit rien changer.
`detail-close` garde son retour à Home; le nom accessible « Retour » et le
retour du lecteur Cycle 60 restent inchangés.

Ce rapport décrit le comportement candidat avant validation intégrée. Les tests
et la revue BrowserOS restent en attente; aucun résultat n’est revendiqué ici.

## Comparaison conceptuelle

Le Cycle 61 restaure le contexte avec le bouton Détails → Retour. Le Cycle 62
vise la parité clavier pour la même transition et protège les autres vues
contre un Escape sans effet.

L’issue [Jellyfin Web #8220](https://github.com/jellyfin/jellyfin-web/issues/8220)
rapporte une perte de page paginée après Details puis lecture. L’auteur a plus
tard indiqué que le problème était corrigé dans Jellyfin 12 et a fermé l’issue.
Jellyfin Web est sous licence
[GPL-2.0](https://github.com/jellyfin/jellyfin-web/blob/master/LICENSE).
L’issue est ici une comparaison conceptuelle seulement; aucun code, style ou
dépendance n’est repris.

Score : **I=6, A=10, E=2, S=(I×A)/E=30**.

## Couverture attendue

- Escape dans Détails revient à Home ou Bibliothèque selon la vue source,
  avec catégorie/page/recherche conservées comme au Cycle 61.
- Escape hors Détails ne change pas la vue (Accueil, Bibliothèque, Lecteur).
- Aucun PUT n’est émis par ces transitions de navigation.
- `detail-close` conserve son comportement vers Home.

## Vérifications

- Tests ciblés, Phase 3 et agrégat Phase 4 : en attente.
- Vérifications de syntaxe et `git diff --check` : en attente.
- Revue BrowserOS Neo : en attente.

## Limites en attente

Aucune validation du correctif n’est revendiquée. Le parcours attendu utilisera
un aperçu local et des données synthétiques; il ne validera ni une session
Peergos réelle ni des médias utilisateur.
