# QA Cycle 39 — Bornes des numéros racine du sidecar

Date : 2026-12-13

## Résultat

Le validateur runtime de `_validated_metadata` applique les limites du schéma
aux champs racine facultatifs `trackNumber` (1–9999) et `discNumber` (1–999).
Il refuse les booléens, `null` explicite, flottants, chaînes, conteneurs,
valeurs nulles/négatives et valeurs au-dessus des maxima. Les champs absents
restent facultatifs. Les bornes exactes sont acceptées.

Le chemin d’append conserve les sidecars legacy valides. Une valeur racine
legacy invalide est refusée avant publication d’une nouvelle piste; le sidecar
existant et les octets source restent inchangés. Le builder n’écrit plus de
`null` racine lorsque la première piste n’a pas de numéro, ce qui préserve les
ajouts valides sans numéro optionnel.

Le scanner frontend applique déjà les mêmes bornes aux numéros racine et aux
entrées `tracks`; aucun changement UI n’a été requis.

## Vérifications automatisées

Après fusion sur `main` :

- `python3 -m unittest tests.phase5.test_ingest_media -v` — **51/51 réussis**.
- `python3 -m py_compile ingest-media.py tests/phase5/test_ingest_media.py` — réussi.
- `git diff --check HEAD^..HEAD` — réussi.

Les deux tests ciblés du worker tests ont également réussi (**2/2**). Ils
couvrent les limites minimales et maximales, les types invalides et le refus
d’append depuis un sidecar legacy hors plage sans altérer la source ni publier
de fichier média.

`BENCHMARKS.md` consigne l’audit et le choix ciblé : I6/A9/E2/S=27. Un
validateur Draft 2020-12 épinglé reste un candidat secondaire à évaluer
séparément (I6/A9/E4/S=13,5).

## Limites de validation

Les tests utilisent des métadonnées et fichiers synthétiques. Aucun média
utilisateur, `.env`, FFmpeg réel, appel réseau, serveur Peergos, bucket S3 ou
stockage distant n’a été utilisé. Le validateur Draft 2020-12 complet n’a pas
été exécuté dans ce jalon. BrowserOS n’était pas requis, car aucune interface
n’a changé.

Le statut de Cycle 39 dans `ROADMAP.md` reste `IN_PROGRESS` pour le checkpoint
de l’orchestrateur principal.
