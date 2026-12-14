# Cast multiplateforme — revue d’architecture et de sécurité

La décision d’architecture formelle du Cycle 102 est documentée dans
[`CAST_ARCHITECTURE_DECISION.md`](CAST_ARCHITECTURE_DECISION.md) : le cast
natif direct reste interdit pour les médias Peergos; un receiver applicatif
E2EE par plateforme est la cible proposée, mais son implémentation est
**BLOQUÉE** par l’absence de capability receiver Peergos, de protocole de clés
approuvé et de validation transport/plateformes. Les garde-fous ci-dessous
restent en vigueur jusqu’à la levée de ces blocages.

Le Cycle 106 confirme un **NO-GO pour l’implémentation actuelle**. WebRTC
DataChannel reste un candidat de prototype, pas une architecture qualifiée :
la négociation DTLS ne remplace pas l’approbation du receiver, la contre-
pression ne plafonne pas seule tous les buffers et le support est encore
inconnu pour chaque player visé. Les conclusions plateforme sont strictes :
Google Cast utilise un receiver distinct et ses messages point-à-point sont
limités à 64 KiB; Cast Connect nécessite une app native Android TV; la
documentation AirPlay consultée décrit le sender, sans prouver un receiver
tvOS générique; Samsung documente WebRTC dans les conditions Game Mode cloud
gaming 2022+/M85, sans que cela prouve un receiver média DataChannel générique.
Les détails, sources et critères de reprise figurent dans
[`CAST_ARCHITECTURE_DECISION.md`](CAST_ARCHITECTURE_DECISION.md), et les audits
indépendants dans les rapports Cycle 106.

## Décision

Le cast complet vers Google Cast, Apple TV/AirPlay et Samsung TV est **bloqué** par la frontière d’accès de la Custom App Peergos.

La seule tranche sûre dans l’application actuelle est une explication d’interface qui indique que la diffusion distante n’est pas prise en charge pour ce média, tandis que le transport distant reste désactivé. Ne pas ouvrir de picker, ne pas détecter les appareils, ne pas appeler l’API Remote Playback, ne pas transmettre l’URL Peergos.

WebKit documente qu’AirPlay exige une URL de lecture unique et peut continuer après l’arrêt du téléphone; pour les sources MediaSource/MSE, son exemple exige une source alternative lisible par l’AirPlay receiver. L’URL actuelle du lecteur est une route Peergos qui dépend du Service Worker de la Custom App et du contexte parent Peergos. Le téléviseur ne possède pas ce contexte. Le picker natif ne transforme donc pas ce route en accès Peergos et ne rend pas sa transmission sûre. Une URL alternative accessible par le receiver serait une nouvelle capacité de lecture et doit être soumise à une décision d’architecture et un consentement explicites avant toute implémentation.

Aucun adaptateur Google Cast ou Samsung Smart View, proxy média, lien public, changement CSP, compte de service, partage de grant/clé/URL privée, ou détection d’appareil n’est autorisé par cette décision.

La sonde mDNS ponctuelle et passive des deux téléviseurs repères est documentée
dans [`QA_CAST_DISCOVERY.md`](QA_CAST_DISCOVERY.md). Elle n’autorise ni une
découverte périodique dans l’application, ni l’ouverture d’une session, ni le
contrôle ou la lecture d’un média.

## Éléments de preuve

### Documentation officielle

