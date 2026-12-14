# Cycle 106 — Protocole de preuve QA Cast (proposition)

**Statut :** plan de validation documentaire, non exécuté.
**Périmètre :** transport source → receiver applicatif, flux borné et
contre-pression, commandes, sécurité de session, progression et codecs.

## Constat sur les preuves existantes

Les suites Media Center couvrent le lecteur local, ses erreurs, la progression
privée et l’import borné. Les contrôles de cast direct sont volontairement
désactivés. Elles ne prouvent pas qu’un grant Peergos peut être lu en flux vers
un deuxième client, qu’un transport E2EE est lié à une identité appairée, ni que
les receivers Android TV, tvOS ou Tizen acceptent les codecs et commandes
prévus. Les messages point-à-point du Custom Web Receiver Google Cast sont
limités à 64 Kio; ils conviennent à la signalisation/aux commandes, pas au
transport du média. Le vrai chemin média devrait être séparé et prouvé.
Aucun résultat de mock ne doit être présenté comme une validation de téléviseur.

## Séquence proposée — aucune étape exécutée pendant ce cycle

### A. Tests déterministes du protocole

Utiliser deux faux pairs en mémoire, une source `ReadableStream` générée à la
demande et un receiver consommant les messages sans les concaténer en un fichier
complet. La fixture est synthétique et déterministe; n’utiliser aucun fichier
du workspace ou de la bibliothèque musicale.

- Simuler des flux de 16, 64 et 256 Mio avec blocs applicatifs de 256 Kio au
  maximum. Le résultat doit être identique quel que soit le découpage reçu;
  ordre, offset, taille et intégrité de chaque bloc sont vérifiés.
- Garder au plus 1 Mio de données média en file applicative. Si
  `RTCDataChannel.bufferedAmount` dépasse 512 Kio, la source ne lit/envoie
  aucun bloc supplémentaire; elle reprend seulement après le signal
  `bufferedamountlow` et un état de session encore valide.
- Interroger la taille de message maximale annoncée par le transport et la
  borner par la limite applicative. Refuser une configuration qui n’expose pas
  de limite connue; ne pas supposer que la taille maximale théorique est sûre
  sur chaque receiver.
- Injecter un receiver dix fois plus lent que la source, une fermeture du
  canal à chaque frontière de bloc, un bloc dupliqué, manquant, hors ordre,
  altéré ou trop gros. Résultat attendu : aucun bloc hors budget n’est mis en
  file, aucune lecture source ne continue après annulation, et aucun contenu
  erroné n’est rendu.
- Mesurer la mémoire de l’application et du processus pendant les trois tailles.
  La mémoire applicative retenue doit rester proportionnelle au budget de file,
  et ne pas croître avec la taille totale du média. `bufferedAmount` est un
  indicateur de file d’envoi, pas un plafond mémoire total : le W3C précise
  qu’il exclut l’overhead de protocole et les buffers du système et du matériel.
- Aucun débit minimum n’est imposé. Une contre-pression prolongée peut ralentir
  le transfert; le critère est l’absence d’accumulation et la capacité d’annuler
  proprement.

### B. Tests de session et confidentialité

Utiliser un média synthétique et un identifiant Peergos factice clairement
marqué. Enregistrer les messages de signalisation, les commandes, les erreurs,
les URL et le stockage local du faux receiver.

- Code d’appairage expiré, empreinte différente, identité non approuvée,
  nonce réutilisé, message hors séquence et reprise après clôture : chaque cas
  doit échouer avant le premier appel `read()` sur la source; compteur attendu
  `sourceBytesRead = 0`.
- Après approbation valide, vérifier que les paquets de relais/transport de
  test ne révèlent pas les octets média ou la clé de session; le receiver
  autorisé doit pouvoir reconstruire la fixture et vérifier son intégrité.
- Scanner les messages, logs, URLs, `sessionStorage`/`localStorage` et
  progression pour l’absence de grant réel/factice, URL de route Peergos,
  cookies, clé privée, secret de session réutilisable et contenu média en clair.
  Aucune identité de fichier ou progression distante ne persiste après la
  fermeture de la session.
- Couper le transport pendant lecture, pause et seek. Le lecteur local doit
  garder son dernier checkpoint valide; seule la source écrit
  `watch-progress.json`, et une déconnexion ne peut pas produire
  `completed=true`, une position nulle ou une reprise automatique.
- La révocation ferme le flux et efface les clés/buffers applicatifs; le test
  ne prétend pas effacer une copie déjà reçue par un receiver compromis.

