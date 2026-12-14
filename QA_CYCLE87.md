# Cycle 87 — réponses réseau tardives dans l’éditeur Wiki

## Problème audité

`openFile()` appliquait chaque lecture à son arrivée, même si l’utilisateur
avait depuis choisi une autre note. Une lecture lente pouvait donc remplacer
la sélection la plus récente. De plus, `saveCurrent()` et `saveAs()` marquaient
l’éditeur courant comme propre après le retour réseau sans vérifier que le
document et le contenu étaient encore ceux envoyés. Les doubles clics
pouvaient dupliquer les écritures.

## Changement intégré

- Les lectures portent un identifiant monotone. Un nouveau choix annule au
  mieux le fetch précédent; seuls l’identifiant, le document et sa version
  éditoriale courants autorisent l’application du texte ou d’une erreur à
  l’interface.
- Toute édition ou création d’une nouvelle note invalide une ouverture en
  attente. Si AbortController n’est pas disponible, la garde par version
  conserve le même comportement UI.
- Les deux chemins de sauvegarde capturent le texte, l’identité et les versions
  du document avant l’envoi. Un verrou local prévient les PUT et POST
  identiques simultanés; l’issue d’une écriture réseau n’est jamais annulée.
- Après réussite, l’éditeur n’est marqué propre que si l’identité, les versions
  et le texte correspondent toujours au snapshot envoyé. Le texte reste
  modifiable pendant l’écriture; les modifications plus récentes restent
  marquées non enregistrées.

## Validation automatisée

- `node --check peergos-wiki/assets/js/app.js` : PASS.
- `node --check peergos-phase4-tests/wiki-markdown.test.cjs` : PASS.
- `node --test peergos-phase4-tests/wiki-markdown.test.cjs` : **41/41 PASS**.
- `node --test peergos-phase4-tests/*.test.cjs` : **217/217 PASS sur 12 fichiers**.
- `python3 tools/run_validation.py` : **6/6 suites PASS**, code 0 (P3 135,
  calendrier 23, Phase 4 217, Preview 61, Phase 5 sûre 27, audit de
  permissions 8; comptes de suites distincts).
- `git diff --check` : PASS.

Les tests contrôlent par promesses différées les lectures A/B terminées dans
l’ordre inverse, le signal annulé même quand le mock renvoie quand même la
réponse obsolète, l’AbortError tardif, l’édition pendant un PUT, le PUT de A
après ouverture de B, le Save As différé avec édition et les doubles envois.
Toutes les réponses et écritures restent des mocks synthétiques.

## BrowserOS, Peergos et limites

BrowserOS est **BLOQUÉE/NON EXÉCUTÉE** : aucun nouvel accès à `guuu.fr` après
HTTP 521 antérieur. Aucune page ni onglet sans rapport n’a été touché.
L’annulation du fetch évite au mieux la lecture obsolète côté navigateur; elle
ne démontre pas qu’un Service Worker ou le serveur Peergos a arrêté son
travail. Aucun runtime Peergos, grant, service, bucket S3, secret ou média
utilisateur n’a été utilisé. L’intégration réelle avec le Service Worker et
le stockage reste donc non vérifiée.

## Sources et priorité

- [MDN — Using the Fetch API](https://developer.mozilla.org/en-US/docs/Web/API/Fetch_API/Using_Fetch) : `AbortController` peut annuler le fetch et la consommation du corps; une lecture avortée peut échouer avec `AbortError`.
- [MDN — AbortController.abort()](https://developer.mozilla.org/en-US/docs/Web/API/AbortController/abort) : l’abort couvre aussi les corps de réponse et les flux.

La décision est de combiner abort best-effort et versions explicites, sans
annuler les PUT/POST en vol. Score de priorité : **I=9, A=10, E=4, S=22,5**.
