# QA Cycle 86 — sérialiser les scans Wiki

## Constat et périmètre

Les plafonds du Cycle 85 s’appliquaient à une opération donnée, mais les
actions de scan pouvaient être déclenchées en parallèle dans une même page.
Un clic répété sur Actualiser, ou l’ouverture d’un dossier pendant une
actualisation, pouvait donc créer plusieurs budgets et requêtes indépendants.

Les appels réels `/grants/`, `/folders` et `/folder/...` sont fournis par le
Service Worker Peergos. Le dépôt ne contient pas de route de scan Wiki à
modifier; le serveur Preview est un mock. L’audit backend/DB est resté en
lecture seule et n’a identifié aucun changement serveur ou schéma requis.

## Changement intégré

Un verrou par instance couvre le sélecteur de dossier et son scan, le
rafraîchissement multi-grants et l’indexation d’un dossier direct via `?path=`.
Pendant ce temps, les boutons Ouvrir un dossier, Autoriser l’écriture et
Actualiser sont désactivés; `#status` annonce l’opération et `#file-list`
expose `aria-busy="true"`. Les états désactivés précédents sont restaurés dans
`finally` après succès, annulation du picker ou erreur. Les états du catalogue,
des grants et du contexte de dossier restent mis à jour seulement après un
scan réussi. L’ouverture directe d’une note Markdown n’est pas un scan de
dossier et n’utilise pas ce garde.

Le garde est local à une page. Les onglets indépendants ne partagent pas son
état; il ne constitue pas un quota CPU global du navigateur ou du système.

## Validation automatisée

- `node peergos-phase4-tests/wiki-markdown.test.cjs` : **36/36 PASS**.
- Quatre nouveaux cas avec promesses différées : scan direct `?path=` contre
  refresh/sélection; clics répétés pendant refresh; picker annulé; erreur de
  listing. Les assertions vérifient les trois boutons désactivés, le message
  live, l’absence de requête doublée, puis la libération du garde.
- `python3 tools/run_validation.py` : **6/6 suites PASS**, code global 0
  (Phase 4 inclut les régressions Wiki).
- `node --check peergos-wiki/assets/js/app.js` : PASS.
- `node --check peergos-phase4-tests/wiki-markdown.test.cjs` : PASS.
- `git diff --check 661cf1a..HEAD` : PASS.

## Revue BrowserOS et limites

`python3 tools/browseros_neo.py ensure-running` a confirmé BrowserOS déjà
ouvert, MCP prêt et 25 outils annoncés (6/6 requis). Aucune page n’a été
naviguée ou rechargée : l’essai précédent de `https://guuu.fr/` avait reçu
HTTP 521 et aucune nouvelle requête n’a été envoyée. La revue d’interface est
donc **BLOQUÉE / NON EXÉCUTÉE**.

Aucun service, serveur Peergos, grant, stockage S3, secret ou média utilisateur
n’a été touché. Les tests emploient uniquement des réponses synthétiques; ils
ne prouvent pas le comportement du Service Worker ou un plafond de ressources
au niveau du système.

## Intégration

- Frontend : `16e50a8`, fusion `b5e9e07`.
- Tests : `fb873a3`, fusion `ba7c61a`.
- Rapports : BENCHMARKS, FUNCTIONAL_STATUS et ROADMAP.

Le jalon a modifié six fichiers suivis et aucun nouveau dossier. Le dépôt
principal et les quatre worktrees sont propres et synchronisés après
l’intégration.
