# Cycle 77 — Diagnostic sûr du contrôleur cgroup

## Résultat

Le Cycle 77 corrige un défaut de comparaison probable dans le contrôleur des ressources Peergos. Le noyau exprime `memory.high` en pages : une demande en octets non alignée est tronquée à la page inférieure, puis sa lecture renvoie cette valeur alignée. L'ancien contrôle comparait exactement les octets demandés et observés. Le contrôleur aligne maintenant la cible avant l'appel Podman et compare la lecture cgroup à cette même cible canonique.

Le diagnostic est **fortement probable, mais pas directement prouvé par la mesure historique**. Le journal conservé contient le message générique de divergence. Le chemin de code établit que `podman update` est revenu avec succès et que l'échantillon cgroup a été lu et validé avant cette divergence, mais les dimensions observées n'ont pas été conservées. Un inspect Podman filtré après l'unique update indiquait une réservation de `572672409` octets. Avec des pages de 4096 octets, le reste vaut 2457 et la valeur canonique prédite est `572669952` octets. Si la réservation inspectée correspond à la cible soumise, la troncature de `memory.high` explique l'échec de comparaison. Aucun relevé cgroup historique ne permet de confirmer que cette dimension a effectivement divergé. La valeur CPU configurée `2.0` rapportée par inspect n'est pas une preuve de lecture effective de `cpu.max`.

## Changement et garanties conservées

- La cible `memory.high` est arrondie vers le bas à la taille de page avant `podman update`; une valeur devenue nulle ou supérieure au hard cap échoue fermée avant l'appel.
- Le contrôleur réutilise la même cible alignée pour éviter des mises à jour répétées causées par l'arrondi.
- Les diagnostics n'indiquent que les dimensions en désaccord. Pour `memory.high`, ils donnent les octets demandés et observés; pour `cpu.max`, les cœurs demandés et observés. Ils ne divulguent ni sortie Podman libre, identifiant complet, argv, variable d'environnement ni secret.
- Aucun seuil de tolérance n'a été ajouté. Le hard cap RAM, le contrôle `memory.swap.max=0`, le quota CPU et sa comparaison existante restent en vigueur.

Les tests synthétiques injectent la taille de page et couvrent les restes 0, 1 et page-1, la cible près du hard cap, l'alignement vers zéro qui doit échouer avant Podman, le readback page-aligné et la conservation des contrôles hard/no-swap/CPU. Ils vérifient également la prédiction arithmétique pour la réservation inspectée sans la présenter comme une lecture cgroup historique.

## Validation intégrée

Après fusion, les validations ont été relancées sur `main` intégré :

- `python3 -B -m unittest tests.phase5.test_run_peergos_podman` : **81/81**;
- `python3 tools/run_validation.py` : **6/6 suites**, code retour 0 :
  - Media Center Phase 3 : **135/135**;
  - calendrier release catalog : **23/23**;
  - Phase 4 agrégée : **157/157 sur 9 fichiers**;
  - Preview : **61/61**;
  - Phase 5 sûre : **23/23**;
  - audit des manifests : **8/8**.

Les compteurs sont des périmètres distincts et ne s'additionnent pas. Syntaxe Python et `git diff --check` ont également passé sur `main`.

## Limites et sécurité

Cette phase a utilisé uniquement des mocks/fixtures hermétiques. Aucun conteneur ni service Peergos/Podman/systemd/cgroup n'a été démarré ou modifié; aucune requête réseau, lecture de `.env`, clé S3, bucket, compte, grant, upload, média ou appareil n'a été touché. Aucun redémarrage ni essai runtime n'a eu lieu. Cycle 74 reste **BLOCKED** : le runtime précédent n'a pas répondu et la mesure cgroup fautive n'a pas été préservée; ce correctif statique ne prouve pas que le prochain démarrage sera opérationnel. Aucun changement UI n'était dans le périmètre, donc une revue BrowserOS n'était pas applicable.

## Sources primaires

- [Podman `update`](https://docs.podman.io/en/stable/markdown/podman-update.1.html) — sémantique des options de mise à jour et réservation mémoire.
- [Linux cgroup v2, documentation noyau 6.6](https://docs.kernel.org/6.6/admin-guide/cgroup-v2.html) — interfaces `memory.high`, `memory.max` et `cpu.max`.
- [Linux `page_counter.c`, commit 6eb9466](https://linux.googlesource.com/linux/kernel/git/torvalds/linux/%2B/6eb9466f75c175c44520954be7bf501fb5628f99/mm/page_counter.c) — parsing des quantités mémoire et conversion octets/pages.
- [Linux `memcontrol.c`, commit 6eb9466](https://linux.googlesource.com/linux/kernel/git/torvalds/linux/%2B/6eb9466f75c175c44520954be7bf501fb5628f99/mm/memcontrol.c) — traitement et lecture de `memory.high`.

Ces sources établissent la sémantique d'arrondi, pas la valeur cgroup réellement lue lors de l'incident.
