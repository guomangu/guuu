# Cycle 102 — Décision d’architecture Cast E2EE

**Statut :** décision proposée; faisabilité technique à démontrer avant toute implémentation.
**Périmètre :** Google Cast / Android TV, Apple TV / AirPlay et Samsung TV.
**Date :** 14 décembre 2026.

## Décision

**NO-GO pour transmettre directement une URL Peergos, un grant, une clé ou une
route actuelle à un téléviseur.** Les contrôles Cast restent désactivés pour les
médias Peergos.

La voie cible à étudier est un **receiver applicatif propre à la plateforme**,
appairé pour une seule session, auquel l’appareil source enverrait un flux
média protégé par un canal chiffré authentifié de bout en bout. L’app source
resterait le seul acteur qui lit le grant Peergos; le téléviseur n’obtiendrait
ni compte Peergos, ni grant de Custom App, ni URL Peergos. Cette voie est une
hypothèse d’architecture, pas une capacité déjà démontrée par le dépôt ou par
les SDK des téléviseurs.

L’implémentation est **BLOQUÉE** jusqu’à ce qu’une étude synthétique confirme :

1. qu’une lecture autorisée de l’objet peut être transmise progressivement
   depuis le contexte Peergos sans charger le fichier complet en mémoire;
2. qu’un protocole de session standard, authentifié par un appairage vérifiable,
   fonctionne sans relais tiers lisant le média;
3. qu’un receiver sur chaque famille visée peut consommer le flux dans un
   format pris en charge sans transcodage CPU non maîtrisé;
4. que la fin, l’interruption et la révocation de session ne corrompent pas la
   progression existante;
5. que la politique CSP, la distribution et les SDK/licences de chaque
   plateforme sont compatibles avec la spécification Peergos du projet.

Une session receiver devra être approuvée explicitement depuis l’app source et
le téléviseur. Le consentement ne saurait être remplacé par la seule présence
sur le même réseau.

## Faits vérifiés et limites

