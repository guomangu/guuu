# Cycle 27 — rapport QA

## Défaut observé et périmètre

Sur un checkout propre, `peergos-mediacenter/assets/js/media-limits.generated.js` est absent puisqu'il s'agit d'une sortie générée ignorée par Git. P3 parcourait les références locales `src`/`href` et exigeait que cette sortie soit présente, bien que l'application ait des valeurs par défaut prudentes. Le générateur `tools/build_public_media_config.py` lit `.env` et écrit deux sorties dans les assets lorsqu'il est appelé sans arguments; un test de ce chemin par défaut n'est donc pas isolé.

Le contrat recherché est: P3 conserve la vérification que le HTML référence le chemin public attendu, mais ne requiert pas le fichier généré; la suite unitaire passe explicitement `.env.example` à `build` et dirige ses fichiers dans un répertoire temporaire. Aucun test ne doit lire `.env` ou écrire dans les assets applicatifs.

## Validation automatisée

La validation finale doit être exécutée après intégration dans le dépôt principal. Les commandes et nombres de tests seront consignés par le mini-orchestrateur; ce rapport de documentation n'en revendique aucun résultat:

| Contrôle | Commande indicative | Résultat main intégré |
| --- | --- | --- |
| Media Center P3 sur checkout propre, sans `.env` ni sorties générées | `node --test peergos-mediacenter/tests/phase3.test.cjs` | À renseigner après intégration |
| Tests isolés du générateur avec `.env.example` | `python3 -m unittest discover -s tests/phase5 -p 'test_public_media_config.py' -v` | À renseigner après intégration |
| Phase 4 et suites associées | Commandes de suite documentées par le mini-orchestrateur | À renseigner après intégration |
| Syntaxe, parsing JSON et whitespace | `node --check`, `python3 -m py_compile`, parse JSON, `git diff --check` | À renseigner après intégration |

## Revue BrowserOS Neo

**État : à renseigner par le mini-orchestrateur après la revue.** Cible autorisée: `https://guuu.fr/` seulement, en lecture seule, dans l'onglet existant si disponible. Aucun formulaire ne doit être touché. Décrire l'écran réellement observé et ne pas présenter une session authentifiée ou l'application média comme testée si elle n'est pas accessible.

## Limites

Ce cycle fiabilise les tests statiques et le générateur public; il ne valide pas un runtime Peergos authentifié, une installation d'application, les permissions réelles, un upload, un streaming, S3 ou des médias utilisateur. Aucune valeur secrète de `.env` ne doit être consultée ni journalisée. Les sorties de configuration de test doivent être supprimées avec leur répertoire temporaire.
