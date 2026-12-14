# Matrice fonctionnelle — plateforme guuu

## Portée et état actuel

Cette matrice compare les huit apps du dépôt au cahier des charges, aux handlers visibles, aux routes Peergos et aux suites existantes. L'inventaire HTML initial compte environ 57 boutons statiques; il exclut les contrôles créés à l'exécution (notamment les cartes et colonnes Kanban) et les contrôles natifs audio/vidéo.

`IMPLÉMENTÉ / NON TESTÉ` signifie que le code et son handler existent, mais qu'aucun parcours de navigateur relié à Peergos ne l'a validé. `BLOQUÉ` signifie que l'environnement actuel ne fournit pas l'API/permission nécessaire. Les résultats unitaires ou simulés ne prouvent pas le fonctionnement runtime.

### Observation d'exploitation historique — Cycle 22 (12 décembre 2026)

À cette date seulement, `https://guuu.fr/` répondait HTTP **200** dans BrowserOS et affichait l'écran de connexion Peergos (« Rester connecté »). Le mapping Podman alors observé reliait `10.8.0.4:8888` au port `8000/tcp` du conteneur `guuu-peergos-test`. Ce constat historique ne donne pas l'état actuel du service et n'authentifie pas de session.

Le serveur de preview statique est distinct du runtime Peergos et utilise lui aussi le port 8888. `.env.example` et [`INFRASTRUCTURE.md`](INFRASTRUCTURE.md) documentent qu'il faut arrêter l'un avant de démarrer l'autre; aucun service n'a été arrêté ou remplacé pour cette vérification.

### Dernières preuves et constats intégrés

Les comptes ci-dessous proviennent de rapports et d’exécutions distincts. Les
comptes de suites ciblées ne s’additionnent pas avec un rerun agrégé lorsqu’ils
se recouvrent.

- **Cycle 110 — routes de production et stockage S3 :** BrowserOS Neo était
  disponible et a réutilisé un seul onglet. Après relance du VPN, un GET frais
  avec cache-busting vers `guuu.fr` puis `api.guuu.fr` retourne **HTTP 521**.
  Une page apex précédemment servie en cache indiquait 200, mais ses deux CSS
  et 16 scripts, dont `peergos.js`, répondaient 521; l’écran était blanc, le
  texte vide et aucun global Peergos n’était initialisé. Les GET locaux vers
  `10.8.0.4:8888` et `:3333` expirent depuis l’environnement de validation,
  malgré les listeners Podman et le serveur interne Peergos actif sur `:8000`.
  Un log antérieur à l’override a rejeté `Host: 10.8.0.4:3333`. Round-trip S3
  synthétique autorisé : versioning non activé,
  PUT/GET réussis, SHA‑256 identique, objet supprimé et HEAD final absent.
  Complément rapporté par l’agent VPS après override Host : les deux GET HTTP
  directs aux ports 8888/3333 se connectent et partent avec `Host: guuu.fr`,
  puis expirent après 10 s avec 0 octet reçu. Cela confirme le handshake TCP
  depuis le VPS, sans localiser le silence entre le forwarder, Peergos et le
  retour du tunnel; l’hypothèse MTU exige une capture/retransmissions. Voir
  [`QA_CYCLE110.md`](QA_CYCLE110.md).
  Aucun compte, grant, upload utilisateur ou média réel n’a été utilisé. La
  preuve S3 ne valide pas encore l’écriture via un compte Peergos. Voir
  [`QA_CYCLE110.md`](QA_CYCLE110.md).

- **Cycle 107 — prototype de flux Cast synthétique :** helper local hors
  produit qui lit un `ReadableStream` à la demande, avec chunks ≤256 Kio,
  file applicative déclarée ≤1 Mio, attente de contre-pression avant la lecture
  suivante et annulation sur abort/close/error. Tests dédiés **24/24 PASS**;
  Node check, mesure `--measure` 16/64/256 Mio et diff-check passent. Mesures
  RSS/heap incluent Node et le harnais, restent échantillonnées sans seuil et
  ne qualifient ni WebRTC ni les téléviseurs. Cast demeure **NO-GO**; pas de
  changement UI, Peergos, API, DB ou stockage. Aucun grant/runtime/S3/secret,
  média utilisateur, site ou téléviseur touché. Voir
  [`QA_CYCLE107.md`](QA_CYCLE107.md) et
  [`CAST_ARCHITECTURE_DECISION.md`](CAST_ARCHITECTURE_DECISION.md).

- **Cycle 106 — évaluation Cast multiplateforme :** décision documentaire
  **NO-GO** pour implémenter ou activer le cast. WebRTC DataChannel reste un
  candidat à un spike synthétique, sans preuve de pairing, lecture Peergos
  progressive, seek/codecs ou compatibilité sur chaque receiver. Google Cast
  exige un receiver distinct et ses messages point-à-point sont bornés à
  64 KiB; Cast Connect est un parcours receiver natif Android TV. La doc Apple
  consultée porte sur le sender AirPlay et ne prouve pas un receiver tvOS
  générique. Samsung documente WebRTC dans le cas cloud-gaming Game Mode sur
  2022+/M85, sans conclusion sur les autres modes ni DataChannel générique.
  Aucun code, backend, schéma ou UI n’a changé; aucun test code, runtime, TV,
  grant, S3, secret ou média utilisateur n’a été utilisé. Audits et critères de
  reprise : [`QA_CYCLE106.md`](QA_CYCLE106.md) et
  [`CAST_ARCHITECTURE_DECISION.md`](CAST_ARCHITECTURE_DECISION.md).

- **Cycle 105 — audit du coût CPU du préflight JSON borné :** NO-GO pour
  retirer/affaiblir la validation avant sérialisation : un stringify avant le
  contrôle allouerait le JSON complet hors budget. Sur 4,66 MB, trois
  diagnostics locaux ont mesuré environ 60,8 ms CPU stringify+comptage contre
  468,4 ms préflight+stringify+fetch simulé; une mesure indépendante a observé
  ~20,8 ms contre ~142,6 ms par écriture. Fixture Node, résultats indicatifs,
  sans seuil et pas une mesure Peergos/navigateur. Aucun candidat exact plus
  rapide avec la même borne mémoire démontré; le préflight synchrone reste une
  limite (~150 ms pour cette fixture). Phase 3 **235/235**, `run_validation.py`
  **6/6**, node-check/diff-check PASS. Audits Preview/backend/DB sans
  changement requis; Preview 1 Mio atomique ne prouve pas les limites runtime.
  Aucun runtime, grant, S3, secret ou média. Voir [`QA_CYCLE105.md`](QA_CYCLE105.md).

- **Cycle 104 — snapshots immuables de progression :** `queueProgressSave()`
  réutilise maintenant la référence immuable de `state.progress`; le clone
  `JSON.stringify()`/`JSON.parse()` complet avant le PUT et lors des retries est
  supprimé. Les écritures restent single-flight et les checkpoints en attente
  se coalescent au dernier état. Les tests vérifient la stabilité du PUT en vol,
  la coalescence jusqu’à 44 s et le retry après GET échoué (31 puis 42). Phase 3
  **235/235**, `tools/run_validation.py` **6/6 suites PASS**, node-check et
  diff-check PASS. Preview/API/DB audités sans modification requise; la
  sérialisation réseau existante demeure. BrowserOS revue produit non requise,
  aucune UI changée; vérification technique des outils BrowserOS uniquement dans
  le fil QA. Aucun runtime Peergos, grant, S3, secret, appareil ou média
  utilisateur. Voir [`QA_CYCLE104.md`](QA_CYCLE104.md).

- **Cycle 103 — refuser les stores privés trop gros avant stringify :** `writeData()` compte les octets UTF‑8 de la représentation JSON avec un préflight borné avant `JSON.stringify()`; les documents hors budget ou de forme non prise en charge ne déclenchent aucun PUT et aucune chaîne JSON complète. Les valeurs plain JSON acceptées gardent l’ordre et les octets du format existant; profondeur maximale 64, 500 000 nœuds/propriétés au plus. Phase 3 **235/235**, `tools/run_validation.py` **6/6 suites PASS**, node-check et diff-check PASS. Le diagnostic synthétique 4,66 MB observe ~155 ms de CPU par écriture et ~7,3× le coût CPU de l’ancien stringify+compteur; le test n’a aucun seuil temporel. Un essai séparé de refus à 8 MiB a observé après GC ~16,77 MB de heap retenu pour la chaîne legacy contre ~16 KB pour le préflight refusé, avec 0 PUT; il ne mesure pas le pic RSS. L’accès au mock Preview/backend et à la DB n’exige aucune modification. BrowserOS non exécutée, non requise (aucune UI modifiée). Voir [`QA_CYCLE103.md`](QA_CYCLE103.md).

- **Cycle 101 — refus de lecture automatique :** `NotAllowedError` affiche
  l’instruction d’utiliser Lecture dans les contrôles natifs; seul le vrai
  événement `play` confirme le démarrage et autorise ensuite les sauvegardes.
  Les refus obsolètes, `AbortError` et erreurs génériques ne créent pas de faux
  état; aucune reprise automatique. Phase 3 **220/220**; `tools/run_validation.py`
  **6/6 suites PASS**; node-check et diff-check PASS. Audits Preview/backend/DB
  sans changement nécessaire. BrowserOS revue **UI-only** avec `play()` stubé
  et source média neutralisée : message visible, contrôles présents,
  `PROGRESS_PUTS=0`, checkpoint inchangé; cette méthode ne valide pas le codec,
  le pipeline média ou une vraie politique navigateur. Voir
  [`QA_CYCLE101.md`](QA_CYCLE101.md).

- **Cycle 100 — progression Media Center isolée par grant :** clés v2 stables
  par portée SHA‑256 en mémoire et chemin relatif; aucune URL ni grant ID brut
  dans `watch-progress.json`. Legacy path-only visible uniquement si son
  propriétaire est prouvé unique; un cache incomplet ne suffit pas en
  multi-grants. Phase 3 **209/209**; `tools/run_validation.py` **6/6 suites
  PASS**; node-check et diff-check PASS. Audits Preview/backend/DB sans
  changement requis. BrowserOS **PASSÉE** sur preview synthétique loopback : la
  rangée Reprendre affiche la fixture et le checkpoint legacy mono-grant; aucun
  lecteur ni PUT de progression. Le mock n’expose qu’un grant, donc le rendu
  visuel des deux cartes multi-grants reste couvert par les tests automatisés.
  Preview et état temporaire arrêtés/purgés; aucun runtime Peergos, grant réel,
  S3, secret ou média utilisateur. Voir [`QA_CYCLE100.md`](QA_CYCLE100.md).

- **Cycle 99 — lectures texte Media Center bornées :** toutes les lectures
  via `PeergosClient.readFile()` utilisent maintenant un flux UTF‑8 strict à
  **4 Mio max**, avec compteur runtime, `Content-Length` en précontrôle seulement,
  annulation au dépassement et **8 192 chunks max**. Le plafond `metadata.json`
  et la profondeur 16 restent inchangés; les textes non JSON n’utilisent plus
  `Response.text()`/`arrayBuffer()` sans borne. Phase 3 **202/202**;
  `tools/run_validation.py` **6/6 suites PASS**; node-check et diff-check PASS.
  Preview/backend/DB audités sans changement requis. BrowserOS
  **BLOQUÉE / NON EXÉCUTÉE** après HTTP 521; aucun runtime Peergos, grant réel,
  S3, secret ou média utilisateur touché. Les octets bornés ne garantissent pas
  le heap système. Voir [`QA_CYCLE99.md`](QA_CYCLE99.md).
- **Cycle 98 — PDF, Clip et picker média Agenda bornés :** réponses des trois
  sélecteurs lues en flux UTF‑8 strict, limite **64 Kio**, **1 024 chunks**,
  profondeur JSON 8, limite de tokens et chemins à **2 048 unités UTF‑16**;
  Content-Length précontrôle seulement, dépassement réel annulé. PDF valide un
  unique `.pdf` et préserve les documents existants lors d’une erreur. Clip
  valide un seul fichier, traite `[]` comme annulation, garde l’ancienne source
  lors d’un picker invalide et affiche correctement les noms Unicode. Agenda
  valide zéro ou un grant avant toute lecture de catalogue. PDF ciblé **24/24**,
  Phase 4 **122/122**, Agenda catalogue **39/39**; `tools/run_validation.py`
  **6/6 suites PASS**, node-check et diff-check PASS. Audit Preview/backend/DB :
  aucune modification justifiée. BrowserOS **BLOQUÉE / NON EXÉCUTÉE** après
  HTTP 521 antérieur; aucun runtime Peergos, grant réel, S3, secret ou média
  touché. Les limites de body ne garantissent pas le heap total. Voir
  [`QA_CYCLE98.md`](QA_CYCLE98.md).
