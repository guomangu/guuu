# QA Cycle 48 — Récupération sûre de la file média après rechargement

## Périmètre

Le cycle ajoute une reprise de l'inventaire d'import dans `sessionStorage` pour
le même onglet. Le store contient un manifeste versionné, limité à 1 000 lignes
et 2 Mio; il ne contient ni octets média, ni `File`, ni handle de fichier, ni
identifiant de grant brut. Les fichiers sources doivent être sélectionnés à
nouveau et le grant de destination réautorisé. Un changement, une ambiguïté ou
une erreur de stockage ne doit provoquer aucune écriture de remplacement.

La revue BrowserOS a révélé que certains checkpoints après restauration d'une
file simplement `queued` (offset nul, sans `lastAttempt`) pouvaient perdre
l'empreinte attendue de destination. Le correctif intégré conserve désormais
cette empreinte jusqu'à la revalidation du grant; il ne change pas
l'autorisation, refuse une empreinte différente et garde le démarrage bloqué
avant revalidation. Deux régressions vérifient la file sans tentative et le
premier PUT incertain, avec un second restore, le refus du grant différent et
zéro requête réseau. Correctif backend `026011e`, tests finaux intégrés
`775e9d4`.

La restauration de la file ne déclenche pas d'appel de récupération
supplémentaire : aucune requête de listing/Range, PUT/PATCH ou écriture n'est
émise par le chemin de récupération au chargement. Les appels normaux déjà
effectués par `PeergosClient.init()` et `refreshGrants()` restent inchangés.
Pour les entrées ayant un `lastAttempt` ou un offset durable, le dernier bloc
doit être vérifié avant tout append. Cela inclut la première tentative avec
offset 0. Un listing parent réussi qui ne contient pas le segment signifie que
le chemin imbriqué peut être créé selon le contrat Peergos; un parent annoncé
mais illisible, un état ambigu ou un ancêtre fichier bloque l'écriture. Les
états terminaux `done`, `duplicate` et `rejected` ne bloquent pas les autres
éléments.

## Tests automatisés

Les suites ci-dessous ont passé sur `main` après l'intégration du correctif
d'empreinte :

| Commande | Résultat |
|---|---:|
| `node --test peergos-phase4-tests/phase4-upload-queue.test.cjs peergos-phase4-tests/phase4-upload-session-recovery.test.cjs` | **52/52**, 0 échec (35 tests de premier niveau, sous-tests compris) |
| `node --test --test-reporter=dot peergos-phase4-tests/phase4-upload-session-store.test.cjs` | **11/11**, 0 échec |
| `node --test --test-reporter=dot peergos-phase4-tests/phase4-upload-navigation.test.cjs` | **4/4**, 0 échec |
| `node --test --test-reporter=dot peergos-mediacenter/tests/phase3.test.cjs` | **43/43**, 0 échec |
| `node --check peergos-mediacenter/assets/js/upload-queue.js && node --check peergos-mediacenter/assets/js/app.js && node --check peergos-mediacenter/assets/js/upload-session-store.js && node --check peergos-phase4-tests/phase4-upload-session-recovery.test.cjs` | **PASS** |
| `git diff --check 81390aa..HEAD` | **PASS** |

Les régressions de récupération couvrent notamment un premier PUT incertain à
offset 0, l'interdiction d'envoyer tant que le probe n'a pas établi un état
sûr, les destinations et sources différentes, les plages distantes, les
chemins imbriqués absents ou ambigus, et le cas où un élément devenu doublon
ne bloque pas un élément suivant en attente. Aucun test ne lance un transfert
réel.

## Coût du stockage

BrowserOS Neo a mesuré le véritable `saveItem` sur le preview local avec des
fixtures synthétiques, après cinq échauffements et 30 échantillons par taille.
Pour 100 éléments (47 290 octets), p95/max sont **0,2/0,2 ms**; pour 1 000
éléments (466 484 octets), p95/max sont **0,1/0,7 ms**. Les p50 sont sous la
résolution rapportée (affichés comme 0 ms). Le contrôle historique d'une
sérialisation complète était plus lent : 1 000 éléments/502 Ko à
4,9/8,3/10,9 ms p50/p95/max, et 1,76 Mo près de la borne à
13,5/14,6/19,3 ms. Cette mesure locale n'est pas une garantie de performance
sur chaque navigateur ou appareil; voir `BENCHMARKS.md`.

## Revue BrowserOS Neo

Preview local statique : `http://127.0.0.1:18890/assets/index.html`, un seul
onglet BrowserOS dédié réutilisé. Un manifeste synthétique `video/matroska` à
offset 0 avec `lastAttempt` a été restauré après reload : son état restait à
vérifier. Après resélection exacte, le fichier était associé, sans avertissement
de stockage; Démarrer et Vérifier/Réessayer sont restés désactivés faute de
grant. Après un second reload, la source était à nouveau détachée et l'empreinte
de destination ainsi que `lastAttempt` étaient toujours persistés. Aucun appel
de récupération GET/Range/PUT/PATCH n'a été observé.

Pour ce parcours à fichier unique, `webkitdirectory` a été retiré
temporairement du DOM car le picker BrowserOS sélectionne des fichiers, pas un
dossier; le picker dossier et les chemins relatifs imbriqués ne sont donc pas
validés visuellement. Les tests automatisés couvrent les hiérarchies et les
grants simulés. Aucun grant Peergos authentifié, probe Range ou transfert réel
n'a été exécuté; l'API réelle et l'upload restent non vérifiés.

## Commandes de vérification documentaire

Après l'ajout de ce rapport et de `BENCHMARKS.md`, exécuter dans le worktree
puis après intégration :

```sh
git diff --check
```

Le jalon Cycle48 reste `IN_PROGRESS` jusqu'au checkpoint de l'orchestrateur
principal.
