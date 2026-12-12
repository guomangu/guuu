# QA Cycle 24 — protections contre les images dangereuses

## Résultat

Les planches sont refusées avant création d’URL si leur format ne correspond pas à leur extension, si leurs dimensions sont absentes ou mal formées, si elles dépassent **16 millions de pixels**, ou si leur sortie décompressée dépasse **48 Mio par image**. Le lecteur conserve les plafonds de **150 Mio compressés par archive**, **500 Mio décompressés** et **2 décompressions / 3 URL d’image** en mode vertical.

L’en-tête est inspecté sur un préfixe borné à 64 Kio avant la création du Blob puis de l’URL. Le chemin de lecture utilise le flux `internalStream('uint8array')` de JSZip et compte les octets réellement émis. Un dépassement met le flux en pause, vide les morceaux retenus et ne produit aucun Blob. Les tailles annoncées par le répertoire central restent un contrôle préalable, pas la seule protection.

## Audit JSZip

Le bundle local est JSZip **3.10.1**. `entry.async('blob')` accumule toute la sortie. L’API documentée `internalStream()` et son `StreamHelper` permettent de compter les blocs, d’écouter les erreurs et d’appeler `pause()`. Cette pause empêche les blocs suivants d’avancer, mais n’interrompt pas un bloc d’inflate synchrone déjà en cours; le consommateur doit donc arrêter de retenir les blocs et rejeter une fois le seuil atteint. Le contrôle JSZip entre `uncompressedSize` et la sortie n’arrive qu’à la fin du flux.

Sources : [API `internalStream`](https://stuk.github.io/jszip/documentation/api_zipobject/internal_stream.html), [API StreamHelper](https://stuk.github.io/jszip/documentation/api_streamhelper.html), [source JSZip v3.10.1 `compressedObject.js`](https://github.com/Stuk/jszip/blob/v3.10.1/lib/compressedObject.js) et [`GenericWorker.js`](https://github.com/Stuk/jszip/blob/v3.10.1/lib/stream/GenericWorker.js).

## Tests automatisés

Les fixtures sont des en-têtes et archives ZIP synthétiques de quelques dizaines d’octets. Aucun manga, film, fichier du workspace ou média utilisateur n’a été lu.

| Commande | Résultat |
| --- | --- |
| `/usr/bin/time -f 'maxrss=%MKB' node --test peergos-phase4-tests/comic-reader-image-limits.test.cjs peergos-phase4-tests/comic-reader-resources.test.cjs peergos-phase4-tests/comic-reader-progress-store.test.cjs` | **25/25 réussis**; RSS maximal du processus de test **63 928 KiB** |
| `node --test peergos-phase4-tests/*.test.cjs` | **110/110 réussis** |
| `node --check peergos-comic-reader/assets/js/image-limits.js` | PASS |
| `node --check peergos-comic-reader/assets/js/app.js` | PASS |
| `node --check peergos-phase4-tests/comic-reader-image-limits.test.cjs` | PASS |
| `git diff --check` | PASS |

Les cas couvrent JPEG, PNG, GIF, WebP VP8/VP8L/VP8X, signatures fragmentées en blocs de 1–2 octets, plafond de pixels exact et +1, dimensions nulles, en-têtes mal formés/inconnus/tronqués, extensions discordantes, limite d’octets exacte et +1, taille déclarée au-dessus du seuil, divergence entre taille annoncée et flux réel, et un petit ZIP dont la taille centrale est volontairement sous-déclarée.

La mesure RSS correspond seulement aux tests Node synthétiques; elle ne mesure pas le décodage natif d’une image dans un navigateur.

## Revue BrowserOS Neo

**PASS — `https://guuu.fr/`, racine uniquement, lecture seule.** L’onglet déjà ouvert a été réutilisé. Il affiche la page de connexion Peergos; aucune action ni soumission de formulaire n’a été faite. La revue de l’interface Comic Reader authentifiée est **NON EXÉCUTÉE** : aucun parcours app n’a été lancé faute de session de test autorisée.

## Benchmark et limites

Le benchmark de culture retient le principe d’un plafond explicite de pixels décrit par la documentation de [Sharp `limitInputPixels`](https://github.com/lovell/sharp/blob/main/docs/src/content/docs/api-constructor.md). Sharp n’est ni ajouté au projet ni utilisé pour copier du code.

Le rendu authentifié du Comic Reader, le décodage de fichiers réels et une validation dans un navigateur relié à Peergos restent à faire avec un environnement de test autorisé. Aucun service, compte, stockage, bucket ou API n’a été modifié.