- **Cycle 97 — Comic Reader, progression privée et picker bornés :** les deux
  réponses sont lues en flux UTF‑8 strict à 1 Mio chacune, 8 192 chunks maximum;
  Content-Length n’est qu’un précontrôle et le compte réel entraîne l’annulation
  au dépassement. Profondeur JSON 16/4, 150 000 tokens, 10 000 archives/chemins,
  chemins ≤2 048 unités UTF‑16 et pages 0–1 999. Le picker refuse les listes
  invalides avant d’ouvrir un fichier; un store invalide ou trop grand ne peut
  pas être remplacé par PUT et les sauvegardes dépassant 1 Mio sont refusées
  sans troncature. Comic Reader ciblé **38/38**, Phase 4 **297/297**,
  `tools/run_validation.py` **6/6 suites PASS**, node-check et diff-check PASS.
  Preview borne déjà les données privées à 1 Mio, écrit atomiquement et renvoie
  une liste vide pour CBZ/ZIP; aucune modification backend/DB. BrowserOS
  **BLOQUÉE/NON EXÉCUTÉE** après HTTP 521, sans nouvelle navigation. Aucun
  runtime Peergos, grant, S3, secret ou média touché. Voir
  [`QA_CYCLE97.md`](QA_CYCLE97.md).
- **Cycle 96 — Agenda, imports et store privés bornés :** import local et fichier
  choisi dans Peergos lus par flux UTF‑8 strict; profils ICS de 2/4/8/10 Mio
  selon le hint `deviceMemory`, hard cap 10 Mio, précontrôle Content-Length,
  compteur réel et annulation, 8 192 chunks au plus. Réponses du picker limitées
  à 64 Kio; store privé limité à 1 Mio, profondeur JSON 64, 200 000 tokens,
  10 000 événements, 64 Kio par événement et 100 fuseaux/1 Mio cumulés. PUT,
  import et suppression préparent un candidat puis ne publient l’état visible
  qu’après succès; un chargement invalide bloque les écritures. Export ICS est
  plafonné au profil, sans troncature. Phase4 ciblée **106/106**; catalogue
  Agenda **23/23**; `tools/run_validation.py` **6/6 suites PASS**; node-check et
  `git diff --check` PASS. Audit Preview/DB sans changement serveur ou schéma;
  Preview borne le JSON à 1 Mio, sans garantir le store Peergos réel. BrowserOS
  **BLOQUÉE/NON EXÉCUTÉE** après HTTP 521 antérieur, aucune navigation. Aucun
  service, runtime, grant réel, S3, secret ou média touché. Voir
  [`QA_CYCLE96.md`](QA_CYCLE96.md).
- **Cycle 95 — Kanban, lecture et sauvegarde de tableaux bornées :** fichiers
  `.kanban` et `boards.json` sont lus via flux UTF‑8 strict, plafonds
  `deviceMemory` advisory de 4/4/8/12/16 Mio (hard cap 16 Mio), compte réel,
  annulation, profondeur 16 et 8 192 chunks. Les limites de 30 colonnes,
  500 cartes/colonne et de champs sont désormais rejetées sans troncature.
  Erreur de chargement = aucune autosauvegarde; PUT/export trop gros = aucun
  réseau et tableau toujours modifiable. Phase4 **96/96**, `tools/run_validation.py`
  **6/6 suites PASS**, `node --check` et `git diff --check` PASS. Audits
  backend/DB sans changements; Preview 1 Mio ne prouve pas un cap Peergos.
  BrowserOS **BLOQUÉE/NON EXÉCUTÉE** après HTTP 521, sans nouvelle navigation.
  Aucun runtime, grant, S3, secret ou média utilisateur touché. Voir
  [`QA_CYCLE95.md`](QA_CYCLE95.md).
- **Cycle 92 — Media Center, réponses API des grants et dossiers bornées :** `listGrants()`, les deux pickers, `listFolder()` et `listUploadFolder()` lisent maintenant les réponses en flux UTF‑8 strict, comptent les octets réels et annulent au dépassement; `Content-Length` ne sert qu’au précontrôle. Budgets grants 256/256/512/768/1024 Kio, hard cap 1 Mio, maximum 4 096 enregistrements; listes 4/4/8/12/16 Mio, hard cap 16 Mio, maximum 10 000 fichiers et 5 000 sous-dossiers par dossier, 8 192 chunks et profondeur JSON 8. `deviceMemory` reste advisory. Une erreur de listing conserve le catalogue précédent et ne produit aucun PUT partiel; l’import refuse une destination trop grosse. Phase 3 **176/176**; scénarios nouveaux **25/25**; preview static stream mock **1/1**; `tools/run_validation.py` **6/6 suites PASS**; `node --check` et `git diff --check` PASS. BrowserOS **BLOQUÉE/NON EXÉCUTÉE** après HTTP 521, sans nouvelle visite. Aucun runtime Peergos, grant, S3, secret ou média utilisateur touché. Voir [`QA_CYCLE92.md`](QA_CYCLE92.md).
- **Cycle 93 — Media Center, lecture bornée des sidecars metadata.json :** les réponses sont lues en flux UTF‑8 strict, 4 Mio par sidecar, JSON profondeur ≤16 et ≤8 192 chunks; un budget cumulé adaptatif par scan vaut 8/8/16/24/32 Mio avec hard cap 32 Mio. Un sidecar isolé invalide/trop gros retombe sur le nom de fichier; un dépassement cumulatif interrompt le scan, garde le catalogue affiché et n'émet aucun PUT partiel. Le schéma d'ingestion et le producteur plafonnent maintenant la chaîne source.id à 255 caractères, sans changer l'acceptation des identifiants entiers. Sidecar schema-valid de 1 000 pistes aux champs maximaux : 2 501 996 octets (~2,386 Mio); version compacte : 101 907 octets. Phase 3 **193/193**; run_validation.py **6/6 PASS**; ingestion Phase 5 ciblée **77/77**; node-check/diff-check PASS. BrowserOS **BLOQUÉE/NON EXÉCUTÉE** après HTTP 521; aucun nouvel accès. Aucun runtime Peergos, grant, S3, secret ou média utilisateur. Voir [`QA_CYCLE93.md`](QA_CYCLE93.md).
- **Cycle 94 — Podcaster, scan et progression bornés :** le scan est séquentiel
  et partage un budget global : 800 grants/dossiers, profondeur 12 et 5 000
  pistes; les erreurs de listing et dépassements préservent la bibliothèque
  précédente. Réponses grants/listings/metadata/état sont lues en flux UTF‑8
  strict avec compte réel, précontrôle Content-Length et annulation; budgets
  adaptatifs par `deviceMemory` advisory : grants 256/256/512/768/1 024 Kio
  (hard 1 Mio), listings 4/4/4/6/8 Mio (hard 8), état 4/4/4/6/8 Mio (hard 8),
  sidecar 4 Mio, cumul scan 8/8/16/24/32 Mio (hard 32). La progression est
  refusée avant PUT si elle dépasse sa limite, sans troncature; chapitres
  restent plafonnés à 100. La bibliothèque n’affiche que 50 pistes par page;
  filtre page 1 et commandes accessibles. Tests Phase4 Podcaster **78/78**;
  `tools/run_validation.py` **6/6 suites PASS**; node-check/diff-check PASS.
  Audits backend/DB sans changements; Preview 1 Mio n’est pas une garantie du
  stockage Peergos réel. BrowserOS **BLOQUÉE/NON EXÉCUTÉE** après l’ancien HTTP
  521, sans nouvelle visite. Aucun service/runtime, grant, S3, secret ou média
  réel touché. Voir [`QA_CYCLE94.md`](QA_CYCLE94.md).
