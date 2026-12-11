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

Commandes exécutées sur main `b4d6600` :

| Commande | Résultat |
|---|---|
| `node --test peergos-mediacenter/tests/phase3.test.cjs` | PASS, 26/26 assertions (22 tests, 4 sous-cas) |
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

Statut : **PASS**. La revue a réutilisé l'onglet 13 déjà ouvert à
`https://guuu.fr/?cycle9=codec-fallback`; les appels API sont passés seulement
par `https://api.guuu.fr`.

| Parcours | Résultat observé |
|---|---|
| Scan en lecture seule | Après un clic explicite sur Scanner, le grant preview a exposé un seul média vidéo synthétique non pris en charge. Aucun dossier réel ni scan Peergos n'a été utilisé. |
| Lecture et erreur codec | Cliquer Lire a affiché le contrôle vidéo natif en échec, le titre « Ce format n’est pas pris en charge par le navigateur » et le panneau FUSE associé au code 4. |
| Racine FUSE et chemin | `/mnt/guuu-cycle9` a été accepté et enregistré localement. Le chemin composé attendu était `/mnt/guuu-cycle9/Preview/synthetic-unsupported-codec.mkv`; le champ de sortie est resté masqué après la copie. |
| Copie | Seul le message a été observé : « Chemin copié. Ouvrez-le manuellement dans VLC ou MPV sur le même appareil. » Le contenu du presse-papiers n'a pas été relu. |
| Chemin invalide | `/mnt/../etc` a produit l'erreur de validation et désactivé Copier. |
| Console | `BrowserOS read(format="console")` : 0 erreur, 0 avertissement. |

HTTPS a permis à la Clipboard API de réussir; le repli de sélection manuelle
n'a donc pas été déclenché dans BrowserOS, mais P3 le couvre par inspection et
régression ciblée. Les codes réseau 2 et décodage 3 sont couverts par les tests
du helper, sans fixture ni injection UI distincte.

Le clic Scanner a créé uniquement `catalog.json` dans l'état temporaire. Après
la revue, la clé localStorage de test a été supprimée, `/tmp/guuu-preview-api`
a été recréé et l'API redémarrée; un GET `catalog.json` a rendu `items: []` et
l'état final contenait zéro fichier. Les listeners laissés actifs étaient
8888 PID `711709` et 3333 PID `851825`.

Le parcours a couvert le scan, les détails/la lecture, l'enregistrement de la
racine, la copie et le chemin invalide. Aucun picker n'a été ouvert et aucune
écriture n'a été faite dans Peergos réel. Le fichier MKV utilisateur n'a pas
été ouvert, lu, copié, transféré ni routé.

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
