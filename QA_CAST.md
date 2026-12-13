# Phase Cast — état d’intégration et limites

## Décision

**Le streaming distant avec un grant Peergos est bloqué pour Google Cast,
AirPlay et Samsung Smart View.** La tranche livrée est une UI locale de
blocage, explicative et accessible. Le bouton « Diffusion TV indisponible » reste
désactivé. Les lecteurs vidéo et audio refusent la lecture distante native afin
que leurs contrôles intégrés ne contournent pas la décision. La lecture locale,
ses checkpoints de progression et les pistes VTT restent disponibles.

La documentation WebKit dit qu’AirPlay a besoin d’une URL de lecture unique
accessible au receiver et permet de poursuivre si le téléphone est éteint. La
route actuelle d’un fichier Peergos dépend au contraire du service worker de
la Custom App et du contexte Peergos parent. Le receiver TV n’a pas ce service
worker/grant. Transmettre cette route au téléviseur divulguerait une capacité
privée sans preuve qu’elle soit utilisable. La phase ne crée donc ni URL
publique, ni relay/proxy, ni grant de receiver, ni configuration CSP/CDN.

## Sources officielles consultées

Ces documents décrivent des contrats ou exigences; aucun code, SDK ou bundle
n’a été repris.

| Plateforme | Source officielle | Ce qu’elle établit pour cette décision |
|---|---|---|
| Peergos Custom Apps | [Peergos — Custom Apps](https://book.peergos.org/features/apps.html) | Les requêtes d’une Custom App sont interceptées par son service worker et transmises au contexte Peergos parent, qui vérifie les permissions. Les fichiers d’un grant sont adressés par grantId et chemin relatif. |
| Google Cast Sender Web | [Google — Integrate Cast SDK into a Web Sender](https://developers.google.com/cast/docs/web_sender/integrate) | L’intégration demande le SDK Web Sender servi par gstatic.com; le Sender charge un média avec une contentId/URL. |
| Google Cast Receiver | [Google — Web Receiver Overview](https://developers.google.com/cast/docs/web_receiver) | Le Default Media Receiver n’exige pas l’enregistrement d’une app, mais le Sender lui charge une URL de média. Un receiver personnalisé doit être hébergé et enregistré. |
| WebKit AirPlay | [WebKit — How to use Media Source Extensions with AirPlay](https://webkit.org/blog/15036/how-to-use-media-source-extensions-with-airplay/) | AirPlay exige une URL de lecture dédiée que le téléviseur peut ouvrir; une source locale MediaSource ne suffit pas. L’exemple fournit une URL de rechange accessible à AirPlay. |
| Safari AirPlay | [Apple — Adding an AirPlay button to Safari media controls](https://developer.apple.com/documentation/webkitjs/adding_an_airplay_button_to_your_safari_media_controls) | Safari expose un picker de cible via l’élément média WebKit. Cela ne transforme pas à lui seul une route Peergos locale en source accessible au receiver. |
| Remote Playback | [W3C — Remote Playback API](https://www.w3.org/TR/remote-playback/) | Le navigateur peut utiliser le geste utilisateur pour permettre l’accès à un écran distant; un mode de transfert par URL peut transmettre la source au périphérique. Le standard ne donne pas au receiver le contexte de permission Peergos. |
| Samsung Smart View | [Samsung — JavaScript Sender App](https://developer.samsung.com/smarttv/develop/extension-libraries/smart-view-sdk/sender-apps/javascript-sender-app.html), [Getting Started](https://developer.samsung.com/smarttv/develop/extension-libraries/smart-view-sdk/getting-started.html), [Supported TVs](https://developer.samsung.com/smarttv/develop/extension-libraries/smart-view-sdk/supported-device/supported-tvs.html) | Le workflow a un Sender et un TV Receiver; le SDK JS déclare Chrome/Firefox/Opera et l’inventaire TV est borné, variable selon modèle/région. L’API complète exige notamment un App ID enregistré. |

## Ce que le dépôt vérifie

- peergos-client.js fabrique l’URL depuis un grant choisi; app.js affecte
  cette URL à l’élément HTML5. Aucun code local ne remet un grant ou une URL à
  Google/Samsung/Apple, et aucun receiver TV n’est dans le dépôt.
- Le markup ajoute un contrôle Cast désactivé avec une explication reliée par
  aria-describedby. Les deux éléments média déclarent
  disableRemotePlayback, controlslist=noremoteplayback et x-webkit-airplay=deny;
  la vidéo garde playsinline. Aucun SDK ou picker distant n’est chargé.
- La progression actuelle reste la progression du lecteur HTMLMediaElement;
  la suite locale vérifie les callbacks de pause/temps et l’attachement des
  pistes VTT. Aucune synchronisation avec un receiver n’est implémentée.

## Matrice navigateur/appareil

| BrowserOS / navigateur | Récepteur | État de cette phase | Résultat matériel |
|---|---|---|---|
| Chrome utilisé par BrowserOS Neo | Aucun | L’UI de blocage est testée automatiquement; aucune recherche de device ni connexion. | Pas de receiver utilisé. La revue BrowserOS de cette phase n’est pas incluse dans le test Node. |
| Safari/WebKit | Apple TV ou écran AirPlay | API documentée, mais bloquée pour les URL de grant actuelles; le picker n’est pas appelé. | Safari, version d’OS, modèle Apple TV et lecture réelle non testés. |
| Chrome/Sender Cast Web | Chromecast / Android TV avec Cast | Bloqué: SDK gstatic absent et receiver non autorisé à lire le grant. | Version de Chrome, modèle/firmware et receiver non testés. |
| Chrome/Firefox/Opera Smart View | Samsung TV | Bloqué: aucun sender/TV receiver/app ID; la liste officielle des modèles dépend de l’année et de la région. | Aucun modèle Samsung réel n’est disponible pour vérification. |
| Tout navigateur Remote Playback | Receiver compatible | Bloqué pour ce média: l’agent utilisateur peut devoir transmettre la source URL au périphérique. | Aucun appareil distant ni URL privée transmis. |

Les limites Android TV et Samsung ne sont pas interprétées comme une couverture
universelle. Les validations de navigateur de cette phase sont des assertions
sur le markup local, pas une preuve de compatibilité OS ou matériel.

## Précondition d’une suite E2EE

Un receiver doit être un appareil explicitement approuvé et appairé, avec son
propre identifiant cryptographique. Une architecture à étudier doit définir un
geste d’approbation clair, un canal de session chiffré et authentifié jusqu’au
receiver, un jeton éphémère limité au média/session, l’arrêt/révocation à la
déconnexion, un transport borné qui préserve seek et progression et une
protection contre la fuite par logs/analytics. Le receiver déchiffrerait comme
un nouvel endpoint choisi par l’utilisateur; le chiffrement Peergos ne se
prolongerait pas magiquement jusqu’à lui. Aucune de ces capacités n’existe ici.
Un relay LAN ou une nouvelle app TV nécessiterait une décision d’architecture
explicite avant l’implémentation.

## Validation automatisée

- node --test --test-name-pattern='Peergos player blocks remote playback' peergos-mediacenter/tests/phase3.test.cjs : **1/1 PASS**.
- La régression vérifie le contrôle désactivé et son texte accessible, les
  attributs de sécurité des médias, l’absence de SDK/picker externe, et la
  présence inchangée des hooks de progression et sous-titres.
- Aucun navigateur/serveur, grant, média utilisateur ou service Peergos n’a été
  utilisé dans ce worker. Le test ne valide ni AirPlay, ni Cast, ni Smart View
  sur matériel.

## Addendum Cycle 73 — découverte passive

L’autorisation ponctuelle de découverte a été exercée uniquement par trois
requêtes mDNS/DNS-SD multicast ciblées. Aucune annonce PTR/TXT n’a été reçue;
aucun téléviseur n’a été associé, commandé ou utilisé pour lire/transmettre un
média. Le protocole, le résultat nul et ses limites sont consignés dans
[`QA_CAST_DISCOVERY.md`](QA_CAST_DISCOVERY.md). Ce résultat n’établit pas
l’absence d’un appareil ou d’une capacité et ne change ni l’architecture ni
l’interface Cast.
