# QA Cycle 12 — Import en masse MKV/MP4

## Parcours BrowserOS et résultat

Le Media Center a été testé sur `https://guuu.fr` avec une `FileList` synthétique
de 100 entrées MKV/MP4 injectée dans le vrai sélecteur de dossier de l’interface.
La file a terminé **100/100** entrées et un seul transfert était actif à la fois.
L’import n’a déclenché aucune conversion. Le test utilisait le stockage temporaire
isolé du preview; il ne constitue pas un transfert vers Peergos.

La navigation globale a parcouru les huit routes. Le parcours **Wiki → Retour →
Comics** a réussi. La capture BrowserOS associée est `6fa3d62a-dc7e-413b-9e4b-cc593e422494`.

À un viewport CSS de **569 × 871**, le document mesurait **554 px** de large.
Deux géométries de boutons relevées pendant le parcours étaient **452 × 44 px**
et **239 × 46 px**. La largeur de **375 px** est **NON VALIDÉE** : BrowserOS
n’expose pas de commande de redimensionnement dans cette session et
`window.resizeTo(375,844)` n’a pas modifié le viewport.

La console affichait zéro erreur lors du contrôle initial. Après le changement
CSS, la console n’a pas pu être vérifiée de nouveau; aucun résultat final de
console n’est donc revendiqué pour cette dernière version.

## Isolation, services et nettoyage

Après l’essai, l’espace temporaire `upload_tests` ne contenait **0 fichier et
0 sous-dossier**. Le paramètre `PREVIEW_UPLOAD_TEST_ENABLED=false` a été
confirmé dans les processus actifs après le test. Les listeners ont été
confirmés sur `10.8.0.4:8888` pour l’interface et `10.8.0.4:3333` pour l’API.

Le mode d’upload testé est un mock de preview explicitement isolé; il ne prouve
ni l’écriture ni le streaming depuis un Peergos réel. Une instance Peergos
écrivable et son grant ne sont pas disponibles, donc le test réel reste
**BLOQUÉ**.

## Suites finales relancées sur main

| Suite ou contrôle | Résultat |
|---|---|
| Upload et navigation | PASS, 15/15 |
| P4 — apps complémentaires | PASS, 36/36 |
| P3 — Media Center | PASS, 26/26 |
| P5 — ingestion média | PASS, 29/29 |
| Preview API, statique et upload | PASS, 43/43 |
| `node --check` | PASS, 31 fichiers JS/CJS |
| `git diff --check` | PASS |

Ces suites automatisées valident les contrats locaux et le mock de preview;
elles ne remplacent pas un test avec une instance Peergos réelle et un grant
inscriptible.

## Exclusions

Aucun MKV du workspace, aucun fichier de `/home/gamo/ecotonomica/workspace/Legelungo`
et aucun fichier de clés S3 n’a été consulté ou utilisé. Ces essais restent
réservés au jalon final avec un runtime et un grant Peergos réels.
