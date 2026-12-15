# Cycle 129 — Métadonnées dans le bac à sable Peergos

Le correctif vise Peergos 1.46, web-ui
`5fe0c23267e7d8cc919ff17f31fa4439f1ecd59f` et serveur
`9de7934d65a9cd6460468ce1cafae87808128667`. La base binaire est le JAR
du cycle 127, SHA-256 `d5bb4bb703d281ed5e07272cc0ea93f044d2434bcee0d95028a73a2ad2dfe65b`.

## Fonctionnement et limites

L'application Media Center propose une recherche explicite de films et de
séries. Après consentement, le titre saisi et la langue sont transmis à TMDb.
Le jeton de lecture est envoyé dans l'en-tête Authorization. Il ne figure
pas dans l'URL. Le service worker GUUU transmet seulement les requêtes GET
vers les routes fixes de recherche ou de détail, avec les paramètres validés.
Les redirections sont refusées. Les réponses sont limitées à 1 Mio et à 4 096
fragments, avec un délai de 15 secondes et quatre requêtes simultanées au
maximum. Les erreurs ne recopient pas le contenu du serveur. Aucun poster
distant n'est chargé par le bac à sable.

Le script dédié vérifie l'identité de l'application, l'instance, le type de
client et le chemin exact de Media Center avec son identifiant `pgi`.
L'initialisation sélectionne ce script pour le nom d'application
`peergos_guuu`. Le serveur ajoute l'origine TMDb à `connect-src` et une
politique `Connection-Allowlist` sur la seule réponse du script dédié en
sous-domaine. Les autres pages et le service worker standard conservent leurs
politiques. Un proxy placé devant Peergos ne doit pas ajouter de politique
CSP ou Connection-Allowlist restrictive supplémentaire à cette réponse.
La prise en charge de Connection-Allowlist dépend du navigateur.

Le navigateur doit permettre les service workers et l'origine HTTPS
sécurisée de Peergos. La disponibilité réelle dépend aussi du réseau, de
CORS, du jeton et des politiques du navigateur. Les vérifications locales
n'établissent pas que tous les navigateurs prennent en charge cet ensemble.
Aucun déploiement ni accès à une bibliothèque utilisateur ne fait partie de
la construction.

Sources consultées le 15 décembre 2026

- [Authentification TMDb](https://developer.themoviedb.org/docs/authentication-application)
- [Recherche de films](https://developer.themoviedb.org/reference/search-movie)
- [Recherche de séries](https://developer.themoviedb.org/reference/search-tv)
- [StaticHandler Peergos épinglé](https://github.com/Peergos/Peergos/blob/9de7934d65a9cd6460468ce1cafae87808128667/src/peergos/server/net/StaticHandler.java)
- [Politique CSP](https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Headers/Content-Security-Policy)

## Construction locale

Préparer le JAR 127 selon `DEPLOIEMENT_CYCLE127.md` et un nouveau répertoire
de sortie pour le paquet. Le constructeur refuse une sortie existante.
Télécharger la source Java amont épinglée, dont l'empreinte attendue est
`d50afd4e6edcd591bf49cd04d001122ab64ee86e70c0b16304d91ddedfa89094`.

```sh
python3 tools/package_peergos_suite.py --output-dir /tmp/guuu-suite-129
curl --fail --location --proto '=https' \
  https://raw.githubusercontent.com/Peergos/Peergos/9de7934d65a9cd6460468ce1cafae87808128667/src/peergos/server/net/StaticHandler.java \
  --output /tmp/StaticHandler.java
python3 tools/assemble_peergos_cycle129.py \
  --base /chemin/Peergos-cycle127b.jar \
  --assets /tmp/guuu-suite-129/upload/peergos-guuu-suite/assets \
  --static-handler-source /tmp/StaticHandler.java \
  --output /tmp/Peergos-cycle129.jar
java --class-path /tmp/Peergos-cycle129.jar \
  integrations/peergos-web-ui/VerifyCycle129Headers.java
```

Le constructeur vérifie la base, les deux correctifs et chaque fichier
d'actifs contre l'inventaire 129. Il actualise les intégrités SRI, ajoute
les nouveaux actifs à la liste native et associe le SVG au type MIME
approprié. Git et Node sont nécessaires. Le compilateur du JDK est appelé
avec `-source 17 -target 17`. La construction a été vérifiée avec Java 25.
Le compilateur avertit que les modules système du JDK utilisé servent à la
compilation. Le ciblage produit des classes de version 61 sans garantir à
lui seul la compatibilité avec tous les JDK 17. Le test des en-têtes lance
un serveur de test local sur une adresse de bouclage avec des réponses
synthétiques et vérifie cinq chemins.

Après modification des actifs distribués, mettre à jour
`cycle129-assets.sha256` à partir du paquet examiné avant de reconstruire.
Une nouvelle construction ne publie aucun service.
