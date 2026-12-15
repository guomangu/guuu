# Applications communautaires facultatives

Le [registre des 26 candidats](COMMUNITY_REVIEW.md) indique les usages, les permissions et les limites des vérifications. Le Media Center autonome fonctionne sans ces applications. Aucun candidat n’est installé automatiquement.

## Choisir une application

Les quatre applications suivantes ont démarré dans un navigateur sur des données synthétiques. La recette complète sur Peergos reste à faire.

| Usage | Dossier source | Contrôle avant usage réel |
|---|---|---|
| Diagrammes | [Draw.io](https://github.com/Peergos/example-apps/tree/0d56b6ed6db535e9095492c0e0a5ef5726a1c2b7/drawio) | Ouvrir un diagramme de test, déplacer un nœud, enregistrer une copie et vérifier l’original. Demande `EDIT_CHOSEN_FILE`. |
| Livres EPUB | [Ebook Reader](https://github.com/Peergos/example-apps/tree/0d56b6ed6db535e9095492c0e0a5ef5726a1c2b7/ebookreader) | Ouvrir un EPUB synthétique, naviguer entre les chapitres et contrôler les requêtes distantes. Aucune permission déclarée. |
| Retouche d’images | [Mini Photo Editor](https://github.com/Peergos/example-apps/tree/0d56b6ed6db535e9095492c0e0a5ef5726a1c2b7/mini-photo-editor) | Retoucher une copie, vérifier transparence et orientation, puis comparer l’original. Demande `EDIT_CHOSEN_FILE`. |
| Écoute musicale facultative | [Webamp](https://github.com/Peergos/example-apps/tree/0d56b6ed6db535e9095492c0e0a5ef5726a1c2b7/webamp) | Tester une piste locale, fermer le lecteur et vérifier l’arrêt. Demande `READ_CHOSEN_FOLDER`. Media Center reste le point d’entrée principal. |

Les licences indiquées dans le registre concernent les dépôts amont identifiés. Avant de copier ou redistribuer un dossier, vérifier les notices de ses fichiers, ressources et dépendances. Les droits de redistribution des paquets complets restent à établir. Pour un essai, utiliser uniquement un code dont l’usage est autorisé et un compte de test.

## Préparer une source de test

La révision suivante permet de retrouver les dossiers examinés. La commande crée une copie locale du catalogue public. Choisir un répertoire neuf et remplacer le chemin d’exemple.

```sh
git clone --filter=blob:none --no-checkout https://github.com/Peergos/example-apps.git /chemin/neuf/example-apps
git -C /chemin/neuf/example-apps sparse-checkout init --cone
git -C /chemin/neuf/example-apps sparse-checkout set drawio ebookreader mini-photo-editor webamp
git -C /chemin/neuf/example-apps checkout --detach 0d56b6ed6db535e9095492c0e0a5ef5726a1c2b7
```

Ne pas installer le dossier parent. Examiner le manifeste et les notices du dossier voulu, ainsi que les permissions et les sources réseau signalées dans le registre.

## Installer et vérifier sur un compte de test

1. Dans Peergos, utiliser **Upload folder** pour téléverser le seul dossier de l’application choisie, si les droits d’usage sont établis.
2. Ouvrir ce dossier dans Drive, puis choisir **Install App** sur `peergos-app.json`.
3. Vérifier le nom et les permissions affichés avant de confirmer. Une sélection de dossier ou de fichier peut demander une autorisation supplémentaire à l’ouverture.
4. Ouvrir l’application dans le lanceur. Tester les opérations du tableau avec des fichiers synthétiques. Vérifier l’annulation du sélecteur et le refus des permissions. Pour toute modification, travailler sur une copie et comparer l’empreinte de l’original.
5. Contrôler les requêtes réseau et le stockage dans les outils du navigateur. Tester la fermeture et la réouverture. Avant une mise à jour, relever les permissions et associations des deux versions.
6. Depuis les détails de l’application dans le lanceur, révoquer les dossiers accordés et vérifier que l’accès cesse. Désinstaller après avoir exporté les données privées utiles. Conserver les fichiers sources et les copies souhaitées.

Les fonctions de conversion, de messagerie et de coffre restent soumises aux contrôles propres à chaque candidat dans le registre. Aucun coffre réel ne doit être utilisé avant sa revue de sécurité dédiée.
