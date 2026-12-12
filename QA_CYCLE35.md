# QA Cycle 35 — Audit de stockage et d’identité des jobs

## Résultat

**BLOCKED** pour toute API média ou réactivation de Clip Studio. L’identité
Peergos/grant ne peut pas être vérifiée par un service qui n’existe pas et dont
aucun contrat de session ou d’introspection serveur n’est documenté. Voir
[`ADR_CYCLE35.md`](ADR_CYCLE35.md).

## Configuration et stockage

L’audit de configuration a consulté `.env.example` uniquement. Il configure le
conteneur Peergos (CPU/RAM/swap), le processus FFmpeg local (un thread, quota
CPU adaptatif plafonné à 30 %, limite mémoire et réserve hôte, caps par fichier)
et les limites publiques du navigateur (blocs de 1 Mio, duty cycle maximum
30 %, compte et volume d’upload). Il ne fournit pas de service de jobs, base
d’état, chemin temporaire, quota disque par job/global, réserve disque, TTL ou
capacité de queue serveur. Les caps par fichier et cgroups ne bornent pas le
stockage agrégé; les limites Peergos ne se propagent pas à un service absent.
Le verrou du CLI n’est pas une queue, un owner de job ou une annulation HTTP.

Les clients font un `fetch` same-origin vers `/peergos-api/v0/grants/`, mais
la route est interceptée par le Service Worker et retourne un
`grantId/write/...`, pas un credential signé. Aucun format de cookie/session,
contrat de transmission à un service, introspection serveur, ni vérification du
propriétaire et du droit d’écriture du grant n’est documenté. Caddy route le
domaine vers Peergos seulement : un path matcher n’identifie pas la session.
Un appel interne direct ne garantit pas la même interception du Service
Worker. `Origin`, CORS et CSRF ne constituent pas une preuve d’identité ou de
permission. Sans principal vérifié, une queue et un quota global seraient
possibles, mais pas des quotas par utilisateur, le contrôle d’accès aux
résultats ou leur mapping au grant de leur propriétaire.

## Contrat minimal et limites

Reprise uniquement après preuve officielle de session côté serveur et de
validation du grant. Le contrat devra lier chaque job à un principal validé,
revérifier l’owner sur chaque état/annulation/résultat, limiter à une conversion
active avec queue bornée et rejet `busy`, streamer entrée/sortie sous
contre-pression, imposer des quotas RAM/CPU/disque par job et globaux, réserver
l’espace disque, expirer/nettoyer les jobs après fin/erreur/annulation/
redémarrage, annuler de façon idempotente et ne livrer le résultat qu’au même
owner. Peergos doit valider l’écriture vers le grant; une simple chaîne
`grantId` ne suffit pas. Aucun endpoint, paramètre ou changement de limites
Peergos n’a été inventé.

Ce worker a modifié uniquement la documentation assignée. `.env.example` a
servi de seule source de configuration; ce worker n’a pas ouvert `.env`. Aucun
service, réseau, média, secret ou cgroup réel n’a été utilisé. Aucun test
runtime n’a été lancé; seule la cohérence documentaire et `git diff --check`
sont contrôlées avant le commit.
