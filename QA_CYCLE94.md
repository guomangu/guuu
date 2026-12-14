# QA Cycle 94 — scan Podcaster global et borné

## Constat

Le scan précédent lançait une traversée par grant avec `Promise.all`; ses
plafonds de dossiers et de pistes pouvaient donc se multiplier avec les
grants. Le parcours transformait aussi certaines erreurs de grant en liste
vide et publiait le résultat partiel. Les réponses et l’état privé étaient
lus sans limite de taille, tandis que la bibliothèque entière devenait des
nœuds DOM en une fois.

## Changements intégrés

- Scans de grants exécutés séquentiellement sous un budget unique, avec un
  seul scan actif. Grants, dossiers directs, listes et pistes sont plafonnés;
  limites exactes acceptées, dépassements refusés sans remplacer la
  bibliothèque précédente. Une réponse de listing illisible ou invalide après
  un grant précédent échoue le scan complet. Les métadonnées individuelles
  invalides/trop grandes gardent le fallback du nom du fichier; un dépassement
  du budget cumulatif interrompt le scan.
- Plafonds globaux : **800 grants**, **800 dossiers**, profondeur **12**,
  **5 000 pistes**, par listing **10 000 fichiers / 5 000 sous-dossiers**.
  La limite de grants correspond à celle des dossiers : chaque grant valide
  demande au moins une lecture de dossier racine.
- Les réponses grants sont plafonnées à **256/256/512/768/1 024 Kio** selon le
  profil mémoire (`unknown`, ≤2, ≤4, ≤8, >8 Gio), hard cap **1 Mio**. Chaque
  listing vaut **4/4/4/6/8 Mio**, hard cap **8 Mio**. L’état vaut
  **4/4/4/6/8 Mio**, hard cap **8 Mio**. Les métadonnées ont un maximum de
  **4 Mio par sidecar**. Le budget partagé listing + métadonnées vaut
  **8/8/16/24/32 Mio** par scan, hard cap **32 Mio**.
- Les tailles sont comptées depuis des flux `Response.body` en UTF‑8 strict;
  `Content-Length` n’est qu’un précontrôle, les octets reçus font foi. Les
  réponses dépassant leur plafond sont annulées. Pour grants, listings et
  état, absence de flux, UTF‑8/JSON invalide, profondeur supérieure à **32**
  (ou **16** pour un sidecar) et plus de **8 192 blocs** font échouer le
  chargement ou le scan. Une erreur isolée de sidecar garde son fallback média;
  le plafond cumulatif, lui, interrompt le scan entier.
- L’état de lecture conserve au plus **5 000 livres**, **100 signets par
  livre**, notes de **300 caractères** et chapitres inchangés (maximum 100).
  L’écriture estime l’état item par item, refuse le dépassement avant PUT et
  ne tronque jamais l’état.
- L’interface ne rend que **50 pistes par page**. Le filtre revient à la
  première page; les boutons Précédent/Suivant sont natifs, nommés et désactivés
  aux limites. Le statut annonce page et nombre de résultats.

Les profils reposent sur `navigator.deviceMemory`, qui reste un indice grossier
de mémoire totale et ne mesure ni la RAM libre ni le heap disponible. Les caps
réduisent le travail et les allocations de réponse, mais ne garantissent pas
l’absence de pression mémoire du navigateur ou du système.

## Audit backend et stockage

Les audits backend et DB sont restés en lecture seule. La Preview API plafonne
son `audiobooks-state.json` à **1 Mio** avec remplacement atomique, mais ce
comportement ne décrit pas le stockage privé d’un serveur Peergos réel. La
documentation Peergos décrit les routes de grants/listings sans garantir la
pagination ou un plafond de réponse; la défense est donc côté client. Aucun
changement backend, DB ou migration n’était justifié.

## Validation automatisée

- `node --test peergos-phase4-tests/phase4.test.cjs` : **78/78 PASS**.
- `python3 tools/run_validation.py` : **6/6 suites PASS**, code 0.
- `node --check` sur `peergos-podcaster/assets/js/app.js` et
  `peergos-phase4-tests/phase4.test.cjs` : PASS.
- `git diff --check` : PASS.
- Les tests couvrent les 5 000 pistes avec DOM limité à 50, filtre et
  pagination, limites exactes et +1, 800/801 grants, traversée globale de 800
  dossiers, profondeur, erreurs de grants multiples et préservation de
  l’ancien catalogue, Content-Length absent/sous-estimé, flux invalides,
  annulation, réponses fragmentées, budgets d’état et de sidecars, aucun PUT
  après échec et dépassement cumulatif.

## Revue navigateur et limites

- **BrowserOS : BLOQUÉE / NON EXÉCUTÉE.** URL de preview ciblée :
  `https://guuu.fr/`. L’ancien HTTP 521 était déjà connu; aucune nouvelle
  requête ou navigation n’a été faite. Les parcours pagination/filtre ne sont
  donc pas observés visuellement et aucune capture n’est disponible.
- Aucun service Preview/Peergos n’a été démarré. Aucun grant réel, stockage S3,
  secret ou média utilisateur n’a été lu ou modifié. Les tests emploient des
  flux et données synthétiques; ils ne démontrent pas le contrat runtime d’un
  serveur Peergos.
- Référence du contrat Peergos : [Custom Apps](https://book.peergos.org/features/apps.html).
  Aucun code externe n’a été repris.
