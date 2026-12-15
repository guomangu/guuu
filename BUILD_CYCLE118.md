# Cycle 118 — préparer un candidat Peergos avec le menu GUUU

Cette procédure produit un JAR candidat dans un nouveau fichier. Elle conserve
le serveur Java et ses dépendances de l’image de référence. Elle remplace les
ressources de l’interface et actualise leurs empreintes d’intégrité SRI. Le
résultat reste à valider sur une instance isolée avant toute mise en service.
Le script ne démarre aucun serveur et ne lit aucune configuration privée.

## Références et prérequis

- [Interface Peergos](https://github.com/Peergos/web-ui/tree/d240ea420338713aa8ac6c4c1b2bba08aaf79dd5) à la révision `d240ea420338713aa8ac6c4c1b2bba08aaf79dd5`.
- Sous-module `peergos` à la révision `9de7934d65a9cd6460468ce1cafae87808128667`.
- Image de référence `ghcr.io/peergos/web-ui@sha256:54cc95c37a355127faca2d46c24b1d53af4226ea6a9beb1940db3340c3b78ded`.
- SHA-256 du JAR extrait de cette image sur la plateforme de référence
  `94ca0ab0f3b6ee07965ab31451fd486b39a5c913e4b0cba907097d5ee77cc918`.
- SHA-256 du correctif GUUU `e7b7529c2649a1debb4423aee0c8eb468d5b65b448bd5794bf5258817b3e19b9`.

Utiliser Python 3, Git, Java 25 et Apache Ant avec Java 25 dans le `PATH`.
Podman est utile pour extraire le JAR de l’image, ainsi que pour fabriquer une
image candidate. La construction de l’interface nécessite les dépendances de
la révision amont et des ressources suffisantes. Voir le
[README amont](https://github.com/Peergos/web-ui/blob/d240ea420338713aa8ac6c4c1b2bba08aaf79dd5/README.md).
Le script refuse un JAR de référence dont l’empreinte diffère.

## Préparer un checkout neuf

Depuis la racine du dépôt GUUU, définir des chemins neufs dans un répertoire
de travail disposant d’assez d’espace. Les commandes suivantes utilisent `/tmp`
à titre d’exemple. Ne pas réutiliser un checkout de production.

```sh
set -eu
GUUU="$PWD"
CHECKOUT=/tmp/guuu-peergos-ui-cycle118
BASE=/tmp/guuu-peergos-original-cycle118.jar
CANDIDATE=/tmp/guuu-peergos-candidate-cycle118.jar
IMAGE=ghcr.io/peergos/web-ui@sha256:54cc95c37a355127faca2d46c24b1d53af4226ea6a9beb1940db3340c3b78ded
java -version
ant -version
test ! -e "$CHECKOUT"
test ! -L "$CHECKOUT"
git clone --no-checkout https://github.com/Peergos/web-ui.git "$CHECKOUT"
git -C "$CHECKOUT" checkout --detach d240ea420338713aa8ac6c4c1b2bba08aaf79dd5
git -C "$CHECKOUT" submodule update --init --recursive
python3 -B "$GUUU/tools/apply_peergos_web_ui_patch.py" --checkout "$CHECKOUT" --check
python3 -B "$GUUU/tools/apply_peergos_web_ui_patch.py" --checkout "$CHECKOUT" --apply
git -C "$CHECKOUT" diff --check
```

La vérification initiale exige les révisions exactes et des arbres propres.
Après application, le checkout contient volontairement le correctif. Examiner
les différences avant de construire. Si elles sont inattendues, créer un autre
checkout et vérifier les révisions et le correctif.

## Extraire et construire

L’exemple extrait uniquement le JAR depuis un conteneur temporaire créé sans
le démarrer. L’image doit être disponible localement. `podman pull "$IMAGE"`
peut la récupérer depuis le registre public si nécessaire. Vérifier que le
chemin de destination du JAR est neuf avant la copie.

```sh
test ! -e "$BASE"
test ! -L "$BASE"
test ! -e "$CANDIDATE"
test ! -L "$CANDIDATE"
podman pull "$IMAGE"
CID=$(podman create --pull=never "$IMAGE")
podman cp "$CID:/opt/peergos/server/Peergos.jar" "$BASE"
podman rm "$CID"
printf '%s  %s\n' 94ca0ab0f3b6ee07965ab31451fd486b39a5c913e4b0cba907097d5ee77cc918 "$BASE" | sha256sum -c -
python3 -B "$GUUU/tools/assemble_peergos_native_jar.py" \
  --original "$BASE" --checkout "$CHECKOUT" --output "$CANDIDATE"
sha256sum "$CANDIDATE"
```

Le script lance `ant ui` dans le checkout patché. Il extrait le répertoire
web de référence dans un espace temporaire, remplace le JavaScript, la feuille
de style et le script du bac à sable. `AddSri.java` recalcule les empreintes
des pages concernées et les vérifie avec `-check`. Le JAR de sortie conserve
les classes et les autres ressources du JAR original. L’outil refuse une sortie
existante. Les options `--ant` et `--java` permettent de sélectionner les
exécutables si nécessaire. Conserver l’empreinte du résultat, les révisions,
le correctif et les versions des outils avec l’artefact.

Le manifeste du JAR peut continuer d’indiquer la révision amont. L’empreinte
du correctif et celle du JAR candidat permettent de distinguer les artefacts.
Une variation de l’environnement de compilation peut modifier l’empreinte du
résultat. Vérifier les entrées et les contrôles du script avant de comparer
deux constructions.

## Validation et retour arrière

Le contrôle des empreintes et du contenu du JAR ne prouve pas le fonctionnement
de la navigation. Sur une instance de test avec des données synthétiques,
installer la suite `Peergos_GUUU`, vérifier les huit entrées du menu, leur
ouverture dans le bac à sable, les autorisations et une lecture et écriture
explicites. Vérifier aussi les erreurs CSP dans le navigateur. Suivre
[la procédure du cycle 116](BUILD_AND_ROLLBACK_CYCLE116.md) pour le paquet
de la suite et les précautions d’exploitation.

Avant toute mise en service, conserver l’image précédente par digest, la
configuration et une sauvegarde vérifiée de l’état local. Ne jamais démarrer
deux serveurs sur le même répertoire de données. En cas d’échec, remettre
l’image précédente avec le volume et la configuration existants, puis
contrôler le service. Une restauration des données demande une évaluation
distincte. Le stockage S3 des blocs et l’état local Peergos doivent rester
cohérents. La construction ne valide pas les accès S3 ni les transferts.

Pour corriger le lancement depuis la tuile du Launcher, suivre
[le cycle 119](BUILD_CYCLE119.md).
