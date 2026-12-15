# Cycle 121 — mise en service du candidat Peergos 119

Ce guide prépare une intervention opérateur. Les commandes de vérification
ci-dessous ne modifient pas le serveur. Les opérations de bascule exigent un
opérateur disposant de la configuration réelle et d’un accès au gestionnaire de
services. Aucun secret ne doit être copié dans Git, une commande ou un journal.

## Artefact et contrôles préalables

Suivre [BUILD_CYCLE119.md](BUILD_CYCLE119.md) pour construire le JAR à partir
des révisions épinglées. Le correctif attendu a pour SHA-256
`5f68e302e2cb4693177d96ddfc1f105d10559747a4026386e67ecdad0cbb5ed0`.
Le candidat validé au cycle 119 a pour SHA-256
`b6e8b32b3e78d85ba46a60665c48c7d5907c1617228a7fd2bb7d889cdf047d95`.
Une reconstruction peut différer selon les outils. Dans ce cas, vérifier les
entrées, l’écart de ressources du JAR et les tests avant d’accepter le nouvel
artefact. Le remplacement doit se limiter aux six ressources web prévues. Les
classes Java restent identiques à celles du JAR de référence.

Exécuter depuis la racine du dépôt les contrôles suivants, puis conserver les
résultats avec la version déployée.

```sh
sha256sum integrations/peergos-web-ui/cycle119.patch
python3 -B tools/run_validation.py
git diff --check
```

Comparer le JAR candidat et le JAR de référence avec les contrôles décrits dans
[QA_CYCLE119.md](QA_CYCLE119.md). Vérifier que l’image candidate contient ce JAR
à `/opt/peergos/server/Peergos.jar`, utilise l’image de base épinglée et conserve
son entrypoint. Enregistrer l’identifiant immuable de l’image construite et le
digest de l’image stable. Les références locales et leurs chemins varient selon
l’hôte. Ne pas publier d’image contenant la configuration ou le répertoire de
données de production.

## Vérification du chemin public

Le domaine principal est `guuu.fr`, l’API dédiée `api.guuu.fr`. Les applications
Peergos utilisent un nom d’hôte calculé pour leur origine isolée. Depuis un accès
extérieur, vérifier la résolution publique de plusieurs noms nouveaux et du nom
réel affiché dans le navigateur, puis le certificat TLS pour ce nom. Un simple
test du domaine racine ne suffit pas. Pour une vérification HTTP sans exposer de
données, saisir le nom réel dans la variable locale `APP_HOST` sans afficher
l’historique de navigation ni les paramètres d’URL.

```sh
test -n "$APP_HOST"
dig +short "$APP_HOST" A
curl --silent --show-error --max-time 15 --output /dev/null \
  --write-out 'HTTP %{http_code} TLS %{ssl_verify_result}\n' \
  "https://$APP_HOST/sandbox.html"
```

Une réponse 404 pour `sandbox.html` sur le domaine racine ou une page d’erreur
du proxy ne valide pas le chemin de l’application. Sur son origine isolée,
examiner la réponse, le certificat avec SNI, les en-têtes CSP, COOP, COEP et
CORP, puis vérifier le chargement effectif dans un navigateur. Le proxy doit
conserver le `Host` original pour les sous-domaines d’isolation et les acheminer
vers `http://10.8.0.4:8888`. Conserver les routes explicites de la racine et de
l’API vers 8888 et 3333. Le certificat du proxy doit couvrir le wildcard et son
renouvellement doit être vérifié. Peergos doit conserver son `public-domain`
racine. [Guide des applications Peergos](https://book.peergos.org/features/apps.html).

## Préparer la bascule

1. Confirmer l’identité du conteneur stable, l’image réellement utilisée, les
   ports, montages et limites cgroup. Consulter uniquement des champs ciblés de
   `podman container inspect`, sans exporter l’inspection complète qui peut
   contenir des secrets. Vérifier l’unité de service et le contrôleur de ressources
   liés à ce conteneur. Relever les identifiants de retour arrière.
2. Vérifier l’état des transferts et convenir d’une fenêtre d’arrêt. Conserver
   l’image stable et sa configuration de lancement hors du dépôt. Arrêter
   proprement le service et son contrôleur par leur mécanisme de gestion, puis
   vérifier que le processus Peergos est arrêté avant de sauvegarder l’état local.
3. Créer une sauvegarde cohérente du volume local dans un emplacement protégé,
   contrôler sa taille et son intégrité, et vérifier la disponibilité du bucket
   S3 et des accès existants. Préserver la configuration privée, les métadonnées
   locales et les blocs S3. Une sauvegarde du volume seul ne contient pas les
   blocs stockés dans S3. Documenter séparément les protections du bucket.
4. Préparer l’image candidate avec le JAR contrôlé et identifier son digest.
   Reprendre les arguments, montages, ports, limites, options de sécurité et
   accès S3 du service stable. Sur SELinux, préserver le label du volume déjà
   utilisé par le conteneur stable afin de permettre le retour arrière. Ne pas
   relabeller le volume partagé par inadvertance. Voir les options de montage
   dans la [documentation Podman](https://docs.podman.io/en/stable/markdown/podman-run.1.html).
5. Démarrer uniquement le candidat sur le volume existant. Rattacher le
   contrôleur de ressources au nouvel identifiant de conteneur et vérifier ses
   limites effectives. Ne jamais faire tourner deux serveurs sur le même état.

## Contrôle après bascule et retour arrière

Vérifier les réponses HTTP locales sur 8888 et 3333, puis les réponses HTTPS
publiques. Avec un compte de test autorisé, ouvrir la tuile GUUU et les huit
entrées du menu, vérifier les permissions et réaliser une lecture et une écriture
sur des données synthétiques. Contrôler les erreurs CSP, la présence de l’objet
de test dans S3 et sa relecture. Surveiller les transferts et les limites de
ressources avant de déclarer la mise en service réussie.

En cas d’échec, arrêter le candidat et son contrôleur, vérifier l’arrêt effectif,
puis redémarrer l’image ou le conteneur stable conservé avec le même volume,
les mêmes paramètres et son contrôleur. Vérifier les deux ports et les accès
publics. Conserver les journaux expurgés et l’état courant. Une restauration
du volume ou du bucket exige une analyse distincte de cohérence et peut perdre
des écritures intervenues depuis la sauvegarde. Ne pas l’automatiser.
