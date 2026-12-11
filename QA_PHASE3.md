# QA — Phase 3 : Peergos Media Center

## Portée

Contrôles automatisés reproductibles de l’application `peergos-mediacenter/` :
manifest, références d’assets locales, contraintes statiques de sécurité,
contrat du wrapper Peergos avec `fetch` simulé et scan d’un catalogue media
simulé. Ces contrôles ne démarrent pas une instance Peergos et ne valident pas
les réponses ou le comportement d’un serveur réel.

## Vérifications exécutées

Environnement : Node.js v22.23.4.

| Commande | Résultat |
| --- | --- |
| `node --test peergos-mediacenter/tests/phase3.test.cjs` | 10 tests réussis, 0 échec. |
| `for f in peergos-mediacenter/assets/js/*.js peergos-mediacenter/tests/*.cjs; do node --check "$f" || exit 1; done` | Tous les fichiers JavaScript/CJS passent la vérification de syntaxe. |
| `git diff --check` | Réussie, aucune sortie. |

Les tests vérifient les limites du manifeste et ses deux seules permissions,
les assets référencés par HTML/CSS, l’absence de références externes évidentes
et d’évaluation dynamique dans les scripts, les grants persistants et réponses
malformées/annulées avec `fetch` simulé, le rejet des chemins absolus ou
traversants, ainsi qu’un scan récursif simulé avec métadonnées et sous-titres.

## Hors périmètre et essais runtime

- Aucun serveur Peergos ni compte de test n’est disponible : installation,
  consentement/révocation de grants, réponses réelles et stockage `data/` ne
  sont pas validés.
- La lecture réelle HTML5, les requêtes HTTP Range, le seek, les codecs,
  les pistes de sous-titres et l’enregistrement/reprise réels n’ont pas été
  testés avec des fichiers ni un navigateur relié à Peergos.
- Aucun test E2E navigateur ou interaction UI automatisée n’est exécuté ici.
- Le scan statique ne prouve pas l’absence de toute requête réseau dynamique;
  l’observation des ressources chargées et du trafic en runtime reste requise.

Les validations réussies couvrent donc uniquement le manifeste, la syntaxe,
des règles statiques et le comportement unitaire sur des réponses simulées.
