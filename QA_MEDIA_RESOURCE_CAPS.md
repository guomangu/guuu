# QA — Plafonds upload et conversion média

## Cycle 15 — diagnostic et garde-fous

Le signalement ne permet pas d’attribuer avec certitude le crash antérieur à FFmpeg ou à l’upload. L’audit du code a toutefois montré deux risques concrets : le rendu de la file parcourait jusqu’à 1 000 lignes quatre fois par seconde, et les budgets Peergos et FFmpeg étaient indépendants. Avant le Cycle 15, Peergos pouvait utiliser 1,5 GiB de RAM et 512 MiB de swap, tandis qu’une conversion native disposait séparément d’un plafond de 1,5 GiB.

L’import lui-même ne charge pas les vidéos complètes en mémoire : il garde les références `File`, découpe chaque requête en tranches et attend l’accusé réseau avant le bloc ou le fichier suivant. Le changement Cycle 15 garde la file de 1 000 films, affiche 100 lignes par page et espace les snapshots de progression à une seconde.

Le CLI natif réduit son plafond RAM par défaut à 1 GiB et réserve au moins 1 GiB de `MemAvailable` à l’hôte. Avant chaque tâche, il exige `MemAvailable >= plafond FFmpeg + réserve`; pendant la tâche, il relit la valeur chaque seconde et arrête le scope si elle passe sous la réserve ou si la télémétrie devient invalide. Les limites cgroup RAM/swap/CPU du processus restent appliquées. Ces garde-fous réduisent le risque agrégé sans prouver la cause du crash passé.

## Portée et limites

Les mesures réelles de ce jalon sont limitées à des processus FFmpeg synthétiques de petite taille sous cgroup. Aucun fichier MKV ou musical utilisateur n’a été converti ni envoyé vers Peergos/S3 dans cette validation. Le conteneur Peergos existant a seulement été observé au repos; aucun redémarrage ni upload lourd n’a été fait.

## Détails des plafonds côté client

Cette validation couvre la file d’upload du Media Center, la comparaison des plages après une réponse incertaine, Clip Studio dans le navigateur et les processus natifs `ffmpeg`/`ffprobe`. Tous les médias créés pour les tests sont synthétiques. Le conteneur Peergos existant a seulement été observé au repos; aucun MKV utilisateur ni fichier musical réel n’a été ouvert ou converti et aucun upload S3 n’a été effectué.

Les plafonds décrits ci-dessous n’ont pas tous la même force. La file d’upload et le navigateur bornent les fichiers, les tampons et la durée, sans imposer de plafond RSS au navigateur. Les tâches natives Linux vérifient un cgroup v2 effectif avant de lancer le processus; elles échouent sans démarrer le média si ce plafond n’est pas disponible ou conforme.

## File d’upload et comparaison de plage

- Un transfert à la fois; chaque morceau envoyé est plafonné à 5 MiB. La file accepte au plus 1 000 fichiers et 2 TiB cumulés. Elle garde des références `File` et lit des tranches, pas le contenu complet de chaque fichier.
- La reprise compare localement des fenêtres de 1 MiB maximum. Le corps distant est lu en flux et plafonné à la longueur demandée, au maximum 5 MiB; il est annulé et la reprise échoue fermée si le flux dépasse ce plafond, ne correspond pas à la longueur attendue ou ne peut pas être vérifié. `Content-Length` peut être absent.
- Le test multi-MiB utilise un fichier synthétique de 3 MiB + 17 octets. Les essais couvrent aussi l’absence de `Content-Length`, l’annulation du corps trop grand, les erreurs de `Content-Range` et l’absence de retransmission automatique lorsque la confirmation est ambiguë.

Les tailles bornent les allocations de comparaison liées à un seul morceau; elles ne constituent pas une mesure de RAM totale du navigateur ni du serveur de stockage.

