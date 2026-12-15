# GUUU sur Peergos

GUUU propose une bibliothèque média privée intégrée à Peergos. La suite native
contient Media Center et Comics & Manga. Le paquet Media Center autonome
s’installe séparément sur une instance Peergos standard qui autorise les
applications personnalisées.

## Utiliser Media Center

- [Installation du paquet autonome](standalone/peergos-mediacenter/INSTALL.md)
  et [rapport de portabilité](QA_STANDALONE_MEDIACENTER.md).
- [Construction et déploiement de la suite native](integrations/peergos-web-ui/cycle132.md)
  et [mise en service sur guuu.fr](DEPLOIEMENT_CYCLE132.md).
- [Recherche de métadonnées par lots](QA_METADATA_BATCH.md) et
  [diffusion entre navigateurs](QA_CYCLE130.md).
- [Diagnostic des transferts](QA_CYCLE128.md). Les mesures synthétiques
  permettent de comparer les stratégies de transfert. La vitesse réelle dépend
  aussi du serveur, du chiffrement et du réseau.

Le paquet autonome utilise les API publiques des applications Peergos. Il
délègue la lecture au Drive et conserve une date de dernière ouverture.
La variante native propose aussi la lecture intégrée, l’enrichissement TMDb
facultatif et la diffusion WebRTC entre navigateurs. La recherche externe
nécessite un jeton TMDb valide. La diffusion nécessite une confirmation aux
deux extrémités. Les appareils Cast physiques restent à vérifier.

## Applications communautaires

Le [registre des 26 candidats](COMMUNITY_REVIEW.md) décrit leur provenance,
leurs permissions et les limites des essais. Le [guide d’installation
facultative](COMMUNITY_INSTALL.md) présente les sources de quatre candidats
essayés sur navigateur. Chaque application possède son propre manifeste.
Vérifiez les droits de redistribution et les permissions avant de l’installer
sur un compte de test.

PDF Studio, Clip Studio, Podcaster, Kanban, Agenda et Wiki ont été retirés de
la suite native active. Les sources historiques et les données des comptes
existants sont conservées.

## Construire et vérifier

Depuis la racine du dépôt, lancer les validations locales avec

```sh
python3 -B tools/run_validation.py
```

La création du paquet autonome utilise un répertoire de sortie neuf.

```sh
python3 -B tools/package_standalone_mediacenter.py --output-dir /chemin/nouveau
```

Consulter [ROADMAP.md](ROADMAP.md) pour les jalons et
[CAHIER_DES_CHARGES.md](CAHIER_DES_CHARGES.md) pour les objectifs. Les rapports
QA précisent les environnements essayés et les limites de chaque cycle.
