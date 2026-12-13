# QA Cycle 73 — Découverte passive des téléviseurs UHD

## Portée et autorisation

Ce cycle autorise uniquement une découverte passive et en lecture seule des
deux téléviseurs UHD sur l’interface LAN active. La sonde est limitée au
multicast mDNS/DNS-SD des services connus de réception, un service à la fois,
avec un délai maximal de 10 secondes par service.

Il s’agit d’un addendum ponctuel à la restriction historique contre toute
découverte d’appareil dans `CAST_ARCHITECTURE.md`. Il n’autorise pas une
découverte générale et ne modifie pas cette architecture ni l’interface.

Services ciblés : `_googlecast._tcp.local`, `_airplay._tcp.local` et
`_raop._tcp.local` (AirPlay audio, si annoncé). Aucune découverte générale
de tous les types DNS-SD n’est effectuée.

Interdits dans ce cycle : balayage de CIDR, d’adresses ou de ports; trafic
unicast vers un téléviseur; SSDP/UPnP; Bluetooth/BLE; appel d’API de contrôle;
association ou ouverture de session; lancement d’application; requête de
lecture média; transmission ou cast de contenu. Aucun téléviseur n’est piloté.
Le protocole de réception et les annonces TXT sont traités comme données non
fiables : seul le type de service et un champ modèle explicitement identifié
sont conservés. Les adresses, noms d’instance ou d’hôte, MAC, numéros de série,
TXT bruts et autres identifiants privés ne sont ni sauvegardés ni consignés.

## Méthode et sources

- [RFC 6762 — Multicast DNS](https://www.rfc-editor.org/rfc/rfc6762/) décrit
  mDNS comme résolution DNS sur le lien local sans serveur DNS unicast
  classique. La sonde reste limitée à ces requêtes multicast ciblées.
- [Google Cast — Discovery Troubleshooting](https://developers.google.com/cast/docs/discovery)
  nomme `_googlecast._tcp.local` et indique que l’enregistrement peut contenir
  le nom et le modèle du récepteur. Seul le modèle est pertinent ici; les noms
  et données d’identification ne sont pas conservés.
- [Samsung Smart View SDK](https://developer.samsung.com/smarttv/develop/extension-libraries/smart-view-sdk/introduction.html)
  décrit séparément les étapes Discover, Launch et Communicate. La [FAQ
  officielle Samsung](https://developer.samsung.com/smarttv/develop/faq/extension-libraries.html)
  mentionne une voie de découverte qui peut vérifier les hôtes séquentiellement
  de 1 à 255 sur une interface. Cette voie et le SDK Smart View sont exclus de
  ce cycle; aucune adresse d’hôte n’est sondée.

Les résultats d’une annonce mDNS attestent seulement qu’un service a été
annoncé sur le lien observé. Un service Cast/AirPlay et un champ modèle peuvent
permettre d’inférer une compatibilité théorique. Ils ne prouvent ni
l’association, ni l’ouverture d’une session, ni la prise en charge d’un codec,
ni la lecture ou le cast réel; tous ces essais restent non testés et interdits
par l’autorisation actuelle.

## Résultats

**Découverte exécutée, aucune annonce observée.** Le worker a lancé une sonde
one-shot avec `python3 -B -`. Elle a émis exactement trois requêtes PTR
DNS-SD `QM` vers le multicast `224.0.0.251:5353`, une par type de service,
TTL 255 et délai maximal de 5 secondes par type. La socket multicast était
liée avec `IP_MULTICAST_IF` à l’unique interface physique active identifiée
localement; aucune sortie brute de route ou d’interface n’est conservée.

| Type demandé | Réponses PTR observées | Réponse TXT/modèle | Compatibilité inférée |
|---|---:|---|---|
| `_googlecast._tcp.local` | 0 | Non disponible | Aucune inférence |
| `_airplay._tcp.local` | 0 | Non disponible | Aucune inférence |
| `_raop._tcp.local` | 0 | Non disponible | Aucune inférence |

Bilan : **3 requêtes multicast envoyées, 0 enregistrement reçu** dans les
fenêtres prévues. Sans réponse PTR, aucun nom d’instance ni enregistrement TXT
n’a été résolu. Aucun alias appareil A/B, modèle ou service n’a donc été
observé. Ce résultat n’est pas une preuve d’absence des téléviseurs ni de leurs
services; l’attribution physique reste non concluante. Le cycle n’a pas
diagnostiqué si un réglage réseau ou récepteur filtre le multicast.

La route générale consultée avant la sonde pointait une interface différente;
conformément à l’autorisation ponctuelle, la sonde mDNS a sélectionné
explicitement l’interface physique unique via `IP_MULTICAST_IF`. Les paquets
émis sont restés des PTR multicast; aucun échange unicast ou scan n’a suivi.

## Limites de sécurité et reprise Cast

Aucune association, session, commande, lancement d’application, requête de
média ou transmission n’a lieu dans cette validation. Pour un futur jalon Cast,
la découverte passive en lecture seule des deux téléviseurs UHD est autorisée;
le pairing, l’ouverture d’une session, les commandes, le lancement d’app, les
requêtes média et la transmission/cast restent interdits. Cette autorisation
n’autorise pas un balayage réseau général. Aucune décision d’architecture Cast
et aucune modification UI ne sont prises ici.

Aucune lecture Peergos, requête S3, clé, grant, fichier média ou secret n’est
utilisé. BrowserOS et les essais de lecture réelle sont hors périmètre.
