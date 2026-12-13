# QA — Cycle 74 : démarrage gardé avec un budget mémoire réduit

## État du cycle

Cycle 74 est **BLOCKED** après quatre tentatives runtime sans instance HTTP
utilisable. Les tests de calculs et de code passent, mais les événements
observés n’établissent pas une cause racine unique. Reprise seulement quand le
budget hard soutenu et les routes joignables passent la condition ci-dessous;
cela ne garantira toujours pas une opération Peergos utile.

## Portée et résultat attendu

Le profil d’essai abaisse `PEERGOS_RESOURCE_MEMORY_MIN` à 256 MiB pour autoriser
une tentative de démarrage gardée après calcul du budget disponible et contrôle
de la marge mémoire du cgroup parent. Ce seuil est un profil d’essai/récupération,
pas une estimation de mémoire minimale viable Peergos et pas une promesse de
service utilisable. La spécification recommande 2 GiB de mémoire totale
Peergos/JVM pour un usage normal; le hard cap de 1536 MiB de `.env.example`
reste inférieur à cette recommandation et n’a pas été relevé.

Le hard `memory.max` est au plus le plus petit de `PEERGOS_MEMORY_LIMIT` et du
pourcentage configuré (30 % par défaut) de `MemAvailable`. Le minimum de 256
MiB s’applique uniquement à ce budget hard et à la marge cgroup parente : un
hard calculé à 255 MiB est refusé. L’initial `memory.high` est séparé du hard
et suit le palier swap mesuré au préflight (30/28/20/15 %), borné par
`memory.max`; il peut être inférieur à 256 MiB sans bloquer le démarrage. Par
exemple, avec `MemAvailable=1845 MiB`, share hard 30 % et palier high 15 %, le
calcul donne hard 553 MiB et soft high 276 MiB. Un high de 150 MiB sous hard
300 MiB est accepté. Le CPU conserve son calcul configuré et son plancher
0,01; les paliers swap n’affectent pas le CPU.

Après lancement, le contrôleur peut aussi régler `memory.high` sous 256 MiB :
le noyau applique alors de la pression reclaim/throttling sans garantir un
débit utile. `memory.max` reste le plafond dur fixe pendant la vie du conteneur;
si les allocations du cgroup ne peuvent être reclaimées, le noyau peut
déclencher son OOM killer dans le groupe et interrompre Peergos. Cela ne garantit
ni la stabilité globale du host, ni une disponibilité utile du service.

## Budget JVM synthétique

Le scénario severe synthétique calcule `1845 MiB × 30 % = 553 MiB` pour le
hard `memory.max`, et `1845 MiB × 15 % = 276 MiB` pour le `memory.high` initial,
après arrondi inférieur. Le budget JVM dérive du hard par la règle `Xmx=50 %`
et `Xms` est réduit selon la taille de heap; le nombre de processeurs dépend du
quota CPU calculé. Un budget hard de 255 MiB est refusé; un cas
`hard=300 MiB`, `high=150 MiB` est accepté.
Le `memory.swap.max=0` lu en cgroup est uniquement la borne du groupe Peergos.
La mémoire hors heap reste une marge arithmétique, non une mesure de RSS :
Metaspace, piles de threads, buffers directs, code compilé, bibliothèques et
allocations JVM natives sont aussi comptés dans le cgroup. Une consommation
totale supérieure au hard cap peut donc provoquer une OOM même si le heap reste
sous `Xmx`.

Oracle précise que `-Xms`/`-Xmx` configurent le heap, tandis que Metaspace et les
allocations natives sont distinctes. Le kernel décrit `memory.high` comme une
limite qui déclenche reclaim/throttling sans OOM immédiat garanti, et
`memory.max` comme le hard cap pouvant lancer l’OOM killer si reclaim échoue.
`memory.swap.max=0` s’applique au seul cgroup Peergos; cela ne désactive pas le
swap du host.

## Vérifications

