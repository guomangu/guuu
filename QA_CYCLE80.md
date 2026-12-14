# Cycle 80 — budgets adaptatifs du Comic Reader

## Audit et contrat

Avant le cycle, le lecteur acceptait une archive jusqu’à 150 Mio, la chargeait
avec `response.arrayBuffer()` puis vérifiait sa taille. Les limites de pages,
données extraites et ressources d’image étaient fixes. La lecture en mémoire
complète est requise par l’intégration JSZip; elle ne peut donc pas être rendue
streaming de bout en bout par ce changement. L’inspection statique de JSZip
3.10.1 confirme qu’il garde une vue/référence vers le buffer compressé tant que
l’archive reste ouverte. Le budget 2× couvre seulement le pic de concaténation
chunks→buffer; un buffer compressé demeure ensuite résident avec les
métadonnées et les images de la fenêtre.

Le contrat de ressources conserve les caps absolus existants et applique des
plafonds plus prudents selon le seul indice facultatif
`navigator.deviceMemory`. `deviceMemory` est non standard, grossier et
approximatif. Absent, non fini ou `≤ 0`, il sélectionne les caps `unknown`;
`0 < deviceMemory ≤ 2` Gio sélectionne `constrained`, `2 < deviceMemory < 8`
Gio sélectionne `standard`, et `deviceMemory ≥ 8` Gio sélectionne `capable`
(toujours borné par les caps absolus). L’indice séparé
`navigator.hardwareConcurrency` peut être inférieur au matériel réel et ne
change ni profil ni cap mémoire: deux décompressions simultanées sont
autorisées seulement si le profil est `capable` et que six cœurs logiques ou
plus sont annoncés; sinon la limite reste à une. Aucun signal ne décrit la
mémoire libre ou garantit une marge du système. Aucun user-agent n’est lu pour
reconnaître les téléphones, desktops ou téléviseurs.

| Profil | Archive compressée / pic temporaire d’assemblage | Total décompressé estimé/réel | Pages | Image encodée | Pixels/image | Décompressions / ressources résidentes |
|---|---:|---:|---:|---:|---:|---:|
| `unknown` | 16 / 32 Mio | 64 Mio | 256 | 8 Mio | 2 MP | 1 / 1 |
| `constrained` | 32 / 64 Mio | 96 Mio | 500 | 12 Mio | 4 MP | 1 / 2 |
| `standard` | 64 / 128 Mio | 192 Mio | 1 000 | 24 Mio | 8 MP | 1 / 2 |
| `capable` | 150 / 300 Mio | 500 Mio | 2 000 | 48 Mio | 16 MP | 1 ou 2 / 3 |

Les caps absolus restent 150 Mio compressés, 500 Mio décompressés, 2 000 pages,
48 Mio encodés et 16 000 000 pixels par image, deux décompressions simultanées
et trois ressources d’image résidentes. Pour `capable`, la concurrence est
deux seulement si au moins six processeurs logiques sont annoncés; autrement
elle reste une. Les valeurs d’archive du tableau
indiquent respectivement les octets compressés autorisés et leur estimation de
pic à l’assemblage chunks→buffer.

Une réponse d’archive doit exposer `Response.body.getReader()`. Un
`Content-Length` décimal fiable au-dessus du profil peut être rejeté avant
lecture; sinon, chaque chunk réel est compté et le reader est annulé lorsque le
plafond est dépassé. Si le flux lisible manque, l’opération échoue explicitement
sans fallback vers `arrayBuffer()`. Les chunks sont libérés avant que JSZip
analyse le buffer complet. Le buffer compressé reste référencé par JSZip durant
la vie de l’archive ouverte; les allocations internes supplémentaires de
JSZip, le parseur et le décodeur image restent dépendants du navigateur. Les
caps d’application ne sont pas un quota RAM/heap ou OS. Le comportement du
picker et des routes Peergos n’est pas démontré par l’inspection statique.

## Références primaires

