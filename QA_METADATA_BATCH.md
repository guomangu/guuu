# Enrichissement des films et séries par lots

La variante native propose une recherche TMDb facultative sur des lots de vingt films ou séries. Chaque recherche envoie le titre et le jeton au service. Les chemins et identifiants de catalogue restent locaux. Le jeton est effacé de l’interface à la fin de la recherche ou à sa fermeture.

Le traitement attend une seconde entre les requêtes. Il s’arrête en cas de refus, de limitation ou d’erreur réseau. Une proposition exige une correspondance unique du titre normalisé et, si elle est connue, de l’année. Les titres ambigus restent disponibles pour une recherche manuelle. L’utilisateur examine les propositions et coche celles à conserver. Le catalogue privé Peergos reçoit les fiches après confirmation. Les fichiers sources restent inchangés.

Le traitement par lots concerne les films et séries. Les pistes audio utilisent les tags locaux et les métadonnées des fichiers de bibliothèque. Une recherche externe des pistes audio reste à développer. La recherche TMDb nécessite l’intégration native GUUU décrite dans le cycle 129 et un jeton valide. Le paquet autonome destiné à Peergos standard ne requiert aucun accès externe.

Les tests déterministes couvrent les correspondances uniques, ambiguës et d’année différente, les chemins rejetés, les requêtes séquentielles, les limites de lot, les erreurs de service et l’annulation. Le test d’un compte TMDb valide reste nécessaire.

Un essai Chromium sur une API et un catalogue synthétiques a vérifié la recherche, la sélection, l’effacement du jeton et l’écriture privée simulée. Pour le reproduire avec Playwright Core et Chromium, définir `PLAYWRIGHT_CORE` et `CHROMIUM_PATH` puis lancer `node tools/smoke_metadata_batch.cjs`. L’option `CHROMIUM_NO_SANDBOX=1` est réservée à un environnement de test qui exige cette option.
