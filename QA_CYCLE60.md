# Cycle 60 — Retour du lecteur à la vue source

## Besoin et correction

Le retour depuis le lecteur doit retrouver le contexte de navigation depuis
lequel le média a été lancé. Le correctif mémorise et restaure la vue source
(détails, accueil ou bibliothèque), avec sa pagination, catégorie et recherche,
au lieu de consulter une sélection de détails périmée. Le contrôle Retour porte
le nom visible et accessible générique « Retour » pour toutes les destinations.
Le parcours d’une série vers un épisode depuis ses détails revient aussi aux
détails de la série.

## Comparaison et priorisation internes

Le Cycle 11 apporte une navigation globale persistante sur les interfaces. Le
Cycle 60 complète cette navigation par un retour contextuel du lecteur : après
ouverture d’un média, Retour restaure la vue utilisée pour le lancer, sans
perdre la page, la catégorie ou la recherche de la bibliothèque.

Score : **I=7, A=10, E=2, S=(I×A)/E=35**. Comparaison interne avec Cycle 11 et
les vues du lecteur; aucune dépendance ni implémentation externe n’est retenue.

## Vérifications automatisées intégrées

| Périmètre | Commande | Résultat |
|---|---|---|
| Test ciblé | `node --test --test-name-pattern='Player Back restores the view that launched playback instead of a stale selected item' peergos-mediacenter/tests/phase3.test.cjs` | PASS, **7/7** |
| Tests Media Center Phase 3 | `node --test peergos-mediacenter/tests/phase3.test.cjs` | PASS, **104/104** |
| Agrégat Phase 4 | `node --test peergos-phase4-tests/*.test.cjs` | PASS, **155/155 sur 9 fichiers**, 0 échec/skip |
| Vérifications de syntaxe | `node --check` sur `app.js`, `scanner.js` et `phase3.test.cjs` | PASS |
| Patch intégré depuis le checkpoint | `git diff --check 8462437..HEAD` | PASS |

Les comptes ciblé, P3 et agrégat P4 sont des périmètres séparés et ne
s’additionnent pas; l’agrégat P4 peut recouvrir des tests ciblés.

## Revue BrowserOS Neo

**PASS — onglet 17 réutilisé**, `http://127.0.0.1:18892/`, avec API locale
synthétique de 53 éléments (`real_service=false`). Les parcours observés :

- Détails A → Accueil → lecture de la carte B → Retour : l’Accueil revient,
  sans ouvrir les détails périmés de A; le nom accessible du contrôle est
  « Retour ».
- Lecture depuis Reprendre revient à l’Accueil.
- Films, page 2 → lecture → Retour : catégorie et page préservées, avec statut
  `49–52 sur 52 · Page 2 sur 2`.
- Recherche, page 2 → lecture → Retour : requête `Cycle60 Fixture` préservée
  dans le contexte Accueil/recherche et statut
  `49–53 sur 53 · Page 2 sur 2`.
- Détails de série → « Episode One » → Retour : les détails de la série sont
  restaurés et le contrôle est nommé « Retour ».

Statistiques du mock : `catalog GET/PUT=2/0`, `progress GET/PUT=2/0`,
`grants GET=4`, `folder GET=6`, `media GET=1`, 53 éléments,
`real_service=false`. Aucun Peergos réel, grant, média utilisateur, secret ou
bucket S3 n’a été utilisé. Les deux serveurs de preview ont été arrêtés et les
données temporaires du mock ont été supprimées.

## Limites

Aucune capture visuelle n’a été archivée; la revue s’appuie sur les snapshots
textuels et l’état DOM observé. Les parcours utilisent une API locale mock et
ne valident pas une session Peergos réelle ni la lecture d’un média utilisateur.