Le Media Center et Clip Studio utilisent le même verrou Web Locks, `guuu-media-resource-v1`, en mode exclusif et sans attente (`ifAvailable`). Il coordonne ces deux apps entre onglets du même profil et de la même origine, si le navigateur prend en charge Web Locks. En cas d’absence de l’API, les tâches restent possibles mais la garantie est limitée à l’onglet courant; l’interface le signale. Le verrou ne plafonne jamais le RSS du navigateur et ne coordonne pas d’autres profils, appareils ou origines.

## Conversion dans le navigateur

Clip Studio refuse une entrée supérieure à 32 MiB avant lecture/allocation FFmpeg-WASM, plafonne le résultat à 64 MiB et limite une opération à 300 secondes par défaut, au plus 900 secondes. FFmpeg-WASM est mono-thread. À l’échéance ou en cas d’erreur, le worker est terminé et aucun résultat incomplet n’est exporté.

Ces contrôles de taille et de durée ne sont **pas** un plafond RSS du navigateur ou de la mémoire WASM. La mémoire réelle dépend également des buffers de décodage, des frames, du codec et du navigateur; aucune mesure RSS fiable du navigateur n’a été établie ici.

## Conversion native et garde-fous effectifs

Chaque invocation locale de `ffmpeg`/`ffprobe` requiert Linux, cgroup v2 et le scope utilisateur systemd. Avant l’exécution, le wrapper vérifie les valeurs effectives du cgroup enfant :

- `MemoryMax=1073741824` octets (1 GiB) par tâche/scope cgroup par défaut (runner ffmpeg/ffprobe et ses descendants); configuration autorisée de 256 MiB à 2 GiB;
- `MemorySwapMax=0`;
- `CPUQuota=100%` par défaut (un cœur); la configuration peut monter jusqu’à deux threads/200%, avec un maximum dur de deux;
- un processus média à la fois et arrêt du scope après dépassement du délai configuré (2 heures par défaut, 4 heures maximum).

`MEDIA_FFMPEG_HOST_MIN_AVAILABLE_BYTES` définit une réserve hôte de 1 GiB par défaut, réglable de 512 MiB à 4 GiB. La préflight échoue avant `systemd-run` si la télémétrie `/proc/meminfo` est invalide ou si `MemAvailable` est sous le plafond FFmpeg plus cette réserve. Pendant la tâche, le programme vérifie `MemAvailable` à chaque seconde. Sous la réserve ou sur une erreur de télémétrie, il tue le scope complet, confirme son arrêt et affiche la cause. Les limites d’entrée/sortie sont respectivement de 20 GiB et 30 GiB. Les sorties de `ffprobe` et `ffmpeg` sont drainées avec des limites de taille pour éviter une capture stdout/stderr non bornée.

`RLIMIT_AS=4 GiB` est un garde-fou secondaire sur l’espace d’adressage virtuel. **Ce n’est pas une limite de mémoire résidente (RSS) et ce n’est pas la preuve du plafond RAM.** Le plafond RSS est `MemoryMax` du cgroup v2 vérifié. Si systemd/cgroup v2 est absent, si les valeurs diffèrent, ou si le wrapper de vérification échoue, l’outil refuse de lancer le processus média.

## Mesures synthétiques sur cgroup réel

Les tests ont lancé un enfant de vérification et un FFmpeg synthétique dans des scopes systemd réels. Le test FFmpeg utilise `testsrc2` 320×240 à 5 i/s pendant 1 seconde, encodeur `libx264` `ultrafast`, un thread, sortie vers le muxer `null`, avec un plafond de 256 MiB pour limiter l’essai.

| Mesure | Résultat observé |
| --- | ---: |
| `memory.max` enfant | 268 435 456 octets (256 MiB) |
| `memory.swap.max` enfant | 0 |
| `cpu.max` enfant | `100000 100000` (100%, un cœur) |
| RSS maximale FFmpeg synthétique (`/usr/bin/time -v`) | 65 516 KiB |
| CPU rapporté pour ce travail | 83% |

