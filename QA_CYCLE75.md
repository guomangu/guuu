# QA — Cycle 75 : ressources adaptatives Peergos et clients

## État

Cycle en cours d’intégration. Le présent rapport distingue l’audit du code, les
tests synthétiques prévus et les vérifications runtime, qui ne sont pas dans le
périmètre de ce cycle. Les totaux de tests et le commit final seront ajoutés
après intégration.

## Audit de départ

Lecture statique de `tools/run_peergos_podman.py`, `.env.example` et de la file
Media Center :

- le lanceur utilise actuellement des plafonds statiques de 1 536 MiB de RAM,
  2 CPU et `-Xmx768m`; la limite totale de 2 GiB permet actuellement jusqu’à
  512 MiB de swap;
- le lanceur vérifie les contrôles cgroup demandés, mais ne recalcule pas le
  budget du conteneur après son démarrage;
- la file d’import sérialise déjà les transferts en blocs de 1 MiB et adapte
  son duty cycle au retard de l’event loop; ce signal est indirect, local à
  l’onglet et n’observe pas le CPU global;
- le traitement Clip Studio WASM reste désactivé; il ne sera pas activé dans ce
  cycle. La lecture TV n’est pas modifiée et aucun cast/découverte TV n’est
  effectué.

## Sources primaires consultées

- [Documentation Linux kernel — cgroup v2](https://docs.kernel.org/admin-guide/cgroup-v2.html) :
  `cpu.max` contrôle la bande passante du groupe; `memory.high` déclenche une
  pression/reclaim sans OOM immédiat garanti; `memory.max` est un plafond dur
  susceptible de déclencher l’OOM killer; `memory.swap.max=0` empêche le swap
  anonyme du groupe.
- [Podman `run`](https://docs.podman.io/en/stable/markdown/podman-run.1.html) et
  [Podman `update`](https://docs.podman.io/en/stable/markdown/podman-update.1.html) :
  limites CPU/RAM, réservations, mise à jour des limites; `--memory-swap`
  représente RAM+swap et doit être supérieur à `--memory`; limites rootless
  non prises en charge en cgroups v1.
- [MDN — `Navigator.deviceMemory`](https://developer.mozilla.org/en-US/docs/Web/API/Navigator/deviceMemory) :
  estimation arrondie, bornée pour confidentialité, non standard et non
  disponible dans certains navigateurs.
- [MDN — `Navigator.hardwareConcurrency`](https://developer.mozilla.org/en-US/docs/Web/API/Navigator/hardwareConcurrency) :
  nombre logique annoncé par le navigateur, qui peut être inférieur à celui
  de la machine.

Ces sources décrivent les contrats de contrôle disponibles; elles ne prouvent
pas le comportement du conteneur de ce projet sur l’hôte. Les propriétés
navigateur restent des indices, pas des mesures de charge instantanée.

## Contrat d’implémentation

Le contrat retenu pour le code est le suivant; l’intégration automatisée reste
à valider. Au démarrage, `memory.max = min(PEERGOS_MEMORY_LIMIT, 30 %
MemAvailable)`, arrondi au Mio; si le résultat est sous
`PEERGOS_RESOURCE_MEMORY_MIN` (768 MiB par défaut), le runner refuse avant de
générer ou démarrer le service. `memory.high` démarre au budget initial.
Le quota CPU est `min(PEERGOS_CPU_LIMIT, max(30 % du CPU idle mesuré,
PEERGOS_RESOURCE_CPU_MIN))`; le plancher de survie est 0,01 CPU. Il peut
dépasser la part idle visée et l’état `cpu_floor_applied` l’indique. Le heap
démarre à 50 % du hard cap mémoire, arrondi vers le bas au Mio;
`ActiveProcessorCount` dérive du quota calculé.

Le runner demande `memory.swap.max=0` par `--cgroup-conf` et contrôle le
readback avant et après démarrage. `PEERGOS_MEMORY_SWAP_LIMIT` reste dans
`.env.example` uniquement pour le chemin Compose legacy, statique; le runner
adaptatif l’ignore et ne construit aucun `--memory-swap`. Après readiness,
l’unité transitoire
`guuu-peergos-resource-controller-<12 premiers caractères de l’ID Podman>` exécute
`tools/peergos_resource_controller.py` sous systemd utilisateur. Toutes les
15 secondes par défaut, le contrôleur ajuste `memory.high` à
`min(memory.max, 30 % MemAvailable)` sans plancher et le quota CPU; il ne
réduit jamais `memory.max` sous le processus. `memory_high_below_startup_minimum` ou
`memory_high_below_current` signale un `memory.high` sous le seuil initial ou
usage actuel; reclaim/throttling peut ralentir fortement et **aucune opération
utile n’est garantie**. Tout contrôle effectif manquant ou différent est
fail-closed; en échec de readiness/installation, seul le conteneur
fraîchement créé peut être arrêté.

La file Media Center conserve un seul bloc de 1 MiB en vol. Le profil de duty
cycle advisory prend le minimum du cap demandé, du hint RAM (`≤1/≤2/≤4 GiB`
→ `5/10/20 %`, sinon `30 %`) et du hint de cœurs (`≤2/≤4/>4` → `10/20/30 %`).
Un hint absent ou invalide vaut `15 %`; si les deux manquent, le fallback est
`10 %`. Le retard event-loop et l’hystérésis existants peuvent ensuite encore
réduire ce plafond. Ces valeurs ne mesurent pas la charge instantanée et ne
sont pas un quota CPU. Les propriétés `deviceMemory` et `hardwareConcurrency`
peuvent être arrondies, bornées, absentes ou choisies par le navigateur.

| Vérification | Résultat |
|---|---|
| Tests client | Worker tests : `node --test peergos-mediacenter/tests/phase3.test.cjs` PASS 133/133; ciblé `--test-name-pattern='device hints|unknown device hints'` PASS 2/2. Exécutés dans le worktree tests; rerun main requis. |
| Tests unitaires backend de calculs, seuils et contrôleur | En attente d’intégration backend |
| Tests de pression / données indisponibles / contrôleur en échec | En attente d’intégration backend |
| Suites de régression Phase 5 / runner | En attente d’intégration backend |
| Syntaxe et `git diff --check` | `git diff --check` PASS dans le worktree docs; contrôles code/main en attente |
| Runtime Peergos, hôte, cgroups et swap réels | Non exécutés par conception |
| Auth, grant, S3, upload/streaming, comptes et médias | Non touchés |
| BrowserOS Neo | BLOQUÉE / NON EXÉCUTÉE; `python3 tools/browseros_neo.py ensure-running` exécuté, mais les outils MCP restent absents de la session orchestrateur. Aucun autre navigateur utilisé. Reprise après connexion BrowserOS MCP puis redémarrage du client Codex. |

## Limites

Le Cycle 75 ne démarre aucun service et n’évalue pas un téléphone, un téléviseur
ou un autre hôte réel. Un quota CPU limite la bande passante du groupe mais ne
prédit pas le temps de réponse de Peergos. Un soft limit mémoire peut imposer
du reclaim et ralentir l’application; il n’est pas un remplacement du plafond
dur. Les indices navigateur sont grossiers et ne permettent pas d’établir la
mémoire ou la charge réellement libre d’un appareil. Une reprise runtime doit
vérifier les contrôles cgroup effectifs sous l’environnement cible avant de
tester un média. Les validations de code ne démontrent pas la stabilité sur
matériel mobile, TV ou hôte Peergos réel.
