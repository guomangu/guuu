# QA Cycle 104 — snapshots immuables de progression

Date : 14 décembre 2026

## Cause et correction

`queueProgressSave()` créait une chaîne JSON complète, la reparcourait avec
`JSON.parse()`, puis remettait l’objet cloné au client Peergos, qui doit encore
préflighter et sérialiser le corps du PUT. Le même clone était recréé lors des
retries. Pour un checkpoint périodique, ces deux traversées et allocations
étaient superflues.

La file garde maintenant une référence vers l’état courant de progression. Le
code conserve le single-flight, les mises à jour pending fusionnées au dernier
checkpoint, les erreurs visibles et le retry. `state.progress` est remplacé
par de nouveaux objets : le chargement/retry prend le résultat de
`mergeLocalProgress()`, et `persistProgress()` remplace la racine, la map
`items` et l’entrée concernée. Les snapshots déjà envoyés ne sont donc pas
mutés par les événements suivants.

Le contrat d’écriture reste inchangé : `writeData()` valide et sérialise
synchroniquement le corps JSON avant son premier `await` réseau. Le JSON
persisté garde la forme `{ "items": { ... } }`.

## Validation

- Phase 3 : **235/235 PASS** sur `main` avec `node --test
  peergos-mediacenter/tests/phase3.test.cjs`.
- `python3 tools/run_validation.py` : **6/6 suites PASS** (Phase 3, catalogue
  Agenda, Phase 4, Preview, Phase 5 et audit des permissions Peergos).
- `node --check` sur `app.js` et `phase3.test.cjs` : PASS.
- `git diff --check` : PASS.
- Les tests vérifient l’identité de la référence passée à `writeData`, la
  stabilité d’un PUT en vol pendant plusieurs checkpoints, la coalescence du
  dernier checkpoint (44 s), ainsi que le maintien du checkpoint 31 après un
  échec de relecture et la réussite du retry au checkpoint 42.
- Audits backend/DB : aucun changement serveur ou schéma requis. Le client
  sérialise avant son premier await; Preview impose `{items: dict}` et écrit
  atomiquement. Le plafond de corps Preview de 1 Mio ne prouve pas celui du
  runtime Peergos.

## Mesure synthétique

Fixture de 5 000 entrées, 645 314 octets JSON UTF-8. Dix captures historiques
`JSON.stringify()` + `JSON.parse()` ont consommé environ **50 ms CPU** au total.
Une mesure distincte de 100 000 affectations de référence a consommé environ
**3 ms CPU**; les nombres d’itérations diffèrent, donc aucun ratio de vitesse
n’est revendiqué. Après GC, la chaîne et le clone retenaient environ **1,85 Mo**
supplémentaires, contre environ **144 octets** pour la référence. Ce résultat
est du heap retenu sur une fixture locale, pas le pic RSS ni une mesure réseau.

Le PUT réel conserve son préflight et son `JSON.stringify()` pour produire le
corps réseau. Le gain porte sur la copie intermédiaire évitée avant cet appel;
aucun seuil temporel n’est imposé.

## BrowserOS et limites d’environnement

Ce jalon ne change pas l’interface et ne demande pas de revue UI. À la demande
de l’orchestrateur, le fil QA a vérifié la liste BrowserOS en lecture seule :
les outils BrowserOS sont attachés à ce nouveau fil, mais aucun onglet guuu ou
preview du projet n’était déjà ouvert. Aucun onglet n’a été créé, aucune page
n’a été visitée et aucun snapshot n’a été pris. Le fil parent n’expose toujours
pas ces outils; ce constat ne constitue pas une revue du produit.

Aucun runtime Peergos, grant réel, bucket S3, secret, domaine public, téléviseur
ou média utilisateur n’a été touché. Le stockage et le streaming sur une
instance Peergos réelle restent non vérifiés.
