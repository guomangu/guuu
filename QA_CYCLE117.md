# QA Cycle 117 — continuité du contrôleur Peergos

## Incident confirmé

Le journal rapporté vers 02 h 30 indique deux délais dépassés sur une lecture
`podman inspect`. Le contrôleur a alors arrêté Peergos. La durée exacte des
commandes et la cause système des délais ne sont pas établies. Cet incident
ne démontre pas un OOM. Le démarrage compact du cycle 115 avait auparavant
répondu HTTP 200 puis terminé avec le code 143, sans cause exacte établie.

## Protection et fonctionnement dégradé

Au démarrage, le contrôleur identifie le conteneur par son ID canonique et son
PID, résout son scope systemd et son cgroup de processus, puis mémorise le
temps de démarrage du PID ainsi que les identités de fichiers des cgroups.
Une lecture de diagnostic transitoirement indisponible peut être réessayée
dans la limite prévue par le contrôleur. Si l’identité initiale ou les limites
ne peuvent pas être vérifiées, le contrôle échoue de manière sûre.

En régime stable, les cycles de contrôle utilisent les informations locales
du noyau. Ils vérifient l’état et le temps de démarrage du PID, son chemin
cgroup, les identités des cgroups et leurs limites strictes. Cela évite de
dépendre d’un `podman inspect` ou de `systemctl` à chaque cycle. La limite
mémoire dure, l’interdiction du swap et le plafond CPU restent contrôlés.
Les limites souples sont relues après modification. Une mise à jour CPU au
résultat incertain n’est pas répétée et ne permet pas de poursuivre sur une
supposition. Une perte d’identité, une dérive des limites ou un contrôle
indisponible provoque un arrêt ciblé du conteneur identifié.

## Reprise et limites

Le contrôleur ne redémarre pas automatiquement un conteneur arrêté. Avant
une reprise autorisée, vérifier l’état du service, la disponibilité des
contrôles et les limites effectives. Une vérification HTTP ponctuelle ne
prouve pas la stabilité ni l’intégrité d’un transfert interrompu. Aucune
reprise ou suppression d’objet S3 n’est effectuée par ce correctif.

Les tests locaux sont hermétiques. Ils ne mesurent pas la pression réelle
de l’hôte et ne valident pas la continuité d’un transfert de production.
La vérification réelle du service et du stockage reste distincte et exige
une autorisation adaptée. Aucun accès à la production, aux secrets ou aux
fichiers utilisateur n’est requis pour ce cycle documentaire.
