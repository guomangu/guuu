# Cahier des charges — guuu

## Objectif

Développer une plateforme auto-hébergée autour de Peergos pour le stockage E2EE, les outils de travail et la lecture multimédia, conformément à la spécification technique complète :

`sp_cification_technique_peergos_drive_media_center (1).md`

Lire cette spécification avant chaque jalon concerné. Elle définit les exigences produit et critères d’acceptation; les règles de travail restent celles du dépôt et de l’utilisateur.

## Priorités de conception

- Préserver le chiffrement de bout en bout et la confidentialité des fichiers et métadonnées.
- Respecter l’isolation des Custom Apps Peergos, la CSP sans CDN et les bibliothèques embarquées localement.
- Livrer des composants reproductibles, documentés et vérifiables dans ce dépôt.
- Garder les secrets hors du dépôt. Préparer les configurations de déploiement sans lancer de déploiement externe ni créer de ressources DNS ou S3 tant que les paramètres et identifiants correspondants ne sont pas fournis.
- Valider chaque jalon avant de le déclarer terminé; signaler explicitement les validations qui nécessitent un serveur Peergos, un domaine, un bucket S3 ou des clients réels.
