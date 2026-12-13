# Cycle 60 — Retour du lecteur à la vue source

## Besoin candidat

Le retour depuis le lecteur doit retrouver le contexte de navigation depuis
lequel le média a été lancé. Le candidat consiste à mémoriser la vue source et
son état (détails, accueil ou bibliothèque, avec pagination, catégorie et
recherche) au lancement, puis à restaurer ce contexte quand l’utilisateur
ferme le lecteur. Il couvre aussi la navigation d’une série vers un épisode
depuis ses détails.

Ce rapport décrit le candidat avant validation du correctif. Résultats de tests
et revue BrowserOS restent **en attente** des preuves intégrées; aucun résultat
ou état « DONE » n’est revendiqué ici.

## Comparaison et priorisation internes

Le Cycle 11 apporte une navigation globale persistante sur les interfaces. Le
Cycle 60 vise le retour contextuel du lecteur : après ouverture d’un média,
Retour doit restaurer la vue réellement utilisée pour le lancer, sans réutiliser
une sélection de détails devenue obsolète et sans perdre la page, la catégorie
ou la recherche de la bibliothèque.

Score : **I=7, A=10, E=2, S=(I×A)/E=35**. Comparaison interne avec Cycle 11 et
les vues du lecteur; aucune dépendance ni implémentation externe n’est retenue.

## Couverture attendue

- Lancement d’un média depuis une carte, Reprendre et Recherche.
- Retour à la bonne vue source après ces lancements; conserver l’état de
  pagination, catégorie et recherche de la bibliothèque.
- Navigation depuis les détails d’une série vers un épisode, puis retour aux
  détails de la série.
- Ciblage particulier : détails de A → Accueil → lecture de B → Retour doit
  revenir à l’accueil, sans afficher les détails périmés de A.

## Vérifications

- Tests ciblés : en attente.
- Tests intégrés/agrégés : en attente.
- Vérifications de syntaxe et `git diff --check` : en attente.
- Revue BrowserOS Neo : en attente.

## Limites en attente

Le comportement corrigé n’a pas encore été vérifié dans ce rapport. Aucun
résultat de test, de navigateur ou de runtime réel n’est revendiqué. La revue
attendra des données synthétiques et un aperçu local; elle ne validera pas une
session Peergos réelle ni des médias utilisateur.
