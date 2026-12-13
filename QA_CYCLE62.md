# Cycle 62 — Retour clavier des détails

## Besoin audité et comportement intégré

Le Cycle 61 restaure la vue source avec le contrôle `detail-back`. Le Cycle 62
fait passer le bouton et Escape par le chemin commun `returnFromDetails()` : il
agit seulement quand
`state.activeView === 'details'`, puis revient à `state.detailReturnView` si
cette vue est `home` ou `library`, et revient à Home en solution de repli.

Escape hors Détails (Accueil, Bibliothèque ou Lecteur) ne change pas la vue.
`detail-close` garde son retour à Home; le nom accessible « Retour » et le
retour du lecteur Cycle 60 restent inchangés. Le ciblé passe **5/5**, P3
**115/115**, P4 **155/155**; la revue BrowserOS est **PASS**. Les détails et
limites suivent ci-dessous.

## Comparaison conceptuelle

Le Cycle 61 restaure le contexte avec le bouton Détails → Retour. Le Cycle 62
ajoute la parité clavier pour la même transition et protège les autres vues
contre un Escape sans effet.

L’issue [Jellyfin Web #8220](https://github.com/jellyfin/jellyfin-web/issues/8220)
rapporte une perte de page paginée après Details puis lecture. L’auteur a plus
tard indiqué que le problème était corrigé dans Jellyfin 12 et a fermé l’issue.
Jellyfin Web est sous licence
[GPL-2.0](https://github.com/jellyfin/jellyfin-web/blob/master/LICENSE).
L’issue est ici une comparaison conceptuelle seulement; aucun code, style ou
dépendance n’est repris.

Score : **I=6, A=10, E=2, S=(I×A)/E=30**.

## Vérifications automatisées intégrées

| Périmètre | Commande | Résultat |
|---|---|---|
| Test ciblé Escape Details | `node --test --test-name-pattern='Escape returns from Details' peergos-mediacenter/tests/phase3.test.cjs` | PASS, **5/5** |
| Tests Media Center Phase 3 | `node --test peergos-mediacenter/tests/phase3.test.cjs` | PASS, **115/115** |
| Agrégat Phase 4 | `node --test peergos-phase4-tests/*.test.cjs` | PASS, **155/155 sur 9 fichiers**, 0 échec/skip |
| Vérifications de syntaxe | `node --check` sur `app.js`, `scanner.js` et `phase3.test.cjs` | PASS |
| Patch intégré depuis le checkpoint | `git diff --check 5e50d5d..HEAD` | PASS |

Les comptes ciblé, P3 et agrégat P4 sont des périmètres séparés et ne
s’additionnent pas; l’agrégat P4 peut recouvrir des tests ciblés.

## Revue BrowserOS Neo

**PASS — onglet 17 réutilisé**, `http://127.0.0.1:18892/`, avec API mock
locale de 53 éléments (`real_service=false`). Parcours observés :

- Home → Détails → Escape revient à Home.
- Films, page 2 → Détails → Escape conserve catégorie et page :
  `49–52 sur 52 · Page 2 sur 2`.
- Recherche, page 2 → Détails → Escape revient au contexte Home/Recherche avec
  la requête `Cycle62 Fixture` et `49–53 sur 53 · Page 2 sur 2`.
- Escape hors Détails ne change pas Home, Bibliothèque ni Lecteur.

Le snapshot accessible confirme le nom « Retour ».

Statistiques du mock : catalogue GET/PUT `2/0`, progression GET/PUT `1/0`,
grants `3`, dossiers `2`, aucun write. L’API et le preview ont été arrêtés et
le script temporaire supprimé.

## Limites

L’essai utilise des données et une API synthétiques : il ne valide pas les
permissions d’une instance Peergos, sa persistance ni les médias utilisateur.