- **Cycle 91 — Media Center, caches privés bornés :** `catalog.json` et `watch-progress.json` sont lus en flux UTF‑8 strict avec plafonds adaptatifs selon le hint `deviceMemory`, compte réel des octets, précontrôle `Content-Length` seulement, annulation au dépassement et refus si `Response.body` n’est pas lisible. Profils catalogue : 8/8/16/24/32 Mio (inconnu/≤2/≤4/≤8/>8 Gio), hard cap 32 Mio; progression : 1/1/2/4/8 Mio. Profondeur JSON 64, maximum 10 000 entrées et 8 192 chunks par réponse. `writeData()` mesure la taille UTF‑8 et refuse avant PUT sans troncature; `JSON.stringify()` alloue encore sa chaîne temporaire. Une erreur de lecture conserve le catalogue des grants encore actifs. Phase 3 **151/151**; `tools/run_validation.py` **6/6 PASS**; `node --check` sur les deux applications/tests et `git diff --check` PASS. Le test synthétique de 10 000 enregistrements scannés compacts tient sous le profil inconnu de 8 Mio (~4,24 Mio). BrowserOS **BLOQUÉE/NON EXÉCUTÉE** après HTTP 521 antérieur, aucune nouvelle requête. Le mock Preview reste borné à 1 Mio et ne représente pas un plafond Peergos réel. Aucun runtime, grant, S3, secret ou média utilisateur touché. Voir [`QA_CYCLE91.md`](QA_CYCLE91.md).
- **Cycle 90 — Wiki, résultat des sauvegardes après navigation :** une région `role=status`/`aria-live="polite"` dédiée annonce les PUT/POST encore actifs quand leur note source cesse d’être courante, puis leur réussite ou échec. Le mode, contenu, dirty, titre et statut de B restent inchangés au retour de A; le mode Save de B ne dépend plus du verrou global de A. Wiki ciblé **47/47**, inclus dans Phase 4 **223/223 sur 12 fichiers**; `tools/run_validation.py` **6/6 PASS**. Ces comptes se recouvrent et ne s’additionnent pas. BrowserOS **BLOQUÉE/NON EXÉCUTÉE** : aucun nouvel essai après HTTP 521, conformément à la consigne; aucun onglet n’a été ouvert. Aucun runtime Peergos, grant, S3, secret ou média touché. Voir [`QA_CYCLE90.md`](QA_CYCLE90.md).
- **Cycle 88 — Wiki, attente d’une sauvegarde précédente :** si un PUT de A est encore en cours quand B est ouverte, le statut accessible explique l’attente et le bouton de B ne porte pas le `aria-busy` de A. Après succès ou erreur de A, l’état propre/dirty de B est rétabli sans changer son contenu ni son statut. Wiki ciblé **43/43**, inclus dans Phase 4 **219/219 sur 12 fichiers**; `tools/run_validation.py` **6/6 PASS**. Ces comptes se recouvrent et ne s’additionnent pas. BrowserOS **BLOQUÉE/NON EXÉCUTÉE** : MCP prêt, mais aucun onglet `guuu.fr` existant et aucune navigation après HTTP 521. Aucun runtime Peergos, grant, S3, secret ou média touché. Voir [`QA_CYCLE88.md`](QA_CYCLE88.md).
- **Cycle 87 — Wiki, réponses réseau tardives :** la lecture la plus récente prévaut; les lectures obsolètes sont annulées au mieux et filtrées par version. PUT/POST utilisent un snapshot, bloquent les doublons et laissent dirty toute modification plus récente. Wiki ciblé **41/41**, inclus dans Phase 4 **217/217 sur 12 fichiers**; `tools/run_validation.py` **6/6 PASS**. Ces comptes se recouvrent et ne s’additionnent pas. BrowserOS **BLOQUÉE/NON EXÉCUTÉE** après HTTP 521, sans nouvel accès. Aucun runtime Peergos, grant, S3, secret ou média touché. Voir [`QA_CYCLE87.md`](QA_CYCLE87.md).
- **Cycle 86 — Wiki, scans sérialisés :** le verrou d’une page empêche les actions de scan concurrentes; les contrôles et le statut accessible sont restaurés après succès, annulation ou erreur. La suite Wiki ciblée passe **36/36**; elle est incluse dans Phase 4 du runner, mais le rapport ne consigne pas de compte Phase 4 agrégé. `tools/run_validation.py` **6/6 PASS**. Les comptes ciblés ne s’ajoutent pas au runner. BrowserOS **BLOQUÉE/NON EXÉCUTÉE** : MCP prêt, aucune nouvelle requête à `guuu.fr` après HTTP 521. Aucun runtime Peergos, grant, S3, secret ou média touché. Voir [`QA_CYCLE86.md`](QA_CYCLE86.md).
- **Cycle 85 — Wiki, plafonds globaux multi-grants :** le budget partagé d’un scan cumule maintenant les limites de **800 dossiers** et **4 000 notes Markdown** sur tout `refresh()`, plutôt que de les remettre à zéro pour chaque grant. Les sélections de grant et scans directs démarrent un budget neuf. Exactement 4 000 notes sont acceptées si aucune autre ne suit; la 4 001e est refusée avant ajout. Un échec conserve grants, catalogue et contexte précédents. Wiki **32/32**; Phase 4 **208/208 sur 12 fichiers**; `tools/run_validation.py` **6/6 PASS** (P3 135, calendrier 23, Phase 4 208, Preview 61, P5 sûre 27, audit permissions 8; comptes distincts), `node --check` et `git diff --check` PASS. BrowserOS **BLOQUÉE/NON EXÉCUTÉE** après HTTP 521 sur `guuu.fr`; aucun nouvel essai. Aucun backend, stockage, runtime Peergos, S3, grant, secret ou média touché. Voir [`QA_CYCLE85.md`](QA_CYCLE85.md).
- **Cycle 84 — Wiki, réponses JSON des scans :** réponses `/grants/`, sélecteur et listings streamées avec cap 256 Kio par réponse; listings séquentiels sous budget cumulatif de 1/2/4/8 Mio selon `unknown`/`constrained`/`low`/`moderate`/`capable`, hard cap 8 Mio. `Content-Length` n'est qu'un précontrôle; les octets réels sont comptés et le flux annulé au dépassement. Stream absent, UTF‑8/JSON/type invalide échoue fermé. Catalogue, grants et contexte directs sont préservés après échec. Budget client uniquement, sans preuve de plafond serveur. Wiki **30/30**; Phase 4 **206/206 sur 12 fichiers**; `tools/run_validation.py` **6/6 PASS** (P3 135, calendrier 23, Phase 4 206, Preview 61, P5 sûre 27, audit permissions 8; comptes distincts), `node --check` de l'application/tests et `git diff --check` PASS. BrowserOS **BLOQUÉE/NON EXÉCUTÉE** : aucun nouvel essai après HTTP 521 sur `guuu.fr`. Runtime Peergos, grant, secret, S3, service et média non touchés; AnythingLLM non configuré. Voir [`QA_CYCLE84.md`](QA_CYCLE84.md).
- **Cycle 83 — Wiki, budget des notes :** lecture des notes par flux UTF‑8 strict (`fatal: true`) avec profils `unknown`/1 Mio, ≤2 Gio/1 Mio, ≤4 Gio/2 Mio, ≤8 Gio/4 Mio, >8 Gio/8 Mio et hard cap 8 Mio; comptage réel et annulation au dépassement ou aux octets malformés. Le plafond `Content-Length` est un précontrôle, le stream reçu est la limite autoritaire; sans stream ou avec UTF‑8 invalide, le chargement échoue fermé et préserve l’éditeur/la note courante. `saveCurrent` et `saveAs` refusent le texte au-dessus du même budget avant PUT/POST, avec comptage UTF‑8 par blocs de 16 Kio sans troncature. `Navigator.deviceMemory` reste un indice approximatif, pas la RAM libre. Wiki **20/20**; Phase 4 **196/196 sur 12 fichiers**; `tools/run_validation.py` **6/6 PASS** (P3 135, calendrier 23, Phase4 196, Preview 61, P5 sûre 27, audit permissions 8; comptes distincts), `node --check` et `git diff --check` PASS. BrowserOS **BLOQUÉE/NON EXÉCUTÉE**: aucun nouvel essai après HTTP 521 sur guuu.fr au Cycle81. Routes/stream Peergos réels non vérifiés. Voir [`QA_CYCLE83.md`](QA_CYCLE83.md).
- **Cycle 82 — Wiki pagination :** la recherche couvre tous les résultats; seuls 50 boutons de note maximum sont rendus par page. Précédent/suivant sont des boutons natifs désactivés aux limites, avec navigation `nav` nommée et indicateur de page live. Le compteur annonce le nombre filtré et le total, même pour zéro ou une page; le fichier courant reste ouvert indépendamment de la page. Suite Wiki ciblée **11/11**, Phase 4 **187/187** sur 12 fichiers, `tools/run_validation.py` **6/6 suites PASS** (P3 135, calendrier 23, P4 187, Preview 61, Phase 5 sûre 27, audit permissions 8; comptes distincts), `node --check` et `git diff --check` PASS. BrowserOS **BLOQUÉE/NON EXÉCUTÉE** : aucune nouvelle requête après HTTP 521 sur l’onglet guuu.fr du Cycle 81, selon la consigne de non-réessai. Voir [`QA_CYCLE82.md`](QA_CYCLE82.md).
- **Cycle 81 — Wiki aperçu :** renderer limité à 100 000 caractères, 2 000 lignes scannées incrémentalement et 1 200 nœuds DOM descendants, texte et wrappers récursifs inclus; deux nœuds réservés à l’avis `role=status`. Le texte complet reste dans la textarea et le corps de sauvegarde. Test Wiki **7/7**, Phase 4 **183/183**, `tools/run_validation.py` **6/6 suites PASS** (P3 135, calendrier 23, P4 183, Preview 61, Phase 5 sûre 27, audit permissions 8; comptes de suites distincts), `node --check` et `git diff --check` PASS. BrowserOS **BLOQUÉE/NON EXÉCUTÉE** : seul onglet QA `https://guuu.fr/` a répondu HTTP 521; aucun login/écriture. Voir [`QA_CYCLE81.md`](QA_CYCLE81.md).
- **Cycle 78 — PDF Studio :** test ciblé **7/7 PASS**, zéro échec/skip; `node --check` PASS; `tests.phase5.test_project_validation_runner` **7/7 PASS**. Rerun final `python3 tools/run_validation.py` : code 0, **6/6 suites PASS** — P3 **135/135**, calendrier **23/23**, Phase 4 **164/164 sur 10 fichiers**, Preview **61/61**, Phase 5 sûre **23/23**, audit CLI **8 manifestes**. Ces comptes agrégés sont distincts des vérifications ciblées; le test PDF est inclus dans la Phase 4. Les profils bornent chaque source à **16/32/64/128/200 Mio** et le cumul retenu à **32/64/128/192/200 Mio**, de `unknown` à `high`; le reader vérifie le `Content-Length` décimal avant lecture puis compte les chunks et annule au dépassement. Le verrou `state.busy` couvre les actions lourdes de l’instance. Les caps ne garantissent pas la mémoire libre ou le pic de `pdf-lib`, qui traite toujours le document entier. **BrowserOS BLOQUÉE / NON EXÉCUTÉE** : son MCP n’est pas exposé à la session de l’orchestrateur; reprise après connexion du MCP et redémarrage du client. Voir [`QA_CYCLE78.md`](QA_CYCLE78.md).
- **Cycle 79 — préflight CLI Peergos :** `--preflight [--env-file PATH]` partage l’évaluation pure `compute_startup_assessment` et la collecte `preflight_resources`. La sortie standard est limitée à l’état, RAM effective/requise/manquante, candidats `memory.max`/`memory.high`, budget/plancher CPU et palier/part swap; codes **0 READY**, **1 BLOCKED ressources**, **2 erreur de configuration/mesure**. Après intégration, la commande ciblée `python3 -B -m unittest tests.phase5.test_peergos_resource_preflight tests.phase5.test_run_peergos_podman tests.phase5.test_project_validation_runner -v` passe **93 tests**; la suite Phase 5 sûre exécutée séparément passe **27 tests**. Ces comptes se recouvrent et ne s’additionnent pas. Le checkpoint historique du Cycle 74 reste **2 277,5 MiB** effectifs pour **2 560 MiB** requis (déficit **~282,5 MiB**, profil visant 768 MiB hard à 30 %). Une seule exécution réelle read-only de `--preflight` a renvoyé **code 0 READY** pour le profil courant évalué : **2 009,9 MiB** effectifs, **853,3 MiB** requis, déficit nul, candidats hard/high **602/301 MiB**, CPU **2,000 cœurs** sans plancher et swap `severe`/part **15 %**. Ce profil/seuil évalué est distinct du checkpoint historique; aucune modification de seuil n’est revendiquée. Le résultat READY ne prouve pas la disponibilité runtime; aucun démarrage Peergos n’a été permis et le Cycle 74 reste **BLOCKED**. Cycle CLI sans revue BrowserOS. Voir [`QA_CYCLE79.md`](QA_CYCLE79.md).
- **Cycle 77 — contrôleur cgroup :** ciblé `python3 -B -m unittest tests.phase5.test_run_peergos_podman` **81/81**; `python3 tools/run_validation.py` **6/6** suites (P3 135/135, calendrier 23/23, P4 157/157 sur 9 fichiers, Preview 61/61, Phase 5 sûre 23/23, audit manifests 8/8); syntaxe Python et `git diff --check` PASS. `memory.high` est désormais aligné vers le bas à la page avant la mise à jour et comparé à cette cible canonique; caps hard RAM/CPU et `memory.swap.max=0` inchangés. L’arrondi noyau est une cause fortement probable du mismatch historique, pas une dimension cgroup prouvée : la valeur lue lors de l’incident n’a pas été conservée. Aucun runtime, `.env`, secret, réseau, Peergos, S3, compte, grant ou média n’a été consulté; Cycle 74 reste BLOCKED. Voir [`QA_CYCLE77.md`](QA_CYCLE77.md).
- **Cycle 74 — profil d’essai mémoire :** runner ciblé **72/72**; `tools/run_validation.py` **6/6** (P3 133/133, calendrier 23/23, P4 157/157 sur 9 fichiers, Preview 61/61, P5 safe 23/23, audit manifests 8/8); `py_compile`, `git diff --check` et dry-run code 0 PASS (argv omis). Le modèle sépare `memory.max` (hard, au plus 30 % de `MemAvailable`, minimum guarded 256 MiB) et `memory.high` initial (palier swap host de 15/20/28/30 %, borné par le hard); `memory.swap.max=0` ne couvre que le cgroup. Le scénario synthétique 1845 MiB donne hard 553/high 276 MiB; high 150 sous hard 300 est accepté, hard 255 refusé. Premier préflight historique arrêté avant config/conteneur à 1694 MiB contre 1707 requis avec l’ancien seuil 512 MiB/30 %. Après 60 s, snapshot passif 1845 MiB/16 CPU et swap-in 15253.2/out 50894.5 KiB/s, tier 15 %. Quatre essais runtime n’ont pas produit d’instance joignable: (1) hard/high 288 MiB, swap.max 0, CPU 2; `exit=137`, `OOMKilled=true`; (2) hard413/high206, mêmes contrôles cgroup; `exit=137`, `OOMKilled=false` après 27 s; (3) tier 28 %, hard readback ~648 MiB/high ~605 MiB, swap.max 0, CPU 2; initialement running, puis `exit=143`, `OOMKilled=false` après 18 s; (4) profil `ipv4-tcp`, readback hard 551/high 514 MiB, `memory.swap.max=0`, CPU 2; `exit=143`, `OOMKilled=false` avant toute réponse HTTP. Les extraits de logs sanitisés et observables cgroup/kernel ne donnent pas de cause racine complète; aucun marqueur explicite d’écriture S3 n’a été observé, ce qui ne prouve pas l’absence d’opérations internes. Des erreurs génériques/exception ont été observées. Sur la fenêtre passive 60 s avant l’essai 3, MemAvailable 1999→2061 MiB, swap-in/out 490.5/75.3 KiB/s (tier 28 %). GET/HEAD anonymes `10.8.0.4:8888/:3333` expirent (curl 28), domaines `guuu.fr`/`api.guuu.fr` retournent 521. Les quatre conteneurs de test sont arrêtés mais conservés; aucun `rm`, volume/config effacé ni changement du legacy. Aucun login, compte/grant, upload, test objet, accès direct S3 ou média; Peergos a démarré avec la configuration S3 existante et les effets internes éventuels restent inconnus. Cycle **BLOCKED**; reprise après ressources soutenues donnant un hard de 768 MiB à 30 % (au moins 2.56 GiB de `MemAvailable` et 768 MiB de marge parent) et routes joignables; cela ne promet pas un service utile. BrowserOS **BLOQUÉE/NON EXÉCUTÉE** faute de MCP. Voir [`QA_CYCLE74.md`](QA_CYCLE74.md).
- **Cycle 74 — diagnostic réseau Peergos (lecture seule) :** image OCI pinned v1.45.0/révision web-ui d240ea; sous-module Peergos 9de7934, Nabu f13dd3d via commit d’intégration 173147c, jvm-libp2p 0.21.18. `EmbeddedPeer.start()` attend le démarrage du nœud et le bootstrap de table avant l’API; le paramètre async ne saute que `dht.bootstrap(node)`, et l’appel mDNS n’attend pas son futur. Le wrapper upstream permet les routes de swarm/bootstrap; l’orchestration intégrée expose maintenant `PEERGOS_TRANSPORT_PROFILE=auto|dual-stack|ipv4-tcp`. `auto` sélectionne selon les seules routes par défaut IPv4/IPv6; `ipv4-tcp` impose IPv4/TCP, huit entrées bootstrap v4/TCP et aucun UDP 4001. Ces tests sont en cours et aucun runtime n’a validé le repli. Erreurs filtrées: 8 `Network is unreachable` (SocketException), puis trois exceptions isolées; frame `NioDatagramChannel.doWriteMessage`, sans phase, famille ou destination permettant d’attribuer l’échec. IPv4 default route présente et IPv6 absente sur host et namespace rootless. Le choix de transport n’est pas une preuve de cause ni de correction. Aucun nouveau runtime, peer probe, S3, auth ou média; les essais antérieurs restent non joignables, containers stopped/retained; revue BrowserOS bloquée faute MCP. Voir [`QA_CYCLE74.md`](QA_CYCLE74.md).
- **Cycle 75 — budgets adaptatifs :** `python3 tools/run_validation.py` PASS **6/6** suites nommées : Media Center P3 **133/133**, release catalog **23/23**, Phase 4 agrégée **157/157 sur 9 fichiers** (file d’upload comprise), Preview **61/61**, Phase 5 safe **23/23**, audit des manifests **8/8**. Le test ciblé `python3 -m unittest tests.phase5.test_run_peergos_podman` PASS **60/60**. Son compte est passé de 63 à 60 car les anciens tests de veto swap seul ont été retirés et remplacés par des tests de paliers/pression mémoire; aucun test n’a échoué. `py_compile`, `node --check` des scripts client et `git diff --check 6fda1b2..HEAD` PASS. Les tests simulés ne constituent pas un essai Peergos réel. Le préflight de démarrage limite le budget RAM par la part configurée, modulée par les paliers swap host (≤64 KiB/s 30 %, >64–512 28 %, >512–1024 20 %, >1024 15 %), sans veto swap isolé; ces compteurs host ne sont mesurés qu’au démarrage. En runtime, le contrôleur ne relit pas `/proc/vmstat` : il ajuste `memory.high` selon `PEERGOS_RESOURCE_SHARE_PERCENT × MemAvailable`, borné par le hard cap fixe `memory.max`. Le quota CPU dépend séparément de la part configurée de l’idle, avec un floor de survie 0,01 CPU visible. `memory.swap.max=0` avec readback borne uniquement le cgroup Peergos; cela ne limite ni n’élimine le swap du host. Le Compose legacy reste statique et sans garantie de zéro swap. Dans le Media Center, `deviceMemory`/`hardwareConcurrency` abaissent le duty cycle initial comme indices advisory, puis le retard event-loop peut encore le réduire; un bloc de 1 MiB reste le maximum en vol. BrowserOS est **BLOQUÉE/NON EXÉCUTÉE** : Neo lancé (PID 13784), MCP absent de la session orchestrateur; aucun autre navigateur ni preview utilisé. Aucun service/runtime, `.env`, compte, grant, S3, média ou appareil réel consulté; aucune validation matérielle ou garantie d’opération utile à faible budget. Voir [`QA_CYCLE75.md`](QA_CYCLE75.md).
- **Cycle 71 — permissions Peergos : contrôle ciblé 8/8; suite Preview 61/61; Phase 4 agrégée 157/157 sur 9 fichiers.** Le manifeste PDF Studio ne demande plus `EDIT_CHOSEN_FILE` : son code lit la source et exporte par `/save/`; l’édition directe reste limitée aux apps qui modifient un fichier choisi. `tools/audit_peergos_permissions.py` contrôle les huit manifests et les classes de routes first-party, avec les grants write validés séparément des permissions de manifeste. Le contrôle détecte des dérives synthétiques de permission, `/data/`, `/grants/`, `/save/` et de consentement runtime. `py_compile`, le test Node ciblé et `git diff --check` passent. Aucun `.env`, secret, service, instance Peergos, grant, bucket ou média n’a été utilisé. Voir [`QA_PERMISSION_AUDIT.md`](QA_PERMISSION_AUDIT.md) et [`PEERGOS_PERMISSION_AUDIT.md`](PEERGOS_PERMISSION_AUDIT.md); contrôle ciblé de drift statique, pas une analyse JavaScript exhaustive ni une validation runtime.
- **Cycle 70 — sondes Preview : tests ciblés 9/9; suite `tests/preview` 53/53, zéro échec/skip.** Le serveur statique et la Preview API répondent sur `/__health` avec des réponses constantes GET/HEAD, sans `Server`, `Date`, CORS ni lecture de l’état applicatif. Le CLI `tools/check_preview.py` est testé uniquement avec des serveurs éphémères loopback; il rejette les destinations non privées et ne valide pas de service persistant/public/production. `py_compile` et `git diff --check` passent. Voir [`QA_PREVIEW_HEALTH.md`](QA_PREVIEW_HEALTH.md); ces sondes ne prouvent ni guuu.fr, ni auth/session, grant Peergos, S3 ou santé production.
- **Cycle 68 — Media Center : upload ciblé 23/23; Phase 3 130/130; Phase 4 agrégée 157/157 sur 9 fichiers, zéro fail/skip.** Les trois comptes sont distincts et non additionnés. Le texte d’introduction annonce maintenant 30 % de temps actif maximal et qualifie l’ajustement d’approximation fondée sur le retard event-loop, sans le présenter comme un quota CPU ni une garantie de consommation. Voir [`QA_CYCLE68.md`](QA_CYCLE68.md).
- **Cycle 67 — Media Center : ciblé état du tri 1/1; Phase 3 130/130; Phase 4 agrégée 156/156 sur 9 fichiers, zéro fail/skip.** Ces comptes restent séparés et non additionnés. `node --check` sur `peergos-mediacenter/assets/js/app.js` et `peergos-mediacenter/tests/phase3.test.cjs`, ainsi que `git diff --check 60843aa..HEAD`, passent. Voir [`QA_CYCLE67.md`](QA_CYCLE67.md).
- **Cycle 66 — Media Center : ciblé état courant 1/1; Phase 3 130/130 (68 suites); Phase 4 agrégée 156/156 sur 9 fichiers, zéro fail/skip.** Ces comptes sont distincts et non additionnés. `node --check` sur `peergos-mediacenter/assets/js/app.js` et `peergos-mediacenter/tests/phase3.test.cjs`, ainsi que `git diff --check 2a125ee..HEAD`, passent. Voir [`QA_CYCLE66.md`](QA_CYCLE66.md).
- **Cycle 65 — Kanban : ciblé 1/1; Phase 4 agrégée 156/156 sur 9 fichiers.** Les périmètres sont séparés et non additionnés. `node --check` sur `peergos-kanban/assets/js/app.js` et `peergos-phase4-tests/phase4.test.cjs`, ainsi que `git diff --check 0bc14e3..HEAD`, passent. BrowserOS Neo PASS dans l’onglet local 17 : action Modifier par clic/Enter/Space, clic sur surface de carte non interactive, et trois liens synthétiques indépendants sans navigation; API mémoire read-only GET=1, PUT=0, autres=0. Focus visible; contraste 5,34:1 sur fond blanc. Aucun Peergos réel ni stockage distant. Voir [`QA_CYCLE65.md`](QA_CYCLE65.md).
- **Cycle 64 — Media Center : ciblé cartes 8/8; Phase 3 129/129; Phase 4 agrégée 155/155 sur 9 fichiers**, zéro échec/skip dans l’agrégat. Les périmètres sont distincts et ne s’additionnent pas. `node --check` sur `app.js`, `scanner.js` et `phase3.test.cjs`, ainsi que `git diff --check 1fb1997..HEAD`, passent. BrowserOS Neo sur l’onglet local 17 confirme que clic/Enter/Space sur Détails ouvre les détails et que clic/Enter/Space sur Lire ouvre uniquement le lecteur. Noms distincts, contour de focus visible 3 px. Mock final : 9 GET, 0 PUT; scan racine 503, catalogue synthétique de 3 titres conservé. Le premier mock de setup a écrit une fois `catalog.json` pendant son scan automatique; ce run a été arrêté, l’état temporaire purgé et le scénario final rejoué avec mock mémoire read-only. Aucun Peergos réel, grant ni média utilisateur. Voir [`QA_CYCLE64.md`](QA_CYCLE64.md).
- **Cycle 62 — Media Center : ciblé Escape Details 5/5; Phase 3 115/115; Phase 4 agrégée 155/155 sur 9 fichiers**, 0 échec/skip pour l’agrégat. Les périmètres sont distincts et ne s’additionnent pas. `node --check` sur `app.js`, `scanner.js` et `phase3.test.cjs`, ainsi que `git diff --check 5e50d5d..HEAD`, passent. Voir [`QA_CYCLE62.md`](QA_CYCLE62.md) pour les parcours et limites.
- **Cycle 63 — Media Center : tests ciblés de focus 6/6; Phase 3 121/121; Phase 4 agrégée 155/155 sur 9 fichiers**, zéro échec/skip dans l’agrégat. Ces comptes sont séparés et non additionnés. Les `node --check` d’`app.js`, `scanner.js` et `phase3.test.cjs`, ainsi que `git diff --check 6e732d8..HEAD`, passent. BrowserOS Neo confirme le focus visible après Détails/Retour depuis Home, bibliothèque page 2 et recherche page 2, ainsi que Détails→Lecteur→Détails; aucun PUT observé avec le mock local. Voir [`QA_CYCLE63.md`](QA_CYCLE63.md); aucune persistance ou permission Peergos réelle n’a été testée.
- **Cycle 61 — Media Center : ciblé Details Back 6/6; Phase 3 110/110; Phase 4 agrégée 155/155 sur 9 fichiers**, 0 échec/skip pour l’agrégat. Les périmètres sont distincts et ne s’additionnent pas. `node --check` sur `app.js`, `scanner.js` et `phase3.test.cjs`, ainsi que `git diff --check ce01be2..HEAD`, passent. Voir [`QA_CYCLE61.md`](QA_CYCLE61.md) pour les parcours et limites.
- **Cycle 60 — Media Center : ciblé Player Back 7/7; Phase 3 104/104; Phase 4 agrégée 155/155 sur 9 fichiers**, 0 échec/skip pour l’agrégat. Les périmètres sont distincts et ne s’additionnent pas. `node --check` sur `app.js`, `scanner.js` et `phase3.test.cjs`, ainsi que `git diff --check 8462437..HEAD`, passent. Voir [`QA_CYCLE60.md`](QA_CYCLE60.md) pour les parcours et limites.
- **Cycle 59 — Media Center : tests ciblés combinés 7/7; Phase 3 97/97; Phase 4 agrégée 155/155.** Les trois comptes sont distincts et ne s’additionnent pas. `node --check` sur `app.js`, `scanner.js` et `peergos-mediacenter/tests/phase3.test.cjs`, ainsi que `git diff --check`, passent. Voir [`QA_CYCLE59.md`](QA_CYCLE59.md) pour le test de la rangée Reprendre et les limites BrowserOS.
- **Cycle 58 — Media Center : ciblé rendu unique 6/6; Phase 3 96/96; Phase 4 agrégée 155/155**, tous sans échec ni skip sur `main` intégré. Ces comptes sont séparés et non additionnés. `node --check` sur `app.js`, `scanner.js` et `phase3.test.cjs`, ainsi que `git diff --check 8f9112d..HEAD`, passent. Voir [`QA_CYCLE58.md`](QA_CYCLE58.md) pour les parcours et limites.
- **Cycle 57 — Media Center : ciblé cache 1/1; Phase 3 90/90; Phase 4 agrégée 155/155**, tous sans échec ni skip. Les trois comptes sont rapportés séparément et ne sont pas additionnés. `node --check` sur `scanner.js`, `app.js` et `phase3.test.cjs`, ainsi que `git diff --check 6b25690..HEAD`, passent. Voir [`QA_CYCLE57.md`](QA_CYCLE57.md) pour les tests d’invalidation et la revue BrowserOS.
- **Cycle 56 — Media Center Phase 3 : 89/89 résultats**; **Phase 4 : 155/155 sur 9 fichiers**. Les deux périmètres sont rapportés séparément et ne sont pas additionnés. Les vérifications ciblées pagination/CSS passent 2/2 (incluses dans P3); `node --check` sur `scanner.js`, `app.js` et `phase3.test.cjs`, ainsi que `git diff --check 7fa639a..HEAD`, passent. Voir [`QA_CYCLE56.md`](QA_CYCLE56.md) pour le rapport BrowserOS et les limites.
- **Cycle 55 — Media Center Phase 3 : 87/87 résultats**; **Phase 4 : 155/155 sur 9 fichiers**. Les commandes ont été relancées sur `main` intégré. Les comptes P3 ciblé et P4 agrégé restent séparés et ne sont pas additionnés. `node --check` sur `scanner.js`, `app.js` et `phase3.test.cjs`, ainsi que `git diff --check cfa6859..HEAD`, passent. Un tableau `files` instrumenté par Proxy compte une seule passe pour un dossier de 1 et de 12 films, et pour un album de 3 pistes. Les sorties de films avec poster/backdrop/VTT déclaré et les métadonnées/ordre musique restent identiques. Voir [`QA_CYCLE55.md`](QA_CYCLE55.md).
- **Cycle 53 — Media Center Phase 3 : 73/73 résultats** (53 tests de premier niveau et 20 sous-tests); **Phase 4 : 155/155 sur 9 fichiers**. Les commandes ont été exécutées sur `main` après intégration. Le compte Phase 4 est agrégé, suites imbriquées incluses; aucun compte Phase 3 ne s’y ajoute. `node --check` sur `app.js` et `phase3.test.cjs`, ainsi que `git diff --check`, passent. Voir [`QA_CYCLE53.md`](QA_CYCLE53.md).
- **Cycle 52 — Media Center Phase 3 : 68/68 résultats** (50 tests de premier niveau et 18 sous-tests); **Phase 4 : 155/155 sur 9 fichiers**. Les commandes ont été exécutées après intégration dans `main`. Le compte Phase 4 est agrégé, `phase4.test.cjs` et ses sous-suites sont inclus; aucun compte ciblé n’est ajouté aux 155. `node --check` sur `app.js` et `phase3.test.cjs`, ainsi que `git diff --check`, passent. Voir [`QA_CYCLE52.md`](QA_CYCLE52.md).
- **Phase 4 — 155/155 au Cycle 51 (historique).** La commande
  `node --test peergos-phase4-tests/*.test.cjs` avait exécuté les 9 fichiers :
  155 réussites, 0 échec et 0 skip. Le fichier `phase4.test.cjs` passait 56/56;
  ces 56 tests étaient inclus dans les 155. Les 10/10 tests Podcaster ciblés
  et les autres comptes de Cycle 51 ne s’ajoutent pas au compte Cycle 52.
  Détails et limites dans [`QA_CYCLE51.md`](QA_CYCLE51.md).
