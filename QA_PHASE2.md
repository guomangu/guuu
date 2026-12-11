# Checklist QA — Phase 2 : inventaire des applications Peergos

## Portée

Cette phase valide un inventaire et une préparation documentaire. Elle ne prouve
pas qu'une application s'installe ou fonctionne sur une instance donnée. La
spécification produit demande 15 modules; cette liste n'est pas une preuve de
leur présence dans le catalogue officiel. Le détail des contrôles et les
résultats réellement observés sont consignés dans
[`QA_PHASE2_RESULTS.md`](QA_PHASE2_RESULTS.md).

## Contrôles statiques — état documentaire

- [x] Le rapport catalogue compare individuellement les 15 entrées à
  `Peergos/example-apps`, et sépare les dossiers visibles, les descriptions du
  README, les affirmations de la spécification et les éléments non confirmés.
  Voir [`PHASE2_CATALOG.md`](PHASE2_CATALOG.md).
- [x] La documentation officielle des Custom Apps est utilisée comme source du
  contrat de manifeste, des permissions, des routes documentées et de la CSP.
  Voir [`PHASE2_COMPATIBILITY.md`](PHASE2_COMPATIBILITY.md).
- [x] Inventaire statique des manifests pour les 15 entrées : 14 dossiers
  présents et leurs manifests inspectés, plus le chemin `jsdosbox/` vérifié
  comme absent au commit épinglé. Le contrôle retranscrit extensions/types,
  `launchable` / `folderAction` / `libraryFolders`, permissions et références
  visibles dans `assets/index.html`. Voir
  [`PHASE2_MANIFESTS.md`](PHASE2_MANIFESTS.md). Ce contrôle ne couvre pas les
  bundles ou dépendances appelés par les entry points.
- [x] Les permissions et le consentement runtime aux dossiers sont distingués;
  les réponses, routes ou capacités non établies sont signalées comme restant
  à tester.
- [ ] Provenance/licences des composants réellement distribués : **partiel**.
  [`PHASE2_LICENSES.md`](PHASE2_LICENSES.md) consigne les indications disponibles
  et les inconnues, mais ne revendique pas l'audit des bundles, notices et
  dépendances transitives.
- [ ] CSP et absence de trafic externe dans tous les assets livrés : **non
  vérifiés**. Les références locales repérées dans certains points d'entrée ne
  prouvent pas l'absence de requêtes dans les bundles, ressources indirectes ou
  comportements runtime.
- [x] Les rapports ne présentent pas les affirmations de la spécification ni les
  descriptions du README comme des fonctions testées.
- [x] Les vérifications locales documentaires `git diff --check` et l'état Git
  sont consignés dans le rapport de résultats.

Il n'y a pas de build ni de suite automatisée d'applications dans ce dépôt à ce
stade. L'absence de commande pertinente n'est pas une réussite de build ou de
tests.

## Essais exigeant une instance Peergos — non exécutés

- [ ] Importer des modules après validation de leur provenance, licence et
  permissions dans un compte de test.
- [ ] Vérifier la reconnaissance des manifests, les associations de fichiers,
  l'action de dossier et le lancement.
- [ ] Accorder puis révoquer un accès de dossier; tester les grants persistants,
  stale et l'absence d'accès après révocation.
- [ ] Observer le trafic réseau dans les outils navigateur et tester les
  ressources effectivement chargées.
- [ ] Tester les actions de lecture/édition nécessaires avec des fichiers de
  test et vérifier le périmètre des données transmises.

Ces contrôles sont bloqués tant qu'une instance Peergos et un compte de test ne
sont pas disponibles. Aucun résultat de test d'installation, d'E2E, de CSP ou
de fonctionnement des modules n'est déclaré.

## Critère de sortie de phase

La phase peut être considérée comme documentaire seulement lorsque l'inventaire,
les limites de compatibilité et les indications de licence sont lisibles et
traçables. L'installation et la recommandation d'un module restent suspendues
aux vérifications non terminées, notamment l'inspection des manifests,
dépendances et licences de chaque version retenue.
