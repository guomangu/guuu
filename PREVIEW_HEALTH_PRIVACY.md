# Revue de confidentialité — sondes Preview

## Portée

Cette revue porte sur le contrat attendu des sondes `GET`/`HEAD /__health`
des deux processus de prévisualisation : le serveur statique et le simulateur
d’API. Elle ne modifie ni la base de données ni le stockage. Elle n’ouvre pas
`.env` et ne consulte aucune valeur d’environnement, donnée utilisateur ou
média.

La sonde est une indication minimale de disponibilité du processus HTTP qui la
sert. Elle n’est pas un contrôle de disponibilité applicatif ou de ses
dépendances.

## Contrat de confidentialité requis

- Le chemin reconnu est exactement `/__health`, sans paramètres nécessaires.
  Les autres chemins conservent le routage existant et ne doivent pas être
  traités comme des alias de santé.
- `GET` répond avec le statut 200 et le corps fixe `ok` suivi d’un saut de
  ligne. `HEAD` répond avec les mêmes en-têtes et la même longueur annoncée,
  sans corps.
- Les réponses de santé utilisent un type de contenu fixe et
  `Cache-Control: no-store`; elles ne reflètent aucune entrée de la requête.
- La réponse ne contient ni version, nom d’hôte, PID, métrique, chemin, état
  d’application, configuration, ni donnée lue depuis un fichier, une base ou
  un stockage.
- Point d’attention trouvé dans le code existant avant l’ajout de la sonde :
  `PreviewStaticHandler` définit `server_version = "GuuuStaticPreview/1"`;
  l’API hérite du `BaseHTTPRequestHandler` standard. `send_response()` ajoute
  un en-tête `Server` contenant cette valeur ou l’identification Python par
  défaut. Pour que la sonde n’expose pas de version, son chemin de réponse doit
  éviter ce header (par exemple avec `send_response_only()` et des en-têtes
  fixes), ou le supprimer explicitement pour cette réponse. La constance du
  corps seule ne suffit pas.
- Seuls `GET` et `HEAD` sont admis. Une autre méthode sur `/__health` répond
  `405` avec `Allow: GET, HEAD`; ce chemin ne lit pas le corps de la requête et
  ne réalise aucune écriture. Une route inexistante ne devient pas une sonde.
- Le serveur API ne doit pas passer par son helper de réponse JSON habituel si
  celui-ci ajoute `Access-Control-Allow-Origin`. La sonde n’a besoin d’aucun
  CORS; l’en-tête ACAO doit rester absent, même si la requête contient un
  `Origin`. `OPTIONS` ne devient pas un préflight autorisé.
- Le handler ne consulte pas de fichier d’état, de DB, d’environnement ou de
  dossier. La configuration éventuellement lue par le script de smoke-check
  est distincte de la réponse HTTP et ne doit pas être imprimée.

## Frontière et limites

Une réponse positive signifie uniquement que ce listener Preview a répondu à
la requête sur son adresse et son port locaux configurés. Elle ne confirme pas
que les routes statiques ou simulées fonctionnent, que `guuu.fr` est accessible,
qu’une session ou un grant Peergos est valide, ni que Peergos, un bucket S3 ou
un environnement de production est sain. Le smoke-check doit se limiter aux
adresses locales privées configurées et à ces deux endpoints; il ne contacte
aucun domaine public.

## Comparaison documentaire

Docker Compose définit `healthcheck` sur les services conteneurisés et permet
`depends_on: condition: service_healthy` pour attendre qu’une dépendance soit
déclarée saine ([spécification services Compose](https://docs.docker.com/reference/compose-file/services/),
[ordre de démarrage](https://docs.docker.com/compose/how-tos/startup-order/)).
Kubernetes distingue les probes de liveness, qui peuvent déclencher un
redémarrage, et de readiness, qui retirent un pod non prêt du trafic
([documentation officielle](https://kubernetes.io/docs/concepts/configuration/liveness-readiness-startup-probes/)).
Ces modèles éclairent la différence entre « processus répond » et
« application prête », mais aucune sonde, dépendance ou configuration Compose
ou Kubernetes n’est ajoutée à ce projet.

## État de vérification

Ce document est une revue de conception et une analyse statique des helpers
existants. Il ne prétend pas avoir appelé les endpoints. Après intégration des
deux routes, les tests automatisés du jalon doivent confirmer les méthodes, le
corps/en-têtes, l’absence de CORS/version, les mauvais chemins et l’absence de
write; le smoke-check doit être vérifié uniquement avec des serveurs locaux
éphémères. Aucun serveur n’a été démarré par cette revue.
