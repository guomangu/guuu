# Catalogue média partagé dans Agenda

## Source et permissions

Agenda peut lire, sur action explicite, un fichier `catalog.json` dans un dossier partagé choisi par l'utilisateur (par exemple `/Media`). Le sélecteur Peergos et la lecture utilisent uniquement `READ_CHOSEN_FOLDER`; le parcours ne demande pas l'écriture et ne modifie aucun fichier du dossier. L'annulation du sélecteur laisse l'affichage courant inchangé.

Ce fichier partagé est distinct des données privées de l'application Media Center (`/data/catalog.json`) et des événements privés d'Agenda (`/data/calendar.json`). Le catalogue est une source d'affichage en lecture seule : ses événements ne sont ni sauvegardés dans `calendar.json`, ni inclus dans l'export privé ICS, ni modifiables depuis Agenda.

## Format consommé

```json
{
  "items": [
    {
      "id": "grant-identifier:Films/Example (2024)/Example.mp4",
      "title": "Example",
      "type": "movie",
      "releaseDate": "2024-06-18",
      "mediaPath": "Films/Example (2024)/Example.mp4"
    },
    {
      "id": "grant-identifier:Series/Example/Saison 01/S01E01.mp4",
      "title": "Pilot",
      "type": "episode",
      "airDate": "2024-06-18",
      "mediaPath": "Series/Example/Saison 01/S01E01.mp4"
    }
  ]
}
```

L'exemple est synthétique. Pour chaque entrée, le titre doit être une chaîne non vide (180 caractères maximum après normalisation). Un film (`type: movie`) utilise `releaseDate`, affiché comme anniversaire annuel dans la plage visible. Le 29 février apparaît uniquement les années bissextiles. Un épisode (`type: episode`) utilise `airDate`, avec `releaseDate` comme champ de compatibilité de repli, affiché une seule fois. Un type absent, `series` ou ambigu avec une date valide utilise une occurrence unique; les types explicitement musicaux (`music`, `audiobook`, `comic`, `podcast`, `audio`) sont ignorés. La date doit correspondre exactement à `YYYY-MM-DD`, se trouver entre `0001-01-01` et `9998-12-31` inclus, et exister dans le calendrier grégorien. L'année 9999 est refusée pour préserver une date de fin exclusive représentable par FullCalendar.

L'identifiant `id` sert à dédupliquer les copies; à défaut, le couple grant et chemin média (`grantId` et `mediaPath`, `relativePath` ou `path`) est utilisé. Si aucun identifiant stable ne peut être formé, l'entrée est ignorée. Les occurrences sont calculées uniquement dans l'intervalle FullCalendar `[début, fin)` (fin exclusive); leur id reste stable entre deux chargements et inclut l'année pour un anniversaire. L'expansion est limitée à 10 000 occurrences et 500 années examinées par entrée. La date est affichée comme un événement à la journée. L'interface traite `title` comme texte, jamais comme HTML.

## Limites et erreurs

La lecture du corps est plafonnée à 5 Mio avant son analyse JSON et le nombre examiné à 10 000 entrées. En cas de dépassement du nombre d'entrées, l'interface indique que la liste est tronquée. Les entrées invalides et doublons sont ignorés et comptés; une réponse réseau ou JSON invalide donne un message d'état et conserve les données privées de l'Agenda.
