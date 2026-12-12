# QA — Plafonds des ressources média

## Portée

Validation des garde-fous d’upload, de Clip Studio, du pipeline FFmpeg, de la configuration publique et des limites JVM/Compose. Les tests utilisent des fichiers synthétiques temporaires, des appels FFmpeg simulés et des transferts en mémoire. Aucun média utilisateur ni bucket S3 n’a été lu ou modifié; Peergos n’a pas été démarré.

## Diagnostic observé et limites effectives

Le transfert observé précédemment utilisait l’upload natif Peergos de Drive, pas la file d’import du Media Center. Le MKV de 2 105 978 177 octets a échoué vers 37 %. Le bucket est passé de 8 812 objets / 2 529 379 octets à 9 995 objets / 822 877 289 octets; ces objets partiels sont des données chiffrées préservées. Pendant le transfert, le swap a atteint environ 7,4 Gio, la mémoire disponible est passée sous 1 Gio, le load était autour de 35,6 et l’I/O wait autour de 55–59 %. Aucun OOM JVM n’a été identifié. Aucun objet du bucket n’a été supprimé ou modifié dans ce jalon.

Configuration plafonnée intégrée :

- JVM Peergos : `-Xms128m -Xmx768m -XX:ActiveProcessorCount=2`; cgroup : 1536 Mio mémoire et 2 CPU;
- FFmpeg : 2 threads, délai par défaut 2 h (maximum 4 h), entrée 20 Gio, sortie 30 Gio;
- Clip Studio navigateur : entrée 32 Mio, sortie 64 Mio;
- file Media Center : bloc maximal 5 Mio, 1000 entrées, volume cumulé maximal 2 Tio, un transfert actif.

Ces valeurs bornent les processus concernés; elles ne démontrent pas que toute pression de ressources est éliminée. Les limites n’ont pas été mesurées en exécution réelle sur la machine contrainte.

## Résultats automatisés

Toutes les commandes ci-dessous ont terminé avec le code `0`.

| Commande | Résultat |
| --- | ---: |
| `node peergos-phase4-tests/phase4-upload-queue.test.cjs` | 16/16 |
| `node peergos-phase4-tests/phase4.test.cjs` | 46/46 |
| `node peergos-mediacenter/tests/phase3.test.cjs` | 26/26 |
| `python3 -B -m unittest discover -s tests/phase5 -v` | 39/39 |
| `python3 -B -m unittest discover -s tests/preview -v` | 44/44 |

Couverture ajoutée ou vérifiée :

- upload séquentiel de 100 références synthétiques; aucun chargement complet des fichiers; blocs limités à 5 Mio; file plafonnée à 1000 entrées et 2 Tio;
- rejet des valeurs de configuration publique dépassant les plafonds Clip Studio et upload; libération des références `File` après réussite et coalescence des rendus de progression;
- Clip Studio : entrée 32 Mio, sortie 64 Mio, refus avant lecture/WASM, argument FFmpeg `-fs`, absence d’export au-delà du plafond et nettoyage des fichiers/worker WASM;
- ingestion : threads bornés, délai, taille d’entrée vérifiée avant `ffprobe`, taille de sortie, suppression des sorties temporaires et remux sans threads d’encodeur;
- builder public : allowlist entière seulement, rejet des valeurs hors limites/doublons/syntaxe shell et absence d’une sentinelle S3 dans les fichiers générés;
- Compose : `JAVA_TOOL_OPTIONS`, heap JVM inférieur au plafond conteneur, limites mémoire/CPU et valeurs cohérentes avec `.env.example`.

## Vérifications statiques et configuration

- `node --check` sur `upload-queue.js`, `app.js`, les deux configurations générées et les deux suites Phase 4 : réussi.
- `PYTHONPYCACHEPREFIX=/tmp/guuu_caps_pycache python3 -m py_compile ingest-media.py tools/build_public_media_config.py tests/phase5/test_ingest_media.py tests/phase5/test_media_resource_caps.py` : réussi.
- `python3 -B -c 'import yaml; yaml.safe_load(open("docker-compose.yml", encoding="utf-8")); print("docker-compose.yml: YAML parse OK")'` : réussi (PyYAML 6.0.3).
- Le test Compose Phase 5 valide également les variables JVM/cgroups et leur relation.
- `docker compose --env-file .env.example config --quiet` n’a pas pu être exécuté : la commande `docker` n’est pas installée dans cet environnement (code 127). Aucun conteneur n’a été lancé.
- Sur `main`, le mini-orchestrateur a exécuté `python3 -B tools/build_public_media_config.py`; les deux fichiers `media-limits.generated.js` ont donc été produits depuis le `.env` local ignoré. `git check-ignore -v` confirme que les sorties sont ignorées. Elles exposent uniquement les plafonds entiers publics : 32 Mio, 64 Mio, 5 Mio, 1000 fichiers et 2 Tio; aucun secret n’y figure.
- Le mini-orchestrateur a vérifié que `.env` est en mode `600` et ignoré par Git; aucune valeur secrète n’a été affichée. Les tests du builder utilisent des fichiers `.env` synthétiques et valident les valeurs de `.env.example` séparément.

## Revue interface

Selon le compte rendu du mini-orchestrateur dans BrowserOS, le picker natif ne s’est pas ouvert dans l’onglet utilisateur. Le contrôle de dépassement a donc utilisé un événement synthétique avec un `File` vide déclaré à 33 554 433 octets; le traitement était désactivé, aucun contenu n’a été alloué et aucun FFmpeg n’a été lancé. La console ne signalait pas d’erreur et l’onglet est revenu à `/`. Ce contrôle valide le refus de sélection au-dessus de 32 Mio, pas l’interaction native du picker.

## Limites de validation

- Les tests FFmpeg simulent le processus avec des fichiers synthétiques; ils ne lancent pas d’encodage vidéo réel et ne mesurent pas la consommation RAM/CPU.
- Aucun essai final d’upload réel, de streaming depuis le stockage, de MKV ou de musique utilisateur n’a été effectué. Peergos est resté arrêté; aucune donnée S3 n’a été modifiée. La capacité de lire après conversion/stockage reste à vérifier après un contrôle des ressources.
- L’upload natif Peergos, qui avait échoué précédemment, suit un chemin distinct de la file d’import du Media Center testée ici.
- `docker compose config` et tout runtime Docker/Peergos n’ont pas été exécutés : la commande Docker manque dans cet environnement. Seuls le parse YAML et les assertions statiques Compose ont été vérifiés.
