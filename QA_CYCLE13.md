# QA Cycle 13 — Markdown Kanban sûr

## Portée

Le cycle ajoute un rendu lisible et sûr des descriptions Markdown dans Kanban, sans modifier le format des tableaux ni les routes de stockage. La description reste une chaîne source opaque pour l'API et les données persistées; aucune migration de schéma ni évolution backend n'était nécessaire.

## Fonctionnalités vérifiées

- Paragraphes, titres Markdown (`#` vers `h4`, `##` vers `h5`, `###` à `######` vers `h6`), listes à puces et numérotées avec imbrication bornée à trois niveaux.
- Gras, italique, code inline et blocs de code clôturés.
- Liens activés uniquement pour des URL explicites `http:`, `https:` et `mailto:` valides, sans identifiants utilisateur. Les liens externes s'ouvrent dans un nouvel onglet avec `rel="noopener noreferrer"`.
- HTML brut affiché comme texte. La syntaxe d'image Markdown est refusée : aucun élément image et aucune requête d'image ne sont créés.
- Limite de 5 000 unités UTF-16. Le rendu crée des éléments et nœuds texte DOM; il n'insère pas la source avec `innerHTML`.
- L'éditeur associe son aide au champ avec `aria-describedby`; le texte décrit les titres, listes, formats inline, liens autorisés, HTML littéral et images refusées.
- Import/export `.kanban` conserve le tableau brut et la source Markdown au fil de l'importation, de l'édition, de la sauvegarde, de l'export et d'une réimportation.
- Après échec de chargement, l'app garde le chemin et passe en lecture seule : pas d'auto-sauvegarde, mutations et export désactivés et défendus côté handlers. « Nouveau tableau » demande une confirmation; l'annulation conserve l'état en échec et la confirmation crée le tableau privé.

## Audit API et stockage

La description de carte était déjà une chaîne texte bornée; le renderer ne crée aucun champ à persister. Les formes JSON des tableaux privés et `.kanban`, ainsi que les routes `GET/PUT`, restent inchangées. Le rendu Markdown est côté client. Le test vérifie l'aller-retour brut `.kanban` et l'absence d'écriture après un chargement en échec.

Pendant le parcours BrowserOS, le tableau privé existant a été sauvegardé, puis restauré depuis une copie de secours. La relecture a confirmé l'égalité structurelle avec l'état initial. L'aperçu privé temporaire n'a pas modifié ce tableau. Le sous-dossier `upload_tests` est resté à zéro objet; le test n'a pas utilisé le mock de téléversement.

## Tests automatisés sur `main`

| Suite / contrôle | Résultat |
|---|---:|
| P4, contrats et rendu Kanban inclus | **44/44** |
| File upload/navigation | **15/15** |
| P3 Media Center | **26/26** |
| P5 | **29/29** |
| Preview API, statique et upload | **43/43** |
| `node --check` | **31 fichiers JS/CJS, PASS** |
| `git diff --check` | **PASS** |

Les tests P4 couvrent la grammaire Markdown, le filtrage d'URL et l'absence d'éléments actifs dangereux, la limite de taille, l'aller-retour de source et les protections du mode `loadFailed`.

## Revue exploratoire BrowserOS

Parcours effectué dans un seul onglet sur `https://guuu.fr` (page 22). Les captures de la vue initiale et de la page entière après édition sont respectivement `73907720-4a5e-4055-bf7a-7ea55bed762b` et `d22b473b-4a78-4bc8-b1f0-d22231d1a48a`.

Le scénario a exercé titres, listes, code et liens. La source Markdown est restée identique dans la zone de texte et dans la requête API de sauvegarde. Aucun véritable élément `<img>` ou `<script>` n'a été créé; aucun lien non sûr n'est devenu actif et aucune requête vers `example.invalid` n'a été observée.

Un chemin de fichier invalide a affiché l'erreur sans écriture. Ajouter, exporter et modifier une carte étaient désactivés. Après un clic sur le tableau privé d'aperçu puis fermeture du dialogue, son contenu n'avait pas changé. La restauration du tableau privé initial a ensuite été vérifiée par relecture.

Aucune erreur runtime capturée, aucun événement `unhandledrejection` et aucun appel `console.error` n'ont été relevés pendant les actions testées. MCP ne fournit pas de panneau historique de console; cette conclusion couvre les événements instrumentés pendant le parcours, et non une inspection rétroactive de la console.

## Limites

Le parcours a été réalisé avec l'API preview/mock. Aucune instance Peergos ni grant réel n'était disponible; ces résultats ne valident donc pas l'écriture ou la lecture sur Peergos réel. Aucun fichier `.env`, aucune clé S3, aucun média du workspace ou de `Legelungo`, et aucun artefact du Cycle 12 n'a été consulté ou utilisé. `PREVIEW_UPLOAD_TEST_ENABLED=false` a été confirmé dans les processus actifs; les services configurés sur `10.8.0.4:8888` et `10.8.0.4:3333` étaient actifs pendant le contrôle.
