# ADR Cycle 35 — Jobs média persistants et frontière Peergos

- **Statut :** accepté; service UI média bloqué.
- **Contexte :** les limites du CLI natif et de l’upload navigateur bornent
  certaines tâches ou certains fichiers, mais aucun registre HTTP de jobs,
  quota de disque temporaire agrégé, durée de rétention ou owner de résultat
  n’est défini. L’UI Clip Studio ne peut pas exécuter le CLI de l’hôte.
- **Question d’identité :** le client fait un `fetch` same-origin vers
  `/peergos-api/v0/grants/`, mais la route est interceptée par le Service
  Worker. Sa réponse `grantId/write/...` est un identifiant/chemin, pas un
  credential signé. Aucun contrat ne documente la forme d’un cookie/session,
  sa transmission à un service ajouté, son introspection serveur ni la
  validation du propriétaire et du droit d’écriture du grant. Un path matcher
  Caddy route une requête; il ne prouve ni session ni droit. Un accès interne
  direct à la route ne garantit pas l’interception Service Worker. CORS,
  `Origin` et CSRF ne fournissent pas cette identité.
- **Décision :** ne pas créer d’endpoint ni de stockage persistant; ne pas
  ajouter de configuration pour un service inexistant. Clip Studio reste
  fail-closed. Un quota global peut protéger la machine, mais sans principal
  vérifié il ne permet ni quotas par utilisateur, ni vérification du
  propriétaire d’un job/résultat, ni mapping sûr du résultat vers un grant.
- **Conditions de reprise :** apporter une preuve officielle et testable d’une
  session Peergos vérifiable côté serveur et du contrôle d’autorisation des
  grants. Ensuite spécifier et tester l’isolation par propriétaire, queue
  bornée (une tâche active, refus `busy` au plein), quotas RAM/CPU et disque par
  job et agrégés, streaming avec contre-pression, TTL/nettoyage après erreur,
  annulation ou redémarrage, résultat owner-only et écriture autorisée via
  Peergos. Aucun credential réutilisable ne doit être stocké dans les jobs.
- **Conséquences :** aucune modification Compose/Caddy/Peergos ni changement de
  limites de serveur. L’usage actuel reste le CLI local sous cgroup; le
  téléverseur Peergos intégré dans le navigateur reste hors de son contrôle.
