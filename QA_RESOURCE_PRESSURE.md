# Pression mémoire Peergos et disponibilité HTTP

Observation du 15 décembre 2026 sur la version de production 127.

## Mesures

Deux requêtes HTTPS publiques ont expiré après 8 et 12 secondes. Une requête vers Peergos dans son espace réseau a également expiré après 12 secondes. Le serveur et le contrôleur étaient actifs. Le groupe de contrôle utilisait environ 405 Mio, avec un seuil `memory.high` inférieur à cette valeur. Le compteur `high` dépassait 440 000 et continuait d’augmenter. Les compteurs CPU du groupe montraient une forte part de temps système. Les indicateurs de pression mémoire de l’hôte étaient élevés.

Ces mesures sont compatibles avec une récupération de mémoire répétée. D’autres charges de l’hôte peuvent contribuer aux délais.

## Correction et contrôle

Le calcul du seuil souple conserve désormais le jeu de travail courant et autorise jusqu’à 32 Mio de marge supplémentaire, dans les limites de la part de mémoire disponible et du plafond dur existant. Les limites `memory.max` et `memory.swap.max=0` restent inchangées.

Après vérification en lecture seule des identités et limites, seul le contrôleur a été rechargé. Le serveur Peergos n’a pas été redémarré. Sur les quatre échantillons suivants, le compteur `high` a cessé d’augmenter après le premier ajustement. La requête locale de contrôle a répondu HTTP 200 en environ 0,002 s et la requête publique HTTP 200 en environ 0,42 s. Ces observations ponctuelles ne mesurent pas le débit d’un téléversement réel.

Les tests déterministes couvrent la mémoire disponible nulle, la marge du jeu de travail et le respect du plafond dur. Le calcul est dans `tools/peergos_resource_budget.py` et les tests dans `PeergosAdaptiveResourceBudgetTests`. La recette locale se lance avec `python3 -B tools/run_validation.py`.

## Surveillance

Une pression soutenue peut encore provoquer un manque de mémoire au plafond dur. Surveiller les compteurs du groupe de contrôle, les délais HTTP et la mémoire disponible avant un transfert important. Un test réel de bout en bout avec un fichier de 2,1 Go reste à effectuer sur un compte autorisé.
