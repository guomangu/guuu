# Cast multiplateforme — revue d’architecture et de sécurité

## Décision

Le cast complet vers Google Cast, Apple TV/AirPlay et Samsung TV n’est pas livrable depuis la Custom App actuelle tout en préservant les grants Peergos et la frontière E2EE. Aucun receiver externe ne possède le contexte de la page Peergos qui autorise la lecture.

La tranche sûre retenue pour l’interface est un adaptateur AirPlay natif dans Safari/WebKit, lié à l’élément HTMLMediaElement déjà en lecture. Il doit rester capability-gated, ne s’activer qu’après un consentement explicite et laisser le choix du périphérique au sélecteur système. Ce parcours remet le flux au périphérique choisi : ce périphérique devient un destinataire de confiance pour l’utilisateur. Le chiffrement Peergos ne s’étend pas automatiquement à ce téléviseur. Les docs Apple décrivent le chiffrement AES du transport AirPlay; cela ne remplace ni l’autorisation Peergos, ni la confiance dans l’appareil final. La compatibilité avec une URL de fichier servie par le Service Worker Peergos n’est pas établie sans Safari et un receiver réel.

Aucun adaptateur Google Cast ou Samsung Smart View, proxy média, lien public, changement CSP, compte de service, ou partage de grant/clé/URL privée avec Google/Samsung n’est autorisé par cette décision.

## Frontière d’accès Peergos

L’API actuelle construit l’URL depuis un `grantId` et un chemin relatif dans `peergos-mediacenter/assets/js/peergos-client.js`. `app.js` affecte cette URL au `src` de l’élément audio/vidéo. Le manifeste Media Center demande `READ_CHOSEN_FOLDER`; il ne délègue pas l’accès au téléviseur.

