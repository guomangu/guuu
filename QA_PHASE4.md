# QA — Phase 4 : applications complémentaires (lot intégré)

## Portée

La révision vérifiée contient cinq applications intégrées :

- PDF Studio (`peergos-pdf-studio`)
- Kanban (`peergos-kanban`)
- Podcaster (`peergos-podcaster`)
- Wiki (`peergos-wiki`)
- Comic Reader (`peergos-comic-reader`)

Clip Studio et Agenda (Calendar) restent en attente d’intégration; ils ne sont pas couverts par cette QA et aucune conclusion n’est tirée sur leurs assets ou fonctions.

Les tests sont des contrôles statiques Node.js et des essais unitaires locaux. Ils ne lancent ni navigateur ni serveur Peergos.

## Contrôles et essais reproductibles

Depuis la racine du dépôt `guuu` :

```sh
node --test peergos-phase4-tests/phase4.test.cjs
find peergos-pdf-studio peergos-kanban peergos-podcaster peergos-wiki peergos-comic-reader peergos-phase4-tests -type f \( -name '*.js' -o -name '*.cjs' \) -print0 | xargs -0 -n1 node --check
git diff --check
```

Résultats exécutés dans le worktree QA sur les cinq applications intégrées :

- `node --test --test-reporter=dot peergos-phase4-tests/phase4.test.cjs` : **11 tests réussis, 0 échec**.
- `node --check` : succès pour tous les fichiers `.js` et `.cjs` des cinq applications intégrées et du dossier de tests, y compris les bundles locaux.
- `git diff --check` : succès, aucune sortie.

La suite vérifie les limites et champs des cinq manifests ainsi que leurs permissions attendues; l’existence des références HTML/CSS locales; l’absence de références CDN, `eval`, `new Function`, affectation `innerHTML` et URL de service externe dans les scripts applicatifs; et l’absence de routes Peergos non vérifiées pour CalDAV, WebDAV ou FUSE.

Les intégrations PDF/Kanban contrôlent le picker, les chemins sélectionnés, `/data/`, `/save/`, la validation des chemins et des données persistées. Podcaster est contrôlé pour les commandes audio, les marque-pages, la progression périodique et les routes de grants/dossiers/données privées. Wiki est contrôlé pour le rendu Markdown par nœuds texte, les routes de lecture/écriture et la vérification d’un grant inscriptible. Comic Reader est contrôlé pour picker, reprise privée, tri naturel, modes d’affichage, limites d’archive et appels API documentés. Ces contrôles portant sur le code applicatif sont statiques.

Deux essais exécutent des bibliothèques embarquées localement : PDF Studio crée, fusionne, supprime et pivote des pages PDF, puis sauvegarde et recharge le résultat avec `pdf-lib@1.17.1`; Comic Reader effectue un aller-retour ZIP en mémoire avec `jszip@3.10.1`. Les hashes SHA-256 des fichiers vendor sont comparés aux valeurs attendues dans la suite. Les notices fournissent aussi les versions, licences et intégrités npm attendues : bundle PDF SHA-256 `0f9a5cad07941f0826586c94e089d89b918c46e5c17cf2d5a3c6f666e3bc694f`, JSZip SHA-256 `2fb22173b6aed96fe05ca735309acfa1f277a73a02114c62a52b0d11a6858c00`.

## Limites et essais bloqués

Aucune instance ni aucun compte Peergos de test n’est disponible. Par conséquent, les tests ne valident pas en runtime : consentement réel du picker/grant, authentification, formats de réponses du serveur, permissions imposées par Peergos, lecture ou écriture de fichiers/données privées, CSP, lancement ou installation des applications, ni lecture audio/vidéo en navigateur. Les assertions Podcaster/Wiki/Comic Reader portant sur ces contrats vérifient seulement la structure du code et les routes documentées intégrées.

Aucun test navigateur ou E2E n’a été exécuté. L’accessibilité avec technologies d’assistance et le comportement offline ne sont pas mesurés. Les tests de bibliothèques ne démontrent pas leur compatibilité avec une instance Peergos ni l’ensemble des parcours utilisateur.
