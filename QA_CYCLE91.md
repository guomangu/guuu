# Cycle 91 — Plafonner le cache privé du Media Center

## Audit

`PeergosClient.readData()` chargeait directement `catalog.json` et
`watch-progress.json` avec `Response.json()`. La limite de 10 000 médias du
scanner bornait le nombre d’entrées produites, mais ne bornait pas le nombre
d’octets reçus, la profondeur JSON ni une réponse malformée provenant du store.
Le mock Preview a déjà son propre plafond fixe de 1 Mio; l’audit n’a trouvé
aucune limite de taille ou garantie de `Content-Length`/streaming pour le store
privé Peergos documentée par l’API officielle.

Priorité estimée : **I=8, A=10, E=3, S=(I×A)/E=26,7**. L’amélioration garde le
cache local au Media Center et refuse les données excessives sans les tronquer.

## Sources comparées

| Source primaire | Constat utilisé | Décision et limite |
|---|---|---|
| [Documentation Peergos — Custom Apps](https://book.peergos.org/features/apps.html) | Le store privé est lu/écrit par les routes GET/PUT `/data/`; la documentation consultée ne promet ni `Content-Length` ni lecture en flux pour ces données. Le streaming documenté concerne les fichiers de grant. | Compter les octets reçus dans le client et échouer fermé si le navigateur n’expose pas un flux lisible; ne pas assimiler le mock Preview au stockage Peergos. |
| [MDN — `Navigator.deviceMemory`](https://developer.mozilla.org/en-US/docs/Web/API/Navigator/deviceMemory) | Valeur approximative, non standard et non disponible dans tous les navigateurs; elle ne mesure pas la RAM libre. | Choisir le profil de budget avec ce hint uniquement, et conserver un plafond absolu explicite. Profil inconnu prudent; aucune garantie mémoire OS. |
| [MDN — `Response.body`](https://developer.mozilla.org/en-US/docs/Web/API/Response/body), [MDN — `ReadableStream.cancel()`](https://developer.mozilla.org/en-US/docs/Web/API/ReadableStream/cancel) | `Response.body` fournit un `ReadableStream` et son annulation abandonne la consommation restante. | Lire par flux, compter les octets réels et annuler au dépassement; Content-Length ne sert que de précontrôle. |

## Modifications intégrées

- `catalog.json` : budgets 8/8/16/24/32 Mio pour profil inconnu/≤2/≤4/≤8/>8 Gio, hard cap 32 Mio.
- `watch-progress.json` : budgets 1/1/2/4/8 Mio selon les mêmes profils.
- Les réponses sont décodées par `TextDecoder` UTF‑8 strict, comptées sur les octets réels et annulées au dépassement. Un `Content-Length` absent, malformé ou sous-déclaré ne peut pas contourner le compteur. Le corps est également annulé pour 404/non-OK.
- Le client refuse un flux absent/non lisible, une réponse trop fragmentée (>8 192 chunks), un JSON trop profond (>64), un schéma incorrect ou plus de 10 000 entrées. Rien n’est appliqué avant le parsing et la validation complète. Une erreur de lecture conserve le catalogue déjà affiché pour les grants encore actifs.
- Avant un PUT, `writeData()` compte la taille UTF‑8 sérialisée et refuse le dépassement sans troncature ni requête réseau. `JSON.stringify()` alloue encore sa chaîne temporaire avant la mesure; le changement évite toutefois la copie UTF‑8 complète et le PUT excessif. Un futur sérialiseur incrémental serait requis pour borner aussi ce pic temporaire.
- Le test de 10 000 objets représentatifs du scanner produit environ 4,24 Mio et passe le budget inconnu de 8 Mio. Le mock Preview reste plafonné à 1 Mio : il n’est pas modifié et ne constitue pas un plafond de l’API Peergos réelle.

## Validation

- `node --test --test-reporter=dot peergos-mediacenter/tests/phase3.test.cjs` : **151/151 résultats PASS**.
- Cas adversariaux : budgets adaptatifs; 10 000 éléments; cap exact, cap+1 avec Content-Length absent/sous-déclaré, précontrôle d’une taille déclarée trop élevée, annulation; 8 193e chunk; flux absent; UTF‑8/JSON/schéma invalide; catalogue conservé; aucun PUT au-dessus du cap.
- `python3 tools/run_validation.py` : **6/6 suites PASS**, code 0.
- `node --check` sur `peergos-client.js`, `app.js`, `phase3.test.cjs` et `git diff --check` : PASS.
- Dépôt principal et quatre worktrees : propres et synchronisés après fusion.

## Revue navigateur et limites

BrowserOS : **BLOQUÉE/NON EXÉCUTÉE**. La visite précédente de `guuu.fr` a
renvoyé HTTP 521; aucune nouvelle navigation ou requête n’a été faite. Les
tests utilisent des flux synthétiques locaux, pas un store Peergos authentifié.
L’API réelle, la disponibilité des flux dans son service worker, les tailles
sur appareils réels et le coût mémoire du parseur JSON natif restent à mesurer.
Le hint `deviceMemory` est seulement approximatif. Aucun runtime, grant, S3,
secret ou média utilisateur n’a été touché.
