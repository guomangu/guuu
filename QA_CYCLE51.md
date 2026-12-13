# QA Cycle 51 — Écriture fail-closed après erreur de chargement Podcaster

## Risque corrigé

Avant ce cycle, un échec du GET de `/data/audiobooks-state.json` pouvait faire
continuer l’application avec un objet local vide. Les sauvegardes déclenchées
par les événements de lecture pouvaient alors remplacer le document distant et
faire perdre la progression et les signets déjà stockés.

Le Podcaster maintient maintenant la persistance bloquée tant que la lecture de
l’état distant n’a pas réussi. Seuls un HTTP 404 (document absent) ou une
réponse JSON valide dont `items` est un objet autorisent les sauvegardes. Une
erreur réseau, un statut HTTP autre que 404, un JSON illisible ou une structure
invalide garde l’interface de lecture disponible et montre un avertissement
avec une action Réessayer. Les pauses, changements de position, événements de
fin, mises à jour périodiques et signets n’envoient aucun PUT dans cet état.

Réessayer relit l’état distant avant de déverrouiller la persistance. La
réconciliation conserve la progression distante valide si elle est plus
avancée que la lecture locale. Si l’audio a terminé pendant l’indisponibilité,
la progression de cette piste est marquée terminée à la position 0; les autres
livres et signets restent dans le document fusionné. L’initialisation conserve
sa garde de repositionnement audio antérieure.

## Régressions vérifiées

La suite différée `peergos-phase4-tests/phase4.test.cjs` utilise uniquement des
fetch simulés et des données synthétiques. Elle couvre :

- échec réseau, HTTP 503, JSON invalide et structure invalide : lecture encore
  disponible et zéro PUT;
- HTTP 404 : progression vide valide puis première sauvegarde autorisée;
- échec initial suivi d’une nouvelle lecture réussie : aucune écriture avant le
  Retry, puis fusion de l’état distant avant le déverrouillage;
- état distant à 45 secondes et lecture locale à 23 secondes : la position
  distante plus avancée est conservée; une position distante hors durée est
  ignorée;
- fin de lecture pendant la panne : zéro PUT avant Retry, position finale 0
  après Retry, progression et signets des autres livres préservés.

Avant le correctif, la régression de position distante/local reproduisait la
régression : le retry pouvait remplacer la position distante 45 par la position
locale 23. Le correctif choisit la position valide la plus avancée.

## Résultats automatisés

Validations exécutées sur `main` après intégration du code et des tests Cycle 51
(base `5023398`) :

| Contrôle | Résultat |
|---|---:|
| `node --test --test-name-pattern=Podcaster peergos-phase4-tests/phase4.test.cjs` | **10/10 PASS** |
| `node --test peergos-phase4-tests/*.test.cjs` | **155/155 PASS**, 9 fichiers, 0 échec, 0 skip |
| `phase4.test.cjs` dans l’agrégat | **56/56 PASS**, inclus dans 155/155 |
| `node --check peergos-podcaster/assets/js/app.js` | **PASS** |
| `node --check peergos-phase4-tests/phase4.test.cjs` | **PASS** |
| `git diff --check 5023398..HEAD` | **PASS** |

Le test ciblé et les 56 tests de `phase4.test.cjs` sont compris dans l’agrégat;
ces sous-comptes ne sont pas additionnés aux 155 tests. Les neuf fichiers sont
les suites Phase 4 présentes sous `peergos-phase4-tests/*.test.cjs`.

## Revue BrowserOS Neo

Revue **PASSÉE** sur le preview local
`http://127.0.0.1:18890/apps/podcaster/`, dans un seul onglet. Avec l’API
synthétique arrêtée, l’avertissement de progression et le bouton Réessayer
étaient visibles; une nouvelle tentative restait bloquée avec l’API indisponible.
Une API locale synthétique a ensuite renvoyé un document valide `{"items":{}}`.
Le Retry a effacé l’avertissement et affiché « Progression chargée. ». Le
journal du mock a observé le GET d’état et aucun PUT.

Aucun livre audio n’était sélectionné dans cette revue navigateur; la lecture
d’un média n’a donc pas été vérifiée manuellement. Les tests simulés vérifient
que l’erreur de lecture d’état ne désactive pas le parcours de lecture et que
les écritures restent bloquées. Aucun Peergos authentifié, grant, service réel,
secret, bucket ni média utilisateur n’a été utilisé. Le test navigateur ne
prouve pas une sauvegarde dans un stockage Peergos réel.

## Portée et commits

Le changement porte sur l’application Podcaster, sa suite de tests différés et
ce rapport. Il n’ajoute ni endpoint, ni schéma, ni dépendance, ni accès au
stockage réel.

- `1467512` — blocage des sauvegardes après échec de chargement.
- `9cb268c`, `c6497f6`, `fb677f4`, `c1ae2f7` — régressions fail-closed, retry,
  positions et fin hors ligne.
- `034d45c`, `d967213` — réconciliation Retry et conservation de la garde de
  repositionnement initial.