- **Phase 4 — 149/149 au Cycle 50 (historique).** Le rerun de ce cycle a
  exécuté les mêmes 9 fichiers; `phase4.test.cjs` passait 50/50, inclus dans
  les 149. Ce compte est conservé comme preuve du code Cycle 50, pas comme un
  résultat séparé à additionner au rerun Cycle 51.
- **Phase 3 — Media Center : 34/34 (Cycle 28, historique).** Cette suite a
  passé séparément sur l’export Git propre
  `480cf132f2f583f6c07e77a0fd81795d5f078b50` et sur `main` au même code. Le
  rapport Cycle 28 décrit les harnesses locaux et simulés
  ([`QA_CYCLE28.md`](QA_CYCLE28.md)). Ce compte reste historique; il n’est pas
  remplacé par le rerun Phase 4.
- **Phase 5 — ingestion : 76/76.** Cycle 46 a lancé uniquement
  `tests.phase5.test_ingest_media` avec le runner depuis une archive Git propre
  (`24da7be`); les **7/7** tests du runner sont une vérification distincte.
  Les commandes, résultats et limites sont dans [`QA_PHASE5.md`](QA_PHASE5.md).
  Ce compte couvre ce seul module, pas toute la Phase 5.
- **Cycle 48 — Media Center : P3 43/43; upload/récupération 52/52; store de
  session 11/11; navigation upload 4/4.** Ce sont des comptes ciblés consignés
  dans quatre suites/exécutions distinctes, pas un cumul ni un ajout aux 149.
  Les tests emploient des fixtures et mocks locaux; ils ne valident pas une
  session/grant Peergos réelle. Voir [`QA_CYCLE48.md`](QA_CYCLE48.md).

