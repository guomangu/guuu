# Rapport QA — Cycle 20 : chapitres M4B

## Résultat

Le jalon est intégré sur `main`. Les chapitres M4B sont extraits au staging sur demande, validés et écrits dans le sidecar consommé par le Podcaster. Le parcours sans chapitres et les sidecars historiques restent couverts. Aucun transcodage n’est effectué par cette fonction.

## Changements Cycle 20 intégrés

- `ba1d776` — ajout du schéma des chapitres de livres audio.
- `b63a87d` — mise à jour du statut fonctionnel/documentation Podcaster.
- `e155834` — validation des métadonnées et positions avant affichage/recherche dans le Podcaster.
- `21f610a` — extraction facultative des chapitres M4B au staging avec ffprobe sous le runner limité.
- `fd4ee4c` — demande explicite du format ffprobe pour lire la durée.
- `323ae93` — tests d’extraction, sidecars et comportement Podcaster.
- `7870b85` — correction du test de navigation : l’avertissement de file est généré par `renderUploadQueue()` dans `app.js`, pas par le HTML statique.

## Suites finales sur `main`

| Suite | Résultat |
| --- | ---: |
| Phase 4 | 55/55 |
| File d’upload | 21/21 |
| Navigation pendant l’upload | 4/4 |
| Phase 3 | 32/32 |
| Phase 5 | 105/105 |

Contrôles statiques : `node --check`, `py_compile`, analyse JSON et `git diff --check` — **PASS**.

## Limites de vérification

- La revue BrowserOS de `https://guuu.fr/apps/podcaster/` est bloquée par une erreur de réponse HTTP. L’hôte répond sur `https://guuu.fr/` et présente l’écran de connexion Peergos. La route Podcaster n’a donc pas été vérifiée dans le navigateur. Aucune authentification ni aucun formulaire n’a été utilisé.
- Un bref essai manuel ffmpeg a été bloqué avant le lancement par la réserve mémoire configurée : environ 1,44 GiB disponibles contre 2 GiB requis. Aucun fichier utilisateur n’a été traité.
- Le test synthétique de la suite passe sous le cgroup limité à 256 MiB. Aucun vrai fichier M4B n’a été testé.
