# QA Cycle 32 — Budget CPU prudent pour upload et conversion média

## Portée

Cycle limité à une baisse de consommation pendant les opérations média : blocs
Media Center plafonnés à 1 Mio, temporisation coopérative ciblée à 50 %, quota
cgroup vérifié à 50 % d’un cœur logique par tâche FFmpeg native, et aucun
traitement média parallèle. Les paramètres publics du navigateur restent dans
l’allowlist; le quota natif ne sort jamais dans le JavaScript.

Le verrou Web Locks garantit un seul traitement dans les contextes de même origine
et stockage partagé quand il est disponible; il ne coordonne pas les autres profils
ou l’uploader natif Peergos. S’il est absent ou invalide, l’action doit échouer avant le
démarrage. La pause et l’arrêt restent réactifs pendant les délais; la
progression ne valide un bloc qu’après confirmation serveur.

## Limites de contrôle

- La temporisation mesure le temps écoulé d’une requête, qui comprend le réseau;
  JavaScript ne mesure pas le pourcentage CPU réellement utilisé par l’onglet.
  Le 50 % est une cible coopérative et n’est pas un plafond matériel.
- `MEDIA_FFMPEG_CPU_QUOTA_PERCENT=50` s’applique au processus natif lancé par le
  CLI, avec validation du `cpu.max` du cgroup.
- L’upload natif intégré de Peergos est exécuté par Chrome et n’est pas limité
  par le `.env` ou le cgroup de ce projet.
- Clip Studio FFmpeg WASM reste côté navigateur sans quota OS; les gardes de
  taille et de durée continuent à s’appliquer.

## Vérifications

Les résultats finaux sont à renseigner par le mini-orchestrateur après fusion
et exécution des suites mock légères :

- Tests upload : blocs ≤1 Mio, sérialisation, temporisation à horloge/sommeil
  injectés, pause/reprise et progression confirmée — **EN ATTENTE**.
- Tests quota natif et parsing synthétique de `cpu.max` — **EN ATTENTE**.
- Syntaxe JavaScript/Python et `git diff --check` — **EN ATTENTE**.
- Revue BrowserOS — **NON EXÉCUTÉE** à la demande de l’utilisateur, qui a fermé
  le navigateur; aucun navigateur/Chrome ni domaine n’a été utilisé.

Aucun `.env` local, clé S3, média, API, bucket, service, conversion, FFmpeg réel,
ffprobe réel, cgroup système, Podman, test mémoire lourd ou commande réseau n’a
été consulté/exécuté dans ce jalon. L’hôte était signalé sous pression mémoire;
la validation reste limitée aux mocks et contrôles statiques convenus.
