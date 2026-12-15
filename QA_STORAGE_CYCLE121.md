# Cycle 121 — contrôle du stockage avant mise en service

## Périmètre

La modification du cycle 119 porte sur les ressources web du JAR. Le serveur
Java et ses contrats de stockage restent inchangés. Le bucket S3 configuré
contient les blocs lorsque `-use-s3 true` est effectif. Le répertoire local
Peergos conserve son état et sa configuration. Le bucket seul ne permet pas de
reconstituer l’instance. Les données privées de la Custom App sont des fichiers
Peergos, liés à son identité et aux permissions accordées.

Les options `-authed-s3-reads` et `-direct-s3-writes` contrôlent les accès
directs du navigateur. Les conserver pendant ce déploiement. Si les accès directs
sont activés, vérifier les origines et méthodes CORS exigées par la version et
le fournisseur. Éviter une règle globale `*` pour corriger une erreur de CORS.
Le [guide officiel Peergos](https://github.com/Peergos/Peergos#usage---self-hosting-with-s3-compatible-blockstore)
décrit le blockstore S3 et les particularités de MinIO. Source consultée le
15 décembre 2026. Vérifier les options sur la version réellement déployée.

## Vérification avant changement

1. Relever en lecture seule l’identité de l’image, du conteneur, du montage
   local et des options non secrètes. Ne pas afficher la configuration Peergos,
   les variables d’environnement ni les arguments pouvant contenir des clés.
2. Vérifier l’absence de transfert actif avant l’arrêt. Conserver l’image et
   la configuration précédentes. Arrêter proprement les écritures et le serveur
   avant une sauvegarde cohérente de l’état local. Garder la sauvegarde hors
   Git, chiffrée et à accès restreint. Prévoir un point de restauration S3
   compatible avec ce même instant selon les capacités du fournisseur.
3. Vérifier que le candidat reprend le montage, les permissions et les limites
   existants. Un seul serveur peut utiliser ce répertoire à la fois. Ne pas
   modifier ni supprimer des objets S3 pendant une mise à jour du JAR.

## Vérification fonctionnelle

Sur une instance isolée et un bucket de test séparé, avec un compte dédié,
créer un petit fichier synthétique au moyen de Peergos. Vérifier son contenu
après téléchargement, puis après redémarrage de l’instance. Vérifier par les
indicateurs ou journaux d’audit du fournisseur qu’une écriture et une lecture
de blocs ont eu lieu. Un `HeadBucket` ou un démarrage sans erreur ne prouve pas
ce parcours. Ne pas recopier de clés, noms de fichiers privés ou identifiants
de blocs dans le rapport. Ne pas utiliser de données utilisateur pour ce test.

Pour une vérification autorisée en production, employer uniquement un compte
de test dédié et des données synthétiques, avec une fenêtre de maintenance
compatible avec les transferts. Vérifier le retour du fichier par Peergos et
les opérations de blocs côté fournisseur. Si ces conditions ou la télémétrie
manquent, noter la preuve S3 comme non vérifiée. Ne jamais lancer un autre
serveur sur le volume actif, ni modifier directement les objets du bucket.

## Retour arrière

En cas d’échec, arrêter le candidat, puis redémarrer l’image précédente avec
le même état local et le même bucket si leur compatibilité est confirmée.
Vérifier disponibilité, lecture du fichier de test et absence de transferts
interrompus. Une restauration d’état exige un point cohérent local et S3 et
une décision distincte sur les écritures postérieures à la sauvegarde. Tester
la restauration sur une copie et un bucket séparés avant toute action destructive.

## Contrôles effectués dans ce jalon

- Tests unitaires de configuration sécurisée et de configuration média publique
  réussis, 16 tests sur 16. Les tests emploient des répertoires temporaires.
- Aucun accès au bucket, secret, compte ou volume de production. Aucune migration
  de base de données ni écriture de stockage réelle dans ce jalon.
- Les contrôles de persistance et de restauration décrits ci-dessus restent à
  exécuter dans un environnement autorisé. Voir [INFRASTRUCTURE.md](INFRASTRUCTURE.md)
  pour les conditions de sauvegarde cohérente et les limites de la procédure.
