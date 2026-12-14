# QA Cycle 93 — bornes des métadonnées Media Center

## Constat

Le scan lisait chaque fichier `metadata.json` avec `Response.text()`, puis
appelait `JSON.parse()` avant de normaliser les champs. Le plafond de 1 000
pistes du schéma n'empêchait pas un fichier non conforme, très gros ou trop
imbriqué de provoquer une allocation importante. La limite du scanner sur le
nombre de médias ne limitait pas non plus le volume cumulé des sidecars.

## Changements intégrés

- Lecture des sidecars en flux UTF-8 strict, comptée en octets, avec annulation
  au dépassement et précontrôle Content-Length seulement.
- Plafond de 4 Mio par sidecar, profondeur JSON maximale 16 et 8 192 blocs au
  plus. Un sidecar seul trop gros, mal formé ou inaccessible garde le fallback
  existant fondé sur le nom de fichier.
- Budget cumulé adaptatif par scan : 8/8/16/24/32 Mio du profil inconnu au
  profil supérieur à 8 Gio; hard cap de 32 Mio. Le dépassement arrête le scan
  avec un message accessible; le catalogue affiché reste intact et aucun PUT
  partiel n'est envoyé.
- La chaîne `source.id` est maintenant limitée à 255 caractères dans le schéma
  et le validateur de l'ingestion. Les identifiants entiers restent inchangés.

Le sidecar synthétique conforme de 1 000 pistes aux champs maximaux mesurés
fait 2 501 996 octets (environ 2,386 Mio); sa version compacte fait 101 907
octets. Le plafond par fichier de 4 Mio conserve donc le scénario de grande
album prévu par le schéma, avec une marge pour les autres champs bornés.

## Sources et décisions

La [documentation Peergos Custom Apps](https://book.peergos.org/features/apps.html)
décrit le GET des fichiers via un grant et le streaming des fichiers, sans
garantir un Content-Length, une taille maximale ou une validation de
metadata.json. La lecture limitée reste donc côté client.

La propriété [Response.body de MDN](https://developer.mozilla.org/en-US/docs/Web/API/Response/body)
fournit le ReadableStream du corps; [ReadableStream.cancel()](https://developer.mozilla.org/en-US/docs/Web/API/ReadableStream/cancel)
permet d'interrompre la lecture. Le plafond `deviceMemory` est uniquement une
indication grossière de mémoire totale, jamais une mesure de RAM libre.

La forme bornée du champ `source.id` est un ajustement ciblé du contrat
d'ingestion, rendu nécessaire parce que le champ acceptait auparavant une
chaîne non bornée. Schéma et producteur rejettent désormais la même frontière;
aucun bloc de code externe n'a été repris.

## Validation automatisée

- Phase 3 Media Center : 193/193 assertions passent sur `main`.
- `tools/run_validation.py` : 6/6 suites passent.
- Ingestion Phase 5 ciblée : 77/77 tests passent.
- `node --check` sur le client, le scanner et les tests; `git diff --check` :
  PASS.
- Les tests couvrent le sidecar de 1 000 pistes, la limite exacte et +1 octet,
  le Content-Length absent ou sous-estimé, l'annulation, les flux invalides ou
  fragmentés, la profondeur excessive, le budget cumulé, le fallback d'un
  sidecar isolé et la préservation du catalogue sans PUT partiel.

## Limites de vérification

La revue BrowserOS est BLOQUÉE/NON EXÉCUTÉE après HTTP 521 sur `guuu.fr`; aucun
nouvel accès n'a été tenté. Aucun runtime Peergos, grant réel, bucket S3,
secret ou média utilisateur n'a été utilisé. Les budgets du navigateur sont
advisory et ne garantissent pas la mémoire disponible du système.
