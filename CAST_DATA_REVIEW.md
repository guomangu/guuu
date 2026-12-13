# Cast multiplateforme — revue stockage et progression

## Périmètre

Revue statique de la progression, du lecteur audio/vidéo, des sous-titres et des
frontières de persistance du Media Center. Aucun schéma, stockage, endpoint ou
média n’a été modifié; aucune session Peergos réelle ou TV n’a été utilisée.

## Données et flux existants

| Élément | Implémentation actuelle | Conséquence pour un adaptateur AirPlay natif |
|---|---|---|
| Progression distante | `watch-progress.json`, sous `items`; chaque entrée contient `positionSeconds`, `durationSeconds`, `updatedAt`, `completed`. | Le même document peut rester la source de progression si le navigateur garde le contrôle du même `HTMLMediaElement` et continue d’émettre les événements attendus. Aucun état de cast n’a besoin d’être persisté. |
| Clé d’entrée | `mediaPath(item)`, normalement un chemin relatif dans le grant; ni `grantId`, URL, nom de périphérique ni identifiant de session n’y sont ajoutés. | Ne pas mettre les identifiants de périphérique ou la route Peergos dans les données de progression. Une architecture multi-grants pourrait avoir des collisions pour des chemins relatifs identiques; c’est un sujet préexistant, indépendant de la diffusion. |
| Reprise | À `loadedmetadata`, le lecteur repositionne `currentTime` au checkpoint valide, à moins que la lecture soit terminée ou trop proche de la fin. | Si AirPlay change effectivement l’horloge du média et synchronise `currentTime`, la reprise existante devrait rester réutilisable; le comportement WebKit/TV n’est pas validé ici. |
| Sauvegarde | `onpause` sauvegarde; `ontimeupdate` au plus toutes les 15 secondes; un timer de 15 secondes sauvegarde aussi; `onended` marque la lecture terminée et remet la position à zéro. Les écritures `watch-progress.json` sont sérialisées et fusionnées avec l’état distant. | La même voie évite un second mécanisme concurrent. Il faut vérifier que les événements distants alimentent bien l’élément existant et qu’ils ne provoquent pas des écritures à zéro lors de la connexion ou de la déconnexion. |
| Sous-titres | Le scanner associe au plus 32 pistes déclarées; `openPlayer()` crée des éléments `<track kind="subtitles">` uniquement pour la vidéo. | Les pistes restent attachées au lecteur HTML5 courant. Le choix/la synchronisation des pistes sur Apple TV ou un autre receiver n’est pas garanti par le code; aucune persistance de préférence n’existe. |
| Accès média | `safeFileUrl()` demande au client une URL basée sur `grantId` et chemin relatif; le service worker Peergos relaie les appels de la Custom App au contexte Peergos parent qui vérifie les permissions. | Un receiver TV n’a pas le service worker, le contexte parent ou le grant de cette Custom App. Ne pas envoyer l’URL/identifiant du grant au receiver, à Google, à Samsung ou à un service externe. |

Les suites existantes simulent les clients et événements HTMLMediaElement. Elles
ne prouvent ni le transfert d’état par AirPlay, ni la lecture depuis un receiver,
ni le support des sous-titres ou la continuité d’une session réelle.

## Matrice des états à suivre

| État/événement | Usage actuel | Vérification nécessaire en cast |
|---|---|---|
| `loadedmetadata` | Durée disponible et reprise du checkpoint. | Le receiver démarre au checkpoint attendu; pas de démarrage avant sélection explicite de la destination. |
| `play` / `pause` | État du lecteur; pause sauvegarde un checkpoint. | Commandes depuis l’interface et la télécommande synchronisent l’élément; aucun checkpoint à zéro sur transition. |
| `timeupdate` / `currentTime` | Sauvegarde au plus toutes les 15 s. | L’horloge distante est reflétée sur l’élément pendant lecture, seek, buffer, perte réseau et reprise locale. |
| `ended` | Marque `completed=true`, position zéro. | Fin distante annoncée une seule fois; une déconnexion ne doit pas être interprétée comme fin. |
| erreur média | Stoppe le timer et conserve l’ancien checkpoint. | L’erreur de route/receiver ne doit pas écraser le progrès valide; annoncer l’erreur et proposer retour à la lecture locale. |
| changement de cible sans fil | Non géré dans la logique existante. | Connexion/déconnexion explicites et annulation; si supporté par WebKit, synchronisation de la lecture locale au retour. |
| `<track>` / `TextTrack` | Sous-titres VTT attachés au lecteur vidéo; audio sans piste de sous-titres. | Langue, affichage, seek et désactivation sont testés sur chaque receiver/version; faute de preuve, annoncer la limitation. |

## Schéma recommandé

Pas de migration. La tranche AirPlay côté navigateur peut réutiliser le même
lecteur HTML5, les mêmes événements et `watch-progress.json` sans y ajouter de
`grantId`, d’URL, de nom d’appareil ou de clé. Le bouton, l’avertissement et
l’état de route peuvent rester transitoires en mémoire. Les médias non acceptés
par HTML5 doivent conserver le fallback local actuel; le cast n’ajoute aucun
transcodage ni service de stockage.

Chromecast/Google Cast et Samsung Smart View demanderaient un receiver compatible
et une voie d’autorisation indépendante. Le receiver ne peut pas réutiliser le
grant qui n’existe que dans le contexte isolé Peergos. Avant tout schéma ou
transport de cast complet, il faudrait définir et faire approuver une
architecture de pairing E2EE incluant un appareil TV explicitement approuvé,
authentification propre au receiver, canal chiffré authentifié, durée de vie et
révocation de l’autorisation. Le suivi distant ne doit enregistrer que les
checkpoints média existants, jamais la capacité d’accès.

## Tests ciblés requis

1. Sans API AirPlay, et après annulation du consentement ou du picker, aucun
   transfert ni appel de lecture externe; la lecture locale et les données de
   progression restent intactes.
2. Avec événements simulés d’une route distante, vérifier que les commandes
   lecture/pause/seek passent par le même élément et que `currentTime` /
   `duration` déterminent les checkpoints existants.
3. Connexion, déconnexion, interruption et erreur distante ne doivent pas
   créer de checkpoint zéro ni `completed=true`; `ended` est la seule
   transition de fin.
4. Les sous-titres restent attachés à la vidéo; aucun identifiant de route,
   grant ou URL média n’apparaît dans `watch-progress.json`.
5. Tester manuellement Safari/WebKit avec Apple TV ou appareil AirPlay et
   vérifier au minimum lecture, pause, seek, reprise locale, sous-titres et
   progression. La matrice doit consigner navigateur, OS, modèle de receiver et
   version firmware. Sans ces appareils, noter les scénarios comme non vérifiés.

Les tests Node actuels couvrent uniquement des mocks. Aucune matrice hardware
n’est remplie par cette revue; aucun modèle/firmware réel n’a été présenté.