Un second test a touché 512 MiB de mémoire synthétique sous un plafond cgroup de 256 MiB : le processus a été arrêté et le CLI a signalé le dépassement du plafond. Un autre smoke test sous cap 256 MiB/réserve 512 MiB a observé `memory.current` maximal à 156 639 232 octets, `memory.peak` à 156 753 920 octets, swap à zéro et 159 595 µs de CPU sur 3,996 secondes; 33 échantillons de la garde host ont été pris. `MemAvailable` final de l’hôte : environ 2,35 GiB. Le test du franchissement de réserve injecte des valeurs `MemAvailable` simulées; il a vérifié l’arrêt et l’état `inactive` du scope sans exercer de pression mémoire sur l’hôte. Ces mesures décrivent uniquement les fixtures exécutées; elles ne prédisent pas le RSS de tous les médias ou codecs.

## Résultats automatisés

Toutes les commandes ont terminé avec le code `0`; aucun test n’a été ignoré dans ces exécutions.

| Commande | Résultat |
| --- | ---: |
| `node peergos-phase4-tests/phase4-upload-queue.test.cjs` | 21/21 |
| `node peergos-phase4-tests/phase4.test.cjs` | 48/48 |
| `python3 -B -m unittest discover -s tests/phase5 -v` | 95/95 |
| `node peergos-mediacenter/tests/phase3.test.cjs` | 26/26 |

Les assertions couvrent notamment 1 000 uploads synthétiques séquentiels, les limites de queue/chunk et la pagination à 100 lignes, la comparaison de plage multi-MiB bornée, le verrou partagé Media Center/Clip Studio (mode exclusif, refus avant I/O, libération après résolution/rejet et fallback sans API), le watchdog Clip Studio, les plafonds cgroup effectifs, le refus avant lancement si le budget host manque, les seuils exacts, l’arrêt sous réserve et l’absence de scope actif après timeout.

## Revue exploratoire de l’interface

Les parcours ci-dessous sont la revue historique du Cycle 12. **Revue BrowserOS du Cycle 15 : BLOQUÉE / non exécutée**, l’onglet est sous takeover humain. La pagination et les états du verrou n’ont donc pas été vérifiés dans BrowserOS; les tests automatisés avec API Web Locks simulée ne remplacent pas cette revue exploratoire.

BrowserOS Neo a réutilisé un seul onglet existant : `https://guuu.fr/`, puis `/apps/clip-studio/` (HTTP 200). Clip Studio affiche les plafonds mono-thread, 32 MiB en entrée, 64 MiB en sortie et 300 secondes. La console est restée à zéro erreur et zéro avertissement.

**Picker natif : bloqué / non exécuté.** Cliquer « Depuis cet appareil » et tenter l’upload BrowserOS n’a pas ouvert de sélecteur de fichiers; le parcours natif n’est donc pas validé. Le contrôle synthétique du seuil, lui, a réussi : un objet File-like sans contenu, avec une taille déclarée de 33 554 433 octets, a reçu l’erreur de dépassement 32 MiB; le bouton de traitement est resté désactivé et la source a été effacée. Aucun `arrayBuffer()` ni FFmpeg n’a été lancé. Après rechargement, l’onglet est revenu à `/` dans Media Center, file vide et console sans erreur.

## Éléments non validés

- Aucun essai d’upload réel vers Peergos/S3, de streaming après stockage, de MKV utilisateur ou de musique utilisateur n’a été effectué dans ce jalon, conformément à sa portée.
- Les plafonds cgroup natifs sont validés sur le Linux utilisé ici; les autres plateformes échouent volontairement avant lancement faute de garde-fou équivalent.
- Une vérification BrowserOS de l’interaction native avec le picker reste distincte et ne peut pas être déduite des tests unitaires ou de la mesure FFmpeg synthétique.
