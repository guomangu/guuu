# Cycle 125 — intégration GUUU dans Peergos

Le patch cumulatif cible le web-ui Peergos 1.46 au commit
`5fe0c23267e7d8cc919ff17f31fa4439f1ecd59f`. Les huit entrées de navigation
restent dans la barre latérale Peergos. Chaque entrée charge directement son
document dans la zone de contenu, dans le bac à sable Peergos. Le conteneur
Peergos conserve son isolation. Le second cadre du lanceur GUUU est évité.

Le pont du module valide l'origine, la fenêtre et l'identifiant de requête.
Les changements de module et les sorties passent par les gardes du module.
L'identifiant de l'instance du service worker est conservé pendant la navigation.
Le service worker inscrit l'instance inline sans créer de lien de téléchargement
synthétique. Les chemins GUUU sont décodés segment par segment et les séparateurs
encodés sont refusés.

## Construire une candidate

Depuis la racine du projet, fournir le JAR officiel 1.46, un dépôt local
web-ui contenant le commit épinglé, et un chemin de sortie inexistant.

```sh
python3 tools/assemble_peergos_cycle125.py \
  --stock /chemin/peergos-1.46.jar --source /chemin/web-ui \
  --output /chemin/candidate.jar --ant /chemin/ant
```

Le script vérifie les empreintes des entrées, applique le patch dans un
checkout temporaire, exécute `ant ui`, actualise et contrôle les intégrités
SRI, puis écrit un nouveau JAR. Le JAR et la source existants ne sont pas
modifiés. La publication et la vérification des modules installés sur
l'instance Peergos restent des opérations distinctes.
