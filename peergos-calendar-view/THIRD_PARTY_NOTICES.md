# Notices de dépendances — Peergos Agenda

Ces fichiers sont embarqués dans `assets/vendor/`; l’application ne charge pas de CDN.

| Composant | Version et source | Licence déclarée | Fichier embarqué / SHA-256 |
|---|---|---|---|
| FullCalendar Standard global bundle | `fullcalendar` 6.1.15, archive npm `https://registry.npmjs.org/fullcalendar/-/fullcalendar-6.1.15.tgz`; intégrité npm `sha512-CFnh1yswjRh9puJVDk8VGwTlyZ6eXxr4qLI7QCA0+bozyAm+BluP1US5mOtgk0gEq23nQxGSNDoBvAraz++saQ==` | MIT | `assets/vendor/fullcalendar.global.min.js` — `673b42b6c0032ca6d414afd7ea73989c9af479e9665765f77612c307f24ae9f3` |
| FullCalendar localisations | `@fullcalendar/core` 6.1.15, archive npm `https://registry.npmjs.org/@fullcalendar/core/-/core-6.1.15.tgz`; intégrité npm `sha512-BuX7o6ALpLb84cMw1FCB9/cSgF4JbVO894cjJZ6kP74jzbUZNjtwffwRdA+Id8rrLjT30d/7TrkW90k4zbXB5Q==` | MIT | `assets/vendor/fullcalendar-locales-all.global.min.js` — `9737a6d16f0509a2de82708d8444271786cc9e9abd0eee088940e89d2397080f` |
| ICAL.js | `ical.js` 2.2.1, archive npm `https://registry.npmjs.org/ical.js/-/ical.js-2.2.1.tgz`; intégrité npm `sha512-yK/UlPbEs316igb/tjRgbFA8ZV75rCsBJp/hWOatpyaPNlgw0dGDmU+FoicOcwX4xXkeXOkYiOmCqNPFpNPkQg==` | MPL-2.0 | `assets/vendor/ical.min.js` — `6643f20634241dc040e02c2f10e3c48cf9bcda4b3180f4321a3d05a3a83dfe52` |

Les textes des licences correspondants sont livrés à côté des bundles : `assets/vendor/FULLCALENDAR-LICENSE.md`, `assets/vendor/FULLCALENDAR-CORE-LICENSE.md` et `assets/vendor/ICALJS-LICENSE.txt`. FullCalendar 6 est épinglé car son bundle global est fourni sous `index.global.min.js`; cette application n'utilise aucun plugin Premium.
