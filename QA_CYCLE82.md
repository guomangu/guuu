# QA — Cycle 82 : pagination de la bibliothèque Wiki

## Audit et approche

Le scan de notes est borné à 4 000 éléments, mais l’ancienne vue créait un
`<li>`, un bouton et un nœud texte pour chaque résultat simultanément. Le cas
maximal pouvait donc dépasser 12 000 nœuds de liste. La recherche filtrait les
résultats, mais avec un filtre vide tous ces contrôles restaient attachés.

L’application affiche maintenant **50 notes par page**. La recherche demeure
globale; chaque changement de recherche ou de dossier revient à la première
page. Le compteur accessible présente les résultats filtrés et le total, y
compris les cas zéro résultat et une seule page. La navigation utilise un
`nav` nommé, des boutons natifs Précédent/Suivant désactivés aux limites et un
indicateur live « page X sur Y / notes A à B sur N ». Le document ouvert reste
indépendant de la page : la sélection complète du fichier et le texte de
l’éditeur ne sont pas modifiés par la pagination. Le filtre, l’ordre de scan et
les opérations de lecture/sauvegarde restent inchangés.

Le test DOM synthétique de **4 000 notes** confirme au plus 50 entrées et
`#file-list` limité à **151 nœuds**, parent `<ul>` compris. Le nombre inclut
chaque `<li>`, bouton et nœud texte du libellé. Ce plafond local ne mesure pas
la mémoire libre ni le coût réel de chaque navigateur.

## Validations automatisées

| Vérification après intégration dans `main` | Résultat |
|---|---|
| Suite Wiki | **11/11**, zéro échec/skip. Comprend Markdown sûr/XSS, budgets Cycle81 et pagination Cycle82. |
| Pagination Wiki avec 4 000 notes synthétiques | **PASS** : au plus 50 notes visibles, DOM de la liste strictement ≤151 nœuds. |
| Navigation et bornes | **PASS** : première/dernière page, précédent/suivant, actions disabled aux extrêmes, indicateur accessible. |
| Recherche et compte | **PASS** : filtre global depuis la page 80 vers la page 1, compte filtre/total à 4 000/1/0, aucun résultat et une seule page. |
| Note courante | **PASS** : la note ouverte reste courante après changement de page et réapparaît avec son état actif après filtrage. |
| `python3 tools/run_validation.py` | Code 0, **6/6 suites PASS** : P3 135, calendrier 23, Phase 4 187, Preview 61, Phase 5 sûre 27, audit de permissions 8. Comptes distincts; la suite Wiki ciblée est incluse en Phase 4. |
| `node --check peergos-wiki/assets/js/app.js` | PASS. |
| `git diff --check` | PASS. |

Commande ciblée exécutée sur `main` :

```sh
node --test peergos-phase4-tests/wiki-markdown.test.cjs
```

Le test utilise un harness DOM simulé et des fichiers synthétiques; il ne
contacte pas Peergos, n’ouvre pas de grants et n’écrit pas de notes.

## Revue BrowserOS et limites

La revue visuelle n’a pas été répétée durant ce cycle. L’unique onglet de QA
`https://guuu.fr/` a répondu **HTTP 521** au Cycle 81 et la consigne est de ne
pas réessayer cette URL. Aucun autre domaine, onglet utilisateur, login ni
parcours d’écriture n’a été utilisé. **BrowserOS : BLOQUÉE / revue UI NON
EXÉCUTÉE**.

Aucun service, session ou grant Peergos, bucket S3, secret, appareil réel ou
média utilisateur n’a été utilisé. Le test ne valide pas le runtime Peergos,
les performances physiques ni la navigation avec 4 000 notes dans un
navigateur connecté.

## Sources primaires consultées

- [web.dev — How large DOM sizes affect interactivity](https://web.dev/articles/dom-size-and-interactivity) : grands DOM, coût de rendu et interactions.
- [W3C Design System — Pagination](https://design-system.w3.org/components/pagination.html) : motif de navigation paginée structurée.
