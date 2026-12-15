# Cycle 119 — validation du lancement GUUU

## Parcours vérifiés

La révision Peergos `d240ea420338713aa8ac6c4c1b2bba08aaf79dd5` et le
sous-module `9de7934d65a9cd6460468ce1cafae87808128667` ont été utilisés.
Le correctif `cycle119.patch` a été appliqué sur un checkout indépendant.

Les tests exécutent les méthodes extraites des sources corrigées. Les 13 scénarios
couvrent le lancement direct de la tuile GUUU, les branches des autres apps,
les annulations, les associations par extension, MIME et type, les doublons,
les fichiers cachés, les dossiers et les permissions READ/EDIT. Le chemin réel
reste celui fourni par Peergos. Le lancement sans chemin ne crée pas de droit
sur un dossier. Les parcours explicites conservent leurs contrôles.

## Construction et intégration

- `ant ui`, contrôle syntaxique JavaScript et `AddSri.java -check` réussis.
- SRI vérifiée sur 15 pages et 75 références, sans erreur ni page obsolète.
- SHA-256 du patch `5f68e302e2cb4693177d96ddfc1f105d10559747a4026386e67ecdad0cbb5ed0`.
- SHA-256 du JAR candidat `b6e8b32b3e78d85ba46a60665c48c7d5907c1617228a7fd2bb7d889cdf047d95`.
- Comparaison de 29 965 entrées, avec les mêmes noms et le même ordre.
  Seules les six ressources web prévues ont changé. Aucune classe Java modifiée.
- `python3 -B tools/run_validation.py` réussi, 10 suites sur 10.
  La suite d’assemblage contient 15 tests, dont le refus de marqueurs compilés
  manquants. `git diff --check` réussi.

## Limites

BrowserOS Neo est disponible et son diagnostic MCP annonce 6/6 outils requis.
La revue interactive du candidat complet n’a pas été exécutée dans ce jalon QA.
Les tests de méthodes et la construction ne valident pas la connexion HTTPS,
l’isolation du navigateur, les grants réels ni le stockage S3. Vérifier la
tuile, le menu latéral, les actions fichier/dossier et la console sur une
instance de test avec des données synthétiques avant de conclure.

Les sources officielles consultées et les conditions DNS/TLS/Host et COOP/COEP
figurent dans [le guide du cycle 119](BUILD_CYCLE119.md). Les observations réseau
rapportées y sont distinguées de la configuration inconnue du VPS.
