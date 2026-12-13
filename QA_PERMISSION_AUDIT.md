# QA — permissions Peergos minimales (Cycle 71)

## Résultat

L’audit statique compare les huit `peergos-app.json` aux opérations first-party
repérées sous `assets/js/`. Il confirme que PDF Studio ne modifie pas le PDF
choisi : l’application le lit, effectue les opérations en mémoire et transmet
le résultat à `/save/`, qui ouvre le dialogue de destination Peergos. Seul
`EDIT_CHOSEN_FILE` a été retiré de son manifeste; `READ_CHOSEN_FOLDER` et les
sept autres manifestes sont préservés.

La matrice détaillée, route par route, figure dans
[`PEERGOS_PERMISSION_AUDIT.md`](PEERGOS_PERMISSION_AUDIT.md). Elle distingue :

- `/data/...` et `STORE_APP_DATA` pour l’espace privé de l’application;
- `EDIT_CHOSEN_FILE` pour une modification directe du fichier choisi, vérifiée
  pour Kanban et Wiki seulement;
- `/save/...` comme dialogue de destination, sans droit de modifier la source;
- les grants runtime obtenus par `/folders`; les lectures/écritures
  `/folder/:grantId/...` restent séparées des permissions de manifeste.
  Media Center et Wiki vérifient un grant frais avec `write === true` avant
  d’utiliser leurs flux d’écriture.

La documentation officielle des [Custom Apps Peergos](https://book.peergos.org/features/apps.html)
définit la portée des permissions et des routes. Le contrôle automatisé encode
un petit inventaire explicite de classes de routes et de manifestes; il ne
déduit pas `EDIT_CHOSEN_FILE` d’un simple `PUT`.

## Vérifications

| Commande | Résultat |
|---|---|
| `python3 -m unittest -v tests.preview.test_peergos_permissions` | **8/8 PASS** : manifeste initial, surcharge PDF, STORE_APP_DATA, dérive `/data/`, `/grants/`, `/save/`, grants d’écriture Media Center/Wiki. Les mutations sont appliquées à des copies synthétiques temporaires. |
| `python3 tools/audit_peergos_permissions.py` | **8/8 manifestes PASS**; grants runtime vérifiés séparément. |
| `python3 -m unittest discover -s tests/preview -p 'test_*.py' -v` | **61/61 PASS**, aucun échec ni skip. |
| `node --test --test-name-pattern='PDF Studio minimal read permission' peergos-phase4-tests/phase4.test.cjs` | **1/1 PASS**, assertion de permission PDF et route `/save/`. |
| `node --test peergos-phase4-tests/*.test.cjs` | **157/157 PASS**, aucun échec ni skip. Le test ciblé ci-dessus est inclus dans cet agrégat. |
| `python3 -m py_compile tools/audit_peergos_permissions.py tests/preview/test_peergos_permissions.py` | PASS |
| `git diff --check` | PASS |

## Limites

L’auditeur Python ne lit que les huit manifests et le JavaScript first-party
sous `assets/js/`; il ignore `.env`, les dépendances vendored, les fichiers de
secrets et les services. Son inventaire de marqueurs vérifie les classes
connues (`/data/`, `/save/`, pickers, grants, chemins d’écriture directe et
gardes `write`), mais ne constitue pas un analyseur JavaScript exhaustif des
chemins composés dynamiquement ou des appels indirects. Le résultat doit donc
être revu lorsqu’une nouvelle classe de route, un helper, une permission ou
une API Peergos apparaît.

Les suites sont statiques ou utilisent des copies/mock locaux. Aucune
installation Custom App, boîte de dialogue réelle de permission, instance
Peergos, grant, bucket, média ou secret n’a été consulté. Le comportement de la
version Peergos effectivement déployée et l’apparence de son écran de
permissions restent à valider sur une instance de test autorisée.