Ces cas vérifient un protocole de session et un canal. Ils ne constituent pas
une preuve de sécurité de l’implémentation WebRTC native, de l’OS du receiver,
ni d’un réseau hostile. Le DTLS/DataChannel chiffré doit être rattaché à
l’identité confirmée par l’appairage; la négociation seule ne remplace pas
l’authentification applicative.

### C. Médias, commandes et compatibilité

Avant toute tentative sur une TV, utiliser uniquement de petites fixtures
audio/vidéo générées pour les tests, avec codecs publiquement documentés et
metadata reproductible.

- Tester lecture, pause, reprise, seek avant/arrière à des offsets connus,
  fermeture, reconnexion refusée, audio seul, vidéo seule, piste audio
  alternative et sous-titres VTT. Les timestamps reçus doivent rester dans
  une tolérance de 250 ms par rapport aux offsets de la fixture; cette valeur
  est un seuil initial de test et devra être réévaluée par plateforme.
- Vérifier le retour d’état du player receiver et comparer la progression
  source aux événements réellement observés. Un seek impossible, codec refusé
  ou erreur de décodage doit afficher une erreur explicite sans lancer de
  transcodage ni marquer le contenu terminé.
- Noter séparément les résultats pour chaque version de navigateur/source,
  receiver et moteur TV. `canPlayType()` et une lecture dans un navigateur
  desktop ne qualifient pas un modèle Android TV, Apple TV ou Samsung.
- Mesurer la mémoire de pointe, le CPU du processus, la latence event-loop et
  les octets applicatifs en file. Le throttling doit réduire le débit utile ou
  refuser la session avant saturation. Aucune valeur CPU estimée par JavaScript
  ne doit être décrite comme un quota système garanti.

## Niveaux de preuve requis

1. **Unitaires déterministes :** sécurité de session, taille/ordre des blocs,
   back-pressure, fermeture, annulation et progression. Zéro octet lu avant
   autorisation; aucune fuite détectée.
2. **Transport réel isolé :** seulement après réussite des unitaires, deux
   endpoints de test dans un environnement limité à loopback/namespace réseau
   isolé. Vérifier le transport, le handshake, la fermeture, les pertes et le
   canal opaque au relais; aucun réseau local de téléviseur et aucun partage
   Peergos réel.
3. **Intégration source synthétique :** remplacer le faux `ReadableStream` par
   une réponse de test qui représente le contrat `Response.body` sans compte,
   grant ou service Peergos réel. Vérifier chunking, annulation et seek/range
   si ce contrat l’autorise; toute limite inconnue reste explicitement
   bloquante.
4. **Compatibilité appareil :** exige une tranche séparée et une autorisation
   dédiée avant association, installation/lancement ou diffusion sur tout
   téléviseur. Consigner matériel, OS/firmware, receiver, codecs, résultats et
   limites. Les deux téléviseurs de référence de ce projet restent exclus des
   étapes courantes.

## NO-GO si un seul critère échoue

- L’implémentation doit lire tout le fichier avant émission, ou ne peut borner
  la file applicative et annuler la lecture source.
- L’identité receiver n’est pas liée cryptographiquement à la session, ou
  secret/grant/route Peergos est nécessaire dans le receiver ou le relais.
- Un cas invalide/rejoué provoque la lecture d’au moins un octet média, ou une
  interruption altère la progression.
- La limite effective des messages, la contre-pression, le comportement de
  seek, la mémoire ou la consommation CPU restent inconnus sur une plateforme
  visée.
- La documentation officielle ne permet pas d’établir le support du transport
  sur une plateforme cible, ou la distribution/installation requise ne peut
  pas être réalisée.

## Sources primaires

- [W3C — WebRTC, `RTCDataChannel.bufferedAmount` et
  `bufferedamountlow`](https://www.w3.org/TR/webrtc/)
- [IETF — RFC 8831, WebRTC Data Channels](https://www.rfc-editor.org/rfc/rfc8831)
- [Google Cast — Web Receiver](https://developers.google.com/cast/docs/web_receiver)
- [Google Cast — Custom Web Receiver features](https://developers.google.com/cast/docs/web_receiver/core_features)
- [Google Cast — Android TV Receiver](https://developers.google.com/cast/docs/android_tv_receiver/)
- [Samsung Developer — WebRTC cloud gaming on Tizen](https://developer.samsung.com/smarttv/develop/guides/cloud_gaming/cg_implement_webapp.html)
- [Apple — Supporting AirPlay in your app](https://developer.apple.com/documentation/avfoundation/supporting-airplay-in-your-app)

