# QA — Cycle 81 : budget DOM de l’aperçu Wiki

## Audit et approche

Le renderer Wiki bornait la source à 100 000 caractères, mais créait un tableau
avec `split()` pour toutes les lignes et attachait ensuite des nœuds par ligne
et par jeton Markdown. Des retours à la ligne répétés pouvaient produire
jusqu’à 100 000 entrées, tandis qu’une seule ligne riche en jetons pouvait
créer un grand sous-arbre. Les sources web.dev et MDN consultées décrivent
l’impact général des grands DOM sur le travail de rendu et de layout; elles ne
prescrivent pas un seuil universel pour ce projet.

`renderPreview()` analyse désormais les lignes incrémentalement, sans tableau
intermédiaire, au plus **2 000 lignes**. Il attache au plus **1 200 nœuds DOM
descendants** par aperçu, en comptant les éléments, les nœuds texte et les
contenus récursifs générés par les jetons Markdown. Deux nœuds du budget sont
réservés à l’avis de troncature accessible (`role=status`). La borne existante
de **100 000 caractères** reste en vigueur. Le renderer expose ses limites et
ses métriques pour les tests.

Ces seuils sont un compromis local qui borne l’aperçu sur des notes
pathologiques; ils ne constituent pas une mesure de RAM libre, un quota du
navigateur/système, ni une garantie de durée maximale. La textarea n’est pas
tronquée : `openFile()` charge toujours le texte complet et `saveCurrent()` /
`saveAs()` transmettent toujours sa valeur intégrale. L’audit backend et celui
du schéma/persistance n’ont trouvé aucun changement nécessaire.

## Validations automatisées

| Vérification après intégration dans `main` | Résultat |
|---|---|
| `node --test peergos-phase4-tests/wiki-markdown.test.cjs` | **7/7**, zéro échec/skip. Inclut HTML brut et charges XSS inertes, liens sûrs, sous-ensemble Markdown, 100 000 retours à la ligne, marqueurs inline répétés, limite réelle des nœuds, avis accessible et corps complet du PUT simulé. |
| `node --test peergos-phase4-tests/*.test.cjs` | **183/183** sur 12 fichiers, zéro échec/skip. Le ciblé Wiki ci-dessus est inclus dans ce compte. |
| `python3 tools/run_validation.py` | Code 0, **6/6 suites PASS** : P3 135, calendrier 23, Phase 4 183, Preview 61, Phase 5 sûre 27, audit de permissions 8. Comptes distincts; les sous-tests ciblés ne s’ajoutent pas au total. |
| `node --check peergos-wiki/assets/js/app.js` | PASS. |
| `git diff --check` | PASS. |

Les suites automatiques utilisent un harness DOM simulé et des réponses de
sauvegarde simulées. Elles valident les plafonds de rendu et l’intégrité du
texte envoyé par la UI, mais ne mesurent pas les performances sur un appareil
physique.

## Revue BrowserOS et limites

Les outils BrowserOS étaient exposés dans ce fil QA. L’inventaire initial n’a
montré aucun onglet de preview guuu; les onglets utilisateur sans rapport sont
restés intacts. Un seul onglet QA dédié a été ouvert sur `https://guuu.fr/`;
il a répondu **HTTP 521 / Error 521**. Le parcours s’arrête ici : aucun
identifiant n’a été saisi, aucune écriture n’a été tentée et aucune seconde
requête n’a été lancée. **BrowserOS : BLOQUÉE / revue UI NON EXÉCUTÉE**.

Aucun service, session ou grant Peergos, bucket S3, secret, appareil réel ou
média utilisateur n’a été utilisé. L’upload/streaming MKV et les essais audio
restent non validés.

## Sources primaires consultées

- [MDN — Critical rendering path](https://developer.mozilla.org/en-US/docs/Web/Performance/Guides/Critical_rendering_path)
- [web.dev — How large DOM sizes affect interactivity](https://web.dev/articles/dom-size-and-interactivity)