Selon la [documentation Custom Apps Peergos](https://book.peergos.org/features/apps.html), les requêtes de l’app sont interceptées par un Service Worker, transférées au contexte parent Peergos et validées à l’aide des permissions/grants de l’app. Les apps tournent sur un hôte isolé; les grants sont choisis et révocables par l’utilisateur. Un téléviseur qui reçoit uniquement l’URL construite ne possède ni ce Service Worker, ni le contexte parent de session, ni le consentement au grant. Il peut aussi être incapable de résoudre cette route. Exposer le `grantId` ou l’URL au receiver ne crée pas une autorisation sûre et peut divulguer une capability; le succès du fetch distant ne doit pas être présumé.

Le lecteur conserve déjà les contrôles HTML5 et écrit la progression dans l’espace privé `watch-progress.json`. Un transport natif qui continue à synchroniser `currentTime`, pause et fin peut réutiliser ces handlers; la synchronisation réelle des événements, sous-titres, recherche temporelle et reprise en mode distant nécessite un essai sur appareil. Aucun nouveau schéma de données ne résout l’autorisation du receiver.

## Matrice des options

| Cible | Contrat officiel observé | Décision pour cette Custom App |
|---|---|---|
| Google Cast | Le Web Sender SDK doit être chargé depuis `gstatic.com`; l’intégration utilise `loadMedia` avec une URL de contenu. Le Default Media Receiver évite l’enregistrement du receiver mais doit charger cette URL; un Custom Receiver est hébergé et enregistré. Voir [Web Sender](https://developers.google.com/cast/docs/web_sender/integrate), [Web Receiver](https://developers.google.com/cast/docs/web_receiver) et [Custom Web Receiver](https://developers.google.com/cast/docs/web_receiver/basic). | Bloqué sous la CSP sans ressources externes. Le receiver n’a pas le contexte grant/Service Worker. Ne pas assouplir la CSP ni transmettre la route privée pour contourner ce problème. |
| Apple TV / AirPlay dans Safari | WebKit expose le picker natif sur l’élément média par `webkitShowPlaybackTargetPicker()`, avec des événements d’état/disponibilité. Le picker est appelé après action utilisateur. Voir [Apple WebKit: bouton AirPlay](https://developer.apple.com/documentation/webkitjs/adding_an_airplay_button_to_your_safari_media_controls) et [HTMLMediaElement WebKit](https://developer.apple.com/documentation/webkitjs/htmlmediaelement). | Seule tranche navigateur candidate sans CDN/API réseau ajoutée. Consentement explicite avant le picker; appareil sélectionné considéré comme destinataire. Route Peergos, support Range, sous-titres et reprise restent à valider sur Safari et matériel réel. La voie native `AVRoutePickerView`/`AVPlayer` exige une app Apple native et sort de ce dépôt web; voir [AVRoutePickerView](https://developer.apple.com/documentation/avkit/avroutepickerview). |
| Samsung Smart View | Le Smart View SDK demande une application sender et une application receiver TV. L’API JS documentée vise Chrome, Firefox et Opera, avec une couverture de modèles/années/régions limitée; l’API complète exige un App ID Samsung publié. Voir [JavaScript Sender](https://developer.samsung.com/smarttv/develop/extension-libraries/smart-view-sdk/sender-apps/javascript-sender-app.html), [Sender Apps](https://developer.samsung.com/smarttv/develop/extension-libraries/smart-view-sdk/sender-apps.html) et [modèles pris en charge](https://developer.samsung.com/smarttv/develop/extension-libraries/smart-view-sdk/supported-device/supported-tvs.html). | Bloqué sans receiver TV approuvé, contrat d’API/licence et inventaire matériel. Aucun SDK n’est ajouté ou déclaré licencié. L’API Smart View ne donne pas au receiver le grant Peergos. |
| Remote Playback API générique | Le brouillon W3C demande un geste utilisateur/une permission. Selon l’agent utilisateur, le remote playback peut flinguer une URL au périphérique; le standard ne fixe pas le protocole de transfert. Il avertit aussi que la détection peut révéler la présence d’un écran réseau. Voir [W3C Remote Playback](https://www.w3.org/TR/remote-playback/). | Ne pas appeler `remote.prompt()` pour les URLs de grants tant que le mode d’accès du périphérique n’est pas connu et autorisé. Ne pas sonder le réseau en arrière-plan. |

Les sources Samsung et Apple décrivent des contrats propres à leurs SDK/plateformes, pas une compatibilité universelle. Les versions, codecs, sous-titres, région, sécurité AirPlay et disponibilité des appareils varient. Aucun appareil réel n’a été testé dans cette phase.

## Exigences avant un cast E2EE complet

Avant d’activer un receiver de média tiers, il faut une décision d’architecture dédiée qui définit et teste les points suivants :

1. **Appairage vérifiable** : l’utilisateur identifie le téléviseur et l’approuve explicitement; une session éphémère lie les deux appareils sans compte ou secret de service partagé.
2. **Autorisation propre au receiver** : le téléviseur obtient une capacité à portée et durée minimales, révocable, par un chemin approuvé par Peergos. Le grant de la Custom App ne doit pas être copié ou réutilisé comme jeton réseau.
3. **Transport contrôlé** : flux chiffré de bout en bout entre appareil source et receiver appairé, avec intégrité, authentification, expiration et absence de relay tiers non approuvé. Si la source déchiffre puis relaie en clair sur le LAN, cela constitue une nouvelle frontière de confiance et nécessite un consentement distinct; ce n’est pas un cast E2EE.
4. **Contrôles synchronisés** : lecture, pause, arrêt, seek, changement de piste/sous-titres, reprise, progression et reprise locale après déconnexion sont spécifiés, avec erreurs et capacité du codec vérifiées côté receiver.
5. **Cycle de vie et test** : retrait/révocation de l’appairage, gestion des receivers non compatibles et matrice de tests par OS/navigateur, modèle/version TV et région. Les tests de mocks ne démontrent pas le comportement d’appareils réels.

Tant qu’un receiver Peergos approuvé ou une conception d’appairage E2EE n’existe pas, Google Cast et Smart View restent bloqués. AirPlay peut uniquement être présenté comme un handoff explicite vers un appareil de confiance, sans promesse que toutes les routes/grants Peergos fonctionneront.

## Provenance

Cette note compare les contrats/API officiels ci-dessus et le code local; aucun code fournisseur, bundle, licence ou dépendance tierce n’a été copié ou validé. Elle ne modifie ni le stockage, ni le backend, ni la CSP. Elle ne constitue pas un test runtime ou une garantie de sécurité d’AirPlay.
