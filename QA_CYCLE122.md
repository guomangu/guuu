# Cycle 122 — mise en service avec DNS wildcard

## Résultat

Le 15 décembre 2026, le nom générique `*.guuu.fr` résout vers le VPS et
la vérification TLS du nom d’isolation réussit. La réponse de `sandbox.html`
contient la CSP de bac à sable et COEP. Le routage conserve le Host nécessaire
à Peergos. Le domaine principal reste sur le port 8888 et l’API sur 3333.

Le JAR du cycle 119 a été mis en service avec l’image locale du candidat 119.
Son SHA-256 est
`b6e8b32b3e78d85ba46a60665c48c7d5907c1617228a7fd2bb7d889cdf047d95`.
L’index HTTPS public correspond au candidat. Le conteneur stable précédent est
arrêté et conservé pour le retour arrière. Une sauvegarde de l’état local a été
créée après arrêt et vérifiée par lecture de l’archive et SHA-256. Elle se trouve
dans `/home/gamo/.local/state/guuu-prod-121/`, avec accès restreint. Elle ne
contient pas les blocs du bucket S3.

Les unités utilisateur `guuu-peergos-prod-121.service` et
`guuu-peergos-controller-121.service` sont actives et activées au démarrage.
Le contrôleur conserve les limites de mémoire et CPU. Le superviseur exécuté
depuis l’état local a une copie identique dans `tools/run_peergos_release.py`.
Ne jamais démarrer simultanément les deux conteneurs sur le même volume.

## Route API publique à corriger

Le GET de lecture `/api/v0/blockstore/props` répond 200 sur `guuu.fr` et
404 sur `api.guuu.fr`, avec TLS valide pour les deux. Dans le conteneur, le
même GET répond 200 avec `Host: guuu.fr` et 404 avec `Host: api.guuu.fr`.
Cela indique une incompatibilité possible de l’en-tête transmis par le proxy
ou de la sélection de sa règle. La configuration effective de Zoraxy n’a pas
été inspectée. Vérifier la priorité de la règle explicite `api.guuu.fr`, son
backend HTTP `10.8.0.4:3333` et l’en-tête `Host: guuu.fr` transmis à Peergos.
Les sous-domaines d’isolation doivent conserver leur Host original. Refaire le
GET public après correction et vérifier le routage dans les journaux du VPS.

## Vérification dans BrowserOS Neo

Sur `https://guuu.fr`, le navigateur a confirmé un contexte sécurisé et isolé.
Le menu latéral GUUU et le contenu de Media Center, PDF Studio, Kanban,
Clip Studio, Agenda, Podcaster, Comics & Manga et Wiki ont été observés sur
l’instance de production. Les dialogues de protection de navigation ont été
respectés. Les parcours d’édition, de conversion et les gros transferts restent
à vérifier selon les besoins de l’utilisateur.

Un fichier synthétique aléatoire de 2 Mio a été téléversé puis téléchargé par
Drive. Son SHA-256 après téléchargement est identique. Le fichier de test a
ensuite été supprimé de la vue Drive. La liste S3 du préfixe du compte a montré
quatre objets récents et trois blocs récents ont été relus directement avec
une empreinte correspondant à leur clé de contenu. Cette corrélation temporelle
confirme une activité S3 récente, sans établir l’identité de chaque bloc avec
le fichier synthétique. Aucun objet S3 existant n’a été supprimé directement.
Un redémarrage complet suivi d’une nouvelle lecture du fichier de test reste à
effectuer dans une fenêtre d’exploitation dédiée.

## Exploitation et retour arrière

Consulter [le runbook](RUNBOOK_RELEASE_CYCLE121.md) et
[la construction](BUILD_CYCLE119.md). Les unités systemd sont dans
`~/.config/systemd/user/`. Le script de déploiement ponctuel et le superviseur
épinglé sont dans le répertoire d’état privé indiqué ci-dessus. Vérifier les
services avec `systemctl --user status guuu-peergos-prod-121.service` et
`systemctl --user status guuu-peergos-controller-121.service`.

En cas de retour arrière, arrêter le contrôleur et le service 121, vérifier que
son conteneur est arrêté, puis relancer le conteneur stable avec son superviseur
et son contrôleur. Vérifier les accès publics et les limites. Toute restauration
de données exige une analyse distincte des écritures postérieures à la sauvegarde.
