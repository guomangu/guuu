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
historiques acceptées. Avant ce rapport, l’orchestrateur a appliqué un patch
à sortie supprimée aux seules clés `MEDIA_FFMPEG_CPU_QUOTA_PERCENT` et
`MEDIA_UPLOAD_DUTY_CYCLE_PERCENT`; leurs valeurs et le reste du fichier n’ont
pas été affichés ici. Ce worker n’a pas ouvert ni modifié la copie `.env`; elle
reste non suivie et en mode 0600. Si la configuration native dépasse le
nouveau hard cap, le CLI doit la rejeter
fail-closed; aucune autre entrée de configuration n’a été exposée ou modifiée.
Le plafond serveur Peergos (`PEERGOS_CPU_LIMIT=2.0` dans `.env.example`) et le
Compose restent inchangés; il est indépendant du quota du processus FFmpeg.
Le contrôleur navigateur ne mesure que le retard indirect de sa boucle
événementielle et ne fournit aucun quota CPU global, notamment sur mobile.

Ce rapport couvre l’audit d’architecture et les changements de configuration
et de documentation dans `worker_db`. Les tests automatisés sont à effectuer
par `worker_tests`; aucun test n’a été lancé par ce worker. BrowserOS, Chrome,
service, réseau, `.env`, secrets, média, conversion, API réelle, bucket et
cgroup réel n’ont pas été consultés ou démarrés. Ce worker n’a pas ouvert la
copie `.env`; le patch local ciblé décrit ci-dessus a été fait en amont et
aucun contenu supplémentaire de cette copie n’a été affiché.
