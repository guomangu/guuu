# QA Cycle 105 — audit du coût CPU du préflight JSON

Date : 14 décembre 2026

## Décision

**NO-GO pour retirer ou affaiblir le préflight actuel.** L’audit n’a pas
identifié de remplacement démontré à la fois plus rapide, exact et aussi sûr
pour la mémoire. `JSON.stringify()` avant vérification matérialiserait un corps
hors budget complet avant de pouvoir le refuser. Le préflight garde également
les protections contre getters, `toJSON`, prototypes personnalisés, cycles,
profondeur/nombre de nœuds excessifs et les limites UTF‑8 adaptatives. Aucun
code produit, schéma ou service n’a changé.

## Diagnostic CPU synthétique

La fixture de catalogue contient **4 660 011 octets JSON UTF‑8**. Après un
échauffement, trois écritures par chemin ont mesuré avec `process.cpuUsage()` :

- ancien chemin `JSON.stringify()` + comptage UTF‑8 : **60 847 µs CPU** au
  total, soit environ **20,3 ms par écriture**;
- `writeData()` actuel (préflight + `JSON.stringify()` + `fetch` simulé) :
  **468 389 µs CPU** au total, soit environ **156,1 ms par écriture**.

Un diagnostic indépendant de deux itérations a mesuré environ **20,8 ms**
contre **142,6 ms** par écriture pour la même taille, et **1,8 ms** contre
**20,9 ms** sur une fixture de **466 011 octets**. Les variations entre runs
confirment que ces chiffres sont indicatifs; aucun seuil temporel n’est imposé.
Ils concernent des objets synthétiques, Node.js et un `fetch` simulé, pas un
navigateur ou un runtime Peergos. Ils mesurent le temps CPU du processus, pas
une part globale du CPU de la machine.

Le préflight reste synchrone et peut bloquer le fil UI autour de 150 ms pour la
grande fixture dans cet environnement. Ce coût est conservé afin de refuser un
payload oversized avant l’allocation d’une chaîne JSON complète. Reprendre
l’optimisation lorsqu’un candidat fournit une preuve d’exactitude JSON/UTF‑8,
des régressions sécurité conservées, un meilleur coût CPU et une mémoire
temporaire toujours plafonnée.

## Contrats et validations

- Audits `worker_backend` et `worker_db` : Preview limite les corps JSON à
  **1 Mio**, valide les formes attendues et écrit atomiquement; cela ne prouve
  pas les limites du runtime Peergos réel. Aucun changement backend ou base de
  données n’est requis.
- Phase 3 : **235/235 PASS**.
- `python3 tools/run_validation.py` : **6/6 suites PASS**.
- `node --check` sur `peergos-client.js` et `phase3.test.cjs` : PASS.
- `git diff --check` : PASS.
- BrowserOS non requise, aucune interface modifiée. Aucun runtime Peergos,
  grant, S3, secret, appareil ou média utilisateur n’a été touché.
