# Validation hors ligne du cycle 126

Ces tests utilisent les instantanés Peergos 1.46 déjà présents dans `tests/fixtures`. Leurs fichiers JSON contiennent la provenance, la révision Git et les empreintes des fichiers. Les tests vérifient les empreintes avant extraction dans un répertoire temporaire. Aucun cache de compilation, compte Peergos ou service réseau n’est nécessaire pour ces contrôles.

Depuis la racine du projet, avec Python 3, Git et Node disponibles

```sh
PYTHONDONTWRITEBYTECODE=1 python3 -B -m unittest discover -s tests -p 'test_peergos_cycle126*.py' -v
python3 -B tools/run_validation.py
```

Le test des patches applique d’abord le cycle 125, puis le cycle 126, sur la révision `5fe0c23267e7d8cc919ff17f31fa4439f1ecd59f`. Il vérifie la portée des modifications, le refus d’un contexte divergent et l’absence de modification lors d’un contrôle `git apply --check`.

## Livrables et limites

Le correctif 126 est épinglé par SHA256 dans `tools/assemble_peergos_cycle126.py`. Le constructeur exige le JAR 125 de SHA256 `641aa30dbc9c40a2213cf8f679ec5f7c769b4210d7a81bd135a0057497b0b482`, un dépôt web-ui contenant la révision épinglée, ainsi qu’un répertoire d’assets correspondant exactement à `integrations/peergos-web-ui/cycle126-assets.sha256`. La compilation requiert également Ant et Java. La sortie doit être un nouveau fichier dans un répertoire existant.

La suite importable se prépare sans accès réseau

```sh
python3 -B tools/package_peergos_suite.py --output-dir /chemin/existant/nouveau-paquet
```

Le répertoire `upload/peergos-guuu-suite/assets` du paquet fournit les assets au constructeur. Exemple de compilation sur une machine de préparation

```sh
python3 -B tools/assemble_peergos_cycle126.py \
  --base /chemin/peergos-cycle125.jar \
  --source /chemin/depot-web-ui \
  --assets /chemin/nouveau-paquet/upload/peergos-guuu-suite/assets \
  --output /chemin/existant/peergos-cycle126.jar
```

Le JAR contient les ressources statiques recensées dans l’inventaire. Ces fichiers de code sont publics dans la racine web et ne doivent contenir aucun secret. Dans le bac à sable, le raccourci vers ces ressources est limité à la suite reconnue et aux chemins inventoriés. Les données de l’utilisateur et les autorisations restent gérées par Peergos. Une modification des ressources exige de revoir l’inventaire et de reconstruire le livrable. L’installation ou la mise à jour de la suite sur le compte concerné reste nécessaire pour son lancement et ses autorisations.

Les tests hors ligne ne vérifient ni le démarrage du JAR dans l’environnement cible, ni le stockage S3, ni la lecture d’un média dans un navigateur. Avant mise en service, contrôler la candidate dans une instance isolée avec un compte et des données synthétiques, tester le sélecteur, la lecture et le déplacement dans un média, puis les sorties protégées. Conserver le JAR précédent et un plan de retour arrière. Les commandes ci-dessus ne déploient aucun service.
