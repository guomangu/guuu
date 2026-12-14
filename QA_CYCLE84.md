# Cycle 84 — Bornes des réponses JSON et scans du Wiki

## Portée

Les chemins Wiki `grants()`, `askForGrant()` et `folderListing()` lisaient les
réponses via `Response.json()`, sans limiter le corps lu. Les limites de
profondeur et de nombre d'entrées ne s'appliquaient qu'après le téléchargement
complet d'une liste de dossier. Un dossier contenant beaucoup de sous-dossiers
pouvait donc consommer de la mémoire avant que les caps de scan n'agissent.

## Contrat et changements

Le navigateur expose une sélection de budget immuable, sans données de grants
ni de catalogue :

| Profil | Indice `navigator.deviceMemory` | Par réponse JSON | Cumul des listings d'un scan |
|---|---:|---:|---:|
| `unknown` | absent/invalide | 256 Kio | 1 Mio |
| `constrained` | ≤ 2 Gio | 256 Kio | 1 Mio |
| `low` | > 2 et ≤ 4 Gio | 256 Kio | 2 Mio |
| `moderate` | > 4 et ≤ 8 Gio | 256 Kio | 4 Mio |
| `capable` | > 8 Gio | 256 Kio | 8 Mio |

Plafonds absolus : **256 Kio par réponse** et **8 Mio par scan**. L'indice
`deviceMemory` est approximatif, limité par le navigateur et n'indique ni la
RAM libre ni la pression mémoire instantanée. Ces plafonds sont des budgets
côté client, pas un quota système ni un plafond serveur.

- Les réponses de `/grants/`, `/folders?persist=true` et les listes de dossiers
  sont lues par `body.getReader()` et comptées octet par octet. Chaque listing
  reste sous le cap réponse; les listings parcourus en profondeur partagent un
  même budget de scan et sont récupérés séquentiellement.
- Un `Content-Length` décimal sûr peut refuser une réponse avant lecture, mais
  ne sert que de précontrôle. Le comptage du flux réel reste obligatoire,
  notamment si l'en-tête manque, est invalide ou sous-estime le corps. Le reader
  ou le body est annulé dès qu'un budget est dépassé.
- Sans body lisible/reader, en cas de JSON malformé ou de forme attendue
  invalide, le Wiki échoue fermé avec un message sûr. Le décodage UTF‑8 est
  strict. Aucun appel `Response.json()` non borné ne subsiste sur les trois
  routes ciblées.
- Un scan incomplet ne remplace ni le catalogue courant, ni les grants déjà
  retenus, ni le contexte de dossier direct. Le rafraîchissement valide tous
  les scans avant de publier le nouvel état; une liste partielle n'est pas
  présentée comme complète.

## Validation automatisée

La suite Wiki ciblée passe **30/30**. Elle vérifie les profils, l'acceptation
d'une réponse JSON exactement à 256 Kio, le précontrôle et l'annulation des
réponses trop grandes pour les grants, le sélecteur et les listes, le comptage
runtime avec Content-Length absent/invalide, un dépassement cumulatif sur
plusieurs dossiers, le refus des streams absents, du JSON malformé et des
structures invalides, ainsi que la conservation du catalogue, des grants et
du contexte après échec. Les mocks font échouer `Response.json()` afin de
détecter son utilisation sur les réponses ciblées.

Sur `main`, les suites passent : Phase 4 **206/206 sur 12 fichiers** et
`tools/run_validation.py` **6/6** — P3 **135**, calendrier **23**, Phase 4
**206**, Preview **61**, Phase 5 sûre **27**, audit des permissions **8**.
Ces comptes de suites sont distincts et ne s'additionnent pas; le test Wiki
ciblé est inclus dans Phase 4. `node --check` sur l'application et le fichier
de tests ainsi que `git diff --check` passent.

## Revue et limites

BrowserOS est **BLOQUÉE / NON EXÉCUTÉE**. La tentative précédente sur
`guuu.fr` a renvoyé HTTP 521; aucune requête supplémentaire n'a été envoyée.
Les tests sont des scénarios simulés côté client : aucun runtime Peergos,
grant, secret, accès ou objet S3, média, service ou stockage réel n'a été
touché. Ils ne prouvent pas de plafond de taille côté serveur et ne valident
pas la disponibilité du stream dans le Service Worker Peergos. AnythingLLM
n'est pas configuré.

## Sources primaires

- [MDN — `Response.json()`](https://developer.mozilla.org/en-US/docs/Web/API/Response/json) : consomme le corps avant de produire la valeur JSON.
- [MDN — `Response.body`](https://developer.mozilla.org/en-US/docs/Web/API/Response/body) et [Using readable streams](https://developer.mozilla.org/en-US/docs/Web/API/Streams_API/Using_readable_streams) : accès au corps comme flux et lecture par morceaux.
- [MDN — `ReadableStream.cancel()`](https://developer.mozilla.org/en-US/docs/Web/API/ReadableStream/cancel) : annulation lorsque le consommateur n'a plus besoin du flux.
- [MDN — `Content-Length`](https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Headers/Content-Length) : longueur annoncée par l'en-tête HTTP; elle ne remplace pas le comptage du corps effectivement reçu.

Priorité retenue **I=8, A=10, E=4, S=(I×A)/E=20**. Aucun paquet ni code
externe n'a été ajouté.
