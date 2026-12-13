# QA — sondes minimales des serveurs Preview (Cycle 70)

## Portée

Les deux processus Preview indépendants exposent maintenant `GET` et `HEAD`
sur le chemin exact `/__health`. La réponse `GET` est toujours `200`, avec le
corps `ok\n`, `Content-Type: text/plain; charset=utf-8`, une longueur fixe et
`Cache-Control: no-store`. `HEAD` conserve les mêmes en-têtes sans corps.
Les méthodes non admises reçoivent `405`, `Allow: GET, HEAD` et un corps
constant. Ces réponses omettent `Server` et `Date`; la route API n'ajoute pas
d'en-tête CORS, même si la requête fournit un `Origin`.

Les tests vérifient le chemin exact, les méthodes inconnues, GET/HEAD,
l'absence de CORS/version/horodatage, ainsi que l'absence de lecture de
l'environnement, de l'état applicatif et du corps de requête par la sonde API.
Le POST négatif utilise un corps synthétique borné à 64 Kio et confirme que le
handler le refuse avant de tenter de le lire. Un mauvais chemin statique reste
`404`; l'API renvoie `400` pour un chemin hors de son préfixe de routes, sans
traiter ces variantes comme une sonde.

## Vérifications exécutées

Les serveurs de test sont démarrés sur des ports éphémères de loopback et sont
arrêtés par les fixtures. Aucun service long-running n'a été lancé.

| Commande | Résultat |
|---|---|
| `python3 -m unittest tests.preview.test_preview_health -v` | **9/9 PASS** (cible Cycle 70) |
| `python3 -m unittest discover -s tests/preview -p 'test_*.py' -v` | **53/53 PASS**, zéro échec/skip sur les tests Preview API, configuration, santé, statique et upload simulé |
| `python3 -m py_compile tools/check_preview.py tests/preview/test_preview_health.py tools/preview_config.py tools/preview_server.py tools/preview_api.py` | PASS |
| `git diff --check` | PASS |

La suite teste aussi `tools/check_preview.py` avec les deux serveurs éphémères
et une configuration injectée par mock. Le CLI lit les clés Preview avec
`preview_config.resolve_preview_values` (lecteur allowlisté, sans exécuter
`.env`), ne résout aucun nom de domaine, n'accepte que des IP littérales
loopback, RFC1918 ou ULA IPv6, utilise un délai de 1,5 s et retourne `0` en cas
de succès, `1` si un endpoint échoue et `2` si la configuration/destination
est rejetée. Les adresses publiques, link-local, multicast, unspecified et
IPv6 avec scope ID sont rejetées avant toute ouverture de socket.

Le CLI n'a pas été lancé contre les valeurs de l'environnement de l'utilisateur:
cela aurait sondé des ports configurés potentiellement servis par une instance
durable. Sa logique a été testée en hermétique sur loopback éphémère. Aucun
appel n'a été fait à `guuu.fr`, Peergos, S3 ou une instance de production; aucun
média ni secret n'a été lu. Aucune revue BrowserOS n'était nécessaire pour ce
changement sans interface.

## Limites de preuve

Ces sondes confirment uniquement que le processus Preview local répond sur ses
routes de santé. Elles ne prouvent pas la disponibilité de `guuu.fr`, l'état
d'une session ou d'une authentification, un grant Peergos, un accès S3, ni la
santé d'un service de production. Aucun `healthcheck` Compose ou probe
Kubernetes n'a été ajouté; les processus Preview restent indépendants de
Compose.
