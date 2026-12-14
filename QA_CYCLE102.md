# QA Cycle 102 — Décision d’architecture Cast E2EE

## Résultat

Revue documentaire de l’architecture et de la sécurité Cast terminée. La
décision est **NO-GO pour transmettre directement au receiver l’URL Peergos,
un grant, une clé ou une route actuelle**. Une session applicative dédiée,
appairée et chiffrée de bout en bout est la cible proposée, mais sa faisabilité
et les transports par plateforme restent à démontrer. Le Cast reste désactivé.

La décision complète, ses menaces et ses critères d’acceptation sont dans
[`CAST_ARCHITECTURE_DECISION.md`](CAST_ARCHITECTURE_DECISION.md). La note
historique [`CAST_ARCHITECTURE.md`](CAST_ARCHITECTURE.md) renvoie vers cette
décision et ses nouveaux blocages.

## Audits intégrés

- **Frontend :** le client construit `/folder/<grantId>/<path>` avec credentials
  same-origin; le cast natif, Remote Playback et AirPlay sont désactivés. Aucun
  adapter Cast/receiver n’est présent. Aucun changement de code frontend n’est
  nécessaire pour enregistrer la décision.
- **Backend :** le contexte d’autorisation Peergos réside dans le Service
  Worker et l’application parente; aucune capability de session receiver
  documentée ou endpoint de broker n’a été trouvé dans le contrat audité.
  Aucun service/API backend ne peut être considéré comme fournisseur d’accès
  pour un téléviseur.
- **Données :** aucune base relationnelle/migration n’est requise pour un
  prototype éphémère. L’identité de session, les clés et toute permission
  temporaire doivent rester en mémoire. Ne pas stocker un `grantId`, une URL,
  une clé privée ou une capability dans `watch-progress.json`/`/data`.
- **Tests :** la suite existante vérifie que le cast demeure bloqué. Les futurs
  tests synthétiques doivent couvrir consentement, identité receiver, échec
  d’appairage, rejeu, altération, limitation au média choisi, annulation,
  confidentialité des messages et absence d’écriture de progression à zéro.
  Aucun test de code n’a été ajouté ou exécuté dans ce jalon documentaire.

## Sources et vérifications

Sources primaires : documentation Peergos Custom Apps, WebKit AirPlay/MSE,
Google Cast Web Receiver/Custom Receiver, Samsung Smart View Sender/Receiver et
W3C Remote Playback. Les liens sont consignés dans
[`CAST_ARCHITECTURE_DECISION.md`](CAST_ARCHITECTURE_DECISION.md).
AnythingLLM a été interrogé au début du cycle et n’est pas configuré; aucune
requête de recherche interne n’a été envoyée.

Validation effectuée :

- revue des contrats/documentation et de la route média dans le code;
- `git diff --check` : **PASS**;
- revue UI BrowserOS : **non requise** (aucun changement d’interface);
- tests unitaires/build : **non exécutés** (aucun code modifié);
- appareils/réseau : **aucune requête, redécouverte, association, contrôle,
  lancement d’app, requête de lecture ni diffusion** vers les deux TV repères;
- aucun runtime Peergos, grant réel, bucket S3, secret ou média utilisateur
  utilisé.

## Limites restantes

La capacité du Service Worker à exposer un flux `Response.body` au code de
l’application n’a pas été testée. Aucun protocole de pairing/clé n’a été
implémenté ou audité; aucune mesure de débit/mémoire/CPU n’a été prise; aucun
codec, modèle ou firmware réel n’a été validé. La cible receiver demeure une
hypothèse à qualifier avant d’ouvrir un jalon d’implémentation.
