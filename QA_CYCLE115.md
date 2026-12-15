# QA Cycle 115 — contrôleur et profil JVM compact

## Incident rapporté

Le premier démarrage avec un heap de 279 Mio a subi une forte pression mémoire.
`memory.current` dépassait `memory.high` et les compteurs `pgscan` augmentaient
fortement. Le processus a été arrêté de force. Ces observations indiquent du
reclaim important; elles ne suffisent pas à attribuer l’arrêt à un OOM.

Avec le profil compact `-Xms48m -Xmx192m -XX:ActiveProcessorCount=2`, le
serveur a répondu HTTP 200, puis le conteneur s’est arrêté après environ trois
minutes avec le code 143. Le journal du contrôleur indiquait
« Could not safely query or update the Peergos resource controller. »
L’ancienne erreur regroupait les erreurs système et les délais dépassés.
Un timeout ou une erreur système de Podman sous pression est une hypothèse
plausible. La commande exacte et la cause du signal ne sont pas établies.

## Profil reproductible

La configuration privée peut demander le plafond suivant, sans y ajouter de
secret.

```text
JAVA_TOOL_OPTIONS=-Xms48m -Xmx192m -XX:ActiveProcessorCount=2
```

Le runner calcule `Xmx` comme le minimum du plafond demandé, de la moitié de
`memory.max` et de 75 % du `memory.high` initial, arrondi vers le bas au Mio.
Il refuse un résultat inférieur à 64 Mio. `Xms` est le minimum entre la valeur
demandée et le quart du `Xmx` effectif, arrondi vers le bas au Mio avec un
plancher de 1 Mio. Le nombre de processeurs Java est borné par la demande et
le quota CPU calculé, avec un minimum de 1. Le profil demandé peut donc être
abaissé au démarrage. Par exemple, avec `memory.max=553 Mio` et
`memory.high=276 Mio`, le plafond calculé vaut 207 Mio. Avec le profil compact
et un quota CPU d’au moins deux cœurs, le résultat est `-Xms48m -Xmx192m
-XX:ActiveProcessorCount=2`.

Ces valeurs bornent le heap Java. La mémoire native, les piles, Metaspace et
le cache de pages comptent également dans le cgroup. Un HTTP 200 ponctuel ne
prouve pas une stabilité durable ni le fonctionnement d’un transfert.

## Contrôle et limites

Les requêtes de lecture `podman inspect` et `systemctl` peuvent être réessayées
une fois après un délai dépassé ou une erreur système. Une mise à jour dont
le résultat est incertain n’est pas
répétée. Les vérifications des limites restent obligatoires et un échec de
contrôle arrête le service de manière sûre. Les diagnostics identifient le
type d’opération et l’erreur sans publier les arguments ni la sortie brute.
Les changements CPU sont bornés et les écritures mémoire déjà à la cible sont
évitées afin de limiter les commandes sous pression.

Le contrôleur ouvre `memory.high` avec `O_NONBLOCK` lorsqu’il est disponible.
Sur les noyaux compatibles, cette option évite le reclaim synchrone dans le
contrôleur. La consommation peut rester au-dessus de la limite pendant une
durée indéterminée. Le readback vérifie la limite demandée sur le scope et le
leaf. Voir la [documentation cgroup v2 du noyau Linux](https://www.kernel.org/doc/html/v6.17/admin-guide/cgroup-v2.html#memory-interface-files).

Le quota CPU cible est arrondi vers le bas par pas de 0,05 CPU, ou de
0,01 CPU pour une cible inférieure à 0,05. Une hausse inférieure à 0,10 CPU
est différée. Une baisse est appliquée immédiatement pour respecter le budget.

La validation locale reproductible utilise `python3 -B tools/run_validation.py`.
Elle ne mesure pas le RSS, ne démontre pas la stabilité sur l’hôte et ne valide
pas le stockage S3. Un essai réel nécessitera une autorisation distincte et un
hôte stable. Ce cycle ne demande aucun accès au runtime de production, aux
secrets, au bucket ou aux fichiers utilisateur.
