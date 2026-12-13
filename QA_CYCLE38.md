# QA Cycle 38 — Sérialisation du staging musical

Date : 2026-12-13  
État : intégré et validé sur `main`.

## Résultat

Le commit `000d7a1` sérialise chaque ajout musical par album avec un verrou
interprocessus `flock`. Le chemin canonique de l’album détermine le nom du
verrou; le fichier privé est ouvert sans suivre les liens symboliques quand
`O_NOFOLLOW` est disponible, puis vérifié comme fichier régulier appartenant à
l’utilisateur. En l’absence de `fcntl` ou si le verrou ne peut pas être ouvert
sûrement, le staging échoue avant de copier la piste.

Le verrou entoure toute la transaction musicale, de la lecture/validation du
sidecar à la déduplication, la copie sans écrasement, la publication atomique
et le rollback. Les catégories non musicales ne prennent pas ce verrou. Le
sidecar legacy à piste unique et sa référence racine `audioFile` restent pris
en charge.

Le commit `64cecb4` ajoute une régression avec deux processus et de petits
fichiers synthétiques. Le second processus confirme une contention réelle via
`flock(LOCK_NB)` pendant que le premier garde le verrou. Après libération, les
deux pistes figurent dans le sidecar; les octets sources et staged sont
identiques. Une tentative de réutiliser une destination existante est refusée
sans modifier les fichiers ni le sidecar et sans laisser de temporaire.

## Vérifications automatisées

Validées après fusion sur `main` :

- `python3 -m unittest tests.phase5.test_ingest_media -v` — **49/49 réussis**.
- `python3 -m py_compile ingest-media.py tests/phase5/test_ingest_media.py` — réussi.
- `git diff --check HEAD^..HEAD` — réussi.

Le worker de tests a également exécuté le test multiprocessus ciblé (**1/1**),
la suite Phase 5 (**49/49**), `py_compile` et `git diff --check` avant sa
fusion.

## Revues spécialisées

- Backend : le verrou couvre les lectures et écritures du sidecar et échoue de
  façon fermée si `fcntl` ou l’ouverture sécurisée n’est pas disponible.
- Frontend : aucun changement d’interface requis. Le scanner existant associe
  les pistes à `audioFile` et ses tests couvrent sidecars multi-pistes et
  legacy mono-piste.
- Schéma : le sidecar musical valide garde une liste bornée de pistes, un
  `audioFile` racine égal à la première piste et les mêmes règles de numéros
  par piste.

## Limites de validation

Aucun média utilisateur, `.env`, appel réseau, FFmpeg réel, serveur Peergos,
bucket S3 ou stockage distant n’a été utilisé. Le test vérifie `flock` entre
processus sur le système POSIX local; il ne constitue pas un essai du
verrouillage sur un système de fichiers réseau. BrowserOS n’était pas requis,
car le jalon ne modifie pas l’interface.

Écart préexistant hors de ce jalon : la validation de `trackNumber` et
`discNumber` à la racine d’un sidecar ne vérifie pas les maximums déclarés par
le schéma. Les valeurs par piste sont bornées. Aucun changement de ces règles
n’a été fait dans Cycle 38.
