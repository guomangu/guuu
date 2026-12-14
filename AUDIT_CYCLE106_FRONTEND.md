# Cycle 106 — Audit frontend Google Cast / Android TV

**Périmètre :** documentation du sender Web et du receiver Google Cast, avec comparaison Cast Connect sur Android TV. Aucun code ni écran n’a été modifié. Sources officielles consultées le 14 décembre 2026.

## Constats utiles au modèle Peergos

- Google distingue le sender (navigateur/app qui commande) et le receiver (appareil qui affiche et lit le média). Un Web Receiver est une app HTML/JavaScript distincte exécutée sur l’appareil cible; un receiver personnalisé doit être hébergé. Le chemin standard de lecture Cast utilise une information média `contentUrl`/`contentId` chargée dans le receiver. L’URL Peergos courante dépend du contexte d’authentification et du service worker de la Custom App. La fournir comme `contentUrl` ferait donc sortir une capacité privée de ce contexte.
- Le **Default Media Receiver** ne nécessite pas d’enregistrement d’application, mais il n’offre pas le receiver applicatif personnalisé nécessaire pour établir et afficher une session Peergos E2EE. Le **Custom Web Receiver** et le **Styled Media Receiver** doivent être enregistrés dans la Cast SDK Developer Console pour recevoir un App ID. Google demande aussi l’enregistrement d’un appareil Cast pour tester un receiver non publié; le receiver personnalisé doit être servi en HTTPS pour la publication. Le Default Receiver ne peut pas être traité comme une solution permettant d’injecter une logique d’autorisation ou un protocole Peergos.
- L’intégration du **Web Sender SDK** charge le script de Google depuis `https://www.gstatic.com/cv/js/sender/v1/cast_sender.js?loadCastFramework=1`. Une éventuelle intégration web devrait donc revoir CSP, disponibilité réseau et approvisionnement de l’App ID. Cela ne doit pas être ajouté au client tant que le protocole receiver n’est pas défini.
- Le Web Receiver expose les canaux de messages personnalisés sous `urn:x-cast:`. Google documente une limite de **64 KiB pour les messages point-à-point**. Ces messages conviennent aux commandes/états et métadonnées bornées, pas au transport du média complet. Si un prototype retenait un Web Receiver, le plan média devrait être un transport distinct et mesuré (par exemple un canal WebRTC adapté), avec authentification du pair liée à un appairage hors canal. Cast n’apporte pas à lui seul cette propriété E2EE applicative.
- Android TV ne désigne pas un unique receiver Cast. Un **Web Receiver** Cast peut s’exécuter sur un appareil Android TV; séparément, **Cast Connect** permet à une app native Android TV d’agir en receiver Cast. Cast Connect fournit les messages et états Cast, mais nécessite une app receiver native et une intégration sender compatible. Pour un développement/test natif, Google associe le nom de package au Cast App ID et demande d’enregistrer le numéro de série logiciel Cast du device; sans cette inscription, les apps natives installées hors Play Store ne sont pas admises dans ce parcours de test.

## Conséquences de conception

1. Garder les contrôles de diffusion désactivés pour les médias Peergos tant que le receiver ne dispose pas d’une identité d’appairage vérifiée et d’un canal média authentifié distinct du transport de contrôle Cast.
2. Ne jamais placer un grant, une URL `/folder/<grantId>/…`, un cookie ou une clé dans `contentUrl`, `contentId`, les paramètres d’application, les messages Cast ou les logs. Un identifiant de session opaque et temporaire peut servir à la signalisation seulement après spécification et revue sécurité.
3. Séparer explicitement l’évaluation de deux livrables Android TV : receiver Web Google Cast (déploiement/HTTPS/App ID) et application receiver native via Cast Connect (package/install/distribution). Leur disponibilité technique ne vaut pas compatibilité du flux Peergos.
4. Concevoir le protocole média avec blocs bornés, contre-pression, annulation et retour d’état. Les messages Cast personnalisés transportent uniquement contrôle et état compact; aucun segment média ne doit être encapsulé dans ces messages.
5. Avant toute UI, bâtir un prototype synthétique source↔receiver qui prouve l’identité mutuelle attendue, les séquences rejetées, le débit/latence, le seek et les plafonds RAM/CPU. Il doit fonctionner sans Peergos réel ni appareil du réseau utilisateur.

## Sources officielles

- [Google Cast — Web Receiver Overview](https://developers.google.com/cast/docs/web_receiver)
- [Google Cast — Registration](https://developers.google.com/cast/docs/registration)
- [Google Cast — Integrate Cast SDK into a Web Sender](https://developers.google.com/cast/docs/web_sender/integrate)
- [Google Cast — Custom Web Receiver core features](https://developers.google.com/cast/docs/web_receiver/core_features)
- [Google Cast — Android TV Receiver Overview](https://developers.google.com/cast/docs/android_tv_receiver/)
- [Google Cast — Android TV Receiver core features](https://developers.google.com/cast/docs/android_tv_receiver/core_features)
- [W3C — WebRTC Recommendation](https://www.w3.org/TR/webrtc/)
- [IETF — RFC 8831, WebRTC Data Channels](https://www.rfc-editor.org/rfc/rfc8831)
- [Peergos — Custom Apps](https://book.peergos.org/features/apps.html)

## Hors périmètre et limites

Cette analyse ne teste pas un modèle Android TV, Chromecast, réseau ou compte Google. Elle ne modifie aucun receiver, ne charge pas de SDK, n’effectue aucune découverte, association ni diffusion. Le fait qu’un canal WebRTC fournisse des protections au niveau transport ne démontre pas à lui seul l’identité du pair voulue par Peergos : l’association de clés et la révocation de session restent à spécifier et à tester.
