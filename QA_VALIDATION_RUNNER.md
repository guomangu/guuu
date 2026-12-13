# QA — Point d’entrée unifié des validations

## Utilisation

Depuis la racine du dépôt ou n’importe quel autre répertoire :

```sh
python3 -B /chemin/vers/guuu/tools/run_validation.py
```

Depuis la racine du dépôt, la commande courte est :

```sh
python3 -B tools/run_validation.py
```

Le lanceur déroule six suites dans un ordre fixe : Media Center Phase 3,
catalogue des sorties Agenda, les neuf fichiers de test Phase 4, l’ensemble
Preview, un sous-ensemble Phase 5 hermétique et l’audit des permissions
Peergos. Chaque suite est nommée, lancée séparément avec `shell=False` et son
code est affiché. Une erreur de démarrage vaut 127; les autres suites
continuent après un échec; le statut global devient non nul. `Ctrl-C` arrête la
séquence avec le code 130 et conserve dans le bilan les échecs déjà observés.

Pour examiner les options et l’avertissement réseau :

```sh
python3 -B tools/run_validation.py --help
```

## Portée Phase 5 par défaut

La porte d’entrée n’ajoute au jeu de validations locales que les modules dont
les effets sont limités à des mocks et fichiers temporaires :

- `tests.phase5.test_phase5_ingestion_runner` — tous les sous-processus du
  runner sont mockés; vérifie codes de sortie et nettoyage temporaires.
- `tests.phase5.test_public_media_config` — lit `.env.example` et écrit les
  sorties uniquement en répertoires temporaires.
- `tests.phase5.test_peergos_secure_config` — utilise des fichiers dotenv de
  test temporaires et vérifie statiquement la configuration Compose.

`-B` évite la création de fichiers `.pyc`. Le mode par défaut ne lit pas le
`.env` local, n’installe pas de paquet, ne contacte aucun réseau externe ni
service public/de production, Peergos ou S3, et n’invoque pas de commande
Podman/systemd, de sonde cgroup/`ss`, `ffmpeg`/`ffprobe` ou média. Les tests
Preview créent leurs handlers HTTP synthétiques dans le processus sur loopback
et des ports éphémères; il n’y a aucun service long-running. Les tests
Phase 3/4 utilisent des fixtures locales.

Les modules Phase 5 `test_ingest_media.py`, `test_media_resource_caps.py` et
`test_run_peergos_podman.py` sont volontairement exclus du mode par défaut. Le
premier reste derrière le runner d’ingestion existant; les deux autres
peuvent sonder les ressources ou outils système. Les suites sont regroupées
en commande explicite, sans transformer ces exclusions en vérification
implicite.

## Ingestion optionnelle

La commande suivante inclut le runner isolé existant :

```sh
python3 -B tools/run_validation.py --include-ingestion
```

Cette option exécute `tools/test_phase5_ingestion.py` après les suites locales.
Le runner conserve son contrat : il crée un environnement virtuel jetable et
installe le lock test-only; **pip peut devoir joindre un index de paquets sur
le réseau**. Le contrôle Cycle72 n’active jamais cette option implicitement.
L’ingestion est un jeu de tests simulés; ce point d’entrée ne traite aucun
média réel et n’établit pas la compatibilité des codecs.

## Régressions du lanceur

Commande ciblée :

```sh
python3 -B -m unittest -v tests.phase5.test_project_validation_runner
```

Les sept tests vérifient la liste et l’ordre des suites, les neuf fichiers
Phase 4 transmis explicitement, l’exclusion de l’ingestion du plan normal,
l’ajout uniquement après `--include-ingestion`, la racine dérivée de
`__file__` depuis un autre répertoire, `shell=False`, l’ordre séquentiel, la
propagation visible des codes et le comportement Ctrl-C. Aucun vrai processus
de validation n’est lancé par ces régressions.

## Résultats intégrés sur `main`

- `python3 -B -m unittest -v tests.phase5.test_project_validation_runner` :
  **7/7 réussis**.
- `python3 -B tools/run_validation.py` : **6/6 suites PASS**, code global 0.
  P3 **131/131**, calendrier **23/23**, Phase 4 **157/157 sur 9 fichiers**,
  Preview **61/61**, sous-ensemble Phase 5 **23/23**, audit **8/8 manifestes**.
- P3, calendrier et Phase 4 ont aussi été relancés séparément sur `main` :
  **131/131**, **23/23**, **157/157**, sans échec ni skip.
- `python3 -B tools/run_validation.py --help` : PASS; l’aide mentionne
  explicitement l’opt-in ingestion et le risque réseau de pip, et précise
  l’usage de listeners synthétiques loopback pour Preview.

L’option `--include-ingestion` n’a pas été utilisée; pip et l’index de paquets
n’ont donc pas été sollicités par ce passage. Les tests Preview utilisent
uniquement des handlers HTTP synthétiques sur loopback/ports éphémères; aucune
requête vers un réseau public, la production, Peergos ou S3 n’a été faite, et
aucun service externe ou long-running n’a été contacté. L’utilisateur a
autorisé pour un futur inventaire une découverte passive en lecture seule de
ses deux téléviseurs UHD; l’association, l’ouverture de session, les commandes
et le cast restent interdits. Ce cycle n’a effectué aucun scan LAN ni aucune
découverte. Aucune décision d’architecture Cast n’est prise par ce cycle.

Ces validations hermétiques n’établissent pas la disponibilité de `guuu.fr`,
l’authentification, les grants, le stockage Peergos/S3, les codecs ou un
fonctionnement en production.
