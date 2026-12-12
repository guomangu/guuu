# Cycle 29 — tests de staging indépendants de la configuration locale

## Objectif et limites

Le groupe `StagingTests` de `tests/phase5/test_ingest_media.py` est désormais
exécutable sans charger la configuration locale implicite. Il ajoute des limites
synthétiques explicites et nettoie les patchs à la fin de chaque test. Les
fixtures sont synthétiques et temporaires; `ffprobe` est mocké, sans exécuter le
binaire réel.

Le contrôle ne couvre aucun test de cgroup ou de charge, runner Podman,
FFmpeg/ffprobe réel, média utilisateur, service, réseau, API, bucket ou état
Peergos. Aucun autre hôte ou domaine n'est consulté. Aucune modification du
comportement de production n'est incluse.

## Commit et environnement

- Commit exact exporté par `git archive HEAD` :
  `ee570e265e7e87b807334cdce0aca03ee3af9774`.
- L'archive a été extraite dans un `TemporaryDirectory`; aucun `.env` n'est
  présent dans l'export.
- Le contrôle d'absence de `.env` s'est limité à vérifier son existence; aucun
  contenu n'a été ouvert ou inspecté. L'audit du chemin testé confirme que le
  patch remplace le loader implicite de limites, donc le test n'ouvre pas le
  `.env` racine.
- `git archive` exporte le commit suivi et ne transporte pas les fichiers
  locaux ou ignorés.
- Le dépôt principal a été avancé au même commit de code `ee570e2` avant la
  seconde exécution.

## Résultats

Les commandes ci-dessous sont lancées depuis `tests/phase5` dans chaque arbre.

| Arbre | Commande | Résultat |
|---|---|---:|
| Export vierge du commit `ee570e265e7e87b807334cdce0aca03ee3af9774` | `python3 -B -m unittest test_ingest_media.StagingTests -v` | PASS, 18/18 |
| Main au même commit de code `ee570e2` | `python3 -B -m unittest test_ingest_media.StagingTests -v` | PASS, 18/18 |
| Export vierge, suite Phase 5 sûre complète | `python3 -B -m unittest -v test_public_media_config test_peergos_secure_config test_ingest_media.StagingTests` | PASS, 31/31 |
| Main synchronisé au même commit, suite Phase 5 sûre complète | `python3 -B -m unittest -v test_public_media_config test_peergos_secure_config test_ingest_media.StagingTests` | PASS, 31/31 |

Le décompte concorde entre archive et main. La suite combinée Phase 5 sûre
compte 31 tests (2 publics + 11 configuration Peergos + 18 staging) dans les
deux arbres. `QA_CYCLE28.md` a été actualisé pour refléter cette extension.

## Contrôles et exclusions

Les 18 tests sélectionnés manipulent des octets de fixture synthétiques dans des
fichiers temporaires; les appels à `ffprobe` sont mockés. Aucun binaire FFmpeg ou
ffprobe réel, cgroup, runner Podman, service, réseau ou média utilisateur n'est
utilisé. Les tests de resource caps, de runner Podman et les autres méthodes de
`test_ingest_media.py` restent exclus. Aucun `.env` local ni fichier ignoré n'a
été ouvert ou écrit.

## BrowserOS Neo

Revue limitée à `https://guuu.fr/` dans l'onglet existant, en lecture seule et
sans interaction. Onglet titré « Peergos »; URL `https://guuu.fr/`. Les libellés
visibles, dans l'ordre rapporté, sont « Connexion », « Mirror », « Inscription »,
« Rester connecté » et « Connexion ». Aucune interaction n'a été effectuée;
aucun formulaire n'a été touché. Aucun autre host ou domaine n'a été visité.

Aucune API, bucket, donnée ou état Peergos, service, vidéo ou musique utilisateur
n'a été consulté ou modifié.

## Benchmark et licence

La référence de pratique est la documentation officielle Python sur
[`unittest.mock.patch`](https://docs.python.org/3/library/unittest.mock.html#patch)
et le nettoyage garanti avec
[`TestCase.addCleanup`](https://docs.python.org/3/library/unittest.html#unittest.TestCase.addCleanup).
La licence officielle Python est la
[Python Software Foundation License Version 2](https://docs.python.org/3/license.html).
Aucun code n'est repris et aucune dépendance n'est ajoutée. Estimation : I=8,
A=10, E=2, S=40; voir `BENCHMARKS.md`.
