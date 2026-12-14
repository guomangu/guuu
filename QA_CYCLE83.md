# Cycle 83 — Budget mémoire des notes Wiki

## Portée

`readText()` utilisait `Response.text()`, qui consomme le corps jusqu'à la fin,
puis `openFile()` plaçait toute la chaîne dans l'éditeur. La limite du rendu
Markdown ne bornait pas la lecture ni la taille des écritures. Une note très
volumineuse pouvait donc allouer tout le corps avant de rendre l'interface.

Le contrat actuel impose des limites par profil :

| Profil | Indice `navigator.deviceMemory` | Limite de note |
|---|---:|---:|
| `unknown` | absent/invalide | 1 Mio |
| `constrained` | ≤ 2 Gio | 1 Mio |
| `low` | > 2 et ≤ 4 Gio | 2 Mio |
| `moderate` | > 4 et ≤ 8 Gio | 4 Mio |
| `capable` | > 8 Gio | 8 Mio |

Le plafond absolu est **8 Mio**. L'indice est approximatif, limité selon le
navigateur et décrit la capacité mémoire générale, pas la mémoire libre, le
heap ou la pression instantanée. Le profil `unknown` conserve la limite la plus
prudente. Les plafonds ne sont pas un quota système.

## Changements

- La lecture utilise `Response.body.getReader()` et `TextDecoder` en mode flux,
  avec `fatal: true` : les séquences UTF-8 invalides échouent explicitement au
  lieu d'être remplacées par U+FFFD. L'erreur annule le reader; la note
  courante et l'éditeur ne changent pas. La lecture précontrôle un
  `Content-Length` décimal fiable, puis compte toujours les
  octets réellement reçus; le header ne remplace pas le plafond runtime.
- Au dépassement, l'application annule le flux et refuse la note. Si le stream
  ou le reader n'existe pas, elle échoue fermée. `openFile()` ne remplace la
  note ouverte et l'éditeur qu'après une lecture complète réussie.
- `saveCurrent()` et `saveAs()` vérifient le même budget avant le PUT/POST.
  La taille UTF-8 est calculée par tranches de 16 Kio; le texte n'est ni
  tronqué, ni envoyé si la limite est dépassée.
- Le panneau Wiki indique le profil et la limite. Aucun service, route
  backend, stockage ou dépendance n'a été ajouté.

## Validation automatisée

Le test Wiki `node --test peergos-phase4-tests/wiki-markdown.test.cjs` passe
**20/20**. Il couvre les profils et le plafond absolu, la lecture exacte au
plafond avec un caractère UTF-8 multi-octet réparti sur deux chunks, le
précontrôle `Content-Length`, le comptage réel en son absence ou s'il sous-
estime, l'annulation, l'absence de flux, la préservation de l'éditeur en cas
d'échec et le refus des deux chemins d'écriture avant tout PUT/POST. Un cas
adverse répartit une séquence UTF-8 invalide sur deux chunks et vérifie le
rejet, l'annulation du reader, la conservation de la note active et l'absence
de PUT/POST.

`python3 tools/run_validation.py` passe **6/6 suites**, code 0 : P3 **135/135**,
catalogue calendrier **23/23**, Phase 4 **196/196 sur 12 fichiers**, Preview
**61/61**, Phase 5 sûre **27/27**, audit des permissions **8/8**. Les tests
ciblés Wiki sont compris dans Phase 4 et ne s'y ajoutent pas. `node --check
peergos-wiki/assets/js/app.js` et `git diff --check` passent.

## Revue et limites

BrowserOS est **BLOQUÉE / NON EXÉCUTÉE** : l'unique essai précédent sur
`https://guuu.fr/` a renvoyé HTTP 521 au Cycle 81 et aucune nouvelle requête
n'a été faite. Aucun runtime Peergos, grant, compte, média, service ou accès
S3 n'a été utilisé. L'accès réel à `Response.body.getReader()` dans le contexte
du Service Worker Peergos reste donc à confirmer; le chemin échoue explicitement
si ce stream n'est pas disponible. Les tests synthétiques ne mesurent pas la
mémoire libre ni le coût sur un appareil réel.

## Sources primaires consultées

- [MDN — `Response.text()`](https://developer.mozilla.org/en-US/docs/Web/API/Response/text) : lit le stream jusqu'à sa fin et produit une chaîne.
- [MDN — `Response.body`](https://developer.mozilla.org/en-US/docs/Web/API/Response/body) et [Using readable streams](https://developer.mozilla.org/en-US/docs/Web/API/Streams_API/Using_readable_streams) : lecture progressive via `ReadableStream`.
- [MDN — `TextDecoder.decode()`](https://developer.mozilla.org/en-US/docs/Web/API/TextDecoder/decode) : décodage incrémental avec l'option `stream`.
- [MDN — constructeur `TextDecoder()`](https://developer.mozilla.org/en-US/docs/Web/API/TextDecoder/TextDecoder) : `fatal` vaut `false` par défaut et remplace les séquences invalides; `fatal: true` fait échouer le décodage.
- [MDN — `ReadableStream.cancel()`](https://developer.mozilla.org/en-US/docs/Web/API/ReadableStream/cancel) : annulation lorsque le consommateur n'a plus besoin du corps.
- [MDN — `Navigator.deviceMemory`](https://developer.mozilla.org/en-US/docs/Web/API/Navigator/deviceMemory) : capacité approximative, support limité et valeurs plafonnées pour préserver la vie privée.
