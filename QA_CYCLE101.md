# QA Cycle 101 — Expliquer le refus de lecture automatique

## Changement intégré

Le Media Center n’ignore plus silencieusement le rejet de `HTMLMediaElement.play()`.
Un `NotAllowedError` courant affiche dans la région d’état accessible :

> Appuyez sur Lecture dans le lecteur pour démarrer la lecture.

Seul l’événement réel `play` confirme le démarrage, masque l’avis et active les
sauvegardes de progression. Le drapeau de lecture est réinitialisé à chaque
session/média. Avant ce signal, le timer et les événements `pause`, `ended`,
`timeupdate` et `pagehide` n’écrivent pas de progression. Cela vaut aussi si le
temps courant est fini ou égal à zéro et si un bookmark existe déjà.

`AbortError`, les rejets reçus après navigation/changement de média et les
rejets génériques de `play()` sont ignorés sans faux état. Le gestionnaire
`onerror` codec existant est conservé et ignore désormais aussi les erreurs
provenant d’une ancienne session. Aucun retry automatique, changement de volume
ou de politique autoplay n’est introduit. Un ancien navigateur dont `play()` ne
retourne aucune Promise reste pris en charge.

Audits Preview/backend et DB : le comportement de `play()` appartient au
navigateur; le format privé `watch-progress.json` et ses contrats existants
suffisent. Aucun changement backend ou schéma n’était nécessaire.

## Sources primaires

- [MDN — `HTMLMediaElement.play()`](https://developer.mozilla.org/en-US/docs/Web/API/HTMLMediaElement/play) : rejet de la Promise, erreurs telles que `NotAllowedError`, anciens navigateurs sans Promise et nécessité d’adapter l’interface au résultat.
- [Chrome for Developers — autoplay](https://developer.chrome.com/blog/autoplay/) : refus `NotAllowedError` lorsque le geste utilisateur ou la permission requise manque.

Les sources guident le comportement; aucun code ni longue citation n’est repris.

## Validation automatisée sur main

- `node --test peergos-mediacenter/tests/phase3.test.cjs` : **220 tests passés, 0 échec, 0 ignoré** (90 tests de premier niveau).
- `python3 tools/run_validation.py` : **6/6 suites PASS**.
- `node --check peergos-mediacenter/assets/js/app.js` : PASS.
- `node --check peergos-mediacenter/tests/phase3.test.cjs` : PASS.
- `git diff --check` : PASS.

Les tests synthétiques couvrent vidéo et audio, `NotAllowedError`, `AbortError`,
rejet tardif après changement ou navigation, succès au vrai événement `play`,
absence de Promise, fallback codec, garde de session `onerror` et absence de
PUT/checkpoint avant le démarrage. Après lecture réellement démarrée, les
sauvegardes ordinaires restent testées.

## BrowserOS Neo — revue UI-only

- **Statut : PASSÉE avec portée limitée (UI-only, injection synthétique).** Un seul onglet de preview local a été réutilisé : `http://127.0.0.1:32805/`.
- API synthétique : `http://127.0.0.1:40253/peergos-api/v0`.
- Pour éviter un chargement ou décodage média, la propriété `src` a été neutralisée et `HTMLMediaElement.play()` stubé afin de renvoyer un rejet synthétique `NotAllowedError`; `loadedmetadata` a ensuite été injecté pour isoler l’état d’interface.
- **Observé :** message exact visible dans l’interface; `video.controls=true`; `PROGRESS_PUTS=0`; `CATALOG_PUTS=2` dus aux scans synthétiques; `watch-progress.json` inchangé. Aucun lecteur réel n’a démarré et aucune progression n’a été écrite.
- **Limite :** cette revue vérifie l’état DOM/UI après un rejet contrôlé, mais ne valide pas une vraie politique d’autoplay, une source décodable, un codec, le pipeline de streaming, ni le fonctionnement réel des contrôles sans source chargée. Une tentative exploratoire antérieure avec un MKV synthétique invalide avait déclenché `onerror` codec avant `loadedmetadata`; elle a été écartée et ne constitue pas une preuve.
- Serveur preview arrêté proprement; état temporaire purgé; onglet dédié fermé. Aucun site public, runtime Peergos, grant réel, S3, secret, appareil, MKV ou musique utilisateur n’a été utilisé.

## Priorisation

Impact **I=7**, alignement **A=10**, effort **E=2**, score **S=35**. Le correctif remplace un échec silencieux par une instruction accessible et empêche qu’un refus de lecture crée un checkpoint à zéro.
