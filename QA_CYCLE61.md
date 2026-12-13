# Cycle 61 — Retour des détails vers la vue source

## Constat audité et comportement cible

L’ouverture des détails doit mémoriser `state.activeView` avant d’entrer dans
la vue Détails. `detail-back` doit ensuite retrouver le contexte de départ :
Accueil pour Accueil/Recherche, ou Bibliothèque avec la catégorie et la page
préservées lorsqu’une carte de la bibliothèque a ouvert les détails.
`detail-close` garde son comportement : revenir à Accueil.

Le scénario série doit conserver l’origine après la navigation Détails série →
épisode → lecteur → Retour lecteur → `detail-back`. L’accès au lecteur depuis
la vue Détails n’est pas une entrée produit disponible indépendamment du flux
épisode. Le retour depuis le lecteur est aussi couvert par Cycle 60.

## Comparaison externe conceptuelle

L’issue [Jellyfin Web #8220](https://github.com/jellyfin/jellyfin-web/issues/8220)
décrit une perte de page de bibliothèque paginée après l’ouverture des détails
d’une vidéo et la lecture : le retour ramenait l’utilisateur à la première page
au lieu de la page précédemment consultée. L’auteur a ultérieurement indiqué
que le problème était corrigé dans Jellyfin 12 et a fermé l’issue.

Jellyfin Web est sous licence
[GPL-2.0](https://github.com/jellyfin/jellyfin-web/blob/master/LICENSE).
L’issue sert uniquement de comparaison de besoin et de comportement; aucun code,
style ou dépendance n’est repris. La correction vise le modèle de navigation et
les vues propres à l’application Peergos.

Score : **I=7, A=10, E=2, S=(I×A)/E=35**.

## Vérifications

| Périmètre | Commande | Résultat |
|---|---|---|
| Test ciblé Details Back | `node --test --test-name-pattern='Details Back restores' peergos-mediacenter/tests/phase3.test.cjs` | PASS, **6/6** |
| Tests Media Center Phase 3 | `node --test peergos-mediacenter/tests/phase3.test.cjs` | PASS, **110/110** |
| Agrégat Phase 4 | `node --test peergos-phase4-tests/*.test.cjs` | PASS, **155/155 sur 9 fichiers**, 0 échec/skip |
| Vérifications de syntaxe | `node --check` sur `app.js`, `scanner.js` et `phase3.test.cjs` | PASS |
| Patch intégré depuis le checkpoint | `git diff --check ce01be2..HEAD` | PASS |

Les comptes ciblé, P3 et agrégat P4 sont des périmètres séparés et ne
s’additionnent pas; l’agrégat P4 peut recouvrir des tests ciblés.

## Revue BrowserOS Neo

**PASS — onglet 17 réutilisé**, `http://127.0.0.1:18892/`, avec API locale
mock de 53 éléments (`real_service=false`). Parcours observés :

- Accueil → Détails → Retour revient à Accueil.
- Films, page 2 → Détails → Retour revient à Films, page 2 :
  `49–52 sur 52 · Page 2 sur 2`.
- Recherche, page 2 → Détails → Retour restaure le contexte Accueil/Recherche,
  la requête `Cycle61 Fixture` et `49–53 sur 53 · Page 2 sur 2`.
- Série → « Episode One » → Retour lecteur → Détails → Retour revient à la
  bibliothèque Séries.
- Le snapshot accessible confirme le nom « Retour » dans Détails et le lecteur.

Statistiques du mock : catalogue GET/PUT `1/0`, progression GET/PUT `1/0`,
grants `2`, dossiers `2`, média `1`, aucun write. Aucun service réel ni donnée
Peergos n’a été utilisé. L’API et les previews ont été arrêtées et le script
temporaire supprimé.

## Limites

Aucune capture visuelle n’est archivée; la revue s’appuie sur les snapshots
textuels et l’état DOM observé. L’API était un mock local de 53 éléments : ces
parcours ne valident pas une session Peergos réelle, les grants réels ni des
médias utilisateur.
