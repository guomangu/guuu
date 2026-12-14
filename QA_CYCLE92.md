# Cycle 92 — Borner les réponses API du scan Media Center

## Audit

Après le Cycle 91, `readData()` bornait les caches privés, mais `listGrants()`,
`requestGrant()`, `requestUploadGrant()`, `listFolder()` et
`listUploadFolder()` décodaient encore leurs réponses avec `Response.json()`.
Le scanner plafonnait la bibliothèque après le décodage; une seule réponse de
dossier excessivement grande pouvait donc être entièrement allouée avant ce
contrôle. Le client de preview a des réponses synthétiques et un plafond de
1 Mio pour `/data/`, mais cela ne démontre pas une borne du stockage Peergos.

Priorité estimée : **I=9, A=10, E=3, S=(I×A)/E=30**. L’amélioration conserve
le contrat Peergos et rejette une réponse hors budget sans troncature.

## Sources primaires

| Source | Constat utilisé | Décision et limite |
|---|---|---|
| [Documentation Peergos — Custom Apps](https://book.peergos.org/features/apps.html) | Le client utilise les formes tableau pour grants et objet `{files, subFolders}` pour une liste de dossier. Le contrat documenté ne garantit pas de taille maximale ni de pagination. | Borner les octets et les entrées côté client avant de normaliser la réponse; aucune pagination ou limite serveur n’est supposée. |
| [MDN — `Response.body`](https://developer.mozilla.org/en-US/docs/Web/API/Response/body) | Le corps `Response` est lisible en `ReadableStream`, largement disponible dans les navigateurs actuels. | Consommer et compter les blocs plutôt que charger le corps en entier. |
| [MDN — `ReadableStream.cancel()`](https://developer.mozilla.org/en-US/docs/Web/API/ReadableStream/cancel) | Un flux peut être annulé quand le reste n’est plus nécessaire. | Annuler au dépassement; `Content-Length` reste un précontrôle, le compte réel est autoritaire. |

## Modifications intégrées

- Les helpers de lecture en flux du Cycle 91 sont réutilisés pour les réponses
  d’API. Décodage UTF‑8 strict, comptage des octets reçus, annulation et refus
  fermé en l’absence de stream lisible; profondeur JSON maximale 8 et maximum
  8 192 chunks.
- Grants et réponses du picker : plafonds adaptatifs 256/256/512/768/1024 Kio
  (`unknown`/≤2/≤4/≤8/>8 Gio), hard cap 1 Mio, maximum 4 096 enregistrements.
- Listes de dossiers source et destination d’import : 4/4/8/12/16 Mio selon
  le même profil, hard cap 16 Mio; maximum 10 000 fichiers et 5 000 sous-dossiers
  par réponse, profondeur des valeurs JSON maximale 8.
- Une réponse invalide, trop grande ou trop fragmentée n’est jamais tronquée.
  Une liste de dossier rejetée garde un message français conseillant de réduire
  ou répartir le dossier. Le scan est considéré incomplet : l’ancien catalogue
  reste visible et aucun nouveau catalogue n’est envoyé au store. Une lecture
  grants en échec ne remplace pas l’état précédent.
- `listUploadFolder()` est protégé comme le scan source; l’import refuse un
  listing de destination trop grand avant tout PUT. Les APIs de preview et le
  stockage ne sont pas modifiés. Le simulateur `__preview_upload` reste un
  dispositif de test synthétique, sans plafond propre à ses tableaux de listing.
- Le `deviceMemory` utilisé pour choisir le budget reste un hint approximatif,
  pas une mesure de RAM libre; les plafonds n’offrent pas de garantie mémoire
  au niveau du système d’exploitation.

## Validation automatisée

- Phase 3 Media Center : **176/176 PASS**, zéro échec.
- Nouveaux scénarios de limites : **25/25 PASS**; couvertures exact cap, cap+1,
  absence/sous-déclaration/surévaluation de Content-Length, UTF‑8/JSON invalides,
  flux absent ou très fragmenté, profondeur, cardinalités grants/listings,
  conservation du catalogue et absence de PUT après échec d’un sous-dossier.
- Upload queue : listing de destination borné; aucun PUT n’est tenté après le
  refus d’un listing excessif.
- Adaptation du faux flux du test de configuration Preview : **1/1 PASS**. Ce
  test utilise un flux synthétique et ne remplace pas un navigateur Peergos.
- `python3 tools/run_validation.py` : **6/6 suites PASS**, code 0.
- `node --check` sur `peergos-client.js`, `scanner.js` et `phase3.test.cjs`,
  `git diff --check` et worktrees synchronisés : PASS.

## Revue navigateur et limites

BrowserOS : **BLOQUÉE/NON EXÉCUTÉE**. La visite précédente de `guuu.fr` a
renvoyé HTTP 521; aucune nouvelle navigation n’a été tentée. Les tests sont
locaux, synthétiques et n’utilisent ni grant réel ni données utilisateur. La
taille maximale d’une réponse Peergos réelle, la présence du stream dans son
service worker et le coût mémoire natif de `JSON.parse()` restent à mesurer.
Le mock Preview ne reproduit pas ces garanties. Aucun runtime Peergos, grant,
S3, secret ou média utilisateur n’a été touché.
