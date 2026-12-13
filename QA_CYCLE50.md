# QA Cycle 50 — Sauvegardes Podcaster sérialisées

## Changement intégré

`peergos-podcaster/assets/js/app.js` maintient au plus un PUT actif vers
`/data/audiobooks-state.json` et un snapshot JSON en attente. Chaque nouvel
appel pendant le PUT remplace le snapshot pending par la progression et les
signets les plus récents; après la réponse, ce document est envoyé. Le message
d’erreur de sauvegarde existant est conservé. Aucun endpoint, schéma, format de
données ou dépendance n’a été ajouté.

La régression de `peergos-phase4-tests/phase4.test.cjs` diffère les PUT : trois
événements `pause` aux positions 11, 22 et 33 doivent produire d’abord un seul
PUT actif, puis un seul suivi contenant la position 33. Au plus une requête est
active à chaque étape et l’état simulé final est 33. Avant le correctif, le
scénario démarrait trois PUT simultanés (`3 !== 1`).

## Résultats automatisés

Commande exécutée sur `main` :

```sh
node --test peergos-phase4-tests/*.test.cjs
```

Le rerun couvre **9 fichiers, 149/149 PASS, zéro échec et zéro skip**.
`phase4.test.cjs` passe **50/50** et est inclus dans ces 149 résultats; les
**4/4 tests Podcaster** sont également inclus. Ces sous-comptes ne s’ajoutent
pas au total agrégé. Les comptes ciblés Cycle 48 (P3 43/43, upload/récupération
52/52, store 11/11, navigation 4/4) restent des preuves distinctes et ne sont
pas sommés avec ce rerun, même lorsque des fichiers de test se recouvrent.

- `node --check peergos-podcaster/assets/js/app.js` : PASS.
- `node --check peergos-phase4-tests/phase4.test.cjs` : PASS.
- `git diff --check` : PASS.

Une archive Git propre à `9e87e5e` a reproduit la baseline Phase 4
**48/49**. L’échec était une attente Clip Studio désormais fausse :
`ffmpeg.readFile(outputName)` n’existe plus depuis que le traitement navigateur
est suspendu fail-closed. Le test a été aligné dans `638634c` sur le contrat
suspendu; il s’agit d’une correction de test uniquement, sans changement au
code de production Clip Studio.

## Revue BrowserOS et limites

BrowserOS Neo a chargé en lecture seule le preview statique local
`http://127.0.0.1:18890/apps/podcaster/`. L’interface est inchangée; la
console affiche zéro erreur et zéro avertissement. L’API mock n’était pas
lancée, aucun grant n’a été demandé et aucune action de persistance n’a été
faite dans le navigateur. Les requêtes GET de sondage vers
`10.8.0.4:8888` et `10.8.0.4:3333` ont expiré.

Aucun Peergos authentifié, grant, média utilisateur, service, bucket, secret ou
`.env` n’a été consulté; aucune musique n’a été lue. La suite prouve la
sérialisation sur fetch simulé, pas l’ordre réel d’écriture ou la durabilité du
stockage Peergos.

## Commits

- `ab62446` — sérialisation/coalescence des sauvegardes Podcaster.
- `fb8b1d4` — test de régression différé.
- `638634c` — alignement du test Clip Studio avec le traitement fail-closed.
- `be07420` et `40e85df` — merges des travaux frontend et tests initiaux.
- `9047d20` — merge final des tests.
