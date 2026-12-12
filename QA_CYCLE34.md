# QA Cycle 34 — Accès sûr au traitement média natif

## Décision

L’UI Clip Studio ne peut pas être reliée de façon sûre au CLI natif dans
l’architecture actuelle; elle reste fail-closed. Le navigateur mobile ne peut
pas exécuter le CLI de l’hôte. Aucun service d’API de conversion authentifié,
aucun endpoint de job et aucune route reverse-proxy pour ce service n’existent.

## Audit statique

- `docker-compose.yml` déclare Peergos et Caddy. Le `Caddyfile` relaie vers
  Peergos seulement. Il n’y a pas de conteneur/service de conversion.
- Clip Studio appelle `/peergos-api/v0` avec `credentials: same-origin`; la
  session et le grant choisis restent dans le navigateur. `ingest-media.py
  clip` lit un chemin local, écrit un chemin local et ne reçoit ni la session
  ni un grant Peergos. Il n’expose aucun endpoint, job ID, état, annulation HTTP
  ou flux de résultat.
- `tools/preview_api.py` est un simulateur isolé qui écrit des fixtures, pas un
  backend de production. Il n’a pas d’authentification Peergos; CORS à origine
  exacte limite seulement les appels de navigateur. `/save` écrit dans son
  stockage de preview, est borné à 64 Mio et rejette MKV. `Origin`/CORS seul
  n’authentifie pas une requête et ne prouve pas l’accès au grant.
- Le runner natif vérifie le cgroup mémoire/CPU et prend un verrou global, mais
  ce verrou peut faire attendre des appels; ce n’est pas une file d’attente HTTP
  bornée. Le timeout/`Ctrl-C` permet l’arrêt du CLI, pas l’annulation par un job
  utilisateur. La limite de sortie par fichier ne borne pas le disque cumulé
  de plusieurs requêtes.

## Contrat préalable à toute réactivation

Un futur service dédié devra au minimum lier chaque job à une session Peergos
validée et vérifier les droits lecture/écriture du grant; exiger une protection
CSRF et valider l’origine sans confondre CORS et authentification; streamer
l’entrée et la sortie sans copie complète en RAM; imposer des plafonds d’entrée,
sortie, disque agrégé, RAM, CPU et nombre d’emplois; appliquer un cgroup par job
et une file bornée ou refuser explicitement quand elle est pleine; fournir une
annulation idempotente qui tue/vérifie le scope même gelé et nettoie les
temporaires; lier chaque lecture/résultat/annulation au propriétaire du job;
remettre le résultat au navigateur pour écriture Peergos via le grant autorisé.
Le stockage temporaire devrait être privé, quotaïsé et nettoyé après erreur,
annulation, fin ou redémarrage. Toute implémentation doit être testée par mocks
sur les droits, CSRF/CORS, dépassements, concurrence, streaming, annulation et
reprise avant un essai réel.

## Configuration et limites de ce rapport

`.env.example` propose désormais `MEDIA_FFMPEG_CPU_QUOTA_PERCENT=30` et
`MEDIA_UPLOAD_DUTY_CYCLE_PERCENT=30`. Le générateur utilise 30 % comme défaut
et borne la configuration publique à 30 %, y compris pour les valeurs
historiques acceptées. En amont de ce rapport, l’orchestrateur a lu le contenu
du `.env` en mémoire pour préserver les autres paramètres, puis appliqué un
patch ciblé sans sortie aux deux seules clés CPU
`MEDIA_FFMPEG_CPU_QUOTA_PERCENT` et `MEDIA_UPLOAD_DUTY_CYCLE_PERCENT`. Ces deux
clés ont été modifiées; le fichier reste en mode 0600. Aucun autre contenu ni
secret n’a été affiché ou modifié. Ce worker n’a pas ouvert le fichier `.env`.
Si la configuration native dépasse le nouveau hard cap, le CLI doit la rejeter
fail-closed.
Le plafond serveur Peergos (`PEERGOS_CPU_LIMIT=2.0` dans `.env.example`) et le
Compose restent inchangés; il est indépendant du quota du processus FFmpeg.
Le contrôleur navigateur ne mesure que le retard indirect de sa boucle
événementielle et ne fournit aucun quota CPU global, notamment sur mobile.

## Validation finale intégrée sur main

- Tests Python synthétiques config/quota/native/public : **14 PASS**.
- Tests Node ciblés de queue/duty cycle/pause/retard/récupération : **9 PASS**.
  La fenêtre de récupération de 30 secondes a été simulée en environ 20 ms;
  processus terminé avec code 0.
- `node --check` sur 3 fichiers : **PASS**.
- `py_compile` sur 6 fichiers, avec cache temporaire ensuite nettoyé : **PASS**.
- `git diff --check 159be43..HEAD` : **PASS**.
- Aucune suite complète n’a été exécutée.

BrowserOS est **NON EXÉCUTÉ**, conformément à la consigne Cycle 34. Aucun
service, Chrome, FFmpeg/WASM réel, cgroup réel, accès réseau, média, API ou S3
n’a été utilisé. L’UI Clip reste fail-closed; le jalon est recommandé **BLOCKED**
jusqu’à la conception et la validation du contrat de service authentifié décrit
ci-dessus.

Ce rapport couvre l’audit d’architecture et les changements de configuration
et de documentation dans `worker_db`. La validation finale ci-dessus a été
exécutée par `worker_tests` puis intégrée sur main; aucun test n’a été lancé par
ce worker. Le patch `.env` ciblé décrit ci-dessus a été fait en amont; aucun
autre contenu de cette copie n’a été affiché ou modifié.
