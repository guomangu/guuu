# Cycle 130 — Diffusion vers un navigateur

La construction cible le JAR natif du cycle 129, empreinte SHA-256
`df67626b3a614a46bccf55b95318dcec539a8194d7b0544a8b1843a736223e5a`.
Elle conserve l’intégration TMDb et applique deux correctifs supplémentaires.

## Périmètre des autorisations

Le service worker GUUU autorise WebRTC uniquement sur une navigation GET
réussie vers le document Media Center exact. Le client résultant doit être
associé à une instance GUUU complète, avec un seul identifiant `pgi`
correspondant. Les autres réponses conservent `(response-origin)`, y compris
les tuiles, les autres modules et les sous-ressources.

Le récepteur public est servi à `/guuu-cast/` depuis le JAR sur l’hôte
principal. Il ne demande aucun compte Peergos. Seuls son HTML, ses deux scripts
et sa feuille de style sont publiés à cet emplacement. La réponse HTML reçoit
une CSP stricte et `Connection-Allowlist: (response-origin); webrtc=allow`.
Les scripts et styles ne reçoivent pas cette exception. Les trois ressources
référencées dans le HTML public reçoivent une intégrité SRI calculée à partir
des actifs vérifiés. Le serveur ne reçoit aucun fichier utilisateur ni grant
pour servir ce récepteur.

Les navigateurs qui ne prennent pas en charge Connection-Allowlist peuvent
ignorer cette politique. La CSP reste appliquée aux chargements qu’elle
contrôle, avec des limites propres à WebRTC. Une politique plus restrictive
ajoutée par un proxy peut bloquer la connexion. Le transport direct dépend
aussi des possibilités réseau des deux navigateurs. La construction ne valide
aucun téléviseur ni déploiement.

## Construction et vérification locales

Préparer le JAR 129 selon `cycle129.md` et télécharger la source Java amont
épinglée par ce document. Choisir de nouveaux chemins de sortie.

```sh
python3 tools/package_peergos_suite.py --output-dir /tmp/guuu-suite-130
python3 tools/assemble_peergos_cycle130.py \
  --base /chemin/Peergos-cycle129.jar \
  --assets /tmp/guuu-suite-130/upload/peergos-guuu-suite/assets \
  --static-handler-source /chemin/StaticHandler.java \
  --output /chemin/Peergos-cycle130.jar
node --test peergos-phase4-tests/native-cast-policy-cycle130.test.cjs
java --class-path /chemin/Peergos-cycle130.jar \
  integrations/peergos-web-ui/VerifyCycle130Headers.java
```

Le constructeur vérifie les empreintes des entrées, de chaque correctif et des
actifs du paquet. Il actualise l’inventaire natif et les intégrités SRI des
pages de démarrage. Il recompile StaticHandler depuis la source épinglée et
les correctifs 129 puis 130. Le JDK est appelé avec `-source 17 -target 17`.
Comme au cycle 129, le compilateur peut signaler l’utilisation des modules
système du JDK installé. Le test Java utilise un serveur de boucle locale et
les ressources du JAR candidat. La construction ne lance aucun service de
production.

Sources consultées le 15 décembre 2026

- [Chrome — Connection Allowlists](https://developer.chrome.com/blog/connection-allowlist-announcement)
- [Projet de spécification Connection Allowlists](https://wicg.github.io/connection-allowlists/)
- [W3C — WebRTC Recommendation](https://www.w3.org/TR/webrtc/)
