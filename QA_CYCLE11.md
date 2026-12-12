# QA Cycle 11 — Navigation globale sur les huit interfaces

## Portée et résultat

Le menu global permet de rejoindre le Media Center et chacune des sept autres
apps depuis toutes les interfaces. Il indique l'app courante, utilise des liens
racine-relatifs du preview et offre un bouton Retour avec repli vers l'accueil
quand l'historique du navigateur ne peut pas être utilisé. Le menu natif
`details/summary`, le bouton HTML natif et le lien d'évitement conservent les
parcours clavier.

## Revue exploratoire BrowserOS Neo

Statut : **PASS pour les parcours exécutés; Desktop NON EXÉCUTÉ**. Toute la
revue a réutilisé un seul onglet BrowserOS, onglet 20, sur
`https://guuu.fr`.

| Parcours | Résultat observé |
|---|---|
| Navigation par clic | Les liens du menu ont été cliqués et les huit routes ont été parcourues : `/` (Media Center), `/apps/pdf-studio/`, `/apps/kanban/`, `/apps/clip-studio/`, `/apps/calendar-view/`, `/apps/podcaster/`, `/apps/comic-reader/` et `/apps/wiki/`. |
| Clavier | Entrée ouvre « Applications », Tab déplace le focus jusqu'à « Agenda », puis Entrée ouvre Agenda. Depuis Agenda, Retour navigue à Clip Studio. |
| Deep link et historique vide | Wiki a été ouvert en deep link alors que `document.referrer` était vide. Le bouton Retour a correctement replié vers `/`. |
| Mobile | À 569 × 871 pixels CSS, la largeur du document observée était 554 pixels; aucun défilement horizontal. |
| Capture du menu Applications ouvert | Référence screenshot BrowserOS : `be253ebf-ef9c-40c6-b36b-e6d3b555e113`. |
| Desktop | **NON EXÉCUTÉ** : `window.resizeTo(1280,900)` n'a pas modifié la fenêtre BrowserOS, la revue desktop n'a donc pas été simulée. |
| Console | 0 erreur BrowserOS observée. |

## Tests automatisés rejoués sur main

| Suite ou contrôle | Résultat |
|---|---|
| P4 — apps complémentaires et navigation globale | PASS, 36/36 |
| P3 — Media Center | PASS, 26/26 |
| P5 — ingestion média | PASS, 29/29 |
| Tests preview | PASS, 34/34 |
| `node --check` sur les fichiers JS/CJS | PASS |
| `git diff --check` | PASS |

P4 vérifie les huit landmarks de navigation, la présence de chaque route
racine-relative dans le menu `details`, les noms visibles, l'indication de la
page active, le bouton Retour natif, le lien d'évitement, les règles de focus et
le layout mobile. Son harness VM valide l'historique same-origin, le repli
lorsque l'historique est vide, ainsi que les referrers externes ou malformés.
Ces tests n'imitent pas les interactions réelles; les observations BrowserOS
ci-dessus sont rapportées séparément.

## Portée de déploiement

Les routes du menu sont relatives à la racine et à l'origine actuellement
servie, soit `https://guuu.fr`. Elles fonctionnent avec le routeur preview
commun. Si Peergos publie les apps sur des origines/sous-domaines distincts,
ces liens ne garantissent pas la navigation entre ces origines : il faudra un
routeur commun ou un mapping de routes fourni par l'opérateur. Aucun hostname
ou protocole d'app n'est codé dans les liens du menu.

Les listeners du preview et de l'API sont actifs sur `10.8.0.4:8888` et
`10.8.0.4:3333`, confirmés par `ss` après la revue.

## Exclusions

Aucun MKV du workspace ni fichier du dossier
`/home/gamo/ecotonomica/workspace/Legelungo` n'a été ouvert ou utilisé pour ce
cycle. Le téléversement du MKV vers le stockage Peergos réel, le streaming de
l'objet stocké et les essais musicaux restent réservés au jalon final.
