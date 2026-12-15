# Cycle 120 — vérification native et préparation de la mise en ligne

## Résultats observés le 15 décembre 2026

BrowserOS Neo est accessible. Sur une instance Peergos isolée, avec le JAR
candidat du cycle 119 et un compte synthétique, la suite installée affiche le
menu GUUU. Media Center, PDF Studio, Kanban, Clip Studio, Agenda, Podcaster,
Comics & Manga et Wiki ont chacun affiché leur contenu dans le bac à sable.
Le dialogue de protection du changement de module a également été observé.
Ces essais vérifient le chargement et la navigation. Ils ne couvrent pas toutes
les opérations de chaque module ni les codecs et transferts volumineux.

Sur `guuu.fr`, l’extension Peergos_GUUU 1.0.1 est installée et visible dans
le Lanceur. Le serveur de production utilise encore son image stable. Le
lancement avec cette version du serveur a donné une erreur de configuration.
Le candidat corrigé n’a pas été déployé. L’instance de test temporaire a été
arrêtée après la revue. Les données de production ont été conservées.

Le résolveur DNS public a répondu NXDOMAIN pour le sous-domaine d’isolation
réel de l’application et pour un nom de contrôle sous `guuu.fr`. Le domaine
principal répond en HTTPS. Les sous-domaines d’applications doivent pouvoir
atteindre le même serveur Peergos. Le test ne permet pas de déduire la
configuration effective de Zoraxy. L’accès au panneau DNS et au VPS n’était
pas disponible dans cette session.

## Transmission à l’agent VPS

1. Vérifier la zone DNS publique et créer une entrée générique `*.guuu.fr`
   vers le VPS si elle manque. Conserver les entrées explicites de `guuu.fr`
   et `api.guuu.fr`.
2. Fournir un certificat TLS valide pour `*.guuu.fr` et vérifier sa chaîne
   et son renouvellement. Le certificat du domaine racine reste nécessaire.
3. Router les sous-domaines d’isolation vers le même backend HTTP
   `10.8.0.4:8888`. Préserver le Host original pour ces requêtes, le chemin
   et le schéma HTTPS transmis au backend. Conserver les règles explicites
   existantes pour `guuu.fr` et `api.guuu.fr` sur 8888 et 3333.
4. Préserver les en-têtes CSP, COOP, COEP et CORP renvoyés par Peergos.
   Vérifier depuis Internet DNS, TLS et réponse HTTP sur un sous-domaine
   réellement généré par Peergos, puis ouvrir GUUU dans un navigateur.
5. Après correction réseau, déployer le candidat du cycle 119 avec sauvegarde
   cohérente de l’état local, conservation de l’image stable et procédure de
   retour arrière. Vérifier le menu et les ouvertures fichier/dossier sur
   des données synthétiques. Confirmer séparément une écriture et une lecture
   de bloc dans le bucket S3 configuré, puis la persistance après redémarrage.

## Sources primaires consultées

- [Applications personnalisées Peergos](https://book.peergos.org/features/apps.html)
  décrit les sous-domaines isolés, le service worker et les permissions.
- [Sources de l’interface Peergos](https://github.com/Peergos/web-ui)
  permettent de vérifier les branches de lancement de la révision épinglée.
- [Documentation Podman des volumes](https://docs.podman.io/en/stable/markdown/podman-run.1.html)
  décrit les montages et les options de sécurité à conserver lors du déploiement.

Le mode AnythingLLM n’est pas configuré dans cet environnement. Les sources
primaires publiques ont été consultées directement. La vérification complète
de la persistance S3 après redémarrage reste à effectuer.
