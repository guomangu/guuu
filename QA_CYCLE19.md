# QA — Cycle 19 : catalogue des sorties média dans Agenda

## État provisoire

L’implémentation et sa couverture sont en cours d’intégration. Les tests ajoutés
dans `peergos-calendar-view/tests/media-release-catalog.test.cjs` couvrent la
normalisation des dates, la déduplication, les bornes, le chargement read-only
du grant choisi, les erreurs API et l’isolation avec le calendrier privé.

Validation exécutée à ce stade : les deux assertions statiques d’intégration
Agenda réussissent (persistence/export ICS basés sur `events` et clic média en
lecture seule). Le parseur `media-catalog.mjs` n’est pas encore présent dans ce
worktree; la suite complète est donc en attente de son intégration.

## Revue BrowserOS Neo

`https://guuu.fr/` répond HTTP 200 et affiche le formulaire de connexion Peergos.
La route `https://guuu.fr/apps/calendar-view/` retourne une page introuvable
(HTTP 404). Le parcours Agenda est bloqué avant authentification et n’est pas
déclaré passé. Aucun formulaire ni aucune donnée réelle n’a été touché.

## Résultats finaux

À compléter après fusion sur `main` et exécution des suites pertinentes.
