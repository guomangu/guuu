# Validation du cycle 124

## Périmètre

Intégration des huit outils GUUU dans la navigation native Peergos, affichage dans la zone principale et accès au menu sur mobile. Le bac à sable et les permissions Peergos restent actifs. Aucun compte de production n’a été utilisé pour la revue.

## Versions et construction

- Peergos 1.46.0, interface `5fe0c23267e7d8cc919ff17f31fa4439f1ecd59f`.
- Patch `cycle124.patch`, SHA256 `4e9b96ba2965f966c933cdb516c12de53b8c5d2865496a6a96285cd4fbe6bfe1`.
- Suite `1.0.3-cycle124`, identité `peergos_guuu` conservée.
- JAR de prévisualisation SHA256 `41db1193ff952f973717d031ecaa247767f6349da49de3b4a997143dca6cfe56`. Construction isolée depuis le JAR officiel 1.46.0 et le patch vérifié. `ant ui` et vérification AddSri réussis, avec 15 pages et 75 références contrôlées.
- Le script `tools/assemble_peergos_cycle124.py` vérifie les empreintes des entrées avant la construction.

## Tests automatisés

- `python3 -B tools/run_validation.py` sur `main` a réussi les 10 suites.
- `python3 -B -m unittest -v tests.test_peergos_inline_cycle124` a réussi les deux tests Python et leurs vérifications JavaScript associées.
- Application du patch sur la base Peergos épinglée, contrôles des messages et origines, sélection native unique, garde de fermeture corrélée, réponses obsolètes et mise en page mobile vérifiés par les tests.
- `git diff --check` réussi. Le paquet de prévisualisation contient une application et huit modules.

## Revue BrowserOS Neo — PASSÉE

Prévisualisation locale `http://localhost:8000/` sur instance isolée et compte synthétique. Le service et l’onglet de test ont été fermés après la revue.

| Scénario | Résultat observé |
| --- | --- |
| Installation de la suite | Les huit entrées apparaissent directement dans la navigation Peergos. |
| Ouverture des huit modules | Media Center, PDF Studio, Kanban, Clip Studio, Agenda, Podcaster, Comics & Manga et Wiki affichent chacun leur document dans la zone principale. Aucun dialogue d’application ni second menu GUUU n’a été observé. |
| Bureau 1280 × 900 | Le rail développé présente les huit libellés. Un seul élément est actif pour le module courant. |
| Mobile 390 × 844 | Le bouton « Open menu » rouvre la navigation, le choix d’un module referme le panneau et le contenu occupe la zone disponible. |
| Garde de navigation | Depuis PDF Studio vers Clip Studio, la confirmation reste ouverte après 23 secondes. L’annulation conserve PDF Studio et la confirmation ouvre Clip Studio. |
| Retour à Drive | La sortie gardée de Clip Studio après confirmation ouvre Drive et conserve les entrées GUUU. |

La première revue a révélé un chargement différé bloquant de l’iframe, une sélection native double et l’absence de déclencheur du menu mobile. Ces points ont été corrigés et les parcours ont été rejoués. La garde a également été corrigée pour ne pas imposer de délai à une décision humaine après réception de la demande.

## Limites

La revue utilise des données synthétiques locales. Elle ne valide pas les transferts de fichiers réels, la disponibilité du bucket S3 de production, le routage public ou les permissions déjà accordées dans un compte existant. Ces vérifications opérationnelles restent à effectuer lors du déploiement contrôlé. Les tests de permissions et de stockage de ce cycle sont documentés dans `QA_STORAGE_CYCLE124.md`.
