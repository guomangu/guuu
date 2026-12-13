# QA Cycle 52 — Progression Media Center fail-closed et sérialisée

## Risque corrigé

Un échec de lecture de `watch-progress.json` était absorbé et remplacé par une
progression vide. Une sauvegarde complète déclenchée plus tard pouvait alors
écraser le document distant. Les sauvegardes déclenchées par pause, fin,
intervalle ou fermeture pouvaient aussi se chevaucher et arriver dans le
mauvais ordre.

La progression n’est maintenant prête à écrire qu’après un HTTP 404 (document
absent) ou un JSON valide avec `items` objet. Une erreur réseau, un autre statut
HTTP, un JSON illisible ou une forme invalide laisse la lecture disponible,
bloque les PUT, et affiche un avertissement persistant avec Retry. Après une
lecture ratée, Retry relit avant d’autoriser l’écriture. Après un PUT raté, il
relit également le document avant de fusionner le snapshot local et de tenter
une nouvelle sauvegarde; si cette relecture échoue, l’envoi reste bloqué et le
snapshot pending est conservé.

La fusion garde les autres entrées distantes. Pour deux checkpoints incomplets,
la position la plus avancée prévaut, puis le timestamp départage les égalités.
Quand l’un est marqué terminé, le timestamp valide le plus récent prévaut; à
égalité ou timestamp invalide, l’état `completed=true` est conservé. Les
sauvegardes complètes sont limitées à un PUT actif et un seul snapshot pending,
remplacé par le dernier état courant.

## Régressions vérifiées

La suite Phase 3 emploie des mocks déterministes et des réponses différées. Elle
couvre notamment :

- échec réseau, HTTP 503, JSON invalide ou shape invalide au GET initial :
  avertissement/Retry visibles et zéro PUT;
- HTTP 404 : document vide initial puis première sauvegarde valide;
- Retry après lecture ratée : fusion avec un checkpoint distant plus avancé et
  préservation des autres entrées;
- progression terminée pendant la panne, reprise de lecture, et conflits
  `completed` dans les deux sens avec timestamps plus récents, plus anciens,
  égaux ou invalides;
- PUT ambigu/échoué : GET frais avant un second PUT, fusion de nouvelles entrées
  distantes, et aucun second PUT si le GET de retry échoue;
- plusieurs sauvegardes différées : maximum un PUT actif et le snapshot le plus
  récent envoyé ensuite.

## Résultats automatisés

Exécutions effectuées dans le dépôt intégré sur `main` :

| Contrôle | Résultat |
|---|---:|
| `node --test peergos-mediacenter/tests/phase3.test.cjs` | **68/68** résultats : 50 tests de premier niveau + 18 sous-tests; 0 échec/skip |
| `node --test peergos-phase4-tests/*.test.cjs` | **155/155**, 9 fichiers, 0 échec/skip |
| `node --check peergos-mediacenter/assets/js/app.js` | **PASS** |
| `node --check peergos-mediacenter/tests/phase3.test.cjs` | **PASS** |
| `git diff --check` | **PASS** |

Le Phase 4 agrégé inclut `phase4.test.cjs` et ses sous-suites; les comptes
Phase 3 ciblé et Phase 4 agrégé sont des portées distinctes et ne sont pas
additionnés. Le sous-projet utilise des assets statiques et ne définit pas de
commande séparée de build ou lint.

## Revue BrowserOS Neo

Revue **PASSÉE** dans un seul onglet sur le preview local :
`http://127.0.0.1:18892/apps/mediacenter/?cycle52final=1`. Un mock local de
l’API a renvoyé HTTP 503 au premier GET de `watch-progress.json`. Le bandeau
rouge, le texte d’avertissement et le bouton « Réessayer la lecture » étaient
visibles; une capture BrowserOS a été consultée. Le clic Retry a relu un store
synthétique valide et masqué l’avertissement. Les logs montrent deux GET de
progression et zéro PUT de progression. Aucun grant n’a été renvoyé et aucun
média n’a été sélectionné.

La lecture d’un média n’a pas été vérifiée manuellement : aucune fixture média
valide n’était disponible dans le preview et aucun média utilisateur n’a été
utilisé. Les tests automatisés valident les hooks de progression avec des
mocks, pas un runtime Peergos. Aucun secret, `.env`, bucket, grant réel, API
Peergos ni service distant n’a été utilisé.

## Intégration

- `ed79403` — garde fail-closed, Retry, sérialisation des PUT et réconciliation.
- `df432fa` — relecture distante après PUT échoué et merge avant nouvelle écriture.
- `d4afca1` — intégration de la suite Phase 3 et ses tests de régression dans `main`.
