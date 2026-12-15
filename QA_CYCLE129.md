# Cycle 129 — Métadonnées du Media Center

## Fonctionnement

Le scanner lit au plus 64 Kio au début de chaque fichier audio pour les tags
ID3v2.3/2.4 et les commentaires Vorbis de FLAC. La lecture reste soumise au
budget global de métadonnées du scan, avec un plafond de 32 Mio. Les formats
ou tags incomplets et non pris en charge utilisent les informations disponibles
dans le nom de fichier. Pour les vidéos, le nom fournit le titre et, lorsque
présente, l’année. Les champs renseignés dans le fichier sidecar
`metadata.json` restent prioritaires lorsqu’ils correspondent au type de média.
Un sidecar musical ne renomme pas les vidéos du même dossier.

La recherche TMDb est déclenchée depuis la fiche d’un film ou d’une série.
L’interface explique les données transmises, demande un jeton de lecture API
et permet de choisir puis de confirmer un résultat. Le titre saisi et le jeton
sont transmis à TMDb lors de la recherche. La consultation du résultat transmet
son identifiant. Le jeton est utilisé dans l’en-tête Authorization et reste en
mémoire pendant le parcours. Il ne fait partie ni des URL ni du catalogue.
La fiche sélectionnée, sa provenance et sa date sont conservées dans le
catalogue privé Peergos et reprises après un scan. Aucun envoi automatique de
la bibliothèque ni téléchargement d’images distantes n’est effectué.

## Intégration native

Peergos utilise un service worker avec une politique CSP de connexion.
Une requête directe vers TMDb est bloquée dans ce contexte. Le correctif
introduit un worker dédié à GUUU et une route virtuelle locale. Il valide
l’instance, la page Media Center, la méthode GET, les chemins et paramètres
autorisés, puis construit une requête vers `api.themoviedb.org`. Les
redirections sont refusées, les cookies omis, le délai limité à 15 secondes,
la concurrence à quatre et la réponse à 1 Mio. Le client applique en plus
une limite de 512 Kio. Les erreurs ne renvoient pas le jeton.

Le serveur Java ajoute une CSP et un en-tête Connection-Allowlist ciblés sur
le script du worker dédié. La politique de l’application et celle du worker
ordinaire restent inchangées. Un reverse proxy ne doit pas ajouter un second
en-tête de politique plus restrictif à cette réponse. La prise en charge de
Connection-Allowlist dépend du navigateur. Les restrictions de la CSP restent
actives sur les navigateurs qui ne reconnaissent pas cet en-tête.

## Attribution et conditions

Le SVG local est le logo « Alt short (blue) » de TMDb. Il a été comparé
octet à octet le 15 décembre 2026 avec le fichier publié sur la page officielle.
Son SHA-256 est `8e7b30f73a4020692ccca9c88bafe5dcb6f8a62a4c6bc55cd9ba82bb2cd95f6c`.
La section Crédits des métadonnées contient le logo, le lien vers TMDb et la
notice exigée. Les conditions de l’API prévoient un usage non commercial pour
l’offre développeur. Un usage commercial requiert de vérifier les conditions
et de contacter TMDb.

Sources consultées le 15 décembre 2026

- [FAQ et conditions de l’API TMDb](https://developer.themoviedb.org/docs/faq)
- [Logos et attribution TMDb](https://www.themoviedb.org/about/logos-attribution)
- [Recherche de films](https://developer.themoviedb.org/reference/search-movie)
- [Recherche de séries](https://developer.themoviedb.org/reference/search-tv)
- [Détails d’un film](https://developer.themoviedb.org/reference/movie-details)
- [Détails d’une série](https://developer.themoviedb.org/reference/tv-series-details)
- [Authentification TMDb](https://developer.themoviedb.org/docs/authentication-application)
- [Connection allowlists dans Chrome](https://developer.chrome.com/blog/connection-allowlist-announcement)

## Vérifications et limites

BrowserOS Neo a parcouru une prévisualisation locale avec une bibliothèque
et un service de métadonnées synthétiques. La recherche, le choix, l’aperçu,
l’enregistrement, le scan et le rechargement ont affiché la fiche et sa source.
URL de prévisualisation utilisée
`http://127.0.0.1:18889/modules/peergos-mediacenter/assets/index.html?pgi=0123456789abcdef0123456789abcdef`.

Une expérience séparée dans le navigateur, sur deux origines locales,
a vérifié les combinaisons CSP et Connection-Allowlist. La requête échoue
si l’une des deux politiques l’interdit. Les deux autorisations explicites
permettent une réponse HTTP 200 du serveur synthétique. Le test utilise un
service worker et des en-têtes HTTP réels.

Une requête publique sans identifiant vers TMDb a confirmé une réponse 401
et les en-têtes CORS. Aucun jeton réel n’a été utilisé. L’enrichissement avec
un compte TMDb valide et la sauvegarde dans une instance Peergos déployée
restent à vérifier avec un compte de test autorisé. Aucun service de production
n’a été modifié pendant ce cycle.

## Résultats sur la branche principale

- `python3 -B tools/run_validation.py` a réussi les 11 suites, dont les
  tests des tags, des sidecars, de la sélection, de l’annulation, des erreurs,
  des contrôles du worker et de l’assemblage.
- Les contrôles syntaxiques JavaScript et Python et `git diff --check` ont réussi.
- Le paquet a été assemblé depuis les actifs examinés et le JAR 127 épinglé.
  Deux constructions indépendantes ont produit le même SHA-256
  `df67626b3a614a46bccf55b95318dcec539a8194d7b0544a8b1843a736223e5a`
  avec le JDK utilisé. Le test HTTP du StaticHandler compilé a réussi ses cinq
  cas. Le compilateur JDK 25 a émis un avertissement concernant le ciblage
  Java 17. Voir les limites de compatibilité dans
  [la procédure de construction](integrations/peergos-web-ui/cycle129.md).
- BrowserOS Neo a exécuté le worker extrait du JAR candidat sur une origine
  locale dédiée, avec des politiques HTTP ciblées et une identité synthétique.
  Une route invalide a répondu 400. La route autorisée a reçu 401 de TMDb
  avec un jeton volontairement invalide. Le précontrôle CORS réel de TMDb
  a répondu 200 et autorisé l’en-tête Authorization. Aucun compte réel
  n’a été utilisé.
- La revue fonctionnelle locale a utilisé une réponse TMDb et un catalogue
  Peergos simulés. Elle couvre le parcours visible de sélection et la
  persistance après rechargement. Une sauvegarde chiffrée sur une instance
  Peergos réelle reste à vérifier avec un compte de test autorisé.

Pour reproduire le test navigateur du worker natif, construire le JAR selon
[la procédure 129](integrations/peergos-web-ui/cycle129.md), puis lancer
`python3 -B tools/smoke_peergos_cycle129.py --jar /tmp/Peergos-cycle129.jar`.
Ouvrir l’URL locale affichée et cliquer sur **Run native worker test**. Ce clic
envoie un titre synthétique et un jeton volontairement invalide à TMDb.
Le résultat attendu est `{"invalid":400,"valid":401}`. Cliquer ensuite sur
**Remove test worker** avant d’arrêter le serveur.
