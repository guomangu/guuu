# QA Cycle 32 — Budget CPU adaptatif pour upload et conversion média

## Portée

Les pourcentages `.env` sont des plafonds, pas une réservation de CPU. Les
paramètres publics d’upload plafonnent les blocs à 1 Mio et le duty cycle par
onglet à 50 % au plus. `MEDIA_FFMPEG_CPU_QUOTA_PERCENT=50` borne le processus
natif; le contrôleur calcule une cible au plus égale à la moitié de la capacité
idle observée sur l’hôte, sans dépasser ce plafond configuré.

L’exécution FFmpeg WASM de Clip Studio est suspendue fail-closed jusqu’au
Cycle 33. Les limites 32/64 Mio et le timeout ne plafonnent ni CPU ni mémoire
totale du navigateur, et `ffmpeg.exec` ne peut pas être throttlé ou mis en pause
au milieu de son exécution synchrone dans le worker. Pour les conversions
locales, le chemin actuel est `ingest-media.py` avec quota natif adaptatif.

## Contrôleurs et limites

- **Navigateur / Media Center :** l’adaptation est par onglet et emploie le
  retard des timers comme signal indirect. Un retard supérieur à 50 ms divise
  le plafond de duty cycle par deux. Vingt observations à 25 ms ou moins le
  remontent de 5 points, sans dépasser le plafond de 50 %. Web Locks garde une
  tâche par contexte de même origine et stockage partagé; si le verrou n’est
  pas disponible ou valide, la tâche échoue avant de démarrer. Les timers ne
  mesurent pas la part CPU réelle, la charge globale ou les autres onglets; ils
  sont sensibles à l’ordonnanceur, à l’arrière-plan et à l’event loop.
- **FFmpeg natif :** le runner échantillonne la capacité idle à une cadence d’au
  moins cinq secondes. Il adapte le quota cgroup à au plus la moitié de cette
  capacité, sous le plafond `.env`; il réduit le quota ou gèle le scope à zéro.
  La vérification du quota / freeze est fail-closed. La charge peut évoluer
  pendant le délai entre deux échantillons, de sorte que l’information peut
  être en retard.
- **Limites externes :** le téléverseur natif intégré de Peergos s’exécute dans
  le Chrome utilisateur et n’utilise ni la file Media Center ni le cgroup du
  CLI. Les valeurs `.env` du projet ne peuvent pas le plafonner. Clip Studio
  WASM reste suspendu; son ancienne configuration de taille et de durée ne
  serait pas une limite CPU ou mémoire totale.

## Sonde hôte déclenchée par erreur

Une invocation Python de test trop large a inclus une sonde de prérequis
read-only : `shutil.which()` pour `systemd-run` et `systemctl`, lecture de
`/sys/fs/cgroup/cgroup.controllers`, puis `systemctl --user show-environment`.
Le test a ensuite échoué sur l’ancien argument `cpu_cores`, avant d’atteindre
`systemd-run`, le lancement d’un processus média ou tout FFmpeg/média. Aucun
service n’a été démarré et aucun quota cgroup n’a été modifié. Les méthodes
d’intégration qui exigent ces prérequis sont désormais isolées/exclues des
tests synthétiques ciblés. Aucune valeur de l’environnement du gestionnaire
n’est reproduite dans ce rapport.

## Vérifications sur main

Les suites ciblées et simulées passent :

- tests Node de la file d’upload : **6/6**;
- tests Python de configuration et quota : **8/8**;
- tests natifs adaptatifs : **9/9**.

Ces comptes couvrent les mocks, les limites et transitions synthétiques; ils ne
valident ni un quota cgroup réellement appliqué, ni une conversion, ni le
partage CPU sur l’hôte. L’exécution Clip Studio WASM reste suspendue fail-closed
et ne fait pas partie des tests autorisés pour ce cycle.

La revue BrowserOS est **NON EXÉCUTÉE** par instruction de l’utilisateur; le
navigateur avait été fermé. Aucun BrowserOS, Chrome, Peergos, service, réseau,
`.env` local, clé S3, asset généré ignoré, média, conversion, FFmpeg/ffprobe,
mutation cgroup ou Podman n’a été utilisé. L’unique accès système read-only est
la sonde décrite ci-dessus. Les validations CPU réelles demeurent hors du scope
en raison de la pression mémoire signalée sur l’hôte.
