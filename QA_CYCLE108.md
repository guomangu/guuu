# Cycle 108 — Fiabilisation et préparation à la production

## Périmètre

Vérification et fiabilisation des fonctions existantes, sans nouvelle
fonctionnalité ni déploiement. Aucun secret, compte de production, bucket, DNS,
média utilisateur ou écriture Peergos réelle n’a été utilisé.

## Résultats

- **Runner Peergos :** `_stop_safely()` et `_safe_stop_own_container()` arrêtent
  uniquement le conteneur identifié par son ID immuable, puis vérifient son
  état. Un arrêt non nul ou une exception est accepté seulement si l’inspection
  confirme que le conteneur est arrêté ou absent. Un état encore actif, inconnu
  ou impossible à inspecter échoue fermé.
- **Tests automatisés :** `python3 -B -m unittest -v
  tests.phase5.test_run_peergos_podman` — **89/89 PASS**.
  `python3 tools/run_validation.py` — **6/6 suites PASS**, code de sortie 0 :
  Media Center Phase 3, catalogue Agenda, Phase 4, Preview, Phase 5 local sûr
  et audit des permissions Peergos.
- **Frontend :** revue statique des huit applications, des scripts et des
  manifestes; aucun défaut reproductible trouvé. `node --check`, validation
  JSON des manifestes et `git diff --check` passent.
- **BrowserOS Neo :** handshake prêt et **25 outils** annoncés; un seul onglet
  a été réutilisé. Smoke UI **GET 8/8** : chaque route HTTPS a répondu HTTP 200
  et son `read()` contenait le nom de l’application et son interface.
  L’échantillon confirme uniquement la réponse des routes et la lecture du
  contenu; aucun workflow interactif n’a été exercé.

  | URL observée | Titre observé |
  |---|---|
  | `https://guuu.fr/` | Media Center |
  | `https://guuu.fr/apps/pdf-studio/` | PDF Studio |
  | `https://guuu.fr/apps/kanban/` | Kanban |
  | `https://guuu.fr/apps/clip-studio/` | Clip Studio |
  | `https://guuu.fr/apps/calendar-view/` | Agenda |
  | `https://guuu.fr/apps/podcaster/` | Podcaster |
  | `https://guuu.fr/apps/comic-reader/` | Comics & Manga |
  | `https://guuu.fr/apps/wiki/` | Wiki |

  Les domaines HTTPS ont renvoyé ces signatures synthétiques, mais les
  réponses ne sont pas corrélées aux PIDs des listeners locaux. Vérifications
  GET-only de l’API du domaine : `__health` a répondu HTTP 200 (`ok\n`) et
  `/grants/` HTTP 200 avec le grant synthétique `preview-readonly`,
  `write=false`. Ces observations ne sont pas attribuées aux listeners locaux.
  Aucune interaction d’écriture n’a été effectuée; aucun POST/PUT n’a été
  envoyé.

## Limites de la preview

Le lien entre les processus locaux nouvellement démarrés (PID **435557** et
**435558**, ports **10.8.0.4:8888** et **10.8.0.4:3333**) et les routes
observées n’a pas pu être établi : `tools/check_preview.py` échoue; `curl
--noproxy` vers `127.0.0.1` reçoit un refus de connexion et vers `10.8.0.4`
expire; la navigation BrowserOS vers l’IP directe expire également. Les
serveurs suppriment leurs journaux d’accès et leur stdout ne rapporte que leur
démarrage. Le serveur API utilisait l’état synthétique isolé
`/tmp/guuu-cycle108-preview-api-20261214-1120`; le test d’upload était désactivé.
Les listeners restent actifs pour inspection. Le smoke HTTP des domaines ne
prouve donc pas que ces PIDs servent les réponses reçues. Aucun comportement
Peergos authentifié ni stockage réel n’est validé par ces résultats.

## Préparation de production

Le runbook de sauvegarde, restauration et reprise figure dans
[`INFRASTRUCTURE.md`](INFRASTRUCTURE.md#sauvegarde-restauration-et-reprise).
Il décrit la coordination de l’état local avec le stockage S3 et exige un
exercice de restauration avant ouverture du service. Cet exercice n’a pas été
réalisé; aucune sauvegarde ou restauration n’a été testée.

L’audit de configuration a confirmé que le fichier `.env` local existe et est
ignoré par Git. `PEERGOS_DOMAIN`, `PEERGOS_IMAGE`, les paramètres S3 et
`PEERGOS_TEST_USERNAME` / `PEERGOS_TEST_PASSWORD` sont non vides, mais leurs
valeurs et la validité des identifiants n’ont pas été vérifiées. `CADDY_IMAGE`
est vide alors que Compose l’exige. Les exécutables `docker compose` et `caddy` sont
indisponibles; le rendu Compose et la validation Caddy de production n’ont pas
été exécutés. Aucun secret ni aucune valeur de configuration n’est consigné
dans ce rapport.

Le projet n’est **pas prêt pour la production**. Avant toute écriture distante,
il faut corréler le domaine avec le listener effectivement servi. Les
identifiants et un compte/grant de test ne sont pas validés. La connexion et le
provisionnement réels au bucket S3, DNS/TLS et runtime restent non vérifiés;
`CADDY_IMAGE` est absent et bloque la configuration Compose. L’image Peergos et
la restauration réelle restent également non vérifiées. La validation de la
lecture/écriture reste à faire dans un environnement de test autorisé.
