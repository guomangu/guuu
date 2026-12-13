# Cycle 55 — Pré-calcul par dossier dans le scanner Media Center

## Constat et décision

Le scanner répète des recherches sur `files` pendant la création de chaque média :
artwork `poster`/`backdrop`, index et sélection de sous-titres VTT, puis recherche
de métadonnées par piste dans les sidecars musique. Pour un dossier contenant
plusieurs films ou pistes, ce travail répété augmente les parcours du tableau
avec le nombre d’éléments, alors que les données utiles sont communes au dossier.

Le cycle pré-calcule ces informations une fois par dossier, et utilise une Map
pour les métadonnées de pistes lorsqu’elle conserve simplement le contrat actuel.
Le schéma catalogue, les valeurs, le tri et l’ordre des œuvres restent
identiques. Les informations partagées sont préparées une fois par dossier,
avec un index des pistes musique. Aucune dépendance ou implémentation externe
n’est retenue. L’implémentation `5decc27` est intégrée via `4c80834`; les tests
`d20bf78` via `95bac10`. La priorité est **I=8, A=10, E=3,
S=(I×A)/E=26.7**.

## Vérification automatisée intégrée

| Périmètre | Commande | Résultat |
|---|---|---|
| Phase 3 Media Center ciblée | `node --test peergos-mediacenter/tests/phase3.test.cjs` | PASS, **87/87** |
| Phase 4 agrégée | `node --test peergos-phase4-tests/*.test.cjs` | PASS, **155/155 sur 9 fichiers** |
| Syntaxe scanner | `node --check peergos-mediacenter/assets/js/scanner.js` | PASS |
| Syntaxe application | `node --check peergos-mediacenter/assets/js/app.js` | PASS |
| Syntaxe Phase 3 | `node --check peergos-mediacenter/tests/phase3.test.cjs` | PASS |
| Patch intégré depuis le checkpoint | `git diff --check cfa6859..HEAD` | PASS |

La régression instrumente le tableau `files` avec un Proxy. Elle compte une seule
passe par dossier pour 1 et 12 films, ainsi que pour un album de 3 pistes; elle
n’utilise ni temps mural ni fixture volumineuse. Les assertions confirment les
sorties identiques : titres et ordre des films, `mediaPath`, poster, backdrop et
VTT déclaré; titres, ordre, numéros de piste et de disque de l’album multi-pistes.
Les comptes Phase 3 et Phase 4 restent séparés et ne sont pas additionnés.

## Revue BrowserOS Neo

**PASS — un onglet BrowserOS Neo**, `http://127.0.0.1:18892/apps/mediacenter/?cycle55=1`.
L’API locale synthétique a répondu au GET racine en HTTP 200 (compteur 1), puis
au GET du sous-dossier en HTTP 503 (compteur 1). Le titre « Ancien catalogue à
conserver Cycle 55 » est resté visible et le message exact « Scan partiel non
sauvegardé : un dossier n’a pas pu être lu. Vérifiez son accès puis réessayez. »
a été affiché. Aucun PUT de `catalog.json` n’a eu lieu (compteur 0) et le JSON
initial est resté inchangé. La capture de cette revue a été consultée.

## Limites

Le compteur Proxy démontre le nombre de passes synchrones sur `files`, pas le
temps réel d’une bibliothèque Peergos ni un plafond de CPU global. La revue
BrowserOS et l’API étaient entièrement locales et synthétiques. Aucun média
d’utilisateur, grant réel, fichier `.env`, bucket, service ou API externe n’a
été utilisé; les résultats n’établissent pas les performances sur un stockage
Peergos réel.
