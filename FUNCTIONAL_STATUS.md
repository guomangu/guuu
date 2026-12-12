# Matrice fonctionnelle — plateforme guuu

## Portée et état actuel

Cette matrice compare les huit apps du dépôt au cahier des charges, aux handlers visibles, aux routes Peergos et aux suites existantes. L'inventaire HTML initial compte environ 57 boutons statiques; il exclut les contrôles créés à l'exécution (notamment les cartes et colonnes Kanban) et les contrôles natifs audio/vidéo.

`IMPLÉMENTÉ / NON TESTÉ` signifie que le code et son handler existent, mais qu'aucun parcours de navigateur relié à Peergos ne l'a validé. `BLOQUÉ` signifie que l'environnement actuel ne fournit pas l'API/permission nécessaire. Les résultats unitaires ou simulés ne prouvent pas le fonctionnement runtime.

### Snapshot d'exploitation — vérifié le 12 décembre 2026 (Cycle 22)

`https://guuu.fr/` répond HTTP **200** dans BrowserOS et affiche l'écran de connexion Peergos (« Rester connecté »). L'utilisateur confirme que le domaine dessert le port `10.8.0.4:8888`; l'écoute locale et le mapping Podman observés sont ceux du conteneur Peergos `guuu-peergos-test` (`10.8.0.4:8888` vers `8000/tcp`). L'hôte et le service Peergos sont donc accessibles. Cette vérification n'authentifie pas une session et ne valide pas les huit interfaces applicatives; les routes d'app testées dans les rapports récents ne sont pas publiées/visibles dans cet état non authentifié.

Le serveur de preview statique est distinct du runtime Peergos et utilise lui aussi le port 8888. `.env.example` et [`INFRASTRUCTURE.md`](INFRASTRUCTURE.md) documentent qu'il faut arrêter l'un avant de démarrer l'autre; aucun service n'a été arrêté ou remplacé pour cette vérification.

### Dernières preuves automatisées intégrées

Les suites ci-dessous ont des cycles de provenance différents; elles ne constituent pas une réexécution commune au Cycle 22. Au Cycle 21, sur `main`, Phase 4 passe **85/85**, les tests dédiés Wiki **5/5**, avec `node --check` et `git diff --check` réussis ([`QA_CYCLE21.md`](QA_CYCLE21.md)). Au Cycle 20, Phase 3 passe **32/32**, Phase 5 **105/105**, upload queue **21/21** et upload-navigation **4/4** ([`QA_CYCLE20.md`](QA_CYCLE20.md)). Les tests d'upload/conversion et les appels Peergos simulés ne valident pas un stockage réel.

Les rapports historiques de preview mock (Cycles 6, 8 et 11 : huit routes parcourues) restent des preuves de ces exécutions simulées uniquement. Ils ne décrivent pas l'état courant de `guuu.fr`/Peergos. Aucun accès à une session Peergos authentifiée, à un grant réel, à S3 ou au stockage média n'a été effectué dans la revue Cycle 22.

## Navigation globale — Cycle 11

La revue BrowserOS a parcouru par clic les huit routes dans un seul onglet; le
parcours clavier, Retour depuis Agenda vers Clip Studio, deep link Wiki avec
`document.referrer` vide puis repli vers `/` ont fonctionné. À 569 × 871 pixels
CSS, la largeur du document observée était 554 pixels sans défilement
horizontal. La console BrowserOS n'a affiché aucune erreur. Le test desktop
BrowserOS est **NON EXÉCUTÉ** : `window.resizeTo(1280,900)` n'a pas modifié la
fenêtre. P4 couvre aussi les hooks de focus clavier et les règles responsive.

Les liens sont racine-relatifs et valides sous l'origine preview commune
`https://guuu.fr`. Si le déploiement Peergos sépare les apps entre origines,
la navigation inter-app n'est pas garantie sans routeur commun ou mapping
fourni par l'opérateur. Les listeners sont actifs sur `10.8.0.4:8888` et
`10.8.0.4:3333`. Aucun MKV du workspace ni fichier du dossier `Legelungo` n'a
été ouvert pendant ce cycle.

Le compte rendu détaillé et les limites de revue sont dans
[`QA_CYCLE11.md`](QA_CYCLE11.md).

## Import en masse — Cycle 12

Dans BrowserOS Neo sur `https://guuu.fr`, l’interface Media Center a reçu une
`FileList` synthétique de 100 vidéos MKV/MP4 : **100/100** entrées ont terminé
avec un seul transfert actif à la fois et sans conversion. La capture est
`6fa3d62a-dc7e-413b-9e4b-cc593e422494`. Le parcours menu couvre **8/8 routes**;
Wiki → Retour → Comics a réussi.

