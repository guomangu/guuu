# Cycle d’amélioration — audit de l’Agenda

## Audit interne

L’application Agenda protège bien ses flux d’import/export ICS (échappement des champs et validation des règles), embarque ses dépendances et possède une suite de tests locale. Son expansion récurrente actuelle réimplémente seulement une partie de RFC 5545 : elle accepte `SECONDLY`, `MINUTELY` et `HOURLY` sans afficher toutes leurs occurrences, n’applique pas les règles `BY*`, ignore les dates `RDATE`/`EXDATE`, et s’arrête après 600 occurrences. Le parseur ICAL.js intégré sait déjà représenter et itérer ces règles sans nouvelle dépendance.

## Sources comparées

| Source | Licence / conditions examinées | Idée retenue |
|---|---|---|
| [Peergos example-apps](https://github.com/Peergos/example-apps) | Dépôt public de référence pour les apps Peergos; aucune implémentation reprise. | Garder une app locale, son manifeste et ses accès explicitement limités au contrat Peergos. |
| [Jellyfin Web](https://github.com/jellyfin/jellyfin-web) | GPL-2.0; aucun code ni bundle repris. | Référence de comparaison pour une interface média auto-hébergée, sans pertinence suffisante pour copier une fonction dans l’Agenda. |
| [RFC 5545, §3.3.10](https://datatracker.ietf.org/doc/html/rfc5545#section-3.3.10) | Standard IETF; définit sept fréquences et les parties de règle `BY*`, `COUNT` et `UNTIL`. | Une occurrence doit être calculée selon la règle iCalendar complète, pas en ajoutant simplement un intervalle de date. |
| [Guide d’usage ICAL.js : expansion](https://github.com/kewisch/ical.js/wiki/Common-Use-Cases#expanding-recurring-events) | Documentation de la dépendance existante; le bundle local est ICAL.js 2.2.1 sous MPL-2.0. | `RecurExpansion` rassemble RRULE, RDATE et EXDATE; une expansion large doit rester bornée par la plage d’affichage et une limite de travail. |
| [icalendar-recurrence](https://github.com/icalendar/icalendar-recurrence) | MIT; consulté pour son API de recherche d’occurrences dans une plage, sans reprise de code. | L’expansion bornée à une fenêtre est un modèle plus sûr pour les vues calendrier. |

## Priorisation

| Amélioration | I | A | E | S = I×A/E | Décision |
|---|---:|---:|---:|---:|---|
| Corriger la fidélité des récurrences ICS de l’Agenda avec ICAL.js déjà embarqué, tests couvrant fenêtres longues et exceptions | 9 | 10 | 3 | 30 | Jalon suivant |
| Ajouter une validation complète du schéma Draft 2020-12 au pipeline de vérification | 4 | 8 | 2 | 16 | À reconsidérer après l’audit; ne justifie pas une dépendance runtime |

Les scores sont des estimations relatives de l’équipe, sur 10. Les sources servent à comparer les comportements et les pratiques; aucun code externe n’est copié. Le benchmark reste statique : aucune instance Peergos ni déploiement Jellyfin n’est disponible dans cet environnement.

## Cycle 3 — Contraste du titre Hero en thème clair

### Audit interne

Sans paramètre de thème, le Media Center sélectionne le thème clair. Son token de texte général devient presque noir, tandis que le Hero garde une surface sombre et peut afficher une jaquette de luminosité inconnue. Le titre héritait donc d’une couleur inadaptée au Hero; sur une capture mobile, il était à peine lisible. Les métadonnées et le compteur reposaient aussi sur des dégradés variables selon l’image et le breakpoint.

### Comparaison et sources

| Source | Licence / conditions examinées | Idée retenue |
|---|---|---|
| [Jellyfin Web, palette du thème](https://github.com/jellyfin/jellyfin-web/blob/master/src/themes/_base/_theme.scss) | GPL-2.0; comparaison de l’organisation des tokens uniquement; aucun code ni style repris. | Séparer la couleur de texte de la palette des surfaces et du fond média. Pour le Media Center, donner au contenu du Hero une surface de contraste stable, indépendamment de l’image et du thème clair. |
| [WCAG 2.2, SC 1.4.3 Contraste minimum](https://www.w3.org/WAI/WCAG22/Understanding/contrast-minimum) | Recommandation normative W3C; aucune implémentation reprise. | Viser au moins 3:1 pour le titre large et 4,5:1 pour les petites métadonnées et le texte de synopsis. Vérifier la composition sur une image blanche, cas lumineux maximal. |

### Priorisation

| Amélioration | I | A | E | S = I×A/E | Décision |
|---|---:|---:|---:|---:|---|
| Fixer la couleur du titre et fournir un panneau de contraste constant pour le texte et le compteur du Hero, avec calcul sur une image blanche | 8 | 10 | 1 | 80 | Retenue |

La solution définit une petite palette de texte pour le Hero et une surface sombre à opacité fixe de 82 % derrière le contenu et le compteur. Elle garde le visuel média hors de ces surfaces, y compris au breakpoint mobile. Le calcul automatisé utilise les couleurs définies par la CSS, compose la surface sur du blanc, puis vérifie les seuils WCAG. Aucun code Jellyfin n’a été repris.
