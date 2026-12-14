# QA Cycle 99 — lectures texte Media Center bornées

## Constat

`PeergosClient.readFile()` lisait déjà les sidecars `metadata.json` en flux
borné, mais utilisait `Response.text()` pour tout autre fichier. Le scanner ne
fait actuellement appel à cette méthode que pour les métadonnées; comme elle
est exposée par le client et accepte d’autres chemins, cette branche pouvait
néanmoins lire un fichier texte arbitrairement gros en mémoire.

## Changement intégré

- Toutes les lectures de `readFile()` passent maintenant par
  `boundedResponseText()`. Les fichiers texte non JSON et les métadonnées
  utilisent un hard cap de **4 Mio**; `maxBytes` doit être un entier sûr
  positif et ne peut pas augmenter ce plafond.
- Le body est décodé en UTF‑8 strict depuis `Response.body`, avec contrôle des
  octets réellement lus, annulation au dépassement et au plus **8 192 chunks**.
  `Content-Length` sert de précontrôle seulement. Body absent/illisible, UTF‑8
  invalide, fragmentation excessive ou taille dépassée échouent sans fallback
  vers `Response.text()` ou `arrayBuffer()`.
- `metadata.json` conserve son plafond de 4 Mio, sa profondeur JSON maximale
  de 16 et son code d’erreur dédié. Les chemins binaires et la lecture média
  via `fileUrl()` ne changent pas.

## Validation automatisée

- `node --test peergos-mediacenter/tests/phase3.test.cjs` : **202/202 PASS**.
  Les nouveaux cas couvrent le texte VTT UTF‑8 multichunk, le plafond exact,
  le refus du cap +1 avec `Content-Length` absent ou sous-déclaré, l’annulation,
  plus de 8 192 chunks, UTF‑8 invalide, body manquant et l’absence de chemins
  `Response.text()` / `arrayBuffer()` non bornés. Les tests existants de
  `metadata.json` restent verts.
- `python3 tools/run_validation.py` : **6/6 suites PASS**.
- `node --check` sur le client et la suite Phase 3 : PASS.
- `git diff --check` : PASS.

## Audit Preview et limites

La Preview sert des fixtures allowlistées et ne consomme pas
`PeergosClient.readFile()`; aucun changement backend ou DB n’était requis.
Aucun runtime Peergos, grant réel, bucket S3, secret ou média utilisateur n’a
été utilisé. BrowserOS est **BLOQUÉE / NON EXÉCUTÉE** après l’échec HTTP 521
antérieur, sans nouvelle navigation.

Le plafond borne les octets reçus, pas le heap système : les chaînes de chunks,
le décodage et la chaîne finale peuvent temporairement occuper davantage que
4 Mio. Ce contrôle n’impose pas de quota mémoire au navigateur.

## Sources primaires

- [MDN — `Response.text()`](https://developer.mozilla.org/en-US/docs/Web/API/Response/text)
  décrit une consommation du body jusqu’à sa fin.
- [MDN — `Response.body`](https://developer.mozilla.org/en-US/docs/Web/API/Response/body)
  et [ReadableStream `cancel()`](https://developer.mozilla.org/en-US/docs/Web/API/ReadableStream/cancel)
  documentent le flux de réponse et son annulation.
