# Cycle 69 — Validation réelle des médias Peergos

## État

**BLOQUÉE / NON EXÉCUTÉE.** La validation réelle du transfert vidéo, du stockage,
de la lecture et du test musique n’a pas commencé : le site n’a pas servi
l’application au navigateur.

## Objectif et périmètre prévu

Valider dans un seul onglet BrowserOS Neo l’import vers un nouveau dossier de
test isolé d’un seul MKV, puis la lecture depuis le grant Peergos. Valider aussi
un seul fichier audio représentatif, transféré via l’interface Peergos distincte
puis scanné et lu depuis Media Center. Le MKV ne doit pas être converti; aucun
autre média ne doit être sélectionné. Les éléments transférés devront rester
dans le dossier de test pour vérification, sauf annulation non ambiguë avant
persistance.

## Observations exactes

- L’onglet de projet BrowserOS Neo déjà ouvert a été réutilisé; aucun onglet
  supplémentaire n’a été créé.
- Navigation vers `https://guuu.fr/` : réponse **HTTP 521 / Error 521**.
- Rechargement de la même page dans le même onglet : **HTTP 521 / Error 521** à
  nouveau.
- L’application Media Center et une session Peergos utilisable n’étaient donc
  pas accessibles. Le parcours s’est arrêté avant le choix d’un grant ou d’un
  fichier, tout accès au stockage, tout scan et toute lecture.
- Aucun nom de média n’est consigné. Aucun fichier média n’a été ouvert, copié,
  transcodé ou envoyé. Aucun secret ou contenu de `.env` n’a été lu, affiché ou
  transmis. Aucun accès direct S3 n’a eu lieu.

## Prérequis de reprise

1. `https://guuu.fr/` doit servir l’application Media Center au lieu de renvoyer
   l’erreur 521, dans BrowserOS Neo.
2. La session BrowserOS doit déjà être utilisable avec le compte de test autorisé;
   aucune saisie ou transmission de mot de passe par les outils n’est prévue.
3. Un grant Peergos isolé autorisé doit pouvoir cibler un dossier de test nouveau
   et vide. Son identité, sa fraîcheur et son droit d’écriture doivent être
   confirmés avant tout transfert; aucun élément existant ne doit être remplacé.
4. Pour la vidéo, sélectionner un dossier local ne contenant que le MKV visé.
   Pour l’audio, employer l’interface Peergos distincte pour un seul fichier
   audio pris en charge, puis sélectionner le grant dans Media Center.
5. Interrompre le parcours si le navigateur, la mémoire ou le CPU devient
   instable. Ne pas convertir le MKV, parcourir ou transférer les autres médias.

## Parcours UI prévu, non exécuté

- Dans Media Center, choisir le dossier/grant de bibliothèque et confirmer le
  scan; choisir ensuite une destination inscriptible dédiée dans « Choisir la
  destination d’import ».
- Dans l’import vidéo, sélectionner uniquement le dossier local contenant le
  MKV, vérifier que la liste n’inclut aucun autre élément, puis démarrer et
  observer la progression, les blocs et l’état du duty cycle. Vérifier qu’aucun
  convertisseur n’est déclenché.
- Une fois le transfert terminé, lancer le scan du dossier Peergos et lire le
  fichier depuis son URL/grant Peergos. La preuve attendue doit établir que le
  lecteur utilise la route du grant, et observer une réponse Range/stream si
  BrowserOS permet de l’inspecter. Sans observation réseau directe, ne pas
  conclure qu’un Range réel a fonctionné.
- Pour l’audio, déposer un seul morceau avec l’UI Peergos, puis revenir à Media
  Center, choisir/rafraîchir le grant, scanner et lancer la lecture depuis le
  stockage.

## Audits de code et portée

- Le parcours Media Center envoie les blocs vidéo séquentiellement, avec une
  taille maximale de **1 Mio par bloc en vol**; ce constat statique ne prouve
  pas le comportement d’un transfert réel.
- Le duty cycle annoncé est plafonné à **30 % de temps actif**, calculé à partir
  d’un signal indirect de retard de l’event loop. Ce n’est ni une mesure globale
  du CPU ni une garantie de consommation CPU.
- Aucun déclencheur de convertisseur n’a été détecté dans le parcours d’import
  Media Center audité; cela ne remplace pas une observation runtime.
- Media Center n’importe pas directement l’audio local. Le parcours audio prévu
  passe par l’UI Peergos distincte, puis par le scan et la lecture via grant.
- Le code construit l’URL de lecture depuis le grant, mais le comportement réel
  Range/stream n’a pas été prouvé.

## Vérifications

Aucune commande de tests automatisés, syntaxe ou build n’a été lancée pendant
ce jalon : le service distant étant inaccessible, aucun test actif n’a eu lieu.
Les suites Node P3/P4 consultées lors du préflight utilisent des mocks et des
fixtures synthétiques; leurs résultats ne sont pas une preuve d’accès ou de
lecture Peergos réelle. Aucun média utilisateur n’a été touché.
