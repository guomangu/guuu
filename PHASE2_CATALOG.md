# Phase 2 — Vérification du catalogue officiel Peergos

## Méthode et limites

Contrôle du README et de la liste des dossiers visibles à la racine de `Peergos/example-apps` sur sa branche `main`, le 11 décembre 2026. Le dépôt se présente comme une collection d’applications d’exemple pour Peergos et explique une installation manuelle par téléversement du dossier de l’app puis ouverture de son manifeste `peergos-app.json`. Le contrôle du catalogue ne constitue pas un test de lancement, de compatibilité avec une version de serveur, ni d’examen des fichiers internes de chaque application. Les claims fonctionnels ci-dessous sont donc ceux du README, pas des garanties vérifiées dans le code.

## Correspondance des 15 entrées

| # | Entrée de la spécification | Dossier correspondant dans le catalogue `main` | Indication du README officiel | Conclusion catalogue |
|---:|---|---|---|---|
| 1 | VLC.js (`vlc.js`) | [`vlc.js`](https://github.com/Peergos/example-apps/tree/main/vlc.js) | « Media player »; le README lie le projet tiers `Krowemoh/vlc.js`. | Présent. Le catalogue ne confirme pas ici le décodage WASM de tous les formats décrits dans la spécification. |
| 2 | Audio Player (`audio-player`) | [`audio-player`](https://github.com/Peergos/example-apps/tree/main/audio-player) | Lit les fichiers audio d’un dossier. | Présent. La lecture enchaînée et une persistance `persist=true` sont à vérifier dans le manifeste et le code avant installation. |
| 3 | Webamp (`webamp`) | [`webamp`](https://github.com/Peergos/example-apps/tree/main/webamp) | Clone de Winamp 2 implémenté en JavaScript; lien vers `captbaritone/webamp`. | Présent. Le README ne revendique pas WASM, égaliseur 10 bandes, skins `.wsz` ni la liste de codecs donnée par la spécification. |
| 4 | Album (`album`) | [`album`](https://github.com/Peergos/example-apps/tree/main/album) | Création d’albums partageables; lien vers `disintegration/quiet`. | Présent. Le README ne confirme pas la génération/cache de miniatures chiffrées. |
| 5 | PhotoRoll (`photoroll`) | [`photoroll`](https://github.com/Peergos/example-apps/tree/main/photoroll) | Variante d’Album dont une seule instance peut être installée; prend en charge HEIC. | Présent. La vue chronologique unifiée et les détails de stockage annoncés par la spécification ne sont pas établis par le README. |
| 6 | Image Slideshow (`image-slideshow`) | [`image-slideshow`](https://github.com/Peergos/example-apps/tree/main/image-slideshow) | Affiche les images d’un dossier. | Présent. Le mode plein écran continu / diffusion TV n’est pas spécifié par le README. |
| 7 | TUI Image Editor (`tui-image-editor`) | [`tui-image-editor`](https://github.com/Peergos/example-apps/tree/main/tui-image-editor) | Référence vers l’éditeur TUI de NHN. | Présent. Vérifier la version, les dépendances embarquées et la permission du manifeste avant installation. |
| 8 | Metadata Scrubber (`media-metadata-scrubber`) | [`media-metadata-scrubber`](https://github.com/Peergos/example-apps/tree/main/media-metadata-scrubber) | Scrubber dérivé de `xdadda/mini-exif`; métadonnées annoncées limitées à TIFF, EXIF et GPS. | Présent. Le périmètre est plus restreint que le libellé générique de la spécification; ne pas présumer une suppression exhaustive pour toutes les images/vidéos. |
| 9 | WebOffice (`weboffice`) | [`weboffice`](https://github.com/Peergos/example-apps/tree/main/weboffice) | Suite Office fondée sur ZetaJS/LibreOffice, avec instructions de création de packs de langue. | Présent. Formats, CSP, dépendances locales et besoin d’`eval` doivent être contrôlés sur le manifeste et le code. |
| 10 | TUI Markdown (`tui-markdown-editor`) | [`tui-markdown-editor`](https://github.com/Peergos/example-apps/tree/main/tui-markdown-editor) | Éditeur Markdown WYSIWYG; lien vers `nhn/tui.editor`. | Présent. Les tableaux, checklists et le comportement de l’extension Wiki ne sont pas vérifiés par le seul README. |
| 11 | Plain Notes (`plain-notes`) | [`plain-notes`](https://github.com/Peergos/example-apps/tree/main/plain-notes) | Notes texte dans un dossier choisi via le sélecteur Peergos; le README dit que ce sélecteur est le consentement et qu’aucune permission de manifeste n’est nécessaire. | Présent. Le modèle d’accès annoncé diffère de la formulation de la spécification; vérifier la version du client et le manifeste. |
| 12 | tldraw (`tldraw`) | [`tldraw`](https://github.com/Peergos/example-apps/tree/main/tldraw) | Édition de fichiers `.tldr`; pointe vers `tldraw-v1` et précise que cette version originale (2021–2022) est sous MIT. | Présent. Il s’agit de l’ancienne génération v1, pas d’une preuve d’équivalence avec la version actuelle de tldraw. |
| 13 | Passwords (`passwords`) | [`passwords`](https://github.com/Peergos/example-apps/tree/main/passwords) | Gestionnaire stockant `vault.json` dans les données privées de l’app; le README cite des formats d’import/export et les bibliothèques employées. | Présent. Vérifier les dépendances embarquées, la portée des permissions et le comportement cryptographique directement dans la version à installer. |
| 14 | Ebook Reader (`ebookreader`) | [`ebookreader`](https://github.com/Peergos/example-apps/tree/main/ebookreader) | Lecteur EPUB; lien vers `futurepress/epubjs-reader`. | Présent. Le README ne documente pas les formats au-delà de l’EPUB. |
| 15 | JS-DOSBox / WebXDC (`jsdosbox`) | **Aucun dossier `jsdosbox` dans la liste racine consultée.** Le README contient seulement « Doom (Shareware) », qui renvoie à [SourceForge jsdosbox](https://sourceforge.net/projects/jsdosbox/). | Le dépôt Peergos présente Doom comme un jeu tournant dans l’émulateur jsdosbox. Il ne présente pas cela comme un dossier d’application `jsdosbox`, ni comme WebXDC ou une app multi-joueur. | Non confirmé sous la forme demandée. La référence Doom seule ne permet pas de préparer l’installation du module spécifié. |

## Conséquence pour la préparation

La phrase « 15 modules existants » est trop affirmative. Quatorze noms ont un dossier correspondant dans l’index de la branche consultée; le quinzième, `jsdosbox`, n’apparaît que comme référence de jeu dans le README. Même pour les dossiers présents, la présence du répertoire ne démontre ni les permissions annoncées, ni la compatibilité des dépendances avec la CSP, ni les comportements fonctionnels avancés. Avant d’ajouter une app à `/Apps/`, inspecter son `peergos-app.json`, ses fichiers et ses dépendances, puis contrôler la licence de l’app et de chaque dépendance vendored. Ne pas traiter les affirmations de la table de la spécification comme un inventaire officiel validé.

## Procédure d’installation officielle (non exécutée)

Le README de `Peergos/example-apps` décrit cette procédure manuelle : prendre/télécharger le dossier de l’application depuis le dépôt, téléverser ce dossier dans le Drive Peergos, puis ouvrir le menu contextuel du fichier `peergos-app.json` et choisir **Install App**. Avant de confirmer dans l’interface, examiner les associations de fichiers et les permissions demandées par le manifeste. Cette procédure est une instruction d’installation pour un usage futur, pas une autorisation de copier ou redistribuer le code.

Aucune application n’est retenue ni préparée pour installation à ce jalon : la licence du wrapper et de l’adaptation Peergos dans `example-apps` n’est pas établie par une licence générale visible du dépôt. Réévaluer chaque candidat après vérification de sa licence et revue de confiance de tous ses fichiers et dépendances. La documentation Peergos précise que sa CSP ne bloque pas encore les connexions WebRTC dans les navigateurs; auditer le code de l’app et n’installer que du code de confiance.

## Sources primaires

- [Dépôt officiel Peergos/example-apps — branche main, dossiers racine et README](https://github.com/Peergos/example-apps)
- [Documentation officielle des Custom Apps Peergos](https://book.peergos.org/features/apps.html) — structure du manifeste, droits et APIs disponibles
