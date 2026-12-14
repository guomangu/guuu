# QA Cycle 112 — Régulation de l’upload en onglet masqué

## Changement

La file d’import personnalisée du Media Center ignore les retards de timer
mesurés lorsqu’un document est masqué avant ou après l’attente. Ces échantillons
ne réduisent pas le duty cycle ni la taille des blocs et ne comptent pas pour la
récupération. Les mesures visibles continuent de piloter la régulation avec les
mêmes limites. L’interface décrit le retard comme la dernière mesure visible et
explique le traitement des timers d’arrière-plan.

Ce correctif traite un faux signal possible : les navigateurs peuvent retarder
les timers des pages en arrière-plan, et l’API Visibility permet d’observer cet
état. Références : [MDN `setTimeout()`](https://developer.mozilla.org/en-US/docs/Web/API/Window/setTimeout)
et [MDN Page Visibility API](https://developer.mozilla.org/en-US/docs/Web/API/Page_Visibility_API).

## Validation automatisée

- Phase 3 : **239/239** tests passent. Quatre nouveaux cas synthétiques
  couvrent les attentes masquées, les transitions de visibilité pendant un
  réveil et l’absence de récupération masquée; les contrôles d’adaptation et de
  récupération visibles restent couverts.
- `python3 -B tools/run_validation.py` : **7/7 suites PASS** sur `main`.
- `node --check` passe sur `upload-queue.js`, `app.js` et `phase3.test.cjs`.
- `git diff --check` passe.

## Revue BrowserOS Neo

**PARTIELLE — PASS** sur `http://127.0.0.1:18889/`, dans l’unique onglet de
prévisualisation local. La copie de l’application était accessible; le texte
d’interface de la file a été lu. Aucun transfert n’a été exécuté. La régulation
en navigateur et le comportement d’un transfert ne sont donc pas validés par
cette revue.

## Audits et limites

- Les audits backend et DB confirment qu’aucune API, règle CSP, migration ou
  modification de schéma n’est nécessaire. Le protocole Peergos existant
  (`PUT`, puis `PATCH` avec `X-Update-Range: append`) et les checkpoints
  `sessionStorage` restent inchangés.
- Aucune instance/runtime Peergos, aucun bucket S3, `.env`, compte, média ou
  transfert utilisateur n’a été utilisé.
- Le ralentissement signalé n’est pas attribué avec certitude à ce code. Le
  changement ne concerne que la file d’import personnalisée du Media Center;
  l’uploader natif intégré à Peergos n’est pas concerné.
