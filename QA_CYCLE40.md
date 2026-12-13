# QA Cycle 40 — Validation formelle du schéma metadata

## Résultat

La dépendance de validation est épinglée pour les tests uniquement. Le schéma
Draft 2020-12 est vérifié avec `Draft202012Validator.check_schema`, puis le
validateur examine les sidecars réellement écrits par le pipeline. L’audit a
mis au jour des écarts de bornes entre quelques producteurs et le schéma; les
producteurs ont été alignés sur les limites publiées. Aucune dépendance
`jsonschema` n’est importée dans le CLI de production.

## Sorties et corrections vérifiées

Des fichiers synthétiques minuscules ont produit puis validé sur disque les
sidecars film, série, épisode, musique à deux pistes, musique legacy avant et
après append, audiobook et comic. Le pipeline vidéo, les probes, les extractions
de sous-titres et TMDb étaient simulés; aucune vidéo ni aucun service réel
n’ont été lancés.

Les régressions ajoutées démontrent maintenant que :

- saison `0` et `999`, épisode `1` et `9999` restent valides; les saisons au-delà
  de `999` et les épisodes au-delà de `9999` sont refusés avant toute sortie;
- `English` devient `lang: eng` avec le libellé `English`, et les régions
  comme `en-us` sont canonicalisées en `en-US`; les tags inconnus utilisent
  `und` avec un libellé assaini;
- plus de 32 pistes SRT sont refusées avant transcodage et extraction;
- `overview`, `credits.text`, `volumeNumber` et `pageCount` respectent leurs
  limites exactes; les valeurs hors limites sont rejetées avant copie;
- les limites acceptées sont validées par Draft 2020-12. Le minimum de
  `volumeNumber` est désormais `1`, car le producteur runtime refusait déjà
  `0`; les sorties valides ne changent pas.

Un sidecar musique legacy sans liste `tracks` et le sidecar résultant d’un
append ont également été validés. Les sources synthétiques sont restées
intactes, et les erreurs de métadonnées n’ont publié ni fichier média ni
sidecar.

## Formats de date

JSON Schema traite `format` comme une annotation par défaut. Le test active
uniquement `FormatChecker(formats=["date"])`: une date réelle comme
`2024-02-29` est acceptée et `2024-02-30` rejetée. Le validateur runtime
rejette aussi cette dernière. Les tests ne prétendent pas activer les formats
`uri` ou `date-time`; leurs checkers optionnels ne sont pas installés et ces
formats restent des annotations dans cette configuration.

## Dépendance et validations

Installation isolée exécutée depuis la racine du dépôt :

```sh
python3 -m venv /tmp/guuu-cycle40-venv
/tmp/guuu-cycle40-venv/bin/python -m pip install --disable-pip-version-check -r tests/requirements-schema-test.txt
```

Le fichier verrouille `jsonschema==4.26.0` et ses quatre dépendances
transitives. `pip check` ne signale aucune dépendance cassée. Les wheels ne
sont pas verrouillées par empreinte; cette limite est détaillée dans
`BENCHMARKS.md`.

Validations sur `main` après intégration :

- `/tmp/guuu-cycle40-venv/bin/python -m unittest tests.phase5.test_ingest_media -v` — **59/59 réussis**.
- `python3 -m py_compile ingest-media.py tests/phase5/test_ingest_media.py` — réussi.
- `git diff --check 8bfa0b0..HEAD` — réussi après intégration du présent rapport.
- `Draft202012Validator.check_schema` et les validations de sidecars — réussis dans la suite ci-dessus.

### Suite Phase 5 auxiliaire

Une découverte plus large de `tests/phase5`, avec la classe
`CgroupIntegrationTests` exclue pour éviter les essais cgroup/FFmpeg réels,
a donné **146 tests, 2 ignorés, 1 échec**. L’échec est distinct du Cycle 40 et
reproduit sur le test isolé :

```sh
/tmp/guuu-cycle40-venv/bin/python -m unittest discover -s tests/phase5 -p test_media_resource_caps.py -k runtime_headroom_drop -v
```

`HostMemoryGateTests.test_runtime_headroom_drop_kills_and_confirms_scope_inactive`
fournit deux échantillons mémoire seulement. Après le précontrôle, le second
est lu pendant l’attente du budget CPU initial, avant tout démarrage de
processus. La valeur de `536870911` octets est déjà sous les `805306368` octets
requis (plafond de `268435456` octets plus réserve de `536870912` octets); le
code refuse donc le lancement avec le message pré-lancement, alors que le test
attend un message d’arrêt runtime. Aucun `systemd-run`, FFmpeg ni scope de
traitement n’a été lancé par ce cas. Le code `run_program` et ce fichier de
test n’ont pas été modifiés dans le Cycle 40. Le suivi séparé est coté dans
`BENCHMARKS.md`; ce résultat ne change pas le **59/59** du module d’ingestion
et ne permet pas de déclarer toute la suite Phase 5 verte.

## Portée d’interface et limites

La revue frontend en lecture seule n’a trouvé aucun consommateur UI du
validateur test-only; le scanner garde ses chemins legacy et aucun changement
UI n’est requis. BrowserOS n’est pas requis pour ce cycle CLI/schéma sans
changement d’interface.

Les cas résiduels de conformité différentielle entre champs optionnels sont
consignés comme backlog scoré dans `BENCHMARKS.md`. Aucun média utilisateur,
fichier `.env`, FFmpeg réel, Peergos, S3 ou réseau produit n’a été utilisé.
