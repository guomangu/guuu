# Cycle 88 — état d’attente d’une sauvegarde Wiki

## Problème audité

Le Cycle 87 maintient un seul PUT à la fois dans une page Wiki. Si le PUT de
la note A restait en cours pendant l’ouverture de B, le bouton Enregistrer de
B demeurait désactivé, mais le mode affichait encore « Écriture autorisée ».
Le bouton de B pouvait également conserver `aria-busy="true"` du PUT de A.
L’utilisateur ne savait donc pas pourquoi il ne pouvait pas enregistrer B.

## Changement intégré

- Le mode de sauvegarde expose maintenant `role="status"`,
  `aria-live="polite"` et `aria-atomic="true"` sans déplacer le focus.
- Si l’écriture en cours vise une autre version du document, le mode de B
  annonce qu’une sauvegarde précédente est encore en cours et, si B a été
  modifiée, précise que ses modifications restent à enregistrer.
- Le bouton Save reste désactivé tant que le PUT global est en cours, mais il
  ne porte pas `aria-busy` lorsque ce PUT concerne A et que B est affichée.
- Après réussite ou échec de A, l’interface resynchronise le mode et le bouton
  de B selon son état réel propre/dirty. Le callback de A ne remplace ni le
  contenu ni le statut de B.
- Le single-flight par page reste en place; aucune concurrence PUT n’est
  ajoutée. Le backend, le schéma et le stockage ne changent pas.

## Validation automatisée

- `node --check peergos-wiki/assets/js/app.js` : PASS.
- `node --check peergos-phase4-tests/wiki-markdown.test.cjs` : PASS.
- `node --test peergos-phase4-tests/wiki-markdown.test.cjs` : **43/43 PASS**.
- `node --test peergos-phase4-tests/*.test.cjs` : **219/219 PASS sur 12
  fichiers**.
- `python3 tools/run_validation.py` : **6/6 suites PASS**, code 0; la suite
  Phase 4 inclut les régressions du cycle.
- `git diff --check` : PASS.

Les tests utilisent des PUT synthétiques différés. Ils vérifient l’état de B
pendant l’attente du PUT de A, le retrait du `aria-busy` mal attribué, le retour
à l’état Save normal après succès, et la conservation des modifications et du
statut de B après l’échec du PUT de A.

## BrowserOS, Peergos et limites

BrowserOS MCP était prêt et annonçait 25 outils. `tabs list` n’a trouvé aucune
page du projet déjà ouverte. Aucune page n’a été créée, naviguée ou rechargée;
la revue BrowserOS est **BLOQUÉE/NON EXÉCUTÉE** après l’HTTP 521 antérieur.
Les onglets utilisateur sans rapport sont restés intacts.

Aucun runtime Peergos, grant, service, bucket S3, secret ou média utilisateur
n’a été touché. Les écritures et les états d’interface ont été testés avec des
mocks; aucune conséquence sur un Service Worker ou sur le stockage Peergos réel
n’a été vérifiée. Le single-flight est local à une page et ne constitue pas un
verrou inter-onglets.

## Sources et priorité

- [W3C WAI-ARIA 1.2 — rôle `status`](https://www.w3.org/TR/wai-aria-1.2/) :
  le rôle expose des mises à jour informatives comme région live polie sans
  imposer un déplacement du focus.
- [W3C WCAG Technique ARIA22 — `role=status`](https://www.w3.org/WAI/WCAG21/Techniques/aria/ARIA22) :
  technique pour communiquer un message d’état via une région live.

Priorité : **I=6, A=10, E=2, S=(I×A)/E=30**. Aucun paquet n’est ajouté.
