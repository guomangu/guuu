# QA Cycle 109 — S3 et runtime local

## Résultats

| Contrôle | Statut | Résultat |
| --- | --- | --- |
| Générateur Peergos et protection de la configuration | PASS | Écriture temporaire, permissions restrictives, validation d’entrées, échec atomique et absence de valeurs secrètes dans la sortie vérifiés. |
| Runner Peergos et budgets de ressources | PASS | Runner simulé, budgets adaptatifs, contrôles cgroup simulés, collisions de ports et préflight vérifiés. |
| Configuration publique média | PASS | Génération déterministe, limites et rejet de configuration invalide vérifiés. |
| Validation locale complète | PASS | 6/6 suites, code de sortie 0; audit de 8 manifests réussi. |
| Vérification réseau du stockage externe | NOT TESTED | Aucun accès réseau au stockage externe pendant cette QA. |
| Écriture réelle et lecture de retour | NOT TESTED | Le chemin de stockage en lecture/écriture n’est pas prouvé. |

## Commandes exécutées

```text
python3 -B -m unittest -v tests.phase5.test_peergos_secure_config tests.phase5.test_run_peergos_podman tests.phase5.test_peergos_resource_preflight tests.phase5.test_public_media_config
Ran 109 tests in 1.176s
OK

python3 -B tools/run_validation.py
All 6 suites passed; global exit=0
```

La validation complète a également rapporté 61 tests Preview réussis, 27 tests Phase 5 sûrs réussis et l’audit de permissions réussi pour 8 manifests.

## Correction du contrôleur cgroup et nouvel essai

Le premier lancement Peergos s’est arrêté après 18 secondes avec `exit=143` et
`OOMKilled=false`. Le journal du contrôleur a identifié un écart de readback de
`memory.high` : Podman 5.8.11 retournait une ancienne valeur après
`podman update --memory-reservation`. Un probe Podman jetable a aussi montré que
`podman update --cpus` restaure cette ancienne valeur. Les deux probes n’avaient
ni volume, ni secret, ni réseau, ni accès S3.

Le contrôleur intégré au commit `53e433b` résout le PID actif, confirme que son
cgroup leaf est sous le scope `libpod-<ID>.scope`, applique d’abord le quota CPU
si besoin, écrit seulement `memory.high` sur le leaf puis relit la valeur. Il
vérifie l’identité du conteneur, le hard cap, `memory.swap.max=0` et le readback
avant de continuer. Probes contrôleur réussis : changement high seul, hausse
jusqu’au hard cap, puis changement CPU suivi d’une réécriture du high; les
valeurs lues depuis l’hôte et le conteneur concordent.

Régressions intégrées : 11/11 tests de préflight, 34/34 contrôleur/préflight,
116/116 tests ciblés et `tools/run_validation.py` 6/6 PASS.

## État du nouvel essai de production

Peergos a redémarré sur le volume existant sauvegardé, avec l’image épinglée et
`use-s3=true`. Le contrôleur reste actif; le cgroup relu indique
`memory.max=521142272`, `memory.high=521142272`, `memory.swap.max=0` et deux
CPU. `PEERGOS_DOMAIN` et `-public-domain` valent `guuu.fr`. Le bucket répondait
HTTP 200 à `HeadBucket`; aucun objet n’a été écrit ni supprimé pour ce contrôle.
Les blocs de fichiers sont configurés sur le blockstore S3; la base et les
métadonnées Peergos demeurent locales dans `peergos-data`.

Le serveur n’est toutefois pas vérifié comme joignable : `ss` voit les
listeners `10.8.0.4:8888` et `10.8.0.4:3333`, mais les GET locaux expirent.
BrowserOS montre `ERR_CONNECTION_CLOSED` sur `api.guuu.fr`; les navigations vers
les domaines et l’IP directe expirent au niveau CDP. La navigation apex a
affiché le titre `api.guuu.fr` pendant l’échec; faute de réponse HTTP inspectable,
le code de statut et la destination exacte de cette redirection restent
indéterminés. Le `.env` local pointe vers `guuu.fr` et le Caddyfile du projet
ne contient pas de redirection vers `api.guuu.fr` (Caddy n’a pas été lancé).

Le jalon reste bloqué jusqu’à ce que le routage amont permette les GET à
`guuu.fr` → `10.8.0.4:8888` et `api.guuu.fr` → `10.8.0.4:3333` sans fermer la
connexion ni rediriger l’apex vers une destination inattendue. Après reprise,
valider les deux routes dans BrowserOS; le round-trip objet S3 demeure non
testé et nécessite un objet de test autorisé.

## Limites de cette validation

Les suites S3/runtime emploient des fixtures synthétiques et des dépendances simulées. Elles ne prouvent ni l’authentification auprès du stockage externe, ni la lecture/écriture d’objet. Aucun objet, grant ou réglage externe n’a été consulté ou modifié. Les données persistantes et les médias réels n’ont pas été ouverts.

Un round-trip reste à exécuter uniquement avec une identité/bucket de test autorisés et un consentement explicite à l’écriture de données de test.

## Audit du chemin `S3-List-*` (source Peergos épinglée)

