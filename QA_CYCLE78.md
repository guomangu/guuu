# Cycle 78 — bornes mémoire de PDF Studio

## Risque corrigé

Avant ce cycle, `readPdf()` appelait `response.arrayBuffer()` puis créait un
`Uint8Array` avant de vérifier la limite de 200 Mio. Le contrôle ne protégeait
donc pas l’allocation déjà faite. Les `bytes` de chaque PDF restaient ensuite
dans `state.files`, sans plafond cumulé. `state.busy` existait mais n’était
jamais consulté. Enfin, `pdf-lib` charge et traite le document complet en
mémoire.

## Contrat de ressources

`PdfStudioResourceBudget.getBudget(deviceMemory)` fournit le profil, l’indice
`deviceMemoryGiB` et les plafonds par fichier et cumulés. Les valeurs sont des
Mio (MiB) :

| Indice `deviceMemory` | Profil | Plafond par PDF | Plafond des PDF retenus |
|---|---|---:|---:|
| absent, non fini ou ≤ 0 | `unknown` | 16 Mio | 32 Mio |
| (0, 2] Gio | `very-low` | 32 Mio | 64 Mio |
| (2, 4] Gio | `low` | 64 Mio | 128 Mio |
| (4, 8] Gio | `moderate` | 128 Mio | 192 Mio |
| > 8 Gio | `high` | 200 Mio | 200 Mio |

Les profils retournés par `getBudget()` plafonnent le cumul des sources à
200 Mio. `readResponseLimited()` borne à 200 Mio la limite individuelle passée
au lecteur; cela ne signifie pas qu’un objet agrégé arbitraire soit clampé. Le
plafond agrégé couvre la somme des sources retenues dans la liste; il n’est pas
une estimation du pic de travail de `pdf-lib`.

Pour une réponse HTTP réussie, un `Content-Length` présent et décimal est
comparé au budget avant l’ouverture du reader; s’il dépasse le cap, le corps
est annulé si possible. Une valeur absente ou invalide est ignorée et le flux
est borné par le nombre réel d’octets. Chaque chunk est contrôlé avant d’être
retenu; un dépassement annule le reader et échoue. Une réponse sans flux
lisible échoue sans repli vers `arrayBuffer()`. La concaténation alloue un
buffer final exact après la lecture : les chunks et ce buffer coexistent
temporairement, soit jusqu’à environ une copie supplémentaire du PDF en cours,
hors overhead du navigateur et du runtime JavaScript.

`state.busy` sert de verrou d’admission local à l’instance de l’application.
Il protège l’ajout/chargement, la fusion, l’export du PDF actif et les
modifications, y compris leur export imbriqué; chaque action libère le verrou
dans `finally`. Un refus intervient avant `PDFDocument.load()` et avant tout
PUT. Ce verrou ne couvre pas d’autres onglets. Il n’existe pas de bouton
d’annulation ni d’`AbortSignal`; l’annulation mentionnée ici concerne le corps
de réponse en cas de dépassement.

## Sources et limites

| Source primaire | Constat utilisé |
|---|---|
| [MDN — `Navigator.deviceMemory`](https://developer.mozilla.org/en-US/docs/Web/API/Navigator/deviceMemory) | Cette valeur est approximative, grossière et limitée pour la confidentialité. Elle ne représente pas la RAM libre au moment du traitement. Les profils sont donc des indices advisory, pas une détection matérielle. |
| [MDN — streaming du corps Fetch](https://developer.mozilla.org/en-US/docs/Web/API/Fetch_API/Using_Fetch#streaming_the_response_body), [`ReadableStreamDefaultReader.read()`](https://developer.mozilla.org/en-US/docs/Web/API/ReadableStreamDefaultReader/read) et [`cancel()`](https://developer.mozilla.org/en-US/docs/Web/API/ReadableStreamDefaultReader/cancel) | Lire et compter les chunks permet d’appliquer un cap avant de conserver le résultat complet; une réponse trop grande peut interrompre son flux. Le navigateur conserve la maîtrise d’une partie du transport et de ses buffers. |
| [API `PDFDocument.load()` de pdf-lib](https://pdf-lib.js.org/docs/api/classes/pdfdocument#load) | Le traitement local reste fondé sur le chargement du document entier. Le flux d’entrée borné ne rend pas les opérations PDF streaming. |
| [Dépôt officiel Mozilla PDF.js](https://github.com/mozilla/pdf.js) et [sa licence Apache-2.0](https://github.com/mozilla/pdf.js/blob/master/LICENSE) | Comparaison d’un lecteur PDF distinct uniquement; ni remplacement de `pdf-lib`, ni code ou bundle repris. |

Les plafonds d’octets ne garantissent pas une marge de heap ou de mémoire au
niveau OS : le parseur, les pages copiées, les sorties et les allocations
temporaires ont leurs propres coûts. Pendant la concaténation, les chunks et
le buffer final peuvent coexister. La sélection native Peergos et les détails
de transfert que l’application ne contrôle pas restent hors de ces garanties.
Les tests sont synthétiques; aucun compte, grant, PDF utilisateur, runtime
Peergos ni transfert réel n’a été utilisé.

## Validation automatisée

- `GUUU_PDF_RESOURCE_BUDGET_MODULE=/home/gamo/ecotonomica/workspace/.worktrees/guuu/worker_frontend/peergos-pdf-studio/assets/js/resource-budget.js GUUU_PDF_APP_SOURCE=/home/gamo/ecotonomica/workspace/.worktrees/guuu/worker_frontend/peergos-pdf-studio/assets/js/app.js node --test --test-reporter=spec peergos-phase4-tests/pdf-studio-resource-budget.test.cjs` — **7/7 PASS**, zéro échec et zéro skip. Les tests couvrent les profils et plafonds, la lecture/annulation, l’admission cumulative, le verrou en succès/échec et l’absence de PUT après rejet.
- `node --check peergos-phase4-tests/pdf-studio-resource-budget.test.cjs` — PASS.
- `python3 -m unittest -v tests.phase5.test_project_validation_runner` — **7 tests PASS** après intégration du frontend et des tests sur `main`.
- `git diff --check` — PASS après la dernière correction frontend.
- `python3 tools/run_validation.py` — rerun final sur `main` après intégration du code et des tests : code de sortie 0, **6/6 suites PASS** — P3 **135/135**, calendrier **23/23**, Phase 4 **164/164 sur 10 fichiers**, Preview **61/61**, Phase 5 sûre **23/23**, audit CLI **8 manifestes**. Ces comptes agrégés sont distincts des vérifications ciblées ci-dessus; le test PDF est inclus dans la Phase 4.

## Revue UI

**BrowserOS BLOQUÉE / NON EXÉCUTÉE** : le MCP BrowserOS n’était pas exposé à la
session de l’orchestrateur. Condition de reprise : connecter BrowserOS MCP et
redémarrer le client. Aucun autre navigateur n’a été utilisé. Les tests Node
ne prouvent ni le picker natif ni un transfert Peergos authentifié.
