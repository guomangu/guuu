# Infrastructure Peergos

Cette base prépare une installation auto-hébergée de Peergos derrière un proxy
TLS. Elle ne contient pas de secrets et ne configure aucun domaine, bucket ou
serveur réel.

## Diagnostic S3 isolé

Un diagnostic exploratoire ne doit jamais réutiliser le dossier de données
Peergos d'une instance existante. Il faut créer un `data-dir` temporaire privé
(mode `0700`) et y générer une configuration dédiée en mode `0600`; vérifier
que le chemin résolu reste dans ce dossier temporaire avant de lancer Peergos.
Ne monter ni `peergos-data`, ni un autre volume contenant une base, des
snapshots ou des WAL existants. Ne pas modifier la configuration de l'instance
persistante pour préparer cet essai.

Lancer uniquement une instance de diagnostic portant un nom neuf et des ports
libres vérifiés, sans arrêter ou remplacer les services qui les occupent. Ne
pas lancer Caddy, Compose, ni publier de ports sur une interface publique pour
ce contrôle. Les valeurs d'accès S3 doivent provenir d'une source locale
protégée; ne jamais les placer en arguments, les afficher, les copier dans les
journaux ou les inclure dans un rapport. Après le contrôle, arrêter
gracieusement le seul conteneur créé pour l'essai et retirer les copies
temporaires de secrets.

Un démarrage HTTP local et des journaux expurgés peuvent établir que la version
Peergos démarre et initialise son client S3. Ils ne prouvent pas qu'une lecture
ou une écriture d'objet fonctionne. Un contrôle d'accès au bucket doit rester
limité à une vérification d'existence (par exemple `HeadBucket`), sans énumérer
les objets. Un round-trip exige un bucket/préfixe de test identifié, des
identifiants de test aux privilèges minimaux et une autorisation explicite
pour écrire puis relire un objet synthétique. Sans ces prérequis, ne pas
envoyer de `PUT`, `POST` ou `DELETE`, ne pas créer de grant Peergos, et déclarer
la preuve du chemin S3 en lecture/écriture bloquée. Ne jamais utiliser un média
utilisateur pour ce contrôle.

## Avant l’installation

1. Choisir et vérifier des références complètes et immuables pour les images
   Peergos et Caddy (tag de version explicite, idéalement digest), ainsi que
   les options de lancement prises en charge par cette version de Peergos. Les
   exemples de la spécification technique ne constituent pas une confirmation
   de ces contrats; notamment, `:master` est une référence flottante et ne
   convient pas à une installation reproductible.
2. Créer séparément un bucket S3 compatible, une identité à privilèges minimaux
   et les accès réseau nécessaires. Vérifier la région, l’endpoint, le
   chiffrement au repos et les règles de cycle de vie auprès du fournisseur.
   Configurer explicitement la politique CORS du bucket selon les origines et
   méthodes requises par Peergos; ce dépôt ne la crée pas. Les identifiants S3
   vont uniquement dans `.env` sur l’hôte, jamais dans Git.
   Le mode d’accès direct est contrôlé par `PEERGOS_AUTHED_S3_READS` et
   `PEERGOS_DIRECT_S3_WRITES` (valeur par défaut `true`). Il requiert une policy
   CORS compatible avec toutes les origines d’app concernées. Mettre les deux
   variables à `false` fait transiter les lectures/écritures autorisées par le
   serveur Peergos, tout en conservant le blockstore S3; cette option évite la
   dépendance aux appels directs du navigateur. Ne pas élargir CORS à `*` pour
   contourner une origine wildcard incompatible.
   Pour MinIO, confirmer le mode stockage objet de la version Peergos retenue et
   l’option `-use-s3` avant de lancer le serveur; ne pas supposer que le mode
   S3 est actif par défaut.
3. Choisir le nom public Peergos et préparer le DNS ainsi qu’un pare-feu
   contrôlé par l’administrateur. La spécification prévoit 80/tcp et 443/tcp
   pour HTTP/TLS et 4001/tcp + 4001/udp pour le transport pair-à-pair; confirmer
   les ports réellement nécessaires pour la version et le mode de déploiement.
4. Prévoir des volumes persistants, sauvegardés et protégés pour l’état local
   Peergos et les données de Caddy. Les permissions et le dimensionnement
   doivent être adaptés à l’hôte réel.

## Préparer la configuration

Copier `.env.example` vers `.env`, puis remplir les valeurs après vérification
des paramètres ci-dessus. `PEERGOS_IMAGE` et `CADDY_IMAGE` doivent contenir
chacune une référence complète `image:tag` ou `image@sha256:digest`; aucune
valeur par défaut n’est fournie. Les accès S3 et le domaine Peergos sont aussi
à renseigner avant le démarrage. Ne pas démarrer le service tant que ces
valeurs obligatoires sont vides ou que les options Peergos n’ont pas été
confirmées pour l’image sélectionnée.

Avant Compose, générer le fichier de configuration Peergos local à partir de
`.env`. Pour le chemin par défaut, vérifier ses permissions et son exclusion
de Git sans lire son contenu :

```sh
python3 -B tools/build_peergos_config.py
stat -c '%a %n' peergos-data/config
git check-ignore -v peergos-data/config
```

Le générateur met à jour uniquement les cinq clés S3 et préserve les autres
options déjà présentes dans `config`. Il rejette les clés dupliquées, les
syntaxes ambiguës et les liens symboliques; il écrit atomiquement, synchronise
le fichier et applique le mode `0600`. En cas de refus, ne pas démarrer
Peergos. Ne jamais afficher le fichier ni l’ajouter à Git. Le chemin hôte est
`PEERGOS_DATA_DIR/config` (par défaut
`./peergos-data/config`). Avec un chemin hôte personnalisé, vérifier les
permissions et l’exclusion Git de ce chemin de la même façon. Dans l’image
épinglée `ghcr.io/peergos/web-ui` v1.45.0, le `Containerfile` fixe
`PEERGOS_PATH=/opt/peergos/data`; le volume
Compose monte le dossier hôte à cet emplacement et le service définit
explicitement le même `PEERGOS_PATH`. Peergos charge sa configuration depuis
`$PEERGOS_PATH/config`. Les paramètres S3, notamment l’access key et le secret
key, sont ainsi lus depuis ce fichier, jamais passés comme arguments ou
variables d’environnement du conteneur. Les options non secrètes comme le
domaine, l’écoute, le mode d’accès S3, les quotas et les plafonds JVM restent
des arguments ou variables Compose ordinaires. Relancer le générateur après
toute modification des accès S3; en cas d’erreur, ne pas démarrer le service.

