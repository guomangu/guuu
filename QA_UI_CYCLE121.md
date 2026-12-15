# Cycle 121 — contrôle de l’interface et des permissions GUUU

## Résultat statique

Le patch `integrations/peergos-web-ui/cycle119.patch` a pour SHA-256
`5f68e302e2cb4693177d96ddfc1f105d10559747a4026386e67ecdad0cbb5ed0`.
Le test de lancement applique le patch sur les sources amont épinglées
`d240ea420338713aa8ac6c4c1b2bba08aaf79dd5` et exécute les tests de la tuile,
des permissions et des associations. Les autres applications conservent leurs
parcours existants. La suite reconnaît exclusivement les huit identifiants
Media Center, PDF Studio, Kanban, Clip Studio, Agenda, Podcaster, Comics & Manga
et Wiki. Le menu ouvre la suite dans l’origine isolée de Peergos.

Le manifeste source `peergos-guuu-suite/peergos-app.json` déclare
`READ_CHOSEN_FOLDER`, `EDIT_CHOSEN_FILE` et `STORE_APP_DATA`. Le packager du
cycle 116 conserve cette identité et ces droits et publie la version `1.0.1`.
Les tests vérifient les permissions exactes, la couverture des fichiers et
l’absence de ressources externes détectables dans le paquet. Les grants réels
restent soumis au choix et à l’autorisation de l’utilisateur dans Peergos.

## Contrôles exécutés

- `node --check` sur `peergos-guuu-suite/assets/js/app.js` et `modules.js`.
- `python3 -B -m unittest -v tests.test_peergos_suite tests.test_peergos_launcher_cycle119`
  a réussi avec 14 tests, dont les tests importés du packager du cycle 116.
- `python3 -B tools/audit_peergos_permissions.py` a réussi pour les huit
  manifestes et le manifeste de la suite.
- `git diff --check` a réussi.

## Portée de la vérification

Ce contrôle ne contacte aucun compte ou service de production. Il ne valide
pas le DNS, le certificat, les en-têtes HTTP ni les grants d’une installation
réelle. Le chargement des huit modules dans une instance isolée figure dans
[QA_CYCLE120.md](QA_CYCLE120.md). Après déploiement, vérifier l’origine réelle,
les dialogues de consentement et les opérations sur des données de test.

La version compacte conserve la conversion navigateur de Clip Studio suspendue.
Son packager omet les bibliothèques FFmpeg inutilisées. L’absence de migration
des espaces privés et grants des anciennes applications reste documentée dans
[PEERGOS_SUITE_DATA.md](PEERGOS_SUITE_DATA.md).

## Sources primaires consultées le 15 décembre 2026

- [Applications personnalisées Peergos](https://book.peergos.org/features/apps.html)
  décrit les origines isolées, les permissions et les grants.
- [AppSandbox à la révision épinglée](https://github.com/Peergos/web-ui/blob/d240ea420338713aa8ac6c4c1b2bba08aaf79dd5/src/components/sandbox/AppSandbox.vue)
  fournit le contrat amont utilisé par le correctif.
