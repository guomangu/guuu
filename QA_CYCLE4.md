# QA — Cycle 4 : contraste des contrôles et messages

## Portée

Vérification statique des couleurs et règles CSS du thème clair du Media Center. Le test lit les tokens et sélecteurs présents, calcule le contraste WCAG 2.2 et contrôle que les règles et tokens ajoutés restent limités au thème clair. Le thème sombre est vérifié sur ses tokens de fond, texte, texte secondaire et accent.

Le seuil vérifié est de 4,5:1 pour les textes normaux et de 3:1 pour les bordures, fonds et indicateurs visuels nécessaires aux contrôles. Les références sont WCAG 2.2 [SC 1.4.3](https://www.w3.org/WAI/WCAG22/Understanding/contrast-minimum) et [SC 1.4.11](https://www.w3.org/WAI/WCAG22/Understanding/non-text-contrast).

## Résultats dérivés de la CSS

Les rapports ci-dessous sont calculés dans la suite automatisée depuis les couleurs CSS réellement utilisées et les fonds indiqués par les règles du thème clair.

| Élément | Rapport | Seuil | Résultat |
|---|---:|---:|---|
| Libellé du bouton Scanner | 17,96:1 | 4,5:1 | Conforme |
| Bordure Scanner sur surface / survol | 4,77:1 / 3,99:1 | 3:1 | Conforme |
| Navigation inactive | 6,97:1 | 4,5:1 | Conforme |
| Soulignement navigation active | 5,42:1 | 3:1 | Conforme |
| Lien d’action / survol | 6,69:1 / 6,71:1 | 4,5:1 | Conforme |
| Texte secondaire | 6,69:1 | 4,5:1 | Conforme |
| Texte vide, texte muted et eyebrow | 5,75:1 chacun | 4,5:1 | Conforme |
| Placeholder de recherche | 7,43:1 | 4,5:1 | Conforme |
| Raccourci clavier `/` | 6,99:1 | 4,5:1 | Conforme |
| Bordure du raccourci | 4,48:1 | 3:1 | Conforme |
| Message info / succès | 7,87:1 | 4,5:1 | Conforme |
| Bordure info / succès | 4,82:1 | 3:1 | Conforme |
| Message de chargement | 8,13:1 | 4,5:1 | Conforme |
| Bordure de chargement | 4,61:1 | 3:1 | Conforme |
| Message d’erreur | 8,48:1 | 4,5:1 | Conforme |
| Bordure d’erreur | 5,63:1 | 3:1 | Conforme |
| Bordures recherche, boutons calme/verre, filtres, épisodes et tags | 4,77:1 | 3:1 | Conforme |
| Bordure de contrôle d’avatar | 6,70:1 | 3:1 | Conforme |
| Fond des contrôles principaux / survol | 5,21:1 / 6,71:1 | 3:1 | Conforme |

La régression confirme aussi que le bouton Scanner porte la classe contrôlée, que les règles des états utilisent leurs tokens de texte/fond/bordure, et que les sélecteurs utilisant les tokens de palette sont tous préfixés par le thème clair. Le test préserve les valeurs du thème sombre `--bg`, `--text`, `--muted` et `--accent`.

## Exécutions

- `node --test peergos-mediacenter/tests/phase3.test.cjs` — réussi : 17 tests, 0 échec. La sortie inclut les rapports ci-dessus.
- `node --check peergos-mediacenter/tests/phase3.test.cjs` — réussi.
- `git diff --check 8679d2b..HEAD` — réussi, aucune erreur d’espacement.

## Revue exploratoire et limites

- BrowserOS sur l’onglet existant `https://guuu.fr` : **PASSÉE** sur une vue compacte de 632 × 871 px en thème clair. Les captures montrent la navigation, la recherche, les contrôles du bandeau, les liens d’action, les textes vides et la bannière d’erreur. Le parcours Accueil → Films → Séries → Musique → Accueil a réussi; l’arbre expose les noms Accueil, Films, Séries, Musique, « Rechercher un média », « Scanner la bibliothèque média », « Choisir un dossier média » et « Voir les films/séries/la musique ». Les textes vides et le message d’erreur sont visibles dans la capture et l’extraction de page. Les couleurs calculées depuis la page en thème clair confirment notamment 6,99:1 pour la navigation inactive, 17,96:1 pour le libellé Scanner, 5,75:1 pour le texte vide et 8,48:1 pour l’erreur.
- Le bandeau d’erreur est visible, expose `role="status"` et `aria-live="polite"`; l’arbre BrowserOS affiche toutefois un nœud `status` sans son texte, alors que la capture et l’extraction de page montrent le message. L’annonce réelle par un lecteur d’écran reste à vérifier.
- L’API Peergos `/peergos-api/v0/grants/` renvoie 404 dans la prévisualisation. Cette erreur empêche de déclencher en situation réelle les états de succès et de chargement; leurs styles sont couverts par la régression statique. Aucun bouton Scanner ou Choisir un dossier n’a été activé; aucun scan, accès Peergos réel ni écriture n’a été effectué.
