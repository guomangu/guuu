# Cycle 106 — Audit transport et signalisation (backend)

**Périmètre :** sécurité du transport source → receiver et rôle éventuel de la
signalisation pour une lecture Peergos. Audit documentaire; aucun serveur,
compte, grant, appareil LAN ou média réel n’a été utilisé.

## Conclusion

**NO-GO pour une implémentation backend de cast à ce stade.** Aucun besoin
d’API serveur ni de base de données n’est démontré. Un prototype WebRTC est une
piste à éprouver, pas une intégration prête à livrer : la sécurité du canal ne
prouve ni l’identité du téléviseur, ni l’accès progressif au corps Peergos, ni
la capacité de son player à traiter une vidéo déjà encodée.

## Ce que les protocoles apportent

- WebRTC Data Channels transportent des messages SCTP encapsulés dans DTLS,
  au-dessus d’ICE/UDP. Le standard décrit confidentialité, authentification de
  source et intégrité des paquets; la signalisation transporte entre autres
  offre/réponse, candidats ICE et empreintes de certificats. L’application doit
  toujours lier cette empreinte au receiver approuvé.
- ICE peut établir un chemin direct ou passer par un relais TURN quand la
  connectivité directe échoue. TURN relaie des paquets. Avec une session WebRTC
  DTLS correctement établie entre source et receiver, un relais de transport
  n’est pas un endpoint DTLS et ne reçoit donc pas le média en clair; il peut
  néanmoins observer des métadonnées réseau et bloquer ou retarder le trafic.
- WebRTC chiffre le canal entre ses deux endpoints; il ne protège pas le
  contenu du receiver après déchiffrement. La TV doit être traitée comme un
  endpoint auquel l’utilisateur accorde sa confiance, pas comme un relais
  opaque.

Sources standards : [RFC 8831 — WebRTC Data Channels](https://www.rfc-editor.org/rfc/rfc8831.html),
[RFC 8827 — WebRTC Security Architecture](https://www.rfc-editor.org/rfc/rfc8827.html),
[RFC 8835 — WebRTC Transports](https://www.rfc-editor.org/rfc/rfc8835.html),
[RFC 8445 — ICE](https://www.rfc-editor.org/rfc/rfc8445.html) et
[RFC 8656 — TURN](https://www.rfc-editor.org/rfc/rfc8656.html).

## Identité et signalisation

DTLS chiffre et authentifie le transport à partir de l’empreinte négociée; il
ne décide pas que le pair est le téléviseur attendu. Si un serveur de
signalisation peut remplacer l’empreinte annoncée, il peut tenter un homme du
milieu. RFC 8827 décrit cette menace et exige un moyen d’authentification
indépendant (par exemple comparaison d’empreintes ou Short Authentication
String) pour vérifier le pair.

Une implémentation acceptable devrait donc exiger un geste explicite sur les
deux côtés et lier l’approbation du receiver à l’empreinte DTLS de la session.
Le code/QR devrait être frais, à usage unique et à durée brève; toute
empreinte/capacité échangée doit être vérifiée hors du canal qu’elle protège.
Le simple fait d’être sur le même LAN ou de connaître un identifiant de session
ne constitue pas une authentification. La signalisation peut transmettre
uniquement l’offre/réponse et les candidats ICE nécessaires, avec jeton
éphémère limité à cette session; elle ne doit jamais recevoir une URL de
lecture Peergos, un grant, un cookie, une clé de déchiffrement ou le corps
média.

Sources : [RFC 8827, §4 et §9.1](https://www.rfc-editor.org/rfc/rfc8827.html#section-9.1),
[RFC 8445](https://www.rfc-editor.org/rfc/rfc8445.html).

## Média, contre-pression et plafonds

Une DataChannel n’est pas un flux média HTML5. SCTP permet de fragmenter et
réassembler de grands messages, mais RFC 8831 conseille de borner les messages;
sans interleaving, le sender devrait rester à 16 Kio pour éviter qu’un gros
message monopolise l’association. Le W3C expose `bufferedAmount` et
`bufferedAmountLowThreshold`, mais `bufferedAmount` ne compte que les données
applicatives mises en file, pas les en-têtes ou buffers système/réseau. Il
faudrait donc des blocs applicatifs bornés, un mécanisme d’attente au seuil bas,
une limite propre au receiver, l’annulation de la lecture source et une mesure
des buffers des deux côtés.

Deux modes restent à départager par prototype :

1. **Bytes compressés via DataChannel.** Peut éviter de réencoder les images,
   mais le receiver doit reconstruire une source consommable; buffer complet,
   MSE/codec et seek/Range ne sont pas prouvés pour les receivers visés.
2. **Pistes temps réel WebRTC.** L’encodage pour envoyer les frames décodées
   peut consommer CPU et créer une conversion; les codecs, l’accélération
   matérielle, la synchronisation et les limites CPU/RAM des TV n’ont pas été
   mesurés. Pas de transcodage ou de réencodage implicite sans budget vérifié.

Sources : [RFC 8831, §5–6](https://www.rfc-editor.org/rfc/rfc8831.html#section-5),
[W3C WebRTC, `RTCDataChannel.bufferedAmount`](https://www.w3.org/TR/webrtc/#dom-rtcdatachannel-bufferedamount)
et [RFC 8656](https://www.rfc-editor.org/rfc/rfc8656.html).

## Invariants avant tout service backend

1. La source conserve seule l’autorisation Peergos et lit uniquement le média
   explicitement choisi.
2. Le receiver ne reçoit ni secret d’accès Peergos, ni URL/cookie, ni identifiant
   de grant; la signalisation ne reçoit jamais les octets média.
3. Session et capacité de signalisation éphémères, non réutilisables,
   révocables et à permissions minimales; aucune persistance longue durée sans
   besoin démontré.
4. Les secrets éphémères ne vont ni dans les journaux, ni l’URL, ni un store
   persistant; la fin de session ferme le transport et abandonne les buffers.
5. Le receiver est affiché comme destinataire de confiance : il peut observer
   le contenu en clair après décodage et potentiellement l’enregistrer.

## Preuves requises pour reprendre

- Spike entièrement local avec bytes synthétiques : consommation progressive
  du `Response.body`, tailles de blocs et contre-pression mesurées; un lecteur
  lent ne doit pas faire croître la mémoire au-delà du budget fixé.
- Traces de signalisation négatives prouvant qu’aucun grant, URL, cookie, clé
  ou octet média n’est inclus; essais synthétiques faux receiver, mauvais
  fingerprint, rejeu, expiration et annulation avant le premier octet.
- Mesure d’un relais TURN (si requis) : octets applicatifs toujours chiffrés,
  limites de métadonnées documentées, pertes/latence/reconnexion évaluées.
- Receiver synthétique qui lit seek/range sans reconstruire le fichier entier;
  codecs/interleaving/`maxMessageSize` négociés et testés. Mesurer CPU/RAM et
  vérifier l’arrêt des tâches à l’annulation.
- Qualification distincte et par plateforme (Google Cast/Android TV, tvOS,
  Tizen), puis approbation produit/sécurité avant une API, un receiver ou un
  test sur matériel réel.

Jusqu’à ces preuves, ne pas ajouter d’endpoint backend, de table de sessions,
de service de signalisation, de bouton Cast ou de route Peergos destinée au
receiver.