- La [documentation Custom Apps Peergos](https://book.peergos.org/features/apps.html) indique que les requêtes de l’app sont interceptées par un Service Worker, transférées au contexte parent Peergos et vérifiées avec les permissions et grants. Les apps tournent sur un hôte isolé; les grants sont choisis et révocables par l’utilisateur.
- L’article WebKit [How to use Media Source Extensions with AirPlay](https://webkit.org/blog/15036/how-to-use-media-source-extensions-with-airplay/) indique qu’AirPlay exige une URL de lecture unique et peut continuer lorsque le téléphone est éteint. Son exemple fournit une autre URL au receiver AirPlay. Un route servi par le contexte Service Worker Peergos n’est pas cette URL accessible au téléviseur.
- Apple expose un picker natif avec [WebKit HTMLMediaElement](https://developer.apple.com/documentation/webkitjs/htmlmediaelement) et son guide [Adding an AirPlay button](https://developer.apple.com/documentation/webkitjs/adding_an_airplay_button_to_your_safari_media_controls); cela ne délègue pas au receiver un grant Peergos. Apple documente aussi le chiffrement AES pour le transport AirPlay dans [Deployment: AirPlay](https://support.apple.com/en-gb/guide/deployment/-dep9151c4ace/web). Le chiffrement du transport ne fait pas du téléviseur un client Peergos ni ne prolonge automatiquement l’E2EE jusqu’à ce client.
- Le [Google Cast Web Sender SDK](https://developers.google.com/cast/docs/web_sender/integrate) doit être chargé depuis `gstatic.com` et utilise `loadMedia` avec une URL de contenu. Le [Default Media Receiver](https://developers.google.com/cast/docs/web_receiver) évite l’enregistrement d’un receiver, mais charge cette URL. Un [Custom Web Receiver](https://developers.google.com/cast/docs/web_receiver/basic) est une app hébergée et enregistrée.
- Samsung Smart View demande un sender et un receiver TV dans son [guide de démarrage](https://developer.samsung.com/smarttv/develop/extension-libraries/smart-view-sdk/getting-started.html). Son [API JavaScript Sender](https://developer.samsung.com/smarttv/develop/extension-libraries/smart-view-sdk/sender-apps/javascript-sender-app.html) est limitée à Chrome, Firefox et Opera selon la documentation consultée; la couverture des [modèles de TV](https://developer.samsung.com/smarttv/develop/extension-libraries/smart-view-sdk/supported-device/supported-tvs.html) dépend de l’année et de la région. Le sender complet utilise un App ID délivré après publication Samsung selon le [guide Sender Apps](https://developer.samsung.com/smarttv/develop/extension-libraries/smart-view-sdk/sender-apps.html).
- Le brouillon [W3C Remote Playback](https://www.w3.org/TR/remote-playback/) exige une activation utilisateur et une permission pour utiliser un périphérique distant; le protocole est défini par l’agent utilisateur et le média peut être transmis par URL au receiver. Il avertit aussi que la disponibilité d’un écran réseau révèle une information sur l’environnement local.

Ces contrats ne prouvent pas que l’une de ces plateformes peut lire une URL de grant Peergos.

### Preuve dans le code local

- `peergos-mediacenter/assets/js/peergos-client.js` construit l’URL de lecture sous la forme de l’API `/folder/<grantId>/<chemin relatif>`; les requêtes fetch utilisent les credentials same-origin.
- `peergos-mediacenter/assets/js/app.js` affecte cette URL au `src` de l’élément HTML audio/vidéo. Le manifeste demande `READ_CHOSEN_FOLDER`; il ne déclare ni receiver TV ni accès distant.
- La route dépend donc du Service Worker et du contexte qui fait respecter le grant. Un téléviseur externe ne reçoit pas ce contexte. Exposer le `grantId` ou l’URL ne crée pas une permission Peergos et peut divulguer une capability.
- Le lecteur conserve les contrôles HTML5 et écrit la progression dans l’espace privé `watch-progress.json`. Cela ne prouve pas la synchronisation de la progression, du seek ou des pistes quand le lecteur est distant.
- La spécification du projet impose une CSP sans CDN et des dépendances locales. Elle n’autorise pas à ajouter le SDK Google externe ni à assouplir la CSP pour le charger.

### Matrice de décision

| Cible | Décision actuelle | Motif principal |
|---|---|---|
| Google Cast | **Bloqué** | SDK Web externe à `gstatic.com`; receiver lit une URL que l’appareil doit pouvoir récupérer, sans le contexte Peergos. Pas de partage de route privée ou de permission CSP. |
| Apple TV / AirPlay | **Bloqué pour la lecture distante de grants** | AirPlay exige une source URL lisible par le receiver; la route du lecteur passe par le Service Worker Peergos. Pas de picker ni de détection avant une conception d’accès dédiée. |
| Samsung Smart View | **Bloqué** | Sender + app receiver TV, App ID et modèles ciblés requis; le receiver ne possède pas le grant Peergos. Aucun SDK/licence ajouté ou validé. |
| Remote Playback API générique | **Désactivé pour les médias Peergos** | Le navigateur peut transmettre une URL au receiver; protocole et portée d’accès varient suivant l’agent utilisateur. |

Aucun appareil réel n’a été testé. La matrice ne prétend pas à une compatibilité universelle.

## Pré-requis d’une architecture E2EE de cast

L’ADR Cycle 102 définit la cible et précise les preuves encore manquantes.
Avant d’activer un receiver, les critères suivants doivent être définis et
validés :

1. **Appairage vérifiable** : l’utilisateur identifie et approuve le téléviseur; une session éphémère lie les appareils.
2. **Autorisation étroite et révocable** : le receiver obtient un accès propre, limité au média choisi et à durée minimale, par un chemin approuvé par Peergos. Il ne reçoit pas le grant de la Custom App ni un jeton de service partagé.
3. **Transport authentifié de bout en bout** : chiffrement et intégrité entre source et receiver appairé, expiration et révocation, sans relais tiers non approuvé. Si le navigateur expose le média en clair sur le LAN, cela forme une nouvelle frontière de confiance et n’est pas un cast E2EE.
4. **Contrôles synchronisés** : lecture, pause, arrêt, seek, sous-titres/pistes, reprise, progression, erreurs et fallback local définis, avec codecs testés côté receiver.
5. **Cycle de vie et tests réels** : révocation de l’appairage, appareils non compatibles et matrice par navigateur, version, modèle et région. Des tests de mocks ne valident pas ces appareils.

Le chemin direct consistant à transmettre au téléviseur l’URL actuelle ou une URL dérivée du grant reste bloqué jusqu’à une approbation explicite de cette architecture et à l’établissement du modèle d’autorisation.

## Vérification runtime

Aucun test AirPlay/Safari/Apple TV, Google Cast/Android TV ou Smart View/Samsung TV n’a été effectué. La compatibilité de la route Peergos en lecture distante, Range, codecs, sous-titres, transport, progression et reprise n’est pas vérifiée. Aucune URL privée, aucun grant, secret ou média n’a été transmis à une plateforme de cast.

## Provenance

Cette note compare les contrats/API officiels ci-dessus au code du Media Center. Aucun code fournisseur, bundle, licence ou dépendance tierce n’a été copié ou validé. Elle ne modifie ni stockage, ni backend, ni CSP et ne constitue pas un test runtime.
