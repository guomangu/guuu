# QA Cycle 33 — Conversion Clip contrôlée

## Résultat intégré

Le CLI `ingest-media.py clip` ajoute `cut-mp4`, `remux-mp4`, `audio-mp3` et
`audio-aac`, exécutés par le runner natif/cgroup. L’entrée source n’est pas
modifiée; la sortie est explicite, sans écrasement et bornée. L’attente
initiale de budget CPU et `run_program(timeout=None)` n’ont pas de deadline
mur pour cette commande. Les sondes de réserve mémoire, les limites cgroup,
le plafond de sortie et le nettoyage des temporaires restent actifs.

La mesure CPU est désormais faite sur les compteurs per-CPU des processeurs
autorisés par l’affinité. Une mesure incomplète ou une incohérence d’affinité
échoue fermée. À budget nul le scope est gelé; la reprise attend un nouvel
échantillon positif et vérifie l’état. Le budget positif peut descendre à 1 %
d’un cœur. L’UI Clip Studio reste fail-closed et n’appelle pas ce CLI; la
conversion native est une action locale manuelle. Le mock
`tools/preview_api.py` n’est pas un backend de conversion.

## Commits intégrés

- Backend : `6831f80`, fusion helper `631bec6`.
- Garde UI Clip : `439cef2`, fusion helper `ee3f404`.
- Documentation initiale : `f55b098`, fusion helper `ed73c0a`.
- Pacing Media Center : `f5d25d9`, fusion helper `2737228`.
- Tests : `af27f20`, `74c367f`, `e6c2494`, `5515c28`, fusion helper finale
  `76d56e7`.

## Vérifications

- **Python synthétique : 14/14 PASS.** Sélection ciblée sur la mesure CPU
  correspondant à l’affinité, les échantillons/quota simulés, le freeze/reprise,
  l’attente sans échéance avec sonde mémoire, `timeout=None` et les arguments,
  limites de sortie et refus d’écrasement du CLI Clip.
- **Node pacing : 3/3 PASS.** Tests ciblés : réduction vers 1 % après retards
  d’event-loop répétés; récupération d’un point après 30 s de réveils réactifs;
  message qui précise que le signal ne mesure pas le CPU global.
- `node --check` : 4 fichiers JavaScript/CJS PASS. `py_compile` : 2 fichiers
  Python PASS. `git diff --check` PASS.
- Les méthodes d’intégration de cgroup/processus réels et de headroom runtime
  sont exclues; aucune sélection de classe complète qui les inclurait n’a été
  lancée. Aucun FFmpeg/ffprobe réel, cgroup, systemd, service, réseau, média,
  `.env` local ou clé S3 n’a été consulté/utilisé.

La documentation de comparaison utilise le standard
[WHATWG HTML — terminaison d’un Worker](https://html.spec.whatwg.org/multipage/workers.html#dom-worker-terminate)
pour distinguer l’arrêt immédiat d’une pause/quota. Aucune reprise de code ou
dépendance n’a été faite. Le contrôleur d’upload, qui ne dispose pas d’une
mesure CPU système, divise par deux le duty cycle après plus de 50 ms de retard
et ne le relève que d’un point après 30 s cumulées de sommeil réellement
réactif (retard au réveil au plus 25 ms), sans dépasser le plafond configuré.
Ce signal de timers reste indirect et particulièrement variable sur mobile.

## Limites

Aucune conversion réelle ni reprise cgroup sur l’hôte n’a été exercée. Les
tests CPU sont synthétiques et ne garantissent pas la réaction aux changements
de charge entre deux échantillons. L’UI web ne lance pas `ingest-media.py`;
Clip Studio WASM reste suspendu tant qu’un contrôle CPU/RAM du Worker n’est pas
prouvé. La revue BrowserOS est **NON EXÉCUTÉE** par instruction du cycle; le
navigateur était fermé. Le démon n’a pas été lancé; aucun PID actif n’a été
rapporté. Les preuves d’intégration couvrent 11 fichiers suivis dans 7
répertoires à partir du checkpoint Cycle 33.
