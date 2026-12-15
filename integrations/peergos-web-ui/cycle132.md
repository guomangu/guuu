# Cycle 132 — Distribution native à deux modules

Le constructeur prépare un JAR local depuis le candidat 130 dont l’empreinte
SHA-256 est `beae3b2a883d4021634ddc0b7a055eb845614acb9f69758029ddbd4d116d2322`.
Il conserve Media Center et Comics & Manga dans le menu natif. Il retire
PDF Studio, Kanban, Clip Studio, Agenda, Podcaster et Wiki des modules actifs,
de la liste de ressources du chargeur et des fichiers publics du JAR.

Le script vérifie l’empreinte du JavaScript compilé et les motifs uniques
qu’il modifie. Il remplace la liste des modules et l’allowlist des ressources,
puis recalcule les attributs SRI et les versions dans les deux pages de
démarrage. Les copies publiques du récepteur de diffusion sont synchronisées
avec les actifs Media Center vérifiés. Les classes Java, le service worker,
les règles TMDb et WebRTC et les permissions du serveur restent inchangés.

Le retrait concerne les ressources publiques intégrées au JAR et leurs notices
propres. Il ne désinstalle aucune application déjà installée dans un compte
Peergos et ne supprime aucun fichier ni aucune donnée privée. Les anciennes
versions distribuées séparément restent utilisables selon leur installation.

## Construction locale

Préparer le paquet suite final avec le constructeur de suite. Son répertoire
`assets` doit correspondre exactement à l’inventaire SHA-256 révisé
`integrations/peergos-web-ui/cycle132-assets.sha256`. Cet inventaire doit être
généré depuis le paquet final et versionné après revue. Utiliser des chemins
de sortie nouveaux.

```sh
python3 tools/package_peergos_suite.py --output-dir /chemin/guuu-suite-132
python3 tools/assemble_peergos_cycle132.py \
  --base /chemin/Peergos-cycle130.jar \
  --assets /chemin/guuu-suite-132/upload/peergos-guuu-suite/assets \
  --output /chemin/Peergos-cycle132.jar
python3 -B -m unittest -v tests.test_assemble_peergos_cycle132
```

Le constructeur refuse les entrées non épinglées, les ressources manquantes ou
modifiées, les suppressions hors des modules retirés et les sorties existantes.
Il réécrit le ZIP de manière déterministe à partir des entrées du JAR et vérifie
les CRC avant de publier le nouveau fichier. Aucun serveur n’est démarré.
Les tests unitaires utilisent de petites archives synthétiques.

Le candidat construit et les essais synthétiques du service worker sont décrits
dans [QA_CYCLE132.md](../../QA_CYCLE132.md). Un démarrage de bout en bout avec
un compte de test Peergos et les essais sur appareils de destination restent
à effectuer avant de conclure à la compatibilité opérationnelle.
