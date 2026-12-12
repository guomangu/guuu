# QA — Configuration Peergos protégée

## Résultat automatisé

`python3 -B -m unittest discover -s tests/phase5 -p 'test_peergos_secure_config.py' -v` passe **11/11** et `python3 -B -m unittest discover -s tests/phase5 -v` passe **50/50**. La suite couvre le générateur et les garde-fous Compose : liste blanche des cinq paramètres S3, destination `PEERGOS_DATA_DIR`, mode `0600`, écriture atomique, préservation d’un fichier existant en cas d’échec, clés absentes/dupliquées, contrôles et syntaxe invalides, valeurs dotenv avec `=`, ainsi que l’absence de sentinelles dans la sortie CLI de succès. La suite vérifie aussi que Compose ne transmet pas les identifiants S3 dans `command` ou `environment`, que `PEERGOS_PATH` correspond au volume monté et que la procédure est documentée.

`python3 -B -m py_compile tools/build_peergos_config.py` et `git diff --check` passent.

Les fixtures contiennent uniquement des valeurs synthétiques. Le générateur écrit dans des dossiers temporaires; aucun secret du `.env` réel n’est inclus dans les tests ni leurs sorties.

## Configuration vérifiée statiquement

- `tools/build_peergos_config.py` lit `.env` sans évaluer de syntaxe shell et ne sélectionne que `S3_BUCKET`, `S3_REGION`, `S3_ENDPOINT`, `S3_ACCESS_KEY` et `S3_SECRET_KEY`.
- Le fichier Peergos produit est `<PEERGOS_DATA_DIR>/config`, écrit en mode `0600` par remplacement atomique. Les paramètres non-S3 déjà présents sont préservés.
- Compose pointe `PEERGOS_PATH` sur `/opt/peergos/data` et monte `PEERGOS_DATA_DIR` à ce chemin. Les valeurs d’accès S3 ne figurent plus dans `command` ni `environment`.
- La validation Compose documentée emploie `config --quiet` pour ne pas afficher la configuration interpolée.
- Une vérification locale booléenne confirme que les cinq champs de `peergos-data/config` correspondent à la liste blanche du `.env` (`True`); aucune valeur n’a été imprimée. `.env` et `peergos-data/config` sont en mode `0600` et ignorés par Git.

Le CLI de succès a été contrôlé pour stdout/stderr. Les erreurs de parsing sont testées directement via l’API du générateur; un subprocess CLI en échec n’est pas couvert ici.

## Blocage du test réel

Aucun conteneur Peergos n’a été démarré et aucun endpoint S3 contacté pendant cette validation. Le premier préflight avait relevé **2 063 Mio** disponibles avec des entrées swap répétées; le dernier relevait **2 154 Mio** disponibles, à seulement 106 Mio du seuil de sécurité de 2 GiB, et un échantillon swap ponctuel. Aucun lancement n’a été tenté. Podman rootless annonce cgroup v2 avec le gestionnaire systemd, mais l’application effective des limites cgroup n’a pas été vérifiée sur un conteneur Peergos actif.

Aucun MKV ni fichier musical n’a été ouvert, uploadé, converti ou lu. Les objets S3 partiels antérieurs n’ont pas été touchés. La validation de l’upload, du streaming, de l’effet des plafonds en exécution et de la configuration Peergos active reste à faire après un préflight stable.

## Revue navigateur

Non exécutée : ce jalon ne modifie pas l’interface. Aucun parcours dans BrowserOS n’était nécessaire.
