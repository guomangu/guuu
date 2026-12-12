# QA — Peergos Podman runner

## Résultats

- Tests ciblés `python3 -B -m unittest discover -s tests/phase5 -p 'test_run_peergos_podman.py' -v` : **13/13 réussis**.
- Suite Phase 5 `python3 -B -m unittest discover -s tests/phase5 -p 'test_*.py' -v` : **63/63 réussis**.
- Dry-run local sur la version intégrée : code de sortie **0**, configuration mode `0600` inchangée et aucune fuite de valeur sensible observée.
- Les tests synthétiques vérifient l’absence des sentinelles S3 dans argv, environnement et sorties. La préflight cgroup simulée utilise la même image et les plafonds RAM, swap et CPU; sa commande n’inclut ni réseau, ni configuration, ni environnement S3, ni volume. Un écart de limite empêche le démarrage du serveur. Le conflit simulé sur `10.8.0.4:8888` refuse le runtime.

## Limites

La préflight cgroup est uniquement testée avec des mocks. Aucun conteneur Peergos ni accès ou transfert S3 réel n’a été exécuté; ces résultats ne valident donc pas l’application effective des plafonds par Podman sur l’hôte.
