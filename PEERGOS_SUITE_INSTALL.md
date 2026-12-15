> **Guide historique** — Ce parcours concerne l’ancienne suite. Pour les installations actuelles, consulter le [guide du Media Center autonome](standalone/peergos-mediacenter/INSTALL.md) et les [applications communautaires facultatives](COMMUNITY_INSTALL.md). Ne pas réinstaller les modules retirés.

# Installer la suite GUUU dans Peergos

Ce paquet contient une seule Custom App Peergos, Peergos_GUUU, avec huit
modules : Media Center, PDF Studio, Kanban, Clip Studio, Agenda, Podcaster,
Comics et Wiki. La préparation du paquet ne contacte pas Peergos et n'installe
ni ne remplace aucune application.

## Préparer le dossier importable

Depuis la racine du dépôt guuu, choisissez un dossier de sortie neuf, situé
en dehors du dépôt, puis exécutez :

    python3 tools/package_peergos_suite.py --output-dir /chemin/neuf/guuu-suite

Le parent de ce dossier doit déjà exister. Le packager refuse une destination
existante et n'écrase aucun fichier. Il écrit un seul dossier applicatif :

    guuu-suite/
    ├── upload/
    │   └── peergos-guuu-suite/
    │       ├── peergos-app.json
    │       └── assets/
    │           ├── index.html
    │           └── modules/                 # les huit applications et leurs vendors locaux
    ├── SHA256SUMS.txt
    └── INSTALLATION.md

Depuis la racine de sortie, vérifiez l'intégrité avec :

    sha256sum -c SHA256SUMS.txt

Chaque chemin listé commence par upload/peergos-guuu-suite/. L'inventaire
couvre les fichiers de l'application importable, y compris les modules et
leurs notices de licences. INSTALLATION.md et SHA256SUMS.txt ne font pas
partie du dossier à téléverser.

Le packager copie seulement les fichiers allowlistés des huit modules et du
shell. Il garde les dépendances embarquées localement, dont PDF Lib, FFmpeg
WASM, FullCalendar, ICAL.js et JSZip, avec leurs notices et licences
disponibles. Les limites publiques nécessaires à Media Center et Clip Studio
sont générées uniquement depuis .env.example. Le fichier local .env, les
secrets, les données Peergos, les médias, les caches et les tests ne sont pas
lus ni copiés. Le packager ne fait aucune requête réseau.

## Installer depuis l'interface Peergos

Après avoir vérifié l'inventaire, dans l'interface Peergos du compte sur
guuu.fr :

1. Choisissez **Upload folder** et téléversez uniquement
   upload/peergos-guuu-suite.
2. Ouvrez le dossier téléversé dans le gestionnaire de fichiers.
3. Choisissez **Install App** sur son fichier peergos-app.json.
4. Vérifiez le nom et les permissions affichés par Peergos, puis confirmez
   l'installation.
5. Ouvrez le Launcher Peergos et lancez **Peergos_GUUU**.

Peergos peut servir une Custom App sur un sous-domaine isolé dérivé du chemin
d'installation. L'application apparaît dans le Launcher du site Peergos
hébergé sur guuu.fr; elle ne remplace pas l'interface Peergos ni ses autres
applications. Le DNS et le certificat TLS doivent permettre le sous-domaine
isolé requis par la version Peergos utilisée.

Le Launcher affiche la suite comme une seule application. La navigation interne
ouvre ses huit modules sans quitter l'origine isolée de la Custom App. Un
chemin ouvert depuis le gestionnaire Peergos est présenté dans la suite avant
le lancement d’un module. Choisissez un outil pour utiliser le chemin comme
fichier, ou choisissez **Utiliser comme dossier** pour afficher Wiki et Podcaster.
Les autorisations
de dossier restent demandées par l'API native Peergos au moment où le module en
a besoin. Choisissez uniquement les dossiers nécessaires.

