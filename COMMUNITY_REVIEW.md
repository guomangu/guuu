# Revue des applications communautaires

Observation du 15 décembre 2026. Le périmètre provient de la demande de développement et du document de mission joint. Les décisions ci-dessous sont provisoires pour les candidats dont les essais d’installation restent à faire. Aucune application communautaire n’est installée par ce registre. Le [guide d’installation facultative](COMMUNITY_INSTALL.md) décrit les contrôles à effectuer sur un compte de test.

## Sources et preuves

- [Catalogue Peergos épinglé](https://github.com/Peergos/example-apps/tree/0d56b6ed6db535e9095492c0e0a5ef5726a1c2b7), révision du 14 décembre 2026. Chaque lien de la table pointe vers le dossier exact.
- [Inventaire Git et SHA-256](docs/community/candidates.inventory.json) des fichiers, manifestes, permissions et noms d’hôtes littéraux détectés. Les hôtes sont des chaînes trouvées dans les sources examinées, y compris commentaires. Leur présence ne prouve pas une requête réseau. Les fichiers texte de plus de 4 Mio et les binaires ne sont pas analysés pour les hôtes.
- [Licences déclarées par les dépôts amont](docs/community/upstream-licenses.json), métadonnées GitHub consultées le 15 décembre 2026. Elles concernent les dépôts amont actuels, sans prouver la licence de chaque binaire, ressource ou adaptation Peergos embarqué. Le catalogue ne fournit pas de licence racine détectée. Vérifier les droits et notices de chaque composant avant redistribution.
- [Contrat des Custom Apps](https://book.peergos.org/features/apps.html), [versions web-ui](https://github.com/Peergos/web-ui/releases), [serveur](https://github.com/Peergos/Peergos). La version publiée de web-ui observée est 1.46.0, révision 5fe0c23267e7d8cc919ff17f31fa4439f1ecd59f. Le serveur du projet est épinglé à 9de7934d65a9cd6460468ce1cafae87808128667. Le dépôt serveur n’a pas fourni de version « latest release » lors de la consultation, sa révision de référence reste donc distincte d’une preuve de version stable courante.

## Lecture des contrôles

- **C1** réussi pour l’identité Git, les fichiers et leurs empreintes. Les licences du paquet complet restent à vérifier. Les métadonnées amont sont des pistes, sans licence déclarée quand la source ne la fournit pas.
- **C2** non testé sur une instance vierge pour les candidats. Installation, ouverture, mise à jour et désinstallation restent à vérifier.
- **C3** permissions déclarées relevées dans l’inventaire. Leur usage réel et le refus restent à tester.
- **C4** recherche statique de chaînes HTTP effectuée sur les textes bornés. CSP, réseau réel, stockage et isolation entre comptes non testés.
- **C5** non testé en exécution. Aucun original utilisateur manipulé. Les essais futurs utilisent des copies synthétiques.
- **C6** comparaison documentaire avec les fonctions actuelles de GUUU et de Peergos. Les performances comparées restent à mesurer.
- **C7** aucune intégration automatique. Les choix facultatifs exigent les essais C2 à C5, une vérification des droits et un consentement d’installation. Les contrats natifs restent utilisables sans installer les exemples.

Les permissions du tableau sont celles des manifestes observés. « Aucune déclarée » signifie que le manifeste ne contient pas de permission explicite. Le choix d’un fichier ou dossier peut encore demander un consentement à l’exécution.

## Décisions par candidat

| ID et source | Version | C3 · permissions déclarées | C4 · hôtes littéraux | C1 · licence amont observée | C6–C7 · décision et prochain contrôle |
|---|---|---|---:|---|---|
| [M01 · vlc.js](https://github.com/Peergos/example-apps/tree/0d56b6ed6db535e9095492c0e0a5ef5726a1c2b7/vlc.js) | 0.6.1 | CSP_UNSAFE_EVAL | 2 | [Non établie](https://github.com/Krowemoh/vlc.js) | **Doublon de lecture**. Le lecteur du Drive et la lecture Media Center existent déjà. Tester un codec supplémentaire avant d’envisager ce moteur, qui demande l’évaluation dynamique. |
| [M02 · webamp](https://github.com/Peergos/example-apps/tree/0d56b6ed6db535e9095492c0e0a5ef5726a1c2b7/webamp) | 1.1.0 | READ_CHOSEN_FOLDER | 10 | [MIT](https://github.com/captbaritone/webamp) | **Facultatif**. Interface musicale distincte. Media Center reste le point d’entrée des médias. Tester les sources audio, les requêtes distantes et l’arrêt à la fermeture. |
| [M04 · album](https://github.com/Peergos/example-apps/tree/0d56b6ed6db535e9095492c0e0a5ef5726a1c2b7/album) | 1.1.0 | EXCHANGE_MESSAGES_WITH_FRIENDS, ACCESS_PROFILE_PHOTO, READ_CHOSEN_FOLDER | 5 | [Non établie · archivé](https://github.com/disintegration/quiet) | **Différé**. Le partage d’albums demanderait des comptes de test et la vérification des droits après révocation. La galerie et le partage natifs couvrent déjà une partie du besoin. |
| [M05 · photoroll](https://github.com/Peergos/example-apps/tree/0d56b6ed6db535e9095492c0e0a5ef5726a1c2b7/photoroll) | 1.1.0 | EXCHANGE_MESSAGES_WITH_FRIENDS, ACCESS_PROFILE_PHOTO, READ_CHOSEN_FOLDER, CSP_UNSAFE_EVAL | 5 | [Non établie · archivé](https://github.com/disintegration/quiet) | **Doublon à réexaminer**. Recoupe les albums et l’affichage du Drive. L’évaluation dynamique et les droits sociaux élargissent la surface. Vérifier HEIC et confidentialité avant tout usage. |
| [M07 · img-viewer](https://github.com/Peergos/example-apps/tree/0d56b6ed6db535e9095492c0e0a5ef5726a1c2b7/img-viewer) | 1.0.1 | CSP_UNSAFE_EVAL | 5 | [GPL-3.0](https://github.com/ThaUnknown/pwa-haven) | **Doublon**. La prévisualisation native couvre la consultation simple. Réexaminer si le zoom ou la rotation apportent un gain mesuré. |
| [M09 · mini-photo-editor](https://github.com/Peergos/example-apps/tree/0d56b6ed6db535e9095492c0e0a5ef5726a1c2b7/mini-photo-editor) | 1.0.0 | EDIT_CHOSEN_FILE | 5 | [MIT](https://github.com/xdadda/mini-photo-editor) | **Candidat facultatif**. Édition d’images distincte de la lecture. Tester une copie avec transparence, orientation et droits de lecture seule. Contrôler les ressources embarquées. |
| [M11 · exiftool](https://github.com/Peergos/example-apps/tree/0d56b6ed6db535e9095492c0e0a5ef5726a1c2b7/exiftool) | 1.0.1 | Aucune déclarée | 3 | [Apache-2.0](https://github.com/6over3/exiftool) | **Facultatif**. Les propriétés avancées peuvent compléter les métadonnées Media Center. Tester JPEG sans EXIF et photo GPS, sans publier les coordonnées. |
| [M15 · device-capture](https://github.com/Peergos/example-apps/tree/0d56b6ed6db535e9095492c0e0a5ef5726a1c2b7/device-capture) | 1.1.0 | STORE_APP_DATA | 0 | Non établie | **Différé**. La capture dépend des permissions du navigateur et du bac. Tester le refus et l’arrêt du périphérique avant tout déploiement. |
| [M16 · weboffice](https://github.com/Peergos/example-apps/tree/0d56b6ed6db535e9095492c0e0a5ef5726a1c2b7/weboffice) | 0.8.0 | EDIT_CHOSEN_FILE, CSP_UNSAFE_EVAL | 6 | [MIT](https://github.com/allotropia/zetajs) | **Facultatif sous réserve**. Édition bureautique utile, indépendante de la lecture. Évaluation dynamique et taille importante. Tester DOCX, ODT, XLSX et absence de réseau imposé. |
| [M17 · doc-viewer](https://github.com/Peergos/example-apps/tree/0d56b6ed6db535e9095492c0e0a5ef5726a1c2b7/doc-viewer) | 1.0.1 | Aucune déclarée | 14 | [Apache-2.0](https://github.com/VolodymyrBaydalka/docxjs) | **Doublon à réexaminer**. Le Drive prévisualise déjà les documents. Conserver un lecteur indépendant seulement si un gain de rendu ou de délai est démontré. |
| [M20 · pandoc](https://github.com/Peergos/example-apps/tree/0d56b6ed6db535e9095492c0e0a5ef5726a1c2b7/pandoc) | 1.0.4 | CSP_UNSAFE_EVAL | 1 | [MIT](https://github.com/haskell-wasm/pandoc-wasm) | **Facultatif sous réserve**. Conversion de formats distincte de l’édition. Évaluation dynamique et ressources WASM à vérifier. Tester Markdown vers HTML sur une copie. |
| [M21 · file2pdf](https://github.com/Peergos/example-apps/tree/0d56b6ed6db535e9095492c0e0a5ef5726a1c2b7/file2pdf) | 1.0.0 | EDIT_CHOSEN_FILE, CSP_UNSAFE_EVAL | 3 | [MIT](https://github.com/allotropia/zetajs) | **Facultatif sous réserve**. Production de PDF distincte de l’ancien PDF Studio. Évaluation dynamique et taille élevée. Tester la pagination et l’absence d’écrasement. |
| [M24 · ebookreader](https://github.com/Peergos/example-apps/tree/0d56b6ed6db535e9095492c0e0a5ef5726a1c2b7/ebookreader) | 1.0.0 | Aucune déclarée | 9 | [MIT](https://github.com/futurepress/epubjs-reader) | **Candidat facultatif**. Lecture EPUB distincte de Comics & Manga. Tester l’isolation du contenu HTML, les ressources distantes, le sommaire et la réouverture. |
| [M28 · projectify](https://github.com/Peergos/example-apps/tree/0d56b6ed6db535e9095492c0e0a5ef5726a1c2b7/projectify) | 1.0.0 | EDIT_CHOSEN_FILE, CSP_UNSAFE_EVAL | 47 | [MIT](https://github.com/ThaddeusJiang/Projectify) | **Hors périmètre**. La solution proposée dépend de l’écosystème TiddlyWiki et peut réintroduire l’organisation retirée. Ne pas restaurer Kanban ou Wiki implicitement. |
| [M33 · drawio](https://github.com/Peergos/example-apps/tree/0d56b6ed6db535e9095492c0e0a5ef5726a1c2b7/drawio) | 1.0.1 | EDIT_CHOSEN_FILE | 6 | [Apache-2.0](https://github.com/jgraph/drawio) | **Candidat facultatif**. Édition de diagrammes distincte des outils retirés. Vérifier ouverture, déplacement et export sur copie, ainsi que l’absence de requête distante obligatoire. |
| [M37 · calculator](https://github.com/Peergos/example-apps/tree/0d56b6ed6db535e9095492c0e0a5ef5726a1c2b7/calculator) | 1.0.0 | CSP_UNSAFE_EVAL | 10 | [Apache-2.0 · archivé](https://github.com/intel/webapps-scientific-calculator) | **Facultatif sous réserve**. Calcul indépendant des fichiers. Évaluation dynamique demandée et amont archivé. Comparer à la calculatrice native et tester le clavier. |
| [M38 · forum](https://github.com/Peergos/example-apps/tree/0d56b6ed6db535e9095492c0e0a5ef5726a1c2b7/forum) | 1.0.1 | EXCHANGE_MESSAGES_WITH_FRIENDS, ACCESS_PROFILE_PHOTO | 5 | [MIT](https://github.com/disintegration/bebop) | **Différé**. Forum distinct de la messagerie. Exige droits sociaux et deux comptes de test pour vérifier visibilité et retrait d’un membre. |
| [M39 · chat](https://github.com/Peergos/example-apps/tree/0d56b6ed6db535e9095492c0e0a5ef5726a1c2b7/chat) | 1.0.2 | EXCHANGE_MESSAGES_WITH_FRIENDS, ACCESS_PROFILE_PHOTO | 17 | [AGPL-3.0](https://github.com/Peergos/Peergos) | **Contrat à comparer**. La messagerie native couvre une partie du besoin. Vérifier les échanges, permissions et reconnexions avant d’ajouter une interface. |
| [M40 · email](https://github.com/Peergos/example-apps/tree/0d56b6ed6db535e9095492c0e0a5ef5726a1c2b7/email) | 1.0.0 | USE_MAILBOX | 7 | [AGPL-3.0](https://github.com/Peergos/Peergos) | **Différé**. Le client dépend de la boîte aux lettres et de sa configuration. Tester brouillons et pièces jointes fictifs, sans envoi externe. |
| [M41 · address-book](https://github.com/Peergos/example-apps/tree/0d56b6ed6db535e9095492c0e0a5ef5726a1c2b7/address-book) | 1.0.0 | MANAGE_CONTACTS | 0 | [AGPL-3.0](https://github.com/Peergos/Peergos) | **Contrat natif privilégié**. Le carnet Peergos et CardDAV doivent rester la référence. Vérifier les droits sur tous les carnets et les doublons avant toute écriture. |
| [M42 · passwords](https://github.com/Peergos/example-apps/tree/0d56b6ed6db535e9095492c0e0a5ef5726a1c2b7/passwords) | 1.2.0 | STORE_APP_DATA | 5 | Non établie | **Bloqué pour usage réel**. Coffre sensible. Exiger une revue dédiée du verrouillage, des exports, du presse-papiers et de la récupération concurrente sur données factices. |
| [M43 · chess](https://github.com/Peergos/example-apps/tree/0d56b6ed6db535e9095492c0e0a5ef5726a1c2b7/chess) | 1.0.1 | EXCHANGE_MESSAGES_WITH_FRIENDS | 5 | [GPL-3.0](https://github.com/ArcaneCircle/chess) | **Facultatif sous réserve**. Jeu indépendant de Media Center. Tester l’échange de parties avec deux comptes fictifs, la reconnexion et l’isolation des messages. |
| [M47 · doom](https://github.com/Peergos/example-apps/tree/0d56b6ed6db535e9095492c0e0a5ef5726a1c2b7/doom) | 1.0.0 | Aucune déclarée | 8 | Non établie | **Bloqué**. Les droits de redistribution des données et composants ne sont pas établis. Aucun contenu de jeu n’est embarqué. Réexaminer après vérification des licences. |
| [M48 · chat-api](https://github.com/Peergos/example-apps/tree/0d56b6ed6db535e9095492c0e0a5ef5726a1c2b7/chat-api) | Non indiquée | EXCHANGE_MESSAGES_WITH_FRIENDS | 0 | [AGPL-3.0](https://github.com/Peergos/Peergos) | **Contrat réutilisé**. Exemple d’API de messagerie. Comparer au contrat de la version cible et tester les permissions avec des comptes fictifs. Aucune icône supplémentaire. |
| [M49 · file-picker](https://github.com/Peergos/example-apps/tree/0d56b6ed6db535e9095492c0e0a5ef5726a1c2b7/file-picker) | 1.0.0 | Aucune déclarée | 0 | Non établie | **Contrat réutilisé**. Préférer le sélecteur natif utilisé par les applications. Tester annulation, homonymes et refus d’écriture via le contrat documenté. |
| [M50 · folder-picker](https://github.com/Peergos/example-apps/tree/0d56b6ed6db535e9095492c0e0a5ef5726a1c2b7/folder-picker) | 1.0.0 | READ_CHOSEN_FOLDER | 0 | Non établie | **Contrat réutilisé**. Media Center utilise le sélecteur natif de dossiers. Tester révocation et dossiers imbriqués dans une instance de test. |

## Essais de démarrage sur navigateur

Le 15 décembre 2026, Chrome for Testing 160.0.8195.19 et Playwright Core 1.66.0 ont ouvert quatre candidats depuis le catalogue épinglé, sur un serveur HTTP de bouclage avec une politique CSP simulée. Les fichiers de test ont été créés localement. Draw.io a affiché son canevas SVG, Ebook Reader a affiché un chapitre EPUB synthétique, Webamp a chargé une piste synthétique de trois secondes et Mini Photo Editor a affiché un canevas de 32 × 24 pixels. Aucune erreur JavaScript de page ni requête externe n’a été observée sur ces ouvertures.

Le serveur simule les lectures et refuse les écritures. Ces essais couvrent un démarrage et un affichage. Ils ne valident pas l’installation Peergos, les permissions effectives, l’enregistrement, la révocation ou le comportement sur tous les navigateurs. Pour Mini Photo Editor, le manifeste demande l’édition et le lancement a été simulé avec un chemin inscriptible. Les trois autres candidats n’ont pas reçu de droit d’écriture dans ce test.

Le script facultatif `tools/smoke_community_candidates.cjs` reproduit ces essais. Il exige Node, Python 3, FFmpeg, Playwright Core et Chromium. Installer les outils dans un environnement de test séparé, puis lancer avec `PLAYWRIGHT_CORE` et `CHROMIUM_PATH` si nécessaire. Les requêtes hors boucle locale sont bloquées par le navigateur de test. L’option `CHROMIUM_NO_SANDBOX=1` est réservée aux environnements de test où le bac Chromium ne fonctionne pas.

```sh
PLAYWRIGHT_CORE=/chemin/node_modules/playwright-core \
CHROMIUM_PATH=/chemin/vers/chromium \
node tools/smoke_community_candidates.cjs /chemin/vers/example-apps
```

## Reproduire l’inventaire

Cloner le dépôt public dans un dossier de travail, sélectionner la révision indiquée et rendre présents les 26 dossiers du tableau. La commande vérifie chaque fichier contre son objet Git avant de produire le JSON.

```sh
python3 -B tools/audit_community_candidates.py --checkout /chemin/vers/example-apps --output /tmp/candidates.inventory.json
python3 -B -m unittest tests.test_community_candidates
```

Le script ne télécharge et ne lance aucune application. Il rejette les fichiers modifiés et les liens symboliques. Le JSON ne constitue pas un audit des dépendances transitives ou des avis de sécurité. Les manifestes anciens sans `schemaVersion` doivent être vérifiés avec le parseur de la version de Peergos ciblée.

## Essais encore nécessaires

Sur une instance de test autorisée, vérifier les droits et les licences avant installation. Utiliser des médias synthétiques et des comptes fictifs. Contrôler ouverture, refus, annulation, ressources réseau, révocation, fermeture, redémarrage, mise à jour et désinstallation. Comparer les empreintes des fichiers sources avant et après. Les candidats facultatifs restent indépendants du Media Center. Aucun test de compte réel ou de diffusion sur téléviseur n’est attesté par ce registre.