| Vérification | Résultat |
|---|---|
| `python3 -m unittest tests.phase5.test_run_peergos_podman` | PASS 72/72, dont hard/high séparés, high 150 MiB accepté sous hard 300 MiB et hard 255 MiB refusé. |
| `python3 tools/run_validation.py` | PASS 6/6 : P3 133/133; calendrier 23/23; Phase 4 157/157 sur 9 fichiers; Preview 61/61; Phase 5 safe 23/23; audit manifests 8/8. Comptes distincts. |
| `py_compile`, `git diff --check`, runner `--dry-run` | PASS; dry-run code 0, argv non retransmis. |
| Préflight et mesure passive | Premier gate: 1694 MiB face aux 1707 MiB requis au seuil 512 MiB/30 %, arrêté avant config/conteneur. Après 60 s: 1845 MiB, 16 CPU, swap-in 15253.2 et swap-out 50894.5 KiB/s, tier 15 %; calcul séparé hard 553/high 276 MiB. |
| Essai runtime 1 | Ancienne séparation `memory.max=memory.high=288 MiB`, `memory.swap.max=0`, `cpu.max=200000/100000` (2 CPU); `exit=137`, `OOMKilled=true`. Nouveau conteneur arrêté et conservé. |
| Essai runtime 2 | Hard 413 MiB, high 206 MiB, `memory.swap.max=0`, 2 CPU; checks runner/controller/readback initiaux PASS; `exit=137`, `OOMKilled=false` après 27 s. Fenêtre journal 21:20:20–21:21:20: zéro OOM; événements cgroup indisponibles après exit. |
| Essai runtime 3, accès dédié | Tier swap 28 %; readback hard `679477248 B` (~648 MiB), high `634388480 B` (~605 MiB), `memory.swap.max=0`, 2 CPU. Première lecture: Peergos running et checks controller/readback passés; 18 s plus tard `exit=143`, `OOMKilled=false`. Journal kernel: zéro OOM; `podman events` signale create/init/start/exec/exec_died/update/died/cleanup, sans event stop/kill ni source. Controller inactif ensuite, fin sans erreur annoncée. |
| Essai runtime 4, profil IPv4/TCP explicite | Runner code 0 avec message de démarrage réussi; readback initial cgroup vérifié. Les métadonnées Podman indiquaient `memory.max` 551 MiB, `memory.high` 514 MiB, `memory.swap.max=0`, quota CPU 2.000. L’inspection post-start montrait déjà le conteneur arrêté; aucun exec cgroup indépendant après son arrêt. État final `exit=143`/SIGTERM, `Running=false`, `OOMKilled=false`; unité du contrôleur absente/inactive. Les requêtes d’événements Podman et de journal kernel étaient indisponibles, donc la source du signal et un éventuel OOM host ne sont pas déterminés. |
| Mesures passives avant l’essai 3 | Sur 60 s, MemAvailable 1999→2061 MiB; swap-in 490.5/out 75.3 KiB/s donne le tier 28 % et un hard calculé ~618 MiB; le readback runtime ultérieur était ~648 MiB. |
| Indices de logs runtime | Logs bruts non rapportés. Classes d’exception observées: `java.net.SocketException`, `java.lang.NullPointerException`, `onUnhandledInboundException`, `IllegalStateException`, `RuntimeException`; erreurs S3 génériques sans statut HTTP/code standard. Aucun marqueur explicite de write/PutObject observé; cela ne prouve pas l’absence d’opération interne. |
| Essai runtime 4 — limites d’observation et données | Logs assainis: deux `IllegalStateException`, une `RuntimeException`, une `NullPointerException`; aucun statut HTTP S3 classifiable. Aucun GET/HEAD après l’arrêt. Aucun login, grant, média, cast, test objet, accès direct S3 ou écriture S3 délibérée. Le serveur a démarré avec la configuration S3 existante; ses effets internes éventuels ne sont pas vérifiés. Le nouveau conteneur et son volume sont conservés, ainsi que les conteneurs d’essai antérieurs; aucun `rm` ni effacement de volume/config, conteneur legacy intact. |
| Conteneurs et endpoints observés lors des essais antérieurs | GET/HEAD `10.8.0.4:8888` et `:3333` expirent (curl 28); `guuu.fr` et `api.guuu.fr` répondent 521. Ces observations précèdent l’essai runtime 4 et n’ont pas été répétées après son arrêt. |
| BrowserOS / appareil utilisateur | BLOQUÉE / NON EXÉCUTÉE faute de MCP BrowserOS disponible; aucun autre navigateur ni appareil utilisé. |