Les autres modules Phase 5 et les tests `CgroupIntegrationTests` ont des
périmètres séparés et ne sont pas inclus dans le compte d’ingestion ci-dessus;
voir leurs rapports respectifs, notamment [`QA_CYCLE41.md`](QA_CYCLE41.md) pour
la suite hermétique de ressources. Les tests simulés ne valident pas un
stockage réel.

### Dernière preuve BrowserOS documentée

La preuve BrowserOS la plus récente est le Cycle 101 dans un onglet unique sur
`http://127.0.0.1:32805/`, avec API de preview à
`http://127.0.0.1:40253/peergos-api/v0` et fixtures synthétiques. Le test a
neutralisé la source du média et remplacé `play()` par un rejet
`NotAllowedError`, puis injecté `loadedmetadata` pour isoler l’état UI. Le
message « Appuyez sur Lecture dans le lecteur pour démarrer la lecture. » est
visible et `video.controls=true`; aucun démarrage média réel n’a été validé.
`PROGRESS_PUTS=0`, `CATALOG_PUTS=2` (scans synthétiques) et
`watch-progress.json` est resté inchangé. Le serveur preview et son état
temporaire ont été arrêtés et purgés; aucun domaine public, runtime Peergos,
grant réel, S3, média utilisateur ou appareil n’a été utilisé. Voir
[`QA_CYCLE101.md`](QA_CYCLE101.md).

La preuve BrowserOS précédente est le Cycle 100 Media Center sur
`http://127.0.0.1:36033/` en preview synthétique loopback. Après scan de la
fixture codec invalide, le snapshot et la capture montrent la rangée « Reprendre
la lecture » avec le checkpoint legacy mono-grant. Aucun lecteur n’a été lancé;
`watch-progress.json` est resté identique. Le scan a seulement enregistré le
catalogue synthétique. Le préflight CORS API a répondu 204; les détails du
montage, ses limites et sa purge figurent dans [`QA_CYCLE100.md`](QA_CYCLE100.md).

La preuve BrowserOS antérieure au Cycle 100 est le Cycle 68 Media Center,
sur l’onglet local unique 2 `http://127.0.0.1:18892/` en preview local. Le
snapshot accessible confirme l’introduction à 30 % maximum de temps actif, avec
l’adaptation event-loop décrite comme signal indirect et sans quota CPU,
mesure globale ou garantie. Aucune valeur 50 % ne reste dans ce message.
Aucun parcours upload Peergos réel ni fichier utilisateur n’a été utilisé; les
preuves et limites figurent dans [`QA_CYCLE68.md`](QA_CYCLE68.md).

La preuve BrowserOS précédente est le Cycle 67 Media Center, sur l’onglet local
17 `http://127.0.0.1:18892/?theme=light&lang=fr` avec catalogue synthétique et
API mémoire read-only. Au premier affichage Récents est
actif/`aria-pressed=true`, Titre est inactif/`false`; clic Titre, Entrée
Récents, Espace Titre/Récents et Entrée Titre conservent exactement un bouton
pressé aligné avec `.is-active`. Les ordres observés sont `alpha, middle, zulu`
pour le tri titre et `zulu, middle, alpha` pour le tri récent. Le groupe expose
deux boutons `type=button` nommés. Le mock répond 503 synthétique au scan racine
et compte PUT=0/autres writes=0; un seul onglet a été utilisé. Preview/mock
arrêtés; aucun Peergos réel, grant, média, secret ou S3 n’a été utilisé. Voir
[`QA_CYCLE67.md`](QA_CYCLE67.md).

La preuve BrowserOS applicative précédente était le Cycle 66 Media Center;
voir [`QA_CYCLE66.md`](QA_CYCLE66.md). La précédente preuve Kanban est Cycle65;
voir [`QA_CYCLE65.md`](QA_CYCLE65.md). Une preuve antérieure était le Cycle 62 Media Center,
sur l’onglet réutilisé 17 `http://127.0.0.1:18892/` avec API mock locale de
53 fiches (`real_service=false`). Escape dans Détails revient à Home depuis
Home, conserve la catégorie/page Films 2 (`49–52 sur 52 · Page 2 sur 2`) et
retourne au contexte Home/Recherche avec `Cycle62 Fixture` et
`49–53 sur 53 · Page 2 sur 2`. Escape hors Détails ne change pas Home,
Bibliothèque ni Lecteur. Le snapshot accessible confirme le nom « Retour ».
Statistiques mock : catalogue GET/PUT `2/0`, progression GET/PUT `1/0`, grants
`3`, dossiers `2`, aucun write. Aucun service Peergos réel ni donnée réelle n’a
été utilisé. L’API et le preview ont été arrêtés et le script temporaire
supprimé. Détails et limites dans [`QA_CYCLE62.md`](QA_CYCLE62.md). Preuve
Cycle61 dans [`QA_CYCLE61.md`](QA_CYCLE61.md); Cycle60 dans
[`QA_CYCLE60.md`](QA_CYCLE60.md); Cycle59 dans
[`QA_CYCLE59.md`](QA_CYCLE59.md); Cycle58 du rendu unique dans [`QA_CYCLE58.md`](QA_CYCLE58.md); cache Cycle57 dans
[`QA_CYCLE57.md`](QA_CYCLE57.md); pagination Cycle56 dans
[`QA_CYCLE56.md`](QA_CYCLE56.md); refus de scan partiel Cycle55 dans
[`QA_CYCLE55.md`](QA_CYCLE55.md); Retry Cycle53 dans [`QA_CYCLE53.md`](QA_CYCLE53.md).

La revue précédente du Media Center, Cycle 48, utilisait le preview local
`http://127.0.0.1:18890/assets/index.html`. Avec un fichier synthétique de type
`video/matroska`, un état offset 0 + `lastAttempt` reste « à vérifier » après
reload; la resélection exacte associe la source, et un second reload conserve
l'empreinte de destination et la tentative tout en détachant de nouveau le
`File`. Démarrer et Vérifier/Réessayer restent désactivés sans grant; aucun
appel de récupération GET/Range/PUT/PATCH n'a été observé. Le contrôle a
temporairement retiré `webkitdirectory` du DOM pour choisir un seul fichier :
le picker de dossier n'a pas été vérifié visuellement. Aucun grant Peergos
authentifié ni runtime réel n'a été testé.

La preuve `https://guuu.fr/` la plus récente retrouvée reste celle du Cycle 29
: écran de connexion Peergos, en lecture seule et sans interaction. Elle ne
prouve aucune session authentifiée, aucun grant ni API réelle
([`QA_CYCLE29.md`](QA_CYCLE29.md)). Ni cette observation, ni le preview statique
du Cycle 48 ne décrivent l'état courant du runtime Peergos.

## Navigation globale — Cycle 11

La revue BrowserOS a parcouru par clic les huit routes dans un seul onglet; le
parcours clavier, Retour depuis Agenda vers Clip Studio, deep link Wiki avec
`document.referrer` vide puis repli vers `/` ont fonctionné. À 569 × 871 pixels
CSS, la largeur du document observée était 554 pixels sans défilement
horizontal. La console BrowserOS n'a affiché aucune erreur. Le test desktop
BrowserOS est **NON EXÉCUTÉ** : `window.resizeTo(1280,900)` n'a pas modifié la
fenêtre. P4 couvre aussi les hooks de focus clavier et les règles responsive.

Les liens sont racine-relatifs et valides sous l'origine preview commune
`https://guuu.fr`. Si le déploiement Peergos sépare les apps entre origines,
la navigation inter-app n'est pas garantie sans routeur commun ou mapping
fourni par l'opérateur. Les listeners sont actifs sur `10.8.0.4:8888` et
`10.8.0.4:3333`. Aucun MKV du workspace ni fichier du dossier `Legelungo` n'a
été ouvert pendant ce cycle.

Le compte rendu détaillé et les limites de revue sont dans
[`QA_CYCLE11.md`](QA_CYCLE11.md).

## Import en masse — Cycle 12

Dans BrowserOS Neo sur `https://guuu.fr`, l’interface Media Center a reçu une
`FileList` synthétique de 100 vidéos MKV/MP4 : **100/100** entrées ont terminé
avec un seul transfert actif à la fois et sans conversion. La capture est
`6fa3d62a-dc7e-413b-9e4b-cc593e422494`. Le parcours menu couvre **8/8 routes**;
Wiki → Retour → Comics a réussi.

Au viewport CSS **569 × 871**, le document mesurait **554 px** et deux boutons
mesurés faisaient **452 × 44 px** et **239 × 46 px**. Le viewport **375 px**
est **NON VALIDÉ** : BrowserOS n’offre pas resize et `window.resizeTo(375,844)`
n’a rien changé. La console affichait zéro erreur au contrôle initial; après le
changement CSS, elle n’a pas pu être vérifiée de nouveau.

Après le scénario, `state/upload_tests` contenait **0 fichier / 0 sous-dossier**.
`PREVIEW_UPLOAD_TEST_ENABLED=false` était confirmé dans les processus actifs;
les listeners `10.8.0.4:8888` et `10.8.0.4:3333` étaient confirmés. Ce chemin
est un mock temporaire, pas Peergos. Le runtime et le grant Peergos inscriptible
manquent encore; l’essai réel reste bloqué. Aucun MKV du workspace, contenu de
`Legelungo` ni fichier de clés S3 n’a été consulté. Les détails sont dans
[`QA_CYCLE12.md`](QA_CYCLE12.md).

## Budget CPU adaptatif — Cycle 32

La file Media Center utilise des blocs d’au plus 1 Mio et un seul traitement dans les contextes de même origine et stockage
partagé lorsque Web Locks est disponible; si le verrou n’existe pas,
l’upload est refusé avec un message explicite. La temporisation coopérative
est un plafond par onglet (`MEDIA_UPLOAD_DUTY_CYCLE_PERCENT`, maximum 30 %),
adapté au retard de la boucle événementielle : un retard supérieur à 50 ms
divise le duty cycle effectif par deux, jusqu’à 1 %; il n’augmente que d’un
point après 30 s cumulées de sommeil réellement réactif (retard au réveil <=25
ms), sans dépasser le plafond configuré. Un retard intermédiaire réinitialise
la période de récupération. Pause et arrêt sont vérifiés pendant l’attente.
JavaScript ne mesure pas l’usage CPU global ni la part réelle de l’onglet; le
contrôleur peut également réagir au throttling d’arrière-plan. Les timers sont
un signal indirect, sans quota CPU système, et se comportent différemment selon
l’ordonnanceur, le navigateur, l’arrière-plan et particulièrement sur mobile.
Le délai entre échantillons permet une évolution de la charge avant réaction;
ce n’est pas une garantie de partage CPU.

`MEDIA_FFMPEG_CPU_QUOTA_PERCENT=30` est le plafond natif de configuration pour
le processus FFmpeg démarré par le CLI. Le runner échantillonne la capacité CPU
idle à des intervalles d’au moins cinq secondes et vise au plus 30 % de la
capacité disponible, sans dépasser 30 % d’un cœur. Il réduit le quota cgroup; si la capacité
estimée est nulle, il gèle le scope et vérifie cet état, en échouant fermé si
le contrôle effectif ne peut pas être confirmé. La charge peut évoluer entre
deux échantillons. Le quota est indépendant du nombre de threads configuré.
Le plafond du conteneur Peergos (`PEERGOS_CPU_LIMIT=2.0` dans `.env.example`)
reste inchangé et distinct du quota appliqué au seul processus FFmpeg.
Il ne limite pas le conteneur Peergos ni l’upload natif intégré lancé dans le
Chrome utilisateur, qui est distinct de la file Media Center. Clip Studio
FFmpeg WASM reste suspendu fail-closed jusqu’à la conception et la validation
d’un vrai budget adaptatif. Les plafonds 32/64 Mio et le timeout ne limitent ni
le CPU ni la mémoire totale du navigateur; `ffmpeg.exec` s’exécute de manière
synchrone dans le worker, sans possibilité de throttling ou pause au milieu de
l’appel. Pour les conversions locales, utiliser pour l’instant le CLI
`ingest-media.py` sous quota natif adaptatif. Les résultats Cycle 32 et ses
limites sont détaillés dans [`QA_CYCLE32.md`](QA_CYCLE32.md).

