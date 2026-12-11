# QA Cycle 3 — Contraste du titre Hero en thème clair

## Portée

Le thème clair est sélectionné par défaut quand aucun paramètre de thème n’est transmis. Le token général de texte est alors sombre, mais le Media Center conserve un Hero sombre et utilise une image de bannière variable. Le titre apparaissait presque noir sur le panneau sombre dans la capture mobile. Les petites métadonnées, le synopsis et le compteur dépendaient également d’un dégradé susceptible de laisser passer une image très claire.

Le correctif ajoute des tokens de texte propres au Hero et une surface sombre fixe derrière son contenu et le compteur. Le contenu média reste visible à côté du panneau. L’idée de palette séparée a été comparée au thème de Jellyfin Web, sous GPL-2.0; aucun code ou style n’a été repris. Le critère de contraste appliqué est WCAG 2.2 SC 1.4.3 : 3:1 minimum pour le grand titre, 4,5:1 pour les petits textes ([W3C](https://www.w3.org/WAI/WCAG22/Understanding/contrast-minimum)).

## Résultats de contraste

La surface CSS rgba(8,10,14,.82), composée sur une image blanche, donne #343639.

| Texte | Couleur | Ratio calculé | Seuil |
|---|---|---:|---:|
| Titre Hero large | #f5f6fa | 11,22:1 | 3:1 |
| Métadonnées | #e0e1e3 | 9,26:1 | 4,5:1 |
| Synopsis | #c5c8cf | 7,24:1 | 4,5:1 |
| Eyebrow | #acb2be | 5,69:1 | 4,5:1 |
| Compteur | #f5f6fa | 11,22:1 | 4,5:1 |

La priorisation du cycle est I=8, A=10, E=1, score S=80. L’effort est estimé à une petite modification de CSS et d’un test de contraste ciblé.

## Vérifications automatisées

- node --test peergos-mediacenter/tests/phase3.test.cjs : 16/16 tests réussis, y compris le calcul du contraste à partir des tokens CSS sur fond blanc.
- node --check peergos-mediacenter/assets/js/*.js : réussi sur main.
- git diff --check c38895a..HEAD : réussi sur main.
- Aucun build ou linter CSS n’est déclaré par le projet.

## Revue BrowserOS

**PASSÉE** — revue réalisée après intégration dans la page existante `https://guuu.fr` (aucun onglet supplémentaire ni accès par IP). Le thème calculé est `light` par défaut, au viewport mobile 569×871. La capture confirme le titre clair sur le panneau sombre. Un fond Hero blanc a ensuite été appliqué temporairement dans le DOM : le titre, les petites métadonnées et le synopsis restent lisibles; le compteur reste sur son chip sombre. Capture visuelle conservée dans la session BrowserOS. Après ce contrôle, la page a été rechargée et le test visuel temporaire retiré.

Les parcours « Films », « Séries », « Musique » et une recherche locale ont été vérifiés dans la même page. Aucun bouton Scanner ou Choisir un dossier n’a été activé.

## Limites d’exécution

La prévisualisation ne fournit pas l’API Peergos : /peergos-api/v0/grants/ répond 404. Aucun scan ni accès réel à des dossiers Peergos n’a été tenté.