Les quatre essais n’ont pas fourni d’instance HTTP joignable. L’essai 1 est
marqué OOMKilled; les essais 2 et 3 ont `OOMKilled=false`, et les fenêtres de
journal kernel consultées pour ces essais ne montrent pas d’OOM. Les événements
Podman de l’essai 3 ne donnent pas la source du signal `exit=143`. Pour l’essai
4, les événements Podman et le journal kernel n’étaient pas disponibles; son
`exit=143` et `OOMKilled=false` ne permettent pas de distinguer un arrêt externe
d’une autre cause, ni de vérifier un éventuel OOM host. Ces preuves ne suffisent
pas à attribuer une cause racine complète. Cycle 74 est **BLOCKED**.

L’orchestrateur a effectué un contrôle documentaire de format S3 sans afficher
de valeur: la valeur configurée est un hostname sans schéma. La documentation
officielle Peergos passe l’endpoint au paramètre `s3.region.endpoint`; la table
officielle IDrive associe un endpoint hostname à Paris/eu-west-4. Cette
concordance de forme n’établit ni connexion, ni authentification, ni accès au
bucket et n’est pas une explication causale. Peergos a démarré avec sa
configuration S3 existante; aucun test objet ni accès direct S3 n’a été
effectué, et les effets internes éventuels ne sont pas vérifiés.

## Analyse réseau et transport (lecture seule)