### Cycle 33 — conversion Clip Studio plafonnée

Le choix WASM reste fail-closed : `ffmpeg.exec` travaille dans un Worker sans
quota CPU système ni pause vérifiable au milieu de l’appel. `ingest-media.py
clip` fournit les opérations locales `cut-mp4`, `remux-mp4`, `audio-mp3` et
`audio-aac` dans le runner cgroup existant; l’UI web ne les appelle pas, donc
l’utilisation est manuelle. L’entrée reste intacte, la sortie est explicite,
bornée et sans écrasement. Le contrôle CPU observe les compteurs per-CPU
associés à l’affinité, et échoue fermé si l’affinité ou les compteurs ne sont
pas cohérents. Le budget peut descendre à 1 % d’un cœur; à zéro, la tâche attend
sans échéance puis reprend après un échantillon positif et la vérification du
scope. La commande Clip n’a pas de deadline mur; la réserve mémoire est
réévaluée périodiquement et l’output cap et le nettoyage restent actifs.
Validation uniquement synthétique/mockée : aucune conversion réelle ni cgroup
réel. La mesure CPU de test ne garantit pas la réaction aux variations de
charge entre échantillons. `tools/preview_api.py` reste un mock et ne doit pas
recevoir de média utilisateur.

### Cycle 34 — intégration UI vers un moteur natif : bloquée

L’UI Clip Studio ne peut pas exécuter le CLI local depuis un navigateur, et
aucun service de conversion de production n’existe. Compose déclare Peergos et
Caddy seulement; Caddy relaie vers Peergos. Le CLI `ingest-media.py clip` ne
fournit aucun endpoint HTTP, identifiant d’emploi, file, annulation par appelant
ni retour de résultat. L’UI actuelle utilise la session Peergos du navigateur
et des grants via les routes same-origin; ce contexte n’est ni transmis ni
vérifié par le CLI. Une simple règle CORS ou validation `Origin` n’authentifie
pas une requête et n’autorise pas un grant.

`tools/preview_api.py` est un simulateur isolé, sans authentification ni
connexion Peergos. Son `/save` écrit des fixtures, est limité à 64 Mio et
refuse les MKV; ce n’est pas un backend de traitement. Il ne faut pas le
détourner. Clip Studio WASM reste désactivé fail-closed. La sélection fichier
dans l’UI ne constitue pas un transfert au CLI; aucune conversion ni écriture
Peergos ne se produit.

Avant toute réactivation, un service dédié doit définir et prouver :

- Authentification de session Peergos ou délégation courte liée à l’utilisateur,
  contrôle des droits du grant lecture/écriture, vérification d’origine et
  protection CSRF; chaque consultation, annulation et téléchargement doit
  vérifier le propriétaire du job.
- Upload streaming avec back-pressure et limites avant stockage, sans
  `File.arrayBuffer()` ni copie de fichier complète en RAM. La sortie doit
  aussi être streamée vers le navigateur; la sauvegarde Peergos doit utiliser
  le grant explicitement autorisé, sans clé S3 ni secret Peergos côté service.
- Répertoire temporaire privé par job, quota de disque agrégé et par job,
  réserve d’espace libre, durée de vie/nettoyage après erreur, annulation,
  redémarrage ou fin. Les caps d’entrée/sortie seuls ne limitent pas l’usage
  disque cumulé.
- Un seul FFmpeg actif, une file d’attente bornée ou refus `busy` explicite,
  limites par utilisateur, cgroup par job avec RAM/swap, quota CPU natif <=30 %,
  échantillonnage selon l’affinité, garde de mémoire hôte et vérification du
  freeze/reprise. Le verrou global actuel bloque les appels; ce n’est pas une
  file HTTP bornée.
- Annulation idempotente qui fonctionne avant démarrage, pendant l’encodage et
  quand le scope est gelé; arrêt/confirmation du scope puis suppression des
  temporaires. `run_program` gère aujourd’hui la fin du processus et Ctrl-C,
  pas une annulation par job HTTP.
- Tests synthétiques des droits/session, CSRF/CORS, refus de dépassement des
  tailles/disque, queue/concurrence, annulation du scope gelé, streaming
  partiel et reprise/écriture Peergos, avant toute conversion réelle.

Le navigateur mobile ne peut pas appeler le CLI de l’hôte; un service nécessite
donc un véritable upload réseau streaming et un protocole de résultat. Ces
contrats ne sont pas présents ni testés. Aucun service n’est ajouté et l’UI
reste fermée jusqu’à ce qu’une frontière d’identité, une file, les quotas et
l’annulation soient implémentés et couverts par des tests.

### Cycle 35 — jobs persistants et autorisation Peergos : bloqués

L’audit de `.env.example` confirme qu’il configure des plafonds pour le
conteneur Peergos et le processus FFmpeg local, mais aucun stockage temporaire
par job, quota de disque agrégé, réserve disque, TTL, persistance de job ou
taille de file serveur. Les limites par média, la RAM/cgroup natifs et le
plafond du conteneur ne constituent pas une politique de stockage agrégé. La
file Media Center reste une file d’upload cliente; le verrou du CLI n’est pas
une queue de jobs avec propriétaire.

Les clients demandent `/peergos-api/v0/grants/` en same-origin, mais le contrat
documenté repose sur l’interception du Service Worker et renvoie un
`grantId/write/...`, pas une preuve d’identité signée. Aucun format de session,
introspection serveur, ou contrôle du propriétaire et des droits d’écriture
du grant n’est documenté. Un appel interne direct ne garantit pas la même
interception; CORS, `Origin` et CSRF ne prouvent pas identité ni permission.
Sans principal vérifiable, le serveur ne peut pas attribuer les jobs à un
utilisateur, protéger leur état/résultat ou relier un résultat à un grant.

Clip Studio reste fail-closed. Une prochaine implémentation exige une identité
Peergos validée, des vérifications d’autorisation, un registre de jobs
propriétaire-lié, queue bornée avec rejet `busy`, streaming sous back-pressure,
quotas disque par job et globaux, TTL/nettoyage après redémarrage, limites RAM/
CPU vérifiées, annulation idempotente et résultat restitué au propriétaire.
Aucune variable ou endpoint fictif n’est ajouté; Compose et Caddy restent
inchangés.

## Apps, contrôles et intégrations

### Cycle 75 — contrôle adaptatif des ressources

Le runner Peergos démarre avec `memory.max` calculé à au plus 30 % de la
mémoire disponible; sous le plancher configuré, il refuse le lancement. La pression host
swap baisse uniquement ce budget mémoire selon les paliers 30/28/20/15 %; elle
ne bloque pas seule et ne contrôle pas le swap du host. Après la vérification
initiale des cgroups, un contrôleur utilisateur ajuste `memory.high` et le
quota CPU toutes les 15 secondes sans baisser le hard cap mémoire. Le CPU a
un plancher de survie explicite de 0,01 et son indicateur signale une exception
au partage idle configuré de 30 %. Le runner demande `memory.swap.max=0` et
vérifie le readback; cette garantie concerne uniquement le cgroup du chemin
Podman direct, pas le Compose legacy statique. Le heap JVM démarre à la moitié
du hard budget mémoire.

Pour l’upload Media Center, le profil initial utilise les indices limités
`navigator.deviceMemory` et `navigator.hardwareConcurrency`; il prend le plus
prudent des plafonds, avec un fallback conservateur si les indices manquent.
Le retard event-loop et l’hystérésis continuent de ralentir le transfert. Le
transfert reste séquentiel avec un seul bloc en vol (maximum 1 Mio). Le
plafond initial du bloc est adaptatif depuis le Cycle 76. Ce profil ne
mesure ni le CPU global ni la RAM réellement libre et ne fournit aucun quota
OS. Les suites main passent, mais BrowserOS reste non exécuté faute de MCP; le
runtime Peergos, les terminaux réels et une opération utile sous forte pression
ne sont pas validés. Voir [`QA_CYCLE75.md`](QA_CYCLE75.md).

### Cycle 76 — pacing de l’upload côté navigateur

La file Media Center utilise `deviceMemory` et `hardwareConcurrency` comme
indices approximatifs, sans déduire une classe via user-agent. Les profils
synthétiques donnent 256 Kio/5 % pour 1 Gio et 2 cœurs, 512 Kio/20 % pour 4
Gio et 4 cœurs, et jusqu’à 1 Mio/30 % pour 8 Gio et 8 cœurs. Si les deux
indices manquent ou sont invalides, le profil reste à 256 Kio/10 %; un
user-agent qui ressemble à celui d’une TV n’est pas lu. La taille configurée
plus basse prévaut. La queue attend la réponse de chaque bloc avant d’en
envoyer un autre. Un retard event-loop supérieur à 50 ms réduit le prochain
bloc de moitié jusqu’à 64 Kio et réduit aussi le duty cycle; après 30 s de
réveils réactifs, la récupération se fait par petits pas sans dépasser le
plafond initial. Il s’agit d’un pacing coopératif, pas d’une mesure RAM ni
d’un quota CPU/OS.

Les limites cgroup/JVM s’appliquent au conteneur Peergos côté Linux, pas au
navigateur. La régulation JS ne couvre que cette file personnalisée; les
autres chemins d’upload Peergos qui n’y passent pas ne sont pas réglés par
elle. Le lecteur garde les éléments HTML audio/vidéo natifs. Le catalogue ne
contient pas les informations techniques nécessaires pour demander une
configuration de décodage précise à `MediaCapabilities`, donc aucune
adaptation de lecture n’est activée. Résultats automatisés synthétiques;
aucun téléphone, desktop, navigateur TV ou runtime réel testé. Voir
[`QA_CYCLE76.md`](QA_CYCLE76.md).

### Cycle 77 — diagnostic de l'alignement `memory.high`

Le contrôleur arrondit maintenant vers le bas la cible `memory.high` à la page
du système avant `podman update`, puis valide le readback contre cette cible
alignée. Cela évite de comparer à tort des octets non représentables par le
compteur cgroup. Le cas historique est fortement compatible avec ce défaut :
la réservation Podman conservée était `572672409` octets (reste 2457 sur une
page de 4096, readback prédit `572669952`), mais aucune mesure cgroup historique
ne prouve que cette dimension a divergé. L'inspect CPU `2.0` est une valeur de
configuration, pas le readback `cpu.max`. Les hard caps et le no-swap ne sont
pas assouplis. Validation : ciblé 81/81 et agrégat `tools/run_validation.py`
6/6 suites; détails, références primaires et limites dans
[`QA_CYCLE77.md`](QA_CYCLE77.md). Cycle 74 reste BLOCKED jusqu'à une preuve et
un runtime opérationnel; aucun runtime n'a été démarré dans ce cycle.

### Cycle 74 — seuil d’essai mémoire réduit

`PEERGOS_RESOURCE_MEMORY_MIN=256m` autorise seulement une tentative gardée sur
le hard `memory.max`; ce n’est pas une mémoire minimale garantie par Peergos.
La spécification recommande 2 GiB de mémoire totale Peergos/JVM pour l’usage
normal; le hard cap `.env.example` reste 1536 MiB, inférieur à cette
recommandation et inchangé. Le scénario synthétique 1845 MiB `MemAvailable` au
tier swap 15 % donne hard 553/high 276 MiB; le heap calculé est la moitié du
hard, et le `memory.high` initial peut être inférieur au seuil. Trois essais
réels n’ont pas fourni d’instance HTTP joignable: le premier (hard/high 288 MiB)
s’est terminé `exit=137`, `OOMKilled=true`; le deuxième (hard413/high206)
`exit=137`, `OOMKilled=false` après 27 s; le troisième (readback hard ~648/high
~605 MiB, tier 28 %) a été lu `running`, puis `exit=143`, `OOMKilled=false`
18 s après. Le journal kernel consulté ne montre pas d’OOM pour les essais 2/3;
Podman ne fournit pas de source explicative au dernier signal. Les traces
sanitisées ont des classes d’exception et des erreurs S3 génériques sans code
HTTP/S3 exploitable; absence de marqueur explicite d’écriture ne prouve pas
l’absence d’opérations internes. Le conteneur de chaque essai est arrêté et
conservé; volumes/config préservés, conteneur legacy intact. GET/HEAD anonymes
`10.8.0.4:8888/:3333` expirent; `guuu.fr` et `api.guuu.fr` retournent 521.
Cycle **BLOCKED**; reprise si les ressources soutenues permettent un hard de
768 MiB à 30 % (au moins 2.56 GiB de `MemAvailable`, marge parent de 768 MiB)
et si les routes sont joignables, sans garantie de service utile. Aucun login,
compte/grant, upload, test objet, accès direct S3 ou traitement média; Peergos a
démarré avec la configuration S3 existante et les effets internes éventuels sur
le bucket ne sont pas vérifiés. BrowserOS **BLOQUÉE/NON EXÉCUTÉE** faute de MCP.
Tests ciblés 72/72, agrégat 6/6, `py_compile`, `git diff --check` et dry-run
PASS; voir [`QA_CYCLE74.md`](QA_CYCLE74.md).

