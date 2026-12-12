# QA Cycle 25 — erreurs de décodage du Comic Reader

## Résultat

Un échec de décodage après validation de l’en-tête est maintenant signalé par le lecteur. En page simple ou double, l’image fautive est retirée, son URL objet est révoquée et le statut accessible indique que la planche est corrompue ou non prise en charge par le navigateur. En défilement continu, le gestionnaire libère la ressource et le slot résident, annonce la même erreur et poursuit le chargement des pages visibles. Une page en échec ne relance pas automatiquement son extraction tant qu’elle reste visible; une sortie puis une nouvelle entrée dans la fenêtre permet une nouvelle tentative.

Les plafonds du lecteur ne changent pas : deux décompressions simultanées et trois ressources résidentes au maximum en mode vertical, ainsi que les limites par archive et par image des cycles précédents.

## Tests automatisés sur `main`

Validation au commit `4dd232f` après intégration des changements et des tests :

| Commande | Résultat |
| --- | --- |
| `node --test peergos-phase4-tests/comic-reader-resources.test.cjs` | **8/8 réussis** |
| `node --test peergos-phase4-tests/comic-reader-*.test.cjs` | **27/27 réussis** |
| `node --test peergos-phase4-tests/*.test.cjs` | **112/112 réussis** |
| `node --check` sur les fichiers JavaScript et CommonJS via `xargs` | PASS, code de sortie 0 |
| `git diff --check b6b4e65..HEAD` | PASS |

Les régressions utilisent uniquement un gestionnaire de ressources synthétique : l’échec d’une page résidente libère la place, laisse démarrer la page saine suivante, ne provoque pas de retry en boucle et permet une nouvelle tentative après désactivation/réactivation. Des contrôles d’intégration vérifient les handlers `error`, l’annonce dans la région de statut, la révocation d’URL et le retrait des images pour les modes simple, double et vertical. Aucun média utilisateur ni archive réelle n’a été lu.

## Revue BrowserOS Neo

**PASS — `https://guuu.fr/`, racine uniquement, en lecture seule.** L’onglet déjà ouvert a été réutilisé. Il affiche la connexion Peergos. Aucun champ ni formulaire n’a été touché ou soumis. Le parcours du Comic Reader authentifié est **NON EXÉCUTÉ**, car aucune session de test autorisée n’était disponible. Aucune capture d’écran n’a été produite.

## Benchmark et limites

La documentation MDN sur [`HTMLImageElement`](https://developer.mozilla.org/en-US/docs/Web/API/HTMLImageElement) décrit l’événement `error` lorsque le chargement ou le rendu échoue. [`HTMLImageElement.decode()`](https://developer.mozilla.org/en-US/docs/Web/API/HTMLImageElement/decode) rejette sa promesse lorsque les données d’image sont corrompues. Le texte de la documentation MDN est sous **CC BY-SA 2.5**; MDN indique que ses exemples de code sont sous CC0 dans sa [notice de licence](https://github.com/mdn/content/blob/main/LICENSE.md). Aucun texte ni code d’exemple n’a été copié; seule la pratique générale de signaler l’échec et de libérer la ressource est retenue.

Le statut a été testé automatiquement avec des contrôles synthétiques; l’interface applicative reste à valider dans une session Peergos authentifiée. Aucun service, compte, API, bucket ou média utilisateur n’a été modifié.
