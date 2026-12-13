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

- Tests ciblés, Phase 3 et agrégat Phase 4 : en attente des résultats intégrés.
- Vérifications de syntaxe et `git diff --check` : en attente.
- Revue BrowserOS Neo : en attente.

## Limites en attente

Aucune validation du correctif n’est revendiquée à ce stade. La revue devra
utiliser un aperçu local et des données synthétiques; aucun essai sur Peergos
réel, grant, média utilisateur ou service distant n’est prévu pour ce parcours.
