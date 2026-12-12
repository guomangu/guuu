# Rapport QA — Cycle 21 : aperçu Markdown du Wiki

## Résultat automatisé

La revue DOM vérifie le sous-ensemble Markdown annoncé, la liste ordonnée qui
commence à `3.`, l’emphase à astérisques, le code, les liens HTTP(S) absolus,
les contenus HTML et URI hostiles, la syntaxe image laissée littérale, les
délimiteurs mal formés, la limite de 100 000 caractères et la conservation du
contenu intégral dans le textarea et le corps du `PUT` simulé. Le rendu crée
uniquement des éléments DOM permis; le harnais fait échouer tout accès à
`innerHTML`.

## Contrôles exécutés après synchronisation avec `main`

| Commande | Résultat |
| --- | ---: |
| `node --test peergos-phase4-tests/wiki-markdown.test.cjs` | 5/5 |
| `node --test peergos-phase4-tests/*.test.cjs` | 85/85 |
| `node --check peergos-wiki/assets/js/app.js` | PASS |
| `node --check peergos-phase4-tests/phase4.test.cjs` | PASS |
| `node --check peergos-phase4-tests/wiki-markdown.test.cjs` | PASS |
| `git diff --check` | PASS |

## Revue BrowserOS Neo

**BLOQUÉE / revue applicative non exécutée.** Sur l’unique onglet dédié,
`https://guuu.fr/` a chargé une page Peergos. La navigation vers
`https://guuu.fr/apps/wiki/` a échoué avec `net::ERR_HTTP_RESPONSE_CODE_FAILURE`;
l’instantané BrowserOS a affiché « Cette page du site guuu.fr est introuvable ».
Le scénario Wiki s’arrête avant l’interface et ne permet pas de confirmer son
rendu visuel. Aucun formulaire ou écran de connexion n’a été utilisé.

## Limites

Les parcours d’enregistrement des tests sont isolés dans une VM et utilisent un
`fetch` simulé vers un fichier direct autorisé; aucun grant ni compte Peergos
réel n’a été utilisé. L’intégration réelle dans le navigateur reste à vérifier
quand `/apps/wiki/` sera disponible sur `guuu.fr`.
