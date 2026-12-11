# Roadmap Autonome — guuu

_Dernière mise à jour : 2026-12-11T18:47:27+01:00_

- [x] **Phase 1 — Socle, sécurité et infrastructure reproductible** (`DONE` — 2026-12-11T17:43:19+01:00)
  - Intégré dans main : docker-compose.yml, Caddyfile, .env.example, .gitignore, INFRASTRUCTURE.md et QA_PHASE1.md. QA rapporte que les validations YAML, variables d’environnement et git diff --check passent. Docker/Caddy ne sont pas installés et aucun domaine ni identifiant S3 n’est provisionné; les vérifications réelles TLS/S3 et le déploiement restent hors de ce jalon.
- [x] **Phase 2 — Inventaire et préparation des modules Peergos officiels** (`DONE` — 2026-12-11T18:01:41+01:00)
  - Inventaire documentaire vérifié contre le commit amont Peergos/example-apps 0fb0ac3a99b6ab96c78ecc55f5df5923d242c65a : 14 dossiers correspondants et jsdosbox absent comme app. Contrats Peergos, permissions, licences disponibles et manifests des 14 dossiers documentés. QA statique intégrée; git diff --check 2c3c9d3..HEAD passe. Aucun code copié ni module installé. Limites explicites : audit complet des bundles/dépendances et CSP/réseau non réalisé; essais runtime sur instance Peergos non exécutés.
- [x] **Phase 3 — Peergos Media Center** (`DONE` — 2026-12-11T18:14:40+01:00)
  - Application peergos-mediacenter intégrée : manifeste, UI locale, client API Peergos, scan des grants actifs, recherche/catalogue, détails/saisons, lecture HTML5, VTT et sauvegarde/reprise de progression. QA intégrée : 10/10 tests Node, node --check et git diff --check 858a55c..HEAD passent; main et worktrees propres. Les tests utilisent des réponses simulées. Installation, grants réels, stockage data, Range/codecs/sous-titres/reprise dans un navigateur relié à Peergos et observation runtime du trafic restent non vérifiés sans instance réelle.
- [x] **Phase 4 — Applications complémentaires Workspace et média** (`DONE` — 2026-12-11T18:47:20+01:00)
  - Sept apps intégrées : PDF Studio, Kanban, Clip Studio, Agenda, Podcaster, Comic Reader et Wiki. Vendors locaux épinglés avec version, provenance, licences, SHA/integrity et notices. QA intégrée : 14/14 tests, node --check sur JS/CJS et git diff --check f83d7cf..HEAD passent; main et worktrees propres. Les tests navigateur/Peergos réel, CSP des workers/WASM, exécution FFmpeg et codecs restent non validés.
- [ ] **Phase 5 — Pipeline d’ingestion des médias** (`IN_PROGRESS` — 2026-12-11T18:47:27+01:00)
  - Début de l’outil d’ingestion média local : extraction/récupération des métadonnées et visuels TMDb, arborescence conventionnelle, encodage/remuxage FFmpeg selon codecs, génération VTT et destination choisie par l’utilisateur (y compris montage Peergos local). Secrets uniquement via environnement; tests avec réponses et fichiers de fixtures.
- [ ] **Phase 6 — Validation intégrée, sécurité et documentation** (`PENDING` — 2026-12-11T17:31:56+01:00)
  - Vérifier builds, tests, manifests, appels réseau, parcours d’usage et limites dépendant d’un serveur Peergos réel; corriger puis documenter les résultats.
