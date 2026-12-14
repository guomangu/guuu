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
end-to-end restent bloqués : les deux domaines frais retournent 521. Le
symptôme d’écran blanc s’explique par l’échec de chargement des ressources
client; les observations ne prouvent pas une boucle infinie dans le JavaScript.

## Complément — sondes directes depuis le VPS

Résultats rapportés par l’utilisateur après l’override `Host` vers `guuu.fr` :
les deux commandes HTTP vers `10.8.0.4:8888` et `:3333` se connectent, envoient
entièrement `GET /` avec `Host: guuu.fr`, puis expirent après 10 s avec zéro
octet HTTP reçu. Cela confirme le handshake TCP depuis le VPS et teste le
protocole HTTP sur ce trajet direct. Cela ne prouve pas que le forwarder a
remis la requête à Peergos ni ne distingue un blocage applicatif d’une perte
de la réponse sur le trajet retour.

Le journal antérieur du 14 décembre contient un seul rejet de
`Host: 10.8.0.4:3333`, antérieur à l’override annoncé. Aucun nouveau rejet
d’hôte n’apparaît dans le relevé actuel, mais les réponses 521 ne permettent
pas de confirmer que les nouveaux GET atteignent le serveur.

Ces résultats sont compatibles avec un black hole PMTU si des segments de
réponse sont retransmis et les messages ICMP Packet Too Big/Fragmentation
Needed manquent; ils sont aussi compatibles avec un forwarder bloqué ou
Peergos qui n’émet pas de réponse ([RFC 2923](https://www.rfc-editor.org/rfc/rfc2923)).
Le MTU n’est pas confirmé sans sondes depuis le runner et capture simultanée
aux deux extrémités. Le runner publie ses ports
sur `10.8.0.4`, pas sur `127.0.0.1`; les sondes locales doivent utiliser cette
adresse ou tester `:8000` dans le namespace du conteneur. Le runtime observé
utilise Podman; ne pas supposer que le réseau Docker est celui du service.

Reprendre quand les deux domaines et leurs ressources répondent fraîchement
200. Pour localiser le délai, tester ensuite la publication du runner puis le
listener `:8000` depuis le conteneur, et capturer un GET pendant son émission
aux deux extrémités du VPN. L’upload et le streaming avec un compte/grant de
test resteront à valider ensuite, sans média utilisateur.

## Complément — diagnostic exécuté sur le runner

Le runner de cette session est `ultraguu`; l’adresse `10.8.0.4` est portée par
l’interface VPN `samyetscooby`. `podman ps` confirme que les deux ports publics
sont publiés par `pasta` vers le même conteneur Peergos et son port `8000`.
Depuis le VPS, le handshake TCP et l’envoi de GET rapportés par l’utilisateur
ne signifient donc pas que Peergos a accepté la connexion : le handshake
externe est terminé au niveau du port publié.

Sonde dans le namespace réseau exact du conteneur :

- le listener Peergos `*:8000` affichait `Recv-Q 501 / Send-Q 500`, soit une
  file d’acceptation saturée;
- 188 connexions établies sur `:8000` provenaient de `10.8.0.1`; chacune
  avait 1509 octets en attente de lecture et `Send-Q 0`;
- un `curl` vers `127.0.0.1:8000` dans ce namespace expirait au handshake TCP.

Cela localise la panne actuelle dans l’acceptation/le traitement HTTP interne
à Peergos, avant toute réponse HTTP. L’hypothèse MTU ne rend pas compte de cette
file pleine et n’est pas le prochain axe d’investigation; une perte PMTU sur
d’autres échanges n’est toutefois pas mesurée ici.

Ressources observées au même moment : le cgroup est limité à 2 CPU et le
conteneur utilisait environ 198 % CPU. Le processus Peergos utilisait ~76,5 %
et `ThumbnailerWorker` ~116 % après 7 h 15 de fonctionnement. La mémoire était
à ~263/521 Mio, sans OOM. Une pause contrôlée de 5 s du worker n’a pas vidé la
file d’acceptation; il a été repris aussitôt et aucune donnée n’a été modifiée.
Ce test ne prouve donc pas que le worker est l’unique cause. Les logs gardent
des timeouts `MirrorCoreNode`/PKI, sans lien causal établi avec le listener.

Limites de l’inspection : l’image ne contient pas `jcmd`/`jstack`; le `SIGQUIT`
envoyé au JVM n’a pas produit de dump dans `podman logs`. Le thread ou executor
qui bloque les requêtes reste à identifier. Les sondes locales depuis l’hôte
vers sa propre adresse VPN `10.8.0.4` expirent au handshake et ne reproduisent
pas le chemin VPS; la sonde loopback dans le namespace, elle, montre le backlog
plein. Aucun changement de configuration Zoraxy, aucun redémarrage Peergos et
aucune écriture S3 n’ont été effectués pendant ce diagnostic.

Le jalon reste **IN_PROGRESS** : il faut rétablir l’acceptation HTTP, obtenir
des réponses 200 fraîches sur les domaines et ressources, puis refaire le
parcours S3 via Peergos et les validations de stockage/lecture synthétiques.

## Complément — relance contrôlée et nouvelles sondes

Le montage persistant `peergos-data` reste lié à `/opt/peergos/data`. La
commande `podman restart --time 20` n’a pas arrêté l’ancien processus sous
SIGTERM dans le délai et Podman a forcé l’arrêt. Le démarrage initié par
`restart` s’est terminé en exit 143 après 13 s; un `podman start` explicite a
ensuite laissé le conteneur actif. La cause de l’exit 143 du premier démarrage
n’est pas identifiée. Aucun OOM n’a été signalé.

Après le démarrage manuel, le listener `:8000` a réapparu avec une file
d’acceptation basse (`Recv-Q 0–3 / Send-Q 500`), mais un GET `/` en HTTP depuis
le namespace du conteneur se connectait puis expirait après 10 s avec zéro
octet HTTP, même avec `Host: guuu.fr`. Les valeurs `Host: 127.0.0.1:8000` et
`Host: 10.8.0.4:3333` ont également expiré après 5 s. Une mesure dans ce
namespace a montré 12 connexions établies dont chacune gardait 1509 octets de
requête non lus (`Send-Q 0`). Le listener ne répond donc toujours pas lorsque
la file d’acceptation n’est plus saturée; le blocage est dans le traitement
interne des requêtes ou dans l’exécution JVM, et non dans la seule accumulation
de la file.

Depuis le runner, les handshakes TLS vers `guuu.fr` et `api.guuu.fr` réussissent
avec certificats valides, mais les GET HTTPS n’obtiennent aucun statut HTTP
après 12 s. Après ce redémarrage, un log Peergos a encore rejeté une requête
avec `Host: 10.8.0.4:3333`. Cela prouve qu’au moins un flux reçu par Peergos
transmet toujours l’hôte cible; l’override `guuu.fr` rapporté par l’utilisateur
n’a pas été observé pour ce flux. Cette anomalie Host reste secondaire au GET
local `Host: guuu.fr`, qui expire lui aussi.

La pause de 5 s du `ThumbnailerWorker` n’a pas modifié la file; elle n’établit
pas qu’il soit la cause du blocage. Le conteneur est actif, environ 258 Mio / 521
Mio et 160 % CPU au dernier relevé, sans OOM. Aucun dump JVM exploitable n’est
disponible dans cette image. Aucun objet S3 ou fichier utilisateur n’a été
touché. Production reste bloquée tant que `:8000` ne rend pas un statut HTTP.
