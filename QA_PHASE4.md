# QA — Phase 4 : applications complémentaires

## Portée

Les sept applications Phase 4 sont intégrées et couvertes par les contrôles ci-dessous : PDF Studio, Kanban, Podcaster, Wiki, Comic Reader, Agenda (`peergos-calendar-view`) et Clip Studio. Les tests sont des contrôles statiques Node.js et des essais unitaires locaux. Ils ne lancent ni navigateur ni serveur Peergos.

## Contrôles et exécution reproductible

Depuis la racine du dépôt `guuu` :

```sh
node --test peergos-phase4-tests/phase4.test.cjs
find peergos-pdf-studio peergos-kanban peergos-podcaster peergos-wiki peergos-comic-reader peergos-calendar-view peergos-clip-studio peergos-phase4-tests -type f \( -name '*.js' -o -name '*.cjs' \) -print0 | xargs -0 -n1 node --check
git diff --check
```

Résultats exécutés dans le worktree QA sur les sept applications :

- `node --test --test-reporter=dot peergos-phase4-tests/phase4.test.cjs` : **14 tests réussis, 0 échec**.
- `node --check` : succès pour tous les fichiers `.js` et `.cjs` des sept applications et du dossier de tests, y compris les bundles JavaScript locaux.
- `git diff --check` : succès, aucune sortie.

La suite valide les champs et limites des sept manifests, les permissions attendues, les références locales HTML/CSS, l’absence de CDN/références externes, `eval`, `new Function` et affectations `innerHTML`, ainsi que l’absence de routes CalDAV, WebDAV et FUSE non documentées. Elle contrôle les routes documentées de picker, fichiers choisis, grants, données privées et sauvegarde utilisées par les applications.

Pour Agenda, les tests vérifient les trois bundles FullCalendar 6.1.15 et ICAL.js 2.2.1 par SHA-256, l’existence des notices MIT/MPL-2.0 et les routes `/data/calendar.json`, `/file-picker?extension=ics` et `/save/calendar.ics`; aucune route CalDAV n’est employée. Un test unitaire exécute les fonctions de sérialisation iCalendar du code : les événements toute la journée gardent `VALUE=DATE`, tandis que les événements horodatés sont écrits en UTC. Les vues FullCalendar, l’import local/Peergos et l’export sont aussi vérifiés statiquement.

Pour Clip Studio, les tests contrôlent le SHA-256 des quatre fichiers FFmpeg et la présence des licences MIT. Le fichier core single-thread exact fait **32 129 114 octets** (environ 32,13 MB décimaux ou 30,64 MiB; interface et notices l’arrondissent à « environ 31 MiB »). Les notices épinglent `@ffmpeg/ffmpeg` 0.12.10 et `@ffmpeg/core` 0.12.6, leurs intégrités npm, les SHA des assets locaux et le patch local qui remplace l’URL unpkg du worker par `./ffmpeg-core.js`. Les tests vérifient les URLs locales `coreURL`/`wasmURL`, les arguments de découpe/remux, la lecture du résultat et l’export vers le dialogue Peergos. Ils ne lancent pas FFmpeg dans un navigateur.

La provenance a également été vérifiée avec `npm view` pour les deux versions : les métadonnées déclarent la licence MIT, les intégrités consignées dans les notices et le même `gitHead` `e0d4c62a229ba58ea0c6e6b881e289f2fefe97c4`. La page officielle des releases liste le couple `@ffmpeg/ffmpeg` v0.12.10 / `@ffmpeg/core` v0.12.6; `git ls-remote` résout le tag `v0.12.10` vers `c3a763857c5e615ae8674715ad5e4f63ff469e9d`. Ce hash de tag diffère du `gitHead` npm, aussi la QA consigne les deux métadonnées sans affirmer qu’ils désignent le même commit. Les fichiers de licence MIT sont présents. Les bundles modifiés localement sont identifiés par leurs hashes livrés, qui incluent le patch du worker.

Les deux smoke tests de bibliothèques précédemment ajoutés restent actifs : PDF Studio crée, fusionne, supprime et pivote un PDF en mémoire puis le recharge via `pdf-lib@1.17.1`; Comic Reader effectue un aller-retour ZIP en mémoire via `jszip@3.10.1`. Les hashes SHA-256 et notices/licences des deux vendors sont vérifiés.

## Limites et essais runtime bloqués

Aucune instance ni aucun compte Peergos de test n’est disponible. Le consentement réel au picker/grant, l’authentification, les formats de réponses du serveur, les permissions Peergos, la lecture/écriture des fichiers ou données privées, les lancements/permissions des manifests, et le comportement de la CSP restent non vérifiés en runtime.

Aucun test navigateur ou E2E n’a été exécuté. En particulier, le chargement effectif des workers same-origin/WASM sous la CSP Peergos, le téléchargement et l’exécution du core FFmpeg, le traitement de vidéos réelles, les codecs/conteneurs disponibles, la sortie remuxée, la sauvegarde Peergos et les commandes média du Podcaster ne sont pas validés. Les tests Agenda n’établissent pas la compatibilité avec tous les clients iCalendar ni les fuseaux horaires/règles de récurrence au-delà des assertions décrites. L’accessibilité avec technologies d’assistance et le comportement offline ne sont pas mesurés.