Le contrat de chemin a été vérifié dans le [`Containerfile`](https://github.com/Peergos/web-ui/blob/v1.45.0/Containerfile)
et le [`docker-entrypoint.sh`](https://github.com/Peergos/web-ui/blob/v1.45.0/docker-entrypoint.sh)
du tag `v1.45.0`: l’image déclare `PEERGOS_PATH=/opt/peergos/data` et
l’entrypoint transmet à Java les arguments Compose. Compose ne contient ici
que des arguments non secrets. Le [`Args.java` du sous-module épinglé](https://github.com/Peergos/Peergos/blob/9de7934d65a9cd6460468ce1cafae87808128667/src/peergos/server/util/Args.java)
résout `config` sous `$PEERGOS_PATH` et applique l’ordre paramètres de
commande, fichier, environnement. Son parseur de lignes exige exactement un
`=`; le générateur refuse les identifiants contenant ce caractère au lieu de
produire un fichier ambigu. Ne pas inventer un argument `-config`.

Compose lit par défaut le `.env` à la racine du projet quand les commandes sont
lancées depuis ce dossier. Le fichier fournit une seule source pour les valeurs
d’interpolation utilisées par la stack et par les serveurs preview. Il est
possible de préciser explicitement le fichier avec `--env-file .env`; les
variables du processus shell ont priorité sur les valeurs du fichier. Les
serveurs preview appliquent la même priorité, puis leurs options CLI prévalent
sur le processus et `.env`. Cette organisation reprend le concept de source
de configuration et d’overrides documenté par [Docker Compose](https://docs.docker.com/compose/how-tos/environment-variables/variable-interpolation/);
aucun code ni extrait de cette documentation n’est repris.

Valider la configuration sans démarrer de conteneur ni afficher le modèle
résolu, qui peut contenir des valeurs sensibles :

```sh
docker compose --env-file .env config --quiet
```

Après validation indépendante des images, du domaine, du bucket et des options
Peergos, les commandes d’exploitation sont :

```sh
docker compose --env-file .env up -d
docker compose --env-file .env down
```

Les variables `PUBLIC_BIND_HOST`, `CADDY_HTTP_PUBLISHED_PORT`,
`CADDY_HTTPS_PUBLISHED_PORT` et `PEERGOS_P2P_PUBLISHED_PORT` déterminent les
interfaces et ports côté hôte. Les ports dans les conteneurs restent fixes
(`80`, `443`, `4001`); le port HTTP Peergos interne `8000`, son interface
`0.0.0.0` et la cible Caddy `peergos:8000` sont conservés comme contrats de
service. Les chemins `PEERGOS_DATA_DIR`, `CADDY_DATA_DIR` et
`CADDY_CONFIG_DIR` sont des chemins hôte relatifs à la racine Compose par
défaut; les points de montage dans les conteneurs restent fixes.
Le lanceur Peergos a des plafonds durs absolus configurables :
`PEERGOS_MEMORY_LIMIT` (RAM, défaut `1536m`) et `PEERGOS_CPU_LIMIT` (défaut
`2.0`). Il demande `memory.swap.max=0` directement en cgroup v2 et vérifie le
readback effectif; si la fonctionnalité manque ou si la valeur diffère, il
refuse le démarrage. `PEERGOS_MEMORY_SWAP_LIMIT` reste dans `.env.example`
uniquement pour la voie Docker Compose historique, où `2g` avec `1536m` RAM
permet jusqu’à `512m` de swap; cette voie est statique et ne garantit ni
adaptation ni zéro swap. Le runner Podman adaptatif ignore cette variable et
exige le readback `memory.swap.max=0`. Cette borne s’applique au cgroup Peergos
uniquement; elle n’empêche pas le host ni les autres processus d’utiliser du
swap. Les contrôles de ressources rootless exigent cgroups v2.

Au démarrage, le hard budget RAM est le plus petit entre le hard cap configuré
`PEERGOS_MEMORY_LIMIT` et `PEERGOS_RESOURCE_SHARE_PERCENT` (défaut 30 %) de
`MemAvailable`. Le minimum configuré `PEERGOS_RESOURCE_MEMORY_MIN` (256 MiB
dans le profil d’essai) s’applique uniquement à ce `memory.max`: si le budget
hard ou la marge du cgroup parent est plus bas, le runner refuse le démarrage.
Le seuil n’impose aucune allocation minimale à Peergos et ne prouve pas qu’il
démarre complètement, reste stable ou fournisse un débit utile.

La limite soft initiale `memory.high` est calculée séparément avec le palier
host swap mesuré pendant le préflight, puis bornée par le hard `memory.max` :
30 % à `≤64 KiB/s`, 28 % à `>64–512 KiB/s`, 20 % à `>512–1024 KiB/s` et 15 %
au-dessus de `1024 KiB/s`; la part retenue ne dépasse jamais la part hard
configurée. Un budget `memory.high` inférieur à 256 MiB reste accepté si le
hard memory budget atteint le minimum. Par exemple, à `MemAvailable=1845 MiB`
avec la part configurée de 30 % et le palier de swap 15 %, les budgets calculés
sont `memory.max=553 MiB` et `memory.high=276 MiB` (arrondis vers le bas). Un
soft high de 150 MiB sous un hard max de 300 MiB est aussi permis; un hard max
de 255 MiB reste refusé au seuil de 256 MiB.

Les compteurs swap absents, invalides ou décroissants restent une erreur
fail-closed; la pression host swap règle uniquement le `memory.high` initial,
pas le hard `memory.max`, le quota CPU ou le swap global de l’hôte. La
spécification recommande 2 GiB de mémoire totale Peergos/JVM pour un usage
normal; le hard cap de 1536 MiB de `.env.example` reste inférieur à cette
recommandation et n’est pas relevé par ce cycle. Pour le CPU, le quota initial
reste le plus petit entre
`PEERGOS_CPU_LIMIT` et le plus élevé de
`PEERGOS_RESOURCE_SHARE_PERCENT × CPU idle mesuré` et
`PEERGOS_RESOURCE_CPU_MIN` (0,01 CPU). Ce plancher de survie peut dépasser la
part idle retenue lorsque presque rien n’est disponible; l’état
`cpu_floor_applied` le signale. Il ne garantit pas une opération utile.
La fenêtre de mesure
de démarrage est réglée par `PEERGOS_RESOURCE_SAMPLE_SECONDS` (10 secondes par
défaut); l’intervalle de contrôle runtime est 15 secondes par défaut.

Après le readback initial des limites cgroup dures et de `memory.swap.max=0`,
le runner lance `tools/peergos_resource_controller.py` dans l’unité transitoire
`guuu-peergos-resource-controller-<12 premiers caractères de l’ID Podman>` via
`systemd-run --user`.
Un marqueur de readiness mode 0600 dans `XDG_RUNTIME_DIR` lie le runner au
contrôleur. Sa readiness confirme le démarrage du contrôleur et les readbacks
cgroup initiaux; elle ne sonde pas l’endpoint HTTP Peergos. Le délai par défaut
est 45 secondes, configurable jusqu’à 300 secondes et indépendant de
l’intervalle d’actualisation. Si l’installation ou la readiness échoue, le
runner arrête uniquement le conteneur fraîchement créé; le contrôleur s’arrête
quand le conteneur n’est plus `running`. À chaque
`PEERGOS_RESOURCE_UPDATE_SECONDS`, le contrôleur recalcule le budget mémoire
avec la valeur courante de `MemAvailable`; il ne relit pas les compteurs swap
host (`/proc/vmstat`). Les paliers swap host ne déterminent la part mémoire
qu’au préflight de démarrage. En runtime, le contrôleur règle
`memory.high` à partir de la part configurée de `MemAvailable`. Pour éviter
de récupérer en boucle la mémoire déjà utilisée par la JVM, il conserve au
minimum l’usage courant et ajoute au plus 32 MiB de marge, dans la limite de
cette part disponible et de `memory.max`. La cible ordinaire reste utilisée
si elle est supérieure. En cas de disponibilité nulle, aucune marge nouvelle
n’est ajoutée. Le plafond dur et le readback `memory.swap.max=0` restent vérifiés.
Le quota CPU reste `max(0,01 CPU, PEERGOS_RESOURCE_SHARE_PERCENT × CPU idle)`
sous le plafond dur; les paliers host-swap ne le réduisent pas. Il
applique `memory.high` aux cgroups validés et `cpu.max` via `podman update`,
puis relit les contrôles cgroup effectifs. Il ne réduit
jamais `memory.max` sous un processus vivant. Si le quota de survie CPU
dépasse le quota proportionnel, `cpu_floor_applied` le rend visible. Les états
`memory_high_below_startup_minimum` et `memory_high_below_current` signalent
que le quota soft est sous le seuil initial ou l’usage présent; reclaim et
throttling peuvent ralentir Peergos au point qu’aucune opération utile ne soit
garantie.
Ces contrôles ne limitent pas les processus hors du conteneur et les délais de
réaction dépendent de l’hôte.

Le cycle 117 vérifie en régime stable l’identité du processus et des cgroups
depuis les interfaces locales du noyau. La capture initiale utilise les
diagnostics Podman et systemd. Une identité ou une limite impossible à
vérifier entraîne un arrêt ciblé. Une mise à jour CPU au résultat incertain
n’est pas répétée. Les détails et les conditions de reprise figurent dans
`QA_CYCLE117.md`.

Pour un essai Peergos rootless, `tools/run_peergos_podman.py` utilise Podman
directement; il ne lance ni Compose ni Caddy. Avant le démarrage, le lanceur
utilise la même image épinglée avec `--pull=never --network none`, les plafonds
calculés, `--cgroup-conf=memory.swap.max=0` et `--entrypoint cat` pour lire les
fichiers cgroup. Cette sonde éphémère ne monte aucun volume, ne reçoit aucun
environnement ni fichier de configuration et ne peut pas joindre S3. Si les
valeurs effectives de `memory.max`, `memory.high`, `memory.swap.max` ou
`cpu.max` ne correspondent pas aux plafonds/budgets calculés, le serveur
Peergos n’est jamais lancé. Après son démarrage, le lanceur relit les mêmes
valeurs et s’arrête gracieusement si les limites effectives diffèrent. Le
contrôleur runtime arrête le conteneur identifié si les contrôles nécessaires
ne peuvent plus être vérifiés ou si une mise à jour reste incertaine.

Le lanceur transmet à Peergos seulement l’image, le domaine, les options
non secrètes, le chemin de données et les plafonds. Les paramètres S3 ne sont
jamais passés en arguments ou variables d’environnement : ils sont générés dans
`PEERGOS_DATA_DIR/config` en mode `0600` juste avant le serveur. Le mode normal
refuse un fichier de config existant non régulier ou qui n’appartient pas à
l’utilisateur en mode `0600`, un nom de conteneur ou port déjà pris, un hôte
qui n’est pas rootless/cgroups v2, une mesure CPU/swap absente ou invalide, un
budget RAM ou une marge du cgroup parent sous `PEERGOS_RESOURCE_MEMORY_MIN`,
ou un readback différent de `memory.swap.max=0`. Les mesures host swap-in/out
réduisent la part du budget mémoire selon les paliers décrits ci-dessus; elles
ne modifient pas le quota CPU et ne provoquent pas seules un refus si le budget
RAM minimal et la limite swap du cgroup Peergos restent viables. Ce contrôle ne
promet pas que le host n’utilise pas le swap ailleurs.

Générer d’abord le fichier privé (cette commande n’affiche pas son contenu),
puis faire un `--dry-run` strictement en lecture seule. Celui-ci exige une
config existante en mode `0600` qui correspond au `.env`, ne vérifie pas la
disponibilité du port HTTP de test et n’écrit aucun fichier ou conteneur :

```sh
python3 -B tools/build_peergos_config.py
python3 -B tools/run_peergos_podman.py --dry-run
```

Pendant la fenêtre d’essai, les deux publications HTTP doivent pointer vers le
même listener Peergos `:8000` dans le conteneur : `10.8.0.4:8888` pour l’UI
(`PEERGOS_WEB_PUBLISHED_HOST/PORT`) et `10.8.0.4:3333` comme accès direct
optionnel à l’API (`PEERGOS_API_PUBLISHED_HOST/PORT`). Ces valeurs sont les
défauts sûrs de `.env.example`; la publication `:3333` n’est pas le serveur
API Preview. Ne pas démarrer `preview_api` pendant cet essai.

Avant le cutover, identifier précisément les processus qui possèdent les ports
`8888` et `3333`, puis arrêter proprement uniquement les serveurs Preview
confirmés. Le runner vérifie les conflits et refuse de démarrer si un port est
occupé; il ne termine, ne redémarre ni ne restaure aucun listener. Ne pas lancer
Caddy : ce runner ne configure pas Caddy, TLS ou DNS. Le nom de conteneur est
configurable avec la clé optionnelle `PEERGOS_CONTAINER_NAME`; son défaut est
`guuu-peergos-runtime-test`, distinct du nom historique `guuu-peergos-test`.
Le runner échoue si le nom configuré existe déjà. Il ne renomme ni ne supprime
aucun ancien conteneur, volume ou objet S3; en cas de collision, choisir un nom
inutilisé sans toucher aux ressources existantes. Démarrer l’instance isolée
avec :

```sh
python3 -B tools/run_peergos_podman.py
```

Les Custom Apps conservent leur API réelle same-origin à
`/peergos-api/v0/` sur l’origine `guuu.fr`, assurée par le contexte Peergos et
son Service Worker; ne pas les reconfigurer vers `api.guuu.fr`. Le second
mapping ne fait que publier le même port Peergos `:8000` sur un autre port
hôte; ce n’est pas un serveur API distinct. Le mapping ne prouve ni le
routage DNS/VPN ni l’hôte transmis par le proxy. Vérifier ce domaine séparément
avec des requêtes `GET`/`HEAD` non authentifiées vers une route publique, sans
ouvrir de grant ni appeler de route de fichier; ne pas en déduire que les
Custom Apps peuvent s’en servir.

Le contrôle de production du 14 décembre 2026 a observé une requête qui
atteignait Peergos avec `Host: 10.8.0.4:3333`; le serveur l’a refusée, car cet
hôte ne figure pas dans sa liste autorisée. Avec `PEERGOS_DOMAIN=guuu.fr`,
l’interface Peergos accepte le domaine public et ses sous-domaines, mais le
proxy doit transmettre le `Host` public reçu (`guuu.fr` ou `api.guuu.fr`) au
lieu de le remplacer par l’adresse et le port amont. Le mapping vers
`10.8.0.4:8888` ou `10.8.0.4:3333` ne remplace pas cette exigence. Ne pas
élargir l’allowlist Peergos à des hôtes arbitraires pour contourner ce refus.
Ce constat concerne la vérification d’hôte de l’interface et ne valide pas les
routes API Peergos sur le sous-domaine.

Les ports P2P restent liés à `PUBLIC_BIND_HOST:PEERGOS_P2P_PUBLISHED_PORT` en
TCP et UDP (défaut `0.0.0.0:4001`). Après un démarrage et des validations de
bases réussis, Peergos peut rester actif pour l’utilisateur sous ses plafonds
cgroup. Si l’essai doit être arrêté ou bloqué après démarrage, arrêter
gracieusement uniquement le conteneur lancé, en utilisant exactement la valeur
de `PEERGOS_CONTAINER_NAME` (défaut ci-dessus) :

```sh
podman stop --time 10 guuu-peergos-runtime-test
```

Si le nom a été remplacé, substituer sa valeur configurée. Ne supprimer ni un
ancien conteneur, ni le volume Peergos, ni les objets S3, y compris les objets
éventuellement partiels; le runner ne restaure pas les serveurs Preview
automatiquement.

Le support de `memswap_limit` par Docker Compose décrit ci-dessus ne garantit
pas le même comportement avec `podman-compose` 1.6.0 : cette version ignore ce
champ. Utiliser le lanceur Podman direct ci-dessus pour cet essai, puis vérifier
les trois fichiers cgroup effectifs avant tout transfert média. Aucun objet
S3 partiel ne doit être effacé en cas d’arrêt.

Avant tout upload de média volumineux, vérifier dans le conteneur la limite
cgroup v2 de swap et consulter ses budgets mémoire/CPU effectifs. Les valeurs
de `memory.max`/`cpu.max` dépendent désormais du budget initial mesuré et ne
doivent pas être comparées aux plafonds fixes plutôt qu’au calcul du runner.
La valeur effective exigée de `memory.swap.max` reste `0` :

```sh
podman exec <conteneur-peergos> sh -c 'cat /sys/fs/cgroup/memory.max /sys/fs/cgroup/memory.high /sys/fs/cgroup/memory.swap.max /sys/fs/cgroup/cpu.max'
```

Si ces fichiers sont absents, indiquent `max`, `memory.swap.max` n’est pas `0`
ou leur valeur ne correspond pas au budget/controller reporté, arrêter
Peergos et refuser le test média jusqu’à ce que le runtime applique les
limites. Le réglage JVM utilise `JAVA_TOOL_OPTIONS`. Le runner borne `-Xmx`
par le minimum du plafond configuré, de la moitié de `memory.max` et de
75 % du `memory.high` initial, arrondi vers le bas au Mio. Il refuse un heap
inférieur à 64 Mio. `-Xms` est borné par la valeur configurée et le quart de
`-Xmx`, arrondi au Mio. `ActiveProcessorCount` est borné par la valeur
configurée et le quota CPU arrondi vers le bas, avec un minimum de 1. Dans le
scénario synthétique à 1845 MiB
`MemAvailable`, le hard calculé à 30 % est `memory.max=553 MiB`, tandis que le
palier swap host de 15 % donne un `memory.high` initial de 276 MiB; le runner
calcule un plafond de heap de 207 MiB avant application du plafond configuré
et au moins un processeur Java. Le
readback `memory.swap.max=0` reste exigé. La mémoire restante hors heap est une
marge arithmétique, pas une mesure de RSS ni une garantie de mémoire suffisante.
Metaspace, piles de threads, buffers directs, bibliothèques natives et autres
allocations JVM sont aussi comptés dans le cgroup et peuvent faire atteindre
`memory.max`; une OOM du conteneur peut interrompre Peergos. Un budget calculé
de 255 MiB est refusé avec un plancher de 256 MiB. `-XX:ActiveProcessorCount`
reste au moins 1 même avec le quota CPU de survie de 0,01; ce quota peut
dépasser la part idle et ne garantit aucune opération utile. L’image Peergos
lit `JAVA_TOOL_OPTIONS`, pas `JAVA_OPTS`.

Le hard cap, la limite swap du cgroup Peergos et l’adaptation restent des
garde-fous du seul conteneur; ils ne garantissent pas que le host n’utilise
pas le swap ailleurs, que le reste du host reste stable ni qu’un transfert
survive à une pression mémoire. `memory.high` peut descendre sous 256 MiB et
ralentir Peergos par reclaim; il ne remplace pas `memory.max`, qui demeure
stable pendant le service. Le noyau documente qu’un dépassement de
`memory.high` entraîne pression/reclaim sans OOM immédiat garanti, alors qu’un
`memory.max` atteint sans reclaim suffisant peut provoquer l’OOM killer dans le
cgroup. Si le plafond dur est atteint, la JVM ou le runtime peut interrompre
le transfert et Peergos peut redémarrer; les données partielles chiffrées dans
S3 doivent alors être vérifiées avant toute reprise, jamais supprimées
automatiquement. Contrôler
les mesures et les readbacks cgroup avant un essai média. `JAVA_TOOL_OPTIONS`
est visible dans la configuration du conteneur; ne jamais y placer de secret.

Le profil compact de reprise peut être demandé dans la configuration privée
avec `JAVA_TOOL_OPTIONS=-Xms48m -Xmx192m -XX:ActiveProcessorCount=2`.
Le runner peut abaisser ces valeurs selon les budgets calculés. Cette demande
ne garantit ni la mémoire totale du processus ni la stabilité du service.
Ne pas modifier la configuration de production ou relancer un transfert pour
reproduire le profil. Pour vérifier le calcul sans runtime, lancer les tests
hermétiques avec `python3 -B tools/run_validation.py`.

Les valeurs de `.env` peuvent remplacer temporairement celles du fichier lors
de l’appel à Compose. Le plafond de ressources s’applique uniquement au
conteneur Peergos; il ne limite ni le navigateur, ni les autres processus de
l’hôte.

### Observations de validation basse mémoire — Cycle 74

Trois tentatives réelles n’ont pas produit de service HTTP joignable. La
première avait `memory.max=memory.high=288 MiB`, `memory.swap.max=0` et deux
CPU; Peergos a fini `exit=137`, `OOMKilled=true` pendant le démarrage. Le second
essai, après séparation des plafonds, a utilisé `memory.max=413 MiB`,
`memory.high=206 MiB`, `memory.swap.max=0` et deux CPU; les vérifications
initiales runner/controller ont passé, puis Peergos a fini `exit=137`,
`OOMKilled=false` après 27 s. Le troisième, au palier mémoire 28 %, a lu
`memory.max=679477248 B` (~648 MiB), `memory.high=634388480 B` (~605 MiB),
`memory.swap.max=0` et deux CPU; il était running au premier contrôle puis a
fini `exit=143`, `OOMKilled=false` 18 s plus tard. Le journal kernel consulté
ne montrait pas d’OOM pour les deux derniers essais; le dernier événement
Podman ne fournit pas la source du signal.

Les journaux bruts n’ont pas été publiés. Les extraits sanitisés contenaient
des classes d’exception Java et des erreurs S3 génériques, sans statut HTTP ou
code S3 standard exploitable. Aucun marqueur explicite `PutObject` n’a été
observé; cela ne prouve pas l’absence d’opération interne. Le contrôle
documentaire du paramètre S3, sans afficher sa valeur, a constaté une forme
hostname seule; la documentation Peergos expose `s3.region.endpoint` comme
paramètre d’endpoint et IDrive publie un endpoint régional hostname pour Paris.
Cette correspondance documentaire ne prouve ni connectivité ni authentification
S3 et n’explique pas l’arrêt.

Les trois conteneurs de test sont arrêtés mais conservés; aucun `rm` ou
effacement de volume n’a été exécuté, la configuration/les volumes restent
préservés et le conteneur legacy n’a pas été modifié. Les GET/HEAD anonymes vers
`10.8.0.4:8888` et `10.8.0.4:3333` ont expiré (curl code 28); `guuu.fr` et
`api.guuu.fr` ont retourné 521. Aucun login, création de compte/grant, upload,
test objet, accès S3 direct ni média n’a été utilisé. Peergos a toutefois
démarré avec la configuration S3 existante; les effets internes éventuels sur
le bucket ne sont pas vérifiés. Le Cycle 74 est **BLOCKED** : cause racine
complète non établie; reprise lorsque `MemAvailable` soutenue atteint au moins
2.56 GiB pour un hard de 768 MiB à 30 %, la marge parent atteint 768 MiB et les
routes redeviennent joignables. Ces seuils ne garantissent pas un service utile.
Voir [`QA_CYCLE74.md`](QA_CYCLE74.md).

## Limites des outils média

Les variables `MEDIA_FFMPEG_THREADS`, `MEDIA_FFMPEG_CPU_QUOTA_PERCENT`,
`MEDIA_FFMPEG_TIMEOUT_SECONDS`, `MEDIA_MAX_INPUT_BYTES` et
`MEDIA_MAX_OUTPUT_BYTES` bornent le traitement local par FFmpeg. L’exemple
utilise un thread FFmpeg. `MEDIA_FFMPEG_CPU_QUOTA_PERCENT=30` est un plafond,
pas une allocation fixe; sa plage est de 1 à 30 %. Le runner échantillonne la
capacité CPU idle de l’hôte à intervalles d’au moins cinq secondes et limite
la tâche à au plus 30 % de la capacité idle mesurée, avec un plafond dur de
30 % d’un cœur. Il réduit le `CPUQuota` du cgroup selon l’échantillon; lorsque
la capacité cible tombe à zéro, il gèle le scope jusqu’à un échantillon
utilisable. La vérification du quota ou de l’état gelé échoue en mode fermé si
le contrôle effectif ne correspond pas à la cible. Le quota reste indépendant
du nombre de threads. Il ne plafonne pas le conteneur Peergos ni les autres
processus. Entre deux échantillons, la charge de l’hôte peut évoluer : le
contrôle a donc un délai de réaction d’au moins la cadence d’échantillonnage et
ne promet pas une connaissance CPU instantanée. Le délai par défaut est de
deux heures (quatre heures au maximum accepté par l’outil), avec 20 Gio par
entrée et 30 Gio par sortie. Le traitement ne charge pas volontairement
l’entrée complète en mémoire; les limites de taille protègent aussi le temps
de calcul et l’espace de travail. Un dépassement arrête le travail et supprime
la sortie temporaire, sans modifier la source.

La file d’import du Media Center conserve une seule tâche et un seul bloc en
vol, limité à 1 Mio. `MEDIA_UPLOAD_DUTY_CYCLE_PERCENT` vise 30 % par défaut et
est borné publiquement à 1–30 %; il s’agit d’un plafond par onglet que le contrôleur
adaptatif peut seulement abaisser. Il utilise le retard des temporisateurs de
la boucle événementielle comme signal indirect : plus de 50 ms divise le
plafond par deux jusqu’à 1 %; il ne remonte que d’un point après 30 secondes
cumulées de sommeil réactif, sans dépasser le plafond configuré de 30 %. La temporisation
coopérative conserve pause/arrêt réactifs; la progression ne valide que les
blocs confirmés par le serveur. Cette mesure ne lit pas la charge CPU globale
ni l’utilisation CPU réelle de l’onglet. Elle peut aussi réagir au throttling
d’arrière-plan ou à la charge de l’event loop; elle ne constitue pas un
plafond OS ni une garantie de partage CPU.

Le téléverseur natif intégré de Peergos s’exécute dans le navigateur de
l’utilisateur et ne passe pas par la file Media Center : ni son `.env`, ni le
contrôleur de duty cycle de nos onglets, ni les cgroups du CLI ne le contrôlent.
Les indices `navigator.deviceMemory` et `navigator.hardwareConcurrency` sont
approximatifs, limités ou choisis par le navigateur; l’event-loop lag reste
le seul signal d’activité locale mesuré par la file. Ces valeurs ne mesurent
pas la charge d’autres onglets ou processus et ne constituent pas une limite
CPU/RAM OS. Le téléverseur natif Peergos n’est donc pas plafonné par ces
changements.

L’exécution FFmpeg WASM de Clip Studio reste suspendue fail-closed jusqu’à ce
qu’un budget adaptatif soit conçu et testé. Les plafonds existants d’entrée /
sortie (32/64 Mio) et de durée ne bornent ni le CPU ni la mémoire totale du
navigateur. `ffmpeg.exec` travaille de façon synchrone dans son worker; le code
ne peut ni abaisser le quota ni suspendre ce calcul au milieu de l’appel.
Le Cycle 33 n’a pas réactivé la conversion depuis le navigateur. Les
conversions Clip restent manuelles via le CLI local `ingest-media.py`, qui
applique le quota natif adaptatif vérifié.

Clip Studio et la file d’import du Media Center sont des applications statiques
isolées dans Peergos et ne doivent jamais télécharger ni lire `.env`. Leurs
seules valeurs publiques autorisées sont `MEDIA_CLIP_INPUT_MAX_BYTES`,
`MEDIA_CLIP_OUTPUT_MAX_BYTES`, `MEDIA_CLIP_TIMEOUT_SECONDS`,
`MEDIA_UPLOAD_CHUNK_BYTES`, `MEDIA_UPLOAD_DUTY_CYCLE_PERCENT`,
`MEDIA_UPLOAD_MAX_FILES` et `MEDIA_UPLOAD_MAX_BYTES`. Le quota cgroup natif
n’est pas publié dans JavaScript. Avant de créer le paquet destiné à Peergos après une
modification de ces valeurs, générer `media-limits.generated.js` à partir de
cette liste blanche :

```sh
python3 tools/build_public_media_config.py
```

Le générateur accepte uniquement des entiers validés, écrit un petit objet
`window.PEERGOS_MEDIA_LIMITS` dans les dossiers Clip Studio et Media Center,
et ne copie aucune autre valeur de `.env`. Il continue d’accepter la valeur
historique de bloc jusqu’à 5 Mio, mais borne la valeur publiée à 1 Mio; une
ancienne configuration ne peut ainsi agrandir les blocs. Si une ancienne
configuration n’a pas encore `MEDIA_UPLOAD_DUTY_CYCLE_PERCENT`, le générateur
utilise le défaut prudent de 30 %. Il accepte une valeur locale historique
dans la plage 1–50, mais borne toujours la valeur publiée à 30 %; une valeur
hors de 1–50 est refusée. Les deux fichiers générés sont
ignorés par Git. Ils ne sont pas requis pour tester le contrat statique P3 ni
pour lancer l'application en développement : le test vérifie que le HTML
référence le chemin public attendu, mais ne confond pas cette référence avec
un fichier source. Les valeurs codées par défaut côté interface restent
prudentes si le fichier généré manque ou contient une configuration invalide;
elles ne constituent pas une lecture dynamique de `.env`.

## Cycle 35 — aucun contrat de jobs média persistant

`.env.example` fixe des plafonds pour le conteneur Peergos et pour le processus
FFmpeg local; il ne définit aucun chemin temporaire, quota de disque agrégé,
réserve disque, nombre de jobs en attente, durée de rétention, base de jobs ou
service HTTP de conversion. Les plafonds RAM/cgroup du CLI et les limites
d’entrée/sortie par fichier ne bornent pas l’espace cumulé occupé par des jobs
persistants. Les plafonds CPU/RAM du conteneur Peergos ne s’appliquent qu’à ce
conteneur; ils ne créent pas un quota pour un service absent. La file Media
Center est une file d’upload dans le navigateur, pas une file de traitement ou
un registre de jobs sur le serveur.

L’application cliente appelle `/peergos-api/v0/grants/` en same-origin, mais
la spécification décrit cette route comme interceptée par le Service Worker;
sa réponse `grantId/write/...` est un identifiant/chemin de grant, pas un
credential signé. Aucun format de session/cookie, mécanisme d’introspection ou
contrôle serveur du propriétaire et du droit d’écriture du grant n’est
documenté. Caddy route le domaine vers Peergos uniquement. Ajouter un path
matcher ou appeler directement `/peergos-api/v0/grants/` depuis un processus
interne ne garantit pas la même interception par le Service Worker et ne
fournit pas d’identité vérifiable. `Origin`, CORS et CSRF protègent des
frontières de requête différentes; aucun ne prouve à lui seul l’identité, la
propriété d’un job ou l’autorisation d’un grant.

Sans principal vérifié, un service peut tout au plus compter globalement ses
ressources : il ne peut pas attribuer une file par utilisateur, autoriser les
lectures/annulations/résultats, ni relier sûrement le résultat au grant de son
propriétaire. `grantId` fourni par le navigateur ne suffit pas. Le service doit
rester absent et Clip Studio fail-closed jusqu’à ce qu’un contrat prouve :

- une session Peergos vérifiée côté serveur ou une délégation courte liée à
  l’identité, avec validation serveur du droit de lecture/écriture; l’identifiant
  d’un job est aléatoire mais ne remplace jamais l’autorisation;
- des transitions de job durables et atomiques, un propriétaire enregistré et
  revérifié pour état, annulation et résultat, une seule conversion active,
  une file bornée avec rejet `busy` et, après identification, des quotas par
  principal;
- un répertoire privé par job, streaming avec contre-pression et limite d’octets
  sans tamponner tout le média en RAM, quota disque par job et global, réserve
  d’espace libre, et une politique de TTL/nettoyage après état terminal, erreur,
  redémarrage ou annulation; ces limites ne sont pas présentes dans
  `.env.example` et ne sont donc pas configurées ici;
- un cgroup vérifié par tâche, avec les plafonds natifs déjà documentés,
  annulation idempotente qui confirme l’arrêt même si le scope est gelé, puis
  suppression des temporaires;
- un résultat livré uniquement à son propriétaire. Pour éviter de stocker une
  capacité Peergos côté service, le premier contrat devrait renvoyer le flux au
  client authentifié et laisser Peergos valider l’écriture via le Service
  Worker/grant courant. Toute écriture directe du service doit vérifier la
  même session et l’autorisation du grant côté Peergos, sans stocker de
  credential réutilisable.

Aucune variable de configuration, route, base ou modification Compose/Caddy
n’est ajoutée pour une API qui n’existe pas.

Les suites reproductibles ne dépendent ni d'un `.env` local ni d'un artefact
ignoré. Depuis la racine du dépôt, le test P3 peut être lancé sur un checkout
propre :

```sh
node --test peergos-mediacenter/tests/phase3.test.cjs
python3 -m unittest discover -s tests/phase5 -p 'test_public_media_config.py' -v
```

Le test du générateur lui passe explicitement `.env.example` et deux destinations
dans un répertoire temporaire; il contrôle les valeurs publiques numériques,
la stabilité de la sortie et l'absence de valeurs non allowlistées. Il ne lit
jamais `.env` et ne crée rien dans les assets des applications. Le test P3 garde
la vérification des références HTML locales et autorise uniquement la référence
au chemin généré prévu sans exiger que le fichier soit présent. Le générateur
réel reste à exécuter avant le packaging si les limites publiques locales ont
été changées.

Les serveurs preview sont des processus indépendants de Compose et lisent les
valeurs preview du même `.env` sans exécuter son contenu. Depuis la racine :

```sh
PYTHONDONTWRITEBYTECODE=1 python3 -B tools/preview_server.py
PYTHONDONTWRITEBYTECODE=1 python3 -B tools/preview_api.py
```

Par exemple, une variable de processus peut remplacer l’interface et une option
CLI peut remplacer le port :

```sh
PREVIEW_STATIC_HOST=127.0.0.1 python3 -B tools/preview_server.py --port 8889
PREVIEW_API_HOST=127.0.0.1 python3 -B tools/preview_api.py --port 3334
```

Les origines UI/API, le préfixe API et le dossier d’état du preview sont
centralisés dans les clés `PREVIEW_UI_ORIGIN`, `PREVIEW_API_ORIGIN`,
`PREVIEW_API_BASE_PATH` et `PREVIEW_API_STATE_DIR`. La base API, la CSP et
l’origine CORS sont dérivées de ces valeurs par les scripts. Les valeurs de
preview prêtes à l’emploi de `.env.example` ne remplacent pas la configuration
de production Peergos; l’état API par défaut reste hors du dépôt sous
`/tmp/guuu-preview-api`.

Compose ne transmet pas les identifiants S3 dans `command:` ni dans
`environment:`. Le générateur les écrit dans le fichier local
`PEERGOS_DATA_DIR/config`, mode `0600`, ignoré par Git. Les utilisateurs ayant
accès au compte système propriétaire, au volume monté ou au runtime peuvent
toutefois lire ce fichier; restreindre l’accès à l’hôte et au socket/runtime
Docker/Podman. Ne jamais afficher le contenu de `config`, les valeurs de `.env`
ni le modèle complet de `docker compose config`. La validation recommandée
reste `docker compose --env-file .env config --quiet`.

Le fichier `.gitignore` exclut `.env` ainsi que les répertoires d’état. Vérifier
`git status --ignored` avant chaque commit et ne jamais ajouter un fichier
d’environnement réel, un secret, ni les données persistantes au dépôt.

## TLS et sous-domaines d’applications

Les Custom Apps Peergos nécessitent HTTPS sur leurs sous-domaines wildcard.
Un certificat public pour `*.domaine` requiert normalement un challenge ACME
DNS-01. L’image officielle `caddy:2-alpine` ne fournit pas automatiquement les
modules DNS de fournisseurs tiers. La directive `tls { dns <provider> ... }`
de la spécification ne fonctionnera que si Caddy a été compilé avec le module
correspondant et si son API/token DNS est injecté de façon sûre. Il faut donc
choisir le fournisseur, construire ou obtenir une image Caddy vérifiée avec
ce module, limiter le token à la zone nécessaire, et tester la configuration
avant toute exposition publique. Le challenge HTTP-01 standard ne permet pas
d’émettre un certificat wildcard.

### Navigation entre les apps

La prévisualisation sert les huit interfaces sous une même origine : le Media
Center à `/`, puis PDF Studio, Kanban, Clip Studio, Agenda, Podcaster, Comic
Reader et Wiki sous `/apps/<slug>/`. Les liens de navigation peuvent donc être
des chemins relatifs à l’origine courante, sans domaine codé en dur. La clé
`PREVIEW_UI_ORIGIN` configure l’origine CORS de la prévisualisation; elle ne
configure ni préfixe de chemin UI ni URL par app.

En déploiement, le manifeste d’une Custom App décrit son nom et ses permissions,
pas l’URL des autres apps. Si Peergos attribue à chaque app une origine ou un
sous-domaine distinct, un lien relatif reste sur l’origine de l’app courante et
ne découvre pas les URLs des autres apps. La navigation croisée n’est alors
garantie que si un routeur commun publie les mêmes chemins ou si un mapping
d’URLs par app est fourni par l’opérateur. Cette prévisualisation ne prouve pas
que des URLs d’apps séparées sont disponibles en production.

Ne pas rendre le port HTTP Peergos accessible directement depuis Internet.
Terminer TLS au proxy et transmettre le trafic au service sur le réseau privé
des conteneurs. Les appels réseau externes des Custom Apps restent soumis à
leur CSP et ne doivent pas être activés pour contourner cette architecture.
La CSP du navigateur ne contrôle pas les échanges WebRTC : n’installer que des
Custom Apps de confiance et examiner leurs permissions et leur code avant
l’installation.

## Vérification préalable au déploiement

Dans un environnement d’exploitation distinct, valider le manifeste Compose,
la configuration Caddy et les options de démarrage de l’image choisie avant
tout lancement. Vérifier ensuite DNS, certificat apex et wildcard, accès S3,
permissions des volumes, journaux ne contenant pas de secrets et procédure de
restauration. Ces opérations n’ont pas été effectuées dans ce dépôt; aucun
serveur Peergos, bucket S3 ou nom DNS réel n’est disponible pour les vérifier.

## Sauvegarde, restauration et reprise

Ne pas considérer la persistance des montages Compose comme une sauvegarde.
Avant la mise en production, choisir les objectifs de perte de données (RPO),
le délai de reprise (RTO), la rétention, les responsables et les supports de
sauvegarde; ces choix ne sont pas définis par ce dépôt.

La reprise doit couvrir les composants qui forment ensemble un état cohérent :

- `PEERGOS_DATA_DIR`, qui contient l’état local Peergos et son fichier `config`;
- le bucket S3 configuré, qui contient le blockstore si le mode S3 est activé;
- `CADDY_DATA_DIR` et `CADDY_CONFIG_DIR`, montés respectivement sur `/data` et
  `/config` dans Caddy.

La documentation Peergos décrit `PEERGOS_PATH` comme l’emplacement des données
locales et la configuration S3 comme un blockstore distinct. Une copie du seul
répertoire Peergos ou du seul bucket n’est donc pas un plan de reprise complet.
La documentation Caddy précise que `/data` contient notamment les certificats
TLS et les clés privées et que `/config` peut conserver la dernière
configuration active; protéger ces deux répertoires comme des données
sensibles, les rendre persistants et conserver leurs propriétaires/modes utiles
au conteneur.

Avant d’activer des écritures utilisateur, faire valider par le fournisseur S3
la méthode de sauvegarde/versionnage, sa rétention, son chiffrement, ses droits
de restauration et la cohérence temporelle entre les objets S3 et l’état local
Peergos. Ne pas supposer que le versionnage ou la réplication remplace un test
de restauration cohérente. Au moment d’une sauvegarde coordonnée, arrêter
proprement les écritures Peergos, capturer l’état local et utiliser un point de
restauration S3 compatible avec ce même instant; si le fournisseur ne garantit
pas ce point cohérent, ne pas annoncer une reprise testée.

Les archives contenant `.env`, `PEERGOS_DATA_DIR/config`, `/data` Caddy ou des
identifiants de récupération doivent être chiffrées, accessibles uniquement
aux administrateurs désignés et exclues des journaux, tickets et dépôts. Ne
jamais afficher le fichier `config` ou le modèle Compose résolu pendant une
opération de sauvegarde/restauration. Conserver séparément les références
d’images immuables, le Caddyfile et les procédures versionnées permet de
reconstruire la configuration non secrète; ne pas restaurer des clés S3
révoquées ou expirées.

Avant l’ouverture au trafic, effectuer un exercice de restauration dans un
environnement isolé, avec un bucket de test séparé, un compte de test et des
données synthétiques. Vérifier la lisibilité des données restaurées, la
connexion au compte de test, la disponibilité des applications, le certificat
TLS, les permissions effectives des volumes et l’absence de secrets dans les
journaux. Ne jamais attacher le bucket de production à un essai de restauration
et ne jamais tester en écrivant dans un compte ou un domaine réel. Consigner la
date, les versions restaurées, le résultat, le RPO/RTO mesuré et les écarts;
répéter cet exercice selon la politique d’exploitation retenue.

Le dépôt ne fournit pas de sauvegarde automatisée, de restauration
Peergos/S3, de réplication ou de validation de cohérence. L’accès à un
fournisseur S3, un domaine, un compte de test et un environnement de staging
reste nécessaire pour lever ce blocage de préparation production.

Références primaires consultées : [Peergos — Self hosting](https://book.peergos.org/features/self.html),
[Caddy — Conventions et répertoires de données](https://caddyserver.com/docs/conventions),
[Docker — Sauvegarder et restaurer des volumes](https://docs.docker.com/engine/storage/volumes#back-up-restore-or-migrate-data-volumes).