- Les Custom Apps Peergos font passer leurs requêtes par un Service Worker et
  le contexte parent Peergos, qui applique les permissions et grants. La route
  de lecture actuelle suit `/folder/<grantId>/<chemin>` et utilise les
  credentials same-origin. Un receiver TV ne possède pas ce contexte
  ([documentation Custom Apps Peergos](https://book.peergos.org/features/apps.html),
  `peergos-mediacenter/assets/js/peergos-client.js`).
- WebKit explique qu’AirPlay requiert une URL de lecture unique pour un media
  receiver; une URL `blob:`/MSE locale n’est pas exploitable hors du contexte
  navigateur et une source AirPlay alternative doit être fournie
  ([WebKit — AirPlay et MSE](https://webkit.org/blog/15036/how-to-use-media-source-extensions-with-airplay/)).
- Le Google Cast Default Media Receiver charge une URL de média. Un Custom Web
  Receiver peut traiter une application et des messages spécifiques, mais
  reste une application receiver hébergée et enregistrée
  ([Web Receiver](https://developers.google.com/cast/docs/web_receiver),
  [Custom Web Receiver](https://developers.google.com/cast/docs/web_receiver/basic)).
- Le SDK Samsung Smart View prévoit des côtés sender et receiver distincts;
  les fonctions, modèles compatibles et App IDs dépendent de la cible
  ([Getting Started](https://developer.samsung.com/smarttv/develop/extension-libraries/smart-view-sdk/getting-started.html),
  [Sender Apps](https://developer.samsung.com/smarttv/develop/extension-libraries/smart-view-sdk/sender-apps.html)).
- Le W3C Remote Playback décrit un choix et une permission explicites, mais
  laisse au navigateur le mécanisme de connexion et la méthode de lecture
  ([Remote Playback API](https://www.w3.org/TR/remote-playback/)). Son
  existence ne garantit ni l’E2EE applicatif ni un accès Peergos pour le
  receiver.
- Dans le dépôt, le cast natif est désactivé (`disableRemotePlayback`,
  `controlslist="noremoteplayback"`, refus AirPlay) et aucune intégration
  receiver n’est présente. Les tests existants vérifient ce garde-fou; ils ne
  valident aucune plateforme réelle.

AnythingLLM a été vérifié en début de cycle et n’est pas configuré. Les
références ci-dessus sont des sources primaires consultées par recherche web.
Le comportement de la version Peergos déployée, les capacités de flux du
Service Worker, la présence de téléviseurs et la compatibilité des modèles
locaux ne sont pas prouvés par ces sources.

## Comparaison des voies

| Voie | Atout | Limite de sécurité / produit | Décision |
|---|---|---|---|
| AirPlay natif depuis l’élément HTML | Contrôles Safari natifs et faible intégration UI | Le receiver doit lire une URL; la route du grant dépend du contexte Peergos. Le picker ne crée pas une permission. | Refusé pour les médias Peergos tant qu’une source autorisée et E2EE n’existe pas. |
| Remote Playback API | Sélection et permission gérées par le navigateur | Peut faire mirroring, remoting ou flinging selon l’UA; l’app ne contrôle pas uniformément le transport ni la confidentialité. | Ne pas activer comme raccourci de contournement. Réévaluer seulement après preuve par navigateur/OS. |
| Google Cast Default Receiver | Pas d’app receiver à publier | Le receiver doit pouvoir lire l’URL fournie; une URL Peergos ou bearer serait une fuite de capacité. | Refusé pour la lecture actuelle. |
| Google Cast Custom Receiver | Messages et logique receiver personnalisés | Nécessite receiver hébergé/enregistré; protocole et échange de flux à prouver sous CSP. | Cible possible d’un adaptateur applicatif si les critères E2EE passent. |
| Samsung Smart View | SDK prévu pour un sender et une app receiver TV | Modèles, App ID, installation et couverture à vérifier; rien ne prouve l’accès Peergos ni le chiffrement applicatif. | Cible possible d’un receiver Tizen après matrice officielle et prototype. |
| Apps receiver autonomes (Android TV / tvOS / Tizen) | Contrôle du client, de la clé de session et du player | Une app doit être installée/distribuée sur chaque plateforme; la lecture, les codecs et les canaux réseau doivent être développés et validés. | Architecture cible de faisabilité; aucune plateforme n’est encore qualifiée. |

## Architecture cible de faisabilité

Le prototype doit tester un flux **source → receiver**, sans donner au receiver
un accès direct au compte Peergos :

1. **Consentement et appairage ponctuels.** Le receiver affiche un code/QR
   frais; l’utilisateur démarre la connexion depuis l’app source, vérifie une
   empreinte courte affichée aux deux extrémités, puis choisit le média. Pas de
   scan ni d’annonce d’appareil en arrière-plan.
2. **Canal standard et authentifié.** Évaluer un transport P2P chiffré fourni
   par la plateforme, avec authentification liée à l’appairage et vérification
   d’intégrité. Ne pas inventer de chiffrement, de signature ou de protocole de
   négociation maison. Le rôle d’un éventuel service de signalisation doit se
   limiter à la connexion et il ne doit recevoir ni média en clair, ni grant,
   ni clé de déchiffrement.
3. **Lecture source bornée.** L’app source lit le média avec son grant existant
   puis envoie des blocs bornés au receiver. L’étude doit prouver la lecture
   progressive, les seek/Range et l’absence de buffer complet. Le receiver ne
   reçoit pas `/folder/<grantId>/<path>`, de cookie Peergos ou de jeton bearer.
4. **Droit utilisateur explicite.** L’autorisation ne porte que sur la session
   et le média choisis, en lecture seule. Pas de listing de dossier, écriture,
   accès à d’autres médias ou identifiant de service partagé. La session expire
   à l’arrêt, à l’expiration courte, à la fermeture de l’app source ou au
   retrait explicite de l’autorisation.
5. **Commandes et progression.** Le receiver renvoie état, position et erreurs
   sur le même canal. L’app source reste propriétaire de
   `watch-progress.json` et ne sauvegarde que les événements réels de lecture;
   une déconnexion n’équivaut pas à `ended` et ne doit pas écrire zéro.
6. **Fin de session.** À l’arrêt, fermer le canal et effacer les clés et
   buffers applicatifs éphémères. Dire clairement que la révocation arrête les
   envois futurs; elle ne peut pas reprendre une copie que le receiver a déjà
   reçue ou enregistrée.

Le flux suppose que le receiver est explicitement approuvé comme appareil de
confiance : lorsqu’il décode le média, son matériel et son OS peuvent voir le
contenu en clair. Le chiffrement de transport ne protège pas contre un
receiver compromis, un enregistrement par l’utilisateur, des captures d’écran
ou une copie hors de l’application.

### Adaptateurs par plateforme

- **Android TV :** étudier une app receiver native et, séparément, la voie
  Google Cast si le produit veut prendre en charge les appareils Cast sans app
  Android TV installée. Les deux parcours ne sont pas interchangeables.
- **Apple TV :** étudier une app receiver tvOS dédiée. AirPlay natif reste
  désactivé pour la route Peergos actuelle; son exigence d’URL lisible est
  incompatible avec cette route.
- **Samsung TV :** étudier une app receiver Tizen et les exigences Smart View
  par modèle/App ID. Ne pas annoncer une compatibilité universelle.

Une implémentation multi-plateforme partagerait le protocole de session et les
tests de sécurité, mais conserverait un player/transport adapté à chaque
plateforme. Un seul bouton web ne suffit pas à établir ce support.

## Menaces et contrôles obligatoires

| Menace | Contrôle requis avant implémentation |
|---|---|
| Faux receiver ou attaque de l’homme du milieu sur le LAN | Code de session à usage unique, identité receiver et empreinte vérifiée hors canal, canal authentifié lié à cette identité. |
| Rejeu ou réutilisation d’une ancienne session | Nonce frais, expiration, identifiant de session unique, rejet des messages hors séquence et fermeture après usage. |
| Fuite d’un grant ou d’une URL privée | Aucune route, clé, cookie ou jeton Peergos dans les messages, journaux, URL Cast ou stockage receiver. |
| Appareil receiver compromis | Avertissement de confiance; aucune prétention qu’E2EE protège le contenu après déchiffrement sur TV; annulation et fin de session explicites. |
| Relais, cache ou signalisation lisant le média | Chiffrement d’extrémité à extrémité jusqu’au receiver; tests réseau qui vérifient le contenu opaque au relais. |
| Fuite d’identité de la maison via découverte | Pas de surveillance en arrière-plan; découverte seulement après geste utilisateur ou saisie/scan initié par l’utilisateur. |
| Déconnexion interprétée comme fin de lecture | Machine d’état explicite; ne sauvegarder `completed=true` qu’après un `ended` authentique du player. |
| Croissance mémoire/CPU ou fichier partiellement bufferisé | Blocs bornés, contre-pression, annulation et plafonds; aucun transcodage silencieux, limite CPU/RAM mesurée par profil et test de longue durée avant diffusion. |

## Critères d’acceptation d’une future tranche

### Sécurité et consentement

- La connexion ne démarre qu’après choix explicite de la destination et du média.
- Le receiver est authentifié; une identité différente, un code expiré, une
  empreinte incohérente ou un rejeu fait échouer la session sans envoyer de
  données média.
- Aucun secret, grantId, URL Peergos, cookie, nom d’appareil, clé privée ou
  contenu média en clair n’apparaît dans URL, logs, progression ou stockage
  persistant.
- L’utilisateur peut annuler depuis la source; une interruption ferme le flux
  et ne remplace ni n’efface le dernier checkpoint valide.
- L’inspection d’un relais/paquet de test ne permet pas de reconstruire le
  média, et les clés changent à chaque session.
- La documentation UI explique que le receiver approuvé déchiffre le média et
  peut le copier; le consentement porte sur ce risque concret.

### Fonction et ressources

- Vidéo et audio lus sur les appareils réellement pris en charge, avec play,
  pause, seek, changement de piste, sous-titres lorsque supportés,
  interruption, retour à la lecture locale et progression correcte.
- Les erreurs, le buffering et les codecs non supportés sont annoncés; aucun
  échec receiver ne déclenche un `completed` ou un checkpoint nul.
- Les flux, tailles de blocs, reprise/range et contre-pression sont testés sur
  un fichier synthétique assez long; aucune copie complète n’est gardée en
  mémoire.
- Les mesures CPU/RAM respectent les plafonds adaptatifs du projet et le cast
  se réduit proprement ou refuse la session si le receiver ne peut suivre.
- La matrice consigne OS, navigateur/source, modèle, firmware, app receiver,
  codecs et résultat pour chaque appareil. Les mocks ne comptent pas comme
  validation matérielle.

## Travail suivant et dépendances

1. Faire un spike local avec média synthétique pour vérifier si
   `Response.body` du chemin Peergos autorisé peut être lu, découpé et poussé
   avec contre-pression sans modifier le player ni toucher un grant réel.
2. Comparer les transports disponibles pour Android TV, tvOS et Tizen, leurs
   exigences de distribution, CSP, certificats et limites de messages.
3. Établir le format média/codec et le seek sans transcodage CPU par défaut.
4. Écrire un protocole de session revu en sécurité et une suite de tests
   négatifs synthétiques; puis obtenir une décision produit explicite avant
   toute activation UI ou test matériel.
5. N’autoriser une validation TV que dans un jalon distinct et seulement après
   autorisation séparée pour appairer, lancer une app et diffuser.

## Sources primaires consultées

- [Peergos — Custom Apps](https://book.peergos.org/features/apps.html)
- [WebKit — How to use Media Source Extensions with AirPlay](https://webkit.org/blog/15036/how-to-use-media-source-extensions-with-airplay/)
- [Google Cast — Web Receiver](https://developers.google.com/cast/docs/web_receiver)
- [Google Cast — Custom Web Receiver](https://developers.google.com/cast/docs/web_receiver/basic)
- [Samsung Smart View — Getting Started](https://developer.samsung.com/smarttv/develop/extension-libraries/smart-view-sdk/getting-started.html)
- [Samsung Smart View — Sender Apps](https://developer.samsung.com/smarttv/develop/extension-libraries/smart-view-sdk/sender-apps.html)
- [W3C — Remote Playback API](https://www.w3.org/TR/remote-playback/)

## Cycle 106 — Comparatif Cast multiplateforme (14 décembre 2026)

### Décision

**NO-GO pour livrer un transport Cast ou activer une interface de diffusion.**
WebRTC DataChannel est un candidat raisonnable pour un prototype synthétique
source→receiver, mais le dépôt n’a pas prouvé l’appairage/authentification du
receiver, la lecture progressive de `Response.body` Peergos, le seek, les
codecs ni le support du transport sur chaque plateforme visée. Aucun service
de signalisation, table de sessions, stockage Cast ou changement au lecteur ne
se justifie avant ces preuves. La progression durable reste à la charge de la
source dans `watch-progress.json`; l’état de session proposé reste en mémoire.

### Capacités démontrées par les documents officiels

| Cible | Faits documentés | Ce que ces faits ne démontrent pas |
|---|---|---|
| **Google Cast — Web Receiver** | Un receiver Web est une app HTML/JavaScript distincte sur la cible. Le Default Media Receiver évite l’enregistrement d’une app, mais la lecture usuelle demande une URL média. Les Custom/Styled Receivers demandent un App ID; le device doit être enregistré pour les essais avant publication. Les messages point-à-point personnalisés sont limités à 64 KBytes selon la page officielle Media messages. | L’URL Peergos actuelle est une capacité privée liée au contexte Custom App; Cast ne lui accorde pas d’autorisation. Les messages Cast ne sont pas un transport bulk. La compatibilité d’un canal média E2EE séparé n’est pas établie. |
| **Android TV — Cast Connect** | Cast Connect fait d’une app native Android TV un receiver Cast. Le guide requiert l’intégration receiver/lifecycle et une media session; package et appareil de développement sont associés/enregistrés dans la console Cast. | Cast Connect n’est pas le Default/Web Receiver et n’établit pas à lui seul un transport P2P E2EE, l’accès au flux Peergos ou la compatibilité des codecs. |
| **Apple TV / AirPlay** | La documentation AVFoundation d’AirPlay décrit le comportement du côté sender et le choix d’une route via le picker; le guide WebKit existant décrit le besoin d’une source lisible par l’AirPlay receiver pour les cas documentés. tvOS peut être distribué/testé par les circuits Apple documentés, dont TestFlight. | Les pages sender consultées ne démontrent pas un receiver tvOS générique, ni la prise en charge d’un WebRTC DataChannel pour ce produit. Cette capacité reste **non vérifiée**, pas déclarée impossible. AirPlay natif n’accorde pas au receiver le grant Peergos. |
| **Samsung Tizen** | Samsung documente WebRTC pour le cas particulier du cloud gaming en Game Mode sur modèles 2022+ (Web Engine M85+), avec métadonnées de mode jeu et contraintes déclarées de pistes/résolution. La publication d’app TV passe par Seller Office. | Ces pages ne prouvent ni le support DataChannel pour un receiver média générique, ni WebRTC hors des conditions Game Mode documentées, ni la compatibilité des modèles de référence. Ces points restent **non vérifiés**. |

### Candidat de transport et limites

RFC 8831 décrit les Data Channels comme SCTP sur DTLS au-dessus d’ICE; le
transport apporte confidentialité, intégrité et authentification de la source
entre ses endpoints. Cela n’identifie pas, à lui seul, le téléviseur attendu :
la signalisation et l’appairage doivent lier le pair approuvé à l’empreinte
DTLS, par une vérification indépendante (par exemple SAS/empreinte), comme
l’explique RFC 8827. Un relais TURN pourrait relayer le transport chiffré sans
terminer DTLS, mais ne cache pas toutes les métadonnées réseau et ne doit
jamais recevoir l’URL, le grant, le cookie, la clé média ou les octets en
clair.

Le W3C expose `RTCDataChannel.bufferedAmount` et `bufferedamountlow`, utiles
pour appliquer une contre-pression applicative. Ce nombre exclut l’overhead et
les buffers de l’OS, de la carte réseau ou du matériel; il ne constitue donc
pas un plafond mémoire total. RFC 8831 recommande des messages d’au plus 16 KiB
quand l’interleaving SCTP n’est pas négocié. La taille réellement négociée et
les limites de chaque receiver devront être bornées et mesurées. Aucun de ces
standards ne prouve que le player de chaque TV peut consommer directement le
flux, effectuer un seek/Range sans assemblage complet ou conserver les plafonds
CPU/RAM du projet.

### Conditions de reprise

1. **Prototype de protocole isolé :** deux pairs synthétiques et un média
   généré, appairage à usage unique, empreinte vérifiée, mauvais fingerprint,
   rejeu, expiration et annulation. Aucun octet source ne doit être lu avant
   consentement et authentification réussis.
2. **Flux borné :** blocs applicatifs configurés et plafonnés, attente sur
   contre-pression, annulation de la lecture source et mesure du heap/RSS réel.
   Un test de 16/64/256 MiB doit conserver une mémoire proportionnelle au budget
   de file plutôt qu’à la taille totale du média.
3. **Contrat Peergos synthétique :** remplacer ensuite le `ReadableStream`
   simulé par une réponse locale qui reproduit `Response.body`, puis prouver
   lecture progressive, erreurs, Range/seek et absence de grant/URL/clé dans
   les messages, logs et stockages. Pas de compte ou grant Peergos réel.
4. **Qualification logicielle séparée par plateforme :** documenter pour
   Android TV/Cast, tvOS et Tizen les API et versions réellement utilisées,
   le player, les codecs, les limites et la méthode de distribution. Les faits
   Samsung ci-dessus restent limités à Game Mode; le receiver tvOS doit être
   validé avant de l’annoncer.
5. **Seuils de sécurité et ressources :** aucune fuite d’identifiants/secret,
   zéro lecture avant autorisation, aucune sauvegarde de progression par le
   receiver, pas de croissance non bornée, pas de transcodage silencieux et
   fermeture/effacement de l’état éphémère à la fin de session.
6. La qualification sur appareil réel appartient à une tranche séparée et
   requiert une autorisation distincte. Les deux téléviseurs de référence
   restent exclus tant qu’aucun accord de test matériel n’est donné.

### Sources Cycle 106

- [Google Cast — Web Receiver Overview](https://developers.google.com/cast/docs/web_receiver)
- [Google Cast — Registration](https://developers.google.com/cast/docs/registration)
- [Google Cast — Media messages and message-size limit](https://developers.google.com/cast/docs/media/messages)
- [Google Cast — Custom Web Receiver core features](https://developers.google.com/cast/docs/web_receiver/core_features)
- [Google Cast — Android TV Receiver Overview](https://developers.google.com/cast/docs/android_tv_receiver/)
- [Google Cast — Android TV Receiver core features](https://developers.google.com/cast/docs/android_tv_receiver/core_features)
- [Apple — Supporting AirPlay in your app](https://developer.apple.com/documentation/avfoundation/supporting-airplay-in-your-app)
- [Apple — App Store Connect workflow and TestFlight](https://developer.apple.com/help/app-store-connect/get-started/app-store-connect-workflow/)
- [Samsung — WebRTC cloud gaming on Tizen](https://developer.samsung.com/smarttv/develop/guides/cloud_gaming/cg_implement_webapp.html)
- [Samsung — TV application publication](https://developer.samsung.com/tv-seller-office/application-publication-process.html)
- [W3C — WebRTC Recommendation](https://www.w3.org/TR/webrtc/)
- [IETF — RFC 8831, WebRTC Data Channels](https://www.rfc-editor.org/rfc/rfc8831.html)
- [IETF — RFC 8827, WebRTC Security Architecture](https://www.rfc-editor.org/rfc/rfc8827.html)

Les audits détaillés sont conservés dans [`AUDIT_CYCLE106_FRONTEND.md`](AUDIT_CYCLE106_FRONTEND.md), [`AUDIT_CYCLE106_BACKEND.md`](AUDIT_CYCLE106_BACKEND.md), [`AUDIT_CYCLE106_DB.md`](AUDIT_CYCLE106_DB.md) et [`AUDIT_CYCLE106_TESTS.md`](AUDIT_CYCLE106_TESTS.md). Aucun test produit, test runtime ou parcours BrowserOS n’a été exécuté dans ce cycle documentaire.

## Cycle 107 — Spike local de pompe synthétique (14 décembre 2026)

Le helper isolé [`tools/cast_stream_spike.mjs`](tools/cast_stream_spike.mjs)
montre qu’un générateur synthétique `ReadableStream` peut fournir
16/64/256 Mio à la demande sans préallouer la taille totale, et que la pompe
peut réserver une place dans la file déclarée avant la lecture suivante. Les
chunks sont plafonnés à 256 Kio, la file applicative configurée à 1 Mio par
défaut et la source est annulée sur les interruptions/erreurs simulées.
Le test prouve l’ordre byte-exact des chunks. Comme le format transport n’a
pas de framing ni de numéro de séquence, la détection d’un paquet réordonné
reste une exigence distincte d’un futur protocole.

Résultats : [`QA_CYCLE107.md`](QA_CYCLE107.md) rapporte 24/24 tests réussis et
une mesure Node de flux synthétiques 16/64/256 Mio. Les RSS/heaps échantillonnés
incluent le runtime et le harnais, varient avec la machine et ne constituent
pas des seuils. Le plafond couvre uniquement la file applicative rapportée et
un chunk, pas les files source, moteur, OS, matériel ou réseau.

**Cette preuve ne lève pas le NO-GO Cast.** Elle n’établit aucun contrat
Peergos `Response.body` déployé, `RTCPeerConnection`, appairage/authentification,
E2EE de bout en bout, intégrité contre un pair, seek/Range, codecs, CPU/RAM
système ou compatibilité Android TV/tvOS/Tizen. Le code est hors du lecteur et
de l’interface; aucune API, DB, migration ou persistance n’a été ajoutée.
La disponibilité d’un receiver ou de son transport demeure à prouver séparément
par plateforme. Aucun site, service, grant, secret, S3, média utilisateur ou
téléviseur réel n’a été utilisé.

Validation exacte : `node --test tests/test_cast_stream_spike.cjs`
**24/24 PASS**; `node --check` sur le module et le test; CLI
`node tools/cast_stream_spike.mjs --measure`; `git diff --check` PASS.