Au viewport CSS **569 × 871**, le document mesurait **554 px** et deux boutons
mesurés faisaient **452 × 44 px** et **239 × 46 px**. Le viewport **375 px**
est **NON VALIDÉ** : BrowserOS n’offre pas resize et `window.resizeTo(375,844)`
n’a rien changé. La console affichait zéro erreur au contrôle initial; après le
changement CSS, elle n’a pas pu être vérifiée de nouveau.

Après le scénario, `state/upload_tests` contenait **0 fichier / 0 sous-dossier**.
`PREVIEW_UPLOAD_TEST_ENABLED=false` était confirmé dans les processus actifs;
les listeners `10.8.0.4:8888` et `10.8.0.4:3333` étaient confirmés. Ce chemin
est un mock temporaire, pas Peergos. Le runtime et le grant Peergos inscriptible
manquent encore; l’essai réel reste bloqué. Aucun MKV du workspace, contenu de
`Legelungo` ni fichier de clés S3 n’a été consulté. Les détails sont dans
[`QA_CYCLE12.md`](QA_CYCLE12.md).

## Apps, contrôles et intégrations

| App | Contrôles et actions présents | API / stockage | État, écarts et preuves |
|---|---|---|---|
| **Media Center** | Accueil, Films, Séries, Musique; recherche; tris; détails; Lire/Plus d'infos; Scanner; choix de dossier; précédent/fermer. La file d’import sélectionne des dossiers MKV/MP4, conserve les chemins relatifs, transfère en série par blocs bornés, signale les doublons, permet pause/arrêt/retrait en attente et demande une vérification manuelle pour les états incertains. Les contrôles FUSE comprennent la configuration du chemin racine, son enregistrement local et une copie du chemin final avec sélection manuelle de secours. Les erreurs média distinguent source/codec non pris en charge, réseau et décodage. Sous-titres VTT natifs, reprise et progression sont codés. | `GET /grants/`, `GET /folders?persist=true`, `GET /folder/...`, `GET/PUT /data/catalog.json`, `GET/PUT /data/watch-progress.json`; upload en blocs sur le contrat Peergos `/folder/:grantId/...`; le preview utilise une route mock distincte et désactivée par défaut. Lecture HTML5 depuis le chemin du grant. La racine FUSE est conservée dans `localStorage` sous une clé dédiée, jamais dans l'API. | P3 **26/26** couvre codes d'erreur, allowlist d'URL same-origin/origine API configurée, absence de sidecar, chemins POSIX/Windows et rejet de traversal/contrôles; P4 et preview vérifient les contrats. Cycle 12 BrowserOS **PASS synthétique** : 100/100 MKV/MP4 dans la vraie UI, un seul transfert actif, 8/8 routes, état mock purgé. Tests mock ≠ validation Peergos réelle; le runtime/grant inscriptible manque. L’avertissement de navigation ne garantit pas la reprise après rechargement; vérifier manuellement les fichiers partiels. BrowserOS Cycle 9 **PASS** : après clic Scanner, lecture d'une vidéo synthétique en erreur codec, racine `/mnt/guuu-cycle9` sauvegardée, copie réussie, cas `/mnt/../etc` rejeté et zéro erreur/avertissement console. Le chemin attendu est `/mnt/guuu-cycle9/Preview/synthetic-unsupported-codec.mkv`, mais le champ est resté masqué et le presse-papiers n'a pas été relu. L'état preview a été réinitialisé à zéro fichier. Aucun média réel, montage FUSE ni application desktop VLC/MPV n'est testé. Les saisons sont rendues en groupes titrés plutôt qu'en onglets. |
| **PDF Studio** | Ajouter un PDF, fusionner, exporter, extraire une plage, supprimer/pivoter une page, effacer/insérer une signature dessinée ou saisie; 9 boutons statiques. | `GET /file-picker?extension=pdf`, lecture `/folder/...`, sauvegarde `/save/<nom>`. `pdf-lib` local. | Le manifeste déclare `READ_CHOSEN_FOLDER` et `EDIT_CHOSEN_FILE`. BrowserOS a exercé tous les traitements avec une fixture de deux pages; 4 GET et 7 PUT ont répondu 200, les pages exportées ont été vérifiées avec `pdfinfo`. L'alternative clavier annonce les erreurs de saisie; aucune permission ou écriture Peergos réelle n'a été testée. |
| **Kanban** | Nouveau tableau, exporter, ajouter colonne; contrôles dynamiques renommer/supprimer colonne, ajouter/modifier/supprimer carte; glisser-déposer; dialogue avec statut, Markdown, étiquette, couleur et échéance. Rendu Markdown sûr avec titres, listes imbriquées bornées, texte inline, code et liens filtrés; l'aide est associée au champ via `aria-describedby`. | Tableau privé `GET/PUT /data/boards.json`; ouverture/écriture d'un fichier `.kanban`; export `/save/<nom>.kanban`. Aucun changement API ou schéma : la description reste une chaîne source. | Cycle 13 : BrowserOS a exercé le rendu, la conservation de la source dans l'éditeur et la sauvegarde; le chemin invalide reste sans écriture et en lecture seule. La suite P4 **44/44** couvre également le refus du HTML et des images Markdown, la sécurité des liens, la limite de 5 000 caractères, l'import/export et les gardes d'écriture. Le parcours preview ne valide pas Peergos réel. Détails et captures dans [`QA_CYCLE13.md`](QA_CYCLE13.md). |
| **Clip Studio** | Choisir dans Peergos; traiter après chargement du moteur; début/fin, opération et nom de sortie. Opérations : découpe et remux MP4, extraction MP3 et extraction AAC en M4A. | Picker `?extension=mp4,mkv,avi,mov,webm`, lecture same-origin, sauvegarde `/save/<nom>`; FFmpeg WASM mono-thread local. MIME export M4A `audio/mp4`. | P4 **34/34** valide les arguments AAC/MP3/MP4, extensions/noms, erreurs et contraste CSS avec calcul WCAG. BrowserOS Cycle 10 **PASS** sur fixture synthétique : l’UI produit `extrait.m4a` et l’envoie à l’API mock. Le WASM réel produit un M4A avec un seul flux AAC audio. La mesure Node+WASM sur la fixture 1 s indique un pic RSS de 167 728 KiB (~164 MiB), sans swap; elle ne mesure pas tout le navigateur. Après correction, BrowserOS a confirmé les ratios clair : secondaire **12,82:1**, libellé d'opération **9,32:1**, notes **7,71:1**, footer **5,89:1**; la capture a été faite après le correctif. Les overrides restent scopés au thème clair, sans remplacer les couleurs par défaut du thème sombre. Garde-fou d’entrée préexistant : 200 MiB; il borne la taille de l’entrée copiée dans le heap WASM, pas le RSS total. `state.bytes` est relâché après la copie vers FFmpeg et les fichiers temporaires FFmpeg sont supprimés en fin de traitement. Aucun stockage Peergos réel testé. |
| **Agenda** | Navigation globale; création, modification et suppression d'événements; couleurs accessibles; récurrences; import/export ICS; chargement facultatif du catalogue média partagé. | Événements privés dans `/data/calendar.json`, sélecteur ICS `/file-picker?extension=ics`, lecture `/file/...`, export `/save/calendar.ics`. Sur action explicite, le catalogue partagé est lu avec le grant choisi (`GET /folders?persist=true`, puis `GET /folder/<grant>/<chemin>/catalog.json`) et la permission existante `READ_CHOSEN_FOLDER`; aucun appel d'écriture n'est effectué pour ce parcours. | Cycle 19 : les sorties média restent une source séparée et en lecture seule, sans persistance dans `calendar.json` ni inclusion à l'export ICS. Les films avec `releaseDate` créent un anniversaire annuel; les épisodes avec `airDate` une occurrence unique; les dates d'un type absent/ambigu restent uniques. Lecture bornée à 5 Mio et 10 000 items; titres traités en texte sûr. Tests de fonctionnalité Cycle 19 : **23/23**; à cette date, suites intégrées P4 **53/53**, P3 **32/32**, P5 **33/33**. Pour les derniers comptes connus de chaque suite, voir « Dernières preuves automatisées intégrées » ci-dessus. BrowserOS Cycle 19 **BLOQUÉ pour l'interface Agenda** : `https://guuu.fr/` répond **200** avec l'écran de connexion Peergos; `https://guuu.fr/apps/calendar-view/` répond **404** avant l'app/session. Aucun formulaire n'a été touché. Le service racine répond, mais l'UI Agenda n'a pas été validée.
| **Podcaster** | Choisir dossier, Scanner, −15 s, +30 s, vitesse 1×–2×, minuterie 15/30/45/60 min, ajouter un signet annoté; chapitres avec saut direct au temps choisi. | `/grants/`, `/folders?persist=true`, `/data/audiobooks-state.json`, lecture du média via grant; chapitres chargés depuis le `metadata.json` voisin. | Cycle 20 : `ingest-media.py stage --category audiobooks --extract-chapters` extrait explicitement les chapitres intégrés des M4B via `ffprobe` sous les plafonds existants, sans réencodage ni modification du fichier source; ils sont écrits dans le sidecar `metadata.json`. L’interface valide et affiche au plus 100 chapitres avec titres rendus en texte sûr et positions vérifiées avant seek. Un M4B sans chapitre garde la lecture normale. Les fichiers déjà stockés qui ne passent pas par ce staging nécessitent toujours un sidecar manuel. |
| **Comic Reader** | Ouvrir archive, page précédente/suivante, enregistrer progression; modes page simple/double/continu et sens LTR/RTL via sélecteurs. | Picker `?extension=cbz%2Czip`, JSZip local, `/data/comics-progress.json`. | P4 valide un aller-retour ZIP simulé, pas l'affichage navigateur. Modes, pagination, tri naturel et limites d'archives sont présents; rendu RTL, grands fichiers, CSP et persistance Peergos restent à tester. |
| **Wiki** | Ouvrir dossier, autoriser écriture, nouvelle note, enregistrer, actualiser, enregistrer sous; recherche et sélection de fichiers. | `/grants/`, `/folders...`, lecture de notes, `PUT` dans le dossier autorisé, `/save/<nom>.md`. | Cycle 21 : l’aperçu sûr couvre les titres, listes à puces et numérotées (numéro initial préservé), citations, `*emphase*`, `**strong**`, code inline et blocs clôturés, ainsi que les liens à URL absolue HTTP(S) validée (`target=_blank`, `rel=noopener noreferrer`). Les URL mal formées, `javascript:`, `data:`, protocol-relative ou avec caractères de contrôle restent du texte inerte et ne créent pas d’ancre. L’emphase avec underscore n’est pas prise en charge. HTML brut et syntaxe image restent du texte; aucun HTML source n’est interprété ni image chargée. Les formes non prises en charge restent visibles; ce n’est pas tout CommonMark. Chaque rendu est limité aux 100 000 premiers caractères avec indication de troncature; le textarea et la source envoyée au PUT simulé restent intégraux. Tests intégrés : P4 **85/85**, Wiki dédié **5/5**; `node --check` et `git diff --check` passent. Détails dans [`QA_CYCLE21.md`](QA_CYCLE21.md). BrowserOS **BLOQUÉ / revue applicative non exécutée** : l’hôte `guuu.fr` répond, mais `/apps/wiki/` est introuvable; aucun formulaire ni écran de connexion n’a été utilisé. Picker, permission et sauvegarde sur Peergos réel restent non testés. |

