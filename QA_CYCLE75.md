# QA — Cycle 75 : ressources adaptatives Peergos et clients

## État

L’implémentation et les corrections des paliers host-swap sont intégrées sur
`main`. Le test ciblé du runner et les six suites de validation passent; les
comptes finaux et contrôles de syntaxe/diff sont consignés ci-dessous. Aucun
runtime réel ni matériel utilisateur n’a été utilisé.

## Audit de départ

L’audit initial de `tools/run_peergos_podman.py`, `.env.example` et de la file
Media Center a relevé, avant implémentation :

- avant Cycle 75, le lanceur utilisait des plafonds statiques de 1 536 MiB de
  RAM, 2 CPU et `-Xmx768m`; la limite totale de 2 GiB permettait jusqu’à
  512 MiB de swap;
- le lanceur vérifiait les contrôles cgroup demandés, mais ne recalculait pas
  le budget du conteneur après son démarrage;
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

## Contrat d’implémentation intégré

Au préflight de démarrage, la pression host swap adapte uniquement la part
mémoire de `PEERGOS_RESOURCE_SHARE_PERCENT`, selon le maximum des taux
swap-in/swap-out mesurés pendant la fenêtre de préflight : ≤64 KiB/s → 30 %;
>64–512 → 28 %; >512–1024 → 20 %; >1024 → 15 %. Le pourcentage mémoire
effectif est le minimum du palier et de la valeur configurée. Ces compteurs ne
sont pas rééchantillonnés par le contrôleur runtime. Un taux haut réduit le
budget RAM initial; il ne constitue pas un veto autonome. Au démarrage,
`memory.max = min(PEERGOS_MEMORY_LIMIT, part_mémoire × MemAvailable)`,
arrondi au Mio; si le résultat ou la marge mémoire du cgroup parent est sous
`PEERGOS_RESOURCE_MEMORY_MIN` (768 MiB par défaut), le runner refuse avant de
générer ou démarrer le service. `memory.high` démarre au budget initial.
Le quota CPU est `min(PEERGOS_CPU_LIMIT, max(PEERGOS_RESOURCE_SHARE_PERCENT ×
CPU idle mesuré, PEERGOS_RESOURCE_CPU_MIN))`; les paliers host-swap ne changent
pas ce calcul. Le plancher de survie est 0,01 CPU. Il peut dépasser la part
idle visée et l’état `cpu_floor_applied` l’indique. Le heap
démarre à 50 % du hard cap mémoire, arrondi vers le bas au Mio;
`ActiveProcessorCount` dérive du quota calculé.

Le runner demande `memory.swap.max=0` par `--cgroup-conf` et contrôle le
readback avant et après démarrage. `PEERGOS_MEMORY_SWAP_LIMIT` reste dans
`.env.example` uniquement pour le chemin Compose legacy, statique; le runner
adaptatif l’ignore et ne construit aucun `--memory-swap`. Après le readback
initial des cgroups durs et de swap, l’unité transitoire
`guuu-peergos-resource-controller-<12 premiers caractères de l’ID Podman>` exécute
`tools/peergos_resource_controller.py` sous systemd utilisateur. Toutes les
15 secondes par défaut, le contrôleur recalcule `memory.high` à
`min(memory.max, PEERGOS_RESOURCE_SHARE_PERCENT × MemAvailable)` sans
plancher. La part utilisée reste la valeur configurée; le `memory.max` fixe
borne le résultat. Il ne relit pas `/proc/vmstat`, et ne réduit jamais
`memory.max` sous le processus. Le quota CPU suit la part configurée de l’idle
(indépendamment des paliers swap host). `memory_high_below_startup_minimum` ou
`memory_high_below_current` signale un `memory.high` sous le seuil initial ou
usage actuel; reclaim/throttling peut ralentir fortement et **aucune opération
utile n’est garantie**. Tout contrôle effectif manquant ou différent est
fail-closed; en échec de readiness/installation, seul le conteneur
fraîchement créé peut être arrêté.

La readiness attendue ici est le marqueur local privé (mode 0600) du
contrôleur, après vérification des cgroups initiaux. Elle ne sonde pas
l’endpoint HTTP Peergos. Le délai de readiness du contrôleur est borné à 45
secondes et configurable jusqu’à 300 secondes; il est indépendant de
l’intervalle d’actualisation de 15 secondes.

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
| Entrée de validation `python3 tools/run_validation.py` sur main | PASS, 6/6 suites nommées : P3 133/133, release catalog 23/23, Phase 4 agrégée 157/157 sur 9 fichiers (upload queue comprise), Preview 61/61, Phase 5 safe 23/23, audit manifests 8/8. Les comptes sont distincts et les sous-suites ne sont pas additionnées une seconde fois. |
| Runner/contrôleur adaptatif `python3 -m unittest tests.phase5.test_run_peergos_podman` sur main | PASS 60/60 après le correctif swap adaptatif. Le nombre est passé de 63 à 60 parce que les cas de veto swap seuls ont été retirés et remplacés par des cas de réduction du budget RAM; aucun test n’a échoué. Les tests couvrent les paliers 30/28/20/15 %, 332 KiB/s accepté si le budget atteint 768 MiB, refus explicite si le budget calculé descend sous le minimum, les compteurs invalides/décroissants et le readback cgroup `memory.swap.max=0`. |
| Syntaxe et diff sur main | `py_compile` du runner, du budget, du contrôleur et des tests PASS; `node --check` de `upload-queue.js` et `phase3.test.cjs` PASS; `git diff --check 6fda1b2..HEAD` PASS. |
| Runtime Peergos, hôte, cgroups et swap réels | Non exécutés par conception |
| `.env`, auth, grant, S3, upload/streaming, comptes, médias et appareils | Non lus, consultés ou touchés |
| BrowserOS Neo | BLOQUÉE / NON EXÉCUTÉE; `python3 tools/browseros_neo.py ensure-running` a lancé PID 13784, mais aucun MCP BrowserOS n’est exposé à l’orchestrateur. Aucun autre navigateur ni preview n’a été utilisé. Reprise après connexion BrowserOS MCP puis redémarrage du client Codex. |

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
Le `memory.swap.max=0` configuré et mocké borne le seul cgroup Peergos; il ne
prouve pas que le host ou les autres processus n’utilisent pas de swap.
