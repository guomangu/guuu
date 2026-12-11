# Infrastructure Peergos

Cette base prépare une installation auto-hébergée de Peergos derrière un proxy
TLS. Elle ne contient pas de secrets et ne configure aucun domaine, bucket ou
serveur réel.

## Avant l’installation

1. Choisir et vérifier des références complètes et immuables pour les images
   Peergos et Caddy (tag de version explicite, idéalement digest), ainsi que
   les options de lancement prises en charge par cette version de Peergos. Les
   exemples de la spécification technique ne constituent pas une confirmation
   de ces contrats; notamment, `:master` est une référence flottante et ne
   convient pas à une installation reproductible.
2. Créer séparément un bucket S3 compatible, une identité à privilèges minimaux
   et les accès réseau nécessaires. Vérifier la région, l’endpoint, le
   chiffrement au repos et les règles de cycle de vie auprès du fournisseur.
   Configurer explicitement la politique CORS du bucket selon les origines et
   méthodes requises par Peergos; ce dépôt ne la crée pas. Les identifiants S3
   vont uniquement dans `.env` sur l’hôte, jamais dans Git.
   Pour MinIO, confirmer le mode stockage objet de la version Peergos retenue et
   l’option `-use-s3` avant de lancer le serveur; ne pas supposer que le mode
   S3 est actif par défaut.
3. Choisir le nom public Peergos et préparer le DNS ainsi qu’un pare-feu
   contrôlé par l’administrateur. La spécification prévoit 80/tcp et 443/tcp
   pour HTTP/TLS et 4001/tcp + 4001/udp pour le transport pair-à-pair; confirmer
   les ports réellement nécessaires pour la version et le mode de déploiement.
4. Prévoir des volumes persistants, sauvegardés et protégés pour l’état local
   Peergos et les données de Caddy. Les permissions et le dimensionnement
   doivent être adaptés à l’hôte réel.

## Préparer la configuration

Copier `.env.example` vers `.env`, puis remplir les valeurs après vérification
des paramètres ci-dessus. `PEERGOS_IMAGE` et `CADDY_IMAGE` doivent contenir
chacune une référence complète `image:tag` ou `image@sha256:digest`; aucune
valeur par défaut n’est fournie. Ne pas démarrer le service tant que les
valeurs obligatoires sont vides ou que les options Peergos n’ont pas été
confirmées pour l’image sélectionnée.

Le Compose transmet les identifiants S3 à Peergos sous forme d’arguments de
commande. Des administrateurs ayant accès au moteur Docker peuvent donc les
voir dans les métadonnées du conteneur (`docker inspect`) ou dans les arguments
du processus. `.env` empêche leur inclusion accidentelle dans Git, mais ne les
masque pas à ces utilisateurs. Restreindre l’accès à l’hôte et au socket/runtime
Docker, ainsi que l’accès aux journaux et outils d’inspection. Une méthode de
transmission moins exposée ne doit être adoptée qu’après vérification de sa
prise en charge par la version Peergos retenue.

Le fichier `.gitignore` exclut `.env` ainsi que les répertoires d’état. Vérifier
`git status --ignored` avant chaque commit et ne jamais ajouter un fichier
d’environnement réel, un secret, ni les données persistantes au dépôt.

## TLS et sous-domaines d’applications

Les Custom Apps Peergos nécessitent HTTPS sur leurs sous-domaines wildcard.
Un certificat public pour `*.domaine` requiert normalement un challenge ACME
DNS-01. L’image officielle `caddy:2-alpine` ne fournit pas automatiquement les
modules DNS de fournisseurs tiers. La directive `tls { dns <provider> ... }`
de la spécification ne fonctionnera que si Caddy a été compilé avec le module
correspondant et si son API/token DNS est injecté de façon sûre. Il faut donc
choisir le fournisseur, construire ou obtenir une image Caddy vérifiée avec
ce module, limiter le token à la zone nécessaire, et tester la configuration
avant toute exposition publique. Le challenge HTTP-01 standard ne permet pas
d’émettre un certificat wildcard.

Ne pas rendre le port HTTP Peergos accessible directement depuis Internet.
Terminer TLS au proxy et transmettre le trafic au service sur le réseau privé
des conteneurs. Les appels réseau externes des Custom Apps restent soumis à
leur CSP et ne doivent pas être activés pour contourner cette architecture.
La CSP du navigateur ne contrôle pas les échanges WebRTC : n’installer que des
Custom Apps de confiance et examiner leurs permissions et leur code avant
l’installation.

## Vérification préalable au déploiement

Dans un environnement d’exploitation distinct, valider le manifeste Compose,
la configuration Caddy et les options de démarrage de l’image choisie avant
tout lancement. Vérifier ensuite DNS, certificat apex et wildcard, accès S3,
permissions des volumes, journaux ne contenant pas de secrets et procédure de
restauration. Ces opérations n’ont pas été effectuées dans ce dépôt; aucun
serveur Peergos, bucket S3 ou nom DNS réel n’est disponible pour les vérifier.
