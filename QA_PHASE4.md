# QA — Phase 4 : applications complémentaires (lot initial)

## Portée actuelle

Ce rapport couvre uniquement les deux premières applications intégrées :
`peergos-pdf-studio` et `peergos-kanban`. Les applications restantes de la
phase — Clip Studio, Agenda, Podcaster, Comic Reader et Wiki — ne sont pas
encore intégrées et ne sont donc pas déclarées validées ici.

Les tests utilisent Node.js intégré et `node:assert`, `node:test` et `node:vm`/
`require`; aucune dépendance de test externe n'est ajoutée.

## Contrôles

- Les manifests de PDF Studio et Kanban sont contrôlés pour la version de
  schéma, les longueurs/formats Peergos, les permissions et le placeholder vide
  de `.kanban`.
- Les scripts, feuilles de style et ressources référencées sont locaux; les
  tests recherchent les références CDN évidentes, `eval` et l'insertion
  `innerHTML`.
- Le bundle `pdf-lib@1.17.1` est vérifié par SHA-256 et confronté aux notices
  incluant l'intégrité de registre et les licences des dépendances déclarées.
  Un smoke test utilise le bundle local pour créer, fusionner, supprimer,
  pivoter, sauvegarder et relire un PDF en mémoire.
- Les intégrations vérifient les routes Peergos documentées de sélection,
  lecture de chemins retournés par le picker, données privées et dialogue de
  sauvegarde. Ces tests statiques ne valident pas les réponses d'un serveur.
- Le Kanban utilise du rendu DOM textuel et valide les tableaux avant stockage;
  le fixture `.kanban` est analysé comme JSON.

## Exécution

À lancer depuis la racine du dépôt `guuu` :

```sh
node --test peergos-phase4-tests/phase4.test.cjs
for f in peergos-pdf-studio/assets/js/*.js peergos-kanban/assets/js/*.js; do node --check "$f"; done
git diff --check
```

Résultats exécutés dans le worktree QA sur la révision actuelle :

- `node --test peergos-phase4-tests/phase4.test.cjs` : 6 tests réussis, 0 échec.
- `node --check` sur les scripts PDF/Kanban et le fichier de test : succès.
- `git diff --check` : succès, aucune sortie.

Ils ne couvrent que ce lot initial.

## Limites

- Aucun serveur Peergos ni compte de test n'est disponible ici : le picker,
  lecture d'un fichier sélectionné, `/data/`, `/save/` et les permissions ne
  sont pas testés en runtime.
- Le picker PDF est appelé un fichier à la fois, car le contrat documenté
  garantit un chemin sélectionné par appel, pas une sélection multiple.
- Aucun parcours navigateur, CSP réelle ni comportement offline en sandbox n'a
  été vérifié.
