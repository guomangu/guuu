# Cycle 106 — Audit état et persistance Cast

## Conclusion

**Aucun schéma DB ni stockage persistant de session Cast n’est justifié à ce stade.** La session hypothétique doit rester en mémoire côté source et receiver jusqu’à démonstration d’un transport authentifié. La seule donnée durable à mettre à jour reste la progression média, écrite par l’application source dans `watch-progress.json` selon le mécanisme existant.

L’application ne contient pas de migrations ou schéma SQL identifiables. Les fichiers privés Media Center sont explicitement limités à `catalog.json` et `watch-progress.json` dans `peergos-mediacenter/assets/js/peergos-client.js`. Ajouter un document Cast persistant étendrait la surface de données sans besoin produit établi.

## État existant

- `app.js` conserve les grants, le média actif, le lecteur et le cache de portée de progression dans l’état JS en mémoire.
- La progression est lue et écrite séparément dans `watch-progress.json`. Les clés v2 dérivent d’un SHA‑256 de l’identifiant court du grant, puis incluent le chemin du média; les octets média ne sont pas hachés. La valeur de progression comprend seulement position, durée, horodatage et état terminé.
- Les écritures sont déclenchées par les événements du lecteur après démarrage réel de la lecture, envoyées par l’application source, sérialisées et bornées. Le store existant n’est donc pas un registre de sessions ni de receivers.
- Le client refuse tout fichier privé qui n’est pas dans sa liste autorisée. Une session Cast ne peut donc pas être persistée sans extension explicite de cette API.

## Modèle recommandé si une implémentation est autorisée

Ne persister ni dans Peergos, ni dans le stockage local navigateur :

- clé privée de session, secret de pairing, code/QR, nonce, jeton de reprise ou clé de chiffrement;
- `grantId`, chemin ou URL Peergos, cookie, URL privée, nom/id durable du téléviseur;
- tampon média, contenu reçu, journal de messages ou identifiant de session réutilisable.

Garder seulement en mémoire, avec portée à une lecture choisie : état de cycle de vie, clés éphémères, identifiant opaque aléatoire, compteur/séquence, capacités média strictement nécessaires et dernière position de lecture. Les journaux ne doivent contenir ni identifiant ni valeur permettant de relier une session à un grant ou à un appareil.

Le cycle de vie doit couvrir au minimum : `idle → awaiting-consent → pairing → active → stopped/expired`. Fermer et effacer l’état sur annulation, erreur d’authentification, fermeture du lecteur/source, déconnexion non récupérée ou expiration courte. Fixer la durée exacte seulement après définition du protocole et test d’interruption; elle ne doit pas créer un droit durable au média.

Si une signalisation devient incontournable, son stockage serveur éventuel ne peut contenir que des rendez-vous aléatoires éphémères, à usage unique, sans grant, chemin, URL, média ni clé privée; durée de vie courte, consommation atomique, limite de tentatives et suppression vérifiable. Cela nécessite une décision de menace et de rétention distincte; aucun besoin de ce type n’est démontré aujourd’hui.

## Progression et propriété de la source

La source reste l’autorité sur l’accès Peergos et sur `watch-progress.json`. Le receiver ne doit jamais pouvoir choisir ou écrire une clé de progression arbitraire. Après authentification de la session, ses messages peuvent uniquement fournir des observations de lecture typées et séquencées, bornées au média choisi. La source valide l’événement puis appelle le même chemin de sauvegarde existant.

Un disconnect, timeout, arrêt réseau ou retour d’état ne vaut pas événement `ended`; il ne doit ni marquer le contenu terminé ni écrire une position nulle. Conserver le dernier checkpoint validé si la session échoue. Tout état Cast doit rester exclu du document de progression, afin que le scan/reprise multi-grants et la limite actuelle du store ne deviennent pas un canal de partage de secret.

## Conditions de reprise

Avant toute migration, stockage additionnel ou changement au store de progression, exiger :

1. un spike local synthétique qui démontre lecture en flux et contre-pression sans média complet en mémoire;
2. un protocole standard dont l’authentification du receiver est liée à une approbation explicite et une preuve courte vérifiable;
3. une matrice des états éphémères, événements authentiques du lecteur, limites de rejeu, réauthentification et suppression;
4. des tests qui inspectent les documents Peergos, localStorage, journaux et messages pour démontrer l’absence des grants, clés, URL et identifiants persistants;
5. une justification démontrant pourquoi l’état ne peut pas rester éphémère. Sans ce besoin, ne créer aucune table, migration ni fichier JSON Cast.

## Validation de l’audit

Audit statique du worktree `worker_db`, branche `agent/worker_db`. Aucun code, schéma, migration, donnée ou service n’a été modifié; aucun test/runtime/device n’a été exécuté. Le résultat décrit le dépôt local et ne prouve pas le comportement d’une instance Peergos déployée.
