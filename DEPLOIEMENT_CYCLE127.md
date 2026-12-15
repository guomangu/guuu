# Mise en production GUUU, cycles 125 à 127

## État publié

Le 15 décembre 2026, guuu.fr sert Peergos 1.46 avec les huit entrées GUUU dans le menu latéral. Chaque entrée ouvre son outil dans la zone de contenu de Peergos. Les dialogues de choix de fichiers et de dossiers restent les dialogues d’autorisation de Peergos.

Le code client GUUU est livré dans le JAR sous `/apps/guuu-suite-126/`. Ce choix évite que l’ouverture des outils dépende d’une copie complète des ressources depuis une archive chiffrée dans le compte. Le routage ne sert que les chemins présents dans l’inventaire SHA-256. Les données d’application, les autorisations et les fichiers choisis continuent de passer par les API privées de Peergos. Le code client et les notices sont accessibles publiquement depuis le site. Aucun fichier de bibliothèque utilisateur n’est inclus dans le JAR.

Le compte existant possède déjà l’application Peergos_GUUU, dont l’identité permet d’afficher les entrées natives. Le numéro affiché dans les propriétés de cette application peut encore correspondre au manifeste installé. La version du serveur déployé est suivie par le service système et le JAR. Une nouvelle installation de compte nécessite toujours le manifeste et les permissions de l’application.

## Corrections et vérifications

- Les chemins du sélecteur de dossiers de Media Center et Podcaster ont été corrigés. Le message `intercept-me-nr…` correspond à un ancien mécanisme de flux du bac à sable. Le correctif remplace cette navigation artificielle par l’enregistrement direct du port. La cause exacte du 404 historique n’a pas pu être reproduite.
- Après un arrêt du service worker, les requêtes attendent jusqu’à cinq secondes la reconnexion de leur instance. Les demandes sont regroupées par identifiant et les notifications ciblent le bac à sable concerné. Sans reconnexion, le serveur de ressources renvoie 503. Le navigateur peut ensuite réessayer.
- Les 11 suites de validation passent, dont les tests d’inventaire des 87 ressources, des permissions, du routage et les 11 scénarios Node de reconnexion. Les tests de redémarrage utilisent des scripts amont épinglés et des clients simulés.
- Dans BrowserOS Neo, les huit entrées ont été ouvertes sur guuu.fr. Le sélecteur de dossier Media Center s’est ouvert et a été annulé sans accorder de nouveau droit. Aucun nouveau 503 n’a été observé lors de cette revue. Un test isolé précédent a couvert la lecture et le déplacement dans une vidéo synthétique ainsi que la persistance Kanban.
- Le stockage S3 configuré répond. La liste a été parcourue et trois blocs récents ont été relus avec vérification d’empreinte. Ce contrôle ne relie pas individuellement ces blocs à un fichier utilisateur donné.
- Les essais d’installation depuis une archive avaient rencontré des délais réseau. Le dossier et l’archive temporaires créés pour ces essais ont été supprimés. Les données privées de l’application ont été conservées.

Les parcours d’écriture, tous les codecs et toutes les combinaisons de navigateur n’ont pas été exercés sur les données réelles de production. Les tests de reconnexion forcée restent automatisés sur des clients simulés.

## Exploitation

Les services utilisateur `guuu-peergos-prod-127` et `guuu-peergos-controller-127` sont actifs et activés. Les services 126 sont arrêtés et désactivés. Les ports 8888 et 3333 restent configurés vers Peergos. Le point d’accès public est guuu.fr.

Le JAR final porte l’empreinte SHA-256 `d5bb4bb703d281ed5e07272cc0ea93f044d2434bcee0d95028a73a2ad2dfe65b`. Une sauvegarde locale cohérente, vérifiée par empreinte, se trouve dans `~/.local/state/guuu-prod-127/`. Elle contient des données sensibles. Le service précédent et son conteneur sont conservés pour un retour arrière contrôlé. Arrêter le contrôleur et le serveur actifs avant de démarrer la version précédente, puis vérifier le stockage et le site public. Ne jamais démarrer deux serveurs sur le même volume.

## Construction

`tools/assemble_peergos_cycle126.py` construit le JAR 126 depuis le JAR 125 épinglé, le dépôt web-ui à la révision indiquée et le répertoire `assets` du paquet généré par `tools/package_peergos_suite.py`. L’inventaire est vérifié avant intégration.

`tools/assemble_peergos_cycle127.py` prend le JAR 126 épinglé, applique le correctif de reconnexion, recalcule l’intégrité du script du bac à sable et ajoute les notices tierces vérifiées. La sortie doit être un nouveau fichier. Les validations locales se lancent avec `python3 -B tools/run_validation.py`.
