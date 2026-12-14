# Cycle 90 — résultat d’une sauvegarde après navigation

## Problème audité

Les gestionnaires de `saveCurrent()` (PUT) et `saveAs()` (POST) filtraient les
résultats lorsque `documentVersion` avait changé. Cela protégeait la note B
affichée, mais masquait l’échec d’une écriture de A après l’ouverture de B.
Le statut de navigation et le corps de l’éditeur ne permettent alors plus de
savoir si A a été enregistrée.

## Changement intégré

- Une région `#background-save-feedback` séparée utilise `role="status"`,
  `aria-live="polite"` et `aria-atomic="true"`; elle n’attire pas le focus.
- Lorsque l’ouverture de B transforme une écriture encore en vol en écriture
  d’arrière-plan, la région nomme la note/draft source et annonce qu’elle est
  toujours en cours. Elle annonce ensuite la réussite ou l’échec du PUT ou du
  POST Save As.
- Save As capture le libellé de la note source avant le prompt et conserve le
  nom de destination pour que le résultat identifie l’export.
- Le mode Save décrit uniquement la note courante. Le verrou PUT continue de
  désactiver son bouton pendant l’écriture précédente, sans attribuer à B le
  mode de A. Quand A se termine, seul le bouton nécessaire est resynchronisé;
  le retour de A ne modifie pas le texte, l’état dirty, le titre, le mode Save
  ni le statut de navigation de B.
- Les requêtes déjà envoyées ne sont pas annulées. Les résultats d’une
  sauvegarde toujours courante continuent d’utiliser le feedback existant.
  Aucun changement serveur, stockage ou schéma n’est requis.

## Validation automatisée

- `node --test peergos-phase4-tests/wiki-markdown.test.cjs` : **47/47 PASS**.
- `node --test peergos-phase4-tests/*.test.cjs` : **223/223 PASS sur 12 fichiers**.
- `python3 tools/run_validation.py` : **6/6 suites PASS**, code 0; Phase 4
  inclut les régressions du cycle.
- `node --check peergos-wiki/assets/js/app.js` : PASS.
- `node --check peergos-phase4-tests/wiki-markdown.test.cjs` : PASS.
- `git diff --check 5f35ec6..HEAD` : PASS avant la mise à jour documentaire.

Les tests utilisent des PUT/POST différés. Ils vérifient les succès et échecs
après ouverture de B et modification de son texte, la région accessible, le
label source, l’anti-doublon et la préservation exacte du mode Save et du statut
de B.

## BrowserOS, Peergos et limites

BrowserOS **BLOQUÉE / NON EXÉCUTÉE** : aucun nouvel essai après le HTTP 521
précédemment observé, conformément à la consigne. Aucun onglet n’a été ouvert
ou touché. Les scénarios sont validés avec des mocks locaux, pas dans le
navigateur ni contre l’API Peergos réelle.

Aucun runtime Peergos, grant, service, bucket S3, secret ou média utilisateur
n’a été touché. Le résultat ne vérifie pas l’écriture réelle sur un stockage
Peergos. Le mode Save décrit l’état de la note courante; le bouton reste
verrouillé au niveau de la page tant que son PUT précédent n’est pas terminé.

## Source et priorité

- [W3C WAI-ARIA 1.2 — rôle `status`](https://www.w3.org/TR/wai-aria-1.2/) :
  annonce poliment un message informatif sans imposer de déplacement du focus.
- [W3C WCAG Technique ARIA22 — `role=status`](https://www.w3.org/WAI/WCAG21/Techniques/aria/ARIA22) :
  technique pour communiquer un message d’état via une région live.

La priorité interne était **I=9, A=10, E=3, S=(I×A)/E=30**. Aucun paquet
n’est ajouté.