Peergos peut transmettre un dossier sans séparateur final, même si son nom
contient un point. La suite demande donc de choisir son interprétation et ne
lance aucun module automatiquement. Pour un fichier sans extension reconnue,
ouvrez l’outil voulu et sélectionnez le fichier dans son sélecteur Peergos.
Le choix dossier ajoute un séparateur final pour Wiki et Podcaster.

Le lancement des modules dépend de l’origine isolée de la Custom App et du
service worker du bac à sable Peergos. La suite transmet aux pages internes le
paramètre `pgi` fourni par Peergos lorsqu’il contient exactement 32 caractères
hexadécimaux. Un identifiant invalide est refusé. Les autres paramètres de
navigation non reconnus ne sont pas transmis. Si une page ne s’ouvre pas,
réessayez depuis le Launcher et vérifiez la version du client Peergos.

Le manifeste Peergos référence aussi les types génériques audio, text et video.
Un fichier de l'un de ces types dont l'extension n'est pas prise en charge par
un module ouvre la suite et son choix d'outils, mais son chemin n'est transmis
à aucun module. Ouvrez ensuite le module voulu et choisissez un fichier pris en
charge avec son sélecteur natif Peergos.

## Permissions et portée de l'installation

Le manifeste demande exactement :

- READ_CHOSEN_FOLDER pour lire les dossiers approuvés par l'utilisateur;
- EDIT_CHOSEN_FILE pour les modifications explicitement prises en charge,
  notamment Wiki et Kanban;
- STORE_APP_DATA pour l'état privé de l'application, comme les catalogues,
  tableaux et progressions.

Ces permissions sont l'union minimale des huit modules existants. Une fois
regroupés dans une Custom App, ces modules partagent la frontière de confiance,
l'origine et l'espace de données privés de la suite. Ils n'ont plus l'isolation
mutuelle que leur donnaient huit identités Peergos séparées. Les demandes de
grants de dossiers restent soumises aux dialogues d'approbation Peergos.

Installer la suite crée une nouvelle identité d'application. Les données
privées et grants des huit Custom Apps précédentes ne migrent pas
automatiquement et ne sont pas effacés. Les anciennes installations restent
en place; elles peuvent être conservées le temps de vérifier la suite. Le
packager et ce guide ne suppriment, ne migrent et ne modifient aucun compte,
fichier ou objet S3.

## Validation et limites

Le packager vérifie le manifeste de la suite, les huit manifestes source, les
fichiers allowlistés, les références statiques aux ressources locales, les
associations de fichiers, l'absence de requêtes externes détectables dans le
shell et l'intégrité SHA-256 du résultat. Cela ne prouve pas l'acceptation du
manifeste par la version du serveur, le fonctionnement de ses permissions et
grants, la CSP ou le chargement des codecs sur l'instance.

Avant de confier des données importantes à la suite, installez-la et parcourez
les modules sur une instance et un compte autorisés, puis vérifiez explicitement
la lecture, l'écriture voulue, l'uploader, les médias et les formats utilisés.

## Comportement des outils au lancement

Kanban charge le tableau privé ou le fichier `.kanban` choisi. Les modifications
effectuées dans le tableau sont enregistrées après l'action de l'utilisateur.
Podcaster sélectionne le livre audio transmis au lancement et attend une action
dans le lecteur avant de démarrer la lecture. La progression est enregistrée
après le début de la lecture. Les signets restent accessibles depuis le lecteur.

La conversion de Clip Studio dans le navigateur reste suspendue pour protéger
les ressources de l'appareil. La commande `python3 ingest-media.py clip --help`
décrit le parcours local manuel. Elle ne reçoit pas automatiquement le fichier
sélectionné dans Peergos et n'y enregistre pas automatiquement le résultat.
La diffusion Cast reste indisponible dans cette suite. Vérifiez la lecture
locale des médias dans Media Center sur l'instance installée.
