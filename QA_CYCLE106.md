# Cycle 106 — Évaluation du transport Cast multiplateforme

**Statut :** décision documentaire intégrée; aucun code produit ni transport Cast
implémenté.
**Décision : NO-GO** pour activer le cast ou le promouvoir comme fonction
disponible. WebRTC DataChannel est gardé comme candidat de prototype synthétique
uniquement.

## Résultat

Les sources primaires établissent plusieurs briques, sans prouver une solution
de bout en bout pour Peergos :

- Google Cast sépare sender et receiver ([Web Receiver](https://developers.google.com/cast/docs/web_receiver)). Le receiver Default lit une URL; un receiver personnalisé doit être hébergé et enregistré ([Registration](https://developers.google.com/cast/docs/registration)). La page officielle [Media messages](https://developers.google.com/cast/docs/media/messages) borne un message point-à-point à 64 KBytes. Cast Connect désigne un parcours différent, où une app native Android TV implémente le receiver ([Android TV Receiver](https://developers.google.com/cast/docs/android_tv_receiver/)). Aucun de ces mécanismes ne doit recevoir l’URL ou le grant Peergos.
- La documentation Apple [Supporting AirPlay in your app](https://developer.apple.com/documentation/avfoundation/supporting-airplay-in-your-app) explique le sender AirPlay et le sélecteur de route. Elle ne démontre pas ici un receiver tvOS générique, ni la prise en charge de DataChannel par celui-ci. Cette capacité est **non vérifiée**, pas déclarée impossible.
- Samsung décrit WebRTC pour le cas cloud-gaming Game Mode sur modèles 2022+ Web Engine M85+ ([documentation Game Mode](https://developer.samsung.com/smarttv/develop/guides/cloud_gaming/cg_implement_webapp.html)), avec exigences de configuration et de pistes. Cela ne permet pas de conclure à l’absence ou à la disponibilité de WebRTC/DataChannel hors de ce cas, et ne qualifie pas un receiver média générique. La publication passe par [TV Seller Office](https://developer.samsung.com/tv-seller-office/application-publication-process.html).
- [RFC 8831](https://www.rfc-editor.org/rfc/rfc8831.html) décrit SCTP/DTLS/ICE comme transport de DataChannel. Le chiffrement des endpoints ne reconnaît pas le receiver choisi par l’utilisateur; [RFC 8827](https://www.rfc-editor.org/rfc/rfc8827.html) décrit le besoin d’authentifier indépendamment l’identité du pair. Le W3C expose [`bufferedAmount`](https://www.w3.org/TR/webrtc/#dom-rtcdatachannel-bufferedamount), utile à la contre-pression mais excluant les buffers système et matériels.

Il n’existe donc pas encore de preuve d’appairage authentifié, d’accès
progressif à une réponse Peergos, de seek sans buffer complet, de codecs
compatibles ou de limites RAM/CPU sur Android TV, tvOS et Tizen. Aucun endpoint
de signalisation, table ou document de session, contrôle UI ou changement de
player n’est justifié. La source reste propriétaire de `watch-progress.json`;
l’état d’une future session doit rester éphémère jusqu’à démonstration d’un
besoin différent.

## Audits intégrés

- [`AUDIT_CYCLE106_FRONTEND.md`](AUDIT_CYCLE106_FRONTEND.md) — Google Web
  Receiver, App ID, limites des messages et différence avec Cast Connect.
- [`AUDIT_CYCLE106_BACKEND.md`](AUDIT_CYCLE106_BACKEND.md) — sécurité
  DataChannel, fingerprint/signaling, TURN, flux et plafonds.
- [`AUDIT_CYCLE106_DB.md`](AUDIT_CYCLE106_DB.md) — aucune persistance Cast ni
  migration justifiée; progression écrite depuis la source.
- [`AUDIT_CYCLE106_TESTS.md`](AUDIT_CYCLE106_TESTS.md) — protocole QA proposé,
  seuils synthétiques et conditions NO-GO; les étapes ne sont pas exécutées.
- [`CAST_ARCHITECTURE_DECISION.md`](CAST_ARCHITECTURE_DECISION.md) — décision
  formelle, comparaison et critères de reprise.

## Validation et limites

- **Documentation uniquement.** `git diff --check` a passé pour les quatre
  rapports de workers; aucune compilation, suite de tests produit ou mesure de
  débit/CPU/RAM n’a été exécutée parce qu’aucun code n’a changé.
- **BrowserOS : NON EXÉCUTÉE**, aucune interface n’ayant été modifiée. Aucun
  onglet n’a été listé/ouvert et aucune navigation de site n’a eu lieu.
- Aucun accès à `guuu.fr`, runtime Peergos, bucket S3, secret, grant réel,
  fichier média ou téléviseur. Les deux appareils LAN de référence n’ont pas
  reçu de trafic, appairage, contrôle, lancement d’app ou diffusion.
- Les critères quantifiés de backpressure et de mémoire dans le plan QA sont
  des seuils initiaux de test proposés, pas des limites validées sur un
  receiver ou une machine cible.

## Conditions de reprise

1. Réussir d’abord les tests de protocole avec deux pairs synthétiques,
   mauvais fingerprint, rejeu, expiration et annulation avant le premier octet.
2. Démontrer les blocs bornés, la contre-pression et l’absence de mémoire
   proportionnelle à la taille totale du média.
3. Vérifier ensuite une réponse synthétique ayant le contrat `Response.body`
   Peergos; aucune route, clé, grant ou donnée média privée ne doit traverser
   la signalisation.
4. Qualifier séparément le player, les codecs, seek, distribution et
   contraintes du receiver de chaque plateforme avant de parler de compatibilité.
5. Tout essai sur TV appartient à un jalon ultérieur avec autorisation
   distincte. Les téléviseurs de référence restent exclus.

## Intégration Git

Les quatre rapports workers ont été fusionnés dans `main` depuis leurs
worktrees dédiés. Commits de rapports : `8092a49` (frontend), `c38d34e` (DB),
`95aefd5` (backend), `6dace5d` (QA). Commits d’intégration : `de8c5db`,
`8599c7e`, `f233fc1`, `92e0fe5`. Les quatre worktrees étaient propres après les
fusions.
