# Cycle 23 QA — fenêtre mémoire du Comic Reader

## Résultat

Le jalon borne le rendu vertical du Comic Reader : au plus deux décompressions simultanées et trois ressources image résidentes. Le helper conserve l’API Peergos existante; le backend confirme qu’aucun changement d’API n’est nécessaire. Le fallback sans `IntersectionObserver` force le mode Page simple et le suivi de progression ne mesure que les pages candidates proches.

TanStack Virtual a servi de benchmark de principe : bibliothèque headless pour la virtualisation de longues listes, sous licence MIT ([dépôt](https://github.com/TanStack/virtual), [documentation](https://github.com/TanStack/virtual/blob/main/docs/introduction.md)). Aucun code ni dépendance n’a été repris; l’implémentation reste sans framework et les ressources des Custom Apps restent locales, sans CDN.

## Tests automatisés

- Tests synthétiques du contrôleur et du store de progression : activations dédupliquées, limites de concurrence et de ressources, libération hors fenêtre, résultats asynchrones obsolètes, `dispose`, erreurs, chargements de progression HTTP 404/erreur, et écritures concurrentes.
- Test statique du fallback sans `IntersectionObserver` et du suivi limité aux candidats proches.
- Dernière exécution ciblée : **15/15 tests PASS**.
- Suite Phase 4 : `node --test peergos-phase4-tests/*.test.cjs` — **100/100 tests PASS**.
- Vérifications : `node --check` sur `app.js`, `page-resource-window.js` et `progress-store.js` — PASS; `git diff --check` — PASS.

Commande de mesure mémoire :

```sh
/usr/bin/time -f 'maxrss=%MKB' node --test peergos-phase4-tests/comic-reader-resources.test.cjs peergos-phase4-tests/comic-reader-progress-store.test.cjs
```

Dernière mesure relancée pendant la revue finale : **63 140 KiB de RSS maximal** pour le processus Node complet. C’est une mesure de processus, pas de cgroup. Les tests sont synthétiques, à faible coût; ils n’utilisent ni archive ni média utilisateur et ne lancent pas FFmpeg.

## Revue BrowserOS Neo

- **PASS — disponibilité racine uniquement :** `https://guuu.fr/` a répondu HTTP 200 et affiché Peergos ainsi que « Rester connecté ».
- **NON VÉRIFIÉ — route de l’application :** non visitée, faute de session authentifiée. Aucun formulaire n’a été manipulé.

Cette revue de disponibilité ne remplace pas les tests automatisés et ne valide pas le parcours de l’application.

## Intégration et limites

- Tests précédents : `1b8636a`, `fe0b94f`; frontend initial `f6d5559`, intégré par `9d7202c`.
- Fallback corrigé dans `3ee6ac3`, intégré par `949c211`.
- Test statique ajouté dans `39ba0ae`.
- Après la première intégration, les résultats étaient 14/14 tests ciblés et 99/99 tests Phase 4; les nombres ci-dessus sont ceux de la revalidation après le correctif de fallback.
- Le fichier référencé par `CAHIER_DES_CHARGES.md`, `sp_cification_technique_peergos_drive_media_center (1).md`, est absent du workspace; ce rapport se fonde donc sur le cahier présent, le README de l’application, l’audit de code et les validations indiquées.

Les tests automatisés passent. La disponibilité du domaine racine est confirmée; le parcours authentifié de l’application reste à vérifier dans une session utilisateur.
