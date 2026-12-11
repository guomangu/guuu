# QA Phase 6 — Validation intégrée, sécurité et documentation

## Résultat

Les suites automatisées Phase 3, 4 et 5 passent sur le code intégré. Les contrôles de syntaxe JavaScript/Python, le parsing JSON du schéma et `git diff --check` passent également. Les essais exécutés sont locaux et simulés; ils ne démontrent pas le fonctionnement d’une instance Peergos, d’un navigateur réel, d’un service externe ou des binaires multimédia.

## Commandes et résultats

| Commande | Résultat |
| --- | --- |
| `node --test peergos-mediacenter/tests/phase3.test.cjs` | Réussi, 14/14 assertions de test (10 suites principales, dont les sous-tests grants). |
| `node --test peergos-phase4-tests/phase4.test.cjs` | Réussi, 15/15. |
| `python3 -m unittest discover -s tests/phase5 -v` | Réussi, 29/29. Les appels TMDb, ffprobe et ffmpeg sont simulés. |
| `find peergos-* -type f \( -name '*.js' -o -name '*.cjs' \) -print0 \| xargs -0 -r -n1 node --check` | Réussi pour les fichiers JavaScript/CJS trouvés sous `peergos-*`. |
| `python3 -m py_compile ingest-media.py tests/phase5/test_ingest_media.py` | Réussi. Les caches générés ont été supprimés après la vérification. |
| `python3 -m json.tool ingest-metadata.schema.json >/dev/null` | Réussi : JSON lisible. Ce contrôle ne valide pas le schéma contre un validateur Draft 2020-12 complet. |
| `git diff --check 8a31efd..HEAD` | Réussi. |

Les suites Phase 3 et 4 vérifient les huit manifests intégrés, leurs limites de champs et permissions, les références aux ressources locales, l’absence de CDN, les contrats Peergos employés par les clients et les intégrités/licences attendues des vendors couverts. Les suites testent aussi les erreurs de forme des grants, les chemins de fichiers, la normalisation des métadonnées et les flux prioritaires des applications.

## Points de sécurité vérifiés

- Les manifests ne demandent que les permissions prévues par chaque application; les intégrations utilisent le sélecteur documenté, les routes de fichiers documentées et `STORE_APP_DATA` quand elles enregistrent des données privées.
- Les pages et feuilles de style référencent des ressources locales. Les contrôles statiques des scripts détectent les références d’exécution externes et les usages connus d’évaluation dynamique ou d’insertion HTML non fiable. Ce contrôle statique ne remplace pas une revue exhaustive de toutes les exécutions possibles.
- Le client Media Center n’accepte qu’un grant persistant explicitement demandé, valide sa forme et n’active pas de grant stale. Les identifiants `.` et `..` sont refusés; les chemins sont construits depuis les identifiants validés et les chemins relatifs.
- L’export Agenda échappe les champs non fiables `UID`, `SUMMARY`, `DESCRIPTION` et `LOCATION`; les CR/LF et contrôles ne peuvent pas ajouter de ligne ICS. Les règles RRULE utilisent une liste de propriétés autorisées et refusent les valeurs ou champs invalides.
- Le pipeline n’utilise pas de shell pour lancer les commandes, protège les destinations contre les sorties de racine par symlink et refuse l’écrasement par défaut. Les tests emploient des fixtures synthétiques et des mocks; aucune clé ni requête réseau réelle n’est utilisée.
- Les tests TMDb simulent les redirections inter-hôtes pour les métadonnées et images, vérifient le rejet d’une origine finale inattendue, l’absence de seconde requête vers l’autre hôte et l’absence de clé/URL sensible dans les erreurs.

## Compatibilité du catalogue avec l’ingestion

Le scanner testé reconnaît les sidecars d’ingestion `movie`, `series`, `episode` et `music`, dont les affiches/fonds et les sous-titres VTT. Les fichiers audio `.m4b` sont présentés comme des entrées génériques `music`; il n’existe pas de vue audiobook dédiée. Les archives de BD `.cbz` ne sont pas indexées par le Media Center; Comic Reader reste une application séparée.

## Limites et essais runtime bloqués

- Aucune instance Peergos n’était disponible : permissions effectives, réponses réelles des routes, grants réels, persistance, partage et accès aux fichiers Peergos n’ont pas été testés en runtime.
- Aucun essai E2E ou navigateur réel n’a été exécuté. Le rendu, l’accessibilité interactive, le comportement de lecture/décodage et la CSP effectivement envoyée par Peergos restent à valider sur une instance compatible.
- Aucun appel réseau/TMDb réel, aucune donnée média réelle et aucun secret n’ont été utilisés. Les tests ne valident pas la disponibilité, les quotas ou le comportement actuel du service externe.
- Les commandes ffprobe/ffmpeg et les opérations sur les médias sont simulées. L’installation, les codecs présents et le résultat de conversion sur des médias réels n’ont pas été vérifiés.
- Aucune configuration DNS/S3 ni aucun déploiement n’a été effectué.
