# Cycle 119 — ouvrir la suite GUUU depuis la tuile du Launcher

## Cause et correction

Dans la révision Peergos épinglée, `launchAppFromUI` examine `createFile`,
`openFile`, puis `folderAction` avant de lancer une application. Le manifeste
GUUU propose la création de tableaux Kanban et les actions sur dossiers. Le
clic sur sa tuile ouvrait donc le sélecteur de création de fichier.

Le correctif cumulatif `integrations/peergos-web-ui/cycle119.patch` reconnaît
l’identité de la suite avec `guuuSuite.appName`. Pour cette tuile uniquement,
il appelle directement `launchApp` et termine la méthode. Les autres applications
conservent leurs branches de lancement.

Le contrôle `validatePermissions` de Peergos refuse normalement une action
dossier lorsque le chemin ne désigne pas un dossier. Pour GUUU seul, un lancement sans chemin exige
`READ_CHOSEN_FOLDER`. Une ouverture sur un fichier associé exige
`EDIT_CHOSEN_FILE` et une correspondance dans les associations Peergos. Le
menu « Ouvrir avec » inclut GUUU après cette correspondance. Les actions
explicites sur les dossiers conservent le contrôle de lecture habituel. Aucun
indicateur de dossier n’est simulé, afin de préserver les limites d’accès au
chemin réel. Le manifeste et les autorisations restent inchangés.

Sources consultées le 15 décembre 2026

- [Applications personnalisées Peergos](https://book.peergos.org/features/apps.html).
- [Launcher.vue à la révision épinglée](https://github.com/Peergos/web-ui/blob/d240ea420338713aa8ac6c4c1b2bba08aaf79dd5/src/views/Launcher.vue), notamment `launchAppFromUI` et `launchApp`.

## Construire un nouveau candidat

Suivre [le cycle 118](BUILD_CYCLE118.md) pour les prérequis. Les commandes
suivantes utilisent un checkout neuf et extraient le JAR depuis un conteneur
créé sans démarrage. Elles nécessitent Git, Python 3, Java 25, Ant et Podman.

```sh
set -eu
GUUU="$PWD"
CHECKOUT=/tmp/guuu-peergos-ui-cycle119
BASE=/tmp/guuu-peergos-original-cycle119.jar
CANDIDATE=/tmp/guuu-peergos-candidate-cycle119.jar
IMAGE=ghcr.io/peergos/web-ui@sha256:54cc95c37a355127faca2d46c24b1d53af4226ea6a9beb1940db3340c3b78ded
for path in "$CHECKOUT" "$BASE" "$CANDIDATE"; do
  test ! -e "$path" && test ! -L "$path" || exit 1
done
git clone --no-checkout https://github.com/Peergos/web-ui.git "$CHECKOUT"
git -C "$CHECKOUT" checkout --detach d240ea420338713aa8ac6c4c1b2bba08aaf79dd5
git -C "$CHECKOUT" submodule update --init --recursive
python3 -B "$GUUU/tools/apply_peergos_web_ui_patch.py" --cycle 119 --checkout "$CHECKOUT" --check
python3 -B "$GUUU/tools/apply_peergos_web_ui_patch.py" --cycle 119 --checkout "$CHECKOUT" --apply
git -C "$CHECKOUT" diff --check
podman pull "$IMAGE"
CID=$(podman create --pull=never "$IMAGE")
podman cp "$CID:/opt/peergos/server/Peergos.jar" "$BASE"
podman rm "$CID"
printf '%s  %s\n' 94ca0ab0f3b6ee07965ab31451fd486b39a5c913e4b0cba907097d5ee77cc918 "$BASE" | sha256sum -c
python3 -B "$GUUU/tools/assemble_peergos_native_jar.py" \
  --original "$BASE" --checkout "$CHECKOUT" --output "$CANDIDATE"
sha256sum "$CANDIDATE"
```

L’empreinte du correctif `cycle119.patch` est
`5f68e302e2cb4693177d96ddfc1f105d10559747a4026386e67ecdad0cbb5ed0`.
Le répertoire `server/webroot` doit être absent avant la construction.

La construction utilise `ant ui`, recalcule les empreintes SRI et conserve les
classes Java du JAR d’origine. Conserver les empreintes du JAR et du correctif
avec les versions des outils. Le correctif du cycle 116 reste disponible pour
reproduire cette ancienne version.

## Vérifier et revenir en arrière

Sur une instance de test avec un compte et des données synthétiques, cliquer
sur la tuile GUUU et vérifier que la suite s’ouvre sans dialogue de création.
Vérifier ensuite les huit entrées du menu, la création explicite d’un tableau
Kanban et l’ouverture explicite d’un fichier ou dossier avec la suite. Vérifier
qu’une autre application conservant une action de création ou de dossier suit
son parcours habituel. Vérifier les permissions et les erreurs CSP.

Avant une mise en service, conserver l’image précédente par digest, la
configuration et une sauvegarde vérifiée de l’état local. Suivre la procédure
de retour arrière du cycle 118 et préserver le volume et les blocs S3. Un seul
serveur doit utiliser le volume à la fois. La construction ne valide pas les
transferts ou la persistance S3.

## Vérifier l’origine isolée de Peergos

Les [applications personnalisées](https://book.peergos.org/features/apps.html)
utilisent un nom d’hôte distinct, dérivé du chemin de l’application. La
[documentation d’auto-hébergement](https://book.peergos.org/features/self.html)
prévoit des enregistrements DNS pour la racine et le wildcard, un certificat
couvrant le wildcard et la préservation du `Host` dans le proxy. Vérifier
séparément la résolution du nom réel de l’application, la négociation TLS avec
son SNI, puis la réponse HTTP de cette origine. Le proxy doit acheminer le nom
sans le remplacer systématiquement par le domaine racine.

Le bac à sable vérifie aussi `window.crossOriginIsolated`. Contrôler les en-têtes
COOP/COEP et les ressources incorporées conformément au
[guide d’isolation interorigines](https://web.dev/articles/cross-origin-isolation-guide).
Un échec de résolution ou de TLS survient avant ces contrôles navigateur.

Observations rapportées le 15 décembre 2026 par l’orchestrateur

- Une requête DNS-over-HTTPS Google a retourné `179.237.104.200` pour la racine
  et `NXDOMAIN` pour un nom témoin, avec une réponse SOA Infomaniak.
- Un essai navigateur sur le nom réel a rencontré une réinitialisation TLS.
  Le résolveur local a aussi présenté des adresses synthétiques `198.18.x`.
- Un seul nom témoin ne suffit pas à conclure à l’absence globale de wildcard.
  Vérifier la réponse autoritative et le certificat du nom réel avec son SNI.
  Ces observations ne déterminent pas la configuration du VPS ni la cause exacte
  de l’échec. La validation de l’isolation reste à faire après rétablissement
  d’une réponse HTTPS valide.
