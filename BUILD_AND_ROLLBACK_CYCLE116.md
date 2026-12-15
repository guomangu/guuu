# GUUU Cycle 116 — construction et retour arrière

Pour préparer un candidat à partir du JAR de l’image épinglée et de l’interface
compilée, suivre aussi [la procédure du cycle 118](BUILD_CYCLE118.md).

Le paquet contient la Custom App `upload/peergos-guuu-suite`, le correctif
`integrations/peergos-web-ui/cycle116.patch` et l’outil de vérification. Il
garde le nom d’installation `Peergos_GUUU`. Le correctif ajoute des entrées au
menu Peergos lorsque l’application correspondante est installée. Les entrées
ouvrent le bac à sable natif avec un module sélectionné.

La conversion FFmpeg dans Clip Studio reste suspendue. Le paquet omet les
fichiers exécutables FFmpeg inutilisés et conserve leurs licences et notices.
Le traitement natif reste manuel et séparé. Depuis les sources GUUU, consulter
`python3 ingest-media.py clip --help`. La diffusion Cast reste indisponible.

## Vérifier et reconstruire le paquet

Depuis la racine du dépôt GUUU, avec Python 3, choisir un nouveau chemin hors
du dépôt. Le répertoire parent doit déjà exister. Les chemins existants sont
refusés.

```sh
python3 -B tools/package_peergos_cycle116.py --output-dir /tmp/guuu-cycle116-release --zip
cd /tmp/guuu-cycle116-release
sha256sum -c SHA256SUMS.txt
cd /tmp
sha256sum -c guuu-cycle116-release.zip.sha256
```

Le ZIP utilise un ordre et des dates fixes. `SHA256SUMS.txt` couvre les fichiers
du dossier sauf l’inventaire lui-même. L’empreinte du ZIP se trouve dans le
fichier voisin `.zip.sha256`. Le générateur utilise les sources et les paramètres
publics suivis par Git. Il ne consulte pas le fichier `.env` local. Le packager
refuse de retirer FFmpeg si le chemin de traitement Clip Studio n’est plus
suspendu. Une évolution de ce chemin exige une revue des dépendances.

Pour installer l’application, suivre `INSTALLATION.md` et importer uniquement
`upload/peergos-guuu-suite`. Ne pas importer le ZIP entier. Les données privées
et autorisations restent liées à l’identité Peergos de l’application.
Vérifier l’identité et les autorisations affichées avant toute mise à jour.
Les anciennes applications et leurs données restent en place.
Le générateur publie la version `1.0.1` avec l’identité `Peergos_GUUU` conservée.
Peergos peut ainsi reconnaître une mise à jour de la version `1.0.0-cycle113`.

## Préparer les sources Peergos

Le correctif vise exactement les révisions suivantes

- web-ui `d240ea420338713aa8ac6c4c1b2bba08aaf79dd5`
- sous-module Peergos `9de7934d65a9cd6460468ce1cafae87808128667`

Utiliser un nouveau répertoire de travail. Dans les commandes suivantes,
`RELEASE` désigne le dossier extrait du paquet et `CHECKOUT` un chemin neuf.
Les commandes de clonage utilisent les dépôts publics.

```sh
RELEASE=/tmp/guuu-cycle116-release
CHECKOUT=/tmp/peergos-web-ui-cycle116
git clone --no-checkout https://github.com/Peergos/web-ui.git "$CHECKOUT"
git -C "$CHECKOUT" checkout --detach d240ea420338713aa8ac6c4c1b2bba08aaf79dd5
git -C "$CHECKOUT" submodule update --init --recursive
python3 -B "$RELEASE/tools/apply_peergos_web_ui_patch.py" --checkout "$CHECKOUT" --check
python3 -B "$RELEASE/tools/apply_peergos_web_ui_patch.py" --checkout "$CHECKOUT" --apply
git -C "$CHECKOUT" diff --check
git -C "$CHECKOUT" diff --stat
```

L’outil exige les deux révisions et des arbres propres. Il contrôle d’abord
l’applicabilité du patch. `--apply` modifie uniquement ce nouveau checkout.
Après application, une nouvelle exécution est refusée car l’arbre est modifié.
Le patch et son empreinte figurent dans le paquet. En cas d’écart, créer un
nouveau checkout et examiner l’écart avant de modifier le correctif.

## Construire

Installer Java 25 et Apache Ant. Le [README amont](https://github.com/Peergos/web-ui/blob/d240ea420338713aa8ac6c4c1b2bba08aaf79dd5/README.md)
indique au moins 2 Go de RAM pour la construction. Le compilateur GWT et la
construction de l’interface peuvent demander davantage de mémoire. Vérifier la
version et les ressources disponibles sur la machine de construction.

```sh
java -version
javac -version
ant -version
cd "$CHECKOUT"
ant dist
test -s server/Peergos.jar
sha256sum server/Peergos.jar
jar tf server/Peergos.jar | rg '^webroot/' | head
sha256sum "$RELEASE/integrations/peergos-web-ui/cycle116.patch"
```

`ant dist` construit le serveur et l’interface et produit
`server/Peergos.jar`. Conserver l’empreinte du JAR, celle du patch, les deux
révisions et les versions Java et Ant avec l’artefact. Le manifeste du JAR
peut mentionner la révision Git de base car le patch reste dans l’arbre de
travail. L’empreinte du patch identifie la modification appliquée.

L’amont fournit aussi un `Containerfile` qui construit le JAR puis crée une
image. Pour une image reproductible, épingler également l’image de base par
digest et conserver le digest de l’image construite. La construction du
conteneur nécessite ses dépendances et un accès aux registres. Valider le JAR
et l’interface dans un environnement isolé avant toute publication.

## Vérification et retour arrière

Sur une instance de test autorisée, vérifier l’installation de la suite, les
entrées du menu, l’ouverture des huit modules et les demandes de permissions.
Vérifier ensuite une lecture et une écriture explicite sur des données de test.
Les contrôles locaux du paquet ne valident pas la CSP, les grants ou le stockage
de l’instance réelle.

Avant une mise à jour du serveur, conserver l’image précédente par digest,
sa configuration et une sauvegarde vérifiée selon la procédure d’exploitation.
En cas d’échec, remettre l’image précédente avec la configuration et le volume
existants, puis vérifier la santé du service. Le changement de version de
l’interface ne nécessite pas de supprimer les données de l’application.
Évaluer séparément toute restauration de données avant de l’entreprendre.

Pour retirer le patch des sources de construction, utiliser un nouveau checkout
de la révision épinglée. Aucun outil de ce paquet ne déploie le serveur ou ne
supprime un compte, un grant ou des données.
