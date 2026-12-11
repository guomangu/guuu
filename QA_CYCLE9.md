# QA Cycle 9 — Fallback codec et chemin local FUSE

## Portée et preuves

Le Media Center garde la lecture HTML5 et les sous-titres VTT. `MediaError.code`
4 affiche un message codec distinct et révèle le panneau FUSE; les codes 2
(réseau), 3 (décodage), 1 (lecture interrompue) et inconnu gardent des messages
distincts sans révéler ce panneau. Un chemin absolu POSIX ou Windows peut être
configuré et conservé dans le `localStorage` du navigateur sous la clé
`guuu.media-center.fuse-mount-root.v1`. La composition rejette chemins relatifs,
segments `.`/`..`, séparateurs dangereux et caractères de contrôle. Le bouton
Copier annonce son résultat et conserve une sortie sélectionnable si la
Clipboard API est absente ou refusée. L'interface précise que le navigateur ne
peut pas ouvrir directement VLC/MPV.

Le scanner tolère maintenant l'absence ou l'invalidité de `metadata.json` et
produit `subtitles: []`; la régression ne fournit que
`synthetic-unsupported-codec.mkv`, sans sidecar. Un test preview séparé confirme
que l'API simule ce nom de fichier sous le grant de lecture seule, avec le MIME
`application/octet-stream`, un contenu explicatif synthétique inférieur à 128
octets et aucune donnée PDF. Aucun vrai média n'est fourni par cette fixture.

La revue comparative de VLC.js et les références officielles sont consignées
dans [`BENCHMARKS.md`](BENCHMARKS.md). Aucun bundle VLC.js ni code externe n'est
ajouté. Le résultat ne permet pas de confirmer l'existence d'un montage FUSE,
ni de lancer ou tester une application desktop.

## Tests automatisés

Commandes exécutées dans le worktree tests après synchronisation à `59d415a` :

| Commande | Résultat |
|---|---|
| `node --test peergos-mediacenter/tests/phase3.test.cjs` | PASS, 25/25 assertions (21 tests, 4 sous-cas) |
| `node --test peergos-phase4-tests/phase4.test.cjs` | PASS, 27/27 |
| `python3 -B -W error::ResourceWarning -m unittest discover -s tests/phase5 -v` | PASS, 29/29 |
| `python3 -B -W error::ResourceWarning -m unittest discover -s tests/preview -v` | PASS, 34/34 |
| `node --check` sur les fichiers `*.js` et `*.cjs` | PASS, 20 fichiers |
| Compilation Python en mémoire de tous les `*.py` | PASS, 8 fichiers |
| `git diff --check` | PASS |

P3 vérifie la validation des chemins, la composition de chemin POSIX/Windows,
le stockage local sans appel Peergos, les noms et annonces accessibles, la
sélection manuelle de la sortie, le mapping d'erreur, la conservation de la
progression au moment d'une erreur et l'arrêt du timer de sauvegarde. Ces tests
exécutent le code en VM ou inspectent le balisage; ils ne remplacent pas le
parcours navigateur.

## Revue BrowserOS Neo

Statut à la rédaction : **EN ATTENTE DE LA REVUE DE L'ORCHESTRATEUR**. Les
vérifications prévues sont l'erreur synthétique code 4, l'enregistrement de la
racine FUSE, le chemin final, la copie et son repli de sélection, un cas de
traversal invalide, les erreurs réseau/décodage et la console. L'onglet existant
sur `https://guuu.fr` doit être réutilisé; l'API ne doit être sollicitée que
sur `https://api.guuu.fr`.

Cycle 9 ne déclenche aucun scan réel, ne choisit aucun dossier et n'écrit pas
dans Peergos. Les tests preview utilisent l'état temporaire isolé. Le fichier
MKV utilisateur n'a pas été ouvert, lu, copié, transféré ni routé.

## Limites et validation finale reportée

- Les routes et la fixture sont simulées; aucun compte ou stockage Peergos réel
  n'est utilisé.
- Le navigateur ne peut ni ouvrir VLC/MPV ni confirmer la présence du montage
  FUSE local.
- La copie via Clipboard API dépend du contexte sécurisé et de la permission;
  l'interface fournit un champ sélectionnable comme solution de secours.
- Le transfert du MKV vers Peergos puis la lecture en streaming de l'objet
  stocké reste un critère final après intégration des parcours de toutes les
  apps. Il n'est pas testé dans ce cycle.
