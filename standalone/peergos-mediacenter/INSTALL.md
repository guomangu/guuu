# Media Center autonome pour Peergos

Le paquet contient un dossier installable et une archive ZIP dont le
manifeste se trouve à la racine. Le fichier `.zip.sha256` permet de vérifier
l’archive avant extraction. Ce guide accompagne la distribution et ne fait
pas partie de l’application installée.

## Construire

Depuis la racine du dépôt, choisir un répertoire de sortie inexistant.

```sh
python3 tools/package_standalone_mediacenter.py --output-dir /chemin/nouveau-paquet
cd /chemin/nouveau-paquet
sha256sum -c guuu-media-center-1.0.0-standalone.zip.sha256
```

Le répertoire contient `guuu-media-center-1.0.0-standalone/`, le ZIP de même
nom, son fichier SHA-256 et ce guide. La construction ne télécharge rien. Elle copie
les seuls fichiers explicitement listés par le packageur et refuse les
sorties existantes. L’archive utilise des dates et permissions fixes.

## Installer dans Peergos

1. Vérifier l’empreinte du ZIP, puis extraire l’archive. Si votre version de
   Peergos propose l’import ZIP, vous pouvez également l’essayer directement.
2. Téléverser le dossier extrait dans votre Drive Peergos en conservant
   `peergos-app.json` et le dossier `assets` au même niveau.
3. Depuis le Drive, sélectionner le manifeste et utiliser l’action
   d’installation de l’application proposée par Peergos. Vérifier le nom
   et les deux permissions demandées avant de confirmer. L’action
   « Run App » documentée par Peergos permet aussi un essai depuis le
   répertoire courant lorsqu’elle est disponible.
4. Ouvrir GUUU Media Center depuis le lanceur. Choisir les dossiers médias
   souhaités et approuver leur accès dans le dialogue Peergos. Le catalogue
   et les favoris sont conservés dans les données privées de cette
   application. Le lecteur est ouvert séparément depuis le Drive.

L’application demande `STORE_APP_DATA` pour ses données privées et
`READ_CHOSEN_FOLDER` pour les dossiers choisis. Elle ne demande pas le
droit de modifier les médias d’origine. Les accès persistants peuvent
être révoqués depuis les détails de l’application dans le lanceur.

## Mise à jour et sauvegarde

Exporter une copie du catalogue depuis l’interface avant de désinstaller
ou de changer de version. Conserver cette copie dans un emplacement privé.
Une installation autonome possède son propre espace de données. Le
catalogue de l’ancienne suite GUUU n’est pas lu automatiquement. Toute
restauration doit être confirmée dans l’interface. Les originaux restent
dans les dossiers du Drive.

Pour migrer un ancien `catalog.json`, ouvrez les détails de l’ancienne
application dans le lanceur. Sur Peergos 1.46, l’action « Show Data Folder »
permet d’ouvrir son dossier de données lorsque l’application possède
`STORE_APP_DATA`. Copiez ou téléchargez `catalog.json` par les actions
disponibles dans le Drive.
Dans la nouvelle application, autorisez les dossiers correspondants,
importez la copie, choisissez les correspondances de dossiers une à une,
puis vérifiez et confirmez. Conservez la copie originale. Si votre version
de Peergos ne permet pas de récupérer ce fichier, la migration manuelle
reste indisponible. L’ancien historique de positions de lecture n’est pas
importé.

La prise en charge d’un codec dépend du navigateur et du lecteur installé.
Cette distribution ne requiert aucun serveur GUUU ni service de
métadonnées externe pour ouvrir le catalogue. Le fonctionnement du parcours
d’installation doit être vérifié sur l’instance Peergos utilisée.

Documentation de référence
[Applications personnalisées Peergos](https://book.peergos.org/features/apps.html),
consultée le 15 décembre 2026.
