# QA Cycle 37 — Audit des transactions du sidecar musical

Date : 2026-12-13
État : audit documentaire intégré; prochaine priorité proposée au Cycle 38.

## Résultat de l’audit

L’objectif « Validation réelle — stockage Peergos/S3, upload MKV, streaming et
musique » reste bloqué séparément. Dans l’environnement de ce cycle, les ports
locaux `10.8.0.4:8888` et `:3333` n’étaient pas joignables; le bus systemd
utilisateur a refusé la connexion (`Operation not permitted`) et Podman n’a pas
pu écrire sous `/run/user/1000` (système de fichiers en lecture seule). Aucun
service, navigateur ou compte n’a été utilisé. Aucun `.env`, fichier audio,
MKV, bucket ou donnée Peergos n’a été lu ou modifié.

Les quatre revues spécialisées ont produit les constats suivants :

- **Frontend :** aucun défaut actionnable identifié dans les huit apps. Les
  contrôles natifs et les indications de focus restent disponibles; la
  coloration du focus de piste dans Podcaster est cohérente avec la technique
  WCAG C15 examinée.
- **Backend :** `stage_command` contient une course de mise à jour du sidecar
  musique. Deux processus peuvent lire la même ancienne version de
  `metadata.json`, préparer chacun une liste, puis atteindre le remplacement
  atomique. Si les deux comparaisons d’octets ont lieu avant le premier
  remplacement, le dernier `os.replace` peut perdre l’entrée de l’autre
  transaction. La relecture/comparaison existante protège certains ordres, mais
  n’est pas un compare-and-swap. Le verrou natif existant protège FFmpeg, pas
  cette transaction de staging.
- **Persistance/configuration :** aucun autre défaut actionnable trouvé hors
  des prérequis d’identité et runtime déjà documentés comme bloqués.
- **Tests et DX :** les tests de musique couvrent append séquentiel, compatibilité
  legacy, doublons, sidecars malformés, rollback et plafond de pistes. Ils ne
  testent aucune concurrence thread ou multiprocessus. Le schéma metadata est
  parsé et certains contrats sont reproduits par assertions maison, sans
  validation par un moteur Draft 2020-12.

## Comparaison et décisions

Les sources publiques ont été examinées pour les concepts et les licences; aucun
code ni binaire n’a été copié ou ajouté :

- [Peergos/Peergos](https://github.com/Peergos/Peergos), AGPL-3.0 : le dépôt
  décrit le chiffrement côté client en blocs indépendants de 5 MiB et fournit
  les paramètres du blockstore S3. Il signale aussi des problèmes MinIO avec
  lectures authentifiées et écritures directes. Cette architecture confirme
  qu’un client objet S3 seul ne valide pas les grants Peergos ni le chiffrement
  côté client.
- [jellyfin/jellyfin-web](https://github.com/jellyfin/jellyfin-web), GPL-2.0 :
  client d’un serveur média conventionnel, sans motif d’intégration qui
  justifierait de remplacer l’architecture Custom App Peergos.
- [minio/mc](https://github.com/minio/mc), AGPL-3.0 : GitHub indique que le
  dépôt est archivé depuis le 14 juillet 2026. Ses commandes de mesure `od` et
  de streaming `pipe` ne testent ni grants ni chiffrement Peergos; aucune
  dépendance ou commande `mc` n’est retenue.
- WCAG 2.2 technique C15 et les autres références frontend sont uniquement des
  comparaisons de comportement; aucun style externe n’est repris.

| Candidat | I | A | E | S=(I×A)/E | Décision |
|---|---:|---:|---:|---:|---|
| Sérialiser la transaction multi-processus music sidecar et tester deux ajouts concurrents | 8 | 9 | 4 | 18 | Priorité suivante, Cycle 38 |
| Validation complète Draft 2020-12 du sidecar avec dépendance réservée au développement/tests | 6 | 9 | 4 | 13,5 | Candidate secondaire à considérer après le correctif d’intégrité |
| Ajouter minio/mc ou adopter Jellyfin Web pour l’acceptation Peergos | 7 | 2 | 4 | 3,5 | Rejeté car A<5 et le concept ne vérifie pas les grants/chiffrement Peergos |

`NO_ACTIONABLE_GAPS` ne s’applique pas : l’audit a trouvé une perte d’index
multi-piste possible sous concurrence. Le jalon proposé pour Cycle 38 doit
protéger toute la transaction de staging, y compris les contrôles de doublon,
la copie, le remplacement du sidecar et le rollback. Une régression
reproductible devrait lancer deux CLI sur des entrées synthétiques dans un
`TemporaryDirectory`, forcer le chevauchement de leurs transactions, puis
confirmer que les deux pistes sont dans le sidecar et que les sources restent
intactes, sans Peergos, FFmpeg, `.env` ou médias réels.

## Vérifications

- Inspection statique des chemins de staging, tests Phase 5, QA des cycles
  précédents et `BENCHMARKS.md`.
- Aucun test automatisé n’a été exécuté : ce jalon est un audit documentaire,
  sans changement du produit ou des tests.
- BrowserOS et le runtime Peergos/S3 n’ont pas été exécutés dans le périmètre de
  cet audit.
- `git diff --check` : PASS.
