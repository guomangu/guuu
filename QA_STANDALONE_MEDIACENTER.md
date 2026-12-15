# Media Center autonome — preuves et limites

Évaluation du 15 décembre 2026. Le paquet autonome suit le contrat des
[applications personnalisées Peergos](https://book.peergos.org/features/apps.html).
La [version officielle 1.46.0](https://github.com/Peergos/web-ui/releases/tag/v1.46.0)
référence web-ui `5fe0c23267e7d8cc919ff17f31fa4439f1ecd59f` et le
sous-module serveur `e8a57144ef62ae6fcb7ca0242d990d761e078c3c`.
Le SHA-256 du JAR publié, vérifié avec le digest de l’API de la release,
est `35be6854eac1282b9e057967b45c6eff44ddeb1e1ec0cd508fc566e49efe5bb4`.

## Construction et tests automatisés

Depuis la racine du dépôt, choisir un répertoire de sortie inexistant.

```sh
python3 -B tools/package_standalone_mediacenter.py --output-dir /chemin/nouveau
python3 -B -m unittest -v tests.test_package_standalone_mediacenter
node --test standalone/peergos-mediacenter/tests/catalog.test.cjs
```

Deux constructions ont produit des ZIP identiques. Leur SHA-256 est
`607998fac6f3a698164ce9c7a5571633569d004eaba57e45c2d34e7be789f496`.
Les 9 tests du packageur et les 10 tests du catalogue passent. Le catalogue
couvre notamment l’annulation, la révocation, l’import historique avec
association explicite et les limites des tags embarqués.

Le test facultatif suivant utilise Playwright et Chromium installés séparément.

```sh
NODE_PATH=/chemin/node_modules CHROMIUM_PATH=/chemin/chrome \
  node standalone/peergos-mediacenter/tests/ui-smoke.cjs \
  /chemin/nouveau/guuu-media-center-1.0.0-standalone
```

Sur Chromium 160, le serveur synthétique limité à loopback a validé
première ouverture, annulation du choix, deux sources, recherche, favoris,
dernière ouverture, export/import, migration, import invalide, annulation
du scan, échec de sauvegarde et révocation. Zéro requête externe et zéro
erreur de page ont été observées. Les réponses et écritures de ce test
sont simulées.

## Revue BrowserOS Neo

**PASSÉE sur prévisualisation synthétique**. L’onglet du projet a été réutilisé
sur `http://127.0.0.1:18989/assets/index.html`. La bibliothèque vide,
le choix de dossier, le scan, l’ajout aux favoris, la fiche et le marquage
de dernière ouverture ont été observés. Le serveur local a été arrêté après
la revue. Les données utilisées étaient fictives.

## Peergos standard et matrice de portabilité

Le JAR officiel 1.46.0 a démarré sur une instance locale isolée avec
stockage privé temporaire, Java et CPU plafonnés. Après extraction du
`webroot` officiel fourni dans le JAR, `/`, `/index.html` et
`/init-sw.js` ont répondu HTTP 200. L’instance a été arrêtée. Un
premier démarrage avec un tas trop petit pour scrypt a échoué et n’a
pas été utilisé comme preuve.

**Installation et parcours réels NON TESTÉS** sur cette instance et sur une
seconde origine. La pression mémoire de l’hôte et l’activité de la
production ont conduit à interrompre les essais lourds. Les scénarios
MC-01 à MC-09 en environnement réel, la révocation sur deux comptes,
les lecteurs zéro/un/deux, la mise à jour et la désinstallation restent à
vérifier avec des comptes fictifs sur deux instances indépendantes.
Firefox, Android et Safari n’ont pas été testés. Aucun accès à un compte
ou média utilisateur n’a été réalisé.

## Capacités et limites

L’application autonome lit les tags locaux et les sidecars pris en charge
par le scanner. Elle ne contient aucun lecteur interne. Elle guide vers le
Drive pour la lecture et conserve uniquement une date de dernière
ouverture déclarée, sans position de lecture. Les API publiques consultées
ne fournissent pas de contrat documenté permettant de lancer arbitrairement
un autre lecteur depuis une Custom App.

La recherche TMDb et la diffusion WebRTC de la variante native des cycles
129 et 130 ne sont pas activées sur Peergos stock. Le navigateur stock
isole les applications par CSP, et l’autorisation WebRTC ciblée nécessite
les modifications natives de cette variante. L’application autonome
fonctionne sans service externe. Les fonctions natives doivent être
revalidées à chaque construction et déploiement de cette variante.
