# Cycle 124 — audit du stockage et des autorisations

## Périmètre

Le changement demandé porte sur la présentation de la suite existante dans
Peergos. L’instance `AppSandbox` conserve l’identité de `Peergos_GUUU`, son
chemin de lancement, son origine isolée et les contrôles d’accès Peergos.
Le passage du dialogue à la zone principale ne doit modifier ni les manifestes
ni les routes d’API. Les vérifications ci-dessous sont statiques et locales.
Elles ne démontrent pas à elles seules la persistance S3 en production.

## Données et droits

Le manifeste `peergos-guuu-suite/peergos-app.json` déclare
`READ_CHOSEN_FOLDER`, `EDIT_CHOSEN_FILE` et `STORE_APP_DATA`. Ces droits
restent nécessaires aux fonctions actuelles de la suite. Ils ne donnent pas un
accès général au disque utilisateur. Les choix de dossiers et les droits
d’écriture des grants restent contrôlés par les dialogues Peergos.

Les clés privées de la suite restent `catalog.json`, `watch-progress.json`,
`boards.json`, `calendar.json`, `audiobooks-state.json` et
`comics-progress.json`. Le PDF Studio et Clip Studio conservent leurs résultats
en mémoire jusqu’à export. Le Wiki écrit ses notes dans le dossier choisi ou
via le dialogue d’enregistrement. Consulter [la matrice complète](PEERGOS_SUITE_DATA.md)
et [l’audit des permissions](PEERGOS_PERMISSION_AUDIT.md).

Conserver exactement le nom et le chemin de l’application installée pour les
entrées latérales. Les huit entrées ouvrent la même suite avec un identifiant
de module issu de la liste autorisée. Réinstaller une application sous un autre
nom ou chemin peut changer son origine et son espace privé. Les grants d’une
autre application ne sont pas transférables. Aucun identifiant de grant, chemin
privé ou fichier de données ne doit être copié automatiquement.

## Risques et critères de vérification

- Vérifier que les huit entrées ouvrent une seule instance de la suite, avec
  le même `appName` et le même chemin que le lancement existant. Une entrée ne
  doit pas ouvrir une nouvelle application ou créer un nouveau dossier privé.
- Garder les contrôles `validatePermissions`, la messagerie bornée à l’origine
  et à la fenêtre attendues, le service worker et la CSP. Les opérations sur
  `/data/`, `/grants/`, `/folder/` et les fichiers choisis doivent conserver leurs
  contrôles propres. Les droits d’écriture d’un grant doivent rester explicites.
- Conserver le garde d’abandon des changements Wiki et des transferts Media
  Center lors du passage à un autre module et lors d’une sortie vers Drive,
  Lanceur ou une autre page. Une annulation doit garder le module et l’état
  courants. Vérifier également l’état après navigation rapide et sur mobile.
- Les transitions ne doivent pas multiplier les écouteurs ni les identifiants
  DOM du bac à sable. Vérifier l’initialisation et le nettoyage du frame, les
  erreurs de permissions et l’absence de deuxième instance simultanée.
- Vérifier avec un compte et un bucket de test séparés une lecture des données
  privées existantes, un grant en lecture seule, un grant d’écriture explicite,
  leur révocation et une sauvegarde synthétique relue après reconnexion.

## Stockage et retour arrière

Un changement des seules ressources web du JAR n’exige aucune migration SQL,
des blocs S3 ou des fichiers d’application. Le bucket conserve les blocs avec
`-use-s3 true`. L’état et la configuration locale du serveur restent nécessaires.
L’identité et les formats de données doivent rester compatibles avec la version
précédente. Ne pas lancer deux serveurs sur le même état. Pour une éventuelle
mise à jour amont Java, réévaluer séparément les migrations, les options S3 et
le retour arrière avec une copie d’état et un bucket de test isolés.

Pour une mise en service, conserver l’image précédente, vérifier les transferts,
arrêter proprement le service et sauvegarder l’état local hors Git. Une restauration
des données doit tenir compte des écritures postérieures à la sauvegarde et des
blocs S3 correspondants. Voir [le runbook](RUNBOOK_RELEASE_CYCLE121.md).

## Preuves locales

Le 15 décembre 2026, `python3 -B tools/audit_peergos_permissions.py` a validé
les huit manifestes et celui de la suite. Les suites `tests.test_peergos_suite`,
`tests.phase5.test_peergos_secure_config` et
`tests.phase5.test_peergos_resource_preflight` ont réussi, soit 50 tests.
Le serveur, les données et le bucket de production n’ont pas été interrogés.
Les parcours navigateur et les gardes doivent être vérifiés sur le candidat final.

Sources primaires consultées le 15 décembre 2026
[Applications personnalisées Peergos](https://book.peergos.org/features/apps.html)
et [auto-hébergement avec S3](https://github.com/Peergos/Peergos#usage---self-hosting-with-s3-compatible-blockstore).
