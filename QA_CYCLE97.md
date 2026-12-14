# QA Cycle 97 — progression privée et sélecteur Comic Reader bornés

## Constat

Le Comic Reader appelait `Response.json()` pour lire `comics-progress.json` et
le picker CBZ/ZIP. Les bodies étaient entièrement lus et parsés avant tout
contrôle de taille. Le store privé est propre à l’application; le contrat
Peergos documenté ne garantit pas de taille maximale des réponses.

## Changements intégrés

- Progression et picker sont consommés comme flux d’octets, puis décodés en
  UTF‑8 strict et parsés uniquement après validation des bornes. Le budget est
  de **1 Mio par réponse**, avec au plus **8 192 chunks**. Un body absent,
  illisible, malformé ou trop grand échoue fermé. Le `Content-Length` décimal
  est un précontrôle seulement; le nombre réel d’octets reste autoritaire et
  le flux est annulé au dépassement.
- Le JSON de progression est limité à la profondeur **16**, **150 000 tokens**
  structurels et **10 000 archives**. Chaque chemin doit être absolu, sans
  traversal ni segment caché, se terminer en `.cbz`/`.zip` et faire au plus
  **2 048 unités UTF‑16**. Chaque record contient seulement `page` (0–1 999)
  et `updatedAt` entier sûr positif ou nul.
- Le picker est limité à **10 000 chemins** et à une profondeur JSON de **4**;
  tous ses éléments sont validés avant qu’une archive soit chargée. Les chemins
  dangereux, extensions inattendues et tableaux excessifs sont rejetés en
  entier.
- Un `404` du store privé signifie qu’il n’existe pas encore et autorise la
  première sauvegarde. Toute autre lecture invalide conserve le comportement
  fail-closed : le livre peut s’ouvrir à la page 1 avec un avertissement, mais
  aucun PUT ne remplace la progression. La sérialisation des PUT est mesurée en
  UTF‑8 et un dépassement de **1 Mio** est refusé avant le réseau, sans
  troncature.

## Audit Preview et base de données

- La Preview autorise le store `comics-progress.json`, refuse les fichiers de
  plus de **1 Mio** et effectue les PUT par remplacement atomique. Son picker
  CBZ/ZIP renvoie `[]`; aucun fichier utilisateur n’est exposé par cette
  route.
- La progression est persistée dans les données privées Peergos, sans table ni
  migration SQL. Aucun changement backend ou DB n’était justifié. Le plafond
  Preview ne démontre pas de limite équivalente sur une instance Peergos réelle.

## Validation automatisée

- Comic Reader ciblé (`comic-reader-progress-store.test.cjs` et
  `comic-reader-archive-admission.test.cjs`) : **38/38 PASS**.
- Phase 4 complète : **297/297 PASS**.
- `python3 tools/run_validation.py` : **6/6 suites PASS**, code 0.
- `node --check` sur les fichiers `.js`, `.mjs` et `.cjs` : PASS.
- `git diff --check` : PASS.
- Tests couvrent l’UTF‑8 multi-chunk, Content-Length absent/sous-déclaré/
  sur-déclaré, dépassement réel et annulation, absence de flux, JSON invalide,
  profondeur/tokens/chunks, cardinalités/chemins/pages, absence de PUT sur
  progression invalide ou trop grosse, état non tronqué et picker valide,
  dangereux ou dépassant 1 Mio avant toute requête de progression/archive.

## Revue navigateur et limites

- **BrowserOS : BLOQUÉE / NON EXÉCUTÉE.** La dernière observation de
  `https://guuu.fr/` était HTTP 521; aucune nouvelle navigation n’a été faite.
- Aucun service ou runtime Peergos, grant réel, bucket S3, secret ou média
  utilisateur n’a été démarré, consulté ou modifié.
- Le plafond d’octets borne le body reçu, pas le pic total de heap : le buffer
  assemblé, `TextDecoder`, `JSON.parse()` et les objets JavaScript entraînent
  des allocations supplémentaires. Le comportement du picker et du store sur
  une session Peergos réelle reste à vérifier.

## Sources primaires et commits

- [Peergos — Custom Apps](https://book.peergos.org/features/apps.html) décrit
  l’isolation et les permissions des applications sans garantir une taille
  maximale du store privé.
- [MDN — `Response.json()`](https://developer.mozilla.org/en-US/docs/Web/API/Response/json)
  précise que la méthode lit le flux jusqu’à sa fin avant de résoudre le JSON.
- [MDN — `Response.body`](https://developer.mozilla.org/en-US/docs/Web/API/Response/body)
  et [`ReadableStream.cancel()`](https://developer.mozilla.org/en-US/docs/Web/API/ReadableStream/cancel)
  documentent le flux et son annulation.
- Frontend `0505217`, tests `97cd923`; fusions sur `main` `c550add` et `eced774`.
