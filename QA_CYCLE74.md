# QA — Cycle 74 : démarrage gardé avec un budget mémoire réduit

## Portée et résultat attendu

Ce changement abaisse `PEERGOS_RESOURCE_MEMORY_MIN` à 512 MiB pour autoriser une
tentative de démarrage gardée après calcul du budget disponible et contrôle de
la marge mémoire du cgroup parent. Ce seuil est un profil de test/récupération,
pas une estimation de mémoire minimale viable Peergos et pas une promesse de
service utilisable. La recommandation produit pour un fonctionnement normal
reste 2 GiB.

Le runner refuse le démarrage si le budget calculé ou la marge parent est sous
le seuil configuré. Le seuil ne force pas Peergos à tourner lorsque la mémoire
est insuffisante. Après lancement, le contrôleur peut régler `memory.high` sous
512 MiB : le noyau applique alors de la pression reclaim/throttling sans
garantir un débit utile. `memory.max` reste le plafond dur fixe; si les
allocations du cgroup ne peuvent être reclaimées, le noyau peut déclencher son
OOM killer dans le groupe et interrompre Peergos. Cela ne garantit ni la
stabilité globale du host, ni une disponibilité utile du service.

## Budget JVM synthétique

Pour un budget simulé de 517 MiB, le contrat calcule `memory.max=517 MiB`, le
`memory.high` initial à 517 MiB, `Xmx=258 MiB` et `Xms=64 MiB`; le cgroup exige
le readback `memory.swap.max=0`. Environ 259 MiB restent hors du heap comme
marge arithmétique. Ce chiffre n’est pas un budget natif mesuré : Metaspace,
piles de threads, buffers directs, code compilé, bibliothèques et allocations
JVM natives sont aussi comptés dans le cgroup. Une consommation totale
supérieure au hard cap peut donc provoquer une OOM même si le heap reste sous
`Xmx`.

Oracle précise que `-Xms`/`-Xmx` configurent le heap, tandis que Metaspace et les
allocations natives sont distinctes. Le kernel décrit `memory.high` comme une
limite qui déclenche reclaim/throttling sans OOM immédiat garanti, et
`memory.max` comme le hard cap pouvant lancer l’OOM killer si reclaim échoue.
`memory.swap.max=0` s’applique au seul cgroup Peergos; cela ne désactive pas le
swap du host.

## Vérifications

| Vérification | Résultat |
|---|---|
| Calculs mockés pour le profil de 517 MiB, gate 512 MiB, Xms/Xmx et cgroup swap | Rerun ciblé de l’orchestrateur en attente |
| Suite Phase 5 sûre / point d’entrée de validation | Rerun agrégé de l’orchestrateur en attente |
| Syntaxe et `git diff --check` intégrés | Rerun final de l’orchestrateur en attente |
| Service Peergos, cgroups réels, mémoire ou swap host | Non exécutés; aucun runtime démarré |
| `.env` local / clé de seuil | L’orchestrateur a vérifié la présence de la clé sans afficher le fichier; elle est absente et le fichier n’a pas été modifié. Aucune valeur secrète révélée. |
| Identifiants, compte, grant, S3, données ou médias | Non consultés ni utilisés |
| BrowserOS / appareil utilisateur | Revue UI non requise pour cette modification documentaire/configuration; aucun appareil accédé |

Les suites simulées ne démontrent pas que Peergos est opérationnel ou stable à
512 MiB. Aucun média n’a été téléversé ou converti et aucune donnée S3 n’a été
lue ou écrite.

## Sources primaires consultées

- [Oracle Java 25 — Troubleshoot Memory Leaks](https://docs.oracle.com/en/java/javase/25/troubleshoot/troubleshooting-memory-leaks.html) : les options `-Xms` et `-Xmx` bornent la taille initiale et maximale du heap Java; Metaspace et mémoire native ont des contraintes distinctes, et une erreur mémoire peut venir de l’une ou de l’autre.
- [Linux kernel 7.1 — cgroup v2](https://docs.kernel.org/7.1/admin-guide/cgroup-v2.html) : dépasser `memory.high` provoque throttling/reclaim sans OOM immédiat garanti; `memory.max` est un hard cap qui peut appeler l’OOM killer; `memory.swap.max` borne le swap du cgroup concerné.

