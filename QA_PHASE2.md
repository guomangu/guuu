# Checklist QA — Phase 2 : inventaire des applications Peergos

Cette phase documente le catalogue officiel et les contrats décrits par Peergos. Elle ne prouve pas qu'une application s'installe ou fonctionne sur une instance donnée. Le nombre d'éléments de la spécification est une demande produit, pas une preuve de présence dans le dépôt officiel.

## Contrôles statiques reproductibles

- [ ] Relever le dépôt `Peergos/example-apps`, sa branche observée, la date de consultation et les liens officiels utilisés. Distinguer dossiers réels, noms présents seulement dans le README et éléments absents.
- [ ] Comparer individuellement les 15 entrées de la spécification avec l'arborescence et le README actuels. Ne pas déduire qu'un module existe parce qu'il est cité dans la spécification ou parce qu'un projet tiers est lié.
- [ ] Pour chaque app candidate, vérifier le vrai `peergos-app.json` : nom, extensions/types, `launchable`, `folderAction`, `libraryFolders` et permissions. Vérifier les limites de longueur et le format du manifeste dans la [documentation Custom Apps](https://book.peergos.org/features/apps.html).
- [ ] Vérifier chaque permission demandée contre la liste de permissions documentée. Ne pas traiter la sélection de dossiers/grants comme une permission de manifeste; contrôler que le consentement est obtenu à l'exécution et que les réponses sont inspectées.
- [ ] Comparer les appels suggérés aux endpoints documentés (`/folders`, `/grants/`, `/folder/:grantId/`, `/data/`, `/save/`, `file-picker`, `chat`). Marquer comme non confirmés les routes, méthodes, paramètres ou capacités qui ne figurent pas dans la documentation officielle.
- [ ] Documenter les sources upstream de chaque dépendance, sa licence dans le dépôt concerné, les avis de copyright requis et les versions utilisées. Une licence absente ou ambiguë signifie « ne pas redistribuer/embarquer » avant clarification; le caractère public d'un dépôt n'est pas une licence.
- [ ] Vérifier les dépendances embarquées et les références réseau dans les assets (scripts, styles, polices, WASM). La compatibilité CSP doit être vérifiée pour le contenu effectivement livré; la mention d'une app dans le README n'atteste pas l'absence de CDN.
- [ ] Appliquer les permissions minimales nécessaires, puis inspecter les écrans de consentement et l'avertissement de confiance pour chaque module. Les échanges WebRTC ne sont pas bloqués par la CSP documentée.
- [ ] Confirmer que le rapport d'inventaire sépare les faits observés, les déclarations README, les affirmations de la spécification et les hypothèses non testées.

Commandes locales génériques pour les modifications documentaires :

```sh
git diff --check
git status --short
```

Il n'y a pas de build ni de suite automatisée d'applications dans le dépôt au moment de cet audit; l'absence de commande de build pertinente doit être signalée plutôt que présentée comme une réussite.

## Essais exigeant une instance Peergos

- [ ] Importer uniquement les modules retenus après revue de provenance, licence et permissions dans un compte de test.
- [ ] Vérifier que Peergos reconnaît chaque manifeste et que les associations de fichiers, l'action de dossier et le lancement correspondent aux champs déclarés.
- [ ] Accorder puis révoquer un accès de dossier; vérifier la gestion d'un grant persistant, d'un grant devenu stale et l'absence d'accès après révocation.
- [ ] Ouvrir les outils de développement réseau et confirmer que l'app fonctionne sans requête CDN ou service tiers non autorisé.
- [ ] Tester les actions de lecture/édition réellement nécessaires avec des fichiers de test, puis vérifier qu'aucune donnée ne quitte l'environnement Peergos attendu.

## État de cette phase

- L'inventaire, la documentation des contrats et la revue des licences peuvent être contrôlés statiquement à partir des sources citées dans les rapports associés.
- Aucun module n'a été importé dans une instance Peergos pendant cette phase; aucune installation, aucun parcours fonctionnel ni aucune vérification E2E n'est déclaré réussi.
- La validation doit rester ouverte pour tout composant dont la licence, le manifeste ou la provenance n'est pas vérifiable.
