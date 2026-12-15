# Validation du cycle 125

Date de validation du 15 décembre 2026.

## Architecture et défauts

Les huit entrées sont présentées dans la barre latérale de Peergos. Chaque entrée ouvre son document directement dans la zone de contenu du bac à sable Peergos. Le lanceur GUUU imbriqué n’est pas utilisé dans ce mode. Le bac à sable et les permissions Peergos restent actifs. Les outils transitoires demandent une confirmation de sortie pour protéger les sélections et résultats locaux.

Le 404 du sélecteur Media Center a été reproduit sur une instance locale réelle. Le client appelait `/folders?…` alors que le service worker Peergos 1.46 reconnaît `/folders/?…`. Les sélecteurs concernés utilisent maintenant les chemins reconnus par Peergos. Le même audit a corrigé les appels `/file-picker/` et le simulateur de prévisualisation.

La sélection répétée du même dossier a également produit des cartes en double sur l’instance de test. Le scanner déduplique maintenant les chemins de dossiers valides, en parcourant les ancêtres avant leurs descendants. Les autorisations sans chemin valide restent séparées par identifiant. La progression reste liée à l’autorisation retenue. Ajouter un dossier parent peut donc changer l’identifiant d’un média déjà indexé, sans migration automatique de sa progression.

Le 404 historique sur `intercept-me-nr…` n’a pas été reproduit avec la candidate finale. Le mode intégré enregistre le port sans créer de téléchargement synthétique. Le service worker fixe aussi son origine et refuse les requêtes étrangères. Un test reproduit l’ancien empoisonnement du routage, sans établir qu’il était la cause du signalement initial.

La réponse 416 du service worker utilise désormais `Content-Range: bytes */N`, conformément à [HTTP Semantics, RFC 9110, section 14.4](https://www.rfc-editor.org/rfc/rfc9110.html#section-14.4).

## Contrôles automatisés

Depuis la racine du projet, `python3 -B tools/run_validation.py` exécute les dix suites. La compilation de l’interface Peergos, la mise à jour des intégrités SRI et le contrôle de l’archive JAR sont également effectués par le constructeur de candidate. Le paquet contient huit modules, avec leur inventaire SHA256.

Les tests du service worker appliquent le patch au code Peergos 1.46 épinglé. Ils vérifient les routes des sélecteurs, l’isolation des origines, la corrélation des demandes de navigation et les réponses 206 et 416, avec contrôle des octets et des en-têtes. Les tests de données privées couvrent les conflits de versions et les refus d’écriture.

## Revue BrowserOS Neo

Une instance Peergos locale isolée et un compte synthétique ont été utilisés. Les huit accès latéraux ont ouvert leur document dans la même zone. Le bandeau compact de Media Center et le panneau d’import replié ont été vérifiés visuellement. Le panneau peut être déplié et son résumé affiche l’état de la file. Les confirmations de sortie des outils transitoires ont été vérifiées. Sur le dossier de test accordé dans le dialogue natif, Media Center a indexé une vidéo synthétique MP4 et affiché des images décodées. Le lecteur a atteint 0:04 sur 0:04, puis les commandes de déplacement ont ramené la position à 0. Une carte Kanban créée sur ce compte a été retrouvée après navigation vers Agenda puis retour.

Après actualisation du scanner, la liste Films ne présentait plus qu’une carte pour le fichier sélectionné deux fois. Une [capture de l’interface de test](qa-evidence/cycle125-media-native.jpg) montre le bandeau compact et le panneau d’import replié.

Le chemin Range a été vérifié séparément par les tests du service worker. La revue BrowserOS n’a pas fourni de trace réseau brute du statut 206. Les parcours complets d’import, les formats multimédias multiples et les écritures de chaque outil n’ont pas tous été exécutés dans le navigateur. Les suites automatisées couvrent les autres cas documentés dans leurs tests.

## Livraison

Le JAR Peergos modifié et le paquet GUUU sont distincts. Le déploiement public exige l’installation de la candidate et la mise à jour de la suite sur l’instance concernée. La validation publique après mise en service reste à effectuer par l’orchestrateur chargé du déploiement.
