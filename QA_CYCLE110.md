# QA Cycle 110 — routes de production et S3

Date : 14 décembre 2026. Vérifications exécutées après la relance du VPN
signalée par l’utilisateur.

## BrowserOS Neo

BrowserOS était disponible. Le contrôle a réutilisé l’onglet déjà ouvert pour
les deux domaines.

| Parcours | Résultat |
| --- | --- |
| GET frais `https://guuu.fr/` avec cache-busting | **HTTP 521** — page d’erreur Reverse Proxy/Host |
| GET `https://api.guuu.fr/` | **HTTP 521** — page d’erreur Reverse Proxy/Host |
| Apex antérieurement affiché dans l’onglet | Document observé à 200, mais servi sans octets transférés; ses 2 feuilles CSS et 16 scripts, dont `peergos.js`, ont tous le statut navigateur **521** |

La capture apex était blanche, sans texte visible. Aucun global JavaScript
Peergos n’était initialisé. La console ne signalait pas d’erreur; comme les
fichiers applicatifs échouaient avant exécution, cela ne valide pas le code
client.

## Instance Peergos

Le conteneur de production demeure actif. Podman publie `10.8.0.4:8888` et
`10.8.0.4:3333` vers le même listener Peergos `:8000/tcp`, conformément au
mapping demandé; le service cgroup est actif sans redémarrage. `ss` voyait les
listeners locaux, mais les quatre sondes curl depuis l’environnement de
validation (racine et script JS sur chaque port) ont expiré sans réponse HTTP.
Le namespace du conteneur possède un listener `:8000`; le journal Peergos indique
le démarrage du serveur et la mise en cache des ressources web.

Un journal Peergos a enregistré `Subdomain access blocked` pour l’hôte amont
`10.8.0.4:3333`, absent de l’allowlist qui contient `guuu.fr`. Le proxy doit
transmettre l’hôte public reçu (`guuu.fr` ou `api.guuu.fr`) au lieu de le
remplacer par le nom d’hôte/port cible. La vérification de l’interface Peergos
accepte les sous-domaines du domaine configuré dans la version épinglée, mais
ce constat ne prouve pas l’accès aux routes API sur un autre sous-domaine.
Référence : [`UserService.java` épinglé](https://github.com/Peergos/Peergos/blob/9de7934d65a9cd6460468ce1cafae87808128667/src/peergos/server/UserService.java)
et [`SubdomainHandler.java` épinglé](https://github.com/Peergos/Peergos/blob/9de7934d65a9cd6460468ce1cafae87808128667/src/peergos/server/net/SubdomainHandler.java).

Le snapshot de ressources montrait environ 258 Mio utilisés sur 521 Mio et
193 % CPU; `memory.events` ne signalait aucun OOM. Ces mesures n’établissent pas
la cause du 521. Des timeouts de synchronisation PKI apparaissent dans le
journal, sans preuve qu’ils expliquent l’échec HTTP.

## Round-trip S3

Avec les paramètres S3 locaux protégés, sans afficher ni recopier les secrets :

- l’état du bucket a été vérifié avant écriture : versioning non activé, aucune
  rétention par défaut;
- un petit payload synthétique a été écrit sous une clé unique, relu et comparé
  par SHA‑256;
- la suppression a réussi et un HEAD final a confirmé l’absence de l’objet.

Résultat : **PUT/GET/DELETE PASS**, aucune donnée de test ne reste dans le
bucket. Cela valide les autorisations directes de l’identité S3 configurée,
mais pas encore le parcours authentifié d’écriture/lecture de fichier à travers
Peergos. Aucun compte, grant, média ou fichier utilisateur n’a été touché.

## Verdict

Le round-trip S3 direct est réussi. La qualification navigateur et le test
end-to-end restent bloqués : les deux domaines frais retournent 521, et la
requête reçue avec l’hôte amont `10.8.0.4:3333` est refusée par Peergos. Le
symptôme d’écran blanc s’explique par l’échec de chargement des ressources
client; les observations ne prouvent pas une boucle infinie dans le JavaScript.
Reprendre quand les deux domaines et leurs ressources répondent fraîchement
200 et que l’hôte public est conservé jusqu’à Peergos. Ensuite tester les
parcours API et fichiers avec un compte/grant de test, sans média utilisateur.
