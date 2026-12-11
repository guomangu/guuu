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
- `git diff --check` — réussi, aucune erreur d’espacement.

## Revue exploratoire et limites

- BrowserOS sur `https://guuu.fr` : **EN ATTENTE** du mini-orchestrateur QA; aucun résultat visuel n’est revendiqué ici.
- L’API Peergos `/peergos-api/v0/grants/` renvoie 404 dans la prévisualisation. Aucun accès Peergos réel, choix de dossier, scan ni écriture n’a été effectué.
