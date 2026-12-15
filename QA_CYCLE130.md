# Cycle 130 — Diffusion privée vers un navigateur

## Parcours

1. Ouvrir un média dans Media Center, puis **Diffuser vers un navigateur**.
2. Sur un navigateur compatible, ouvrir l’adresse du récepteur affichée.
   Sur Peergos natif, elle pointe vers `/guuu-cast/` sur l’hôte principal.
   Le récepteur public ne demande pas de compte Peergos.
3. Créer une offre, la transmettre au récepteur par un canal privé, puis
   transmettre la réponse au Media Center. Les deux messages contiennent des
   informations réseau et identifiants ICE temporaires. Ne pas les publier.
4. Comparer les 64 caractères de l’empreinte sur les deux appareils par un
   canal indépendant. Chaque utilisateur confirme sur son appareil. Le canal
   WebRTC transmet la confirmation avant que la source capture des pistes.
5. Arrêter depuis l’un des appareils ou fermer le lecteur. La session et les
   pistes capturées sont libérées. La lecture locale peut continuer.

L’offre et la réponse décrivent la connexion WebRTC. L’empreinte SHA-256
porte sur les deux descriptions et permet de détecter une substitution si
elle est comparée par un canal de confiance. Les clés privées Peergos,
grants, URL de fichiers et médias chiffrés ne figurent pas dans la
signalisation. WebRTC transporte les pistes capturées et négocie leur
chiffrement. Aucun serveur STUN ou TURN n’est configuré.

## Compatibilité

Le navigateur source doit prendre en charge la capture du lecteur HTML,
WebRTC et Web Crypto dans un contexte sécurisé. Le récepteur doit prendre
en charge WebRTC et les codecs négociés. Les politiques du navigateur,
les restrictions de lecture automatique et le réseau peuvent empêcher la
connexion. Sans relais, les réseaux isolés et certaines configurations NAT
ne sont pas joignables. Les codecs non pris en charge localement ne peuvent
pas être capturés.

Le récepteur est une page web utilisable sur un téléviseur doté d’un navigateur
compatible. Aucun téléviseur physique n’a été testé. Google Cast exige son
écosystème de sender/receiver, AirPlay son environnement compatible et
Samsung Tizen dépend des capacités du navigateur du modèle. Aucun SDK
Google Cast, AirPlay ou Smart View n’est intégré. Les commandes de sortie
distante natives du lecteur restent désactivées pour protéger les accès privés.

## Vérifications

- `python3 -B tools/run_validation.py` a réussi les 11 suites après intégration.
  Les tests couvrent les confirmations, les erreurs, le nettoyage et les
  politiques natives. Les tests de politique sont inclus dans la suite Phase 4.
- Deux constructions du candidat avec l’environnement JDK utilisé ont été
  contrôlées avant l’ajustement de l’adresse du récepteur. La construction
  finale sur `main` a produit
  `/tmp/guuu-cycle130-final.jar`, SHA-256
  `beae3b2a883d4021634ddc0b7a055eb845614acb9f69758029ddbd4d116d2322`.
  Huit contrôles HTTP du StaticHandler compilé ont réussi.
- Chromium 160 a exécuté le service worker et le récepteur extraits du JAR
  final, avec un hôte Peergos synthétique et deux contextes isolés. Le
  récepteur a décodé une vidéo 320 × 180 et reçu des octets audio et vidéo.
  Aucun appel de capture n’a précédé les confirmations. Une empreinte
  incorrecte et une candidature ICE de relais ont été rejetées. Une page
  sans permission WebRTC n’a recueilli aucun candidat. La lecture locale
  a continué après l’arrêt.
- BrowserOS Neo a vérifié sur
  `http://127.0.0.1:18889/modules/peergos-mediacenter/assets/index.html?pgi=0123456789abcdef0123456789abcdef`
  l’ouverture du panneau source, la création et l’effacement d’une offre,
  puis la réaction du récepteur à une offre invalide. Cette prévisualisation
  utilisait un média fictif non lisible. Le flux réel a été vérifié dans
  Chromium avec une vidéo et une tonalité générées localement.

Pour reproduire le test Chromium, installer `playwright-core` 1.66.0
dans un répertoire de travail accessible via `NODE_PATH`, disposer de
Chromium, `ffmpeg` avec libvpx/libopus et `unzip`. Construire le JAR selon
[la procédure native](integrations/peergos-web-ui/cycle130.md), puis lancer

```sh
NODE_PATH=/chemin/node_modules \
CHROMIUM_EXECUTABLE=/chemin/chrome \
GUUU_NATIVE_JAR=/chemin/Peergos-cycle130.jar \
node tools/smoke_cast_cycle130.cjs
```

Sans `GUUU_NATIVE_JAR`, le test utilise les fichiers du dépôt et une source
web autonome. La version avec JAR exerce le service worker natif. Le test
n’utilise aucun compte ou fichier utilisateur et ne contacte aucun serveur
STUN/TURN. La politique HTTP de test du navigateur reproduit celle du
récepteur. Les en-têtes Java sont vérifiés séparément.

## Sources consultées le 15 décembre 2026

- [WebRTC, recommandation W3C](https://www.w3.org/TR/webrtc/)
- [Capture du lecteur et compatibilité](https://developer.mozilla.org/en-US/docs/Web/API/HTMLMediaElement/captureStream)
- [Connection Allowlists dans Chrome](https://developer.chrome.com/blog/connection-allowlist-announcement)
- [Google Cast, architecture](https://developers.google.com/cast/docs/overview)
- [Apple, utilisation d’AirPlay](https://support.apple.com/en-us/102661)
