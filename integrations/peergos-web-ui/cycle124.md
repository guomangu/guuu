# Intégration native GUUU dans Peergos

Le patch cumulatif `cycle124.patch` cible le dépôt web Peergos au commit
`5fe0c23267e7d8cc919ff17f31fa4439f1ecd59f` (v1.46.0). Le sous-module
correspondant est `e8a57144ef62ae6fcb7ca0242d990d761e078c3c`.
Il comprend les adaptations précédentes nécessaires aux actions fichier et dossier.

Les huit outils apparaissent directement dans la liste latérale Peergos.
Le contenu est affiché dans la zone principale par une seule instance
`AppSandbox`. Le bac à sable, les autorisations et l’identité
`peergos_guuu` sont conservés. Les transitions entre outils et vers une vue
Peergos attendent la décision des protections du module actif. Une absence de
réponse lors de la sortie laisse le module ouvert. Les actions fichier et dossier
restent disponibles dans le bac à sable habituel.

Le shell `1.0.2-cycle124` doit être installé dans Peergos avec ce patch. Les
fichiers modifiés pour le shell sont `assets/js/app.js`, `assets/css/app.css`
et `peergos-app.json` sous `peergos-guuu-suite/`. Construire et importer le
paquet complet avec `tools/package_peergos_suite.py` en conservant le même
nom d’application. Le shell reste utilisable en mode autonome.

Sur un checkout propre du commit indiqué, vérifier le patch avec
`git apply --check /chemin/vers/cycle124.patch`, puis l’appliquer avec
`git apply /chemin/vers/cycle124.patch`. Le build de l’interface utilise
`ant ui`. Tester ensuite les huit entrées, la navigation mobile et une
annulation de sortie avec un transfert ou une modification en cours.
