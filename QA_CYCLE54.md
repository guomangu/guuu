# Cycle 54 — Refus des catalogues issus d’un scan partiel

## Portée et résultat

`walk()` absorbait les erreurs de lecture d’un dossier et traitait les plafonds
de profondeur, de répertoires et d’éléments comme des branches vides. Le scan
pouvait donc renvoyer un résultat partiel que `scanLibrary()` affichait puis
enregistrait comme catalogue complet.

Le Cycle 54 rend l’incomplétude explicite. En cas d’échec de dossier ou de
troncature par un plafond, l’application garde le catalogue affiché et ne
l’envoie pas à `catalog.json`; son état indique que le scan partiel n’a pas
été sauvegardé et suggère de réessayer. Un scan terminé sans média reste un
succès. Le correctif et les tests sont intégrés sur `main` au commit
`4b2b29e` (intégration frontend `d27ae33`; le test de frontière VM a été
ajusté au commit `6596120`). Le score de priorité est
**I=8, A=10, E=4, S=(I×A)/E=20**.

## Vérifications automatisées sur le dépôt intégré

| Périmètre | Commande | Résultat |
|---|---|---|
| Tests ciblés Media Center Phase 3 | `node --test peergos-mediacenter/tests/phase3.test.cjs` | PASS, **86/86** comptés; zéro échec, zéro skip |
| Agrégat Phase 4 | `node --test peergos-phase4-tests/*.test.cjs` | PASS, **155/155** sur 9 fichiers |
| Syntaxe scanner | `node --check peergos-mediacenter/assets/js/scanner.js` | PASS |
| Syntaxe application | `node --check peergos-mediacenter/assets/js/app.js` | PASS |
| Syntaxe test Phase 3 | `node --check peergos-mediacenter/tests/phase3.test.cjs` | PASS |
| Espaces et erreurs de patch | `git diff --check` | PASS |

Les **86/86** sont le seul compte du fichier ciblé. Les **155/155** sont
l’agrégat des neuf fichiers Phase 4; le compte ciblé n’y est pas ajouté une
seconde fois. Une première relance ciblée a révélé une assertion de test
inter-realm incorrecte; elle a été corrigée au commit `6596120`, puis la suite
ciblée et l’agrégat ont été relancés avec succès sur l’état final intégré.

## Revue BrowserOS Neo

**PASS — un onglet BrowserOS Neo**, `http://127.0.0.1:18892/apps/mediacenter/?cycle54=1`.
L’API de test synthétique, limitée à `127.0.0.1:18891`, répond au GET de la
racine avec HTTP 200 et le sous-dossier configuré répond HTTP 503. Le titre
« Catalogue précédent conservé » reste visible; le bandeau annonce « Scan
partiel non sauvegardé… » et conseille de réessayer. Le compteur de PUT vers
`catalog.json` reste à **0** et le stockage synthétique conserve son catalogue
initial. Une capture a été consultée dans la session BrowserOS.

## Limites

Les essais déterministes couvrent l’échec d’un sous-dossier et les plafonds de
profondeur, de répertoires et d’éléments; une bibliothèque vraiment vide reste
un scan complet. Aucune API/DB externe, aucun grant Peergos,
média utilisateur, bucket, secret, fichier `.env` ou service réel n’est dans
le périmètre de ce cycle. Les tests et l’aperçu locaux ne prouvent pas le
comportement d’un stockage Peergos réel.