L’image examinée était `ghcr.io/peergos/web-ui@sha256:54cc95c37a355127faca2d46c24b1d53af4226ea6a9beb1940db3340c3b78ded`; ses labels indiquaient web-ui v1.45.0 et la révision `d240ea420338713aa8ac6c4c1b2bba08aaf79dd5`. Le [Containerfile](https://github.com/Peergos/web-ui/blob/d240ea420338713aa8ac6c4c1b2bba08aaf79dd5/Containerfile) provient de ce commit. Le sous-module Peergos est épinglé à [`9de7934d65a9cd6460468ce1cafae87808128667`](https://github.com/Peergos/Peergos/blob/9de7934d65a9cd6460468ce1cafae87808128667/src/peergos/server/storage/IpfsWrapper.java). Le commit d’intégration [173147c](https://github.com/Peergos/Peergos/commit/173147c) sélectionne Nabu `f13dd3d3e08ca88920e3a4257caf7de3c27ba9d4`; ce POM utilise jvm-libp2p **0.21.18**.

Dans [`EmbeddedPeer.start`](https://github.com/Peergos/nabu/blob/f13dd3d3e08ca88920e3a4257caf7de3c27ba9d4/src/main/java/org/peergos/EmbeddedPeer.java), `node.start().join()` et `bootstrapRoutingTable` précèdent la suite de démarrage de l’API. `asyncBootstrap=true` saute seulement l’appel direct `dht.bootstrap(node)` : la création de la table de routage et le thread de bootstrap persistent restent présents. `mdns.start()` retourne un `CompletableFuture` mais son résultat n’est pas attendu ici; cet appel mDNS n’est donc pas, à lui seul, un blocage synchrone direct du retour de cette méthode. Cela ne détermine pas quelle phase des essais historiques a échoué.

Le profil de listeners observé par lecture du code est IPv6 TCP plus IPv6 UDP/QUIC par défaut. [`IpfsWrapper`](https://github.com/Peergos/Peergos/blob/9de7934d65a9cd6460468ce1cafae87808128667/src/peergos/server/storage/IpfsWrapper.java) permet de configurer les adresses de swarm et de bootstrap; le champ interne de configuration est `IPFS_BOOTSTRAP_NODES`, tandis que l’argument CLI correspondant est `ipfs-config-bootstrap-node-list`. La liste de bootstrap par défaut peut donc être remplacée. `EmbeddedPeer.build` déduit l’activation TCP et QUIC des adresses fournies. Le code d’orchestration intégré expose désormais `PEERGOS_TRANSPORT_PROFILE=auto|dual-stack|ipv4-tcp`, avec `auto` par défaut. `auto` lit `/proc/net/route` et `/proc/net/ipv6_route` sur l’hôte runner, pas dans le namespace réseau Podman: routes IPv4 et IPv6 sélectionnent `dual-stack`, IPv4 seule sélectionne `ipv4-tcp`, et l’absence de route IPv4 provoque un refus. `dual-stack` explicite conserve le mode actuel; `ipv4-tcp` exige une route IPv4. Les deux vues réseau diffèrent: la vue courante du runner avait une route IPv6 par défaut, alors qu’un précédent snapshot du namespace rootless n’en avait pas et n’avait qu’IPv4. La présence d’une route ne prouve aucune connectivité et peut différer de celle du conteneur. Pour l’essai runtime 4, le profil `ipv4-tcp` a été sélectionné explicitement plutôt que de s’appuyer sur `auto`; cela ne détermine pas la cause historique. Ce profil configure `/ip4/0.0.0.0/tcp/4001`, conserve les huit adresses bootstrap amont IPv4/TCP et ne publie/vérifie que TCP 4001. La commande de test ciblée `python3 -m unittest tests.phase5.test_run_peergos_podman` passe **72/72** sur main. La vérification dry-run filtrée confirme le profil explicite `ipv4-tcp`, l’argument CLI `ipfs-config-bootstrap-node-list`, les huit entrées bootstrap dérivées de la source en IPv4/TCP, TCP 4001 présent et UDP 4001 absent. Le lancement réel a ensuite été tenté: le runner a renvoyé code 0 et un message de démarrage réussi, mais son inspection post-start voyait déjà le conteneur arrêté, avec `exit=143`; aucun runtime joignable ni correctif réseau n’est démontré.

La lecture locale des routes, réduite à des booléens sans adresse, a trouvé une route par défaut IPv4 sur l’hôte et dans le network namespace rootless, et aucune route par défaut IPv6 dans les deux. Les erreurs sanitisées comprennent 8 `SocketException: Network is unreachable`, puis une `IllegalStateException`, une `RuntimeException` et une `NullPointerException`; une trace `NioDatagramChannel.doWriteMessage` indique qu’une écriture de datagramme était en cours. Les traces ne donnent pas la phase, l’adresse de destination, la famille IP ou le transport qui aurait échoué. Il est donc impossible de trancher entre bind/listener, bootstrap IPv6/QUIC, autre sortie UDP ou mDNS, et d’attribuer la panne à pasta, au VPN ou au firewall.

L’environnement signalé était Podman 5.8.11 rootless, cgroup v2, netavark avec pasta. La [documentation Podman](https://docs.podman.io/en/stable/markdown/podman-run.1.html) indique la publication UDP et l’usage rootless de pasta; le [guide réseau Podman](https://github.com/podman-container-tools/podman/blob/main/docs/tutorials/basic_networking.md) décrit les modes réseau. La [page de passt/pasta](https://passt.top/builds/latest/web/passt.1.html) documente TCP et UDP, mais indique que le proxy IGMP/MLD n’est pas implémenté. Ces documents décrivent des capacités générales, pas le trajet de ce conteneur ni la cause historique.

Le mode de repli `PEERGOS_TRANSPORT_PROFILE=ipv4-tcp` est implémenté dans l’orchestration (sans QUIC/IPv6); `auto` applique la sélection de routes hôte décrite ci-dessus et `dual-stack` conserve explicitement le comportement existant. Le test ciblé et le dry-run passent. L’essai runtime explicite IPv4/TCP a bien lancé le runner, mais le conteneur était déjà arrêté à la première inspection post-start; la cause n’est pas déterminée. `auto` est une heuristique de présence de routes hôte uniquement : elle ne vérifie ni joignabilité, ni ports, ni peers, et la vue hôte peut diverger du namespace Podman. Ce choix de transport n’est pas une correction réseau démontrée ni une preuve que l’absence de route IPv6 causait les erreurs. Le guide [libp2p sur la connectivité des nœuds](https://libp2p.io/docs/standalone-connectivity/) explique que TCP est généralement fiable et que QUIC est préférable lorsque possible, mais que des réseaux bloquent UDP; cela justifie de conserver les deux possibilités côté stratégie, sans prouver l’interopérabilité avec des peers Peergos précis.

L’essai runtime 4 a utilisé la configuration S3 existante, mais aucun test objet ni écriture S3 délibérée, authentification, grant, média, cast ou peer probe n’a été effectué; les effets internes S3 éventuels ne sont pas vérifiés. Le conteneur et son volume, ainsi que les trois conteneurs d’essai précédents, sont arrêtés et conservés; aucun chemin réseau n’a produit une instance joignable. La revue BrowserOS reste **BLOQUÉE / NON EXÉCUTÉE** faute de MCP; cette analyse backend ne remplace pas une revue UI.

Condition de reprise: maintenir une `MemAvailable` effective d’au moins
2.56 GiB pour permettre un hard `memory.max` de 768 MiB à 30 %, confirmer une
marge parent d’au moins 768 MiB et rendre les routes HTTP locales/domaines
joignables. Ces seuils ne garantissent pas le fonctionnement utile; un nouvel
essai resterait nécessaire. Les quatre conteneurs sont arrêtés mais conservés,
sans suppression des volumes/configs ni modification du conteneur legacy.

## Sources primaires consultées

- [Oracle Java 25 — Troubleshoot Memory Leaks](https://docs.oracle.com/en/java/javase/25/troubleshoot/troubleshooting-memory-leaks.html) : les options `-Xms` et `-Xmx` bornent la taille initiale et maximale du heap Java; Metaspace et mémoire native ont des contraintes distinctes, et une erreur mémoire peut venir de l’une ou de l’autre.
- [Linux kernel 7.1 — cgroup v2](https://docs.kernel.org/7.1/admin-guide/cgroup-v2.html) : dépasser `memory.high` provoque throttling/reclaim sans OOM immédiat garanti; `memory.max` est un hard cap qui peut appeler l’OOM killer; `memory.swap.max` borne le swap du cgroup concerné.
- [Peergos — Self hosting](https://book.peergos.org/features/self.html) : documente l’option `-s3.region.endpoint` pour configurer le blockstore S3 compatible.
- [IDrive e2 — Endpoint URLs](https://www.web.idrive.com/s3-storage-e2/e2-endpoint-urls) : publie les endpoints régionaux, dont le service URL Paris/eu-west-4. Cette documentation ne prouve pas que le runtime de ce cycle a pu établir une connexion.
- [Peergos web-ui `Containerfile` au commit d240ea](https://github.com/Peergos/web-ui/blob/d240ea420338713aa8ac6c4c1b2bba08aaf79dd5/Containerfile), [Peergos `IpfsWrapper` au sous-module 9de7934](https://github.com/Peergos/Peergos/blob/9de7934d65a9cd6460468ce1cafae87808128667/src/peergos/server/storage/IpfsWrapper.java), [commit d’intégration Nabu 173147c](https://github.com/Peergos/Peergos/commit/173147c), [Nabu `EmbeddedPeer` au commit f13dd3d](https://github.com/Peergos/nabu/blob/f13dd3d3e08ca88920e3a4257caf7de3c27ba9d4/src/main/java/org/peergos/EmbeddedPeer.java), et [POM Nabu](https://github.com/Peergos/nabu/blob/f13dd3d3e08ca88920e3a4257caf7de3c27ba9d4/pom.xml) qui épingle jvm-libp2p 0.21.18.
- [Peergos jvm-libp2p 0.21.18](https://github.com/Peergos/jvm-libp2p/releases/tag/0.21.18) (tag MDnsDiscovery), [Podman `run`](https://docs.podman.io/en/stable/markdown/podman-run.1.html), [Podman basic networking](https://github.com/podman-container-tools/podman/blob/main/docs/tutorials/basic_networking.md), [passt/pasta manpage](https://passt.top/builds/latest/web/passt.1.html), [libp2p standalone connectivity](https://libp2p.io/docs/standalone-connectivity/) et [transports overview](https://libp2p.io/docs/transports-overview/).
