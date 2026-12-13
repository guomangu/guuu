# Cycle 68 — Harmoniser le plafond d’import affiché

## Constat et comportement visé

L’introduction du panneau d’import du Media Center affichait encore un plafond
de 50 % de temps actif. Le contrôleur borne le duty cycle par onglet à 30 % et
la régulation se sert du retard de la boucle JavaScript comme signal indirect.
Ce ratio ne mesure ni le CPU global ni la part disponible, et ne constitue pas
un quota CPU. La correction aligne le texte sur 30 % et explicite ces limites;
aucune logique d’upload, limite CPU native ou limite de conteneur n’est
modifiée.

Score : **I=7, A=10, E=1, S=(I×A)/E=70**.

## Vérifications automatisées

| Périmètre | Commande | Résultat |
|---|---|---|
| Suite upload ciblée, worker_tests | `node --test peergos-phase4-tests/phase4-upload-queue.test.cjs` | **PASS, 23/23**, 0 échec/skip |
| Media Center P3 intégré sur `main` | `node --test peergos-mediacenter/tests/phase3.test.cjs` | **PASS, 130/130**, 0 échec/skip |
| Upload ciblé intégré sur `main` | `node --test peergos-phase4-tests/phase4-upload-queue.test.cjs` | **PASS, 23/23**, 0 échec/skip |
| Phase 4 agrégée intégrée sur `main` | `node --test --test-reporter=spec peergos-phase4-tests/*.test.cjs` | **PASS, 157/157**, 0 échec/skip |
| Syntaxe JS intégrée | `node --check peergos-mediacenter/assets/js/upload-queue.js && node --check peergos-mediacenter/assets/js/app.js && node --check peergos-phase4-tests/phase4-upload-queue.test.cjs` | PASS |
| Diff intégré depuis le checkpoint | `git diff --check 88d46e9..HEAD` | PASS |

La nouvelle régression vérifie que l’introduction indique « au plus 30 % »,
ne contient plus le plafond de 50 %, qualifie le retard de la boucle JavaScript
de signal indirect, et exclut toute promesse de mesure ou de quota CPU global.
La suite upload existante conserve ses cas synthétiques de 1 000 fichiers
séquentiels, de blocs ≤1 Mio et de reprise MKV.

Le test ciblé et P3 sont des suites distinctes. Le 23/23 upload est inclus dans
l’agrégat Phase 4 à 157/157; ces comptes ne s’additionnent pas.

## Revue BrowserOS Neo et limites

**PASS — revue faite par la QA coordinatrice** dans un seul onglet BrowserOS
Neo (onglet p.2) sur l’aperçu statique local `http://127.0.0.1:18892/`.
Le snapshot accessible confirme que l’introduction annonce le 30 %, décrit le
retard de boucle comme un signal indirect, indique qu’il ne s’agit pas d’un
quota CPU et qu’il ne mesure pas le CPU global; aucune garantie de plafond
n’est donnée. L’ancien plafond de 50 % est absent. Aucun clic, grant ou appel
Peergos n’est requis pour ce contrôle de texte.

Le test automatisé lit des fichiers du dépôt; il ne teste pas une session
Peergos réelle. Aucun média utilisateur, stockage distant, secret ni écriture
Peergos n’a été utilisé. L’aperçu statique et les fixtures ne prouvent pas le
plafonnement du CPU de l’hôte ni le comportement runtime d’upload.
