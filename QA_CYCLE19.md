# Rapport QA — Cycle 19

## Couverture

- Catalogue lu avec un grant choisi explicitement; annulation, grant absent,
  obsolète ou ambigu, chemins dangereux, 404, JSON invalide et plafonds d’octets
  sont couverts par des mocks. Les requêtes vérifiées sont des `GET` same-origin.
- Dates ISO réelles, doublons, limites d’éléments, titres non interprétés comme
  HTML, anniversaires annuels, épisodes ponctuels et 29 février sont testés.
- Le contrat date accepte les années `0001` à `9998`, refuse `0000` et `9999`,
  et conserve le jour bissextile. La plage finale
  `[9998-12-31, 9999-01-01)` garde l’événement avec son `end` exclusif valide.
- Agenda conserve les événements média séparés de `events` : persistence,
  export ICS et édition privée ne les incluent pas. L’expansion reste limitée à
  la plage visible.
- Le scanner et l’ingester conservent les dates prises en charge et omettent ou
  rejettent les années hors contrat avant conversion. Le schéma déclare les mêmes
  bornes.

Toutes les données de test sont synthétiques. Aucun compte Peergos, grant réel,
bucket ou média utilisateur n’a été utilisé.

## Suites exécutées après intégration du correctif DB

| Suite | Résultat |
| --- | ---: |
| `node --test peergos-calendar-view/tests/media-release-catalog.test.cjs` | 23/23 |
| `node --test peergos-phase4-tests/phase4.test.cjs` | 53/53 |
| `node --test peergos-mediacenter/tests/phase3.test.cjs` | 32/32 |
| `python3 -m unittest discover -s tests/phase5 -p 'test_ingest_media.py'` | 33/33 |

**Total : 141 tests réussis, aucun échec.**

## Revue BrowserOS Neo

`https://guuu.fr/` répond HTTP 200 et affiche la connexion Peergos.
`https://guuu.fr/apps/calendar-view/` retourne une page introuvable (HTTP 404).
Le parcours Agenda est donc bloqué avant authentification; aucun formulaire n’a
été utilisé. L’hôte répond, mais la route de prévisualisation testée n’est pas
disponible.

## Limites restantes

La revue interactive Agenda n’a pas pu être menée à cause de cette route 404.
Les suites automatisées et les contrats de lecture seule passent avec des
fixtures synthétiques.
