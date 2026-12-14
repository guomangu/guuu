# QA Cycle 103 — refuser les JSON privés trop gros avant allocation

## Changement intégré

`PeergosClient.writeData()` mesurait auparavant les octets après avoir appelé
`JSON.stringify()`. Un document trop gros créait donc sa chaîne complète avant
le refus. Le préflight compte la longueur UTF‑8 JSON exacte avant la
sérialisation et l’écriture réseau. Au premier dépassement, `writeData()` refuse
avec `PRIVATE_DATA_TOO_LARGE`; aucun stringify complet et aucun PUT ne sont
effectués.

Les valeurs plain JSON acceptées conservent leur représentation JSON
existante : ordre d’énumération, `undefined`/fonction/symbol omis dans les
objets et transformés en `null` dans les tableaux, `NaN`/infinis en `null`,
échappements JSON, Unicode et surrogates isolés. Le parcours est borné à 64
niveaux et 500 000 nœuds/propriétés et s’arrête sans construire un tableau de
toutes les clés d’un objet. Il échoue fermé pour les getters, `toJSON`, BigInt,
cycles, prototypes personnalisés et formes non prises en charge. Ces limites
restreignent une extension des valeurs arbitraires de `JSON.stringify()` : les
catalogues et stores produits par l’application utilisent des données JSON
plain. Le mock conserve le format et les routes existants.

Les audits backend et DB sont en lecture seule : le serveur Preview valide déjà
les corps JSON et effectue des écritures atomiques; aucune migration ni
modification serveur n’est nécessaire. Cette observation du mock ne prouve pas
un plafond de stockage équivalent dans Peergos réel.

## Références primaires

- [MDN — `JSON.stringify()`](https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Global_Objects/JSON/stringify) : ordre/visite des propriétés et conversions des valeurs JSON.
- [MDN — `TextEncoder.encodeInto()`](https://developer.mozilla.org/en-US/docs/Web/API/TextEncoder/encodeInto) : piste d’encodage natif examinée, non utilisée dans le code livré.

Aucun code externe, CDN ou dépendance n’est ajouté.

## Validation automatisée sur main

- `node --test peergos-mediacenter/tests/phase3.test.cjs` : **235 tests passés, 0 échec, 0 ignoré** (90 tests de premier niveau).
- `python3 tools/run_validation.py` : **6/6 suites PASS**.
- `node --check peergos-mediacenter/assets/js/peergos-client.js` : PASS.
- `node --check peergos-mediacenter/tests/phase3.test.cjs` : PASS.
- `git diff --check` : PASS.

Les tests vérifient les octets exacts pour Unicode et échappements, les
payloads acceptés et refusés, les valeurs non prises en charge, les limites de
profondeur/propriétés, le Proxy à énumération hostile, l’absence de stringify
complet au dépassement et **0 PUT** sur les refus. Le diagnostic synthétique
CPU est informatif et sans seuil temporel.

## Coût CPU et mémoire — mesures synthétiques

Sur un catalogue de **4 660 011 octets UTF‑8**, après un échauffement et trois
itérations, le coût CPU était de **63 389 µs** au total pour stringify+compteur
legacy et **464 548 µs** pour préflight+stringify+mock PUT, soit **7,33×** et
environ **155 ms CPU par écriture** sur cette machine. Il s’agit d’un
microbenchmark synthétique, pas d’une mesure wall-clock universelle; aucun
seuil n’est imposé. L’écriture reste synchrone et peut momentanément bloquer
l’interface. Les écritures du catalogue et de progression sont ponctuelles.

Dans un essai séparé de dépassement, la fixture sérialisée faisait **8 388 651
octets** face à une limite de 8 MiB. Après GC, le chemin legacy qui retenait la
chaîne complète montrait un delta heap de **16 771 048 octets**; le préflight
refusé montrait **16 368 octets**, `PRIVATE_DATA_TOO_LARGE` et **0 PUT**. C’est
une différence de heap retenu après GC, pas un profil de pic RSS; l’essai ne
prouve donc pas à lui seul un plafond de mémoire système.

Une préflight coopérative asynchrone n’est pas retenue ici : céder la main
permettrait à l’objet d’être modifié entre son comptage et `JSON.stringify()`.
Figer ou copier intégralement les structures introduirait une nouvelle
allocation et demanderait une garantie supplémentaire. La prochaine
optimisation devra maintenir une représentation stable tout en réduisant le
blocage du fil UI et comparer le coût CPU sur les mêmes fixtures.

## BrowserOS Neo et limites

- **Statut : NON EXÉCUTÉE, non requise pour ce jalon.** Aucun changement UI;
  tous les contrôles sont automatisés sur fixtures synthétiques.
- Aucun serveur preview, runtime Peergos, grant réel, S3, secret, domaine,
  appareil ou média utilisateur n’a été utilisé.
- Les corps JSON, plafonds et écritures atomiques de Preview sont mockés; un
  contrat de taille équivalent côté Peergos réel n’est pas établi.
- Le préflight évite de matérialiser une chaîne JSON qui serait rejetée, mais
  ne constitue pas un quota du heap/RSS du navigateur.

## Priorisation

Impact **I=8**, alignement **A=10**, effort **E=3**, score **S=26,7**. Le gain
principal est le refus avant l’allocation de la chaîne JSON hors budget; le
trade-off mesuré est une hausse CPU importante et un blocage synchrone de
l’interface pendant le comptage.
