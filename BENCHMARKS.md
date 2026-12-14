# Cycle d’amélioration — audit de l’Agenda

## Audit interne

L’application Agenda protège bien ses flux d’import/export ICS (échappement des champs et validation des règles), embarque ses dépendances et possède une suite de tests locale. Son expansion récurrente actuelle réimplémente seulement une partie de RFC 5545 : elle accepte `SECONDLY`, `MINUTELY` et `HOURLY` sans afficher toutes leurs occurrences, n’applique pas les règles `BY*`, ignore les dates `RDATE`/`EXDATE`, et s’arrête après 600 occurrences. Le parseur ICAL.js intégré sait déjà représenter et itérer ces règles sans nouvelle dépendance.

## Sources comparées

| Source | Licence / conditions examinées | Idée retenue |
|---|---|---|
| [Peergos example-apps](https://github.com/Peergos/example-apps) | Dépôt public de référence pour les apps Peergos; aucune implémentation reprise. | Garder une app locale, son manifeste et ses accès explicitement limités au contrat Peergos. |
| [Jellyfin Web](https://github.com/jellyfin/jellyfin-web) | GPL-2.0; aucun code ni bundle repris. | Référence de comparaison pour une interface média auto-hébergée, sans pertinence suffisante pour copier une fonction dans l’Agenda. |
| [RFC 5545, §3.3.10](https://datatracker.ietf.org/doc/html/rfc5545#section-3.3.10) | Standard IETF; définit sept fréquences et les parties de règle `BY*`, `COUNT` et `UNTIL`. | Une occurrence doit être calculée selon la règle iCalendar complète, pas en ajoutant simplement un intervalle de date. |
| [Guide d’usage ICAL.js : expansion](https://github.com/kewisch/ical.js/wiki/Common-Use-Cases#expanding-recurring-events) | Documentation de la dépendance existante; le bundle local est ICAL.js 2.2.1 sous MPL-2.0. | `RecurExpansion` rassemble RRULE, RDATE et EXDATE; une expansion large doit rester bornée par la plage d’affichage et une limite de travail. |
| [icalendar-recurrence](https://github.com/icalendar/icalendar-recurrence) | MIT; consulté pour son API de recherche d’occurrences dans une plage, sans reprise de code. | L’expansion bornée à une fenêtre est un modèle plus sûr pour les vues calendrier. |

## Priorisation

| Amélioration | I | A | E | S = I×A/E | Décision |
|---|---:|---:|---:|---:|---|
| Corriger la fidélité des récurrences ICS de l’Agenda avec ICAL.js déjà embarqué, tests couvrant fenêtres longues et exceptions | 9 | 10 | 3 | 30 | Jalon suivant |
| Ajouter une validation complète du schéma Draft 2020-12 au pipeline de vérification | 4 | 8 | 2 | 16 | À reconsidérer après l’audit; ne justifie pas une dépendance runtime |

Les scores sont des estimations relatives de l’équipe, sur 10. Les sources servent à comparer les comportements et les pratiques; aucun code externe n’est copié. Le benchmark reste statique : aucune instance Peergos ni déploiement Jellyfin n’est disponible dans cet environnement.

## Cycle 3 — Contraste du titre Hero en thème clair

### Audit interne

Sans paramètre de thème, le Media Center sélectionne le thème clair. Son token de texte général devient presque noir, tandis que le Hero garde une surface sombre et peut afficher une jaquette de luminosité inconnue. Le titre héritait donc d’une couleur inadaptée au Hero; sur une capture mobile, il était à peine lisible. Les métadonnées et le compteur reposaient aussi sur des dégradés variables selon l’image et le breakpoint.

### Comparaison et sources

| Source | Licence / conditions examinées | Idée retenue |
|---|---|---|
| [Jellyfin Web, palette du thème](https://github.com/jellyfin/jellyfin-web/blob/master/src/themes/_base/_theme.scss) | GPL-2.0; comparaison de l’organisation des tokens uniquement; aucun code ni style repris. | Séparer la couleur de texte de la palette des surfaces et du fond média. Pour le Media Center, donner au contenu du Hero une surface de contraste stable, indépendamment de l’image et du thème clair. |
| [WCAG 2.2, SC 1.4.3 Contraste minimum](https://www.w3.org/WAI/WCAG22/Understanding/contrast-minimum) | Recommandation normative W3C; aucune implémentation reprise. | Viser au moins 3:1 pour le titre large et 4,5:1 pour les petites métadonnées et le texte de synopsis. Vérifier la composition sur une image blanche, cas lumineux maximal. |

### Priorisation

| Amélioration | I | A | E | S = I×A/E | Décision |
|---|---:|---:|---:|---:|---|
| Fixer la couleur du titre et fournir un panneau de contraste constant pour le texte et le compteur du Hero, avec calcul sur une image blanche | 8 | 10 | 1 | 80 | Retenue |

La solution définit une petite palette de texte pour le Hero et une surface sombre à opacité fixe de 82 % derrière le contenu et le compteur. Elle garde le visuel média hors de ces surfaces, y compris au breakpoint mobile. Le calcul automatisé utilise les couleurs définies par la CSS, compose la surface sur du blanc, puis vérifie les seuils WCAG. Aucun code Jellyfin n’a été repris.

## Cycle 4 — Contraste des contrôles et messages en thème clair

### Audit interne

L’audit mobile avait relevé des contrastes trop faibles dans la palette claire : navigation inactive 2,38:1, bouton Scanner 1,38:1, lien d’action 2,02:1, texte vide 3,12:1, eyebrow 1,92:1, texte secondaire 2,45:1 et bannière d’erreur 1,43:1. Les libellés de navigation et contrôles paraissaient également délavés. Le cycle conserve les couleurs du thème sombre et remplace les couleurs claires faibles par des tokens de texte, de contrôle et d’état.

### Comparaison et sources

| Source | Licence / conditions examinées | Idée retenue |
|---|---|---|
| [Jellyfin Web, palette du thème](https://github.com/jellyfin/jellyfin-web/blob/master/src/themes/_base/_theme.scss) | GPL-2.0; comparaison de l’organisation des tokens uniquement; aucun code ni style repris. | Garder les couleurs de texte et de contrôle dans une palette séparée des surfaces et des images média. Cette séparation rend les contrastes testables même quand le contenu varie. |
| [WCAG 2.2, SC 1.4.3 Contraste minimum](https://www.w3.org/WAI/WCAG22/Understanding/contrast-minimum) | Recommandation normative W3C; aucune implémentation reprise. | Viser 4,5:1 pour les textes normaux des contrôles, liens, textes secondaires et messages d’état. |
| [WCAG 2.2, SC 1.4.11 Contraste non textuel](https://www.w3.org/WAI/WCAG22/Understanding/non-text-contrast) | Recommandation normative W3C; aucune implémentation reprise. | Viser 3:1 pour les bordures, indicateurs, icônes et détails visuels nécessaires à la perception des contrôles. |

### Priorisation

| Amélioration | I | A | E | S = I×A/E | Décision |
|---|---:|---:|---:|---:|---|
| Corriger les contrastes des contrôles, textes secondaires et états en thème clair, avec une régression calculée depuis les tokens CSS | 8 | 10 | 3 | 26,7 | Retenue |

La régression extrait les couleurs et les règles appliquées depuis la CSS, résout les tokens, calcule les rapports WCAG et confirme que les règles restent limitées au thème clair. Les modifications de palette n’affectent pas les tokens du thème sombre. Le rapport de validation et ses limites figurent dans [QA_CYCLE4.md](QA_CYCLE4.md).

## Cycle 9 — Fallback codec et chemin local FUSE

### Audit et comparaison

La lecture HTML5 reste le premier choix et conserve progression et pistes VTT. `MEDIA_ERR_SRC_NOT_SUPPORTED` décrit une source ou un codec que le navigateur ne peut pas prendre en charge; il faut l'expliquer séparément d'une erreur réseau (`MEDIA_ERR_NETWORK`) et d'une erreur de décodage (`MEDIA_ERR_DECODE`). Pour un fichier déjà présent dans le montage Peergos/FUSE, la piste retenue est d'afficher et copier son chemin local pour que l'utilisateur l'ouvre manuellement dans VLC ou MPV. Une page Web ne peut pas ouvrir directement une application OS ni confirmer que ce chemin existe sur le poste.

La page officielle de [VLC.js chez Videolabs](https://videolabs.io/store/vlcjs/) décrit actuellement un accès anticipé, pas une disponibilité générale; elle indique une couche commerciale/licence Videolabs à partir de 700 $ par an, sans date publique de lancement. Le [dépôt officiel VideoLAN VLC](https://github.com/videolan/vlc) distingue VLC sous GPL-2.0-or-later et libVLC sous LGPL v2-or-later; des modules ou dépendances peuvent entraîner d'autres obligations GPL. Ces éléments ne suffisent pas à traiter un bundle WebAssembly complet comme une dépendance simple : il faudrait auditer ses composants, son poids, sa disponibilité et les modalités de redistribution. Aucun bundle VLC.js n'est ajouté dans ce cycle.

La référence [MDN sur `MediaError.code`](https://developer.mozilla.org/en-US/docs/Web/API/MediaError/code) sépare les erreurs réseau, décodage, abandon et source non prise en charge. La [Clipboard API `writeText()`](https://developer.mozilla.org/en-US/docs/Web/API/Clipboard/writeText) est limitée au contexte sécurisé et peut être indisponible ou refusée; l'interface garde donc une valeur sélectionnable pour une copie manuelle.

### Priorisation

| Amélioration | I | A | E | S = I×A/E | Décision |
|---|---:|---:|---:|---:|---|
| Expliquer distinctement l'erreur codec, proposer le chemin local FUSE validé et sa copie accessible avec repli manuel | 10 | 10 | 3 | 33,3 | Retenue |
| Embarquer VLC.js/WebAssembly comme second décodeur dans le Media Center | 8 | 8 | 8 | 8 | Rejetée pour ce cycle : accès anticipé, couche commerciale, poids/licences à auditer et chemin FUSE suffisant pour le besoin de lecture native |

Les sources servent à vérifier disponibilité, licences et contraintes; aucun code ni bundle externe n'est repris.

## Cycle 11 — Rendu Markdown sûr dans Kanban

### Audit interne

Le formulaire Kanban stocke une description prévue en Markdown, mais la carte l'affiche en texte brut. L'aperçu du Wiki construit déjà des éléments DOM avec `textContent`, ce qui protège son sous-ensemble actuel, mais ne rend pas les descriptions Kanban lisibles comme une mise en forme. Un parseur Markdown général peut inclure du HTML brut et produire du HTML à injecter; le dépôt préfère éviter un nouveau bundle et les sorties HTML non filtrées.

### Comparaison et sources

| Source | Licence / conditions examinées | Idée retenue |
|---|---|---|
| [CommonMark](https://spec.commonmark.org/current/) | Spécification de syntaxe; aucun code repris. Sa grammaire permet les blocs HTML bruts dans une sortie HTML. | Définir explicitement un sous-ensemble de Markdown utile dans les cartes et laisser le HTML brut comme texte. |
| [OWASP DOM-based XSS Prevention](https://cheatsheetseries.owasp.org/cheatsheets/DOM_based_XSS_Prevention_Cheat_Sheet.html) | Guide de prévention; aucune implémentation reprise. | Créer les nœuds DOM autorisés et insérer le contenu non fiable dans des nœuds texte; valider aussi les URL de liens. |
| [Marked](https://marked.js.org/) et [sa licence MIT](https://github.com/markedjs/marked/blob/master/LICENSE) | Comparé comme parseur Markdown; le projet avertit que la sortie doit être assainie séparément. Aucun code ni bundle repris. | Éviter un parseur HTML de portée complète pour un besoin de formatage limité et garder les données Peergos indépendantes du rendu. |

### Priorisation

| Amélioration | I | A | E | S = I×A/E | Décision |
|---|---:|---:|---:|---:|---|
| Rendre le sous-ensemble Markdown des descriptions de cartes lisible avec des nœuds DOM sûrs, tests de liens et de charges XSS | 6 | 10 | 2 | 30 | Jalon suivant |

La revue est documentaire et fondée sur le comportement visible du code; aucune instance Peergos réelle n'est disponible ici. Les liens sources servent à comparer syntaxe, précautions DOM et coût de maintenance. Aucun code externe n'est copié.

## Import en masse — file d’attente média pour MKV et MP4

### Audit interne

Le Media Center sait lire les médias depuis un dossier Peergos accordé, mais il n’offre pas d’import depuis un dossier local. Les autres écrans d’export appellent `/save/<nom>` et le simulateur de prévisualisation plafonne chaque corps à 64 Mio; ce chemin ne convient pas aux centaines de vidéos ni ne prouve un upload Peergos. La configuration locale n’a ni image Peergos ni endpoint S3 configurés.

### Contrat comparé

| Source | Licence / conditions examinées | Idée retenue |
|---|---|---|
| [Documentation officielle Peergos — Custom Apps](https://book.peergos.org/features/apps.html) | Contrat d’API officiel; aucun code repris. Demande de grant avec `write=true`, PUT pour créer/remplacer dans `/folder/:grantId/...`, PATCH avec `X-Update-Range: append`. | Demander explicitement l’accès en écriture, respecter le résultat réellement approuvé et écrire dans le grant relatif. Les chemins intermédiaires sont créés par Peergos. |
| [Documentation officielle Peergos — Uploading a file](https://book.peergos.org/dev/upload.html) | Description de l’architecture officielle d’upload; aucune implémentation reprise. Le chiffrement traite des sections jusqu’à 5 MiB et les stocke en fragments. | Envoyer au plus une section à la fois, sans créer de copies complètes dans le heap du navigateur; garder l’interface réactive et ne lancer aucun transcodage automatique. |

### Priorisation

| Amélioration | I | A | E | S = I×A/E | Décision |
|---|---:|---:|---:|---:|---|
| Importer des dossiers de centaines de films avec file d’attente séquentielle, progression et reprise récupérable | 10 | 10 | 7 | 14,3 | Priorité explicite utilisateur, avant le backlog Kanban |

Approche à valider : sélectionner un dossier local MKV/MP4, conserver ses chemins relatifs, demander un grant Peergos inscriptible, envoyer les fichiers en ordre stable un par un et garder les données d’upload temporaires bornées à la taille d’un bloc. Les doublons ne seront pas écrasés sans choix explicite. Les essais de développement utilisent uniquement des fixtures synthétiques; l’upload MKV réel et la musique `Legelungo` restent réservés au test final. Le mock de prévisualisation ne sera jamais déclaré équivalent à un stockage Peergos réel.

## Cycle 20 — Chapitres M4B vers le Podcaster

### Audit interne

Le Podcaster affiche déjà les chapitres d'un sidecar `metadata.json`, mais le chemin de préparation `ingest-media.py stage --category audiobooks` copie seulement le fichier et ne récupère pas ses marqueurs intégrés. Le schéma d'ingestion ne déclare pas encore `chapters`. La fonction existe donc à moitié : l'interface sait présenter une liste sûre, mais l'utilisateur doit créer les données à la main. Le cahier des charges §5.5 vise le chapitrage des livres audio.

### Sources comparées

| Source | Licence / limites examinées | Idée retenue |
|---|---|---|
| [Documentation officielle FFmpeg — métadonnées et chapitres](https://ffmpeg.org/ffmpeg-formats.html#Metadata) | Documentation d'un outil système déjà requis pour les opérations vidéo; aucune commande ni code n'est repris. | Utiliser `ffprobe` pour lire les temps et titres de chapitres en JSON, puis produire le sidecar déjà consommé par l'app. Garder les sorties et les processus bornés. |
| [GPAC MP4Box.js](https://github.com/gpac/mp4box.js/) et son [manifest de licence](https://github.com/gpac/mp4box.js/blob/main/package.json) | Bibliothèque navigateur BSD-3-Clause; son README décrit le parsing progressif, mais pas de contrat d'extraction de chapitres; il avertit que retenir `mdat` garde le contenu média en mémoire. Aucun code/bundle repris. | Ne pas ajouter de parseur MP4 au navigateur : l'outil local FFprobe existe déjà et le Podcaster consomme le sidecar sans charger une copie du livre en RAM. |

### Priorisation

| Amélioration | I | A | E | S = I×A/E | Décision |
|---|---:|---:|---:|---:|---|
| Ajouter une extraction explicite et bornée des chapitres M4B vers le sidecar déjà lu par le Podcaster | 6 | 9 | 4 | 13,5 | Retenue; meilleur score restant dans `FUNCTIONAL_STATUS.md` |

Approche : opt-in lors du staging d'un audiobook `.m4b`, appel à FFprobe dans le runner de processus déjà plafonné, validation et plafonnement des chapitres, puis écriture atomique dans `metadata.json`. L'app garde le rendu actuel, avec vérification des temps et titres et message clair si aucun chapitre n'existe. Pas de nouvelle dépendance navigateur; le fichier original et Peergos restent hors de portée du traitement. Les fichiers qui ne passent pas par ce staging conservent le comportement documenté de sidecar existant.

## Cycle 21 — Aperçu Markdown sûr et plus complet dans le Wiki

### Audit interne

L'aperçu du Wiki construit bien ses nœuds avec `textContent` et laisse le HTML brut inerte, mais il n'interprète que les titres, les listes à puces et les citations. Les listes ordonnées, le code, l'emphase et les liens restent du texte brut, ce qui gêne les notes techniques et les bases de connaissances. Le Kanban du même dépôt traite déjà un sous-ensemble plus riche en créant des nœuds DOM, mais il n'est pas nécessaire de charger l'app Kanban ni une dépendance externe dans le Wiki.

### Sources comparées

| Source | Licence / limites examinées | Idée retenue |
|---|---|---|
| [CommonMark](https://spec.commonmark.org/current/) | Spécification de syntaxe; aucun code repris. Sa grammaire complète est beaucoup plus large que le besoin visible dans les notes actuelles. | Choisir un sous-ensemble annoncé et testé au lieu de prétendre à une compatibilité complète. |
| [Marked](https://marked.js.org/) et [sa licence MIT](https://github.com/markedjs/marked/blob/master/LICENSE) | Parseur maintenu et complet; la documentation avertit que son HTML de sortie n'est pas assaini. Aucun code/bundle repris. | Ne pas ajouter un parseur HTML qui exigerait un assainisseur supplémentaire au Wiki isolé sans CDN. |
| [OWASP — DOM-based XSS Prevention](https://cheatsheetseries.owasp.org/cheatsheets/DOM_based_XSS_Prevention_Cheat_Sheet.html) | Guide sécurité; aucune implémentation reprise. | Créer uniquement les éléments autorisés, écrire le contenu avec des nœuds texte et valider les URL avant de créer les liens. |

### Priorisation

| Amélioration | I | A | E | S = I×A/E | Décision |
|---|---:|---:|---:|---:|---|
| Étendre l'aperçu Wiki avec un sous-ensemble Markdown courant, sûr et borné, sans CDN ni HTML brut | 5 | 8 | 4 | 10 | Retenue; prochain score du backlog après les chapitres M4B |

Approche : conserver titres, listes à puces, citations et HTML brut visible; ajouter listes ordonnées, emphase, code inline, blocs de code clôturés et liens HTTP(S) validés. Limiter le nombre de caractères transformés par événement de saisie, signaler si l'aperçu est tronqué et laisser le texte source intégral dans l'éditeur. Couvrir les charges XSS, liens `javascript:`/`data:`, listes mal formées et clôtures de code manquantes avec des fixtures. Aucun parseur général ni contenu externe n'est chargé.

## Cycle 22 — Fraîcheur des preuves et état du service Peergos

### Audit interne

Le résumé de `FUNCTIONAL_STATUS.md` plaçait au premier plan des comptes de tests du Cycle 19 et la disponibilité de huit routes du preview mock. Ces résultats restaient valides pour leurs exécutions, mais pouvaient être lus comme l'état actuel de `guuu.fr`. La revue actuelle montre que le domaine dessert Peergos sur le port 8888 et présente son écran de connexion; elle ne donne pas accès aux interfaces des apps dans une session non authentifiée. Le serveur preview statique et le runtime Peergos partagent le port et ne doivent pas être lancés simultanément.

### Sources comparées

| Source | Licence / limites examinées | Idée retenue |
|---|---|---|
| Rapports QA Cycle 19 à 21 et matrice fonctionnelle | Documents internes; aucune licence de code ou réutilisation logicielle en jeu. | Afficher pour chaque suite son compte le plus récent connu et son cycle de provenance; conserver les anciens résultats comme historique. |
| État de `https://guuu.fr/` et configuration documentée dans `.env.example` / `INFRASTRUCTURE.md` | Observation de service et configuration du dépôt; aucun contenu utilisateur, secret ou compte Peergos utilisé. | Distinguer « l'hôte Peergos répond sur 8888 » de « l'interface d'une app a été parcourue avec une session ». |

Aucun benchmark externe de fonctionnalité ni code externe n'est pertinent pour cette correction de traçabilité documentaire; le besoin est d'aligner les affirmations avec les preuves internes et l'observation runtime autorisée.

### Priorisation

| Amélioration | I | A | E | S = I×A/E | Décision |
|---|---:|---:|---:|---:|---|
| Dater la matrice, distinguer les derniers comptes par suite, et clarifier la disponibilité de Peergos versus les routes d'apps non authentifiées | 6 | 10 | 2 | 30 | Retenue |

Approche : conserver la réussite du preview mock 8/8 comme résultat historique, ajouter un snapshot d'exploitation daté, documenter la contrainte de port partagé sans interrompre Peergos, et garder les parcours UI authentifiés ainsi que l'upload/stream réel en attente. Aucun code ni changement de service n'est repris ou réalisé.

## Cycle 23 — Borne de ressources et intégrité de progression du Comic Reader

### Audit interne

Le lecteur accepte jusqu'à 2 000 planches et estime la somme de leurs tailles décompressées à 500 Mio. Pourtant, en mode vertical, il demandait immédiatement un `Blob` à JSZip pour chaque planche, créait une URL objet pour chacune et les gardait jusqu'au prochain rendu. `loading="lazy"` ne retardait pas cette décompression puisque le Blob et son URL étaient déjà créés. À chaque événement de défilement, le code mesurait aussi toutes les planches. Ces comportements pouvaient produire un pic mémoire élevé et un travail de layout inutile avec une archive pourtant sous les plafonds déclarés.

L'audit a aussi trouvé un risque d'intégrité dans l'enregistrement de progression : la lecture de `comics-progress.json` est asynchrone, mais le chemin de l'archive et le numéro de page étaient relus dans l'état global après cette attente. Un changement d'archive pendant la requête pouvait donc associer une page au mauvais chemin. En outre, toute erreur de lecture était convertie en catalogue vide; une sauvegarde ultérieure pouvait alors remplacer une progression existante par un objet vide.

### Sources comparées

| Source | Licence / limites examinées | Idée retenue |
|---|---|---|
| [TanStack Virtual](https://github.com/TanStack/virtual) et [son introduction](https://github.com/TanStack/virtual/blob/main/docs/introduction.md) | Dépôt public MIT; API headless de virtualisation de longues listes. Comparaison de principe uniquement; aucun code ni paquet repris. | Traiter les seules ressources proches de la fenêtre de lecture, en laissant le balisage, le CSS et l’intégration Peergos propres à cette Custom App. |
| Contrat de progression privé du Comic Reader (`comics-progress.json`) et suites locales | Code et tests du dépôt; aucune réutilisation logicielle externe. | Une erreur de lecture doit annuler la sauvegarde; un 404 explicite reste le seul cas où une progression vide peut servir de base. La sauvegarde doit conserver le chemin et la page observés au démarrage de l'opération. |

Le besoin porte sur une liste d'images décompressées dans une application JavaScript native; ajouter une bibliothèque de virtualisation ou un framework augmenterait le bundle et le travail d’intégration CSP sans avantage établi. Aucun benchmark média externe n'a été exécuté; l’audit de départ est statique sur le code et les limites locales.

### Priorisation

| Amélioration | I | A | E | S = I×A/E | Décision |
|---|---:|---:|---:|---:|---|
| Borner les pages décompressées et leurs URL objet dans le mode vertical, limiter le travail de scroll et vérifier les libérations par tests synthétiques | 9 | 10 | 4 | 22,5 | Retenue |
| Empêcher une progression de changer d'archive ou d'être écrasée après une erreur de lecture | 10 | 10 | 3 | 33,3 | Retenue dans le même jalon car les deux défauts touchent le Comic Reader et ses validations isolées |

Approche intégrée : le défilement observe les slots dans le lecteur avec une marge de 120 pixels; au plus deux décompressions s'exécutent en même temps et trois ressources d'image sont conservées. Les URL sont révoquées à la sortie de fenêtre et au changement de mode/archive ou à pagehide. Si `IntersectionObserver` manque, le lecteur bascule en mode Page simple avec un message; aucune décompression massive n'est lancée. Les 2 000 slots légers restent présents dans le DOM : seule la gestion des images et de leurs URL est fenêtrée, ce n'est pas une virtualisation complète de la liste. Les plafonds de ressources n'imposent pas de plafond à la mémoire décodée par le navigateur pour une image haute résolution.

La progression capture le chemin et l'index avant toute attente réseau, n'écrit pas après une erreur HTTP/réseau/JSON/structure et sérialise les opérations lecture-fusion-écriture pour préserver les autres archives. Seul un HTTP 404 représente l'absence initiale de fichier de progression. Les tests emploient de petites ressources factices, pas de gros CBZ/ZIP ni de fichiers utilisateur.

## Cycle 24 — Refus des planches Comic Reader à dimensions dangereuses

### Audit interne

Les plafonds du Cycle 23 bornent les décompressions simultanées et le nombre d'URL objet résidentes, sans borner le coût du décodeur natif pour une image unique. Une petite image encodée peut annoncer des dimensions très élevées; attendre `img.src` pour découvrir ces dimensions laisse alors le navigateur allouer une surface de décodage disproportionnée. De plus, la taille `uncompressedSize` est fournie par le répertoire central non fiable d'une archive ZIP et ne suffit pas à garantir la taille de sortie réellement lue.

### Sources comparées

| Source | Licence / limites examinées | Idée retenue |
|---|---|---|
| [Sharp](https://github.com/lovell/sharp) et [sa documentation `limitInputPixels`](https://github.com/lovell/sharp/blob/main/docs/src/content/docs/api-constructor.md) | Projet MIT; documentation d'une limite largeur × hauteur, avec hypothèse de métadonnées fiables. Aucun code ni paquet repris; Sharp n'est pas ajouté à l'application navigateur. | Fixer un plafond de pixels explicite par image et le vérifier à partir de signatures/en-têtes d'image non fiables avant d'envoyer les données au décodeur navigateur. |
| Bundle JSZip local et tests synthétiques du Comic Reader | Version et provenance figées dans `THIRD_PARTY_NOTICES.md`; aucune dépendance nouvelle. Les informations de taille d'un ZIP ne sont pas une preuve de taille de sortie. | Employer les tailles déclarées seulement pour rejeter tôt; borner également les octets réellement produits par image et interrompre la lecture au dépassement. |

### Priorisation

| Amélioration | I | A | E | S = I×A/E | Décision |
|---|---:|---:|---:|---:|---|
| Refuser avant chargement les images invalides ou dépassant 48 Mio encodés / 16 Mpx, et ne pas faire confiance à la taille ZIP déclarée seule | 10 | 10 | 6 | 16,7 | Retenue |

Approche intégrée : les constantes de limite sont explicites, la signature et les dimensions sont lues dans un préfixe borné, et l'image n'est pas exposée par URL objet/`img.src` avant validation du format, de l'extension et du compte de pixels. Les formats autorisés restent JPEG, PNG, WebP et GIF. Le nombre d'octets réellement sortis de la décompression est borné à 48 Mio par membre; l'en-tête central permet un rejet rapide mais ne remplace pas ce contrôle. Les limites existantes de 150 Mio par archive compressée, 500 Mio cumulés estimés, 2 000 pages et, en mode vertical, 2 décompressions/3 ressources restent en vigueur. Les tests emploient des en-têtes et flux minuscules synthétiques, jamais de médias utilisateur. Une instance Peergos authentifiée, des archives réelles, les limites réelles du navigateur et la persistance restent hors validation.

## Cycle 25 — Échec de décodage des planches du Comic Reader

### Audit interne

L'inspection bornée du Cycle 24 valide une signature, une extension et des dimensions plausibles avant `img.src`, mais elle ne garantit pas que le reste du flux soit décodable par le navigateur. En page simple ou double, `app.js` n'avait pas de handler `error` sur l'image : une planche corrompue pouvait rester affichée comme image cassée sans explication. En mode vertical, le status signalait déjà l'échec, mais la ressource et sa place dans la fenêtre résidente n'étaient pas encore libérées; plusieurs échecs visibles pouvaient bloquer le chargement d'autres planches.

### Sources comparées

| Source | Licence / limites examinées | Idée retenue |
|---|---|---|
| [MDN — `HTMLImageElement`](https://developer.mozilla.org/en-US/docs/Web/API/HTMLImageElement) et [`decode()`](https://developer.mozilla.org/en-US/docs/Web/API/HTMLImageElement/decode) | La prose MDN est sous CC BY-SA 2.5; les exemples de code ne sont pas repris. MDN décrit `error` lorsque le navigateur ne peut pas charger ou rendre l'image, et le rejet de `decode()` quand les données sont corrompues. | Traiter explicitement l'erreur de décodage native comme un état de lecture, distinct des erreurs d'extraction ZIP déjà affichées avant `img.src`. |
| [Licence du contenu MDN](https://github.com/mdn/content/blob/main/LICENSE.md) | La licence indique CC BY-SA 2.5 pour la prose; aucune citation ou implémentation externe copiée. | Comparer le contrat du navigateur seulement; conserver le DOM, les statuts et la gestion d'URL propres au Comic Reader. |

### Priorisation

| Amélioration | I | A | E | S = I×A/E | Décision |
|---|---:|---:|---:|---:|---|
| Annoncer l'échec du décodeur dans tous les modes et libérer l'URL/la capacité résidente après un échec en mode vertical | 8 | 10 | 3 | 26,7 | Retenue |

Approche retenue : installer les handlers avant d'affecter `src`, annoncer un message accessible et remplacer l'image brisée par un état local clair. Révoquer son URL; en vertical, retirer la ressource de la fenêtre sans relancer en boucle tant que le slot reste visible afin que la file puisse traiter une prochaine planche saine. Les plafonds des Cycles 23 et 24, la navigation et la progression restent inchangés. Validation prévue avec des tests synthétiques de l'événement `error` et de la capacité du gestionnaire; aucune image utilisateur ou requête Peergos réelle n'est nécessaire.

## Cycle 26 — Staging multi-piste et métadonnées musicales par morceau

### Audit interne

`ingest-media.py stage --category music` construit le chemin `Musique/<artiste>/<album>/<piste>` mais écrit un seul `metadata.json` pour le répertoire et refuse ensuite tout morceau supplémentaire. Un essai réel antérieur sur plusieurs fichiers du même album s'est arrêté sur ce conflit, sans modifier les sources. Le scanner du Media Center ne lisait pas `audioFile`, `artist`, `album`, `trackNumber` ni `discNumber`; il donnait donc le titre d'album à chaque fichier audio du dossier. Les lignes du catalogue perdaient l'identité de piste et les infos de position pourtant acceptées par le pipeline.

### Sources comparées

| Source | Licence / limites examinées | Idée retenue |
|---|---|---|
| [beets](https://github.com/beetbox/beets) et [son modèle de bibliothèque](https://docs.beets.io/en/latest/dev/library.html) | Dépôt sous licence MIT. Sa documentation distingue l'album et le morceau (`Album` / `Item`); le projet complet est bien plus large et s'appuie sur son propre catalogue. Aucun code ni paquet beets n'est repris ou ajouté. | Distinguer les champs partagés d'album des métadonnées identifiantes de chaque piste, tout en gardant un sidecar Peergos simple et local.
| Schéma GuUU [`ingest-metadata.schema.json`](ingest-metadata.schema.json) et scanner existant | Contrat interne; `audioFile` et `trackNumber` existent déjà au niveau racine pour le cas unitaire. | Garder les sidecars à piste unique lisibles et ajouter un tableau borné aux albums multi-pistes.

### Priorisation

| Amélioration | I | A | E | S = I×A/E | Décision |
|---|---:|---:|---:|---:|---|
| Ajouter une liste bornée de pistes au sidecar d'album, l'écrire de façon atomique et faire afficher au scanner le titre/position de chaque fichier | 9 | 10 | 5 | 18 | Retenue |

Approche retenue : conserver `audioFile` à la racine pour l'album (première piste, compatibilité historique), et ajouter `tracks`, de 1 à 1 000 objets bornés `{audioFile, title, trackNumber?, discNumber?}`. Les commandes de staging successives peuvent ajouter un fichier distinct si le type du sidecar et l'artiste/l'album correspondent. Le scanner associe par nom exact, choisit le titre de piste, expose artiste/album/position; les fichiers qui ne figurent pas dans `tracks` retombent sur leur nom de fichier. Une piste déjà référencée, un dossier d'album incompatible ou un JSON invalide échoue sans toucher aux anciens fichiers ni au sidecar. La mise à jour est locale, séquentielle et atomique; elle n'ajoute ni base de données, ni dépendance, ni appel réseau ou transcodage. Le benchmark beets sert uniquement à confirmer la distinction album/piste; ses composants ne sont pas repris.

Les suites utiliseront de petits fichiers arbitraires synthétiques, sans décodage. La revue BrowserOS est limitée à la racine `https://guuu.fr/` en lecture seule; si elle n'affiche que la connexion Peergos, l'application musicale authentifiée restera explicitement NON EXÉCUTÉE. Aucun morceau de `Legelungo`, donnée Peergos ou stockage distant n'est utilisé dans ce jalon.

## Cycle 28 — Reproductibilité des suites Phase 4 et Phase 5

### Audit interne et comparaison

Le Cycle 27 a corrigé une suite P3 qui exigeait un asset généré ignoré par Git. Il faut vérifier que les suites Phase 4 et Phase 5 décrivent aussi leur environnement de test, s'exécutent depuis un export propre, et ne tirent pas silencieusement `.env`, des fichiers ignorés, des médias, un service ou le réseau. Cette revue cible la reproductibilité du développement, pas une nouvelle capacité produit.

| Source | Licence / limites examinées | Idée retenue |
|---|---|---|
| [Documentation Node.js — test runner](https://nodejs.org/api/test.html) et [licence du projet Node.js](https://github.com/nodejs/node/blob/main/LICENSE) | La documentation décrit les hooks de test et de nettoyage (`after`); le projet Node.js est sous licence MIT. Référence déjà évaluée au Cycle 27; aucun code ni paquet Node.js n'est copié ou ajouté. | Encadrer les créations temporaires par un nettoyage garanti et vérifier l'équivalence des commandes entre un checkout propre et le dépôt principal. |
| Suites Phase 4/5 du dépôt | Tests et fixtures internes; les modules d'encodage, les tests cgroup/système et les scripts de runtime peuvent exercer des ressources ou effets qu'une revue légère ne doit pas déclencher. | Séparer explicitement les tests unitaires synthétiques des validations de processus, runtime et médias réels. |

### Priorisation

| Amélioration | I | A | E | S = I×A/E | Décision |
|---|---:|---:|---:|---:|---|
| Auditer et exécuter depuis un export Git propre les suites Phase 4 et un sous-ensemble Phase 5 léger, puis documenter les inclusions/exclusions | 7 | 9 | 2 | 31,5 | Retenue |

La valeur vient de l'élimination des échecs propres aux worktrees et d'une commande QA explicite; elle s'aligne avec le dépôt portable et son objectif de validations reproductibles. L'effort est limité à l'audit, aux tests synthétiques retenus et à leur documentation. Aucun test de charge, traitement FFmpeg/ffprobe réel, service ou média utilisateur n'est requis.

## Cycle 27 — Tests reproductibles du Media Center sans configuration générée

### Audit interne

Le test statique P3 contrôlait l'existence de chaque fichier référencé dans le HTML. Il traitait ainsi `media-limits.generated.js`, pourtant ignoré par Git et produit seulement au packaging, comme un fichier source obligatoire. Un worktree fraîchement créé sans `.env` échouait donc avant même d'atteindre les assertions fonctionnelles. Le générateur de limites publiques lit par défaut `.env`; un test qui l'appellerait tel quel pourrait dépendre de secrets ou modifier des assets ignorés.

### Sources comparées

| Source | Licence / limites examinées | Idée retenue |
|---|---|---|
| [Documentation Node.js — test runner](https://nodejs.org/api/test.html) et [licence du projet Node.js](https://github.com/nodejs/node/blob/main/LICENSE) | La documentation présente les hooks de fin de test (`after`) et le projet Node.js est sous licence MIT. Source consultée comme comparaison de pratique seulement. Aucun code, hook ou dépendance Node.js n'est repris. | Isoler chaque test et garantir le nettoyage de ses sorties temporaires. La suite Python utilise `TemporaryDirectory` et écrit hors des assets; elle n'ajoute pas de dépendance. |
| `tools/build_public_media_config.py`, `peergos-mediacenter/tests/phase3.test.cjs` | Code interne; aucune licence externe en jeu. Le générateur filtre six clés entières publiques; les deux sorties générées sont ignorées par Git. | Tester le générateur avec `.env.example` et des sorties temporaires; faire vérifier au test P3 la référence HTML attendue sans exiger la sortie de packaging. |

### Priorisation

| Amélioration | I | A | E | S = I×A/E | Décision |
|---|---:|---:|---:|---:|---|
| Rendre P3 et le test du générateur répétables dans un checkout vierge, sans `.env`, artefact ignoré ou changement d'asset | 8 | 9 | 3 | 24 | Retenue |

Approche: conserver l'assertion sur le chemin public attendu dans le HTML, distinguer ce fichier généré des ressources source, et appeler la fonction Python `build` avec `.env.example` et des destinations `TemporaryDirectory`. Les cas couvrent le rendu numérique allowlisté, sa stabilité et le rejet de toute interpolation de valeurs étrangères à la liste blanche. Le nettoyage est lié au cycle de vie du répertoire temporaire; aucune dépendance ni logique de production n'est ajoutée. La génération vers les dossiers d'applications ne reste nécessaire qu'avant la création du paquet lorsque les limites publiques locales changent.

## Cycle 29 — Isoler les tests synthétiques de staging

### Audit interne

Les tests légers de `StagingTests` peuvent passer par des chemins de staging qui
consultent indirectement `load_media_limits()` et donc la configuration locale
par défaut. Le jalon vise à donner à ces tests des limites synthétiques explicites
et à garantir le nettoyage de leurs patchs, sans changer le comportement de
production. La vérification compare les mêmes tests dans un export Git vierge et
sur `main` avec de petits octets synthétiques et `ffprobe` simulé.

### Sources comparées

| Source | Licence / limites examinées | Idée retenue |
|---|---|---|
| [Documentation officielle Python — `unittest.mock.patch`](https://docs.python.org/3/library/unittest.mock.html#patch) et [nettoyage `TestCase.addCleanup`](https://docs.python.org/3/library/unittest.html#unittest.TestCase.addCleanup) | Documentation Python; la distribution CPython est sous [Python Software Foundation License Version 2](https://docs.python.org/3/license.html). Les API sont comparées pour leur comportement; aucun code n'est copié. | Injecter un objet de limites explicite dans le test et enregistrer le retrait du patch avec le mécanisme de nettoyage du cas de test, y compris si une assertion échoue. |
| `tests/phase5/test_ingest_media.py` | Code interne; aucun composant externe ajouté. | Restreindre la validation au groupe `StagingTests` léger et synthétique; les tests de ressources, runner, processus réels et médias restent hors périmètre. |

### Priorisation

| Amélioration | I | A | E | S = I×A/E | Décision |
|---|---:|---:|---:|---:|---|
| Isoler les tests de staging légers de la configuration implicite et comparer leur exécution entre archive Git et `main` | 8 | 10 | 2 | 40 | Retenue |

La note de licence ne constitue pas un audit de toute la distribution Python du
poste; elle identifie la licence de la source officielle consultée. Le jalon
n'ajoute aucune dépendance et ne reprend aucun code Python externe.

## Cycle 30 — Import isolé des tests de plafonds média

### Comparaison et sources

| Source | Licence / limites examinées | Idée retenue |
|---|---|---|
| [Documentation officielle Python — `unittest.mock`](https://docs.python.org/3/library/unittest.mock.html) et [licence Python](https://docs.python.org/3/license.html) | La documentation officielle explique l’isolation avec des remplacements contrôlés; la distribution Python publiée par la PSF est sous Python Software Foundation License Version 2. Aucun code n’est repris. | Instrumenter séparément l’import du module et remplacer les frontières système dans les tests qui en ont besoin. La détection de systemd ne doit être évaluée qu’au début d’un test d’intégration qui peut réellement l’utiliser. |
| `tests/phase5/test_media_resource_caps.py` | Code interne; aucune dépendance ajoutée. | Garder les parseurs, limites mémoire, configurations et chemins de sortie synthétiques utilisables dans un checkout vierge, tout en conservant le skip des tests d’intégration réels. |

### Priorisation

| Amélioration | I | A | E | S = I×A/E | Décision |
|---|---:|---:|---:|---:|---|
| Différer la sonde systemd hors de l’import, protéger l’absence de processus à l’import et valider la liste synthétique depuis un export propre | 8 | 10 | 3 | 26,7 | Retenue |

L’audit cible uniquement l’isolation des tests et leur reproductibilité. Les références servent à comparer les pratiques de remplacement de dépendances; aucun code Python externe, exécutable ou paquet n’est repris ou ajouté.

## Cycle 31 — Tests hermétiques du lanceur Podman

### Audit interne et comparaison

La suite `tests/phase5/test_run_peergos_podman.py` avait été exclue au Cycle 28
par prudence, car elle couvre les ports, Podman et les contrôles cgroup du runner.
L'audit du code de test distingue les appels réels de leurs frontières injectées :
`command_runner` simule Podman, `ss` et `cat`; les résolveurs de ports sont mockés;
les contrôles de resource gate utilisent un `proc_root` temporaire, un sleeper
injecté et `os.sysconf` patché. Les `.env.synthetic` sont créés sous
`TemporaryDirectory`.

| Source | Licence / limites examinées | Idée retenue |
|---|---|---|
| [Documentation officielle Python — `unittest.mock`](https://docs.python.org/3/library/unittest.mock.html) et [licence Python](https://docs.python.org/3/license.html) | La documentation décrit `Mock`, `patch` et les frontières substituables; la distribution Python publiée par la PSF est sous Python Software Foundation License Version 2. Aucun code n'est repris. | Garder les processus, lectures `ss`/Podman et vérifications de ports derrière des dépendances injectées, puis exécuter la suite sous des gardes qui échouent si un vrai processus ou socket est demandé. |
| `tests/phase5/test_run_peergos_podman.py` et `tools/run_peergos_podman.py` | Code interne; aucune dépendance ajoutée. | Comparer les tests hermétiques dans un export Git vierge et le worktree principal; exclure explicitement toute exécution de runtime réel si un chemin n'est pas mocké. |

### Priorisation

| Amélioration | I | A | E | S = I×A/E | Décision |
|---|---:|---:|---:|---:|---|
| Auditer puis exécuter sous gardes la suite synthétique du runner Podman dans un export vierge et sur `main` | 7 | 10 | 3 | 23,3 | Retenue |

Les sources Python servent à comparer les mécanismes de remplacement et de
contrôle des dépendances, sans reprise de code. Aucun Podman, `ss`, systemd,
socket réseau ou cgroup réel n'est nécessaire pour les tests hermétiques.

## Cycle 32 — Budget CPU adaptatif pour upload et conversion

### Audit interne et comparaison

Les valeurs de configuration sont des plafonds, pas une réservation fixe. Le
runner natif échantillonne la capacité idle de l’hôte à au moins cinq secondes
d’intervalle et cible au plus la part configurée, sans dépasser
`MEDIA_FFMPEG_CPU_QUOTA_PERCENT`. Le Cycle 34 resserre cette cible et ce plafond
à 30 % d’un cœur pour FFmpeg natif. Le quota cgroup est réévalué; à cible nulle,
le scope est gelé. Une mesure ou vérification cgroup non disponible doit échouer
fermé. La charge peut évoluer entre deux échantillons.

| Source | Licence / limites examinées | Idée retenue |
|---|---|---|
| [Documentation officielle Peergos — Uploading a file](https://book.peergos.org/dev/upload.html) | Source déjà documentée au Cycle 12 : Peergos décrit des sections chiffrées jusqu’à 5 Mio; la documentation ne mesure pas l’activité CPU du navigateur. Aucun code n’est repris. | Continuer à transférer les sections en série, mais plafonner les blocs de cette application à 1 Mio pour limiter les données et le travail non annulable par requête. |
| Contrôleur de la file Media Center | Code interne; pas de dépendance ajoutée. Les retards de timer donnent un signal indirect d’encombrement de l’event loop, mais ne représentent ni l’usage CPU ni la charge globale de l’hôte. | Traiter `MEDIA_UPLOAD_DUTY_CYCLE_PERCENT` comme plafond par onglet : le diviser par deux après un retard supérieur à 50 ms, jusqu’à 1 %; ajouter 1 point seulement après 30 s cumulées de sommeil effectivement réactif (réveil retardé de 25 ms ou moins), sans dépasser le plafond public de 30 %. |
| `ingest-media.py` et `tools/run_limited_media_process.py` | Code interne; le quota cgroup natif et la temporisation JavaScript sont des contrôles distincts. Aucune dépendance externe n’est ajoutée. | Adapter le quota natif à l’idle échantillonné, le vérifier avant/après les changements et geler le scope si la cible est zéro. Ne pas traiter le quota comme une limite Chrome ou Peergos. |

Le contrôleur navigateur réduit rapidement le duty cycle après un réveil
retardé de plus de 50 ms et ne relève son plafond que d’un point après 30 s de
sommeils cumulés dont le réveil est réellement réactif (retard <=25 ms). Un
retard intermédiaire réinitialise cette durée de récupération. L’adaptation
s’exécute par onglet et n’observe pas les autres onglets ni les processus; les
timers peuvent être affectés par l’ordonnanceur, le throttling d’arrière-plan
et le comportement particulier des navigateurs mobiles. Elle ne mesure pas le
CPU global ou la charge réelle de l’onglet et n’applique aucun quota système;
ce n’est pas une garantie de partage. Le
téléverseur natif intégré de Peergos tourne dans Chrome et n’utilise pas la
file du Media Center, le `.env` ou le cgroup du CLI. Clip Studio FFmpeg WASM
est désormais suspendu fail-closed : ses limites historiques de taille et de
durée ne plafonnent ni son CPU ni la mémoire totale du navigateur. La conception
d’un vrai budget testable est la priorité du Cycle 33 ci-dessous.

### Priorisation

| Amélioration | I | A | E | S = I×A/E | Décision |
|---|---:|---:|---:|---:|---|
| Réduire les pics CPU avec plafonds configurés, adaptation event-loop par onglet et échantillonnage host/cgroup fail-closed | 9 | 10 | 4 | 22,5 | Retenue |

L’impact est élevé après la surcharge observée; l’alignement est élevé car le
budget s’adapte à la ressource disponible tout en gardant la file séquentielle
et la progression visible. L’effort passe à quatre unités, car le réglage exige
deux contrôleurs avec différentes sources de mesure, de l’hystérésis, un
fail-closed cgroup et des régressions synthétiques dédiées. Aucun code externe
ni nouvelle dépendance n’est ajouté.

## Cycle 33 — voie de conversion contrôlable pour Clip Studio

Clip Studio reste suspendu fail-closed depuis le Cycle 32. Ses limites
historiques de 32 Mio en entrée, 64 Mio en sortie et de durée ne plafonnent ni
le CPU ni la mémoire totale du navigateur. Le wrapper FFmpeg WASM exécute le
travail dans un Worker; le document HTML définit `Worker.terminate()` comme un
arrêt du Worker, pas comme une pause coopérative ni un quota. Un arrêt brutal
peut abandonner l’opération sans produire une sortie complète et ne fournit
pas le contrôle CPU/mémoire nécessaire pour la réactiver. La page n’a pas
d’interface permettant de placer ce Worker dans le cgroup du processus natif.

Le choix de sécurité est donc de garder WASM fermé et d’utiliser une
conversion locale native, lancée explicitement par le CLI et placée dans le
cgroup vérifié existant. `ingest-media.py clip` expose les opérations
`cut-mp4`, `remux-mp4`, `audio-mp3` et `audio-aac` sous `run_program`; le
transcodage complet `video` et le staging `stage` restent inchangés. Cette
commande CLI n’est pas un pont entre l’UI web et le système de fichiers local;
son utilisation est manuelle. Les entrées restent intactes, la destination
est explicite et sans écrasement, et les temporaires sont supprimés après
échec/interruption. Le scope natif vérifie les limites mémoire, swap et CPU.
Le serveur
`tools/preview_api.py` n’est qu’un mock de prévisualisation et ne doit pas
recevoir ni convertir les médias utilisateur. Un service web dédié exigerait
une authentification, un quota CPU/RAM/disque vérifié, une gestion de durée de
vie des entrées/sorties et une frontière Peergos correctement sécurisée; ce
service n’est pas introduit par ce cycle.

La latence n’est pas un critère d’acceptation : le traitement peut ralentir ou
attendre aussi longtemps que nécessaire. Pour `clip`, l’attente initiale est
sans échéance et `run_program(timeout=None)` ne tue pas le processus sur une
deadline mur; les sondes mémoire périodiques, le cgroup, les limites de sortie
et le nettoyage sur Ctrl-C restent actifs. Tant que le budget calculé est
positif, le quota natif peut descendre à 1 % d’un cœur; à budget nul, le scope
est gelé et attend un nouvel échantillon positif avant reprise vérifiée. Le
budget s’appuie maintenant sur les compteurs per-CPU des seuls CPU présents
dans l’affinité du processus; si un compteur manque ou si l’affinité change,
le traitement échoue fermé. Ces contrôles CPU et transitions ont été testés
avec des échantillons/systèmes simulés, pas avec un cgroup réel.

| Source de comparaison | Licence / limites examinées | Idée retenue |
|---|---|---|
| [WHATWG HTML — Web Workers, terminaison](https://html.spec.whatwg.org/multipage/workers.html#dom-worker-terminate) | Standard HTML vivant; consulté pour la sémantique de `Worker.terminate()`. Il permet un arrêt immédiat, mais ne spécifie ni pause coopérative de `ffmpeg.exec` ni quota CPU système. Aucune reprise de code ou dépendance. | Un contrôle web qui ne sait qu’arrêter un Worker ne suffit pas à garantir une conversion récupérable à budget nul; le WASM reste suspendu et les opérations Clip se font manuellement avec le CLI natif. |
| `ingest-media.py` et `tools/run_limited_media_process.py` | Code interne; le runner natif vérifie son cgroup et ses plafonds. Ce périmètre ne donne pas au navigateur le droit d’exécuter une commande locale. | Utiliser le CLI local `clip` pour les quatre conversions documentées; conserver une frontière manuelle explicite, sans prétendre à une intégration UI transparente. |
| `tools/preview_api.py` | Mock interne qui sert des fixtures; il n’offre pas une frontière de conversion production ni une authentification pour des médias utilisateur. | Ne pas le détourner. Tout futur service de conversion devra établir ses propres contrôles d’identité, de quota, de stockage temporaire et de nettoyage. |

| Amélioration | I | A | E | S = I×A/E | Décision |
|---|---:|---:|---:|---:|---|
| Offrir les opérations de conversion Clip via un CLI natif réellement plafonné; garder le chemin WASM fermé tant que CPU/RAM navigateur ne peuvent être régulés | 10 | 10 | 6 | 16,7 | Intégrée par le Cycle 33; interface WASM toujours suspendue |

L’impact est critique après les pics de ressources observés et l’alignement est
maximal avec la protection des hôtes et l’intégrité des médias. Les contrôles
synthétiques couvrent les arguments bornés, l’affinité CPU, le freeze/reprise,
l’attente sans échéance et la régulation de duty cycle. Aucun code externe
n’est copié et aucune dépendance n’est ajoutée. L’interface Clip Studio reste
fail-closed et n’appelle pas le CLI; les anciennes validations FFmpeg/WASM ne
réactivent pas le traitement dans le navigateur.

## Cycle 34 — accès UI au traitement média natif

L’audit ne trouve pas de service de conversion de production auquel l’UI ou le
navigateur mobile puisse parler. `docker-compose.yml` ne déclare que Peergos et
Caddy; le `Caddyfile` relaie les requêtes vers Peergos uniquement. Clip Studio
appelle les routes Peergos same-origin avec les credentials du navigateur, mais
le CLI `ingest-media.py clip` ne reçoit ni la session ni les grants de ce
contexte et n’expose aucun endpoint, identifiant de job, état, annulation HTTP
ou flux de résultat. Le navigateur ne peut pas exécuter directement le CLI de
l’hôte.

`tools/preview_api.py` est un simulateur isolé, sans authentification ni
connexion Peergos; CORS à origine exacte filtre certains appels navigateur,
mais ne prouve pas l’identité du demandeur. Sa route `/save` écrit des fixtures,
est plafonnée à 64 Mio et refuse les MKV. Elle n’est pas une base sûre pour un
service de conversion.

Un futur service dédié devrait lier chaque job à une session Peergos validée et
aux grants autorisés, ajouter un jeton CSRF et vérifier l’origine sans prendre
CORS pour de l’authentification, streamer l’entrée et la sortie, borner la file
et le stockage disque, suivre le cgroup par job, permettre l’annulation du scope
même gelé, nettoyer les temporaires après interruption/redémarrage et renvoyer
le résultat au navigateur pour sauvegarde avec le grant de l’utilisateur. Les
octets complets ne doivent pas être conservés dans le heap du service. Le
runner actuel fournit un cgroup et un verrou natif, mais pas de queue HTTP,
d’espace disque agrégé ni de callback d’annulation par job.

Le profil `.env.example` fixe maintenant `MEDIA_FFMPEG_CPU_QUOTA_PERCENT` à
30 et le générateur public borne `MEDIA_UPLOAD_DUTY_CYCLE_PERCENT` à 30, y
compris pour les valeurs héritées du `.env` local. Ce budget d’application ne
modifie pas `PEERGOS_CPU_LIMIT=2.0` du conteneur Peergos dans `.env.example`;
ce sont deux ressources et deux frontières différentes. La file navigateur
reste une approximation de l’event loop par onglet, jamais un quota CPU global.

| Option évaluée | I | A | E | S = I×A/E | Décision |
|---|---:|---:|---:|---:|---|
| Ajouter une conversion UI/mobile via service natif authentifié, streaming, queue, quotas disque/RAM/CPU, annulation et retour Peergos | 10 | 10 | 12 | 8,3 | Bloquée : contrats d’identité/grant, stockage et cycle de job absents; conserver Clip UI fail-closed |

Le blocage est un prérequis de sécurité et d’architecture, pas une limite CORS
à contourner. Aucun service n’est ajouté, aucun accès navigateur ou réseau n’a
été exercé, et l’UI Clip Studio ne peut pas être réactivée dans ce cycle.

## Cycle 35 — identité et stockage durable des jobs média

### Audit de faisabilité

L’audit de configuration porte uniquement sur `.env.example`. Il borne le
conteneur Peergos et le processus FFmpeg local, mais ne configure ni service de
jobs, base d’état, répertoire temporaire, quota disque agrégé, réserve disque,
queue persistante ou durée TTL. Les caps d’entrée/sortie sont par fichier; ils
ne limitent pas l’accumulation de sorties et de temporaires. La queue du Media
Center vit dans le navigateur, et le verrou CLI ne porte ni propriétaire, ni
état de job, ni annulation HTTP.

Le client utilise same-origin `/peergos-api/v0/grants/`, mais ce chemin est
intercepté par le Service Worker et retourne un `grantId/write/...`, pas un
credential signé. Aucun format de session/cookie ou contrôle serveur
d’identité, de propriétaire du grant et de permission d’écriture n’est
documenté. Caddy route le domaine uniquement vers Peergos; un path matcher ou
un appel interne direct ne prouverait pas la même interception. `Origin`, CORS
et CSRF sont des protections utiles contre certaines requêtes, mais ne
remplacent pas une identité ou une autorisation de grant vérifiable.

Sans principal vérifié, des plafonds machine globaux restent possibles, mais
pas une queue par utilisateur, un contrôle d’accès aux résultats, une annulation
propriétaire-liée ou un mapping fiable résultat→grant. La prochaine
implémentation doit d’abord valider l’identité Peergos côté serveur (ou une
délégation courte liée à celle-ci), vérifier les permissions du grant, puis
enregistrer un propriétaire de job; chaque lecture, état, annulation et
résultat devra revérifier ce propriétaire. Le résultat devrait être streamé au
client authentifié afin que Peergos valide l’écriture via le Service Worker;
si un service écrit directement, il doit prouver la même session et les droits
du grant sans conserver de credential réutilisable.

Le contrat de stockage doit également fournir une unique conversion active,
queue bornée avec rejet `busy`, limites par principal après authentification,
répertoire privé par job, streaming avec contre-pression sans buffer complet en
RAM, quota disque par job et global, réserve d’espace libre, cgroup par job,
TTL/nettoyage après terminaison, erreur, annulation et redémarrage, et
annulation idempotente vérifiée même quand le scope est gelé. Aucun endpoint ni
paramètre `.env` fictif n’est ajouté; l’UI demeure fail-closed.

| Source de comparaison | Licence / limites examinées | Idée retenue |
|---|---|---|
| `.env.example`, contrat Peergos same-origin/Service Worker et `tools/preview_api.py` | Configuration et code internes; aucun code ou dépendance externe repris. Le mock de preview ne fournit ni identité, ni autorisation de grant, ni stockage de production. | Ne pas confondre limites par processus/fichier avec quota disque ou file durable; garder l’interface fermée jusqu’à une identité vérifiable et un cycle de job propriétaire-lié. |

| Amélioration évaluée | I | A | E | S = I×A/E | Décision |
|---|---:|---:|---:|---:|---|
| Concevoir puis implémenter un service de conversion avec identité Peergos vérifiée, registre/queue durable, quotas agrégés, TTL, annulation et restitution autorisée | 10 | 10 | 12 | 8,3 | Contrat à construire avant toute persistance ou réactivation UI; aucune nouvelle configuration dans ce cycle documentaire |

L’effort élevé inclut l’authentification, les tests d’isolation par propriétaire,
la gestion transactionnelle des transitions, les quotas physiques et la
récupération après redémarrage. Cette phase apporte le contrat et l’audit
seulement : aucun service, stockage ou test runtime n’est ajouté.

## Cycle 37 — Audit des transactions du sidecar musical

### Audit interne

Les cycles 34–36 ont gardé Clip Studio fermé tant que l’identité Peergos côté
serveur n’est pas vérifiable, borné le traitement natif et corrigé son
annulation. L’objectif de validation Peergos/S3 reste indépendant : le runtime
n’était pas accessible dans le contexte du Cycle 37, donc aucune connexion,
écriture distante ou revue navigateur n’a été tentée.

L’audit backend révèle une course dans `stage_command` pour la musique. Deux
processus peuvent lire le même `metadata.json`, préparer chacun une liste
contenant leur piste, copier deux fichiers de destination différents, puis
remplacer le sidecar chacun à partir de la même ancienne version. Le dernier
remplacement atomique peut supprimer de l’index la piste enregistrée par le
premier processus. Le contrôle actuel qui relit les octets et compare
`current_bytes` avec `previous_sidecar_bytes` empêche le second commit si le
premier remplacement a déjà eu lieu avant cette comparaison; il n’est pas un
compare-and-swap et ne couvre pas l’ordre où les deux processus réussissent la
comparaison avant le premier remplacement.

Les tests de staging couvrent les ajouts séquentiels, les doublons, les
sidecars invalides, le rollback et la compatibilité des entrées legacy. Ils ne
créent pas deux transactions concurrentes et ne couvrent pas la fenêtre
lecture/comparaison/remplacement. Un futur test peut utiliser deux invocations
du CLI, des octets audio synthétiques minuscules et un `TemporaryDirectory`,
avec synchronisation contrôlée pour forcer le chevauchement. Il doit vérifier
que les deux pistes sont conservées et que les sources restent intactes, sans
Peergos, FFmpeg, `.env` ou médias utilisateur. Une sérialisation par verrou
fichier doit être vérifiée entre processus, et la création du fichier audio et
la mise à jour du sidecar doivent garder le rollback actuel en cas d’échec.

L’audit frontend des huit apps ne retient pas de défaut supplémentaire : les
styles de focus visibles et contrôles natifs sont présents; le focus du
Podcaster change de couleur, technique compatible avec la référence WCAG 2.4.7
examinée. L’audit DB/config ne trouve pas d’autre défaut de persistance hors
prérequis Peergos déjà bloqués. L’audit tests confirme que les scénarios
existants sont hermétiques et séquentiels; le schéma metadata est inspecté et
les enregistrements sont contrôlés par des assertions maison, mais il n’est
pas exécuté contre un validateur Draft 2020-12 complet.

### Comparaison et licences

| Source de comparaison | Licence / limites examinées | Idée retenue |
|---|---|---|
| [Peergos/Peergos](https://github.com/Peergos/Peergos) | AGPL-3.0. Le dépôt décrit les fichiers chiffrés côté client en blocs indépendants de 5 MiB, les paramètres du blockstore S3 et signale une limitation MinIO pour les lectures authentifiées et écritures directes. Aucun code repris. | Tester et conserver le trajet Peergos chiffré autorisé par le client; un outil S3 direct ne prouverait ni l’identité/grant, ni le chiffrement côté client. |
| [jellyfin/jellyfin-web](https://github.com/jellyfin/jellyfin-web) | GPL-2.0. Architecture de client média conventionnelle raccordée à un serveur Jellyfin; aucun code, style ou dépendance repris. | Elle ne fournit pas de motif d’intégration qui respecte mieux les grants Custom Apps et la frontière de chiffrement de Peergos. |
| [minio/mc](https://github.com/minio/mc) | AGPL-3.0; dépôt GitHub archivé le 14 juillet 2026. Ses commandes `od` et `pipe` mesurent ou acheminent un flux vers un object store, sans valider le client Peergos, ses grants ou son chiffrement. Aucun binaire ni code repris. | Ne pas ajouter cet outil comme preuve d’acceptation Peergos/S3 ou comme dépendance au projet. |
| WCAG 2.2, technique C15 (référence déjà examinée lors de l’audit frontend) | Recommandation W3C; aucune implémentation externe copiée. | Le focus Podcaster change de couleur et reste identifiable; aucun changement frontend justifié par cet audit. |
| `ingest-metadata.schema.json`, `QA_PHASE5.md` | Contrat interne; le schéma Draft 2020-12 est analysé en JSON et des propriétés sont vérifiées par la suite maison, sans validateur complet. | Le validateur de schéma constitue une lacune de test secondaire, après la perte possible d’une entrée concurrente. |

### Priorisation

Scores sur 10, effort `E` exprimé en points d’effort comparables; `S=(I×A)/E`.

| Amélioration évaluée | I | A | E | S = I×A/E | Décision |
|---|---:|---:|---:|---:|---|
| Sérialiser la transaction multi-processus music sidecar (lecture, validation, copie, remplacement atomique et rollback) et tester le chevauchement avec deux pistes synthétiques | 8 | 9 | 4 | 18 | Priorité suivante : préserver l’intégrité du catalogue multi-piste; aucun code dans le Cycle 37 documentaire |
| Valider le schéma metadata Draft 2020-12 avec un validateur épinglé uniquement pour les développeurs/tests | 6 | 9 | 4 | 13,5 | Candidate secondaire; évaluer l’installation reproductible de la dépendance sans l’inclure à l’exécution produit |
| Ajouter `minio/mc` pour téléverser/mesurer les médias ou adopter Jellyfin Web comme front | 7 | 2 | 4 | 3,5 | Rejeté : `A<5`; ne valide pas les permissions Peergos et s’écarte de l’architecture Custom App |

Le Cycle 38 a intégré cette priorité : sérialisation interprocessus de la
transaction complète d’ajout musical et test déterministe à deux processus.
Le refus d’écrasement, le rollback du fichier copié, la compatibilité avec un
sidecar legacy à piste unique et les plafonds existants sont conservés. La
validation Peergos/S3 et BrowserOS ne sont pas exécutés dans ce jalon; le
blocage du runtime reste séparé. Aucun code, binaire ou dépendance externe
n’est repris.

## Cycle 38 — Sérialisation des transactions du staging musical

L’architecture priorisée au Cycle 37 est intégrée. `stage_command` acquiert
un verrou POSIX par répertoire d’album canonique avant de lire ou valider le
sidecar, et le conserve pendant la déduplication, la copie sans écrasement,
la publication atomique de `metadata.json` et le rollback en cas d’erreur.
L’identité du verrou est dérivée du chemin canonique; son fichier temporaire
est ouvert sans suivre les symlinks lorsque la plateforme le permet, puis
vérifié comme fichier régulier appartenant à l’utilisateur avec un seul lien.
Les systèmes sans `fcntl` échouent sans staging. Les sidecars legacy à piste
unique conservent leur entrée et leur `audioFile` racine pour les lecteurs
historiques.

Le test de concurrence utilise deux processus et de petits fichiers
synthétiques avec synchronisation explicite. Il vérifie que deux pistes
ajoutées au même album restent toutes deux dans le sidecar, que les sources
restent intactes et qu’une destination déjà présente est refusée sans
corrompre le sidecar. Un audit backend n’a pas requis de changement
supplémentaire; l’audit frontend n’a trouvé aucun changement d’interface
nécessaire, le scanner gérant déjà `tracks` et les sidecars legacy.

Validation exécutée sur `main` :

- `python3 -m unittest tests.phase5.test_ingest_media -v` — 49/49 réussis.
- `python3 -m py_compile ingest-media.py tests/phase5/test_ingest_media.py` —
  réussi.
- `git diff --check` — réussi.

Aucune conversion FFmpeg réelle, aucun média utilisateur, `.env`, Peergos,
S3, réseau ou service n’a été utilisé. L’incohérence préexistante entre les
maximums `trackNumber`/`discNumber` du schéma racine (9999/999) et leur
validation runtime racine, qui ne vérifie que le minimum, reste hors de ce
cycle; les valeurs des pistes dans `tracks` sont bornées et les sidecars
produits par l’ajout restent valides.

## Cycle 39 — Bornes cohérentes des numéros racine du sidecar

### Audit interne

`ingest-metadata.schema.json` fixe `trackNumber` à l’intervalle 1–9999 et
`discNumber` à 1–999 aussi bien à la racine (propriétés vers les lignes 65–66)
que dans les objets `tracks` (vers les lignes 37–38). `_validated_metadata`
refuse déjà booléens, non-entiers et valeurs sous le minimum, et contrôle les
maxima par piste; la validation générique des champs racine omet les maxima.
Un sidecar pouvait donc être accepté par le producteur tout en ne respectant
pas le contrat déclaré.

### Décision

Aligner le contrôle runtime des champs racine sur les bornes du schéma, sans
les rendre obligatoires et sans modifier la validation des pistes. Garder les
sidecars legacy valides; les nombres entiers exacts aux bornes sont acceptés,
tandis que booléens, zéro, négatifs, flottants, mauvaises classes et valeurs
au-dessus des maxima sont refusés. Cette correction locale n’exige ni
dépendance ni modification du format JSON.

Le validateur Draft 2020-12 épinglé reste une amélioration distincte pour les
tests/développeurs. Il apporterait une vérification générale du schéma, mais
ne remplace pas les contrôles runtime ciblés et n’est pas requis pour corriger
ce contrat de production. Aucun code externe n’est repris.

### Priorisation

Scores sur 10; `S=(I×A)/E`.

| Amélioration évaluée | I | A | E | S | Décision |
|---|---:|---:|---:|---:|---|
| Aligner les maxima racine des numéros de piste/disque avec le schéma et tester bornes/types ainsi que le refus avant publication | 6 | 9 | 2 | 27 | Priorité retenue : contrat runtime incohérent, correction ciblée sans impact sur les sidecars valides |
| Ajouter un validateur Draft 2020-12 épinglé aux tests et évaluer sa configuration reproductible | 6 | 9 | 4 | 13,5 | Candidat secondaire à évaluer après correction ciblée |

## Cycle 40 — Validation formelle du schéma metadata

### Audit et choix de dépendance

Le dépôt n'avait ni manifeste Python de développement ni validateur Draft
2020-12 exécuté par les tests. `jsonschema` 4.26.0, publiée le 7 janvier
2026, est sous licence MIT, requiert Python 3.10 ou plus et fournit
`Draft202012Validator`. Il est ajouté
uniquement dans `tests/requirements-schema-test.txt`, avec ses quatre
dépendances transitives épinglées. L'installation de tests se fait dans un
environnement virtuel; aucun import du validateur n'est ajouté au CLI de
production. La fermeture épinglée observée est `attrs==26.1.0`,
`jsonschema-specifications==2025.9.1`, `referencing==0.37.0` et
`rpds-py==2026.9.1`, avec `jsonschema==4.26.0`.

Sources officielles : [jsonschema 4.26.0 sur PyPI](https://pypi.org/project/jsonschema/4.26.0/)
(version, licence et compatibilité Python) et la [documentation de validation](https://python-jsonschema.readthedocs.io/en/stable/validate/)
(contrôle du schéma, activateur de formats et dépendances optionnelles).
Le fichier de dépendances verrouille les versions, mais ne verrouille pas les
empreintes des wheels; la résolution reste dépendante des wheels compatibles
avec la plateforme et l'ABI Python.

### Sémantique des formats

Les champs `releaseDate` et `airDate` portent `format: date` et un motif qui
exclut les années `0000` et `9999`. Les tests peuvent activer explicitement
uniquement `FormatChecker(formats=["date"])`; dans la version verrouillée,
ce contrôle rejette les dates civiles impossibles sans extra optionnel.
`format: uri` et `format: date-time` restent des annotations dans cette
configuration : leurs checkers ne sont pas enregistrés sans dépendances de
format optionnelles. L'installation ne prend donc pas les extras `format` ou
`format-nongpl` et ne prétend pas valider ces deux formats. Toute validation
runtime demeure celle, explicite, du code de production.

Depuis la racine du dépôt, l'installation se reproduit dans un environnement
isolé avec `python3 -m venv .venv`, puis
`.venv/bin/python -m pip install -r tests/requirements-schema-test.txt`.

### Priorisation

| Amélioration évaluée | I | A | E | S = (I×A)/E | Décision |
|---|---:|---:|---:|---:|---|
| Ajouter une validation Draft 2020-12 des sorties du pipeline aux tests avec une dépendance verrouillée, isolée du runtime | 6 | 9 | 4 | 13,5 | Retenue : vérifie le contrat complet à faible portée et sans ajouter de dépendance produit |

L'installation reproductible et les sorties générées sont validées dans le
rapport [QA Cycle 40](QA_CYCLE40.md). Les données restent synthétiques; aucun
média utilisateur ni service externe n'est nécessaire.

### Écarts producteurs / schéma constatés

L'audit des chemins de production a démontré plusieurs valeurs que le
validateur runtime pouvait publier mais que le schéma refuse : `seasonNumber`
1000 (maximum 999), `episodeNumber` 10000 (maximum 9999), une langue de
sous-titre `english` (hors motif de code accepté), plus de 32 sous-titres,
`overview` de 20001 caractères (maximum 20000), `volumeNumber` 10000
(maximum 9999), `pageCount` 100001 (maximum 100000) et `credits.text` de
501 caractères (maximum 500).

La correction retenue garde le schéma comme contrat : borner les nombres,
longueurs et listes dans la validation runtime avant publication, et
normaliser les langues de sous-titres vers une forme admise par le schéma
(ou les refuser avec une erreur claire). Une exception cohérente est
documentée pour `volumeNumber` : la règle runtime existante impose déjà une
valeur positive; le minimum du schéma est donc resserré de 0 à 1, sans
modifier les sorties valides déjà produites. Aucune dépendance `jsonschema`
ne sera importée dans `ingest-media.py`; le validateur formel reste un outil
de test. Les cas limites doivent vérifier qu'un sidecar invalide n'est pas
publié et que les sorties valides restent acceptées.

### Suivi distinct — fiabilité du test de surveillance mémoire

Avant le Cycle 41, l'échec du test auxiliaire
`HostMemoryGateTests.test_runtime_headroom_drop_kills_and_confirms_scope_inactive`
dans `tests/phase5/test_media_resource_caps.py` est un problème de séquencement
du harnais, séparé du rapprochement de schéma. Le test ne fournit que deux
échantillons : après le contrôle préliminaire, le second est consommé pendant
l'attente du budget CPU initial, avant la création du processus. Sa valeur,
536870911 octets, est déjà inférieure au besoin de plafond plus réserve de
805306368 octets; le chemin de refus initial s'exécute donc avant le scénario
runtime que l'assertion de message attend. Ce test ne prouve alors ni l'arrêt
d'un processus déjà lancé ni la confirmation d'inactivité du scope.

Le Cycle 41 a fourni un échantillon suffisant pour le précontrôle et
l'attente CPU initiale avant la baisse runtime, puis a isolé le refus
pré-lancement dans un test distinct. Les processus, la scope et le verrou
sont simulés; `ingest-media.py` n'a pas été modifié.

| Amélioration évaluée | I | A | E | S = (I×A)/E | Décision |
|---|---:|---:|---:|---:|---|
| Rendre déterministe le test de chute mémoire pour couvrir séparément le refus initial et l'arrêt runtime | 8 | 9 | 2 | 36 | Réalisé en test-only au Cycle 41; validation et limites dans [QA_CYCLE41.md](QA_CYCLE41.md) |

### Candidat restant — couverture différentielle complète

Ce candidat est repris par le Cycle 43 ci-dessous. L'hypothèse ancienne selon
laquelle `durationMinutes` devait être entière est infirmée : le schéma et le
contrat runtime acceptent un nombre fini non négatif, y compris une fraction.
Le Cycle 43 vérifie les autres limites de chaînes, listes et règles
conditionnelles au niveau du producteur et du consommateur.

| Amélioration évaluée | I | A | E | S = (I×A)/E | Décision |
|---|---:|---:|---:|---:|---|
| Comparer chaque champ facultatif et règle conditionnelle du producteur au schéma, puis couvrir les divergences restantes | 6 | 9 | 5 | 10,8 | Retenue au Cycle 43; résultats détaillés ci-dessous et dans [QA_CYCLE43.md](QA_CYCLE43.md) |

## Cycle 41 — Test déterministe du garde mémoire runtime

Le test de chute mémoire utilisait deux échantillons seulement. Le second
était lu pendant l'attente du budget CPU initial, avant tout spawn, et
déclenchait donc le refus pré-lancement au lieu de tester l'arrêt runtime.
Le backend a confirmé que le garde de production respecte ce chemin de refus;
le défaut concernait le séquencement et le message attendu par le test.

Le changement intégré (`a1510ae`) est limité à
`tests/phase5/test_media_resource_caps.py`. Le test utilise trois valeurs
`[805306368, 805306368, 536870911]`, un faux processus et des mocks de la
commande de scope, du verrou et du processus. Il vérifie qu'après le timeout
simulé, le runtime arrête la scope, la confirme inactive, récolte le lanceur
et ne libère le verrou qu'ensuite. Un test distinct prouve que le précontrôle
refuse le travail sans acquérir de verrou ni démarrer de processus.

Validations intégrées : les deux tests ciblés **2/2**; le module de limites
mémoire filtré **38/38**, sans échec, erreur ni skip; toute la découverte
Phase 5 avec `CgroupIntegrationTests` explicitement exclue : **147 tests,
0 échec, 0 erreur, 2 ignorés**. `py_compile` et `git diff --check` passent.
Les détails et les commandes exécutées figurent dans [QA_CYCLE41.md](QA_CYCLE41.md).
Le jalon reste `IN_PROGRESS` jusqu'au checkpoint de l'orchestrateur.

### Candidat séparé — fermeture du descripteur de verrou média

L'audit du helper `_media_process_lock` a relevé un chemin rare : après
`os.open`, une erreur `OSError` générique de `os.fstat`, `os.fchmod` ou
`fcntl.flock` remonte sans fermer le descripteur. Les branches
`BlockingIOError` et métadonnées invalides le ferment explicitement. Dans un
CLI à durée courte, la sortie du processus ferme le descripteur; des appels
répétés dans un interpréteur long-vivant pourraient les accumuler. Aucun
changement runtime n'a été fait au Cycle 41; le cas mérite une régression
synthétique qui injecte ces erreurs et vérifie la fermeture.

| Amélioration évaluée | I | A | E | S = (I×A)/E | Décision |
|---|---:|---:|---:|---:|---|
| Fermer le descripteur acquis dans chaque échec post-`open` du verrou média, avec régressions pour `fstat`, `fchmod` et `flock` | 3 | 8 | 1 | 24 | Retenue et réalisée au Cycle 42; détails dans [QA_CYCLE42.md](QA_CYCLE42.md) |

## Cycle 42 — Fermeture sûre du descripteur de verrou média

### Audit et correction

`_media_process_lock` ouvrait le fichier de verrou, mais les erreurs génériques
de `fstat`, `fchmod` ou `flock` après `open` pouvaient remonter sans fermer le
descripteur. Le chemin de contention (`BlockingIOError`) et celui des
métadonnées non sûres avaient déjà un traitement spécifique. Le risque
principal est une fuite de descripteur lors d'appels répétés dans un processus
long-vivant; dans le CLI court, la fin du processus ferme le descripteur.

Le commit backend `f920dec` sépare l'échec de `open` des erreurs post-open,
centralise la fermeture des verrous non acquis et marque le fd comme consommé
avant de tenter `close`, afin de ne pas tenter une seconde fermeture si
`close` lui-même échoue. La cause de l'erreur principale est conservée; une
erreur de fermeture secondaire est ajoutée comme note quand l'interpréteur
le permet. `BlockingIOError` garde son message de conflit, les métadonnées
invalides sont fermées avant le refus, et une acquisition réussie conserve le
descripteur jusqu'à la libération normale par l'appelant.

### Validation et limites

Le commit test `d245454` couvre six chemins entièrement synthétiques :
`fstat`/`fchmod`/`flock` génériques, échec de fermeture secondaire,
`BlockingIOError`, métadonnées non sûres, acquisition/libération normale et
erreur d'ouverture avant l'obtention d'un fd. Les appels au système de
fichiers sont mockés; aucun vrai verrou, `systemd-run`, cgroup, FFmpeg ou
service n'est utilisé. Aucun changement UI n'est nécessaire, le verrou est
entièrement géré par le CLI.

Résultats intégrés : tests ciblés **6/6**, module resource caps filtré
**44/44**, et `tests.phase5.test_ingest_media` **59/59**. `py_compile` et
`git diff --check` passent. La QA complète, les commandes et les limites
figurent dans [QA_CYCLE42.md](QA_CYCLE42.md). Le jalon reste `IN_PROGRESS`
jusqu'au checkpoint de l'orchestrateur.

## Cycle 43 — Audit contractuel du sidecar metadata

### Portée et évaluation

L'audit compare trois contrats distincts : ce que le schéma Draft 2020-12
autorise, ce que `_validated_metadata` accepte/canonise et ce que les
producteurs peuvent réellement publier. Les tests de producteur utilisent
des entrées synthétiques et des dépendances externes mockées; ils ne traitent
aucun média utilisateur et ne lancent ni FFmpeg ni service. Le score de
priorisation retenu est **I=6, A=9, E=5, S=(I×A)/E=10,8** : les sidecars sont
la frontière commune entre ingestion et lecteurs, l'alignement sert le
contrat local du projet, et l'audit couvre une surface large de champs.

### Matrice producteur, schéma et runtime

| Champ / règle | Écart prouvé avant correction | Arbitrage du Cycle 43 |
|---|---|---|
| `title`, `originalTitle` (1–300) | Le producteur vidéo manuel et la réponse TMDb mockée pouvaient publier une valeur de 301 caractères alors que le schéma plafonne à 300. | Le runtime vérifie les deux avant publication/transcodage; les sorties trop longues sont refusées. |
| `seriesTitle` (1–300), `artist`, `album`, `author`, `narrator` (≤300), `language` (≤35) | Le staging synthétique de comic pouvait publier `artist`, `author`, `narrator` à 301 caractères et `language` à 36; le staging audiobook pouvait publier `author` à 301. | Les limites du schéma sont réappliquées dans le validateur runtime avant copie/publication. Les champs restent facultatifs hors des conditions de type explicites. |
| `overview` (≤20000), `genres` (≤30, uniques, éléments 1–100), `cast` (≤50, éléments 1–200) | Les producteurs pouvaient dépasser les bornes ou publier genres répétés; les fixtures du Cycle 40 avaient déjà démontré des valeurs hors limites pour overview et cast. | Le runtime applique les longueurs, comptes et unicité correspondants. Les tests producteurs synthétiques couvrent les chemins vidéo/TMDb concernés. |
| `year`, `seasonNumber`, `episodeNumber`, `trackNumber`, `discNumber`, `volumeNumber`, `pageCount`, `schemaVersion`, `source.id` | Les représentations numériques JSON intégralement équivalentes, par exemple `1.0`, peuvent satisfaire le type `integer` Draft 2020-12; `bool`, fraction, non-fini et valeurs hors bornes ne le doivent pas. | Le runtime accepte les valeurs mathématiquement entières, les canonise en `int`, et refuse booléens, fractions, non-finis et dépassements. `durationMinutes` reste un nombre fini non négatif, fractionnaire compris. |
| `rating` (0–10), `durationMinutes` (≥0), `year` (1800–2200) | La durée fractionnaire du schéma était rejetée par le runtime; les trois propriétés peuvent être absentes/nullables selon le schéma. | La durée est un nombre fini fractionnaire ou entier; le rating reste entre 0 et 10 et les booléens sont refusés; l'année est un entier dans ses bornes. Les propriétés `null` admises sont retirées des sidecars canonisés. |
| `releaseDate`, `airDate`, `source.retrievedAt` | `format` JSON Schema peut être une annotation; un simple contrôle lexical ne prouve pas une date calendrier ni un horodatage exploitable. | Le schéma borne les dates selon le type (date de sortie pour film, date de diffusion pour TV); le runtime parse les dates ISO calendaires et le timestamp de provenance. En tests, seul `format: date` est explicitement activé avec `FormatChecker`; `date-time` demeure une annotation du validateur choisi. |
| `source.provider`, `id`, `mediaType`, `url` | Le validateur acceptait une chaîne `source.id` vide; une URL générique pouvait aussi passer un contrôle trop faible. Les producteurs courants utilisent surtout les identifiants TMDb numériques. | L'id chaîne doit être non vide; les énumérations restent bornées aux valeurs du schéma. Les URLs runtime doivent être HTTPS, sans identifiants, espaces, antislash ou caractère Cc, avec hôte et port valides, et ≤2048 caractères. Le schéma porte `^https://`; `format: uri` reste annotationnel dans la configuration de test. |
| `credits.text` / `credits.url` | La longueur 501 avait été reproduite comme valeur publiée hors du maximum schéma de 500; les objets sans texte n'ont pas de contrat utile au lecteur. | `text` est requis et plafonné à 500; l'URL suit la même politique HTTPS. Le contenu vide de `text` reste permis par le contrat. |
| `videoFile`, `audioFile`, `comicFile`, couvertures, sous-titres, `tracks[].audioFile` | Les propriétés de chemin pouvaient contenir chemins absolus, séparateurs dangereux, contrôles ou composants de traversée. Les sous-titres ne doivent pas dépasser 32 et leur langue suit le motif prévu. | Toutes les références passent la validation de chemin relatif sûre, ≤255 caractères, sans C0/C1, antislash, composant vide ni `..`; les chemins imbriqués sûrs et composantes `.` restent admis. Le producteur vidéo limite les sous-titres à 32 et valide leur code langue. |
| `type=episode`, `type=series`, fichiers conditionnels | Le schéma ne rendait pas obligatoires contexte de série/saison/épisode; le runtime rejetait les épisodes incomplets. Le runtime acceptait des références fichier sur `series`, bien que le schéma les interdise. Le CLI vidéo refusait auparavant saison/épisode 0, pourtant utiles pour les spéciaux. | Le schéma exige pour `episode` `videoFile`, `seriesTitle`, `seasonNumber` et `episodeNumber`; `series` interdit `videoFile` et `audioFile`. Le backend accepte désormais E00 et garde les bornes 0–999 / 0–9999. |
| `type=music`, `tracks`, `audioFile` racine, `trackNumber`, `discNumber` | Une piste imbriquée avec un chemin relatif sûr était auparavant rejetée par le runtime; le schéma ne peut exprimer l'identité de chemins après normalisation Unicode/casse ni l'ordre de compatibilité historique. | Les pistes imbriquées sûres sont acceptées. L'écrivain conserve intentionnellement l'unicité après NFC/casefold et exige que `audioFile` racine référence la première piste pour les lecteurs legacy; ce sont des invariants inter-éléments documentés par le schéma, au-delà de `uniqueItems`. Les titres de piste doivent contenir un caractère non blanc et excluent C0/C1. |
| `type=audiobook`, `chapters` | `chapters: []` était schéma-valide mais rejeté par runtime; un ordre temporel valide ne se décrit pas par les seules contraintes JSON Schema. | Le schéma exige 1–100 chapitres, des titres sans caractères C0/C1 et `startSeconds` non négatif. Le runtime exige en outre des débuts strictement croissants et des nombres finis. Les titres de chapitre peuvent être composés d'espaces, comme le permet le validateur runtime; les contrôles C0/C1 restent interdits. |
| `isbn` | Le staging pouvait valider une forme avec espaces/tirets puis la publier telle quelle, ce qui contredisait le schéma compact. | Le runtime accepte les séparateurs à l'entrée, vérifie le ISBN compact à 10 ou 13 caractères et publie la forme ASCII compacte; le schéma décrit cette sortie canonique. |
| Valeurs `null` et champs peu ou pas consommés | Le schéma autorise `null` pour `year`, `rating` et `durationMinutes`; le runtime retire les champs facultatifs nuls. Plusieurs références sont déclarées sans consommateur actif. | Le retrait de `null` est une canonicalisation de sortie. `coverFile`, `posterFile`, `backdropFile`, `originalTitle`, `source` et `credits` ne pilotent pas actuellement le scanner; `comicFile` est produit mais le Comic Reader parcourt les archives directement. Aucun contrat n'est supprimé dans ce cycle. |

Les champs requis et conditionnels restent limités au type concerné : les
films et épisodes portent une vidéo, les épisodes ajoutent leur contexte TV,
la musique et les audiobooks portent un fichier audio, les comics un fichier
BD, et les séries sont des entrées de catalogue sans fichier média direct.
Les sous-titres sont actuellement produits avec les vidéos mais la structure
du sidecar reste générique. Le scanner du Media Center consomme principalement
les champs de catalogue, dates, genre, distributions, piste et sous-titres;
le Podcaster consomme titre, auteur, album et chapitres; le Comic Reader lit
les archives sans s'appuyer sur les champs metadata BD. Ces distinctions
décrivent les chemins courants, pas une suppression des propriétés optionnelles.

### Corrections de contrat et validation

Le changement schema du Cycle 43 aligne les conditions d'épisode, les crédits,
les chapitres, les contrôles de titres, les URLs HTTPS et la représentation
compacte ISBN. Le backend applique les limites de longueurs/listes/chemins,
canonise les entiers intégralement représentés et les ISBN, accepte les durées
fractionnaires finies, accepte les épisodes E00 et valide la vidéo avant les
opérations de transcodage. Le module de validation Draft 2020-12 reste
exclusivement dev/test; aucune dépendance n'est ajoutée à `ingest-media.py`.

Le module ingestion intégré sur `main` a réussi **69/69 tests**, le groupe
Cycle 43 + `SchemaTests` **14/14**, `py_compile`, `pip check` et
`git diff --check d357d85..HEAD` passent après mise à jour de deux assertions
Cycle 39 devenues obsolètes pour la canonicalisation des nombres entiers. Le
rapport [QA_CYCLE43.md](QA_CYCLE43.md) donne les commandes exactes et les
limites de portée. Les autres modules Phase 5 n'ont pas été exécutés dans ce
cycle. Le checkpoint Cycle 43 est `DONE` (commit `c24aebd`).

## Cycle 44 — Horodatages de provenance conformes au profil RFC 3339

### Audit et choix

Le validateur utilisait `datetime.fromisoformat` après remplacement de `Z`,
sans vérifier `tzinfo`. La valeur locale naïve
`2026-12-13T04:00:00` était donc acceptée et ressemblait à une provenance
horodatée sans désigner un instant non ambigu. Le producteur TMDb utilise
`datetime.now(timezone.utc).isoformat()`, qui sérialise un offset explicite
`+00:00`.

Le contrat adopté est le **profil RFC 3339 du projet** : date complète, `T` ou
`t`, heure jusqu'aux secondes, fraction optionnelle, puis `Z`/`z` ou un offset
numérique `±HH:MM`. Les heures sont bornées à 00–23 et les minutes/secondes à
00–59; les offsets sont bornés à 00–23:00–59. Le runtime vérifie ensuite la
date calendrier réelle avec la bibliothèque standard. `-00:00` reste accepté
et conservé tel quel : RFC 9557 §2.2 lui donne, comme à `Z`, le sens d'une
heure UTC connue avec un offset local inconnu, tandis que `+00:00` préfère UTC
comme référence. Les producteurs continuent à émettre la forme canonique
`+00:00`.

La fixture `1990-12-31T23:59:60Z` représente une leap-second valide dans RFC
3339 §5.8, mais `datetime.fromisoformat` lève `ValueError`; une seconde fixture
`2016-12-31T23:59:60Z` confirme la même limite. Le profil du projet exclut
donc intentionnellement les secondes `60`. Le producteur Python utilisé ici
ne génère pas de leap-second. L'année `0000` est également rejetée : la
bibliothèque standard ne représente que les années civiles 1 à 9999, ce qui
est vérifié par fixture et encodé dans le pattern. Les `T/t` et `Z/z`
minuscules restent admis, conformément à la note de RFC 3339 §5.6. La table
NIST confirme que la fixture 2016 correspond à une seconde réellement insérée.

### Benchmark du validateur

| Option | Licence, poids et maintenance | Arbitrage |
|---|---|---|
| `rfc3339-validator` 0.1.4, checker optionnel de jsonschema | MIT; wheel pure Python de 3,5 kB et dépendance transitive `six`; publiée le 12 mai 2021, état PyPI « Pre-Alpha », un mainteneur et fichiers sans provenance/Trusted Publishing. Son validateur restreint `T`/`Z` aux majuscules et rejette lui aussi les leap-seconds. | Non retenu : ajoute deux entrées au lock test-only pour un périmètre que le validateur stdlib peut couvrir sans dépendance, tout en étant plus strict que le profil RFC sur la casse. |
| Pattern borné au schéma + `datetime.fromisoformat` après contrôle de grammaire | Aucune dépendance ou mise à jour de lock; le parser standard vérifie les dates/calendriers et offsets impossibles après le contrôle lexical. Le modèle `datetime` exclut les leap-seconds; cette limite est testée et documentée. | Retenu; le runtime garde son seul recours à la bibliothèque standard et le schéma exige un offset même quand `format` reste annotationnel. Les tests appellent le validateur runtime et vérifient séparément le pattern sans prétendre qu'un checker Draft standard valide le calendrier. |

Les sources primaires sont [RFC 3339 §§5.6–5.8](https://datatracker.ietf.org/doc/html/rfc3339), [RFC 9557 §2.2](https://www.rfc-editor.org/rfc/rfc9557.html#section-2.2), [la table NIST des leap-seconds](https://www.nist.gov/pml/time-and-frequency-division/time-services/leap-second-and-ut1-utc-information), [la documentation jsonschema 4.26.0 sur les formats](https://python-jsonschema.readthedocs.io/en/stable/validate/#validating-formats), [la fiche PyPI du paquet 0.1.4](https://pypi.org/project/rfc3339-validator/0.1.4/), son [metadata PyPI](https://pypi.org/pypi/rfc3339-validator/0.1.4/json), son [implémentation](https://github.com/naimetti/rfc3339-validator/blob/master/rfc3339_validator.py) et son [setup.py](https://github.com/naimetti/rfc3339-validator/blob/master/setup.py). jsonschema précise que `format` est annotationnel par défaut et que son checker `date-time` nécessite `rfc3339-validator`; en l'absence de dépendance, un `FormatChecker` ne valide pas ce format, tandis que le constructeur avec la liste explicite `['date-time']` échoue dans le lock actuel. Les métadonnées PyPI confirment MIT, `six`, un seul propriétaire, l'état pré-alpha, la date de version, la taille et l'absence de provenance. Aucune dépendance de validation runtime ou test-only n'est ajoutée.

Le score du jalon est **I=5, A=9, E=3, S=(I×A)/E=15**. L'ambiguïté horaire affecte la provenance et le lecteur peut traiter ces horodatages comme des instants; l'alignement renforce le contrat metadata sans alourdir le CLI.

### Validation

Les tests synthétiques couvrent les cas valides/refusés et un horodatage
produit par TMDb mocké. Sur `main`, les tests ciblés timestamp + schema ont
réussi **9/9**, et le module ingestion Phase 5 **74/74** après rerun isolé.
Le run parallèle initial a eu 1 échec et 1 erreur par contention du verrou
global (sans `systemd-run`). `py_compile`,
`pip check` et `git diff --check 32eb243..HEAD` après intégration du
code/schema/tests passent; `git diff --check` a aussi réussi après intégration
des rapports. Les commandes exactes et limites figurent dans
[QA_CYCLE44.md](QA_CYCLE44.md). Le checkpoint du cycle est `DONE` dans
`ROADMAP.md` au commit `1e54eb1`.

## Cycle 45 — Isolation des tests concurrents de `run_program`

### Audit et choix

Le run parallèle du Cycle 44 a révélé une contamination entre tests : des
invocations indépendantes empruntent le même verrou interprocessus global
`/tmp/guuu-ffmpeg-<uid>.lock`. L'une d'elles peut obtenir `BlockingIOError`
avant le lancement de `systemd-run`; le rerun séquentiel du module ingestion
est ensuite passé 74/74. Le verrou de production protège les exécutions
réellement concurrentes et reste inchangé dans ce jalon. Le défaut visé est
l'isolement du harnais de test et l'appel involontaire à une frontière système
depuis un test unitaire.

L'approche retenue est d'injecter/remplacer les frontières processus et scope
dans les tests synthétiques, et de diriger les tests qui couvrent réellement
`flock` vers des répertoires temporaires privés. Une régression multiprocessus
doit distinguer les deux comportements : même répertoire privé, contention
attendue; répertoires privés distincts, acquisitions simultanées sans
contamination. Les répertoires temporaires sont créés par
`tempfile.TemporaryDirectory`; les frontières remplaçables sont isolées avec
`unittest.mock`. Ces API de la bibliothèque standard n'ajoutent aucune
dépendance ou charge à l'exécution produit.

| Source de comparaison | Licence / maintenance | Décision |
|---|---|---|
| [Documentation Python — `unittest.mock`](https://docs.python.org/3/library/unittest.mock.html) | Bibliothèque standard Python; documentation officielle, aucun paquet supplémentaire. | Remplacer les frontières `Popen`, commande systemd et gestion du scope dans les tests qui ne cherchent pas à vérifier un lancement système réel. |
| [Documentation Python — `tempfile.TemporaryDirectory`](https://docs.python.org/3/library/tempfile.html#tempfile.TemporaryDirectory) | Bibliothèque standard Python; création/nettoyage du dossier temporaire géré par contexte. | Donner à chaque scénario de verrou un chemin privé, tout en conservant séparément un test déterministe de contention `flock`. |

Le score du jalon est **I=7, A=9, E=2, S=(I×A)/E=31,5**. Il traite une
source d'échec intermittent qui bloque la suite parallèle et protège les
tests de toute action système accidentelle, sans modifier le garde de
ressources ou le verrou global de production.

### Validation

Après intégration du code tests `619d026` (merge sur `main` `c402f6d`), les
tests ciblés passent **4/4**; le module ingestion passe **76/76** en exécution
isolée. Deux instances parallèles indépendantes de ce module ont aussi réussi
**76/76 chacune**, sans collision de verrou. `py_compile`, `pip check` dans le
venv verrouillé du Cycle 40 et `git diff --check 1192e31..HEAD` passent. Un
setup initial avec le Python système a échoué car `jsonschema` n'y était pas
installé; les validations finales ont été exécutées dans le venv
`.venv-cycle43-audit`, construit selon le lock dev/test. Les commandes exactes
figurent dans [QA_CYCLE45.md](QA_CYCLE45.md). Le checkpoint Cycle45 reste
`DONE` dans `ROADMAP.md`, checkpoint commité sous `c90fb41`.

## Cycle 46 — Point d’entrée reproductible pour la suite d’ingestion

### Audit et choix

Cycle45 a confirmé que la suite d’ingestion passe avec le venv du lock JSON
Schema, alors que le Python système peut échouer au setup en l’absence de
`jsonschema`. `QA_PHASE5.md` conservait une commande `python3 -m unittest
discover -s tests/phase5 -v` et un compte historique de 26 tests; cette
commande n’installe pas le validateur et lance également des modules Phase 5
hors du périmètre hermétique d’ingestion.

Le choix est un point d’entrée CLI unique qui trouve la racine depuis son
chemin, construit un venv temporaire isolé, installe uniquement le lock
dev/test existant, exécute uniquement `tests.phase5.test_ingest_media` et
supprime l’environnement même après erreur. L’interpréteur est appelé par
son chemin complet, sans activation shell. Le téléchargement pip peut
nécessiter le réseau vers l’index de paquets; il ne sert qu’au bootstrap des
dépendances test verrouillées. Aucun paquet ni import de test n’est ajouté au
CLI produit.

| Source de comparaison | Licence / maintenance | Décision |
|---|---|---|
| [Documentation officielle Python — `venv`](https://docs.python.org/3/library/venv.html) | Bibliothèque standard Python; les environnements sont isolés par défaut des paquets de base, utilisent leur propre interpréteur et sont conçus comme des environnements jetables. L’activation est facultative si l’interpréteur du venv est invoqué directement. | Créer un environnement temporaire par commande puis le supprimer après le résultat; utiliser explicitement son Python pour pip et unittest, sans activation ni réutilisation d’un environnement utilisateur. |
| Lock dev/test local `tests/requirements-schema-test.txt` (Cycle 40) | Versions directes et transitives épinglées; déjà utilisé pour les validations du JSON Schema. Ce lock est réservé au test et n’est pas une dépendance d’exécution du CLI. | Installer ce seul fichier de lock dans le venv jetable; aucune nouvelle dépendance n’est proposée. |

Le score est **I=6, A=9, E=2, S=(I×A)/E=27**. Le runner élimine une
friction reproductible du test d’ingestion et évite les erreurs dues aux
paquets disponibles accidentellement dans l’interpréteur appelant. Le scope
est explicitement limité à `tests.phase5.test_ingest_media`; les autres suites
Phase 5 ne sont pas déclarées validées par cette commande.

### Validation

Sur `main` au commit `24da7be`, le test des régressions du runner passe **7/7**.
L'exécution du point d'entrée par chemin absolu depuis un répertoire externe,
sur une archive Git propre de ce commit, a installé le lock et passé les
**76/76** tests d'ingestion avec un code retour 0. Les roues et métadonnées
disponibles ont utilisé le cache pip; l'accès éventuel à l'index n'a pas été
mesuré. Elle a installé cinq
distributions : `attrs==26.1.0`, `jsonschema==4.26.0`,
`jsonschema-specifications==2025.9.1`, `referencing==0.37.0` et
`rpds-py==2026.9.1`. Les tests confirment la propagation des codes de retour
et le nettoyage du venv temporaire après succès et échec. Aucun dossier
`guuu-phase5-ingestion-*` n'est resté après l'exécution propre. Le `py_compile`
des quatre fichiers Python et `git diff --check 07e6aab..HEAD` passent. Les
commandes exactes figurent dans [`QA_PHASE5.md`](QA_PHASE5.md). Le checkpoint
Cycle46 est `DONE` dans `ROADMAP.md`, checkpoint commité sous `71e8ff4`.

## Cycle 47 — Actualisation des preuves fonctionnelles

### Audit et choix

`FUNCTIONAL_STATUS.md` conserve dans son résumé des nombres plus anciens que
les rapports intégrés. Cela rend difficile de retrouver quelle exécution et
quel périmètre justifient chaque compte. La correction consiste à relier chaque
affirmation à son rapport source, son cycle et sa suite précise, sans addition
ni présentation comme une exécution commune.

Le principe de vérifiabilité et de simplicité de `CULTURE.md` favorise une
synthèse courte avec des preuves datées par leur rapport, plutôt qu'un nouveau
résumé de résultats sans provenance. `QA_CYCLE28.md` fournit les résultats P3
**34/34** et P4 **112/112** sur l'export `480cf132f2f583f6c07e77a0fd81795d5f078b50`
et sur `main` au même code. `QA_PHASE5.md` fournit séparément le résultat
**76/76** de `tests.phase5.test_ingest_media` depuis une archive propre via le
runner du Cycle 46, et **7/7** pour ses tests de régression. Ces comptes ont
des suites, commits et exécutions distincts; ils ne doivent pas être sommés.
Le compte d'ingestion n'est pas le total de Phase 5, dont les modules de
ressources, configuration, Peergos/Podman et preview ont leurs propres
périmètres et rapports. Les tests automatisés ne démontrent ni session
Peergos authentifiée ni possession d'un grant réel.

| Source de preuve | Périmètre | Usage retenu |
|---|---|---|
| `CULTURE.md` (principes de vérifiabilité et de simplicité) | Référence interne au projet; aucun paquet externe | Garder seulement les comptes vérifiables et leurs limites, sans agréger des exécutions séparées. |
| [`QA_CYCLE28.md`](QA_CYCLE28.md) | P3 **34/34** et P4 **112/112**, chacune documentée sur un export propre et sur `main` au même code | Citer ces résultats comme preuves distinctes du Cycle 28, pas comme une suite combinée. |
| [`QA_PHASE5.md`](QA_PHASE5.md) | Cycle 46 : suite d'ingestion **76/76** via runner depuis une archive propre; tests du runner **7/7** | Présenter le module ingestion à part, sans le qualifier de totalité Phase 5. |

Le score est **I=5, A=10, E=1, S=(I×A)/E=50**. Cette actualisation
améliore la traçabilité et la précision des preuves sans changement produit,
dépendance ou nouvelle validation runtime.

## Cycle 48 — Récupération sûre de la file média après rechargement

### Audit, comparaison et choix

Avant ce cycle, `upload-queue.js` conservait les objets `File`, les offsets et
les entrées uniquement en mémoire. Un rechargement effaçait donc l'inventaire
et ne permettait pas de savoir si une requête PUT/PATCH interrompue avait été
confirmée. Le choix est un manifeste de métadonnées limité à l'onglet : les
octets média et les handles de fichiers ne sont jamais persistés; la personne
doit réautoriser la destination et sélectionner à nouveau le dossier source.
Le chargement du manifeste ne déclenche aucune requête de récupération ni
écriture Peergos (les appels habituels d'initialisation/actualisation des
grants restent inchangés). Les données corrompues, sources ambiguës et erreurs
de stockage sont traitées fail-closed. Le parcours de validation a toutefois
révélé une lacune distincte dans la persistance de l'empreinte de destination,
décrite ci-dessous; la sûreté après plusieurs reloads n'est donc pas encore
établie.

| Source de comparaison | Licence / contrat | Décision |
|---|---|---|
| [MDN — `sessionStorage`](https://developer.mozilla.org/en-US/docs/Web/API/Window/sessionStorage) | Documentation MDN; stockage isolé à la page d'onglet, conservé au rechargement/restauration et supprimé à la fermeture de l'onglet. | Persister seulement les métadonnées de la file pour le même onglet; annoncer qu'une fermeture de l'onglet termine la possibilité de reprise. |
| [MDN — `FileSystemFileHandle`](https://developer.mozilla.org/en-US/docs/Web/API/FileSystemFileHandle) | Documentation MDN sur les permissions; l'accès à un handle peut nécessiter un nouveau consentement après rechargement. | Ne pas persister de handles en supposant qu'ils restent autorisés; exiger une sélection explicite et comparer les chemins relatifs, tailles, dates de modification et types disponibles. |
| [Documentation officielle Peergos — Custom Apps](https://book.peergos.org/features/apps.html) | Contrat d'API Peergos; PUT crée/remplace, PATCH ajoute par plage, les chemins intermédiaires manquants sont créés. | Avant toute reprise, vérifier le probe Range et lister les parents de façon fraîche. Un parent listé avec segment absent autorise le chemin imbriqué selon le contrat; un ancêtre annoncé mais illisible, ou un ancêtre fichier, est ambigu et bloque l'écriture. |
| [RFC 9559 §27.18.1](https://www.rfc-editor.org/rfc/rfc9559.html#section-27.18.1), [IANA Media Types](https://www.iana.org/assignments/media-types) | Enregistrement du type MIME moderne `video/matroska`; l'alias historique `video/x-matroska` est conservé. | Accepter `.mkv` avec le type moderne observé dans le navigateur, garder les alias connus; le fallback `application/octet-stream` demeure inchangé. Aucun code externe n'est repris. |

La solution borne le manifeste à **1 000 entrées et 2 Mio**. Le stockage est
versionné et publié par un pointeur de génération; les progrès sont écrits par
élément afin que chaque bloc ne resérialise pas toute la file. Le grant brut
n'est pas enregistré; seule une empreinte est conservée. L'état `lastAttempt`
requiert un probe avant un nouvel envoi même si l'offset est nul : un crash
après un premier PUT peut laisser une ressource distante sans progrès local.
Les états terminaux `done`, `duplicate` et `rejected` n'empêchent pas les
autres éléments de la file de démarrer. Aucune reprise après fermeture de
l'onglet n'est promise.

Le contrôle BrowserOS a détecté qu'un checkpoint après restauration pouvait
perdre l'empreinte attendue d'une file simplement `queued` (offset nul, sans
`lastAttempt`). Le correctif intégré conserve désormais cette empreinte
jusqu'à la revalidation du grant; il ne change pas l'autorisation, refuse une
empreinte différente et garde le démarrage bloqué avant revalidation. Deux
régressions couvrent la file sans tentative et la tentative PUT incertaine,
avec second restore, refus du grant différent et aucune requête réseau.

Le score est **I=8, A=10, E=6, S=(I×A)/E=13,3**. Le gain est la récupération
de l'inventaire après rechargement, tout en gardant source et destination sous
confirmation explicite; l'effort couvre stockage atomique borné, reprise
Range, chemins imbriqués et états UI.

### Mesure du coût d'écriture

Dans BrowserOS Neo, le vrai `saveItem` a été mesuré sur des fixtures de
métadonnées synthétiques, dans l'onglet local du Media Center. Après cinq
échauffements, 30 écritures par taille ont été mesurées avec `performance.now`;
les valeurs inférieures à la résolution de l'horloge s'affichent comme 0 ms.

| File synthétique | Octets de stockage | p50 | p95 | Maximum |
|---:|---:|---:|---:|---:|
| 100 éléments | 47 290 | < résolution (0 ms) | 0,2 ms | 0,2 ms |
| 1 000 éléments | 466 484 | < résolution (0 ms) | 0,1 ms | 0,7 ms |

Le contrôle historique `save()` complet pour 1 000 éléments/502 Ko mesurait
p50/p95/max **4,9/8,3/10,9 ms**; près du plafond, à 1,76 Mo,
**13,5/14,6/19,3 ms**. Ces mesures concernent uniquement la sérialisation de
métadonnées dans un navigateur local : elles ne garantissent pas la réactivité
sur chaque appareil et ne mesurent aucun transfert réseau ou média.

### Validation

Après le correctif d'empreinte, la suite ciblée file+récupération passe
**52/52** (35 tests de premier niveau, sous-tests compris). `node --check` sur
`upload-queue.js`, `app.js`, `upload-session-store.js` et le test de
récupération passent; `git diff --check 81390aa..HEAD` passe également. Après
le dernier merge, store, navigation et Media Center P3 passent respectivement
**11/11**, **4/4** et **43/43**. Les commandes exactes, commits intégrés et
limites sont consignés dans [`QA_CYCLE48.md`](QA_CYCLE48.md).

La revue BrowserOS utilise un seul onglet sur le preview statique local
`http://127.0.0.1:18890/assets/index.html`. Le scénario synthétique
`video/matroska`, offset 0 avec `lastAttempt`, a été rechargé : la ligne reste
à vérifier; après resélection exacte, la source est associée sans avertissement
de stockage, tandis que Démarrer et Vérifier/Réessayer restent désactivés sans
grant. Après un second reload, la source est de nouveau détachée et l'empreinte
ainsi que la tentative restent enregistrées. Aucun appel de récupération
GET/Range/PUT/PATCH n'a été observé. Pour sélectionner un seul fichier, le
contrôle `webkitdirectory` a été retiré temporairement du DOM; le picker de
dossier/racine et l'API Peergos authentifiée n'ont pas été validés. Un fichier
de taille différente reste bloqué. Ces vérifications n'ont créé ni grant ni
transfert réel.

## Cycle 49 — Actualisation des preuves fonctionnelles

### Audit et choix

`FUNCTIONAL_STATUS.md` combinait des preuves de cycles différents et sa ligne
Media Center indiquait encore que la reprise après rechargement n'était pas
garantie. Le Cycle 49 remet à jour la synthèse sans sommer des comptes issus
d'exécutions distinctes, relie chaque preuve au rapport source et décrit le
contrat de reprise ajouté au Cycle 48. Les observations BrowserOS de preview
locale et de `guuu.fr` restent séparées : la première utilise un environnement
statique et des données synthétiques, la seconde n'a montré que la connexion
Peergos non authentifiée.

| Source de comparaison | Principe retenu |
|---|---|
| [`CULTURE.md`](CULTURE.md) | Traçabilité, simplicité, preuves explicites et description honnête des limites réelles. Aucun paquet, licence ou code externe n'est ajouté. |
| [`QA_CYCLE28.md`](QA_CYCLE28.md) | P3 **34/34** et P4 **112/112** demeurent liés à leurs suites et exécutions distinctes. |
| [`QA_PHASE5.md`](QA_PHASE5.md) | Ingestion **76/76** et runner **7/7** restent des résultats distincts du Cycle 46; ce n'est pas toute la Phase 5. |
| [`QA_CYCLE48.md`](QA_CYCLE48.md) | Preuves du Cycle 48 : P3 **43/43**, upload/récupération **52/52**, store **11/11**, navigation upload **4/4**, plus les limites BrowserOS/runtime. |

Le score est **I=6, A=10, E=1, S=(I×A)/E=60**. La mise à jour facilite la
lecture et la traçabilité du statut fonctionnel sans changement produit,
dépendance, ou prétention de runtime authentifié.

## Cycle 50 — Sérialisation des sauvegardes de progression Podcaster

### Audit et choix

Le Podcaster appelle `saveState()` pour les mises à jour périodiques de position,
`pause`, `ended` et les actions sur les signets. Chaque appel envoyait
immédiatement un PUT complet de `audiobooks-state.json`; plusieurs snapshots
pouvaient donc être en vol et le serveur pouvait recevoir ou terminer un ancien
état après un état plus récent. La correction sérialise les requêtes et borne
l’attente à une seule chaîne JSON : pendant un PUT, les appels suivants
remplacent l’unique snapshot en attente par l’état complet le plus récent.
Après la réponse, ce snapshot est envoyé. Les erreurs de sauvegarde continuent
d’afficher le message existant.

| Source interne | Principe observé | Décision |
|---|---|---|
| `peergos-podcaster/assets/js/app.js` avant Cycle 50 | Chaque appel lançait directement un PUT du document complet; pause, minuterie et signets pouvaient se chevaucher. | Garder les champs de progression et signets dans le même document, mais n’autoriser qu’un PUT actif et coalescer les appels en attente vers le snapshot le plus récent. |
| `peergos-comic-reader/assets/js/progress-store.js` | File de promesses sérialise les lectures/fusions/écritures de la progression. Ce code est interne au dépôt. | Réutiliser le principe de sérialisation adapté au Podcaster; aucune dépendance ou code tiers ajouté. |
| Régression différée de `peergos-phase4-tests/phase4.test.cjs` | Trois événements pause aux positions 11, 22 et 33 révélaient initialement trois PUT actifs. | Maintenir le premier snapshot déjà en vol, fusionner les mises à jour suivantes vers un seul envoi final de position 33, avec au plus une requête active. |

Le score est **I=7, A=9, E=2, S=(I×A)/E=31,5**. La progression et les signets sont essentiels à un lecteur de livres audio; la correction garde le format du document et évite la perte d’un état récent quand les événements se chevauchent.

### Validation et limites

Sur `main` au Cycle 50, la commande exacte
`node --test peergos-phase4-tests/*.test.cjs` exécute les 9 fichiers :
**149/149 PASS**, zéro échec et zéro skip. Le fichier `phase4.test.cjs` passe
**50/50** et ces tests sont inclus dans les 149; les quatre tests Podcaster
sont inclus dans ces comptes. Les résultats ciblés Cycle 48 — P3 **43/43**,
upload/récupération **52/52**, store **11/11** et navigation **4/4** — restent
des preuves séparées, non sommées avec le rerun agrégé. `node --check` sur
l’application et le test, ainsi que `git diff --check`, passent. Le test différé
vérifie qu’un seul PUT est actif, que deux mises à jour en attente sont
remplacées par le dernier snapshot et que l’état distant simulé termine à la
position 33.

Une archive Git propre de `9e87e5e` avant Cycle 50 échouait à **48/49** sur
l’assertion Clip Studio demandant `ffmpeg.readFile(outputName)`. Cette attente
était périmée depuis la suspension fail-closed de la conversion navigateur. Le
test a été corrigé dans `638634c` pour refléter le contrat suspendu; aucun code
de production Clip Studio n’a changé. L’assertion de régression Podcaster
reproduisait aussi le comportement antérieur avec trois PUT concurrents.

La revue BrowserOS a chargé en lecture seule le preview statique local
`http://127.0.0.1:18890/apps/podcaster/`; l’interface reste inchangée et la
console ne montre aucune erreur ni avertissement. L’API du preview était absente,
les contrôles dépendants d’un grant sont restés inactifs. Les sondes GET vers
`10.8.0.4:8888` et `10.8.0.4:3333` ont expiré; aucun compte/grant Peergos,
média, stockage, bucket, secret ou `.env` n’a été utilisé. Le test simulé ne
démontre pas une sauvegarde réelle dans Peergos.

Les changements intégrés sont l’implémentation `ab62446`, les tests
`fb8b1d4` et la correction de contrat de test `638634c`; les merges de main
sont documentés dans [`QA_CYCLE50.md`](QA_CYCLE50.md).

## Cycle 53 — Retry du cache catalogue Media Center

### Comparaison interne et priorisation

| Source interne | Principe comparé | Apport de ce cycle |
|---|---|---|
| Cycle 50 — sauvegardes Podcaster | Un PUT complet en vol et un snapshot pending remplacé par le dernier; erreurs visibles. | Appliquer une sauvegarde récupérable à un résultat de scan déjà affiché, sans rescanner. |
| Cycle 52 — progression Media Center | Écritures fail-closed après erreur de chargement, relecture/fusion sûre et PUT sérialisés. | Conserver en mémoire le snapshot catalogue courant et permettre son retry explicite après un PUT échoué. |

Le Cycle 53 garde l’instantané courant par référence tant qu’il n’est pas muté,
affiche séparément l’achèvement du scan et l’échec du cache, puis efface l’état
d’erreur uniquement après le succès du retry. Le score est **I=8, A=10, E=2,
S=(I×A)/E=40**. Aucune dépendance ni implémentation externe n’est retenue; la
comparaison est interne et aucune comparaison publique supplémentaire n’est
nécessaire pour ce correctif ciblé.

## Cycle 54 — Refus des scans de catalogue incomplets

| Source interne | Principe comparé | Apport de ce cycle |
|---|---|---|
| Cycle 53 — Retry du cache catalogue Media Center | Garder les résultats visibles et rendre récupérable un échec du PUT. | Préserver le précédent catalogue et interdire l’écriture lorsque la lecture de la bibliothèque n’a pas abouti entièrement. |
| Scanner Media Center avant Cycle 54 | Les branches illisibles et les plafonds de récursion apparaissaient comme des dossiers vides. | Distinguer une bibliothèque réellement vide d’un inventaire partiel causé par une erreur ou une limite atteinte. |

Le choix est de rendre l’incomplétude explicite au niveau du scan et de faire
échouer le parcours avant la publication ou la sauvegarde du tableau partiel.
Le message demande de réessayer; aucune API ni dépendance externe n’est
ajoutée. Le score est **I=8, A=10, E=4, S=(I×A)/E=20**. La comparaison reste
interne, car ce correctif resserre le contrat déjà propre au scanner du
Media Center et n’introduit aucun besoin de benchmark public.


## Cycle 55 — Réduire les parcours répétés du scanner Media Center

| Source interne | Principe comparé | Apport de ce cycle |
|---|---|---|
| Cycle 23 — plafonds de ressources du Comic Reader | Borne le nombre de décompressions et de ressources d’image résidentes. | Évaluer le coût répété du travail CPU par dossier dans le scanner, sans modifier les plafonds ni charger les médias. |
| Scanner Media Center avant Cycle 55 | Recherchait artwork, sous-titres et métadonnées de pistes lors de la création de chaque item. | Pré-calculer les ressources du dossier et utiliser une indexation par nom de piste pour conserver la même sortie avec des parcours bornés par dossier. |

Le score est **I=8, A=10, E=3, S=(I×A)/E=26.7**. Le correctif est
spécifique au scanner local; aucune dépendance ni implémentation externe n’est
retenue. La comparaison et l’évaluation restent internes. Le Proxy de régression
compte une passe par dossier à 1 et 12 films, et pour un album de 3 pistes; les
sorties catalogue de film, artwork, VTT et musique restent identiques.

## Cycle 56 — Pagination des cartes Media Center

| Source interne | Principe comparé | Apport de ce cycle |
|---|---|---|
| Cycle 12 — file d’import paginée | La file présente 100 lignes par page pour limiter les cartes simultanées tout en gardant la sélection complète. | Appliquer une pagination accessible aux grilles de médias et plafonner « Reprendre » à 12 éléments récents. |
| Limite Media Center actuelle | La bibliothèque/recherche affiche tous les résultats d’un coup (jusqu’à la limite catalogue) et « Reprendre » peut afficher chaque entrée. | Garder les résultats et le catalogue complets tout en limitant les cartes DOM visibles à 48 par grille. |

Le choix reprend un mécanisme déjà utilisé par la file d’import, sans ajouter de
dépendance. Le seuil de 48 cartes par page réduit le nombre de cartes et images
à créer simultanément, tout en gardant navigation et total accessibles. Score :
**I=9, A=10, E=4, S=(I×A)/E=22,5**. Aucun code externe n’est retenu; cette
comparaison reste interne.

## Cycle 57 — Réutiliser la liste dérivée de la bibliothèque Media Center

| Source interne | Principe comparé | Apport du cycle |
|---|---|---|
| Cycle 55 — index par dossier du scanner | Pré-calculer les ressources du dossier pour éviter de répéter les recherches par média. | Réutiliser la liste filtrée/triée pendant la pagination pour éviter de reparcourir tout le catalogue à chaque page. |
| Cycle 56 — pagination Media Center | Borner le rendu à 48 cartes par page, sans réduire le catalogue accessible. | Compléter la réduction du travail de rendu par la réutilisation des résultats dérivés; invalider sur changement du catalogue, catégorie, tri ou progression pertinente. |

Le score est **I=7, A=10, E=2, S=(I×A)/E=35**. L’évaluation se limite aux
besoins internes du Media Center; aucune dépendance ni implémentation externe
n’est retenue. Les tests de comptage confirment la réutilisation sur page
suivante et l’invalidation sur les entrées de cache pertinentes.

## Cycle 58 — Éviter le rendu d’accueil redondant

| Source interne | Principe comparé | Apport du cycle |
|---|---|---|
| Cycle 57 — cache de la liste dérivée | Réutiliser la liste filtrée/triée lors du changement de page et la recalculer sur invalidation pertinente. | Appliquer une réduction similaire au rendu d’accueil : éviter un second `renderHome` après le chargement des données pour une même transition d’état. |

Le score est **I=6, A=10, E=2, S=(I×A)/E=30**. Cette comparaison est
interne au Media Center; aucune dépendance ni code externe n’est retenu. Le test
ciblé vérifie qu’un seul rendu a lieu par transition de progression ou de scan.

## Cycle 59 — Actualiser la rangée Reprendre

| Source interne | Principe comparé | Apport du cycle |
|---|---|---|
| Cycle 52 — sauvegarde de progression | Fail-closed au chargement, relecture/fusion sûre et écritures sérialisées. | Présenter dans « Reprendre » la progression qui vient d’être persistée. |
| Cycle 57 — invalidation de liste dérivée | Recalculer les vues concernées quand l’objet/version de `state.progress` change. | Rafraîchir la rangée après `persistProgress` et au retour à `home`, sans laisser une liste dérivée périmée. |

Le score est **I=7, A=10, E=2, S=(I×A)/E=35**. L’évaluation est interne au
Media Center; aucune dépendance ni implémentation externe n’est retenue. La
revue BrowserOS confirme la mise à jour après pause et fin de lecture, sans PUT
causé par le rendu.

## Cycle 60 — Restaurer la vue source après le lecteur

| Source interne | Principe comparé | Apport observé |
|---|---|---|
| Cycle 11 — navigation globale | Le menu global donne accès aux autres interfaces depuis les pages du produit. | Compléter cette navigation par un retour du lecteur vers la vue et le contexte d’où le média a été lancé. |
| Vues du lecteur Media Center | Les détails, l’accueil, la bibliothèque et la recherche forment les contextes d’entrée de lecture. | Restaurer la vue source exacte, en gardant catégorie, page et requête, et éviter d’utiliser une sélection de détails périmée. |

Le Cycle 60 restaure Accueil après lecture lancée depuis Accueil/Reprendre,
conserve catégorie et page de bibliothèque/recherche et revient aux détails de
la série après lecture d’un épisode. Le contrôle Retour est nommé de manière
générique et accessible. Le score est **I=7, A=10, E=2, S=(I×A)/E=35**. La
comparaison reste interne; aucun code ni dépendance externe n’est retenu.

## Cycle 61 — Restaurer la vue source après Détails

| Source | Licence / portée de la comparaison | Apport observé |
|---|---|---|
| Cycle 60 — retour du lecteur | Travail interne : restaurer la vue réelle qui a lancé la lecture. | Mémoriser aussi la vue active avant Détails et restaurer Accueil/Recherche ou la catégorie/page de Bibliothèque après `detail-back`. |
| [Jellyfin Web issue #8220](https://github.com/jellyfin/jellyfin-web/issues/8220) | [GPL-2.0](https://github.com/jellyfin/jellyfin-web/blob/master/LICENSE); problème rapporté de retour vidéo vers la première page au lieu de la page paginée d’origine. L’auteur a dit que Jellyfin 12 avait corrigé le problème. Comparaison conceptuelle uniquement. | Préserver le contexte de navigation de l’utilisateur au retour d’un parcours Détails/lecture. |

Le Cycle 61 conserve le contexte Accueil/Recherche ou Bibliothèque avec sa page
et sa catégorie lors du retour des détails; la navigation série/épisode restaure
la bibliothèque Séries. Le score est **I=7, A=10, E=2, S=(I×A)/E=35**. Aucun
code, style ou dépendance Jellyfin n’est repris. La comparaison reste
conceptuelle et la correction utilise le modèle de navigation propre à GUUU.

## Cycle 62 — Retour clavier des détails

| Source | Licence / portée de la comparaison | Apport observé |
|---|---|---|
| Cycle 61 — retour Détails vers la vue source | Travail interne : restaurer la vue et la page avec le bouton `detail-back`. | Faire passer le bouton et Escape par le même retour; ignorer Escape hors Détails. |
| [Jellyfin Web issue #8220](https://github.com/jellyfin/jellyfin-web/issues/8220) | [GPL-2.0](https://github.com/jellyfin/jellyfin-web/blob/master/LICENSE); comparaison conceptuelle à propos de l’état paginé perdu au retour d’un parcours Détails/lecture. Le rapport indique que Jellyfin 12 a corrigé ce cas. | Préserver le contexte de navigation sans reprendre la solution ni le code Jellyfin. |

Escape et `detail-back` partagent le retour aux vues Home/Bibliothèque, tandis
qu’Escape dans les autres vues n’émet aucun write et ne change pas la navigation.
Le score est **I=6, A=10, E=2, S=(I×A)/E=30**. Aucun code, style ou dépendance
Jellyfin n’est repris. La comparaison reste conceptuelle.

## Cycle 63 — Placer le focus après la navigation Détails

| Source | Licence / portée de la comparaison | Principe comparé |
|---|---|---|
| Cycle 62 — Retour clavier des détails | Travail interne : Escape et le bouton Retour partagent le même retour à la vue source. | Compléter le changement de vue par un placement de focus cohérent dans le contenu affiché. |
| [WAI-ARIA APG — navigation SPA](https://www.w3.org/TR/2021/NOTE-wai-aria-practices-1.2-20211129/examples/treeview/treeview-navigation.html) | Recommandation d’accessibilité W3C; référence conceptuelle seulement. Aucun extrait ni exemple de code repris. | Focaliser le début du nouveau contenu, idéalement son titre, lorsque l’utilisateur doit ensuite interagir avec lui. |
| [WAI Rich Applications](https://2021-11nov-06--wai-website.netlify.app/curricula/developer-modules/rich-applications/) | Guidance pédagogique WAI; référence conceptuelle seulement. Aucun code repris. | Placer le focus de façon appropriée lors d’un changement d’écran dans une SPA. |

Le Cycle 63 focalise `#detail-title` à l’ouverture, puis le titre Bibliothèque,
le champ de recherche ou le titre visible de l’Accueil au retour selon le
contexte source. Les titres restent exclus de l’ordre Tab et leur focus est
visible; le champ de recherche garde sa tabulation native. Catégorie, page et
requête sont conservées. Aucun code ni dépendance externe n’est retenu.

Validation intégrée : ciblé focus 6/6, Phase 3 121/121, agrégat Phase 4
155/155 sur 9 fichiers, `node --check` et `git diff --check` PASS. BrowserOS Neo
sur le preview local/API mock confirme le focus Home, Bibliothèque page 2,
Recherche page 2 et Détails→Lecteur→Détails; aucun PUT observé. L’API était
synthétique et aucun grant ou média Peergos réel n’a été utilisé. Score :
**I=7, A=10, E=3, S=(I×A)/E≈23,3**.

## Cycle 64 — Actions séparées dans les cartes média

| Source | Licence / portée de la comparaison | Principe comparé |
|---|---|---|
| Cycle 63 — focus visible de navigation | Travail interne : déplacer le focus quand une vue change. | Garder les contrôles clavier prévisibles au niveau de chaque carte. |
| [WAI-ARIA APG Button Pattern](https://www.w3.org/WAI/ARIA/apg/patterns/button/) | Guidance d’accessibilité W3C; comparaison conceptuelle, aucun exemple de code repris. | `Enter` et `Space` doivent activer le contrôle ciblé. |
| [ARIA in HTML](https://www.w3.org/TR/html-aria/) et [WHATWG HTML button model](https://html.spec.whatwg.org/multipage/form-elements.html#the-button-element) | Standards/recommandations consultés pour les descendants interactifs; aucune implémentation externe retenue. | Un contrôle d’action ne doit pas envelopper un autre contrôle interactif. |

Constat au démarrage : une carte construite par `createCard()` porte `role="button"` et
`tabindex="0"`, mais inclut aussi un bouton Lire. Le keydown `Enter`/`Space` du
parent traite alors l’événement du bouton enfant, ouvre Détails et empêche
l’activation native de Lire. Le cycle remplace ce parent interactif par des
actions frères, chacune focalisable et nommée, sans modifier l’intention du
clic de détail.

Validation intégrée : ciblé cartes 8/8, Phase 3 129/129, agrégat Phase 4
155/155 sur 9 fichiers, `node --check` et `git diff --check` PASS. Ces comptes
restent séparés et non additionnés. BrowserOS Neo PASS sur l’onglet local 17 :
les deux actions ont des noms distincts et les chemins click/Enter/Space ouvrent
uniquement Détails ou Lecteur; les titres reçoivent un focus visible de 3 px.
Le run final avec mock mémoire read-only a fait 9 GET et 0 PUT; le scan racine
503 conserve les 3 titres préchargés. Le mock de setup du premier run a reçu un
PUT `catalog.json` lors du scan automatique; il a été arrêté, son état temporaire
purgé, puis le parcours a été rejoué en lecture seule. Aucun code, style ou
dépendance externe n’est repris.

Score validé : **I=8, A=10, E=3, S=(I×A)/E≈26,7**.

## Cycle 65 — Liens Markdown indépendants des cartes Kanban

| Source | Portée de la comparaison | Principe comparé |
|---|---|---|
| Cycle 11 — Markdown sûr dans Kanban | Travail interne : liens autorisés, HTML brut inerte, contenu Markdown conservé. | Préserver le lien comme navigation, indépendante de l’action Modifier de la carte. |
| [WAI-ARIA APG — Link Pattern](https://www.w3.org/WAI/ARIA/apg/patterns/link/) | Guidance d’accessibilité W3C; comparaison conceptuelle, aucun exemple repris. | Un lien natif avec `href` garde sa navigation et s’active avec `Enter`. |
| [WAI-ARIA APG — Button Pattern](https://www.w3.org/WAI/ARIA/apg/patterns/button/) | Guidance d’accessibilité W3C; comparaison conceptuelle, aucun exemple repris. | L’action Modifier reste un bouton distinct activé par `Enter` ou `Space`. |
| [ARIA in HTML](https://www.w3.org/TR/html-aria/) | Spécification W3C consultée pour les restrictions de descendants de `role="button"`; aucun code repris. | Un article avec `role="button"` ne doit pas envelopper les liens Markdown. |
| [WHATWG HTML — button](https://html.spec.whatwg.org/multipage/form-elements.html#the-button-element) | Standard HTML consulté; aucune implémentation externe retenue. | Séparer les contrôles au lieu de placer des liens interactifs dans un bouton. |

Constat : `makeCard()` rend les descriptions Markdown, contenant des ancres
sûres, sous un article `role="button"` qui intercepte click/Enter/Space pour
ouvrir l’éditeur. Le correctif retire l’interactivité clavier/ARIA du wrapper,
conserve le clic d’édition sur une surface non interactive, et ignore les cibles
`a` et `button`; l’action Modifier nommée et les liens natifs gardent chacun
leur comportement. Le contour opaque `var(--accent)` est visible sur la surface
blanche du thème clair et son contraste mesuré est 5,34:1. Comparaison
conceptuelle uniquement; aucun code/style externe ni dépendance n’est repris.
Score : **I=9, A=10, E=3, S=(I×A)/E=30**.

Validation intégrée : test Kanban ciblé **1/1**, agrégat Phase 4 **156/156 sur
9 fichiers**, `node --check` et `git diff --check 0bc14e3..HEAD` PASS. Les
comptes ciblé et P4 restent séparés. BrowserOS Neo PASS dans l’onglet local 17
avec API mémoire read-only : événements cancelables synthétiques sur les liens
ont `defaultPrevented=false`, la boîte d’édition reste fermée et aucun lien
navigue réellement; le mock compte GET=1, PUT=0, autres=0. Aucun code/style
externe n’a été repris.

## Cycle 66 — État courant annoncé dans la navigation Media Center

| Source | Portée de la comparaison | Principe comparé |
|---|---|---|
| Navigation globale du dépôt (`aria-current="page"`) | Code interne existant; aucune modification de cette navigation. | Garder une seule destination courante annoncée parmi les éléments liés. |
| [WAI-ARIA 1.2 — `aria-current`](https://www.w3.org/TR/wai-aria-1.2/#aria-current) | Recommandation normative W3C; consultation conceptuelle seulement, aucun exemple de code repris. | Décrire l’élément courant d’un ensemble apparenté; une seule entrée devrait porter l’état courant, l’absence d’attribut correspond à `false`. |

Constat : les boutons Accueil/Films/Séries/Musique de la navigation du Media
Center n’exposaient que la classe visuelle `.is-active`. Le correctif synchronise
dynamiquement `aria-current="page"` avec la vue et la catégorie : une seule
entrée courante pour Home/Film/Série/Musique, aucune pour Détails/Lecteur et
pour la catégorie Reprendre, sans modifier la présentation ni les écritures.
Aucun code externe ni dépendance n’est repris. Score : **I=6, A=10, E=2,
S=(I×A)/E=30**.

Validation intégrée : test ciblé **1/1**, Phase 3 Media Center **130/130** sur
68 suites, agrégat Phase 4 **156/156 sur 9 fichiers** sans fail/skip; les trois
comptes restent séparés et non additionnés. Les deux `node --check` et
`git diff --check 2a125ee..HEAD` PASS. BrowserOS Neo PASS sur l’onglet local 17
avec API mémoire synthétique : l’état courant suit Home/Films/Séries/Musique et
est retiré pour Détails/Lecteur/Reprendre; le mock compte **PUT=0 et autres
writes=0**. Preview/mock arrêtés. Aucun Peergos réel, grant, média, secret ou
stockage distant utilisé.

## Cycle 67 — État du tri annoncé dans Media Center

| Source | Portée de la comparaison | Principe comparé |
|---|---|---|
| Cycle 66 — `aria-current` de la navigation Media Center | Travail interne : l’état de vue Home/catégorie est synchronisé avec le contrôle actif. | Exposer aussi l’état du tri sélectionné dans son groupe de contrôles, avec la sémantique adaptée à un toggle. |
| [WAI-ARIA APG — Button Pattern](https://www.w3.org/WAI/ARIA/apg/patterns/button/) | Guidance d’accessibilité W3C; comparaison conceptuelle seulement, aucun exemple ni code repris. | Un toggle expose l’état `aria-pressed` et garde le même libellé entre les états; le bouton natif garde l’activation clavier Entrée/Espace. |

Constat : les contrôles Récents/Titre indiquent leur sélection par `.is-active`,
mais pas aux technologies d’assistance. Le cycle annonce le choix au moyen de
`aria-pressed` — Récents vrai, Titre faux au tri initial, puis état unique vrai
après activation — sans modifier les libellés, le comportement visuel ou les
ordres de tri existants. Score : **I=7, A=10, E=2, S=(I×A)/E=35**.

Validation intégrée : test ciblé **1/1**, Phase 3 Media Center **130/130**,
agrégat Phase 4 **156/156 sur 9 fichiers**, zéro fail/skip; ces comptes sont
séparés et non additionnés. `node --check` et `git diff --check 60843aa..HEAD`
PASS. BrowserOS Neo PASS dans l’onglet local 17 : Récents initialement actif,
puis les activations clic/Entrée/Espace basculent le seul `aria-pressed=true`
en cohérence avec `.is-active`; les ordres alpha/récents sont ceux attendus.
Le mock mémoire read-only compte **PUT=0 et autres writes=0**. Preview/mock
arrêtés. Aucun Peergos réel, grant, média, secret ou stockage distant utilisé.

## Cycle 68 — Cohérence du plafond d’import annoncé

| Source de comparaison | Portée | Principe retenu |
|---|---|---|
| `peergos-mediacenter/assets/js/upload-queue.js` — constantes et clamp du duty cycle | Code interne; aucune dépendance ajoutée. | Le plafond public de l’upload navigateur est de 30 % de temps actif après les blocs confirmés; il ne représente pas une mesure du CPU de l’appareil. |
| `peergos-mediacenter/assets/js/app.js` — état et aide de la file | Code interne; aucune modification de contrôleur visée. | Expliquer que l’adaptation au retard de la boucle JavaScript donne un signal indirect, sans garantir un plafond CPU, une part du CPU libre ou une absence de ralentissement. |
| Cycle 32 — limite adaptative d’upload | Travail interne : duty cycle borné à 30 % et adaptation événementielle déjà mise en place. | Garder les paramètres et le comportement de la file stables; corriger seulement la formulation statique qui annonce toujours 50 %. |

Constat d’audit : l’introduction visible dans `peergos-mediacenter/assets/index.html`
annonce encore un maximum de 50 % de temps actif, ce qui contredit le plafond
de 30 % appliqué par `upload-queue.js` et la précision du message dynamique. La
correction priorisée remplace cette valeur par 30 % et qualifie explicitement
la pause comme une approximation basée sur le retard event-loop, non comme un
quota CPU. Aucun code externe, paquet ou changement de comportement n’est
retenu. Score : **I=7, A=10, E=1, S=(I×A)/E=70**.

Les validations intégrées et la revue BrowserOS de cette correction sont
consignées dans [`QA_CYCLE68.md`](QA_CYCLE68.md) et dans la matrice
fonctionnelle; leurs périmètres et limites restent distincts.

## Phase Cast — frontière sûre du lecteur Peergos

### Audit interne et sources comparées

Le lecteur lit une URL de fichier construite depuis un grant Peergos. Le contrat
Custom Apps documente que les requêtes partent via le service worker puis le
contexte Peergos parent, où les permissions sont contrôlées. Le receiver d’un
téléviseur n’a pas ce contexte. Aucun modèle d’autorisation receiver, app TV,
pairing, canal de lecture distant ou synchronisation remote n’existe dans le
code.

| Source | Comparaison documentaire | Idée retenue / limite |
|---|---|---|
| [Peergos Custom Apps](https://book.peergos.org/features/apps.html) | Contrat public Peergos; aucune implémentation reprise. | Ne pas transformer le grant du contexte app en URL destinée à un périphérique distant. |
| [Google Cast Web Sender](https://developers.google.com/cast/docs/web_sender/integrate) et [Default Receiver](https://developers.google.com/cast/docs/web_receiver) | SDK Sender chargé depuis gstatic; le Default Receiver lit l’URL remise par le Sender. | Aucun SDK/CDN ajouté; le receiver actuel ne peut ni contrôler ni autoriser la route privée. |
| [WebKit AirPlay](https://webkit.org/blog/15036/how-to-use-media-source-extensions-with-airplay/) et [API Safari](https://developer.apple.com/documentation/webkitjs/adding_an_airplay_button_to_your_safari_media_controls) | Handoff exige une URL unique que le receiver peut lire; l’API native ne fournit pas le contexte Peergos parent. | Ne pas activer le picker pour la route grant actuelle. |
| [W3C Remote Playback](https://www.w3.org/TR/remote-playback/) | Standard en Candidate Recommendation Draft; le navigateur choisit source/transport, avec consentement de l’utilisateur au périphérique. | Une source URL peut être transmise au receiver; API générique non activée sur une capability Peergos. |
| [Samsung Smart View JavaScript Sender](https://developer.samsung.com/smarttv/develop/extension-libraries/smart-view-sdk/sender-apps/javascript-sender-app.html), [prérequis](https://developer.samsung.com/smarttv/develop/extension-libraries/smart-view-sdk/getting-started.html), [modèles supportés](https://developer.samsung.com/smarttv/develop/extension-libraries/smart-view-sdk/supported-device/supported-tvs.html) | Sender et receiver sont requis; modèle/région bornés; l’API complète exige notamment un App ID publié. | Pas de sender/receiver Samsung ni de distribution TV dans ce dépôt. |

Aucun code externe, SDK, bundle ou licence d’implémentation n’est repris ou
ajouté; seules les documentations officielles ont été comparées. L’article
WebKit précise qu’AirPlay utilise une URL de lecture accessible au téléviseur;
le fichier Peergos courant est servi via une route de grant qui dépend du
service worker/app parent. Il est donc refusé de transmettre cette URL au
receiver sans architecture et approbation explicites.

### Priorisation

Les scores sont des estimations relatives de l’équipe, sur 10.

| Option | I | A | E | S=(I×A)/E | Décision |
|---|---:|---:|---:|---:|---|
| Contrôle UI désactivé avec explication, Remote Playback natif bloqué; lecteur local et progression conservés | 7 | 10 | 1 | 70 | Retenue comme tranche fail-closed et honnête; ce n’est pas une fonctionnalité de cast. |
| Transmettre directement l’URL grant au receiver (Google Cast, AirPlay ou Remote Playback) | 10 | 1 | 2 | 5 | Rejetée car A<5; le receiver n’a pas l’autorisation du contexte Peergos et la route expose une capacité privée. |
| Receiver TV appairé avec identité et canal local de session E2EE, droits éphémères, révocation, transport/seek et progression | 10 | 10 | 10 | 10 | Blocage d’architecture; reconsidérer après décision explicite et provisionnement du receiver. |

Les tests automatisés portent sur le markup local seulement. Aucun navigateur
Safari, téléviseur Apple, Chromecast, Android TV ou Samsung TV réel n’a été
utilisé; la compatibilité hardware reste à établir par modèle/version.

## Cycle 70 — sondes minimales des serveurs Preview

### Audit et comparaison

Les outils internes `tools/preview_server.py` et `tools/preview_api.py` sont
deux processus Preview indépendants de Compose et ne proposaient pas de route
de santé dédiée. Les tests de `tests/preview/` démarrent déjà ces handlers sur
loopback et des ports éphémères, un modèle adapté à une validation locale
hermétique.

| Source | Comparaison documentaire | Idée retenue / limite |
|---|---|---|
| [Docker Compose — `healthcheck`](https://docs.docker.com/reference/compose-file/services/#healthcheck) et [ordre de démarrage `service_healthy`](https://docs.docker.com/compose/how-tos/startup-order/) | Compose décrit une vérification d'état de service et peut attendre `healthy` pour l'ordre de démarrage. | Les processus Preview restent lancés séparément; aucun Compose ou dépendance n'est ajouté. Fournir seulement une route de processus constante et un vérificateur local à délai borné. |
| [Kubernetes — liveness, readiness et startup probes](https://kubernetes.io/docs/concepts/configuration/liveness-readiness-startup-probes/) | Kubernetes sépare le besoin de redémarrer un processus de la disponibilité à recevoir du trafic. | Le présent endpoint est une sonde minimale de réponse du processus, sans prétention de readiness Peergos, grant, S3 ou production. |
| Code et tests internes : `tools/preview_server.py`, `tools/preview_api.py`, `tools/preview_config.py`, `tests/preview/` | Contrats locaux des deux handlers, sans lecture de secret nécessaire aux sondes. | Réutiliser les handlers testés et le parseur d'environnement allowlisté; réponses identiques et sans état, service worker, Origin/CORS ou accès réseau externe. |

Aucun code externe n'a été copié, aucune dépendance ajoutée et aucun fichier
Compose/Kubernetes modifié. Les documentations officielles servent à comparer
la pratique et ses limites, pas à affirmer une intégration avec ces plateformes.

### Priorisation

| Amélioration | I | A | E | S = I×A/E | Décision |
|---|---:|---:|---:|---:|---|
| Ajouter une réponse health GET/HEAD constante aux deux processus Preview et un checker local à IP privée avec délai court | 7 | 8 | 2 | 28 | Retenue; mesure l'état des seuls processus Preview et refuse les domaines/IP publics. |

Le checker n'a pas été exécuté contre les destinations de l'environnement
utilisateur; les tests hermétiques utilisent seulement les serveurs éphémères
sur loopback. Aucune disponibilité publique ni état Peergos/production n'est
déduit de ce benchmark.

## Cycle 71 — aligner les permissions Peergos sur les opérations réelles

### Audit et comparaison

Les huit applications ont des manifestes `peergos-app.json` et des opérations
API de catégories différentes. La faiblesse confirmée était le droit
`EDIT_CHOSEN_FILE` de PDF Studio : le code ne modifie pas le PDF source choisi;
il lit le fichier, calcule une sortie en mémoire et transmet celle-ci à
`/save/` pour le dialogue de destination.

| Source | Comparaison documentaire | Idée retenue / limite |
|---|---|---|
| [Documentation officielle des Custom Apps Peergos](https://book.peergos.org/features/apps.html) — permissions, Drive API, Save et Granted folders | `STORE_APP_DATA` concerne l’espace privé de l’app; `EDIT_CHOSEN_FILE` la modification du fichier choisi; `/save/` ouvre un dialogue de destination; un grant folder exige un consentement runtime distinct et aucune permission de manifeste. | Ne pas assimiler chaque `PUT` à `EDIT_CHOSEN_FILE`; classer `/data/`, `/save/`, écritures directes et grants selon leur contrat. |
| Manifestes et routes first-party `peergos-*/peergos-app.json` / `assets/js/` | Sept apps ont une correspondance cohérente entre droits et routes visibles. Kanban et Wiki modifient un fichier choisi; Media Center et Wiki vérifient les grants d’écriture; leurs permissions de manifeste restent distinctes. | Retirer seulement `EDIT_CHOSEN_FILE` de PDF Studio et conserver `READ_CHOSEN_FOLDER`. La matrice complète est dans [`PEERGOS_PERMISSION_AUDIT.md`](PEERGOS_PERMISSION_AUDIT.md). |
| Règles internes dans `tools/audit_peergos_permissions.py` et tests synthétiques | Les routes et droits attendus sont explicités pour chaque application; les tests injectent des dérives de permission/route dans des copies temporaires. | Ajouter un contrôle statique de dérive ciblé, sans dépendance; il ne prétend pas faire une analyse exhaustive du JavaScript ni valider une installation runtime. |

Aucun exemple de code externe n'a été repris et aucune dépendance ajoutée. Le
score de l’amélioration retenue est **I=7, A=10, E=2, S=(I×A)/E=35** : elle
réduit une permission inutile qui apparaît à l’installation et ajoute une
régression vérifiable des huit contrats de manifeste/routes.

Validation intégrée : permission audit **8/8**, suite Preview **61/61**,
Phase 4 **157/157 sur 9 fichiers**, CLI **8/8 manifestes**, `py_compile`,
test PDF ciblé, et `git diff --check` PASS. Ces comptes sont distincts; le
test ciblé PDF est compris dans l’agrégat Phase 4. Aucun `.env`, secret,
service, instance Peergos, grant, bucket ou média n’a été consulté. Le
contrôle ne couvre que ses marqueurs et appels first-party; l’installation et
la boîte de permissions de la version Peergos déployée restent non vérifiées.
Voir [`QA_PERMISSION_AUDIT.md`](QA_PERMISSION_AUDIT.md).

## Cycle 72 — point d’entrée reproductible pour la validation

### Audit et comparaison

Les suites intégrées utilisent deux outils déjà installés : `node --test`
pour les tests JavaScript, et `python -m unittest` pour Preview et les
contrôles Python. Il fallait une commande locale qui fixe les suites, leur
ordre et les statuts sans installer de nouvel orchestrateur.

| Source | Comparaison documentaire | Idée retenue / limite |
|---|---|---|
| [Documentation officielle Node.js — Test runner](https://nodejs.org/api/test.html) | Le CLI `node --test` accepte des fichiers ou des motifs glob; la documentation recommande de citer les motifs afin que leur résolution ne dépende pas du shell. | Le lanceur énumère en Python les fichiers Phase 4 triés et les transmet comme arguments distincts avec `shell=False`; Node.js exécute ensuite son runner existant. |
| [Documentation officielle Python — `unittest`](https://docs.python.org/3/library/unittest.html) | `unittest` prend en charge les suites de modules et la découverte par répertoire; la CLI expose le répertoire de départ et le motif des fichiers. | Le lanceur conserve ces commandes standards pour Preview et nomme individuellement le sous-ensemble Phase 5 hermétique; il n’ajoute ni framework ni dépendance. |
| Commandes et fichiers first-party de `peergos-mediacenter/tests`, `peergos-calendar-view/tests`, `peergos-phase4-tests`, `tests/preview` et `tests/phase5` | Les suites historiques sont autonomes; certaines tests Phase 5 peuvent interroger des outils ou des ressources système, tandis que le runner d’ingestion installe un lock test-only. | Le mode normal exécute P3, calendrier, les fichiers Phase 4, Preview, trois modules Phase 5 dont les effets sont mockés/temporaires, puis l’audit de manifestes. L’ingestion et les suites ressource/Podman restent hors du chemin normal. |

Les documentations ont été consultées comme sources de contrat; aucun code
Node.js ou Python n’a été copié. La solution utilise uniquement la
bibliothèque standard Python et les runners déjà présents.

### Priorisation

| Amélioration | I | A | E | S = I×A/E | Décision |
|---|---:|---:|---:|---:|---|
| Fournir un point d’entrée local, séquentiel et nommé couvrant les suites hermétiques établies, et garder l’ingestion réseau derrière un choix explicite | 8 | 9 | 3 | 24 | Retenue; simplifie la validation et rend les exclusions visibles. |

La sortie affiche chaque suite, son code de retour et un bilan; l’échec d’une
suite ne masque ni les suites suivantes ni leurs codes. L’arrêt clavier donne
130. Le code `tools/test_phase5_ingestion.py` reste inchangé et n’est appelé
que par `--include-ingestion`, dont l’aide avertit que le bootstrap pip peut
utiliser le réseau. Les tests mock du lanceur couvrent commande, ordre,
`shell=False`, échec, opt-in et interruption.

Voir [`QA_VALIDATION_RUNNER.md`](QA_VALIDATION_RUNNER.md) pour les commandes,
les modules inclus/exclus, les limites et les résultats exécutés sur `main`.

## Cycle 73 — découverte passive de services TV UHD

### Audit et comparaison

L’objectif du cycle est d’identifier uniquement les protocoles annoncés par les
deux récepteurs UHD, afin de comparer des capacités possibles sans les
associer ni leur transmettre de contenu. La découverte reste limitée à des
requêtes DNS-SD mDNS ciblées sur le lien local.

| Source | Comparaison documentaire | Idée retenue / limite |
|---|---|---|
| [RFC 6762 — Multicast DNS](https://www.rfc-editor.org/rfc/rfc6762/) | mDNS effectue des recherches DNS sur le lien local sans serveur DNS unicast classique. | Utiliser exclusivement le multicast DNS-SD ciblé par type de service, avec une fenêtre courte; ne pas parcourir CIDR, adresses, ports ou autres liens. |
| [Google Cast — Discovery Troubleshooting](https://developers.google.com/cast/docs/discovery) | La documentation nomme `_googlecast._tcp.local` et décrit l’enregistrement de service comme pouvant inclure le modèle du récepteur. | Ne conserver que le service et un champ modèle explicitement identifié; une annonce n’atteste pas une connexion ou lecture possible. |
| [Samsung Smart View SDK](https://developer.samsung.com/smarttv/develop/extension-libraries/smart-view-sdk/introduction.html) et [FAQ Samsung](https://developer.samsung.com/smarttv/develop/faq/extension-libraries.html) | Le SDK sépare découverte, lancement et communication. Une voie documentée de découverte peut vérifier séquentiellement les hôtes 1–255 d’une interface. | Le SDK et cette voie sont exclus; la sonde ne fait pas de scan unicast. Un service AirPlay/Cast annoncé peut suggérer une compatibilité, sans la prouver. |

Les sources sont des documents officiels consultés pour borner la méthode; aucun
SDK, code ou dépendance n’est ajouté. Les enregistrements TXT et annonces du
réseau restent des données non fiables; aucun nom privé, hostname, adresse,
MAC ou numéro de série n’est conservé.

### Priorisation

| Amélioration | I | A | E | S = I×A/E | Décision |
|---|---:|---:|---:|---:|---|
| Découverte passive, multicast et strictement bornée des protocoles récepteurs annoncés | 8 | 10 | 2 | 40 | Retenue; mesure des annonces seulement, sans associer ni essayer une lecture. |

La permission utilisateur couvre uniquement, pour ce jalon, la découverte
passive en lecture seule des deux téléviseurs UHD. L’association, la session,
les commandes, le lancement d’application, les requêtes de média et le cast
restent interdits. La sonde a émis trois requêtes PTR DNS-SD `QM`
multicast `224.0.0.251:5353`, une par type de service, avec TTL 255 et une
fenêtre de 5 secondes par type. La socket était liée à l’interface physique
unique identifiée; **0 réponse PTR a été reçue et aucun TXT n’a été résolu**.
Aucun modèle ou service ne peut donc être attribué, et l’absence de réponse ne
prouve pas l’absence d’appareil ou de capacité. Aucune association ni
transmission n’a eu lieu. Le détail et les limites sont consignés dans
[`QA_CAST_DISCOVERY.md`](QA_CAST_DISCOVERY.md); aucune découverte n’est
généralisée à un scan réseau.

## Cycle 74 — plancher d’essai mémoire et budget JVM

| Source primaire | Constat utile | Décision / limite |
|---|---|---|
| [Oracle Java 25 — Troubleshoot Memory Leaks](https://docs.oracle.com/en/java/javase/25/troubleshoot/troubleshooting-memory-leaks.html) | `-Xms` et `-Xmx` configurent le heap initial et maximal; Metaspace et allocations natives restent des pools distincts et peuvent aussi épuiser la mémoire. | Dans le scénario synthétique, hard `553 MiB` donne `Xmx=276 MiB` (moitié du hard); la marge hors heap est arithmétique, pas une mesure RSS ou une preuve de fonctionnement Peergos. |
| [Linux kernel 7.1 — cgroup v2](https://docs.kernel.org/7.1/admin-guide/cgroup-v2.html) | `memory.high` déclenche reclaim/throttling sans OOM immédiat garanti; `memory.max` est un hard cap et peut provoquer l’OOM killer si reclaim ne suffit pas; `memory.swap.max` borne le swap du cgroup. | Le seuil de démarrage de 256 MiB autorise seulement une tentative guarded; il ne promet pas un service normal. Le hard cap `.env.example` reste 1536 MiB, inférieur à la recommandation de spécification de 2 GiB de mémoire totale Peergos/JVM. Il ne garantit ni stabilité globale de l’hôte ni débit utile. |

Aucun code externe ni dépendance n’est repris. Dans le scénario synthétique à
1845 MiB `MemAvailable`, le hard configuré à 30 % donne 553 MiB et le palier
swap initial de 15 % donne un `memory.high` de 276 MiB; un high de 150 MiB sous
un hard de 300 MiB est accepté, tandis qu’un hard de 255 MiB est refusé. Trois
essais runtime n’ont pas produit de service joignable (voir le rapport); leur
cause complète reste inconnue. Le seuil 256 MiB ne remplace pas la
recommandation de spécification de 2 GiB de mémoire totale Peergos/JVM pour
l’usage normal. Les références, contrôles et limites de validation sont
détaillés dans [`QA_CYCLE74.md`](QA_CYCLE74.md). Aucun compte, grant, média
utilisateur ou appareil n’est utilisé pour cette comparaison.

### Analyse réseau Peergos et repli transport prévu

Le digest OCI inspecté était `ghcr.io/peergos/web-ui@sha256:54cc95c37a355127faca2d46c24b1d53af4226ea6a9beb1940db3340c3b78ded`, étiqueté web-ui v1.45.0/révision d240ea; le sous-module Peergos était 9de7934. Le parent intègre Nabu f13dd3d via le commit Peergos 173147c, avec jvm-libp2p 0.21.18. En lecture de code, le démarrage attend `node.start().join()` et le bootstrap de table de routage avant la suite HTTP; `asyncBootstrap` retire seulement le bootstrap DHT synchrone, tandis que mDNS est lancé sans attendre son futur. Ce constat ne démontre pas la phase qui a échoué.

Les erreurs filtrées étaient 8 `SocketException: Network is unreachable` et une chacune `IllegalStateException`, `RuntimeException`, `NullPointerException`. Une trace `NioDatagramChannel.doWriteMessage` indique une écriture UDP, sans phase, famille d’adresse ni destination filtrées. L’hôte et le namespace rootless avaient chacun une route IPv4 par défaut et aucune IPv6. Ce faisceau n’établit pas si l’échec vient du bind, de QUIC/IPv6 au bootstrap, d’un autre datagramme ou du réseau pasta/VPN/firewall. Les trois conteneurs de test antérieurs sont arrêtés et conservés; aucun nouveau démarrage, peer probe, authentification, test objet ou média n’a été réalisé dans ce constat.

| Source primaire | Constat | Portée / limite |
|---|---|---|
| [web-ui `Containerfile`, commit d240ea](https://github.com/Peergos/web-ui/blob/d240ea420338713aa8ac6c4c1b2bba08aaf79dd5/Containerfile), [Peergos `IpfsWrapper`, sous-module 9de7934](https://github.com/Peergos/Peergos/blob/9de7934d65a9cd6460468ce1cafae87808128667/src/peergos/server/storage/IpfsWrapper.java), [intégration de Nabu 173147c](https://github.com/Peergos/Peergos/commit/173147c), [Nabu `EmbeddedPeer`](https://github.com/Peergos/nabu/blob/f13dd3d3e08ca88920e3a4257caf7de3c27ba9d4/src/main/java/org/peergos/EmbeddedPeer.java) et [POM Nabu](https://github.com/Peergos/nabu/blob/f13dd3d3e08ca88920e3a4257caf7de3c27ba9d4/pom.xml) | Image, commits épinglés, `ipfs-swarm-addrs`, bootstrap configurable, ordre de démarrage, `asyncBootstrap` et invocation asynchrone mDNS visibles dans les sources. Le POM utilise jvm-libp2p 0.21.18; voir aussi le tag [MDnsDiscovery 0.21.18](https://github.com/Peergos/jvm-libp2p/releases/tag/0.21.18). | Les sources expliquent des chemins possibles, pas l’erreur runtime précise. |
| [Podman `run`](https://docs.podman.io/en/stable/markdown/podman-run.1.html), [tutoriel réseau Podman](https://github.com/podman-container-tools/podman/blob/main/docs/tutorials/basic_networking.md), [manpage pasta](https://passt.top/builds/latest/web/passt.1.html) | Podman documente le publish UDP/rootless pasta; pasta documente TCP/UDP mais pas le proxy IGMP/MLD. | Capacités générales, sans preuve de panne particulière dans la configuration testée. Aucun UDP 4001 n’était publié. |
| [libp2p — connectivité de nœuds autonomes](https://libp2p.io/docs/standalone-connectivity/) et [aperçu des transports](https://libp2p.io/docs/transports-overview/) | TCP est largement utilisable; QUIC/UDP apporte des avantages, mais UDP peut être bloqué. libp2p laisse la sélection du transport à l’application. | Justifie de garder un chemin TCP en complément. Ne prouve pas l’interopérabilité avec les peers Peergos précis de cette instance. |

L’orchestration intégrée expose `PEERGOS_TRANSPORT_PROFILE` avec `auto` par défaut et les valeurs `dual-stack` et `ipv4-tcp`. `auto` choisit `dual-stack` si une route par défaut IPv4 et IPv6 existe, `ipv4-tcp` si seule IPv4 existe, et refuse s’il n’y a pas de route IPv4; le choix ne vérifie pas la connectivité. `dual-stack` conserve le comportement actuel. `ipv4-tcp` configure un listener `/ip4/0.0.0.0/tcp/4001`, les huit entrées IPv4/TCP exactes de bootstrap amont, et un publish/contrôle de port TCP seul, sans QUIC/IPv6 ni UDP 4001. Le code est intégré, mais le test ciblé est encore en cours et aucun démarrage runtime avec ces profils n’a eu lieu; ces options ne constituent pas une correction réseau démontrée. La revue BrowserOS de ce cycle est BLOQUÉE/NON EXÉCUTÉE faute de MCP.

## Cycle 75 — ressources adaptatives pour Peergos et les clients

### Audit et comparaison

Le lanceur Peergos du dépôt avait des limites fixes (1 536 MiB de mémoire,
2 CPU et heap JVM de 768 MiB), avec une limite RAM+swap de 2 GiB qui laissait
jusqu’à 512 MiB de swap au conteneur. À l’inverse, la file navigateur sérialise
déjà l’upload par blocs de 1 MiB et réduit son duty cycle sous retard de boucle
événementielle; ce signal est indirect et ne mesure pas le CPU global. La
conversion Clip WASM reste désactivée. Le gap retenu est donc le démarrage
statique du service et l’absence de réduction initiale du travail client pour
les appareils aux capacités modestes.

| Source | Comparaison documentaire | Idée retenue / limite |
|---|---|---|
| [Linux kernel — cgroup v2](https://docs.kernel.org/admin-guide/cgroup-v2.html) | `cpu.max` définit une limite de bande passante; `cpu.weight` partage proportionnellement la capacité sous contention. `memory.high` déclenche une pression/reclaim sans OOM immédiat, alors que `memory.max` est le plafond dur et peut entraîner un OOM; `memory.swap.max=0` interdit le swap anonyme du cgroup. | Garder `memory.max` stable pendant la vie du service; utiliser seulement des contrôles v2 vérifiés pour l’adaptation et refuser le démarrage si les limites effectives diffèrent. Aucune mesure n’élimine la pression mémoire hors du conteneur. |
| [Podman `run`](https://docs.podman.io/en/stable/markdown/podman-run.1.html) et [Podman `update`](https://docs.podman.io/en/stable/markdown/podman-update.1.html) | Podman documente le quota `--cpus`, la réservation mémoire et la mise à jour des limites; `--memory-swap` désigne le total RAM+swap et doit être supérieur à `--memory`. Les plafonds cgroup ne sont pas pris en charge en rootless cgroups v1. | Ne pas assimiler total RAM+swap à un quota RAM. Le code doit demander/valider `memory.swap.max=0` par une interface cgroup v2 prise en charge, sinon refuser le démarrage. |
| [MDN — `Navigator.deviceMemory`](https://developer.mozilla.org/en-US/docs/Web/API/Navigator/deviceMemory) et [`hardwareConcurrency`](https://developer.mozilla.org/en-US/docs/Web/API/Navigator/hardwareConcurrency) | La mémoire est une approximation non standard, arrondie et limitée pour confidentialité; le navigateur peut annoncer moins de processeurs que l’hôte. | Traiter ces propriétés comme des indices grossiers seulement; continuer à réduire le travail selon la pression de l’event loop; l’absence d’indice utilise un profil prudent. Cela ne donne pas une garantie de CPU ou de mémoire libre. |
| Règles internes `upload-queue.js` et `run_peergos_podman.py` | Transfert à un seul bloc en vol, adaptation event-loop existante, préflight RAM/swap, contrôles cgroup effectifs et heap Java séparé. | Adapter le plafond d’upload à des paliers prudents de RAM/cores approximatifs, rester à un bloc en vol et conserver la réduction quand l’event loop tarde; ce duty cycle ne constitue toujours pas une limite CPU. Ne pas activer Clip WASM ni modifier le chemin lecture TV (pas de cast). |

Aucun code externe ni dépendance n’est repris. Le score retenu est **I=9,
A=9, E=6, S=(I×A)/E=13,5** : le contrôle des ressources protège la machine
sans changer le stockage chiffré, tandis que les heuristiques navigateur
restent volontairement approximatives.

Les détails d’implémentation, seuils, tests et limitations de ce cycle sont
consignés dans [`QA_CYCLE75.md`](QA_CYCLE75.md). Aucun service,
compte, grant, `.env`, bucket S3, média utilisateur ou appareil TV n’est utilisé
pour cette comparaison.

## Cycle 76 — pacing de l’upload client selon les signaux disponibles

### Audit et comparaison

Le Cycle 75 adapte le service Peergos côté Linux, tandis que le navigateur
garde un bloc initial par défaut. Ce cycle borne le travail coopératif de la
queue Media Center selon les indications de capacité et de pression locale,
sans confondre les plafonds cgroup du service avec les limites du navigateur.

| Source officielle | Constat pertinent | Décision et limite |
|---|---|---|
| [W3C Media Capabilities](https://www.w3.org/TR/media-capabilities/) et [MDN `decodingInfo()`](https://developer.mozilla.org/en-US/docs/Web/API/MediaCapabilities/decodingInfo) | `decodingInfo()` rapporte `supported`, `smooth` et `powerEfficient` pour une configuration de décodage fournie, décrite avec le type/codec, les dimensions, le débit et la fréquence d’image. L’API n’identifie pas un flux et ne choisit pas seule une variante. | Pas d’appel ajouté : le catalogue courant n’expose pas les champs techniques requis pour une requête fidèle, et aucun nouveau transcodage n’est activé. |
| [MDN `Navigator.deviceMemory`](https://developer.mozilla.org/en-US/docs/Web/API/Navigator/deviceMemory) | Indice approximatif, limité et non standard, volontairement grossier pour la confidentialité; il ne représente pas la mémoire libre maintenant. | Utilisé uniquement comme seuil advisory de taille/duty cycle, avec fallback inconnu prudent. |
| [MDN `Navigator.hardwareConcurrency`](https://developer.mozilla.org/en-US/docs/Web/API/Navigator/hardwareConcurrency) | Le nombre de processeurs logiques annoncé peut être inférieur au matériel réel. | Utilisé comme indice prudent, jamais comme mesure CPU ou identification d’appareil. Aucun sniffing user-agent. |
| [MDN Network Information API](https://developer.mozilla.org/en-US/docs/Web/API/Network_Information_API), [`saveData`](https://developer.mozilla.org/en-US/docs/Web/API/NetworkInformation/saveData) et [brouillon WICG](https://wicg.github.io/netinfo/) | API réseau à disponibilité limitée; `saveData` exprime une préférence, pas une mesure de RAM, de CPU ou de performance du décodeur. | Aucun couplage réseau ajouté à l’upload ou à la lecture. |
| Code interne `upload-queue.js` / `app.js` | Queue séquentielle, un seul bloc en vol; indices de capacité initiale, retard event-loop et récupération graduelle sont des signaux du client. | Bloc initial 256/512 Kio ou jusqu’au plafond configuré de 1 Mio; sous pression, baisse jusqu’à 64 Kio. Duty cycle plafonné à 30 %, avec fallback conservateur; ce n’est ni un quota OS ni une protection universelle contre la saturation. |

Les références guident l’interprétation des APIs; aucun code tiers ou nouvelle
dépendance n’est repris. Le contrôle ne s’étend pas à une autre interface
Peergos qui ne passe pas par la queue personnalisée. La réservation mémoire de
`Blob`/`fetch`, le décodage média et la politique d’ordonnancement appartiennent
au navigateur. Les limites cgroup/JVM restent côté processus Peergos hôte.

### Priorisation

| Amélioration | I | A | E | S = I×A/E | Décision |
|---|---:|---:|---:|---:|---|
| Réduire les blocs initiaux et le pacing sous indices faibles/inconnus, sans deviner le type d’appareil ni changer le lecteur sans métadonnées | 8 | 10 | 4 | 20 | Retenue; une seule requête reste en vol, inconnus/TV sans hints restent prudents, et les garanties restent coopératives. |

Les tests sont synthétiques seulement. Aucun matériel de téléphone, desktop ou
TV n’a été évalué, et aucun parcours Peergos natif ni codec n’a été mesuré. Les
seuils et limites exécutés sont détaillés dans [`QA_CYCLE76.md`](QA_CYCLE76.md).

## Cycle 77 — validation cgroup après arrondi page mémoire

| Source primaire | Pratique comparée | Décision et limite |
|---|---|---|
| [Podman `update`](https://docs.podman.io/en/stable/markdown/podman-update.1.html) | Distingue la réservation mémoire des plafonds cgroup et documente les options de mise à jour; `--cpus` exprime un quota CPU. | Le contrôleur garde la vérification des valeurs cgroup effectives et ne traite pas la configuration inspectée comme preuve du `cpu.max` lu. |
| [Linux cgroup v2, documentation 6.6](https://docs.kernel.org/6.6/admin-guide/cgroup-v2.html), [`page_counter.c`](https://linux.googlesource.com/linux/kernel/git/torvalds/linux/%2B/6eb9466f75c175c44520954be7bf501fb5628f99/mm/page_counter.c), [`memcontrol.c`](https://linux.googlesource.com/linux/kernel/git/torvalds/linux/%2B/6eb9466f75c175c44520954be7bf501fb5628f99/mm/memcontrol.c) | Les écritures de limite mémoire sont converties en pages et les lectures exposent la valeur effective page-alignée; `memory.high` est une limite de pression/throttling, différente du hard cap `memory.max`. | Aligner `memory.high` vers le bas avant la mise à jour, refuser une cible nulle, puis comparer strictement le readback à la valeur canonique. Aucun relâchement des caps RAM/CPU ou du contrôle no-swap. Les sources expliquent la cause probable mais ne restituent pas le cgroup historique. |

Sur la valeur de réservation conservée après update, `572672409` octets, une page de 4096 octets laisse un reste de 2457 et prédit un readback de `572669952` octets. Cette correspondance rend l'ancien compare-octets exact fortement suspect si cette valeur était la cible `memory.high`; elle ne prouve pas que le readback historique avait cette valeur ni que la RAM était la dimension effectivement divergente. Score du cycle : **I=8, A=10, E=2, S=(I×A)/E=40**. Les modifications s'appuient sur les sources, sans reprise de code externe ni ajout de dépendance. Voir [`QA_CYCLE77.md`](QA_CYCLE77.md) pour les tests hermétiques et limites de preuve.

## Cycle 78 — bornes mémoire de PDF Studio

### Audit et comparaison

Avant le cycle, PDF Studio lisait la réponse entière via `response.arrayBuffer()`
avant de vérifier la limite individuelle de 200 Mio; les octets chargés
restaient conservés sans plafond cumulé. La variable `state.busy` existait sans
protéger les opérations. Le traitement local `pdf-lib` charge toujours le PDF
complet, donc le correctif doit borner le corps réseau et les sources retenues
sans présenter ces caps comme un plafond global de heap.

| Source primaire | Pratique comparée | Décision et limite |
|---|---|---|
| [MDN — `Navigator.deviceMemory`](https://developer.mozilla.org/en-US/docs/Web/API/Navigator/deviceMemory) | Valeur approximative, grossière et limitée pour la confidentialité; elle n’indique pas la mémoire libre au moment du traitement. | Choisir un profil advisory avec un fallback `unknown`; ne pas en déduire une capacité réelle de heap ou d’OS. |
| [MDN — streaming du corps Fetch](https://developer.mozilla.org/en-US/docs/Web/API/Fetch_API/Using_Fetch#streaming_the_response_body), [`ReadableStreamDefaultReader.read()`](https://developer.mozilla.org/en-US/docs/Web/API/ReadableStreamDefaultReader/read), [`cancel()`](https://developer.mozilla.org/en-US/docs/Web/API/ReadableStreamDefaultReader/cancel) | Le corps Fetch peut être lu et annulé chunk par chunk. | Refuser un `Content-Length` décimal supérieur au cap avant le reader, puis compter chaque chunk; ignorer un en-tête absent/invalide et utiliser le compte réel. Échouer fermé si le corps n’a pas de reader; aucun retour à `arrayBuffer()`. |
| [API `PDFDocument.load()` de pdf-lib](https://pdf-lib.js.org/docs/api/classes/pdfdocument#load) | L’opération attend et traite les données PDF complètes. | Conserver pdf-lib et borner seulement les sources en octets; les allocations du parseur, des pages et des exports restent hors de ce cap. |
| [Dépôt officiel Mozilla PDF.js](https://github.com/mozilla/pdf.js), [licence Apache-2.0](https://github.com/mozilla/pdf.js/blob/master/LICENSE) | Comparé comme projet PDF distinct; code et bundle non repris. | Pas de remplacement ni de nouvelle dépendance. |

### Contrat livré

| Profil `deviceMemory` | Par fichier | Cumul des PDF retenus |
|---|---:|---:|
| absent, non fini ou ≤ 0 : `unknown` | 16 Mio | 32 Mio |
| (0, 2] Gio : `very-low` | 32 Mio | 64 Mio |
| (2, 4] Gio : `low` | 64 Mio | 128 Mio |
| (4, 8] Gio : `moderate` | 128 Mio | 192 Mio |
| > 8 Gio : `high` | 200 Mio | 200 Mio |

`getBudget()` retourne des plafonds agrégés qui ne dépassent pas 200 Mio;
`readResponseLimited()` clamp uniquement la limite individuelle passée au
lecteur à 200 Mio. Il ne clamp pas un objet agrégé arbitraire. Le verrou
`state.busy`, local à l’IIFE et donc à cette instance d’application, couvre
ajout/lecture, fusion, modification et export;
chaque opération libère le verrou dans `finally`. Les refus de budget
interviennent avant `PDFDocument.load()` et tout PUT. Il n’existe pas de bouton
ni de signal d’annulation; seul le corps de réponse est annulé si un cap est
dépassé. La concaténation exacte conserve temporairement chunks et buffer final
simultanément : jusqu’à environ une copie supplémentaire du PDF courant,
hors overhead du navigateur/runtime, en plus des sources déjà retenues.

Les caps bornent des octets applicatifs, pas le pic heap ni les ressources OS.
Le comportement du picker natif Peergos et une partie du transfert/réseau restent
hors du contrôle de l’application; `pdf-lib` continue à travailler sur un
document complet. Les références servent à comparer les API et alternatives;
aucun code ni bundle n’est copié. Le détail des tests ciblés, leur statut
synthétique et les limites UI figurent dans [`QA_CYCLE78.md`](QA_CYCLE78.md).

Priorité confirmée : **I=8, A=9, E=4, S=(I×A)/E=18** — bornes d’entrée et de
cumul pour réduire les risques de saturation sans revendiquer une garantie
mémoire système.

Le rerun final `python3 tools/run_validation.py` passe **6/6 suites** : P3
135/135, calendrier 23/23, Phase 4 164/164 sur 10 fichiers, Preview 61/61,
Phase 5 sûre 23/23 et audit CLI 8 manifestes. Le ciblé PDF 7/7 est compris dans
la Phase 4; les vérifications isolées ne s’ajoutent donc pas à ce compte. Le
test `test_project_validation_runner` passe également 7/7. Voir
[`QA_CYCLE78.md`](QA_CYCLE78.md) pour les commandes, l’état BrowserOS et les
limites de preuve.

## Cycle 79 — contrat du préflight CLI Peergos

### Audit et comparaison

Le diagnostic de ressources doit pouvoir être vérifié sans déclencher le
lanceur, interroger Podman ou divulguer sa configuration. Le cycle partage
l’évaluation pure du budget de démarrage entre le préflight et le démarrage,
et expose un statut borné ainsi que les mesures RAM/CPU et le palier swap
utilisés pour la décision.

| Source primaire | Pratique comparée | Décision et limite |
|---|---|---|
| [Podman `update`](https://docs.podman.io/en/stable/markdown/podman-update.1.html) | La réservation mémoire Podman et les contrôles cgroup ont des rôles distincts. | Le préflight reste une évaluation, sans commande Podman ni preuve d’application de limites runtime. |
| [Linux cgroup v2, documentation noyau 6.6](https://docs.kernel.org/6.6/admin-guide/cgroup-v2.html) et [code noyau `page_counter.c`](https://linux.googlesource.com/linux/kernel/git/torvalds/linux/%2B/6eb9466f75c175c44520954be7bf501fb5628f99/mm/page_counter.c) | Les valeurs de contrôle mémoire cgroup sont soumises à la granularité des pages; `memory.max` est distinct de `memory.high`. | Présenter les candidats RAM comme données du budget calculé; le préflight ne prétend pas avoir appliqué ces valeurs à un conteneur Peergos. |

Le CLI `--preflight [--env-file PATH]` a un stdout à liste blanche et distingue
`READY` (code 0), ressources bloquantes `BLOCKED` (code 1) et erreur de
configuration/mesure (`Preflight: ERROR`, code 2). L’évaluation pure partagée
est `compute_startup_assessment(...compute_startup_budget args) ->
ResourceAssessment`; l’agrégation des mesures est
`preflight_resources(values, proc_root, cgroup_root, sleeper) ->
PreflightDiagnostics`. Le contrat et les champs autorisés sont détaillés dans
[`QA_CYCLE79.md`](QA_CYCLE79.md). Les sources décrivent les interfaces
générales; elles ne prouvent ni la capacité courante de la machine ni le
fonctionnement d’un runtime.

Le checkpoint historique du Cycle 74 était de **2 277,5 MiB** effectifs pour
**2 560 MiB** requis, correspondant au profil qui visait un hard de **768 MiB**
à 30 %. Une exécution réelle read-only unique de `--preflight` a évalué un autre
profil : **2 009,9 MiB** effectifs, **853,3 MiB** requis, déficit nul, candidats
hard/high **602/301 MiB**, CPU **2,000 cœurs** sans plancher et pression swap
`severe`/part **15 %**. Cet écart reflète les profils/seuils évalués distincts;
il ne signifie pas que le seuil historique a été modifié. `READY` décrit
uniquement l’évaluation de préflight et ne démontre pas la disponibilité du
runtime. Aucun démarrage Peergos n’a été permis; le Cycle 74 reste **BLOCKED**.
Les tests ciblés intégrés passent **93/93**; la suite Phase 5 sûre, exécutée
dans un périmètre séparé qui recouvre le module preflight, passe **27/27**. Ces
comptes ne s’additionnent pas. Les commandes et limites figurent dans
[`QA_CYCLE79.md`](QA_CYCLE79.md).

## Cycle 80 — budgets adaptatifs du Comic Reader

### Audit et comparaison

Avant ce cycle, le Comic Reader lisait jusqu’à 150 Mio d’archive compressée
avec `response.arrayBuffer()`, puis vérifiait la taille; ses limites d’archive,
de décompression et de pages étaient fixes. Les indices disponibles dans le
navigateur ne permettent pas de connaître la mémoire libre ni le coût réel du
décodage. JSZip reçoit l’archive complète, ce qui impose de conserver un buffer
complet pour analyser le ZIP.

| Source primaire | Constat pertinent | Décision et limite |
|---|---|---|
| [MDN — `Navigator.deviceMemory`](https://developer.mozilla.org/en-US/docs/Web/API/Navigator/deviceMemory) | Valeur non standard, approximative et volontairement grossière pour la confidentialité; disponibilité limitée. | Utiliser au plus comme indice advisory de profil. Une valeur absente ou invalide doit choisir le profil inconnu prudent; elle n’est ni la RAM disponible ni une mesure de heap. |
| [MDN — `Navigator.hardwareConcurrency`](https://developer.mozilla.org/en-US/docs/Web/API/Navigator/hardwareConcurrency) | Le nombre de processeurs logiques annoncé peut être inférieur au matériel réel. | Indice advisory seulement; aucune identification d’appareil ou déduction de type desktop/téléphone/TV. Aucun sniffing du user-agent. |
| [MDN — `Response`](https://developer.mozilla.org/en-US/docs/Web/API/Response), [Readable Streams](https://developer.mozilla.org/en-US/docs/Web/API/Streams_API/Using_readable_streams) et [`ReadableStreamDefaultReader.cancel()`](https://developer.mozilla.org/en-US/docs/Web/API/ReadableStreamDefaultReader/cancel) | Un corps de réponse lisible peut être consommé progressivement et son reader annulé. | Rejeter rapidement un `Content-Length` décimal fiable au-dessus du plafond, puis compter les octets effectivement reçus et annuler au dépassement. En absence de body lisible, échouer explicitement; ne pas revenir à une lecture `arrayBuffer()` non bornée. |
| Contrat interne JSZip 3.10.1 et décompression du Comic Reader | Le ZIP doit être assemblé comme buffer complet; JSZip conserve aussi une vue/référence sur le buffer compressé tant que l’archive est ouverte. | Le budget compte la copie temporaire chunks→buffer et libère les chunks avant l’analyse JSZip. Le pic d’assemblage à 2× ne décrit pas la mémoire résidentielle du livre ouvert: un buffer compressé demeure ensuite référencé, avec les métadonnées et les images résidentes. Les allocations JSZip et du décodeur natif restent hors garantie. |

Les caps mémoire dépendent uniquement de `deviceMemory`: absent, non fini ou
`≤ 0` donne `unknown`; `0 < deviceMemory ≤ 2` donne `constrained`,
`2 < deviceMemory < 8` donne `standard`, et `deviceMemory ≥ 8` donne
`capable`. Le profil reste borné par les caps absolus même quand l’indice
dépasse 8 Gio. L’indice `hardwareConcurrency` ne change aucun de ces caps; il
permet deux décompressions simultanées uniquement pour le profil `capable` avec
au moins six cœurs annoncés, sinon la concurrence reste à un. Aucun hint ne
reconnaît la classe d’appareil. Les limites courantes sont sous les plafonds
absolus existants :

| Profil | Archive compressée (capacité assemblage transitoire) | Total décompressé estimé/réel | Pages | Image encodée | Pixels/image | Décompressions simultanées / ressources résidentes |
|---|---:|---:|---:|---:|---:|---:|
| `unknown` | 16 / 32 Mio | 64 Mio | 256 | 8 Mio | 2 MP | 1 / 1 |
| `constrained` | 32 / 64 Mio | 96 Mio | 500 | 12 Mio | 4 MP | 1 / 2 |
| `standard` | 64 / 128 Mio | 192 Mio | 1 000 | 24 Mio | 8 MP | 1 / 2 |
| `capable` | 150 / 300 Mio | 500 Mio | 2 000 | 48 Mio | 16 MP | 1 ou 2* / 3 |

Les plafonds absolus restent 150 Mio compressés, 500 Mio décompressés estimés,
2 000 pages, 48 Mio encodés et 16 000 000 pixels par image, avec au plus deux
décompressions et trois ressources résidentes. **Deux décompressions ne sont
autorisées que si le profil mémoire est `capable` et que `hardwareConcurrency`
annonce au moins six processeurs logiques; les cœurs ne modifient jamais les
caps d’archive, de pages ou d’image. Une hint `deviceMemory` manquante conserve
`unknown` pour les caps mémoire, même si les cœurs annoncés sont nombreux. Les
octets d’archive sont comptés au fil du body, et le reader est annulé lorsque le
cap du profil est dépassé. La copie chunks→buffer peut atteindre deux fois le
cap compressé au pic d’assemblage; une fois le livre ouvert, JSZip conserve
encore le buffer compressé avec ses métadonnées et les images résidentes. Ces
caps bornent des entrées applicatives, pas le pic ou la durée de résidence de
la RAM/heap du navigateur ou du système; le coût interne de JSZip et du décodage
reste dépendant du runtime.

Priorité retenue : **I=8, A=10, E=4, S=(I×A)/E=20**. Aucun code externe ni
nouvelle dépendance n’est repris. Seuils, tests synthétiques et limites de
validation sont consignés dans [`QA_CYCLE80.md`](QA_CYCLE80.md). Les quatre
tests ciblés passent **35/35**; l’agrégat passe **6/6 suites**, dont Phase 4
**181/181**. BrowserOS est **BLOQUÉE/NON EXÉCUTÉE** faute de MCP exploitable et
de preview disponible dans la session QA. Aucun test matériel ou Peergos réel.

## Cycle 81 — budget DOM de l’aperçu Wiki

### Audit et comparaison

L’aperçu du Wiki limitait la source à 100 000 caractères, mais découpait
l’ensemble en lignes avec `split()` puis créait un nœud par bloc et des nœuds
additionnels pour chaque marqueur Markdown. Une note avec de nombreux retours
à la ligne ou une ligne remplie de marqueurs pouvait donc produire un grand
DOM malgré la borne en caractères. Le texte complet est conservé dans la
textarea et envoyé tel quel aux chemins de sauvegarde; seule la vue dérivée
est plafonnée.

| Source primaire | Constat utilisé | Décision et limite |
|---|---|---|
| [MDN — Critical rendering path](https://developer.mozilla.org/en-US/docs/Web/Performance/Guides/Critical_rendering_path) | Le nombre de nœuds affecte la construction/résolution du rendu et le coût de layout. | Limiter le nombre de lignes analysées et le nombre total de nœuds attachés par aperçu; MDN n’impose pas de seuil universel. |
| [web.dev — How large DOM sizes affect interactivity](https://web.dev/articles/dom-size-and-interactivity) | Les grands DOM augmentent le travail de rendu et peuvent augmenter la latence lors des modifications/interactions. | Choisir un budget local conservateur, le couvrir par des tests déterministes et l’annoncer comme limite d’aperçu, non comme quota OS ou seuil browser universel. |

L’aperçu conserve sa borne source à **100 000 caractères**, analyse au plus
**2 000 lignes** par parcours incrémental `indexOf` (sans construire un tableau
de 100 000 sous-chaînes), et attache au plus **1 200 nœuds DOM descendants**.
Le compteur inclut éléments, nœuds texte, wrappers Markdown récursifs et avis
de troncature accessible (`role=status`); deux nœuds sont réservés à l’avis.
Ces valeurs bornent le travail produit par l’application dans cet aperçu,
mais ne garantissent pas la mémoire libre, la durée de toute expression
JavaScript, le DOM global de la page ou les performances de chaque runtime.

Priorité retenue **I=8, A=10, E=3, S=26,7**. Aucun paquet ni code externe
n’est ajouté. Le test dédié Wiki passe **7/7**; Phase 4 passe **183/183** sur
12 fichiers; `tools/run_validation.py` passe **6/6 suites** (P3 135, calendrier
23, Phase 4 183, Preview 61, Phase 5 sûre 27, audit de permissions 8; les
comptes des suites ne s’additionnent pas et le ciblé Wiki est inclus dans
Phase 4). BrowserOS est **BLOQUÉE/NON EXÉCUTÉE** : l’unique onglet de revue
`https://guuu.fr/` a répondu HTTP 521. Aucun login ou changement de page
supplémentaire. Voir [`QA_CYCLE81.md`](QA_CYCLE81.md) pour les commandes et les
limites.

## Cycle 83 — budget mémoire des notes Wiki

### Audit et comparaison

Le Wiki lisait les notes avec `Response.text()` sans borne. La limite de
100 000 caractères de l'aperçu ne limitait ni la lecture du fichier ni les
chaînes envoyées par PUT/POST. Une réponse volumineuse pouvait donc être
entièrement allouée avant que l'aperçu borné ne s'exécute.

| Source primaire | Constat utilisé | Décision et limite |
|---|---|---|
| [MDN — `Response.text()`](https://developer.mozilla.org/en-US/docs/Web/API/Response/text) | Lit le corps de la réponse jusqu'à sa fin et résout en chaîne. | Lire progressivement plutôt que tamponner une note de taille inconnue. |
| [MDN — `Response.body`](https://developer.mozilla.org/en-US/docs/Web/API/Response/body), [Readable Streams](https://developer.mozilla.org/en-US/docs/Web/API/Streams_API/Using_readable_streams), [`ReadableStream.cancel()`](https://developer.mozilla.org/en-US/docs/Web/API/ReadableStream/cancel) | Le corps Fetch est un flux lisible qui peut être consommé et annulé. | Compter les octets reçus et interrompre au dépassement; Content-Length sert seulement de précontrôle. |
| [MDN — `TextDecoder.decode()`](https://developer.mozilla.org/en-US/docs/Web/API/TextDecoder/decode) | `stream: true` conserve les séquences UTF-8 incomplètes entre chunks. | Décoder les notes sans casser les caractères multi-octets aux frontières des chunks. |
| [MDN — constructeur `TextDecoder()`](https://developer.mozilla.org/en-US/docs/Web/API/TextDecoder/TextDecoder) | `fatal` est `false` par défaut et remplace les données malformées; `fatal: true` provoque une exception. | Refuser les octets UTF-8 invalides au lieu de risquer une réécriture silencieusement altérée. |
| [MDN — `Navigator.deviceMemory`](https://developer.mozilla.org/en-US/docs/Web/API/Navigator/deviceMemory) | Valeur approximative, disponibilité limitée et quantifiée pour préserver la vie privée. | Utiliser l'indice seulement pour sélectionner un profil advisory; `unknown` utilise la limite basse. Ce signal n'est pas une mesure de RAM libre. |

### Priorisation et contrat retenu

| Amélioration | I | A | E | S = I×A/E | Décision |
|---|---:|---:|---:|---:|---|
| Borner le chargement et l'envoi des notes Wiki afin d'éviter les allocations texte sans limite sur les appareils à mémoire réduite | 8 | 10 | 4 | 20 | Retenue |

Plafonds sélectionnés : `unknown`/≤2 Gio **1 Mio**, >2–4 Gio **2 Mio**,
>4–8 Gio **4 Mio**, >8 Gio **8 Mio** (hard cap absolu). Ce sont des budgets
d'application, pas des estimations de mémoire disponible. L'interface affiche
le profil et le seuil utilisé. La lecture vérifie le Content-Length s'il est
numérique et sûr, puis comptabilise impérativement le flux réel et l'annule
au dépassement. Un body non streamable est refusé sans remplacer la note
ouverte. Les deux opérations de sauvegarde font un comptage UTF-8 incrémental
par blocs de 16 Kio avant la requête; aucune donnée n'est tronquée ou envoyée
au-dessus du budget.

Le décodeur est strict (`fatal: true`); une séquence invalide répartie sur deux
chunks annule la lecture et conserve l'éditeur/la note active sans PUT/POST.
Tests Wiki **20/20**. Phase 4 **196/196 sur 12 fichiers**; `tools/run_validation.py`
**6/6 suites PASS** (P3 135, calendrier 23, Phase 4 196, Preview 61, Phase 5
sûre 27, audit permissions 8; comptes distincts et les tests Wiki sont inclus
dans Phase 4). `node --check` et `git diff --check` PASS.

BrowserOS est **BLOQUÉE/NON EXÉCUTÉE** : le seul essai précédent sur
`https://guuu.fr/` a renvoyé HTTP 521 au Cycle 81; aucune nouvelle requête n'a
été envoyée. Aucun runtime Peergos ou test de route réelle n'a confirmé la
disponibilité du stream du Service Worker. Aucun code externe n'a été repris.
Rapport détaillé : [`QA_CYCLE83.md`](QA_CYCLE83.md).

## Cycle 82 — pagination de la bibliothèque Wiki

### Audit et comparaison

Le scan Wiki est borné à 4 000 notes, mais la vue de navigation créait un
`<li>`, un bouton et un nœud texte pour chaque résultat simultanément, soit
environ 12 000 nœuds de liste dans le cas maximal, avant de compter la page
autour. La recherche seule ne réduisait pas ce coût si elle restait vide.

| Source primaire | Constat utilisé | Décision et limite |
|---|---|---|
| [web.dev — How large DOM sizes affect interactivity](https://web.dev/articles/dom-size-and-interactivity) | Les grands DOM nécessitent davantage de travail lors du rendu et des mises à jour, ce qui peut dégrader l’interactivité. | Réduire les éléments actifs rendus à la page demandée plutôt que compter uniquement sur une barre de défilement. Aucun seuil universel n’est déduit. |
| [W3C Design System — Pagination](https://design-system.w3.org/components/pagination.html) | Le motif présente la pagination dans un conteneur de navigation et expose les actions page précédente/suivante. | Utiliser un `nav` nommé, des boutons natifs, un état de page annoncé et des actions désactivées aux limites; le site W3C est un motif de conception, pas une spécification normative. |

La liste affiche **50 notes par page** (au plus 100 éléments `<li>`/`button`,
avec les nœuds texte, dans le `<ul>`). Une navigation précédente/suivante
native affiche un indicateur live et se désactive aux deux bornes. Le filtre
s’applique toujours aux **4 000 résultats possibles** puis remet la page à 1;
le compteur accessible indique à la fois le nombre filtré et le total, y
compris lorsqu’il n’y a qu’une page ou aucun résultat. La note ouverte et ses
données restent indépendantes de la page courante; aucune liste ou donnée
Peergos n’est paginée côté serveur ni modifiée.

Priorité retenue **I=8, A=10, E=3, S=26,7**. Aucun paquet ni code externe n’est
ajouté. Le test ciblé Wiki passe **11/11**, dont un scan synthétique de 4 000
notes et un `<ul>` strictement borné à **151 nœuds DOM** (parent compris); Phase
4 passe **187/187** sur 12 fichiers. `tools/run_validation.py` passe **6/6
suites** (P3 135, calendrier 23, Phase 4 187, Preview 61, Phase 5 sûre 27,
audit de permissions 8; comptes distincts et le ciblé est inclus dans Phase
4). `node --check` et `git diff --check` passent. La revue BrowserOS est
**BLOQUÉE/NON EXÉCUTÉE** : l’unique onglet `guuu.fr` du Cycle 81 a retourné HTTP
521; aucune nouvelle requête n’a été faite conformément à la consigne de ne
pas réessayer. Voir [`QA_CYCLE82.md`](QA_CYCLE82.md) pour le rapport et les
limites.

## Cycle 84 — réponses JSON bornées pour les scans Wiki

Le Wiki lisait sans limite les réponses des grants, du sélecteur de dossier et
des listes de dossier avec `Response.json()`. Les caps sur la profondeur et le
nombre de dossiers/notes ne bornaient donc pas les octets déjà reçus.

| Source primaire | Constat utilisé | Décision et limite |
|---|---|---|
| [MDN — `Response.json()`](https://developer.mozilla.org/en-US/docs/Web/API/Response/json) | La méthode consomme et analyse le corps avant de résoudre avec la valeur JSON. | Remplacer la consommation entière par une lecture progressive bornée pour les trois routes Wiki ciblées. |
| [MDN — `Response.body`](https://developer.mozilla.org/en-US/docs/Web/API/Response/body), [Using readable streams](https://developer.mozilla.org/en-US/docs/Web/API/Streams_API/Using_readable_streams) | Le corps Fetch est accessible comme flux lisible et peut être lu par morceaux. | Compter les octets au fur et à mesure; lire les listings d'un scan de façon séquentielle avec un budget partagé. |
| [MDN — `ReadableStream.cancel()`](https://developer.mozilla.org/en-US/docs/Web/API/ReadableStream/cancel) | Un lecteur peut annuler le flux lorsqu'il ne souhaite plus son contenu. | Annuler le reader/body dès qu'un budget est dépassé ou que le flux ne peut pas être traité. |
| [MDN — `Content-Length`](https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Headers/Content-Length) | L'en-tête déclare une longueur, mais ne mesure pas par lui-même les octets effectivement consommés par le code. | L'utiliser comme précontrôle seulement; le comptage runtime reste obligatoire pour les en-têtes absents, invalides ou inexacts. |

Le cap par réponse est **256 Kio**; le cumul de scan est **1/2/4/8 Mio**
pour `unknown`/`constrained`/`low`/`moderate`/`capable`, avec hard caps
respectifs **256 Kio** et **8 Mio**. L'indice mémoire est advisory et ne donne
pas la RAM libre. Le UTF‑8, le JSON et les formes de réponses attendues sont
validés strictement. Un body/reader absent échoue fermé. Une erreur de scan ne
remplace pas le catalogue, les grants ou le contexte directs précédents.

Priorité retenue **I=8, A=10, E=4, S=20**. Aucun paquet ni code externe n'est
ajouté. Wiki ciblé **30/30**; Phase 4 **206/206 sur 12 fichiers**;
`tools/run_validation.py` **6/6 PASS** (P3 135, calendrier 23, Phase 4 206,
Preview 61, Phase 5 sûre 27, audit permissions 8; comptes distincts).
`node --check` de l'application et des tests, ainsi que `git diff --check`,
passent. BrowserOS est **BLOQUÉE/NON EXÉCUTÉE** : après HTTP 521 sur
`guuu.fr`, aucune requête supplémentaire n'a été envoyée. Aucun runtime
Peergos, grant, secret, S3, service ou média n'a été touché; les tests client
ne prouvent aucun plafond serveur. AnythingLLM n'est pas configuré. Voir
[`QA_CYCLE84.md`](QA_CYCLE84.md).

## Cycle 85 — limites cumulatives du scan Wiki multi-grants

### Audit et comparaison

Le scan partageait déjà un budget d’octets entre les listings, mais chaque
appel à `scanGrant()` remettait ses compteurs de dossiers et de notes à zéro.
Un rafraîchissement qui combinait plusieurs grants pouvait donc dépasser les
limites de 800 dossiers et 4 000 notes. Le scan d’un grant choisi et celui d’un
dossier direct sont des opérations distinctes et gardent leur budget propre.

| Source primaire | Constat utilisé | Décision et limite |
|---|---|---|
| [OWASP API Security Top 10 — API4:2023, Unrestricted Resource Consumption](https://api-security.owasp.org/editions/2023/en/0xa4-unrestricted-resource-consumption/) | Le risque inclut les limites absentes ou inadaptées du nombre d’opérations par requête et de résultats retournés; OWASP recommande des limites de taille, de fréquence et de résultats. | Appliquer une enveloppe de dossiers et de notes à toute l’opération `refresh()`, car elle agrège plusieurs grants. OWASP ne fixe pas de seuil universel; les routes Peergos restent hors de contrôle de ce dépôt. |
| [MDN — Using the Fetch API](https://developer.mozilla.org/en-US/docs/Web/API/Fetch_API/Using_Fetch) | Le corps Fetch est un flux; MDN décrit le traitement incrémental comme plus économe en mémoire que le tamponnage complet. | Conserver les listings séquentiels, le budget d’octets déjà partagé et ajouter les deux compteurs au même objet de scan; aucun nouveau mécanisme de buffer ni de dépendance. |

### Priorisation et contrat retenu

Priorité : **I=8, A=10, E=3, S=(I×A)/E=26,7**. Les plafonds conservés
sont **800 dossiers** et **4 000 entrées Markdown** par scan complet. Le
compteur de notes couvre les entrées de catalogue de tous les grants; le
4 001e fichier Markdown provoque un échec avant son ajout. Le 4 000e est
accepté si aucun autre fichier ne suit, y compris si d’autres dossiers vides
doivent être examinés. Le compteur de dossiers s’arrête avant la requête du
801e dossier. Les erreurs ne publient aucun résultat partiel et préservent les
grants, le catalogue et le contexte direct précédents. Ces limites sont des
plafonds côté client; elles ne prouvent aucun quota du Service Worker ou du
stockage Peergos.

Les régressions synthétiques vérifient 800 dossiers cumulés et l’absence du
801e GET, le cas exact de 4 000 notes sur deux grants, le rejet de la 4 001e
et l’atomicité des états. Chaque réponse de fixture reste sous 256 Kio et le
cumul de fixture sous le budget conservateur de 1 Mio. Wiki ciblé **32/32**;
Phase 4 **208/208 sur 12 fichiers**; `tools/run_validation.py` **6/6 PASS**
(P3 135, calendrier 23, Phase 4 208, Preview 61, Phase 5 sûre 27, audit
permissions 8; comptes de suites distincts). `node --check` et
`git diff --check` PASS.

BrowserOS est **BLOQUÉE/NON EXÉCUTÉE** : un essai antérieur de `guuu.fr` a
retourné HTTP 521 et aucune requête supplémentaire n’a été faite. Aucun
serveur Peergos, grant réel, stockage S3, secret ou média utilisateur n’a été
touché. Les sources guident l’enveloppe locale; elles ne valident pas la
disponibilité ou les limites du service Peergos. Voir [`QA_CYCLE85.md`](QA_CYCLE85.md).

## Cycle 86 — sérialiser les actions de scan Wiki

Le Cycle 85 partageait les plafonds de dossiers et de notes au sein d’un
rafraîchissement, mais chaque clic créait un budget indépendant. Les actions
Actualiser, Ouvrir un dossier et Autoriser l’écriture pouvaient donc lancer
plusieurs scans concurrents depuis la même interface. Le scan d’un dossier
passé dans `?path=` pouvait également se chevaucher avec les actions après le
chargement de la page.

| Source primaire | Constat utilisé | Décision et limite |
|---|---|---|
| [OWASP API Security Top 10 — API4:2023, Unrestricted Resource Consumption](https://api-security.owasp.org/editions/2023/en/0xa4-unrestricted-resource-consumption/) | Le risque inclut les opérations répétées ou groupées qui multiplient le coût; OWASP recommande de limiter la fréquence d’interaction et le nombre d’opérations. | Sérialiser ces actions dans une instance Wiki afin qu’un scan en attente ne puisse pas être doublé par un autre clic. OWASP ne fixe pas de seuil universel et ne fournit pas de verrou inter-onglets. |

Le garde d’une instance couvre le picker et tout le scan associé, le
rafraîchissement multi-grants et l’indexation d’un dossier direct. Les trois
boutons sont désactivés pendant l’opération; le message `role=status` annonce
l’état et la liste expose `aria-busy`. Les valeurs disabled précédentes sont
restaurées dans `finally`, y compris quand le picker est annulé ou une requête
échoue. L’ouverture directe d’une note Markdown ne lance pas un scan de dossier
et reste hors de ce garde.

Priorité retenue **I=8, A=10, E=3, S=26,7**. Quatre régressions synthétiques
avec promises différées vérifient l’entrée directe concurrente, les clics
répétés, l’annulation du picker et l’échec d’un listing; aucune requête doublée
ne part et le garde est libéré aux sorties attendues. La suite Wiki passe
**36/36**; `tools/run_validation.py` passe **6/6 suites**. `node --check` et
`git diff --check` passent.

BrowserOS MCP était prêt (ensure-running : 25 outils annoncés), mais la revue
de page est **BLOQUÉE/NON EXÉCUTÉE** : une visite antérieure de `guuu.fr` a
retourné HTTP 521 et aucune nouvelle navigation/requête n’a été faite. Aucun
service Peergos, grant, S3, secret ou média n’a été touché. Le garde agit dans
une instance de page; plusieurs onglets indépendants ne partagent pas son état
et aucune limite CPU globale de l’OS n’est garantie. Voir
[`QA_CYCLE86.md`](QA_CYCLE86.md).

## Cycle 87 — réponses réseau tardives dans le Wiki

L’ouverture d’une note pouvait être lancée plusieurs fois sans attendre les
lectures précédentes. Une réponse lente pouvait ensuite remplacer la note
choisie plus récemment. Les sauvegardes prenaient bien le corps initial pour
leur requête, mais marquaient toujours l’éditeur courant comme propre après le
retour réseau, même si son contenu ou la note courante avait changé. Les clics
répétés pouvaient aussi lancer plusieurs PUT/POST identiques.

| Source primaire | Constat utilisé | Décision et limite |
|---|---|---|
| [MDN — Using the Fetch API](https://developer.mozilla.org/en-US/docs/Web/API/Fetch_API/Using_Fetch) | `AbortController`/`AbortSignal` peuvent annuler un fetch ainsi que la consommation ultérieure de son corps; une lecture avortée rejette en `AbortError`. | Annuler au mieux une lecture devenue obsolète, et toujours vérifier un identifiant/version de requête avant d’appliquer sa réponse. Le signal ne prouve pas l’arrêt du Service Worker ou du serveur Peergos. |
| [MDN — AbortController.abort()](https://developer.mozilla.org/en-US/docs/Web/API/AbortController/abort) | L’appel peut arrêter un fetch, la consommation d’un corps de réponse ou un flux. | Garder l’annulation aux lectures; ne jamais annuler un PUT/POST une fois envoyé, car son issue distante peut être ambiguë. Un compteur de version reste nécessaire quand le signal est indisponible ou ignoré. |

Priorité retenue **I=9, A=10, E=4, S=(I×A)/E=22,5**. Les lectures utilisent
un identifiant monotone et un `AbortController` best-effort; seules la
sélection la plus récente et la version du document/éditeur peuvent mettre à
jour l’interface. Une édition pendant une lecture invalide cette ouverture.
`saveCurrent` et `saveAs` capturent le texte et les versions avant l’envoi,
refusent les doublons en vol et ne marquent propre que le même document si le
texte est toujours identique au snapshot. L’éditeur reste modifiable pendant
un PUT/POST; les nouvelles modifications restent donc marquées non
enregistrées. Aucun paquet n’est ajouté.

Les régressions synthétiques couvrent : résolution inverse des lectures A/B,
annulation et erreur tardive de A sans changement du statut de B, édition
pendant PUT/POST, ouverture de B pendant le PUT de A, et clics répétés sans
requête supplémentaire. Wiki **41/41**; Phase 4 **217/217 sur 12 fichiers**;
`tools/run_validation.py` **6/6 suites PASS** (P3 135, calendrier 23, Phase 4
217, Preview 61, Phase 5 sûre 27, audit de permissions 8; comptes de suites
distincts). `node --check` de l’application et des tests, ainsi que
`git diff --check`, passent.

BrowserOS est **BLOQUÉE/NON EXÉCUTÉE** : aucun nouvel accès à `guuu.fr` après
HTTP 521 antérieur. Les tests réseau sont synthétiques; aucune session
Peergos ni conséquence d’annulation dans son Service Worker réel n’a été
vérifiée. Voir [`QA_CYCLE87.md`](QA_CYCLE87.md).

## Cycle 88 — attente d’une sauvegarde Wiki précédente

Le Cycle 87 sérialise les PUT sur une page pour éviter les écritures
concurrentes. Quand l’enregistrement de la note A est encore en cours et que
l’utilisateur ouvre B, le bouton d’enregistrement de B reste temporairement
désactivé. L’interface indiquait auparavant « Écriture autorisée » et pouvait
laisser `aria-busy` sur le bouton de B, sans expliquer ce délai.

| Source primaire | Constat utilisé | Décision et limite |
|---|---|---|
| [W3C WAI-ARIA 1.2 — `status`](https://www.w3.org/TR/wai-aria-1.2/) | `status` est une région live pour un message d’information; elle annonce poliment sans déplacer le focus. | Utiliser une région dédiée pour signaler le début et le résultat des PUT/POST devenus des écritures en arrière-plan, sans écraser le statut de navigation ni déplacer le focus. |
| [W3C WCAG Technique ARIA22 — `role=status`](https://www.w3.org/WAI/WCAG21/Techniques/aria/ARIA22) | Les mises à jour annoncées comme statut sont perceptibles avec les technologies d’assistance sans que l’utilisateur doive déplacer le focus. | Présenter séparément l’attente d’un PUT antérieur et l’état dirty de B; la technique d’implémentation ne prouve pas une compatibilité avec tous les lecteurs d’écran. |

Priorité retenue **I=6, A=10, E=2, S=(I×A)/E=30**. Le single-flight des PUT
reste global à la page. Si le PUT vise une autre version du document, le mode
de sauvegarde de B annonce qu’une sauvegarde précédente est en cours; le
bouton de B n’hérite pas de `aria-busy`. Les modifications apportées à B
pendant l’attente restent signalées comme non enregistrées. À la réussite ou
à l’échec du PUT de A, le contrôle et le mode de B reviennent à l’état réel
propre ou dirty de B; le callback de A ne remplace ni son contenu ni le statut
de la note courante. Aucun backend, schéma ou stockage n’est modifié.

Tests Wiki **43/43**; Phase 4 **219/219 sur 12 fichiers**;
`tools/run_validation.py` **6/6 suites PASS** (les régressions sont incluses
dans Phase 4). `node --check` sur l’application et le test Wiki, et
`git diff --check` PASS.

BrowserOS MCP était prêt (25 outils), mais `tabs list` n’a trouvé aucune page
du projet déjà ouverte. Aucune navigation ni rechargement n’a été tenté;
la revue BrowserOS est **BLOQUÉE/NON EXÉCUTÉE** après l’HTTP 521 antérieur.
Les onglets utilisateur sans rapport sont restés intacts. Aucun Peergos réel,
service, grant, S3, secret ou média utilisateur n’a été touché. Voir
[`QA_CYCLE88.md`](QA_CYCLE88.md).

## Cycle 91 — bornes du cache privé du Media Center

`readData()` utilisait `Response.json()` directement sur le catalogue et la
progression privés. Le scanner limite ses résultats à 10 000 éléments, mais
cette borne n’impose aucune limite à la taille reçue ni au parsing. Le
simulateur Preview plafonne déjà son propre store JSON à 1 Mio; ce n’est pas
une garantie de taille pour Peergos.

| Source primaire | Constat utilisé | Décision et limite |
|---|---|---|
| [Documentation Peergos — Custom Apps](https://book.peergos.org/features/apps.html) | Le store privé est documenté via GET/PUT, sans garantie documentée de Content-Length ou de flux pour `/data/`; le streaming décrit les fichiers de grant. | Appliquer une borne dans le client et ne pas déduire le comportement du store réel de la preview. |
| [MDN — `Navigator.deviceMemory`](https://developer.mozilla.org/en-US/docs/Web/API/Navigator/deviceMemory) | Mémoire totale approximative, prise en charge limitée; l’API ne mesure pas la mémoire libre. | Profils adaptatifs advisory avec un profil inconnu prudent et un hard cap; pas de promesse de budget OS. |
| [MDN — `Response.body`](https://developer.mozilla.org/en-US/docs/Web/API/Response/body), [MDN — `ReadableStream.cancel()`](https://developer.mozilla.org/en-US/docs/Web/API/ReadableStream/cancel) | Un body fetch est lisible en flux et peut être annulé. | Compter les octets reçus, annuler au-delà du budget; utiliser Content-Length seulement pour rejeter tôt une taille déclarée excessive. |

Priorité retenue **I=8, A=10, E=3, S=26,7**. Les caches ont maintenant des
plafonds adaptatifs (catalogue 8/8/16/24/32 Mio; progression 1/1/2/4/8 Mio),
avec hard cap catalogue 32 Mio, UTF‑8 strict, profondeur JSON maximale 64,
10 000 entrées au plus et 8 192 chunks au plus. Les PUT excessifs sont refusés
avant fetch et sans troncature. Le test représentatif de 10 000 entrées
compactes occupe ~4,24 Mio sous le profil inconnu. Aucun code externe n’est
repris. Limite restante : `JSON.stringify()` matérialise encore une chaîne
temporaire avant comptage; le précontrôle n’en fait pas une garantie de RAM
libre. Voir [`QA_CYCLE91.md`](QA_CYCLE91.md).

## Cycle 92 — réponses API du scan Media Center

`listGrants()`, les deux choix de grant et les listes de dossiers source ou
destination utilisaient encore `Response.json()` non borné. Les limites du
scanner s’appliquaient après que le navigateur avait déjà lu et désérialisé la
réponse d’un dossier.

| Source primaire | Constat utilisé | Décision et limite |
|---|---|---|
| [Documentation Peergos — Custom Apps](https://book.peergos.org/features/apps.html) | Les grants sont représentés en tableau et une liste de dossier par `{files, subFolders}`; aucune limite d’octets ou pagination n’est garantie par le contrat documenté. | Borner chaque réponse côté client sans présumer d’un cap serveur; n’utiliser que des listes complètes, jamais tronquées. |
| [MDN — `Response.body`](https://developer.mozilla.org/en-US/docs/Web/API/Response/body), [MDN — `ReadableStream.cancel()`](https://developer.mozilla.org/en-US/docs/Web/API/ReadableStream/cancel) | Un body fetch est un flux largement disponible qui peut être annulé. | Compter les octets reçus, annuler si le budget est dépassé et traiter Content-Length comme précontrôle seulement. |

Priorité retenue **I=9, A=10, E=3, S=30**. Budgets grants 256/256/512/768/1024 Kio et hard cap 1 Mio; listes 4/4/8/12/16 Mio et hard cap 16 Mio, du profil `unknown` à `>8 Gio`. Les grants sont limités à 4 096 entrées, chaque réponse de dossier à 10 000 fichiers et 5 000 sous-dossiers, avec profondeur JSON 8 et 8 192 chunks au plus. `listFolder()` et `listUploadFolder()` refusent les réponses excessives en lecture stricte progressive. L’échec garde le catalogue précédent et ne sauvegarde aucun scan partiel. Aucun code externe n’est repris. Les limites `deviceMemory` restent advisory; aucun cap serveur Peergos n’est démontré. Voir [`QA_CYCLE92.md`](QA_CYCLE92.md).

## Cycle 93 — sidecars metadata du Media Center

### Audit et bornes

Le scanner normalisait `metadata.json` seulement après avoir lu le texte complet
et appelé `JSON.parse()`. Les fichiers autorisés par le schéma incluent des
albums à 1 000 pistes; le producteur avait également laissé `source.id` non
borné. Une limite uniquement côté navigateur ne pouvait donc pas annoncer un
maximum schema-valid tant que ce champ restait illimité.

| Source primaire | Constat utilisé | Décision et limite |
|---|---|---|
| [Documentation Peergos — Custom Apps](https://book.peergos.org/features/apps.html) | Les fichiers des grants prennent en charge le streaming; la documentation ne promet pas Content-Length, taille maximale ni validation du sidecar. | Borner la lecture dans le client, compter les octets réels et ne pas supposer que le store impose ces limites. |
| [MDN — `Response.body`](https://developer.mozilla.org/en-US/docs/Web/API/Response/body), [MDN — `ReadableStream.cancel()`](https://developer.mozilla.org/en-US/docs/Web/API/ReadableStream/cancel) | Le corps Fetch est un flux lisible qui peut être annulé. | Lire strictement en UTF‑8, annuler dès le dépassement; Content-Length reste un précontrôle. |

Priorité retenue **I=9, A=10, E=4, S=22,5**. Les sidecars sont lus au fil
de l'eau, avec 4 Mio par fichier, profondeur 16, 8 192 chunks et budget
cumulatif de scan 8/8/16/24/32 Mio selon le hint `deviceMemory` (hard cap
32 Mio). Ce hint reste approximatif et n'indique pas la mémoire libre. Un
sidecar invalide ou trop gros seul conserve le média et son titre dérivé du nom;
si la limite cumulée est atteinte, le scan complet échoue et n'écrase pas le
catalogue précédent. Le producteur et le schéma limitent maintenant les IDs
source textuels à 255 caractères tout en conservant les IDs entiers. La
construction schema-valid avec 1 000 pistes aux limites textuelles mesurées
fait 2 501 996 octets (~2,386 Mio); une version compacte fait 101 907 octets.
Le cap de 4 Mio conserve donc le maximum d'album construit avec marge. Les
tests Phase 3 passent 193/193; Phase 5 ingestion ciblée 77/77;
`tools/run_validation.py` 6/6 PASS. Aucun code externe n'est repris. Voir
[`QA_CYCLE93.md`](QA_CYCLE93.md).

## Cycle 95 — tableaux Kanban privés et fichiers `.kanban`

Le tableau privé et les fichiers choisis étaient lus par `Response.json()`
sans borne avant parsing. La validation tronquait ensuite les cartes et champs
hors limite, de sorte qu’une sauvegarde ultérieure pouvait perdre silencieusement
des données. La Preview API plafonne le store `boards.json` à 1 Mio; cette
limite ne s’applique pas au service Peergos réel.

| Source primaire | Constat utilisé | Décision et limite |
|---|---|---|
| [Documentation Peergos — Custom Apps](https://book.peergos.org/features/apps.html) | Le store privé est exposé par GET/PUT, sans plafond d’octets ou garantie de streaming documentée. | Borne côté client; ne pas prendre le mock Preview comme preuve d’un plafond serveur. |
| [MDN — `Response.body`](https://developer.mozilla.org/en-US/docs/Web/API/Response/body), [`ReadableStreamDefaultReader.cancel()`](https://developer.mozilla.org/en-US/docs/Web/API/ReadableStreamDefaultReader/cancel) | Le corps Fetch est un flux lisible et son reader peut être annulé. | Lire UTF‑8 strictement, compter les octets reçus, et annuler au dépassement; Content-Length n’est qu’un précontrôle. |
| [MDN — `Navigator.deviceMemory`](https://developer.mozilla.org/en-US/docs/Web/API/Navigator/deviceMemory) | Valeur mémoire totale approximative, coarsie et limitée en prise en charge; elle ne mesure pas la mémoire libre. | Choisir un budget advisory avec profil `unknown` prudent et hard cap absolu; ne pas présenter cette valeur comme un quota RAM. |

Priorité retenue **I=8, A=10, E=3, S=26,7**. Les réponses sont bornées à
4/4/8/12/16 Mio selon `deviceMemory`, avec plafond absolu de 16 Mio, profondeur
JSON 16 et 8 192 fragments. Les tableaux acceptent au plus 30 colonnes et 500
cartes par colonne; les champs trop longs sont refusés sans troncature. Le
préflight de PUT/export mesure le JSON UTF‑8 avant la sérialisation finale et
empêche toute requête réseau au-delà du budget. Les erreurs de chargement
gardent la sauvegarde bloquée plutôt que d’écraser la source avec un tableau
vide. Les chaînes de parsing et le graphe `JSON.parse()` restent hors de toute
garantie de mémoire disponible. Voir [`QA_CYCLE95.md`](QA_CYCLE95.md).

## Cycle 96 — importations ICS et store privé de l’Agenda

L’import Peergos utilisait `Response.text()` avant de vérifier le plafond de
10 Mio; le store `calendar.json` utilisait `Response.json()` sans borne. Les
fichiers locaux passaient également par `File.text()`. La validation du nombre
d’événements arrivait après la lecture intégrale, et l’import ajoutait les
événements à l’état avant de connaître le résultat du PUT.

| Source primaire | Constat utilisé | Décision et limite |
|---|---|---|
| [Documentation Peergos — Custom Apps](https://book.peergos.org/features/apps.html) | Le store privé est exposé par GET/PUT, mais le contrat documenté ne promet ni taille maximale ni streaming. | Le client borne ses propres transferts et ne suppose pas de cap/runtime serveur. |
| [MDN — `Response.body`](https://developer.mozilla.org/en-US/docs/Web/API/Response/body), [`ReadableStreamDefaultReader.cancel()`](https://developer.mozilla.org/en-US/docs/Web/API/ReadableStreamDefaultReader/cancel) | Fetch expose les corps lisibles en flux; le reader peut être annulé. | Compter les octets reçus et interrompre au dépassement; Content-Length reste un précontrôle. |
| [MDN — `Navigator.deviceMemory`](https://developer.mozilla.org/en-US/docs/Web/API/Navigator/deviceMemory) | Valeur totale approximative et limitée en prise en charge; elle ne mesure pas la mémoire disponible. | Choisir un budget advisory avec profil inconnu prudent; hard cap de 10 Mio et aucune garantie de RAM libre. |

Priorité retenue **I=9, A=10, E=4, S=22,5**. Les réponses et fichiers ICS
sont lus en UTF‑8 strict, avec profils de 2/4/8/10 Mio et hard cap 10 Mio;
chaque réponse compte les octets réellement lus, accepte au plus 8 192 chunks
et est annulée au dépassement. Le picker JSON est limité à 64 Kio. Le store privé
est plafonné à 1 Mio, profondeur 64, 200 000 tokens structurels, 10 000
événements et 64 Kio par record. Les fuseaux sont limités à 100 et 1 Mio au
total. Les écritures préflightent chaque événement puis vérifient la taille
exacte; aucun PUT/export n’est émis si le budget est dépassé. Les événements et
fuseaux candidats ne remplacent l’état visible qu’après un PUT réussi; les
erreurs de chargement bloquent toute sauvegarde. Aucun code externe n’est repris.
Le simulateur Preview impose 1 Mio et des écritures atomiques, mais ce plafond
ne démontre pas la limite du store Peergos réel. Le décodage, le parsing ICS et
le graphe construit par `JSON.parse()` consomment toujours de la mémoire au-delà
des octets en transit. Voir [`QA_CYCLE96.md`](QA_CYCLE96.md).

## Cycle 97 — progression privée et sélecteur du Comic Reader

Le Comic Reader utilisait encore `Response.json()` sur le store privé et sur le
picker. Ces méthodes consommaient les bodies complets avant qu’une limite
applicative puisse s’appliquer.

| Source primaire | Constat utilisé | Décision et limite |
|---|---|---|
| [Documentation Peergos — Custom Apps](https://book.peergos.org/features/apps.html) | Les Custom Apps passent par des routes avec permissions; la documentation ne promet pas de plafond d’octets pour le store privé ni les réponses du picker. | Borne côté client, sans présenter les limites de la Preview comme un contrat Peergos réel. |
| [MDN — `Response.json()`](https://developer.mozilla.org/en-US/docs/Web/API/Response/json) | `json()` lit le body jusqu’à sa fin puis parse le texte. | Ne pas appeler `json()` avant un contrôle de taille; consommer le body progressivement. |
| [MDN — `Response.body`](https://developer.mozilla.org/en-US/docs/Web/API/Response/body), [`ReadableStream.cancel()`](https://developer.mozilla.org/en-US/docs/Web/API/ReadableStream/cancel) | Un body Fetch est lisible en flux et peut être annulé. | Compter les octets réels et annuler au dépassement; `Content-Length` n’est qu’un précontrôle. |

Priorité retenue **I=8, A=10, E=3, S=26,7**. Le store privé et le picker
utilisent chacun une limite fixe de **1 Mio**, alignée sur le plafond déjà
imposé au simulateur Preview, sans supposer un plafond de Peergos réel. Le
lecteur accepte au plus **8 192 chunks**, **150 000 tokens**, une profondeur
JSON de **16** pour la progression et de **4** pour le picker, et **10 000**
entrées. Le chemin mesure au plus **2 048 unités UTF‑16** et doit être absolu,
sans traversal, puis se terminer en `.cbz` ou `.zip`; la page de reprise reste
entre 0 et **1 999**, en cohérence avec le plafond existant de 2 000 planches.
Le store est lu en UTF‑8 strict. Seul un HTTP 404 représente un store absent;
toute autre réponse invalide empêche les PUT. Les sauvegardes sont mesurées en
UTF‑8 avant le réseau et jamais tronquées. Les listes picker invalides sont
refusées avant l’ouverture d’un fichier. Les tests ciblés passent **38/38**,
Phase 4 **297/297**, `tools/run_validation.py` **6/6 suites PASS**. Aucun code
externe n’est repris. Le buffer assemblé, `TextDecoder`, `JSON.parse()` et les
objets JavaScript consomment davantage que le seul Mio de données; les bornes
ne constituent pas un quota du heap ou de la RAM. Voir
[`QA_CYCLE97.md`](QA_CYCLE97.md).

## Cycle 98 — sélecteurs Peergos à réponse bornée

PDF Studio, Clip Studio et le catalogue média facultatif de l’Agenda lisaient
les sélecteurs via `Response.json()`, ce qui consommait tout le body avant
validation. Les trois réponses sont maintenant lues comme flux UTF‑8 stricts,
plafonnées à **64 Kio** et **1 024 chunks**. Le Content-Length sert seulement
de précontrôle; les octets réels déterminent le dépassement et causent alors
l’annulation du reader. La validation JSON limite la profondeur à 8; PDF et
Clip limitent à 128 tokens structurels, Agenda à 1 024. Les chemins sont
plafonnés à 2 048 unités UTF‑16 et validés avant téléchargement. PDF exige un
seul chemin `.pdf`; Clip refuse les sélections multiples, garde la source
actuelle lors d’une annulation/erreur, libère l’ancienne source uniquement
après validation du nouveau chemin, et affiche correctement les noms Unicode
sans décoder l’URL. Agenda accepte zéro ou un grant et ne lit pas le catalogue
si le picker est invalide. Aucun JSON non borné de fallback n’est utilisé.

Priorité retenue **I=8, A=10, E=3, S=26,7**. PDF ciblé **24/24**, Phase 4
**122/122**, catalogue Agenda **39/39**, `tools/run_validation.py` **6/6 suites
PASS**; node-check et diff-check passent. L’audit Preview/backend/DB n’a
confirmé aucune lacune de contrat serveur ou schéma nécessitant une modification.
Le mock renvoie une sélection PDF de fixture ou `[]` pour les autres pickers;
ses réponses ne prouvent pas les limites Peergos réelles. Aucun code externe
n’est repris. Le body borné ne garantit pas le heap total après assemblage,
décodage et `JSON.parse()`. BrowserOS est **BLOQUÉE / NON EXÉCUTÉE** après
l’échec HTTP 521 antérieur; aucun runtime, grant réel, S3, secret ou média
utilisateur n’a été touché. Voir [`QA_CYCLE98.md`](QA_CYCLE98.md).


## Cycle 99 — lectures texte Media Center bornées

`PeergosClient.readFile()` utilisait `Response.text()` pour chaque chemin qui
ne se terminait pas par `metadata.json`. Le scanner actuel ne demande que les
sidecars, mais le client exposé acceptait tout chemin relatif; un appel futur
pouvait donc matérialiser un texte sans aucune borne.

| Source primaire | Constat utilisé | Décision et limite |
|---|---|---|
| [MDN — `Response.text()`](https://developer.mozilla.org/en-US/docs/Web/API/Response/text) | La méthode consomme la réponse jusqu’à la fin avant de renvoyer le texte. | Remplacer la voie de lecture entière par le flux `Response.body` et compter les octets avant de les conserver. |
| [MDN — `Response.body`](https://developer.mozilla.org/en-US/docs/Web/API/Response/body), [ReadableStream `cancel()`](https://developer.mozilla.org/en-US/docs/Web/API/ReadableStream/cancel) | Le body peut être consommé progressivement et son reader annulé. | Précontrôle `Content-Length`, compteur runtime, annulation au dépassement; le header seul ne constitue pas une garantie. |
| Cycle 93 — sidecars Media Center | `metadata.json` dispose déjà d’un hard cap de 4 Mio, d’UTF‑8 strict et d’une profondeur JSON limitée à 16. | Réutiliser le lecteur borné pour les autres textes sans changer le contrat des métadonnées ni `fileUrl()` binaire. |

Priorité retenue **I=6, A=10, E=2, S=30**. Toute lecture texte de
`readFile()` passe par `boundedResponseText()`, avec un hard cap de **4 Mio**,
validation de `maxBytes`, UTF‑8 strict, `Content-Length` en précontrôle seulement,
compte réel et annulation. Le flux accepte au plus **8 192 chunks**. Le chemin
`metadata.json` conserve son budget, son parse-depth de 16 et ses erreurs
dédiées; les autres textes ont des erreurs dédiées et ne sont pas interprétés
comme JSON. Les réponses exactes et les dépassements sont couverts par la Phase
3 (**202/202**); `tools/run_validation.py` passe **6/6**, node-check et
diff-check passent. Aucun changement backend/DB n’est requis : la Preview ne
consomme pas cette méthode. Les chaînes temporaires et le résultat décodé
peuvent augmenter le pic heap au-delà du nombre d’octets reçu; ce n’est pas un
quota mémoire système. BrowserOS reste BLOQUÉE/NON EXÉCUTÉE après HTTP 521; aucun
runtime Peergos, S3, grant réel, secret ou média utilisateur n’a été utilisé.
Voir [`QA_CYCLE99.md`](QA_CYCLE99.md).

## Cycle 100 — progression privée isolée par grant

Le Media Center indexait `watch-progress.json` par chemin relatif. Deux dossiers
accordés pouvaient contenir le même chemin et alors partager ou écraser leur
checkpoint. La clé v2 utilise une empreinte SHA‑256 en mémoire du séparateur de
domaine et de l’identifiant du grant, puis le chemin relatif. Elle ne contient
ni l’identifiant brut ni une URL; les octets média ne sont jamais lus ou
hachés. Le cache évite de recalculer la portée pendant la session. Les clés
legacy peuvent alimenter l’UI uniquement si le propriétaire unique est
démontré; en multi-grants il faut un scan complet atomique frais, jamais une
liste d’identifiants provenant du cache. Les cas incomplets/ambigus échouent
fermés.

La source primaire [MDN — `SubtleCrypto.digest()`](https://developer.mozilla.org/en-US/docs/Web/API/SubtleCrypto/digest)
décrit SHA‑256, l’exigence d’un contexte sécurisé et l’absence d’entrée en
streaming. Le choix reste adapté ici car l’entrée est un identifiant court,
calculé une fois par grant; il ne s’agit pas de hacher un fichier média. Aucun
code externe, dépendance ou CDN n’est repris.

Priorité retenue **I=8, A=10, E=4, S=20**. Phase 3 **209/209** et
`tools/run_validation.py` **6/6 suites PASS**; node-check/diff-check PASS. Les
audits backend/DB n’ont relevé aucune contrainte de schéma/route à changer : le
preview conserve `{items:{...}}`, borne le JSON de progression à 1 Mio et
effectue des écritures atomiques. BrowserOS passe sur un aperçu loopback
synthétique pour la reprise legacy mono-grant; la double carte UI multi-grants
n’est pas exposée par le mock et reste vérifiée par Phase 3. Aucun lecteur ni
PUT de progression pendant la revue. Les détails de CORS, du scan synthétique,
des limites et de la purge sont dans [`QA_CYCLE100.md`](QA_CYCLE100.md).

## Cycle 101 — expliquer le refus de lecture automatique

L’appel à `HTMLMediaElement.play()` ne garantit pas que la lecture démarre : sa
Promise peut être rejetée par une politique navigateur ou système, notamment
avec `NotAllowedError`. Le [guide MDN sur `play()`](https://developer.mozilla.org/en-US/docs/Web/API/HTMLMediaElement/play)
recommande de mettre l’interface en cohérence avec la Promise et rappelle que
les navigateurs plus anciens peuvent ne rien retourner. Le billet [Chrome for
Developers sur l’autoplay](https://developer.chrome.com/blog/autoplay/) décrit
le refus `NotAllowedError` quand l’utilisateur n’a pas encore donné le geste
requis. La pratique retenue est d’expliquer l’action native à effectuer, sans
relancer, muter ou supposer une politique d’autoplay.

Le message accessible apparaît seulement pour le média/session toujours actifs
et reste visible jusqu’au vrai événement `play`. `AbortError`, les rejets
obsolètes et les erreurs génériques de `play()` ne créent pas un état de succès
ou d’échec média; le gestionnaire `onerror` garde son chemin codec. La
progression n’est pas écrite avant `play`, même par le timer, `pause`, `ended`,
`timeupdate` ou `pagehide`. L’audit Preview/backend/DB n’a trouvé aucune
modification serveur ou schéma requise.

Priorité retenue **I=7, A=10, E=2, S=35**. Phase 3 ciblée et complète :
**220/220 PASS**; `tools/run_validation.py` : **6/6 suites PASS**;
node-check et diff-check PASS. BrowserOS revue **UI-only** sur preview
synthétique loopback : source neutralisée, `play()` stubé pour rejeter
`NotAllowedError`, événement `loadedmetadata` injecté afin d’isoler l’interface.
Le message exact est visible, `video.controls=true`, `PROGRESS_PUTS=0`,
`CATALOG_PUTS=2` (scans synthétiques) et `watch-progress.json` est inchangé.
Cette preuve ne valide ni une vraie politique navigateur, ni décodage/lecture
du codec, ni le pipeline média. Serveur et données temporaires arrêtés/purgés;
aucun domaine public, runtime Peergos, grant réel, S3, secret, appareil ou
média utilisateur utilisé. Voir [`QA_CYCLE101.md`](QA_CYCLE101.md).

## Cycle 103 — refuser les stores privés trop gros avant allocation

`writeData()` contrôlait la taille après `JSON.stringify()`, qui matérialisait
donc déjà toute la chaîne d’un catalogue hors budget. Le préflight interne
compte maintenant la taille UTF‑8 JSON avant de créer cette chaîne, s’arrête au
premier dépassement du budget et ne lance aucun PUT. Il n’énumère pas de liste
illimitée de clés : le parcours est limité à 64 niveaux et 500 000 nœuds/
propriétés, refuse les getters, prototypes et valeurs spéciales non prises en
charge, et échoue fermé sur les cycles. Pour les objets plain JSON acceptés,
l’ordre des propriétés, l’omission de `undefined`/fonction/symbol dans un objet,
`null` dans un tableau, les nombres non finis, les échappements, les paires et
surrogates isolés gardent la sérialisation JSON précédente. Aucun serveur,
schéma ou dépendance n’a changé.

Les références primaires [MDN — `JSON.stringify()`](https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Global_Objects/JSON/stringify)
et [MDN — `TextEncoder.encodeInto()`](https://developer.mozilla.org/en-US/docs/Web/API/TextEncoder/encodeInto)
ont servi à vérifier le comportement JSON et à comparer une piste d’encodage
native. `encodeInto()` n’est pas utilisé dans la solution retenue; le comptage
est fait sans buffer ou CDN supplémentaire.

Priorité retenue **I=8, A=10, E=3, S=26,7**. Phase 3 : **235/235 PASS**;
`tools/run_validation.py` : **6/6 suites PASS**; node-check et diff-check
PASS. Le diagnostic local synthétique compare trois écritures de catalogue
de **4 660 011 octets**, après un échauffement : stringify+compteur legacy
**63 389 µs CPU** au total contre préflight+stringify+mock PUT **464 548 µs**,
soit **7,33×** et environ **155 ms par écriture** dans cet environnement.
Il mesure le coût CPU (pas un seuil ni le temps mural), et un PUT réseau réel
peut ajouter d’autres coûts. Pour un refus synthétique de **8 388 651 octets**
contre un budget de 8 MiB, l’essai séparé a relevé après GC environ **16 771 048
octets** de heap retenu avec la chaîne complète legacy et **16 368 octets**
avec le refus préflight; le préflight a donné `PRIVATE_DATA_TOO_LARGE` et
**0 PUT**. Ce heap retenu n’est pas une mesure du pic RSS ou du heap transitoire.

Le préflight est synchrone : il peut bloquer le fil UI autour de 155 ms pour
la fixture 4,66 MB sur cette machine. Le coût CPU total reste élevé; le choix
retient la protection contre l’allocation d’une chaîne hors budget parce que
les écritures de catalogue/progression sont ponctuelles. Un yield asynchrone
permettrait une mutation concurrente entre mesure et sérialisation; figer ou
copier tout l’objet ajouterait une allocation contraire à la cible. Une future
optimisation devra préserver cette stabilité et fournir une comparaison
reproductible. Les valeurs custom, getters, dates, `toJSON`, BigInt, cycles et
prototypes non standards sont volontairement refusés plutôt que devinés.

Audits backend/DB : Preview borne déjà son corps JSON et écrit atomiquement;
aucune migration ni changement serveur justifié, mais cela ne démontre pas une
limite équivalente du runtime Peergos réel. BrowserOS **NON EXÉCUTÉE** car le
jalon ne modifie pas l’interface; aucun runtime, grant réel, S3, secret,
domaine, appareil ou donnée média utilisateur n’a été utilisé. Voir
[`QA_CYCLE103.md`](QA_CYCLE103.md).

## Cycle 104 — snapshots immuables de progression

L’ancien chemin de `queueProgressSave()` clonait l’état complet par
`JSON.stringify()` puis `JSON.parse()` avant que `writeData()` effectue son
préflight et crée le corps réseau. Le nouveau chemin partage la référence
immuable déjà produite par les mises à jour de progression. Sur une fixture
synthétique de **5 000 entrées / 645 314 octets UTF‑8**, 10 captures par
stringify+parse ont consommé environ **50 ms CPU**; 100 000 captures par
référence, dans une mesure séparée, environ **3 ms CPU**. Les volumes
d’itérations diffèrent : aucun rapport de vitesse n’en est déduit.

Après GC, le couple chaîne+clone retenait environ **1,85 Mo** additionnels; la
référence retenait environ **144 octets** de plus. C’est du heap retenu après
GC, pas le pic RSS, et la fixture ne représente pas un upload ou une requête
Peergos. `writeData()` continue de parcourir l’objet pour le préflight puis de
créer la chaîne JSON du PUT; ce cycle supprime uniquement le clone intermédiaire
de progression. Phase 3 **235/235**, `tools/run_validation.py` **6/6**,
node-check et diff-check passent. Voir [`QA_CYCLE104.md`](QA_CYCLE104.md).

## Cycle 105 — audit du coût CPU du préflight JSON borné

Décision **NO-GO** pour retirer ou affaiblir `measurePrivateJsonWithinBudget()` :
`JSON.stringify()` avant vérification allouerait le document complet avant de
refuser les payloads trop gros. Aucun remplacement n’a démontré un gain CPU
tout en conservant la limite d’allocation et les protections getters,
`toJSON`, prototypes, cycles, profondeur/nœuds et octets UTF‑8.

Sur une fixture synthétique de **4 660 011 octets**, après échauffement,
`process.cpuUsage()` a mesuré trois anciens chemins stringify+comptage à
**60 847 µs CPU** au total contre **468 389 µs** pour le préflight+stringify+
`fetch` simulé (~20,3 ms contre ~156,1 ms par écriture). Un diagnostic séparé
sur 466 011 octets et 4 660 011 octets a observé respectivement environ 1,8 ms
contre 20,9 ms puis 20,8 ms contre 142,6 ms par écriture; ces mesures
indicatives Node dépendent de la machine, n’ont aucun seuil et ne décrivent ni
le navigateur ni Peergos réel. Le préflight reste synchrone et son coût peut
bloquer l’UI ~150 ms sur la grande fixture; le garde mémoire est conservé
jusqu’à ce qu’une méthode équivalente et mesurée soit disponible.

Phase 3 **235/235**, `tools/run_validation.py` **6/6 suites PASS**, node-check
et diff-check PASS. Audits Preview/backend/DB : plafond Preview 1 Mio et
écriture atomique, sans plafond équivalent prouvé pour Peergos runtime; aucun
changement backend ou DB requis. Voir [`QA_CYCLE105.md`](QA_CYCLE105.md).

## Cycle 106 — Évaluation documentaire du transport Cast

Cycle d’architecture seulement; aucun débit, CPU, mémoire ou appareil n’a été
mesuré. La documentation Google distingue le Web Receiver hébergé du Cast
Connect natif Android TV; la page officielle [Media messages](https://developers.google.com/cast/docs/media/messages) confirme le plafond point-à-point de 64 KBytes, qui ne constitue pas un transport média. RFC 8831 définit les Data Channels
SCTP/DTLS/ICE comme candidat de transport pair à pair; RFC 8827 laisse
l’authentification de l’identité attendue à l’application/appairage. Le W3C
`bufferedAmount` peut guider une contre-pression, mais ne mesure pas les buffers
OS/réseau/matériel. Samsung documente WebRTC pour le seul cas des apps cloud
gaming Game Mode (2022+/M85 et contraintes associées); ceci ne qualifie pas un
receiver Tizen générique. La documentation Apple consultée couvre le sender
AirPlay, pas un receiver tvOS générique. Aucune disponibilité n’est déclarée
impossible lorsque les sources ne la tranchent pas : ces cas restent à
vérifier par plateforme.

Décision : **NO-GO pour tout code Cast ou changement backend/DB** jusqu’à
réussite d’un prototype local synthétique mesurant les files/ressources,
vérifiant l’identité, les rejeux, l’expiration, la lecture progressive,
Range/seek et les codecs. Les deux appareils de référence ne sont pas utilisés.
Le plan proposé et ses seuils initiaux sont dans
[`AUDIT_CYCLE106_TESTS.md`](AUDIT_CYCLE106_TESTS.md); les références et la
décision consolidée sont dans
[`CAST_ARCHITECTURE_DECISION.md`](CAST_ARCHITECTURE_DECISION.md) et
[`QA_CYCLE106.md`](QA_CYCLE106.md).

Sources primaires : [Google Cast Web Receiver](https://developers.google.com/cast/docs/web_receiver), [Google Cast media messages](https://developers.google.com/cast/docs/media/messages), [Google Android TV Receiver](https://developers.google.com/cast/docs/android_tv_receiver/), [W3C WebRTC](https://www.w3.org/TR/webrtc/), [RFC 8831](https://www.rfc-editor.org/rfc/rfc8831.html), [RFC 8827](https://www.rfc-editor.org/rfc/rfc8827.html), [Samsung WebRTC cloud gaming](https://developer.samsung.com/smarttv/develop/guides/cloud_gaming/cg_implement_webapp.html), [Apple AirPlay sender](https://developer.apple.com/documentation/avfoundation/supporting-airplay-in-your-app).

## Cycle 107 — Spike synthétique de contre-pression Cast

`tools/cast_stream_spike.mjs` pompe un `ReadableStream<Uint8Array>` paresseux
vers un transport factice. La configuration par défaut plafonne le chunk à
256 Kio et la file applicative déclarée à 1 Mio; le helper attend une place
avant de lire le chunk suivant. Le test slow-receiver démontre qu’une file de
512 Kio pleine bloque la troisième lecture jusqu’au drain. Abort, close et
error pendant une lecture ou un `send()` suspendu annulent la source et font
rejeter la pompe.

`node --test tests/test_cast_stream_spike.cjs` passe **24/24**; les deux
`node --check` et `git diff --check` passent. La CLI
`node tools/cast_stream_spike.mjs --measure` transmet à la demande 16/64/256
Mio en 64/256/1024 chunks; durée observée 19,58/60,20/209,60 ms avec Node
v22.23.4. Les tests rapportent un RSS peak échantillonné de 68,8/101,0/102,9
Mio et un heap peak de 6,7/7,8/8,9 Mio. Les valeurs sont indicatives, incluent
le processus Node/harnais et n’ont aucun seuil; elles ne prouvent pas un
plafond système ni le comportement d’un RTCDataChannel.

Deux exécutions CLI indépendantes ont échantillonné des pics RSS de
70,1–70,4 / 93,1–94,7 / 95,2–95,8 Mio et heap de 5,0 / 5,1–5,9 / 5,1–5,6
Mio pour 16/64/256 Mio. La variation entre le CLI et le harnais confirme que
ces chiffres servent uniquement de diagnostic, pas de plafond ou de mesure
exhaustive du pic.

Ce helper n’est ni dans le chemin produit ni branché à Peergos. Aucune API,
DB, stockage Cast, UI, navigateur, TV, service ou média utilisateur n’a été
touché. L’ordre byte-exact du flux est testé; aucun framing/numéro de séquence
externe n’est défini. La lecture `Response.body` déployée, l’identité et le
transport E2EE, le seek, les codecs et la mémoire hors du processus restent
non validés. Décision **NO-GO** pour l’activation Cast. Voir
[`QA_CYCLE107.md`](QA_CYCLE107.md) et
[`CAST_ARCHITECTURE_DECISION.md`](CAST_ARCHITECTURE_DECISION.md).
