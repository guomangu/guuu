# Mise en production du cycle 124

## Version publiée

Peergos 1.46.0 avec le correctif de navigation native GUUU du cycle 124 et la suite 1.0.3-cycle124 sont en service sur https://guuu.fr. Le JAR validé porte l’empreinte SHA256 `41db1193ff952f973717d031ecaa247767f6349da49de3b4a997143dca6cfe56`. Le patch et la procédure de construction sont décrits dans [la documentation du correctif](integrations/peergos-web-ui/cycle124.md).

Les huit entrées Media Center, PDF Studio, Kanban, Clip Studio, Agenda, Podcaster, Comics & Manga et Wiki sont accessibles directement dans le menu Peergos. Les outils s’affichent dans la zone principale. Les confirmations de sortie des outils contenant des résultats locaux restent disponibles pour protéger le travail en cours.

## Vérifications

- Les 10 suites automatisées ont réussi. La revue BrowserOS Neo sur une instance isolée a couvert les huit modules, la navigation mobile et les confirmations.
- Sur guuu.fr, les huit modules ont été ouverts dans le compte déjà connecté. Le remplacement de la suite existante a conservé son identité et ses permissions.
- Le serveur et le contrôleur de ressources sont actifs et activés dans systemd. La version précédente est arrêtée et conservée pour le retour arrière.
- Une sauvegarde cohérente des métadonnées locales a été créée avant le changement et son archive a été vérifiée. Le bucket S3 configuré est resté inchangé.
- Après installation, la liste du bucket était accessible et trois blocs récents ont été relus avec une empreinte SHA256 valide. La proximité temporelle ne prouve pas à elle seule que ces trois blocs correspondent à des fichiers précis.

## Route API

Le contrôle public de `GET /api/v0/blockstore/props` renvoie 200 sur guuu.fr et 404 sur api.guuu.fr. Les journaux du serveur indiquent que le Host api.guuu.fr est refusé. Avec un en-tête Host guuu.fr explicite sur la connexion HTTPS à api.guuu.fr, le contrôle renvoie 200. La règle effective de transmission du Host dans Zoraxy reste à vérifier côté VPS. Voir le cycle 123.

## Exploitation

Les unités actives sont `guuu-peergos-prod-124.service` et `guuu-peergos-controller-124.service` dans systemd utilisateur. Le conteneur précédent et ses unités 121 restent disponibles pour un retour arrière. Arrêter le contrôleur puis le serveur 124 avant de relancer les unités 121 afin de préserver l’accès exclusif au volume. Vérifier la disponibilité de guuu.fr et le contrôleur après le retour. Les sauvegardes et paramètres privés de déploiement sont conservés hors Git dans l’état local de l’exploitant.
