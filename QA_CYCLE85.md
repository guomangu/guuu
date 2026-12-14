# Cycle 85 — Plafonds globaux du scan Wiki multi-grants

## Constat

Le scan Wiki partageait déjà ses octets de réponse entre les listings d’un
`refresh()`, mais `scanGrant()` réinitialisait à chaque grant ses limites de
800 dossiers et de 4 000 notes. Plusieurs grants pouvaient ainsi provoquer
plus de requêtes et produire un catalogue plus grand que les plafonds annoncés.

## Changement intégré

Le budget créé pour un scan transporte maintenant les compteurs communs de
dossiers et d’entrées Markdown, en plus du compteur d’octets. `refresh()` passe
ce budget à chaque grant. Un choix de grant et un scan direct créent chacun un
budget neuf. La limite de profondeur, les validations de chemins, le cap par
réponse et le plafond cumulatif d’octets restent en place.

Le 800e dossier peut être lu; si la traversée tente d’ouvrir un 801e, le scan
échoue avant la requête correspondante. Le 4 000e fichier est accepté; une
4 001e note Markdown échoue avant ajout. Les dossiers suivants peuvent encore
être parcourus tant que le plafond de dossiers le permet, afin de distinguer
4 000 notes exactes de notes excédentaires. Le catalogue, les grants et le
contexte du dossier direct ne sont publiés qu’après la réussite du scan entier.

Aucun changement du Service Worker Peergos, du backend ou du schéma de stockage
n’est requis : les routes `/peergos-api/v0/grants/` et `/folder/...` utilisées
ici appartiennent au contrat Peergos. Le plafond est une enveloppe cliente; il
ne constitue pas une preuve de quota côté serveur.

## Validation automatisée

- `node --test peergos-phase4-tests/wiki-markdown.test.cjs` : **32/32**, zéro
  échec, skip ou annulation.
- Deux nouveaux cas couvrent le plafond cumulatif des dossiers (800 lectures,
  aucune requête pour le 801e), les deux grants à 2 000 notes, l’acceptation
  exacte à 4 000, le rejet de la 4 001e et la conservation des grants, du
  catalogue et du contexte précédent.
- Chaque réponse synthétique reste sous **256 Kio**; le cumul des fixtures
  reste sous le budget conservateur de **1 Mio**.
- `node --test peergos-phase4-tests/*.test.cjs` : **208/208**, zéro échec/skip.
- `python3 tools/run_validation.py` : **6/6 suites PASS**, code 0 — P3 135,
  calendrier 23, Phase 4 208 sur 12 fichiers, Preview 61, Phase 5 sûre 27,
  audit permissions 8. Les comptes des suites ne s’additionnent pas.
- `node --check peergos-wiki/assets/js/app.js`, `node --check
  peergos-phase4-tests/wiki-markdown.test.cjs` et `git diff --check` : PASS.

## Revue et limites

BrowserOS **BLOQUÉE / NON EXÉCUTÉE** : l’onglet de revue précédent sur
`https://guuu.fr/` a renvoyé HTTP 521. Aucune nouvelle requête ni aucun autre
site n’a été essayé. Les cas du changement sont validés par tests synthétiques,
pas par une session visuelle Peergos réelle.

Aucun runtime, compte, grant, secret, bucket S3, service, fichier vidéo ou
musique n’a été consulté ou modifié. AnythingLLM n’est pas configuré.

Commits intégrés : frontend `837271a` (merge `138ddb8`), tests `2df3f19`
(merge `dafeb8d`). Sources et arbitrage dans [`BENCHMARKS.md`](BENCHMARKS.md).
