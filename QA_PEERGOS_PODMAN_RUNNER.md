# QA — Peergos Podman runner

## Résultats

- Tests ciblés `python3 -B -m unittest discover -s tests/phase5 -p 'test_run_peergos_podman.py' -v` : **20/20 réussis**.
- Suite Phase 5 `python3 -B -m unittest discover -s tests/phase5 -p 'test_*.py' -v` : **70/70 réussis**.
- Dry-run local sur la version intégrée : code de sortie **0**, configuration mode `0600` inchangée et aucune fuite de valeur sensible observée.
- Les tests synthétiques vérifient l’absence des sentinelles S3 dans argv, environnement et sorties. La préflight cgroup simulée utilise la même image et les plafonds RAM, swap et CPU; sa commande n’inclut ni réseau, ni configuration, ni environnement S3, ni volume. Un écart de limite empêche le démarrage du serveur. Le conflit simulé sur `10.8.0.4:8888` refuse le runtime.
- Le gate ressources est testé avec des fichiers `meminfo`/`vmstat` temporaires, un `sleeper` simulé et une taille de page mockée. Cinq intervalles de deux secondes couvrent bien dix secondes; chaque observation exige au moins 2 Gio disponibles. Il accepte un faible swap-in à chacun des cinq intervalles ainsi que des entrées isolées sous 64 Kio/s et 1 Mio cumulée; la limite exacte de débit est acceptée. Il refuse un dépassement de débit ou de cumul, toute sortie swap, toute baisse des compteurs et `MemAvailable` sous 2 Gio au baseline comme aux échantillons ultérieurs. Le cas cumulatif étendu utilise davantage d’intervalles simulés pour exercer le plafond de 1 Mio indépendamment du plafond par intervalle.

## Limites

La préflight cgroup et le gate ressources sont testés uniquement avec des mocks; les tests ne lisent pas le `/proc` de l’hôte. Aucun conteneur Peergos ni accès ou transfert S3 réel n’a été exécuté; ces résultats ne valident donc pas l’application effective des plafonds par Podman sur l’hôte.
