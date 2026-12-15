# Cycle 128 — Transferts et lecture adaptative

## Diagnostic

Deux chemins existent. Le gestionnaire de fichiers natif Peergos et la file
d’import de Media Center ont des implémentations distinctes. Le code de la
file ne régule que les imports effectués depuis Media Center.

Dans la file précédente, le temps complet de chaque requête était considéré
comme du travail actif. Avec la cible de 30 %, une requête de 100 ms entraînait
environ 233 ms de délai supplémentaire. Un retard de timer pouvait aussi réduire
la taille des blocs et la cible jusqu’à 1 %, avec une récupération lente. Le
réseau, la cryptographie et le stockage contribuent à la durée d’une requête.
Ces constats expliquent un ralentissement possible dans cette file. Le parcours
utilisé et les mesures du transfert signalé restent à confirmer.

Le code natif web de Peergos 1.46 prépare un arbre de hachage avec
`HashTree.buildParallel`, puis réinitialise le lecteur du fichier avant de
préparer l’envoi. Cette phase locale peut précéder le trafic d’envoi. Peergos
chiffre les blocs côté client. Les notes de version 1.46 indiquent aussi un
correctif de lenteur pour les applications desktop et Android. La version
1.32 mentionne un correctif de dépassement des offsets au-delà de 2 Gio.
Aucune de ces observations ne permet d’attribuer avec certitude le transfert
signalé à un défaut précis de la voie native.

Sources consultées le 15 décembre 2026
- [Drive.vue, révision 5fe0c23 de Peergos/web-ui](https://github.com/Peergos/web-ui/blob/5fe0c23267e7d8cc919ff17f31fa4439f1ecd59f/src/views/Drive.vue#L2890)
- [Notes Peergos/web-ui 1.46](https://github.com/Peergos/web-ui/releases/tag/v1.46.0)
- [Notes Peergos/web-ui 1.32](https://github.com/Peergos/web-ui/releases/tag/v1.32.0)
- [Architecture et chiffrement Peergos](https://github.com/Peergos/Peergos)

À 2 100 000 000 octets, la limite théorique de transmission seule est de
168 s à 100 Mbit/s et 16,8 s à 1 Gbit/s. Une offre fibre peut avoir un débit
montant différent. Les 2,1 Go décimaux représentent environ 1,96 Gio. Un
fichier de cette taille requiert 2 003 requêtes à 1 Mio par bloc. À 100 ms
par requête, la latence séquentielle représente déjà 200,3 s, hors traitement.
La vitesse de la connexion montante, le trajet VPN/proxy, les temps de chiffrement
et les acquittements Peergos/S3 restent à mesurer sur le transfert concerné.

## Correction et simulation

La file déduit l’attente réseau de l’attente coopérative calculée sur la
préparation synchrone. Cette attente est limitée à 25 ms et supprimée après
le dernier bloc. Les retards de timers restent des indications et ne réduisent
plus durablement la taille des blocs. Les acquittements séquentiels, les limites
mémoire, la pause et la vérification de reprise restent en place. Il ne s’agit
pas d’un quota CPU. Les données de reprise sont inchangées.

La commande `node tools/benchmark_upload_pacing.cjs` compare le code avant
correction et le code courant avec une horloge virtuelle. Elle simule 2,1 Go,
2 003 requêtes, 8 Gio/8 cœurs annoncés et un coût de préparation nul. Elle
n’envoie aucun octet et n’exécute aucun chiffrement.

| Latence par requête | Avant, temps virtuel | Après, temps virtuel |
| --- | ---: | ---: |
| 10 ms | 68,102 s | 20,030 s |
| 100 ms | 669,002 s | 200,300 s |
| 500 ms | 3 339,001 s | 1 001,500 s |

Les temps incluent l’arrondi des attentes simulées. Les résultats décrivent
le régulateur, sans prédire les performances du site ou de la fibre.

## Lecteur et validation

Le mode Ajuster suit le rapport de la vidéo après chargement et lors d’un
changement de dimensions. Le mode Remplir utilise un cadre 16:9 et peut
recadrer les bords. Les commandes indiquent leur état avec `aria-pressed`.
Le panneau d’import disparaît des vues lecteur, détails et bibliothèque.
Une commande permet de retrouver une file active ou en attente.

BrowserOS Neo a vérifié la lecture de deux clips synthétiques 320×180 et
180×320 sur la prévisualisation locale `http://127.0.0.1:18889/`, avec les
modes d’affichage et les contrôles visibles. Les captures ont confirmé le
cadre portrait et le recadrage horizontal. L’import réel, les codecs de tous
les appareils et le chemin de production restent à valider séparément.

Aucun média, compte ou stockage utilisateur n’a été utilisé pour ces essais.
Voir aussi [l’audit du stockage](QA_CYCLE128_STORAGE.md).