## Backlog priorisé

Scores estimés selon `S = (I × A) / E`; toutes les idées restent alignées (A ≥ 5). L’aperçu Wiki du Cycle 21 est retiré du backlog après validation fonctionnelle automatisée. La revue applicative dans une session Peergos reste à faire : la racine dessert le service, mais l'accès aux apps exige une route publiée et une session authentifiée. La validation du stockage réel, de l'upload et du streaming MKV/musique demeure également en attente d'un grant utilisable.

L'extraction AAC en M4A, priorité 31,5, est livrée et validée dans [`QA_CYCLE10.md`](QA_CYCLE10.md). La validation finale des médias reste ouverte : aucune piste du dossier `Legelungo` ni le MKV du workspace n'a encore été testée.

## Critères d'acceptation avant le test média final

1. Chaque contrôle statique et dynamique est associé à un résultat observable; les états désactivés sont expliqués par leur précondition.
2. Les suites couvrent les interactions locales et des API Peergos simulées. BrowserOS vérifie une app via sa route de prévisualisation publiée ou dans une session de test déjà authentifiée sur `guuu.fr`; le résultat historique mock 8/8 ne prouve pas l'accessibilité actuelle des apps Peergos.
3. Après achèvement des cycles d'intégration, le MKV du workspace sera téléversé au stockage Peergos puis lu en streaming depuis l'objet stocké, jamais depuis la copie locale; des pistes de `/home/gamo/ecotonomica/workspace/Legelungo` seront également testées. Ces deux critères restent **PENDING** et les fichiers n'ont pas été lus ni utilisés pendant le Cycle 10.
4. Les tests avec mocks ne sont pas présentés comme une validation sur une vraie instance Peergos. La préparation de production reste bloquée sans image Peergos/Caddy vérifiée, paramètres S3, domaine et compte de test.
