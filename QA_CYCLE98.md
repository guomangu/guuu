# QA Cycle 98 — réponses bornées des sélecteurs Peergos

## Constat

PDF Studio, Clip Studio et le catalogue média facultatif de l’Agenda lisaient
encore les réponses de leurs sélecteurs avec `Response.json()`. La réponse
entière était donc lue avant validation. Pour l’Agenda, une sélection invalide
ne devait pas déclencher la lecture de `catalog.json`; pour PDF et Clip, une
réponse contenant plusieurs chemins ne devait pas choisir silencieusement le
premier.

## Changements intégrés

- Les trois sélecteurs lisent leur réponse par flux avec décodage UTF‑8 strict.
  La limite de réponse est **64 Kio**; le `Content-Length` n’est qu’un
  précontrôle et le compteur d’octets réellement reçus reste autoritaire. Le
  reader est annulé si la limite ou le budget de **1 024 chunks** est dépassé.
  Un body absent, illisible, malformé ou non UTF‑8 échoue fermé; aucun fallback
  vers `json()`, `text()` ou `arrayBuffer()` non borné n’est utilisé.
- Les parseurs structurels limitent la profondeur à **8**. PDF et Clip
  acceptent au plus **128 tokens structurels**; Agenda accepte **1 024**.
  Chaque chemin fait au plus **2 048 unités UTF‑16** et est validé avant toute
  lecture de fichier ou de catalogue.
- PDF exige exactement un chemin, valide le chemin sûr et l’extension `.pdf`,
  et traite un tableau vide comme une annulation normale. Une erreur ou une
  cardinalité incorrecte ne retire pas les documents déjà ouverts.
- Clip exige au plus un chemin valide et une extension vidéo prise en charge.
  Le tableau vide représente une annulation normale; les erreurs du picker
  conservent la source actuelle. Une nouvelle source ne libère l’ancienne
  qu’après validation du chemin et de l’extension, puis avant le téléchargement,
  afin d’éviter de conserver simultanément deux fichiers. L’URL reste encodée;
  le segment final est décodé séparément et de manière sûre pour afficher les
  noms Unicode lisiblement.
- Agenda accepte zéro ou exactement un grant valide. Aucun appel de catalogue
  ne part après une réponse invalide. Un catalogue valide conserve son parcours
  de lecture et sa limite préexistante de **5 Mio**.

## Audit Preview, backend et base de données

La Preview renvoie `[]` pour `GET /folders?persist=true` et n’expose aucun
fichier média utilisateur via le picker; la fixture PDF déterministe reste
disponible pour son sélecteur. Son store JSON privé est limité à 1 Mio et ses
écritures sont atomiques. Aucun défaut de contrat backend ou de schéma SQL n’a
été confirmé; aucun changement backend/DB n’est nécessaire. La Preview ne
prouve pas les limites d’une instance Peergos réelle.

## Validation automatisée

- PDF Studio ciblé (`node --test peergos-phase4-tests/pdf-studio-resource-budget.test.cjs`) :
  **24/24 PASS**, couvrant flux fragmenté, plafond exact, UTF‑8 invalide, JSON
  invalide/profond, Content-Length absent ou inexact, dépassement et annulation,
  budget de chunks, cardinalités/chemins/extensions et préservation des PDFs
  déjà chargés.
- Phase 4 ciblée (`node --test peergos-phase4-tests/phase4.test.cjs`) :
  **122/122 PASS**. Les cas Clip couvrent lecture chunkée, chemin Unicode,
  annulation, sélection invalide/surdimensionnée, Content-Length absent,
  surestimé ou sous-déclaré, dépassement réel et absence de fetch/remplacement
  de source après erreur.
- Catalogue Agenda (`node --test peergos-calendar-view/tests/media-release-catalog.test.cjs`) :
  **39/39 PASS**, couvrant UTF‑8, JSON/structure/grant/chemin invalides,
  annulation et dépassement au compteur réel, Content-Length absent ou menteur,
  dépassement de chunks et absence de lecture catalogue après un picker invalide.
- `python3 tools/run_validation.py` : **6/6 suites PASS**, code 0.
- `node --check` sur les `.js`, `.mjs` et `.cjs` : PASS.
- `git diff --check` : PASS.

## Revue navigateur et limites

- **BrowserOS : BLOQUÉE / NON EXÉCUTÉE.** Aucune navigation n’a été relancée
  après l’échec HTTP 521 rapporté précédemment, conformément à la consigne du
  jalon.
- Aucun runtime Peergos, grant réel, bucket S3, secret ou média utilisateur
  n’a été utilisé.
- Les bornes limitent le body reçu et son coût structurel avant parsing; elles
  ne plafonnent pas le heap total. Le buffer assemblé, `TextDecoder`, le graphe
  `JSON.parse()` et les objets JavaScript ajoutent des allocations. Les limites
  de 64 Kio sont un choix client validé par les contrats de sélection testés,
  pas une garantie du serveur Peergos.

## Sources primaires et commits

- [Peergos — Custom Apps](https://book.peergos.org/features/apps.html) décrit
  les permissions/routes des apps sans documenter un plafond universel des
  réponses de picker.
- [MDN — `Response.json()`](https://developer.mozilla.org/en-US/docs/Web/API/Response/json),
  [MDN — `Response.body`](https://developer.mozilla.org/en-US/docs/Web/API/Response/body)
  et [MDN — `ReadableStream.cancel()`](https://developer.mozilla.org/en-US/docs/Web/API/ReadableStream/cancel)
  documentent la lecture complète JSON, le body en flux et son annulation.
- Frontend `5bf17cf`, `377555b`, `f7ad248`; tests `5532fb4`. Intégration sur
  `main` via `acb18aa`, `2769a84` et `2c7680f`.
