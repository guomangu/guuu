# Mise en service GUUU 132

Le 15 décembre 2026, le JAR natif du cycle 132 a été mis en service sur guuu.fr. Son SHA-256 est `203eb0ea589a24673b7935020ba654fd3c97968ed4a067f062717a30c8db55d4`. La comparaison structurelle et les essais locaux sont décrits dans [le rapport du cycle](QA_CYCLE132.md).

## Contrôles de mise en service

Une activité réseau faible a été observée sur six intervalles de cinq secondes avant l’arrêt contrôlé. Cette mesure ne garantit pas l’absence d’un transfert momentanément inactif. Le serveur précédent a été arrêté avant la sauvegarde du volume local. Le contenu de l’archive et son SHA-256 ont été vérifiés. Le candidat a ensuite été démarré seul sur ce volume.

Le serveur et le contrôleur 132 sont actifs et activés au démarrage. Les services 127 sont arrêtés et désactivés. Le fichier JavaScript de métadonnées servi localement et publiquement, après décompression HTTP, correspond au fichier du JAR. Les deux pages Media Center et Comics répondent HTTP 200. Les six anciennes pages PDF Studio, Kanban, Clip Studio, Agenda, Podcaster et Wiki répondent HTTP 404. Le stockage privé des anciens outils a été conservé.

Le contrôle initial comparait les octets compressés au contenu du JAR. Il a été corrigé pour décompresser la réponse avant comparaison. Le contrôle final a réussi. Le lancement sur un compte utilisateur réel, un transfert de 2,1 Go, un jeton TMDb valide et un téléviseur physique restent à vérifier.

## Sauvegarde et retour arrière

L’état privé du déploiement se trouve dans `~/.local/state/guuu-prod-132/`. Il contient le JAR, la configuration de version, le script de mise en service et une sauvegarde locale sensible avec son empreinte. Conserver cette sauvegarde hors du dépôt et limiter son accès. Elle ne contient pas une copie indépendante de tous les blocs S3.

Pour revenir à la version précédente, contrôler l’activité réseau, arrêter les services 132, vérifier que le conteneur 132 est arrêté, puis réactiver et démarrer les services 127. Ne jamais démarrer deux serveurs sur le même volume. Vérifier ensuite les réponses HTTP locale et publique ainsi que les empreintes des ressources attendues. Le retour au JAR précédent réutilise le volume existant. Une restauration du volume depuis l’archive demande une intervention distincte et une vérification des données récentes.

## Démarrage après redémarrage de l’hôte

Un redémarrage de l’hôte est survenu avant la bascule. L’adresse VPN n’était pas encore disponible lors des premières tentatives du service 127. Le service a été relancé après connexion du VPN et la réponse HTTP a été vérifiée. La cause du redémarrage de l’hôte n’a pas été établie.

Les unités 127 et 132 disposent maintenant d’un contrôle préalable de l’adresse de liaison, avec un délai de 120 secondes. Le script `tools/wait_for_bind_address.py` attend que l’adresse configurée soit disponible et échoue proprement si le délai expire. Les tests couvrent l’attente, l’expiration et les erreurs de configuration.
