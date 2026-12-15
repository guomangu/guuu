# Cycle 118 — validation de la construction du candidat natif

Vérification du 15 décembre 2026 sur la branche principale. Le jalon fournit
une procédure de construction et des tests de régression. Il ne déploie aucun
service et ne modifie aucun compte ni stockage.

## Construction indépendante

- Révisions web-ui `d240ea420338713aa8ac6c4c1b2bba08aaf79dd5` et Peergos
  `9de7934d65a9cd6460468ce1cafae87808128667`, correctif du cycle 116 appliqué.
- JAR d’origine SHA-256 `94ca0ab0f3b6ee07965ab31451fd486b39a5c913e4b0cba907097d5ee77cc918`.
- `ant ui` réussi, `node --check` sur le JavaScript produit réussi.
- `AddSri.java` puis `-check` ont contrôlé 15 pages et 75 références, avec
  zéro référence non résolue et zéro page obsolète.
- JAR candidat SHA-256 `c5d3be45cf91114a62487969557e116a254b830b3b6d9143b315dcd96ba6bf50`.
  Cette empreinte correspond aussi au candidat construit indépendamment avant
  l’intégration de l’outil.
- Comparaison de 29 965 entrées, avec les mêmes noms et le même ordre. Seules
  les six ressources web prévues diffèrent. Aucune classe Java ni autre entrée
  du JAR n’a changé.

## Tests et limites

- `python3 -B tools/run_validation.py` réussi, 9 suites sur 9, dont 14 tests
  d’assemblage du JAR. `git diff --check` réussi.
- BrowserOS Neo disponible, diagnostic MCP 6/6 outils requis. Revue UI non
  exécutée pour ce jalon de packaging, qui ne modifie aucune interface source.
  Aucun service n’a été rouvert pour cette revue.
- Les vérifications de navigation réelle, d’autorisations, de CSP et d’accès
  S3 restent distinctes de la construction. Elles doivent être effectuées sur
  une instance de test avec des données synthétiques avant mise en service.
  Voir [la procédure de construction et de retour arrière](BUILD_CYCLE118.md).

Référence de format consultée le 15 décembre 2026
[spécification JAR Java 25](https://docs.oracle.com/en/java/javase/25/docs/specs/jar/jar.html).
La procédure refuse les archives signées car leur réécriture invaliderait leur
signature. La conservation des classes ne démontre pas à elle seule une
lecture ou une écriture dans le stockage S3.
