# QA — Cycle 74 : démarrage gardé avec un budget mémoire réduit

## État du cycle

Cycle 74 est **BLOCKED** après trois tentatives runtime sans instance HTTP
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
| `python3 -m unittest tests.phase5.test_run_peergos_podman` | PASS 68/68, dont hard/high séparés, high 150 MiB accepté sous hard 300 MiB et hard 255 MiB refusé. |
| `python3 tools/run_validation.py` | PASS 6/6 : P3 133/133; calendrier 23/23; Phase 4 157/157 sur 9 fichiers; Preview 61/61; Phase 5 safe 23/23; audit manifests 8/8. Comptes distincts. |
| `py_compile`, `git diff --check`, runner `--dry-run` | PASS; dry-run code 0, argv non retransmis. |
| Préflight et mesure passive | Premier gate: 1694 MiB face aux 1707 MiB requis au seuil 512 MiB/30 %, arrêté avant config/conteneur. Après 60 s: 1845 MiB, 16 CPU, swap-in 15253.2 et swap-out 50894.5 KiB/s, tier 15 %; calcul séparé hard 553/high 276 MiB. |
| Essai runtime 1 | Ancienne séparation `memory.max=memory.high=288 MiB`, `memory.swap.max=0`, `cpu.max=200000/100000` (2 CPU); `exit=137`, `OOMKilled=true`. Nouveau conteneur arrêté et conservé. |
| Essai runtime 2 | Hard 413 MiB, high 206 MiB, `memory.swap.max=0`, 2 CPU; checks runner/controller/readback initiaux PASS; `exit=137`, `OOMKilled=false` après 27 s. Fenêtre journal 21:20:20–21:21:20: zéro OOM; événements cgroup indisponibles après exit. |
| Essai runtime 3, accès dédié | Tier swap 28 %; readback hard `679477248 B` (~648 MiB), high `634388480 B` (~605 MiB), `memory.swap.max=0`, 2 CPU. Première lecture: Peergos running et checks controller/readback passés; 18 s plus tard `exit=143`, `OOMKilled=false`. Journal kernel: zéro OOM; `podman events` signale create/init/start/exec/exec_died/update/died/cleanup, sans event stop/kill ni source. Controller inactif ensuite, fin sans erreur annoncée. |
| Mesures passives avant l’essai 3 | Sur 60 s, MemAvailable 1999→2061 MiB; swap-in 490.5/out 75.3 KiB/s donne le tier 28 % et un hard calculé ~618 MiB; le readback runtime ultérieur était ~648 MiB. |
| Indices de logs runtime | Logs bruts non rapportés. Classes d’exception observées: `java.net.SocketException`, `java.lang.NullPointerException`, `onUnhandledInboundException`, `IllegalStateException`, `RuntimeException`; erreurs S3 génériques sans statut HTTP/code standard. Aucun marqueur explicite de write/PutObject observé; cela ne prouve pas l’absence d’opération interne. |
| Conteneurs et endpoints | Les trois conteneurs de test sont arrêtés et conservés; aucun `rm` ni effacement de volume/config, conteneur legacy intact. GET/HEAD `10.8.0.4:8888` et `:3333` expirent (curl 28); `guuu.fr` et `api.guuu.fr` répondent 521. |
| Actions compte, grant, bucket et média | Aucun login, création de compte/grant, upload, test objet, accès direct S3 ou traitement de média. Peergos a démarré avec la configuration S3 existante; les effets internes éventuels sur le bucket restent inconnus. Aucun secret affiché. |
| BrowserOS / appareil utilisateur | BLOQUÉE / NON EXÉCUTÉE faute de MCP BrowserOS disponible; aucun autre navigateur ni appareil utilisé. |

Les trois essais n’ont pas fourni d’instance HTTP joignable. L’essai 1 est
marqué OOMKilled; les essais 2 et 3 ont `OOMKilled=false`, et les fenêtres de
journal kernel consultées ne montrent pas d’OOM. Les événements Podman du
dernier essai ne donnent pas la source du signal `exit=143`. Ces preuves ne
suffisent pas à attribuer une cause racine complète. Cycle 74 est **BLOCKED**.

L’orchestrateur a effectué un contrôle documentaire de format S3 sans afficher
de valeur: la valeur configurée est un hostname sans schéma. La documentation
officielle Peergos passe l’endpoint au paramètre `s3.region.endpoint`; la table
officielle IDrive associe un endpoint hostname à Paris/eu-west-4. Cette
concordance de forme n’établit ni connexion, ni authentification, ni accès au
bucket et n’est pas une explication causale. Peergos a démarré avec sa
configuration S3 existante; aucun test objet ni accès direct S3 n’a été
effectué, et les effets internes éventuels ne sont pas vérifiés.

Condition de reprise: maintenir une `MemAvailable` effective d’au moins
2.56 GiB pour permettre un hard `memory.max` de 768 MiB à 30 %, confirmer une
marge parent d’au moins 768 MiB et rendre les routes HTTP locales/domaines
joignables. Ces seuils ne garantissent pas le fonctionnement utile; un nouvel
essai resterait nécessaire. Les trois conteneurs sont arrêtés mais conservés,
sans suppression des volumes/configs ni modification du conteneur legacy.

## Sources primaires consultées

- [Oracle Java 25 — Troubleshoot Memory Leaks](https://docs.oracle.com/en/java/javase/25/troubleshoot/troubleshooting-memory-leaks.html) : les options `-Xms` et `-Xmx` bornent la taille initiale et maximale du heap Java; Metaspace et mémoire native ont des contraintes distinctes, et une erreur mémoire peut venir de l’une ou de l’autre.
- [Linux kernel 7.1 — cgroup v2](https://docs.kernel.org/7.1/admin-guide/cgroup-v2.html) : dépasser `memory.high` provoque throttling/reclaim sans OOM immédiat garanti; `memory.max` est un hard cap qui peut appeler l’OOM killer; `memory.swap.max` borne le swap du cgroup concerné.
- [Peergos — Self hosting](https://book.peergos.org/features/self.html) : documente l’option `-s3.region.endpoint` pour configurer le blockstore S3 compatible.
- [IDrive e2 — Endpoint URLs](https://www.web.idrive.com/s3-storage-e2/e2-endpoint-urls) : publie les endpoints régionaux, dont le service URL Paris/eu-west-4. Cette documentation ne prouve pas que le runtime de ce cycle a pu établir une connexion.
