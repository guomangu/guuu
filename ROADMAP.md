# Roadmap Autonome — guuu

_Dernière mise à jour : 2026-12-11T17:43:19+01:00_

- [x] **Phase 1 — Socle, sécurité et infrastructure reproductible** (`DONE` — 2026-12-11T17:43:19+01:00)
  - Intégré dans main : docker-compose.yml, Caddyfile, .env.example, .gitignore, INFRASTRUCTURE.md et QA_PHASE1.md. QA rapporte que les validations YAML, variables d’environnement et git diff --check passent. Docker/Caddy ne sont pas installés et aucun domaine ni identifiant S3 n’est provisionné; les vérifications réelles TLS/S3 et le déploiement restent hors de ce jalon.
- [ ] **Phase 2 — Inventaire et préparation des modules Peergos officiels** (`PENDING` — 2026-12-11T17:31:56+01:00)
  - Vérifier le dépôt officiel, les licences et la disponibilité des modules demandés; préparer seulement des modules compatibles et leurs instructions d’installation.
- [ ] **Phase 3 — Peergos Media Center** (`PENDING` — 2026-12-11T17:31:56+01:00)
  - Construire la Custom App principale : manifeste, accès aux dossiers accordés, index catalogue, recherche, vues média, lecture et reprise, sans appels CDN.
- [ ] **Phase 4 — Applications complémentaires Workspace et média** (`PENDING` — 2026-12-11T17:31:56+01:00)
  - Développer les six Custom Apps demandées et la variante Wiki selon des tranches livrables; embarquer les dépendances localement et respecter la CSP.
- [ ] **Phase 5 — Pipeline d’ingestion des médias** (`PENDING` — 2026-12-11T17:31:56+01:00)
  - Implémenter la préparation des métadonnées et médias, conversions FFmpeg et sous-titres, en gardant toute clé API hors du dépôt.
- [ ] **Phase 6 — Validation intégrée, sécurité et documentation** (`PENDING` — 2026-12-11T17:31:56+01:00)
  - Vérifier builds, tests, manifests, appels réseau, parcours d’usage et limites dépendant d’un serveur Peergos réel; corriger puis documenter les résultats.