| Source | Constat utilisé |
|---|---|
| [MDN — `Navigator.deviceMemory`](https://developer.mozilla.org/en-US/docs/Web/API/Navigator/deviceMemory) | Indice approximatif, limité et non standard; il ne représente pas la mémoire disponible actuelle. |
| [MDN — `Navigator.hardwareConcurrency`](https://developer.mozilla.org/en-US/docs/Web/API/Navigator/hardwareConcurrency) | Le navigateur peut annoncer moins de processeurs logiques que l’appareil n’en possède. |
| [MDN — `Response`](https://developer.mozilla.org/en-US/docs/Web/API/Response) et [Streams API](https://developer.mozilla.org/en-US/docs/Web/API/Streams_API/Using_readable_streams) | Le corps Fetch lisible se consomme par chunks; un header de longueur n’est qu’un précontrôle et le contenu doit être compté réellement. |
| [MDN — annulation de `ReadableStreamDefaultReader`](https://developer.mozilla.org/en-US/docs/Web/API/ReadableStreamDefaultReader/cancel) | Un dépassement de plafond peut annuler la lecture en cours. |

Ces sources décrivent les API, pas les performances d’un appareil donné. Les
tests synthétiques ne démontrent ni la mémoire réelle d’un navigateur ni le
fonctionnement du picker natif Peergos.

## Validation automatisée

Commande ciblée (lancée depuis le worktree tests, avec les modules de `main`) :

```sh
GUUU_COMIC_RESOURCE_BUDGET_MODULE=/home/gamo/ecotonomica/workspace/guuu/peergos-comic-reader/assets/js/resource-budget.js \
GUUU_COMIC_APP_SOURCE=/home/gamo/ecotonomica/workspace/guuu/peergos-comic-reader/assets/js/app.js \
GUUU_COMIC_HTML_SOURCE=/home/gamo/ecotonomica/workspace/guuu/peergos-comic-reader/assets/index.html \
node --test \
  peergos-phase4-tests/comic-reader-resource-budget.test.cjs \
  peergos-phase4-tests/comic-reader-archive-admission.test.cjs \
  peergos-phase4-tests/comic-reader-resources.test.cjs \
  peergos-phase4-tests/comic-reader-image-limits.test.cjs
```

Le ciblé final après intégration du garde-fou double-page passe **35/35** sur
quatre fichiers Comic Reader : archive-admission **4/4**, limites d’image
**11/11**, budget/profils **11/11** et ressources **9/9**. Exécuté depuis le
worktree tests, il lit le code applicatif intégré sur `main` via les overrides
`GUUU_COMIC_APP_SOURCE`, `GUUU_COMIC_RESOURCE_BUDGET_MODULE` et
`GUUU_COMIC_HTML_SOURCE`; les overrides ne sont pas committés. Il couvre les
profils synthétiques, Content-Length/stream/cancel/abort, les plafonds
d’extraction et de fenêtre/concurrence, les régressions d’images ainsi que le
mode double-page en profil inconnu (sélecteur simple, une image/URL active et
explication accessible).

Le rerun `python3 tools/run_validation.py` sur `main` passe **6/6 suites** : P3
**135/135**, calendrier release catalog **23/23**, Phase 4 **181/181**, Preview
**61/61**, Phase 5 sûre **27/27** et audit **8/8**. Les 35 tests ciblés Comic
Reader sont compris dans le compte Phase 4 et ne s’ajoutent pas au total.
`node --check` de l’application et `git diff --check` passent également.

## Revue UI et limites de test

**BrowserOS Neo BLOQUÉE / revue UI NON EXÉCUTÉE** : Neo était déjà ouvert,
mais le MCP BrowserOS n’était pas exposé dans la session QA de l’orchestrateur
et aucune page de preview n’a été identifiée. Le jalon interdit de démarrer un
service ou une preview; aucun navigateur alternatif ni onglet hors sujet n’a
été utilisé. Condition de reprise : connecter BrowserOS MCP au client puis le
redémarrer, avec une preview autorisée et disponible. Aucune validation
matérielle n’est présumée. L’intégration du picker/de l’API Peergos n’a pas été
prouvée par l’audit statique. Aucun appareil réel, TV, service Peergos, grant,
compte, S3 ou média utilisateur n’est utilisé dans ce cycle.
