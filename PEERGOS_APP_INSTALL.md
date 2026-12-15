> **Guide historique** — Ce parcours concerne l’ancienne suite. Pour les installations actuelles, consulter le [guide du Media Center autonome](standalone/peergos-mediacenter/INSTALL.md) et les [applications communautaires facultatives](COMMUNITY_INSTALL.md). Ne pas réinstaller les modules retirés.

# Préparer et importer les Custom Apps Peergos

Ce guide décrit la préparation locale du paquet et l’import manuel des huit
applications. Le paquet n’installe rien par lui-même et ne prouve pas qu’une
instance Peergos donnée accepte ou exécute ces applications.

## Préparer le paquet

Depuis la racine du dépôt `guuu`, choisissez un chemin de sortie qui n’existe
pas encore, puis lancez :

```sh
python3 tools/package_peergos_apps.py --output-dir /chemin/choisi/guuu-apps
```

La commande valide les manifestes, les fichiers de démarrage et les références
locales avant de créer le paquet. Elle refuse une destination existante et ne
remplace pas un paquet ou un autre dossier. Le résultat a cette forme :

```text
guuu-apps/
├── upload/
│   ├── peergos-mediacenter/
│   ├── peergos-pdf-studio/
│   ├── peergos-kanban/
│   ├── peergos-clip-studio/
│   ├── peergos-calendar-view/
│   ├── peergos-podcaster/
│   ├── peergos-comic-reader/
│   └── peergos-wiki/
├── SHA256SUMS.txt
└── INSTALLATION.md
```

Les huit dossiers sous `upload/` sont des applications indépendantes. Le
packager garde leurs manifestes, ressources nécessaires et notices de licence.
Il génère aussi les deux fichiers publics de limites média dans la sortie,
à partir des valeurs de `.env.example`; le fichier `.env` local n’est ni lu ni
copié.

`SHA256SUMS.txt` inventorie les fichiers livrables sous `upload/`, avec leurs
empreintes SHA-256. Vérifiez ces empreintes avant l’import et après toute copie
ou tout transfert si vous souhaitez contrôler l’intégrité. L’inventaire et le
guide sont à côté de `upload/` et ne font pas partie des huit dossiers
applicatifs.

## Importer et installer une application

Pour chaque application que vous souhaitez utiliser :

1. Dans l’interface Peergos, choisissez **Upload folder** et téléversez le
dossier de cette application, par exemple
`guuu-apps/upload/peergos-kanban`.
2. Dans le gestionnaire de fichiers Peergos, ouvrez le dossier téléversé,
puis choisissez **Install App** sur son fichier `peergos-app.json`.
3. Lisez le nom et les permissions affichées par Peergos. N’accordez que les
droits que vous comprenez et dont vous avez besoin; les accès aux dossiers
demandent en plus la sélection et l’approbation du dossier concerné.
4. Répétez ces étapes séparément pour chaque autre application voulue.

Ne téléversez pas le dossier parent `upload/` comme s’il s’agissait d’une
application unique : Peergos doit recevoir chaque dossier d’application et
chaque manifeste est installé séparément. N’installez que des apps dont vous
faites confiance au code. Après l’import, vérifiez l’application sur une
instance et avec un compte de test autorisés avant de vous en servir avec des
données importantes.

## Applications et permissions demandées

Les noms, associations de fichiers et permissions ci-dessous reflètent les
manifestes actuels. Les permissions ne remplacent pas le consentement aux
grants de dossiers, et cette liste ne garantit pas que l’instance exécutera
l’application.

| Dossier | Nom affiché / fichiers associés | Permissions du manifeste | Utilité des permissions |
| --- | --- | --- | --- |
| `peergos-mediacenter` | `Peergos_MediaCenter` — vidéo et audio : `mp4`, `webm`, `mkv`, `mp3`, `flac`, `ogg`, `m4a` | `READ_CHOSEN_FOLDER`, `STORE_APP_DATA` | Lire un dossier média choisi; conserver le catalogue et la progression dans les données privées de l’app. |
| `peergos-pdf-studio` | `Peergos_PDF_Studio` — PDF : `pdf` (`application/pdf`) | `READ_CHOSEN_FOLDER` | Lire les PDF que vous choisissez pour les outils de pages et d’édition. |
| `peergos-kanban` | `Peergos_Kanban` — tableaux `.kanban` | `EDIT_CHOSEN_FILE`, `STORE_APP_DATA` | Modifier un tableau choisi; conserver les données privées de l’app. |
| `peergos-clip-studio` | `Peergos_Clip_Studio` — vidéo : `mp4`, `mkv`, `avi`, `mov`, `webm` | `READ_CHOSEN_FOLDER` | Lire les vidéos du dossier choisi pour le découpage ou la conversion locale. |
| `peergos-calendar-view` | `Peergos_Agenda` — iCalendar : `ics` (`text/calendar`) | `READ_CHOSEN_FOLDER`, `STORE_APP_DATA` | Lire les calendriers choisis; conserver les données privées de l’app. |
| `peergos-podcaster` | `Peergos_Podcaster` — audio : `m4b`, `mp3`, `ogg`, `opus`, `m4a` | `READ_CHOSEN_FOLDER`, `STORE_APP_DATA` | Lire le dossier audio choisi; conserver la progression, les signets et autres données privées de l’app. |
| `peergos-comic-reader` | `Peergos_Comics` — archives : `cbz`, `zip` | `READ_CHOSEN_FOLDER`, `STORE_APP_DATA` | Lire les archives choisies; conserver la progression privée de lecture. |
| `peergos-wiki` | `Peergos_Wiki` — texte : `md`, `markdown` | `READ_CHOSEN_FOLDER`, `EDIT_CHOSEN_FILE` | Lire le dossier de notes choisi et modifier les fichiers sélectionnés. |

- `READ_CHOSEN_FOLDER` : permet à l’application de demander l’accès à un
dossier que vous choisissez. N’approuvez que les dossiers nécessaires.
- `EDIT_CHOSEN_FILE` : permet à l’application de modifier un fichier choisi;
vérifiez le fichier concerné avant d’accorder l’accès.
- `STORE_APP_DATA` : permet à l’application d’utiliser son espace de données
privé Peergos pour ses réglages ou son état.

## Portée de la vérification

Le packager vérifie le contenu allowlisté, les champs attendus des manifestes,
les points d’entrée HTML et les références statiques aux ressources locales. Il
contrôle aussi les références de dépendance externes détectables statiquement
et produit l’inventaire SHA-256. Les dépendances tierces embarquées sont
accompagnées de leurs notices ou fichiers de licence disponibles.

Ces vérifications ne remplacent pas un essai d’installation et d’exécution
sur une instance Peergos de test. Elles ne valident pas la CSP réelle, les
permissions effectivement montrées par une version serveur, le consentement
et les réponses des grants, les API en situation réelle, les codecs, ni les
requêtes réseau construites dynamiquement à l’exécution. Le paquet est un
support d’import; il ne constitue pas une qualification de production.
