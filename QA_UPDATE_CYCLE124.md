# Cycle 124 — demande de mise à jour Peergos

## Constat vérifié le 15 décembre 2026

Le JAR candidat 119 documenté au cycle 122 porte dans son manifeste
`Implementation-Version: web-ui/d240ea420338713aa8ac6c4c1b2bba08aaf79dd5`.
Le sous-module Peergos de cette révision est
`9de7934d65a9cd6460468ce1cafae87808128667`. Son code définit
`UserService.CURRENT_VERSION` à `1.45.0`.

L’API GitHub officielle `releases/latest` indique `v1.46.0`, publiée le
15 décembre 2026 à 11:50 UTC, au commit
`5fe0c23267e7d8cc919ff17f31fa4439f1ecd59f`. Le tag correspond au HEAD
amont observé. La comparaison GitHub compte 54 commits après la base GUUU,
sans commit en sens inverse. Le sous-module du tag est
`e8a57144ef62ae6fcb7ca0242d990d761e078c3c`.
Les notes annoncent notamment des améliorations des transferts S3 et de la
protection des applications personnalisées sur les clients bureau et Android.
Le détail de leur effet sur notre déploiement web reste à tester.

Sources primaires consultées le 15 décembre 2026

- [Dernière version publiée](https://github.com/Peergos/web-ui/releases/latest)
- [Notes v1.46.0](https://github.com/Peergos/web-ui/releases/tag/v1.46.0)
- [Comparaison de la base avec v1.46.0](https://github.com/Peergos/web-ui/compare/d240ea420338713aa8ac6c4c1b2bba08aaf79dd5...v1.46.0)
- [Détection dans App.vue](https://github.com/Peergos/web-ui/blob/d240ea420338713aa8ac6c4c1b2bba08aaf79dd5/src/components/App.vue#L537)
- [Comparaison de version dans UserContext](https://github.com/Peergos/Peergos/blob/9de7934d65a9cd6460468ce1cafae87808128667/peergos/src/peergos/shared/user/UserContext.java#L1558)

Le code du toast compare la version du serveur aux versions publiées sous
`/peergos/releases`. Le lanceur possède aussi son propre contrôle des mises à
jour des Custom Apps à partir de leur manifeste source. Le texte exact du
toast vu par l’utilisateur n’a pas été fourni, donc son origine précise reste
à confirmer dans l’interface.

## Mise à niveau recommandée

1. Construire depuis un checkout séparé du tag `v1.46.0`, avec le sous-module
   récursif épinglé. Utiliser Java 25 et Ant selon le README amont. Vérifier
   SHA, manifeste et provenance de l’artefact, puis conserver son empreinte.
2. Reporter le correctif GUUU sur cette base. Les quatre fichiers contrôlés
   `App.vue`, `AppNavigation.vue`, `AppSandbox.vue` et `sandbox.js` sont
   identiques entre d240ea4 et le tag lors de cette comparaison. Cela ne
   garantit pas la compatibilité des autres ressources ni des classes Java.
3. Construire et tester le JAR complet de la nouvelle base, avec les classes
   Java et les ressources web correspondantes. L’assembleur du cycle 119 ne
   remplace que les ressources web d’un JAR existant. Modifier seulement le
   numéro annoncé ou réutiliser les classes de 1.45 ne réalise pas la mise à
   niveau. Un JAR amont brut perdrait la navigation GUUU.
4. Sur une instance isolée et des données synthétiques, vérifier les huit
   entrées, la zone principale, les gardes de navigation, les grants, la CSP,
   les transferts et les lectures S3. Vérifier les migrations et le retour
   arrière sur une copie cohérente de l’état local et du stockage concerné.
5. Préparer une fenêtre d’exploitation. Sauvegarder l’état local à l’arrêt,
   conserver le conteneur et le digest précédents, les paramètres privés et
   la protection du bucket. Ne jamais démarrer deux serveurs sur le même
   volume. Une restauration des données après écritures demande une décision
   distincte. Vérifier les accès publics et les limites de ressources.

Le cycle 124 n’a modifié aucun service de production. Une mise à jour complète
du serveur reste à construire et à valider si elle n’est pas effectuée par le
coordinateur. Les [instructions de construction](BUILD_CYCLE119.md) et le
[runbook](RUNBOOK_RELEASE_CYCLE121.md) décrivent l’ancienne base.