| App | Contrôles et actions présents | API / stockage | État, écarts et preuves |
|---|---|---|---|
| **Media Center** | Accueil, Films, Séries, Musique; recherche; tris; détails; Lire/Plus d'infos; Scanner; choix de dossier; précédent/fermer. La file d’import sélectionne des dossiers MKV/MP4, conserve les chemins relatifs, transfère en série avec au plus un bloc de 1 Mio en vol et un plafond de duty cycle adaptatif par onglet (30 % maximum), signale les doublons, permet pause/arrêt/retrait en attente et demande une vérification manuelle pour les états incertains. Le Cycle 32 divise par deux le duty cycle effectif après >50 ms de retard event-loop, jusqu’à 1 %; il ne récupère que d’un point après 30 s cumulées de sommeil réellement réactif (retard au réveil ≤25 ms), sans dépasser 30 %. Un retard intermédiaire réinitialise la période de récupération. Pause/arrêt préservent la progression après confirmation du bloc; le démarrage échoue si Web Locks ne garantit pas l’exclusion dans le contexte même origine/stockage. Le Cycle 48 persiste uniquement un manifeste de métadonnées versionné dans `sessionStorage` du même onglet (≤1 000 entrées, ≤2 Mio); les octets et handles de fichiers ne sont pas stockés. Après reload, la source doit être resélectionnée exactement et l’empreinte de destination revalidée; aucune récupération réseau ne démarre au chargement. Tout offset non nul ou `lastAttempt` exige un probe Range avant append; fermer l’onglet termine la session de reprise. Voir [`QA_CYCLE48.md`](QA_CYCLE48.md). Les contrôles FUSE comprennent la configuration du chemin racine, son enregistrement local et une copie du chemin final avec sélection manuelle de secours. Les erreurs média distinguent source/codec non pris en charge, réseau et décodage. Sous-titres VTT natifs, reprise et progression sont codés. | `GET /grants/`, `GET /folders?persist=true`, `GET /folder/...`, `GET/PUT /data/catalog.json`, `GET/PUT /data/watch-progress.json`; upload en blocs sur le contrat Peergos `/folder/:grantId/...`; le preview utilise une route mock distincte et désactivée par défaut. Lecture HTML5 depuis le chemin du grant. La racine FUSE est conservée dans `localStorage` sous une clé dédiée, jamais dans l'API. | P3 Cycle48 **43/43** (voir [`QA_CYCLE48.md`](QA_CYCLE48.md)) couvre codes d'erreur, allowlist d'URL same-origin/origine API configurée, absence de sidecar, chemins POSIX/Windows et rejet de traversal/contrôles; P4 et preview vérifient les contrats. Cycle 12 BrowserOS **PASS synthétique** : 100/100 MKV/MP4 dans la vraie UI, un seul transfert actif, 8/8 routes, état mock purgé. Cycle 48 BrowserOS est uniquement un test synthétique de preview statique; il ne constitue pas une validation Peergos réelle. Le runtime/grant inscriptible manque. BrowserOS Cycle 9 **PASS** : après clic Scanner, lecture d'une vidéo synthétique en erreur codec, racine `/mnt/guuu-cycle9` sauvegardée, copie réussie, cas `/mnt/../etc` rejeté et zéro erreur/avertissement console. Le chemin attendu est `/mnt/guuu-cycle9/Preview/synthetic-unsupported-codec.mkv`, mais le champ est resté masqué et le presse-papiers n'a pas été relu. L'état preview a été réinitialisé à zéro fichier. Aucun média réel, montage FUSE ni application desktop VLC/MPV n'est testé. Les saisons sont rendues en groupes titrés plutôt qu'en onglets. Cycle 52 fiabilise `watch-progress.json` : seul un 404 ou un document valide avec `items` objet autorise les écritures. Un GET en échec garde le lecteur disponible, bloque les PUT et affiche un Retry; après un PUT échoué, Retry relit aussi le document distant avant tout nouvel envoi. Les snapshots complets sont sérialisés (une requête en vol et un snapshot pending remplacé par le dernier), et la fusion conserve les entrées distantes et les checkpoints les plus avancés selon l’état `completed` et ses timestamps. Voir [`QA_CYCLE52.md`](QA_CYCLE52.md) pour les tests et limites. Cycle 54 traite toute erreur de lecture de dossier et tout dépassement des plafonds de profondeur/répertoires/éléments comme un scan incomplet : le catalogue actuellement affiché reste intact, aucun catalogue partiel n’est envoyé et le message propose de réessayer. Une bibliothèque vide reste un succès. P3 ciblé 86/86, agrégat P4 155/155 (comptes distincts), contrôles de syntaxe et `git diff --check` PASS; voir [`QA_CYCLE54.md`](QA_CYCLE54.md). BrowserOS PASS sur preview local avec API synthétique : GET racine 200, sous-dossier 503, ancien catalogue visible et zéro PUT. Cycle 55 optimise les parcours sur `files` en pré-calculant les ressources du dossier et les métadonnées par piste, sans changer les objets ni leur ordre. Le test Proxy compte une passe pour N=1 et N=12 films et pour les pistes d’un album. P3 ciblé 87/87; Phase4 agrégée 155/155; node-check scanner/app/tests et diff-check passent. BrowserOS vérifie en lecture seule le même message et la conservation du catalogue lors d’un sous-dossier 503, zéro PUT. Détails dans [`QA_CYCLE55.md`](QA_CYCLE55.md). Cycle 56 ajoute une pagination de 48 cartes pour Films/Séries/Musique/Recherche et une vue paginée « Voir toutes les reprises »; le panneau d’accueil conserve les 12 positions les plus récentes. La recherche et les changements de catégorie reviennent à la page 1, avec compteurs et contrôles accessibles. P3 89/89 et agrégat P4 155/155; assertions ciblées pagination/CSS 2/2 incluses dans P3. Node-check app/tests/scanner et diff-check passent. Détails BrowserOS et limites dans [`QA_CYCLE56.md`](QA_CYCLE56.md). Ces simulations ne valident pas Peergos réel. Cycle 63 place le focus visible sur le titre Détails à l’ouverture puis restaure le titre Bibliothèque, le champ de recherche ou le titre visible Home selon le contexte; les titres restent hors ordre Tab et le champ de recherche garde sa tabulation native. P3 ciblé 6/6, P3 121/121, agrégat P4 155/155; BrowserOS confirme les retours et aucun PUT avec API synthétique. Voir [`QA_CYCLE63.md`](QA_CYCLE63.md); aucune validation Peergos réelle. Cycle 64 donne aux cartes des contrôles frères Détails et Lire avec noms accessibles distincts, sans `role=button` englobant le bouton de lecture. Les deux activations fonctionnent au clic, Enter et Space et ne déclenchent que leur action. P3 ciblé 8/8, Phase 3 129/129, agrégat P4 155/155; BrowserOS avec mock local confirme les deux parcours et zéro PUT au run final. Voir [`QA_CYCLE64.md`](QA_CYCLE64.md); aucune validation Peergos réelle. Les suites automatisées P3/P4 Media Center sont des tests Node à mocks et fixtures synthétiques; elles ne prouvent pas le stockage ou la lecture Peergos réel. Au Cycle 69, BrowserOS Neo a reçu HTTP 521 / Error 521 sur `https://guuu.fr/` à la navigation et après rechargement; la validation réelle est BLOQUÉE. Reprise quand le domaine sert l’application et qu’un grant isolé autorisé est disponible; aucun média n’a été touché. Voir [`QA_CYCLE69.md`](QA_CYCLE69.md). Phase Cast : les éléments HTML5 refusent le Remote Playback natif; le bouton Cast est désactivé et explique que la route de grant Peergos dépend du service worker local. Google Cast, AirPlay et Samsung Smart View restent bloqués tant qu’un receiver approuvé ne possède pas un canal d’accès E2EE distinct. Progression et sous-titres gardent le parcours local. Voir [`QA_CAST.md`](QA_CAST.md); aucune connexion ni validation matériel réelle. |
| **PDF Studio** | Ajouter un PDF, fusionner, exporter, extraire une plage, supprimer/pivoter une page, effacer/insérer une signature dessinée ou saisie; 9 boutons statiques. | `GET /file-picker?extension=pdf`, lecture `/folder/...`, sauvegarde `/save/<nom>`. `pdf-lib` local. | Le manifeste déclare seulement `READ_CHOSEN_FOLDER` (Cycle 71); le code lit la source et exporte par `/save/`. BrowserOS a exercé tous les traitements avec une fixture de deux pages; 4 GET et 7 PUT ont répondu 200, les pages exportées ont été vérifiées avec `pdfinfo`. L'alternative clavier annonce les erreurs de saisie; aucune permission ou écriture Peergos réelle n'a été testée. |
| **Kanban** | Nouveau tableau, exporter, ajouter colonne; contrôles dynamiques renommer/supprimer colonne, ajouter/modifier/supprimer carte; glisser-déposer; dialogue avec statut, Markdown, étiquette, couleur et échéance. Rendu Markdown sûr avec titres, listes imbriquées bornées, texte inline, code et liens filtrés; l'aide est associée au champ via `aria-describedby`. | Tableau privé `GET/PUT /data/boards.json`; ouverture/écriture d'un fichier `.kanban`; export `/save/<nom>.kanban`. Aucun changement API ou schéma : la description reste une chaîne source. | Cycle 13 : BrowserOS a exercé le rendu, la conservation de la source dans l'éditeur et la sauvegarde; le chemin invalide reste sans écriture et en lecture seule. La suite P4 **44/44** couvre également le refus du HTML et des images Markdown, la sécurité des liens, la limite de 5 000 caractères, l'import/export et les gardes d'écriture. Le parcours preview ne valide pas Peergos réel. Détails et captures dans [`QA_CYCLE13.md`](QA_CYCLE13.md). Cycle 65 : le wrapper de carte reste non interactif; l’action Modifier est un bouton nommé, les liens Markdown HTTP/HTTPS/mailto sont indépendants, et le clic sur surface non interactive ouvre encore l’édition. Test ciblé 1/1; agrégat P4 156/156 sur 9 fichiers; node-check et diff-check PASS (comptes distincts). BrowserOS sur preview local/API mémoire : actions Modifier et surface validées, événements liens synthétiques cancelables sans dialogue/navigation, GET=1, PUT=0, autres=0; focus visible avec contraste 5,34:1 sur fond blanc. Voir [`QA_CYCLE65.md`](QA_CYCLE65.md); aucune validation Peergos réelle. |
| **Clip Studio** | L’UI conserve le choix de source, l’intervalle, l’opération et le nom de sortie; le bouton de traitement reste désactivé et le handler échoue fermé. Le CLI manuel `ingest-media.py clip` accepte `cut-mp4`, `remux-mp4`, `audio-mp3`, `audio-aac`; il n’est pas relié à l’UI web. | Picker historique `?extension=mp4,mkv,avi,mov,webm`; sauvegarde `/save/<nom>` du mock; FFmpeg WASM mono-thread reste présent mais non chargé/invoqué. Les opérations CLI utilisent `run_program` et le cgroup vérifié; l’entrée reste intacte, la sortie est explicite et sans écrasement, le format correspond à l’opération et sa taille est bornée. | Les limites WASM historiques ne contrôlent pas le CPU ni la mémoire totale du navigateur. Le CLI attend sans échéance le budget initial et n’a pas de deadline mur pour cette opération; le cgroup limite RAM/swap/CPU jusqu’à un hard cap de 30 % d’un cœur, les sondes mémoire restent périodiques, quota plafonné à 30 % d’un cœur, avec un minimum de 1 % si le budget est positif et freeze/reprise vérifiés à budget nul. La sortie temporaire est nettoyée après fin/erreur/interruption. Le Cycle 34 ne peut pas relier l’UI à un service natif sûr : le service, le protocole de session/grant, le streaming, le quota disque, la file bornée et l’annulation par job n’existent pas. `tools/preview_api.py` est un mock et ne doit pas être utilisé pour convertir des médias. L’UI reste désactivée. |
| **Agenda** | Navigation globale; création, modification et suppression d'événements; couleurs accessibles; récurrences; import/export ICS; chargement facultatif du catalogue média partagé. | Événements privés dans `/data/calendar.json`, sélecteur ICS `/file-picker?extension=ics`, lecture `/file/...`, export `/save/calendar.ics`. Sur action explicite, le catalogue partagé est lu avec le grant choisi (`GET /folders?persist=true`, puis `GET /folder/<grant>/<chemin>/catalog.json`) et la permission existante `READ_CHOSEN_FOLDER`; aucun appel d'écriture n'est effectué pour ce parcours. | Cycle 19 : les sorties média restent une source séparée et en lecture seule, sans persistance dans `calendar.json` ni inclusion à l'export ICS. Les films avec `releaseDate` créent un anniversaire annuel; les épisodes avec `airDate` une occurrence unique; les dates d'un type absent/ambigu restent uniques. Lecture bornée à 5 Mio et 10 000 items; titres traités en texte sûr. Tests de fonctionnalité Cycle 19 : **23/23**; à cette date, suites intégrées P4 **53/53**, P3 **32/32**, P5 **33/33**. Pour les derniers comptes connus de chaque suite, voir « Dernières preuves automatisées intégrées » ci-dessus. BrowserOS Cycle 19 **BLOQUÉ pour l'interface Agenda** : `https://guuu.fr/` répond **200** avec l'écran de connexion Peergos; `https://guuu.fr/apps/calendar-view/` répond **404** avant l'app/session. Aucun formulaire n'a été touché. Le service racine répond, mais l'UI Agenda n'a pas été validée.
| **Podcaster** | Choisir dossier, Scanner, −15 s, +30 s, vitesse 1×–2×, minuterie 15/30/45/60 min, ajouter un signet annoté; chapitres avec saut direct au temps choisi. | `/grants/`, `/folders?persist=true`, `/data/audiobooks-state.json`, lecture du média via grant; chapitres chargés depuis le `metadata.json` voisin. | Cycle 20 : `ingest-media.py stage --category audiobooks --extract-chapters` extrait explicitement les chapitres intégrés des M4B via `ffprobe` sous les plafonds existants, sans réencodage ni modification du fichier source; ils sont écrits dans le sidecar `metadata.json`. L’interface valide et affiche au plus 100 chapitres avec titres rendus en texte sûr et positions vérifiées avant seek. Un M4B sans chapitre garde la lecture normale. Les fichiers déjà stockés qui ne passent pas par ce staging nécessitent toujours un sidecar manuel. Cycle 50 sérialise les PUT complets de progression : une seule requête en vol et un seul snapshot en attente, remplacé par le plus récent (voir [`QA_CYCLE50.md`](QA_CYCLE50.md)). Cycle 51 bloque tout PUT tant que le chargement distant n’a pas réussi; seul un 404 ou un document valide avec `items` objet permet la sauvegarde. Réseau, HTTP autre que 404, JSON illisible ou structure incorrecte gardent la lecture disponible, affichent un avertissement et requièrent un Retry réussi. Le retry fusionne avant d’autoriser l’écriture et préserve la progression distante plus avancée, ou marque terminée à 0 une piste finie hors ligne. Tests Phase 4 ciblés Podcaster 10/10 et agrégat 155/155 sur 9 fichiers, dont `phase4.test.cjs` 56/56; les sous-comptes ne s’ajoutent pas. BrowserOS a vérifié l’état d’erreur et le Retry avec API synthétique; aucun média n’a été sélectionné et aucun Peergos réel n’a été utilisé. Voir [`QA_CYCLE51.md`](QA_CYCLE51.md). |
| **Comic Reader** | Ouvrir archive, page précédente/suivante, enregistrer progression; modes page simple, double-page et défilement continu; sens LTR/RTL. | Picker `?extension=cbz%2Czip`, JSZip local, `/data/comics-progress.json`. | Cycle 23 : en mode vertical, les 2 000 slots restent légers dans le DOM; `IntersectionObserver` observe le conteneur avec marge verticale de 120 px. Le gestionnaire conserve au plus 2 décompressions simultanées et 3 ressources d’image; il révoque les URL hors fenêtre, au changement de mode/archive et à `pagehide`. Cycle 24 ajoute des plafonds de **48 Mio encodés par image** et **16 000 000 pixels par image**, avec validation du format réel et des dimensions depuis un en-tête borné avant la création d'URL ou l'affectation de `img.src`; formats et extensions incohérents, dimensions invalides, formats inconnus ou dépassements sont refusés avec une erreur visible. La taille réellement émise par le lecteur d'archive est bornée; `uncompressedSize` du répertoire central n'est pas la seule protection. L’index du scroll ne mesure que les candidats observés. Si `IntersectionObserver` manque, le lecteur bascule en Page simple avec un message; aucun chargement massif n'est lancé. Les limites d’archive restent 150 Mio compressés, 500 Mio décompressés estimés et 2 000 planches. Avant le Cycle 97, seul HTTP 404 représentait un fichier absent; erreur réseau/HTTP/JSON/structure bloquait le PUT. Le Cycle 97 borne le store privé et le picker à 1 Mio chacun, avec lecture UTF‑8 stricte, profondeur 16/4, 150 000 tokens, 10 000 entrées, chemins ≤2 048 unités UTF‑16 et pages 0–1 999. Les chemins dangereux et toute réponse invalide sont rejetés; la progression existante reste protégée et un PUT supérieur à 1 Mio est refusé sans troncature. L’application capture chemin/page avant attente et sérialise les fusions lecture-écriture pour préserver les autres archives. Le Cycle 25 gère aussi l'échec du décodeur navigateur : en page simple/double, retire l'image corrompue, révoque son URL et annonce le numéro de planche; en vertical, libère la ressource et la place résidente, puis garde le slot en échec jusqu'à sa sortie de la fenêtre pour éviter une reprise en boucle. Les tests restent synthétiques. Voir [`QA_CYCLE24.md`](QA_CYCLE24.md), [`QA_CYCLE25.md`](QA_CYCLE25.md) et [`QA_CYCLE97.md`](QA_CYCLE97.md). BrowserOS n’a pas revisité `https://guuu.fr/` après HTTP 521; le parcours Comic Reader authentifié, la lecture Peergos réelle, une grande archive, CSP runtime et la persistance réelle restent non exécutés. |
| **Comic Reader — Cycle 80** | Le lecteur affiche le profil et ses plafonds; quand le profil mémoire n’autorise qu’une planche résidente, le mode Double-page revient à Page simple et en explique la raison dans le statut accessible. | Le picker Peergos et la progression privée restent inchangés; le corps de l’archive est désormais lu par `Response.body` avec un comptage réel et un cancel au dépassement, puis assemblé pour JSZip. | Les caps archive/pages/images et la fenêtre résidente dépendent de `deviceMemory` seul; inconnu/absent reste prudent. `hardwareConcurrency` n’autorise deux décompressions que pour le profil mémoire `capable` avec au moins six processeurs annoncés. Aucun sniffing UA. Le body absent échoue sans `arrayBuffer()` illimité. JSZip conserve le buffer compressé tant que le livre est ouvert; le pic d’assemblage 2× ne représente pas la mémoire totale ni un quota OS. Tests Comic Reader ciblés **35/35**; Phase 4 **181/181**; `tools/run_validation.py` **6/6 suites PASS** (P3 135, calendrier 23, P4 181, Preview 61, Phase 5 sûre 27, audit 8; comptes de suites distincts et le ciblé est compris dans P4). `node --check` et diff-check passent. BrowserOS **BLOQUÉE/NON EXÉCUTÉE** : MCP absent de la session QA et aucune preview disponible. Voir [`QA_CYCLE80.md`](QA_CYCLE80.md); picker/API Peergos, appareils réels et coût heap/OS ne sont pas validés. |
| **Wiki** | Ouvrir dossier, autoriser écriture, nouvelle note, enregistrer, actualiser, enregistrer sous; recherche, sélection et navigation paginée des notes. | `/grants/`, `/folders...`, lecture de notes, `PUT` dans le dossier autorisé, `/save/<nom>.md`. | Cycle 21 : sous-ensemble Markdown sûr, URL HTTP(S) validées, HTML brut et syntaxe image laissés inertes. Cycle 81 : aperçu limité à 100 000 caractères, 2 000 lignes et 1 200 nœuds DOM, analyse incrémentale et avis de troncature accessible; texte complet conservé à l’édition/sauvegarde. Cycle 82 : 50 notes visibles maximum, recherche globale, compte filtré/total accessible, précédent/suivant et état courant indépendants de la pagination. Cycle 83 : lecture progressive UTF‑8 stricte à 1/2/4/8 Mio selon indice RAM approximatif (1 Mio par défaut, hard cap 8 Mio), annulation au dépassement ou aux octets invalides et refus avant les deux writes; le signal n’indique pas la mémoire libre. Wiki 20/20; Phase 4 196/196 sur 12 fichiers, zéro échec/skip; voir [`QA_CYCLE83.md`](QA_CYCLE83.md). Cycle 84 : budgets JSON par réponse/scan de 256 Kio et 1/2/4/8 Mio; les tests ciblés passent 30/30, Phase 4 206/206 et `tools/run_validation.py` 6/6 PASS; [`QA_CYCLE84.md`](QA_CYCLE84.md) détaille les annulations et la préservation atomique de l’état. BrowserOS BLOQUÉE/NON EXÉCUTÉE après HTTP 521 sur guuu.fr, aucun nouvel essai. Routes Peergos réelles non validées.

