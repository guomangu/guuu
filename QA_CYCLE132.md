# Cycle 132 — retrait des outils historiques et candidat natif

## Périmètre

La suite active expose Media Center et Comics & Manga. PDF Studio, Clip Studio,
Podcaster, Kanban, Agenda et Wiki restent présents dans les sources historiques
pour les installations existantes. Ils sont retirés du menu et des ressources
publiques intégrées au nouveau JAR. Aucune donnée privée n’est supprimée et
aucune application déjà installée dans un compte n’est désinstallée.

Les outils communautaires font l’objet d’un inventaire et d’une procédure
d’installation explicite dans [COMMUNITY_INSTALL.md](COMMUNITY_INSTALL.md).
Leur installation reste facultative et dépend des droits de redistribution
et des permissions propres à chaque application.

## Construction et vérification du candidat

Deux constructions indépendantes depuis le JAR 130 épinglé ont produit le même
fichier de SHA-256 `203eb0ea589a24673b7935020ba654fd3c97968ed4a067f062717a30c8db55d4`.
Le candidat local se trouve dans `workspace/guuu-native-cycle132/Peergos.jar`.
La procédure reproductible figure dans
[la documentation de construction](integrations/peergos-web-ui/cycle132.md).

La comparaison avec le JAR 130 a vérifié les octets de chaque remplacement,
les ressources retirées et les attributs SRI des pages de démarrage. Les autres
entrées ont les mêmes tailles et CRC. Les 28 241 classes Java et le service
worker de sandbox sont inchangés. Le candidat contient 30 012 entrées contre
30 073 auparavant, avec 41 remplacements et 61 ressources publiques retirées.
La construction contrôle aussi les CRC du JAR complet.

## Validation automatisée

`python3 -B tools/run_validation.py` a validé les 14 suites sur la branche
principale. Le contrôle a été exécuté sous une limite mémoire de 384 Mio,
avec un répertoire temporaire sur disque. Un essai antérieur utilisant le
répertoire temporaire en mémoire a rencontré des erreurs d’écriture lors
des tests qui copient les anciennes distributions. Les tests concernés
ont ensuite réussi avec le répertoire sur disque.

Le lanceur inclut les contrôles du menu actif, les protections de navigation,
les audits des permissions, la construction native, les paquets autonomes et
l’inventaire communautaire. Les tests historiques conservent leurs propres
références aux anciennes versions.

## Revue BrowserOS Neo

**PASSÉE sur prévisualisation locale synthétique** à
`http://127.0.0.1:18989/assets/index.html`. L’onglet du projet a été réutilisé.
La page d’accueil affiche les deux outils attendus. La sélection de Media
Center ouvre la bibliothèque, la vue Films et le formulaire d’enrichissement
par lot. La sélection de Comics & Manga ouvre son interface de lecture avec
les commandes de pagination. Le retour à l’accueil fonctionne. Le serveur
de prévisualisation a été arrêté après la revue. Aucun compte réel n’a été utilisé.

## Diffusion synthétique avec le service worker du candidat

Le test ci-dessous utilise Chromium, Playwright et FFmpeg installés séparément.
Il démarre un serveur HTTP local simulant le port privé de Peergos et charge
le service worker et le récepteur depuis le JAR candidat.

```sh
NODE_PATH=/chemin/node_modules \
GUUU_NATIVE_JAR=/chemin/Peergos.jar \
CHROMIUM_EXECUTABLE=/chemin/chrome \
  node tools/smoke_cast_cycle130.cjs
```

Deux contextes Chromium ont reçu de l’audio et 23 images vidéo 320 × 180.
L’empreinte a été comparée aux deux extrémités. Aucune capture n’a précédé
le consentement. L’arrêt, le rejet d’une empreinte différente et d’un relais,
ainsi que l’absence de candidats dans une page à politique restreinte ont
été vérifiés. Ce test n’exécute pas de serveur Java Peergos et ne valide pas
un téléviseur physique.

## Limites

Le test navigateur avec un compte Peergos réel isolé, l’installation du JAR
candidat sur un serveur complet et les récepteurs physiques restent à valider.
Les appels TMDb réels exigent un jeton fourni par l’utilisateur et son accord.
La revue par lot avec réponses synthétiques est décrite dans
[QA_METADATA_BATCH.md](QA_METADATA_BATCH.md). Les applications communautaires
ne sont pas installées par ce JAR. Aucun déploiement n’a été effectué pendant
ce jalon.
