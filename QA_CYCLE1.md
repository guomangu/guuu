# QA Cycle 1 — Récurrences iCalendar fidèles

## Portée

Ce rapport couvre la correction de l’expansion des événements récurrents dans Agenda. L’application doit préserver ses vues FullCalendar et son accès Peergos existant. L’import canonise les champs `DTSTART`, `DTEND`, `RRULE`, `RDATE`, `EXDATE` et les définitions `VTIMEZONE` référencées dans les limites existantes; l’export reconstruit un ICS à partir des champs assainis et de la règle validée. La règle récurrente avancée doit rester modifiable sans perte dans le modèle de l’application. ICAL.js 2.2.1 est déjà vendored localement sous MPL-2.0; aucune nouvelle dépendance n’est prévue.

## Comportement visé et garde-fou

L’application doit déléguer l’interprétation des règles RRULE à `ICAL.RecurExpansion`, afin de couvrir les fréquences et parties `BY*`, `COUNT` et `UNTIL`, et de préserver les dates `RDATE` et `EXDATE`. La récurrence doit conserver les objets ICAL et leurs fuseaux horaires pendant l’expansion.

L’API locale auditée accepte `{ component, dtstart }`; elle ne prend pas de bornes de plage en argument et son itérateur commence à `DTSTART`. L’appelant doit donc filtrer la période demandée par la vue et borner explicitement le travail, en particulier pour les séries anciennes ou les règles très denses sans fin.

Le frontend annonce un budget de 20 000 itérations par événement et 100 000 par vue, avec cession de contrôle tous les 200 pas; les sorties sont plafonnées à 5 000 occurrences par événement et 12 000 par vue. Le cap d’itérations facture un lookahead sentinel contrôlé (une tentative au-delà du budget) pour détecter qu’une expansion est tronquée. À la limite, l’Agenda affiche un avertissement visible et ne présente pas l’expansion coupée comme complète. Ces seuils sont couverts par la suite déterministe.

## Cas de régression prévus

- Fréquences fines et parties `BY*`, dont `BYDAY`/`BYSETPOS`.
- Inclusion des `RDATE`, exclusion des `EXDATE`, et règles avec `COUNT` ou `UNTIL`.
- Série commencée en 1990 et période visible éloignée, au-delà des 600 premières occurrences; vérifie l’absence de troncature fixe.
- Exceptions et occurrences avec `TZID` autour d’un changement d’heure.
- Les sept fréquences, règle dense non bornée et cession de contrôle par lots; avertissement visible et arrêt à la limite exacte (dont budget 20 + lookahead contrôlé).
- Vue remplie par 250 événements : annulation après le premier lot de 200, avec suppression du résultat partiel.
- Import/export des champs de récurrence canonisés, conservation de la règle avancée à l’édition, effacement des helpers de récurrence, dates all-day, vues Agenda et contrat API Peergos.

## Résultats locaux

Validation de régression autoritative exécutée après intégration sur `main` (`c203751`). L’implémentation est commitée sous `8beaba8`; les tests de récurrence sous `e794e5d`.

| Commande | Résultat |
| --- | --- |
| `node --test peergos-mediacenter/tests/phase3.test.cjs` | Réussi, 14/14. |
| `node --test peergos-phase4-tests/phase4.test.cjs` | Réussi, 25/25. Couvre les cas listés ci-dessus, avec ICAL.js local. |
| `python3 -B -W error::ResourceWarning -m unittest discover -s tests/phase5 -v` | Réussi, 29/29; aucun warning de ressource. |
| `node --check peergos-calendar-view/assets/js/app.js && node --check peergos-phase4-tests/phase4.test.cjs` | Réussi. |
| `git diff --check 774c523..HEAD` | Réussi. |

Une première exécution de Phase 5 sur une ancienne base du worktree tests a émis le `ResourceWarning` HTTP corrigé dans `c917223`; elle n’est pas retenue. La passe finale de la table ci-dessus traite les warnings ResourceWarning comme erreurs et réussit. Aucun navigateur réel ni instance Peergos n’a été utilisé.

## Limites d’exécution

Aucune instance Peergos réelle, navigation E2E ou CSP servie par Peergos n’est disponible pour ce cycle. Aucune requête réseau ni test d’API Peergos réelle ne doit être considéré comme exécuté. Les tests déterministes locaux peuvent vérifier le calcul ICAL.js et le bornage, mais ne remplacent pas une validation dans un navigateur relié à une instance Peergos. Le formulaire de déplacement refuse explicitement la modification d’un événement importé avec TZID ou une récurrence avancée; il faut l’éditer avec un client ICS puis le réimporter.
