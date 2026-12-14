# Cycle 100 — progression privée isolée par grant

Date : 14 décembre 2026. Vérifications exécutées sur `main` après intégration
du frontend et des tests (`17e66d0`, `e0e0a51`, `dda360d`, `c1760cd`).

## Changement validé

Le Media Center calcule une portée mémoire par grant avec SHA-256 du séparateur
de domaine et du seul identifiant court du grant. La clé persistée a la forme
`v2:<scopeDigest>:<mediaPath>`. La promesse de calcul est mise en cache par
grant; les octets du média, les URL de média et l’identifiant brut ne sont pas
hachés ni enregistrés dans `watch-progress.json`. Le conteneur privé reste
`{items:{...}}`; aucun CDN, paquet ou réglage CSP n’a été ajouté.

Toutes les lectures de progression, cartes Reprendre, tris/barres, reprises du
lecteur, temporisations, événements de pause/fin, capture avant changement de
lecteur et Retry utilisent cette même clé v2. Les nouvelles écritures échouent
fermées si Web Crypto ou la clé préparée n’est pas disponible. Une clé legacy
path-only peut alimenter l’interface seulement quand son propriétaire est
prouvé unique. Avec plusieurs grants actifs, cela exige le résultat d’un scan
complet de la session courante; une liste de grants issue du cache ne prouve
pas la couverture. Un scan incomplet ou une propriété ambiguë masque la
progression legacy. Les clés et entrées voisines restent préservées lors des
fusions et des reprises réseau.

L’audit backend/DB ne justifie aucun changement : le preview accepte la forme
privée `{items:{...}}`, borne le JSON de progression à 1 Mio et écrit le fichier
atomiquement. Aucun schéma ni route n’impose une clé égale au chemin relatif.

## Tests automatisés

- `node --test peergos-mediacenter/tests/phase3.test.cjs` : **209/209 réussis**,
  0 échec, 0 ignoré.
- `python3 tools/run_validation.py` : **6/6 suites réussies** — Media Center
  Phase 3, catalogue de sorties Agenda, Phase 4 complète, tests unitaires du
  preview, tests locaux sûrs Phase 5, audit des permissions Peergos.
- Les scénarios Phase 3 vérifient notamment : clé stable au même grant/média;
  séparation du même chemin entre deux grants; payload sans grant ID brut ni
  URL; reprise legacy mono-grant; propriétaire unique seulement après scan
  multi-grants complet; refus sur catalogue multi-grants incomplet sans preuve
  d’ownership; refus de la clé legacy ambiguë; lecture différée du lecteur,
  timers, événements pause/fin, capture, merge/retry et erreurs de sauvegarde.
- `node --check peergos-mediacenter/assets/js/app.js`,
  `node --check peergos-mediacenter/tests/phase3.test.cjs` et
  `git diff --check` : réussis.

## Revue BrowserOS Neo

**PASSÉE** pour la reprise legacy mono-grant, sur un onglet dédié et un aperçu
synthétique local. L’UI a scanné la fixture `synthetic-unsupported-codec.mkv`
et a affiché la rangée « Reprendre la lecture » avec cette fiche et son état
seedé à 12/60 secondes (le résumé visuel arrondit à « 0 min vus »). Aucun
lecteur n’a été lancé. Le fichier `watch-progress.json` est resté identique au
seed après l’affichage; aucun PUT de progression n’a été observé. Le scan a
enregistré le catalogue synthétique; le mock ne fournit pas de compteur global
de requêtes PUT.

L’aperçu statique était `http://127.0.0.1:36033/` et `PEERGOS_API_BASE` valait
`http://127.0.0.1:39683/peergos-api/v0`; ces ports étaient éphémères et liés à
loopback. Après correction du montage synthétique, GET `/grants/` a répondu
200 avec `Access-Control-Allow-Origin: http://127.0.0.1:36033`. Le préflight
OPTIONS sur `/data/watch-progress.json`, avec cette origine, méthode PUT et
en-têtes `accept, content-type`, a répondu 204 avec `Access-Control-Allow-Methods:
GET, PUT, OPTIONS` et `Access-Control-Allow-Headers: Accept, Content-Type`.
`Access-Control-Allow-Credentials` n’est pas envoyé : le client utilise
`credentials: same-origin`, donc n’envoie pas d’identifiants à l’origine API
distincte.

Le premier essai avait une erreur uniquement dans le script de montage de
preview : après avoir choisi l’API éphémère, le serveur statique conservait le
port factice `1` dans `connect-src`, alors que `PEERGOS_API_BASE` pointait sur
le port API. Ce décalage expliquait l’échec Fetch observé dans BrowserOS; le
script de test a ensuite aligné l’origine CSP et l’URL API. Aucun fichier du
projet ou de production n’a été modifié pour cette correction.

Le mock preview n’expose qu’un grant actif fixe; la double carte UI à chemin
identique sous deux grants n’a donc pas été rejouée visuellement. Les tests
automatisés synthétiques couvrent les deux grants et les deux checkpoints
indépendants, ainsi que l’échec fermé lorsqu’un cache partiel ne prouve pas le
propriétaire. Les serveurs loopback ont été arrêtés, le groupe BrowserOS de
test fermé et les répertoires d’état temporaire supprimés.

Aucun domaine public, runtime Peergos, grant réel, S3, secret, appareil ou
média utilisateur n’a été utilisé.

## Référence technique et limites

La documentation primaire [MDN — `SubtleCrypto.digest()`](https://developer.mozilla.org/en-US/docs/Web/API/SubtleCrypto/digest)
indique que cette API requiert un contexte sécurisé et ne prend pas en charge
une entrée en flux. L’entrée du calcul est ici seulement un identifiant court,
calculé une fois par grant et gardé en cache mémoire; aucun contenu média n’est
lu pour calculer la portée. Ce test ne prouve pas la disponibilité de Web
Crypto dans chaque navigateur Peergos ni l’état réel d’un stockage Peergos.
