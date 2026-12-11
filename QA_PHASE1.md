# Checklist QA — Phase 1

Cette checklist vérifie les fichiers et les prérequis locaux. Elle ne prouve ni le démarrage de Peergos, ni l'accès à S3, ni la validation de certificats sur un domaine réel.

## Acceptation statique

- [ ] L'exemple d'environnement ne contient aucun secret réel; `.env` et les données persistantes sont ignorés par Git.
- [ ] Le Compose expose uniquement les ports nécessaires; l'API Peergos sur `8000` reste privée au réseau Compose.
- [ ] `PEERGOS_IMAGE` et `CADDY_IMAGE` sont volontairement vides dans `.env.example`; une fois `.env` renseigné, chaque valeur contient une référence `image:tag` explicite ou un digest, et Compose refuse les valeurs vides. Aucun `PEERGOS_TAG` inutilisé ne laisse l'image implicite.
- [ ] Les arguments Peergos, le chemin du volume de données, la configuration S3 et les paramètres mémoire sont documentés comme dépendants de la version choisie.
- [ ] Caddy ne configure pas `tls { dns <provider> ... }` avec une image standard sans module DNS. Le wildcard est présenté comme conditionné à DNS-01, à un provider construit dans Caddy et à un domaine correctement configuré.
- [ ] La documentation décrit ports, DNS, préparation des identifiants S3, protections des secrets et étapes manuelles avant tout démarrage.
- [ ] Aucun compte, ressource DNS/S3 ou déploiement n'est créé pendant cette phase.

## Commandes locales facultatives

Depuis la racine du projet, après avoir créé un `.env` local à partir de `.env.example` avec des valeurs de test non sensibles :

```sh
docker compose config --quiet
```

Cette commande valide la syntaxe et la résolution Compose sans démarrer les services. Elle nécessite Docker Compose et un environnement dont les variables sont définies; ne pas afficher ou publier un `.env` réel dans les logs.

Compose doit refuser les images ou paramètres obligatoires absents plutôt que résoudre une image flottante par défaut. Les clés S3 passées en arguments de lancement peuvent être visibles via les métadonnées/inspection Docker et la liste des processus; protéger l'accès à l'hôte et au démon Docker, et ne pas traiter le seul `.gitignore` comme un coffre de secrets.

Si Caddy est installé localement et que son binaire correspond aux modules référencés :

```sh
caddy validate --config Caddyfile --adapter caddyfile
```

`caddy validate` ne vérifie pas l'émission d'un certificat. Un Caddy standard rejettera un provider DNS absent de son build. Ne pas lancer `docker compose up`, ne pas joindre un endpoint S3 et ne pas modifier de DNS dans cette phase.

## Limites à reporter

- Un `docker compose config` réussi ne confirme pas que l'image existe, que ses options CLI sont valides, ni que le backend S3 accepte les paramètres.
- La validation TLS wildcard requiert un domaine, des enregistrements DNS, un provider DNS pris en charge dans le build Caddy et un accès ACME; elle reste hors de portée ici.
- Le bon fonctionnement du réseau P2P et l'absence de métadonnées en clair côté stockage demandent une instance Peergos réelle et des tests dédiés ultérieurs.
- Pour la phase applicative, vérifier que les Custom Apps ne chargent aucune ressource externe (CSP sans CDN); la CSP ne contrôle pas les échanges WebRTC, donc seules des apps de confiance doivent être installées.
- Le stockage S3 devra autoriser le CORS requis par les clients Peergos, à définir suivant la configuration réelle et avec une origine minimale; aucune règle n'est appliquée à un bucket durant cette phase.
- Les sous-domaines de Custom Apps dépendent d'un TLS wildcard fonctionnel. Sans certificat wildcard, leur parcours d'installation et de lancement reste à tester sur une instance réelle dans une phase ultérieure.
