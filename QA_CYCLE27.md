# Cycle 27 — rapport QA

## Défaut observé et périmètre

Sur un checkout propre, `peergos-mediacenter/assets/js/media-limits.generated.js` est absent puisqu'il s'agit d'une sortie générée ignorée par Git. P3 parcourait les références locales `src`/`href` et exigeait que cette sortie soit présente, bien que l'application ait des valeurs par défaut prudentes. Le générateur `tools/build_public_media_config.py` lit `.env` et écrit deux sorties dans les assets lorsqu'il est appelé sans arguments; un test de ce chemin par défaut n'est donc pas isolé.

Le contrat recherché est: P3 conserve la vérification que le HTML référence le chemin public attendu, mais ne requiert pas le fichier généré; la suite unitaire passe explicitement `.env.example` à `build` et dirige ses fichiers dans un répertoire temporaire. Aucun test ne doit lire `.env` ou écrire dans les assets applicatifs.

## Validation automatisée

La validation finale doit être exécutée après intégration dans le dépôt principal. Les commandes et nombres de tests seront consignés par le mini-orchestrateur; ce rapport de documentation n'en revendique aucun résultat:

| Contrôle | Commande indicative | Résultat main intégré |
| --- | --- | --- |
| Media Center P3 sur checkout propre, sans `.env` ni sorties générées | `node --test peergos-mediacenter/tests/phase3.test.cjs` | PASS, 34/34 (export Git propre et main) |
| Tests isolés du générateur avec `.env.example` | `python3 -m unittest discover -s tests/phase5 -p 'test_public_media_config.py' -v` | PASS, 2/2, sorties temporaires |
| Phase 4 et suites associées | `node --test peergos-phase4-tests/*.test.cjs` | PASS, 112/112 |
| Syntaxe, parsing JSON et whitespace | `node --check`, `py_compile`, parse JSON, `git diff --check` | PASS: 5 JS/CJS, 2 Python, 9 JSON; diff-check propre |

Résultats intégrés le 2026-12-12 : un export `git archive HEAD` a été extrait
dans un répertoire temporaire; `.env` et
`peergos-mediacenter/assets/js/media-limits.generated.js` y étaient absents.
Sur cet export vierge, P3 passe **34/34** et le test isolé du générateur passe
**2/2**. Le test P3 et les tests du générateur passent aussi directement sur
main après fusion. Phase 4 passe **112/112**. `node --check` passe sur les cinq
scripts Media Center concernés; `py_compile` passe pour le générateur et sa
suite (sorties bytecode temporaires); les **9 fichiers JSON suivis** se
parsent; `git diff --check 71d9deb..HEAD` passe. Le test de configuration écrit
uniquement sous `TemporaryDirectory`.

## Revue BrowserOS Neo

**État : PASS pour la lecture de la racine; interface authentifiée non vérifiée.**
BrowserOS Neo a réutilisé l'onglet déjà ouvert à `https://guuu.fr/` en lecture
seule. L'écran Peergos affichait « Connexion », « Mirror », « Inscription »,
« Rester connecté » et le bouton « Connexion ». Aucun formulaire n'a été activé
ni renseigné. La page applicative authentifiée reste donc inaccessible et sa
revue est bloquée faute de session de test; la lecture de la racine ne vaut pas
validation de ses apps.

## Limites

Ce cycle fiabilise les tests statiques et le générateur public; il ne valide pas un runtime Peergos authentifié, une installation d'application, les permissions réelles, un upload, un streaming, S3 ou des médias utilisateur. La revue BrowserOS a consulté uniquement la racine `https://guuu.fr/`; aucune API, aucun bucket, média utilisateur ou service n'a été consulté ou modifié. Aucune valeur secrète de `.env` n'a été consultée ni journalisée. Les sorties de configuration de test ont été supprimées avec leur répertoire temporaire.
