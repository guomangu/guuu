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

## Vérifications automatisées dans le worktree worker_tests

| Périmètre | Commande | Résultat |
|---|---|---|
| Suite upload ciblée | `node --test peergos-phase4-tests/phase4-upload-queue.test.cjs` | **PASS, 23/23**, 0 échec/skip |
| Syntaxe du test | `node --check peergos-phase4-tests/phase4-upload-queue.test.cjs` | PASS |
| Espaces/diff du fichier de test | `git diff --check -- peergos-phase4-tests/phase4-upload-queue.test.cjs` | PASS |

La nouvelle régression vérifie que l’introduction indique « au plus 30 % »,
ne contient plus le plafond de 50 %, qualifie le retard de la boucle JavaScript
de signal indirect, et exclut toute promesse de mesure ou de quota CPU global.
La suite upload existante conserve ses cas synthétiques de 1 000 fichiers
séquentiels, de blocs ≤1 Mio et de reprise MKV.

Ces comptes proviennent du worktree isolé du worker_tests avant fusion. Les
reruns intégrés de Phase 3 et de l’agrégat Phase 4 sont à consigner séparément
par la QA après fusion.

## Revue BrowserOS Neo et limites

La QA coordinatrice rapporte une revue BrowserOS Neo sur l’aperçu statique
local `http://127.0.0.1:18892/` dans son onglet unique : le texte visible
annonce le 30 % et précise qu’il ne s’agit pas d’un quota ni d’une garantie de
limitation CPU. L’ancien 50 % est absent. Aucun clic, grant ou appel Peergos
n’est requis pour ce contrôle de texte.

Le test automatisé lit des fichiers du dépôt; il ne teste pas une session
Peergos réelle. Aucun média utilisateur, stockage distant, secret ni écriture
Peergos n’a été utilisé. L’aperçu statique et les fixtures ne prouvent pas le
plafonnement du CPU de l’hôte ni le comportement runtime d’upload.