Cycle 86 : scans de dossier et actualisation sérialisés par instance de page; trois actions désactivées pendant le travail, statut live et `aria-busy`, déverrouillage garanti après réussite, annulation ou erreur. Les actions ne lancent plus des scans concurrents dans la même page; les onglets indépendants ne partagent pas ce verrou. Wiki 36/36; `tools/run_validation.py` 6/6 PASS; voir [`QA_CYCLE86.md`](QA_CYCLE86.md). BrowserOS MCP prêt, mais revue de page bloquée/non exécutée après l’HTTP 521 antérieur sur `guuu.fr`; aucun nouvel essai. Aucun service Peergos réel testé.

Cycle 87 : latest-open-wins pour la lecture de notes; une lecture obsolète est annulée au mieux et son identifiant/version la rend inoffensive même si l’abort est ignoré. Une édition pendant la lecture invalide le chargement. PUT/POST sauvegardent un snapshot, bloquent les doubles envois et ne marquent propre que le même document inchangé; l’éditeur reste modifiable et les modifications ultérieures restent dirty. Wiki 41/41; Phase 4 217/217 sur 12 fichiers; `tools/run_validation.py` 6/6 PASS; `node --check` et `git diff --check` PASS; voir [`QA_CYCLE87.md`](QA_CYCLE87.md). BrowserOS BLOQUÉE/NON EXÉCUTÉE après HTTP 521, sans nouvel accès à `guuu.fr`. Tests synthétiques uniquement, aucune session Peergos réelle.

Cycle 88 : le single-flight global maintient un PUT à la fois par page. Si la note B est ouverte pendant l’enregistrement de A, son bouton Enregistrer reste désactivé avec une annonce accessible expliquant l’attente; le bouton de B ne porte pas le aria-busy de A. Après succès ou erreur de A, B retrouve son état propre ou dirty et reste intacte. Wiki 43/43; Phase 4 219/219; `tools/run_validation.py` 6/6 PASS; `node --check` et `git diff --check` PASS. BrowserOS revue BLOQUÉE/NON EXÉCUTÉE: MCP prêt, mais aucun onglet guuu.fr déjà ouvert et aucun rechargement après HTTP 521. Aucun backend, DB, Peergos réel, grant, S3, secret ou média touché; voir [`QA_CYCLE88.md`](QA_CYCLE88.md).

## Métadonnées de musique multi-piste — Cycle 26

Le staging local `stage --category music` accepte des pistes successives d'un même album sans remplacer leurs fichiers ni le sidecar existant. Le `metadata.json` d'album conserve `audioFile` pour la première piste et ajoute un tableau `tracks` borné à 1 000 entrées. Chaque entrée identifie un fichier par son nom et peut fournir le titre, le numéro de piste et le numéro de disque. Le scanner réutilise le titre par piste; les fichiers audio sans entrée de piste retombent sur le nom du fichier. Les sidecars à piste unique restent lisibles. Un JSON invalide, un type de sidecar ou un album incompatible, et un fichier déjà référencé entraînent un refus sans écraser les données existantes. Voir [`INGESTING_MEDIA.md`](INGESTING_MEDIA.md), [`ingest-metadata.schema.json`](ingest-metadata.schema.json) et [`QA_CYCLE26.md`](QA_CYCLE26.md).

Ces changements améliorent la préparation locale et les contrats automatisés. Ils ne valident pas la sélection de dossier, la lecture ou la synchronisation d'une bibliothèque Peergos authentifiée; la page actuellement visible sur `guuu.fr` reste l'écran de connexion.

## Backlog priorisé

Scores estimés selon `S = (I × A) / E`; toutes les idées restent alignées (A ≥ 5). L’aperçu Wiki du Cycle 21 et le plafonnement des ressources/la sauvegarde fail-closed du Comic Reader du Cycle 23 sont retirés du backlog après validation automatisée. La revue applicative dans une session Peergos reste à faire : la racine dessert le service, mais l'accès aux apps exige une route publiée et une session authentifiée. La validation du stockage réel, de l'upload et du streaming MKV/musique demeure également en attente d'un grant utilisable.

L'extraction AAC en M4A, priorité 31,5, est livrée et validée dans [`QA_CYCLE10.md`](QA_CYCLE10.md). La validation finale des médias reste ouverte : aucune piste du dossier `Legelungo` ni le MKV du workspace n'a encore été testée.

## Critères d'acceptation avant le test média final

1. Chaque contrôle statique et dynamique est associé à un résultat observable; les états désactivés sont expliqués par leur précondition.
2. Les suites couvrent les interactions locales et des API Peergos simulées. BrowserOS vérifie une app via sa route de prévisualisation publiée ou dans une session de test déjà authentifiée sur `guuu.fr`; le résultat historique mock 8/8 ne prouve pas l'accessibilité actuelle des apps Peergos.
3. Après achèvement des cycles d'intégration, le MKV du workspace sera téléversé au stockage Peergos puis lu en streaming depuis l'objet stocké, jamais depuis la copie locale; des pistes de `/home/gamo/ecotonomica/workspace/Legelungo` seront également testées. Ces deux critères restent **PENDING** et les fichiers n'ont pas été lus ni utilisés pendant le Cycle 10.
4. Les tests avec mocks ne sont pas présentés comme une validation sur une vraie instance Peergos. La préparation de production reste bloquée sans image Peergos/Caddy vérifiée, paramètres S3, domaine et compte de test.