Le commit source Peergos `9de7934d65a9cd6460468ce1cafae87808128667` fixe
`S3BlockStorage.LIST_PARALLELISM` à 64 et démarre 64 workers `S3-List-*` pour
`applyToAllVersionsParallel()`. Les workers appellent `ListObjectVersions` avec
des plages de clés concurrentes, puis attendent la fin de toutes les plages.
Cela correspond directement aux noms de threads observés par JHSDB.

Dans cette version, les seuls appelants de cette méthode sont le backfill du
miroir CBOR, le GC (versions de blocs CBOR/raw) et la migration de partition.
La partition observée est marquée terminée (`done=1`); `Main` ne démarre donc
pas cette migration au démarrage. Le GC S3 n’est lancé que si la combinaison
`useIPFS`/`useS3` le rend disponible, que `enable-gc=true` et que la partition
est terminée; lorsqu’il démarre, il lance immédiatement un cycle avant son
premier délai. Le backfill ne démarre que si `cbor.s3.backfill=true` et qu’un
miroir CBOR est configuré. Ainsi, avec les preuves actuellement disponibles,
GC et backfill restent les deux déclencheurs plausibles; les métriques cgroup
ne permettent pas de choisir entre eux. Il faut confronter les indicateurs
effectifs correspondants et les logs Peergos, sans exposer de valeurs S3.

Le worker réessaie sans limite de tentatives les erreurs classées transitoires
(rate limit, timeout socket/TLS et erreurs réseau), avec un délai exponentiel
commençant à 100 ms. L’appel HTTPS épinglé a un délai de connexion de 5 s et
un read timeout de 6 s; les réponses 5xx transitoires sont également
représentées comme rate limit. Sous une panne persistante, un lot ne se termine
donc pas pendant une durée opérationnelle prévisible et le `done.join()` peut
rester bloqué. Le délai est un `int` doublé sans plafond; son débordement finit
par provoquer un échec au lieu d’un retry contrôlé. La limite mémoire et le
quota CPU ne déclenchent pas eux-mêmes un scan, mais `memory.high` inférieur à
l’usage, la forte pression PSI et le throttling CPU observés peuvent aggraver
les délais et favoriser les erreurs transitoires. Le code fixe 64 workers et
ne montre pas de réglage de concurrence lié à ces budgets.

Le chemin du backfill miroir peut aussi écrire les blocs CBOR manquants dans le
bucket miroir. Aucun backfill n’a été exécuté ni aucune écriture S3 effectuée
pendant cet audit. Les indicateurs de configuration runtime n’ont pas été lus
dans `.env` et le conteneur actif n’a pas été modifié. La cause exacte du scan
actuel reste donc à confirmer depuis les flags/logs runtime par l’opérateur.

La configuration Peergos S3 crée aussi un cache CBOR fichier local (limite
1 Gio dans le mode S3 courant du `Builder`) et un `FileBlockBuffer` sur disque.
Pour les petits blocs, le chemin d’écriture les place d’abord dans ce buffer,
les ajoute à la file de flush, envoie le bloc vers S3 puis supprime le fichier
buffer après succès; une erreur remet l’élément en file. Le cache reste
évictable. Donc S3 est le blockstore distant visé, mais l’implémentation ne
garantit pas « aucun octet de fichier écrit localement » : cache et tampon de
reprise sont sur le volume Peergos. Si cette formulation est une exigence
littérale, le critère n’est pas satisfait par le source épinglé; aucun
changement de ce mode de stockage n’a été tenté.

Sources primaires : [S3BlockStorage.java au commit épinglé](https://github.com/Peergos/Peergos/blob/9de7934d65a9cd6460468ce1cafae87808128667/src/peergos/server/storage/S3BlockStorage.java), [Builder.java](https://github.com/Peergos/Peergos/blob/9de7934d65a9cd6460468ce1cafae87808128667/src/peergos/server/Builder.java), [FileBlockBuffer.java](https://github.com/Peergos/Peergos/blob/9de7934d65a9cd6460468ce1cafae87808128667/src/peergos/server/storage/FileBlockBuffer.java), [Main.java](https://github.com/Peergos/Peergos/blob/9de7934d65a9cd6460468ce1cafae87808128667/src/peergos/server/Main.java), [GarbageCollector.java](https://github.com/Peergos/Peergos/blob/9de7934d65a9cd6460468ce1cafae87808128667/src/peergos/server/storage/GarbageCollector.java) et [NettyPinnedHttps.java](https://github.com/Peergos/Peergos/blob/9de7934d65a9cd6460468ce1cafae87808128667/src/peergos/server/util/NettyPinnedHttps.java).

Validation relancée sur `main` après intégration des commits runtime `53e433b`,
`9c902cd`, `a21e4f5`, `2052adf` et du merge `3e4b7f1` :
`python3 -B tools/run_validation.py` — 6/6 suites PASS, sortie 0; la suite
Phase 5 inclut 34/34 tests locaux de contrôleur/préflight. Ce runner précise
qu’il ne lit pas le vrai `.env`, ne contacte pas Peergos/S3 et n’accède ni aux
cgroups ni aux médias. Ces tests ne valident donc pas le chemin de listing S3
ni le runtime actif.
