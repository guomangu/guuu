# Pratiques Peergos appliquées à GUUU

## Sources de référence

- [Applications personnalisées](https://book.peergos.org/features/apps.html) décrit le manifeste, les permissions, les dossiers autorisés, le bac à sable et les paramètres de thème et de langue.
- Les [sources de l’interface](https://github.com/Peergos/web-ui/tree/d240ea420338713aa8ac6c4c1b2bba08aaf79dd5) décrivent la construction et la navigation. Le correctif GUUU vise cette révision précise.
- [Stockage des blocs](https://book.peergos.org/architecture/immutable.html) décrit le stockage des blocs chiffrés sur disque ou sur un service compatible S3.
- [Reprise des téléversements](https://book.peergos.org/features/resumable-uploads.html) présente les mécanismes de reprise de Peergos.

## Intégration de la suite

La suite utilise un manifeste `peergos-app.json` et les permissions `READ_CHOSEN_FOLDER`, `EDIT_CHOSEN_FILE` et `STORE_APP_DATA`. L’utilisateur choisit les dossiers accessibles et peut révoquer les autorisations dans Peergos. Les modules passent par le bac à sable et les API de Peergos. Le correctif du menu ouvre ce même bac à sable et accepte uniquement les identifiants des huit modules connus. Les changements de module passent par les contrôles de travail en cours de la suite.

Le menu natif dépend d’une interface Peergos construite avec le correctif et de l’installation de `Peergos_GUUU`. Les tests locaux et la compilation de l’interface ne remplacent pas une vérification des permissions, de la navigation et des écritures sur une instance réelle. La procédure figure dans [BUILD_AND_ROLLBACK_CYCLE116.md](BUILD_AND_ROLLBACK_CYCLE116.md).

Les applications utilisent des ressources locales. La conversion FFmpeg dans Clip Studio reste suspendue. La diffusion Cast reste indisponible. Vérifier les dépendances et la politique CSP de Peergos lors de toute réactivation.

## Stockage et exploitation

Le serveur est configuré avec `-use-s3 true` pour le stockage des blocs. Le répertoire de données Peergos contient également sa configuration et son état local. Il doit être conservé et sauvegardé avec la configuration du serveur. L’existence d’un bucket accessible ne démontre pas à elle seule une lecture et une écriture complètes depuis un compte.

Avant la mise en production d’une modification, vérifier une écriture et une lecture depuis Peergos, les autorisations révocables, la reprise des transferts et la restauration de l’état local. Conserver l’image précédente et ses paramètres pour le retour arrière. Ne pas lancer deux serveurs sur le même répertoire de données.
