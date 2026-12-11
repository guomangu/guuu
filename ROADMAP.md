# Roadmap Autonome — guuu

_Dernière mise à jour : 2026-12-11T18:02:02+01:00_

- [x] **Phase 1 — Socle, sécurité et infrastructure reproductible** (`DONE` — 2026-12-11T17:43:19+01:00)
  - Intégré dans main : docker-compose.yml, Caddyfile, .env.example, .gitignore, INFRASTRUCTURE.md et QA_PHASE1.md. QA rapporte que les validations YAML, variables d’environnement et git diff --check passent. Docker/Caddy ne sont pas installés et aucun domaine ni identifiant S3 n’est provisionné; les vérifications réelles TLS/S3 et le déploiement restent hors de ce jalon.
- [x] **Phase 2 — Inventaire et préparation des modules Peergos officiels** (`DONE` — 2026-12-11T18:01:41+01:00)
  - Inventaire documentaire vérifié contre le commit amont Peergos/example-apps 0fb0ac3a99b6ab96c78ecc55f5df5923d242c65a : 14 dossiers correspondants et jsdosbox absent comme app. Contrats Peergos, permissions, licences disponibles et manifests des 14 dossiers documentés. QA statique intégrée; git diff --check 2c3c9d3..HEAD passe. Aucun code copié ni module installé. Limites explicites : audit complet des bundles/dépendances et CSP/réseau non réalisé; essais runtime sur instance Peergos non exécutés.
- [ ] **Phase 3 — Peergos Media Center** (`IN_PROGRESS` — 2026-12-11T18:02:02+01:00)
  - Début du développement de l’app Peergos Media Center conformément à la spécification : manifeste, accès explicite aux dossiers accordés, index catalogue, recherche, vues média, lecture HTML5 et reprise, sans CDN. Les points dépendant d’un serveur Peergos réel devront rester signalés comme non vérifiés.
- [ ] **Phase 4 — Applications complémentaires Workspace et média** (`PENDING` — 2026-12-11T17:31:56+01:00)
  - Développer les six Custom Apps demandées et la variante Wiki selon des tranches livrables; embarquer les dépendances localement et respecter la CSP.
- [ ] **Phase 5 — Pipeline d’ingestion des médias** (`PENDING` — 2026-12-11T17:31:56+01:00)
  - Implémenter la préparation des métadonnées et médias, conversions FFmpeg et sous-titres, en gardant toute clé API hors du dépôt.
- [ ] **Phase 6 — Validation intégrée, sécurité et documentation** (`PENDING` — 2026-12-11T17:31:56+01:00)
  - Vérifier builds, tests, manifests, appels réseau, parcours d’usage et limites dépendant d’un serveur Peergos réel; corriger puis documenter les résultats.
