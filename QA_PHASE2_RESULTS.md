# Résultats QA — Phase 2

**Date :** 11 décembre 2026
**Nature :** revue documentaire et contrôles statiques du dépôt guuu.

## Résultats observés

- Le catalogue liste 14 dossiers correspondant à des entrées demandées et
  identifie `jsdosbox` comme non confirmé en tant que dossier d'application;
  le README ne cite qu'un jeu Doom utilisant jsdosbox. Ces constats sont
  rapportés à la révision indiquée dans les rapports sources; ils ne valent pas
  vérification de fonctionnalités.
- Au commit Peergos épinglé
  [`0fb0ac3a99b6ab96c78ecc55f5df5923d242c65a`](https://github.com/Peergos/example-apps/commit/0fb0ac3a99b6ab96c78ecc55f5df5923d242c65a),
  le rapport de manifests inspecte les 14 dossiers présents — VLC.js, Audio
  Player, Webamp, Album, PhotoRoll, Image Slideshow, TUI Image Editor, Metadata
  Scrubber, WebOffice, TUI Markdown Editor, Plain Notes, tldraw v1, Passwords
  et Ebook Reader — ainsi que l'absence de `jsdosbox/` et de ses deux fichiers
  attendus. Pour les 14, il retranscrit champs de manifeste, extensions/types,
  permissions et références visibles dans `assets/index.html`.
- Cet audit statique n'inspecte pas les bundles ou scripts référencés, leurs
  dépendances ni les requêtes qu'ils peuvent effectuer. Les rapports de licence
  restent partiels; l'absence de trafic externe/CSP n'est pas établie.
- Les contrats d'API et de permissions sont décrits à partir de la documentation
  Custom Apps Peergos. Les rapports distinguent le contrat publié du
  comportement qui nécessiterait un serveur réel.
- La revue de licences consigne les indications upstream et les cas non établis.
  Elle précise que les licences amont ne couvrent pas automatiquement le wrapper
  Peergos, et qu'aucun audit complet des bundles/dépendances n'a été réalisé.
- Aucun code de module n'a été copié ou intégré au dépôt pendant cette phase.

## Vérifications locales exécutées

Dans le worktree `worker_tests`, après la correction :

| Commande | Résultat |
| --- | --- |
| `git diff --check` | Réussie (code retour 0, aucune sortie) après mise à jour des rapports QA. |
| `git status --short --branch` | A montré uniquement les documents QA de ce worktree en modification avant commit. |

Après la fusion du premier rapport QA, `git show --check` sur le dépôt principal
a signalé un espace final sur la ligne de date ci-dessus. Il a été retiré dans
le correctif QA suivant.

Aucun build, lint applicatif ou test automatisé n'est applicable : le dépôt ne
contient pas encore les applications ou une suite de tests de phase 2.

## Essais bloqués / non exécutés

Aucune instance Peergos ni compte de test n'étant disponible dans ce jalon, les
actions suivantes restent à faire :

- installation et lancement d'applications, reconnaissance des manifests et
  associations de fichiers;
- consentement, persistance, révocation et expiration de grants;
- comportement de lecture/édition sur les fichiers de test;
- observation runtime de CSP, requêtes réseau et absence d'exfiltration;
- compatibilité des codecs, streaming/seek et interactions propres aux modules.

L'absence de ces essais ne constitue pas un résultat positif. La phase 2 est
validée comme inventaire documentaire limité; elle n'autorise pas à qualifier
les modules de prêts à installer ou à redistribuer.
