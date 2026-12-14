# QA Cycle 96 — imports ICS et store privé de l’Agenda

## Constat

L’import Peergos lisait entièrement le fichier avec `Response.text()` avant de
contrôler le plafond de 10 Mio. L’import local passait également par
`File.text()`. Le store privé `calendar.json` était lu via `Response.json()` et
écrit sans borne côté navigateur. Un import pouvait publier des événements dans
l’état courant avant que le PUT soit accepté.

## Changements intégrés

- Les imports depuis le sélecteur Peergos et depuis un fichier local utilisent
  maintenant des flux de bytes et un `TextDecoder` UTF‑8 strict. Les budgets ICS
  sont de **2/4/8/10 Mio** selon `navigator.deviceMemory` (unknown/≤2/≤4/≤8/>8
  Gio); **10 Mio** est le plafond absolu. Le hint mémoire est advisory et ne
  mesure pas la RAM disponible. La taille locale est précontrôlée, puis les
  octets réels du flux restent autoritaires.
- Le `Content-Length` ne sert qu’au précontrôle. Une déclaration supérieure au
  profil annule le body; un flux sous-déclaré est compté fragment par fragment.
  Au plus **8 192 chunks** sont lus. Dépassement, body absent et UTF‑8 invalide
  échouent sans analyse ou import partiel.
- La réponse du picker est limitée à **64 Kio** et **1 000 chemins**. Le store
  privé est lu en flux jusqu’à **1 Mio**, avec JSON limité à profondeur **64**
  et **200 000 tokens structurels**. La validation refuse plus de **10 000
  événements**, plus de **64 Kio par record**, plus de **100 fuseaux**, plus de
  **64 Kio par fuseau** ou plus de **1 Mio** pour les définitions de fuseaux.
  Aucun champ ou élément n’est silencieusement tronqué.
- Le chargement prépare les événements et les fuseaux temporaires; l’état courant
  ne change qu’après validation complète. Un `404` représente un store absent et
  permet un premier enregistrement. Toute autre erreur de lecture bloque les
  écritures afin d’éviter de remplacer des données privées par un store vide.
- Les créations, modifications, suppressions et imports préparent une copie
  candidate et ne remplacent les données visibles qu’après un PUT réussi. Un PUT
  refusé ou en échec conserve l’état déjà chargé. Les sauvegardes privées
  préflightent chaque événement, puis vérifient la taille exacte du JSON avant
  le réseau; un dépassement n’émet aucun PUT. L’export ICS est borné au même
  profil que l’import, avant réseau et sans troncature.

## Audit Preview et stockage

- L’API Preview autorise `calendar.json` sur GET/PUT et impose **1 Mio** à la
  lecture et à l’écriture. Les écritures sont atomiques. Le picker de preview
  renvoie une liste vide pour ICS (il ne fournit pas de vrai fichier ICS). Le
  plafond client du store est aligné sur cette Preview, sans en déduire une
  limite du service réel.
- L’Agenda persiste dans le store privé Peergos; aucun schéma SQL ou migration
  propre aux événements n’a été trouvé. Aucun changement backend ou DB n’était
  justifié. L’audit ne prouve pas les limites de l’instance Peergos réelle.

## Validation automatisée

- `node --test peergos-phase4-tests/phase4.test.cjs` : **106/106 PASS**.
- `node --test peergos-calendar-view/tests/media-release-catalog.test.cjs` :
  **23/23 PASS** après adaptation d’une assertion de source devenue obsolète
  avec la signature candidate de `persist()`.
- `python3 tools/run_validation.py` : **6/6 suites PASS**, code 0.
- `node --check` sur `app.js`, les tests Phase4 et les tests du catalogue : PASS.
- `git diff --check HEAD~5..HEAD` : PASS. Arbre de travail propre après les
  changements de code; la documentation du présent rapport est ensuite ajoutée.

Les régressions couvrent les frontières exactes et +1, les profils adaptatifs,
`Content-Length` absent/sous-déclaré/sur-déclaré, l’UTF‑8 invalide, JSON invalide
ou trop profond, body absent, tempête de chunks, 10 000/10 001 événements,
absence d’import partiel après dépassement, PUT 503 sans mutation, action après
échec de chargement sans écriture, refus de sauvegarde/export trop volumineux et
réponse picker trop grosse.

## Revue navigateur et limites

- **BrowserOS : BLOQUÉE / NON EXÉCUTÉE.** La dernière observation de
  `https://guuu.fr/` était HTTP 521. Conformément à la consigne de ne pas
  réessayer cette adresse, aucune navigation ni capture n’a été effectuée.
- Aucun serveur de preview, service Peergos, grant réel, bucket S3, secret ou
  média utilisateur n’a été démarré, consulté ou modifié.
- Les octets de transfert sont bornés, mais `TextDecoder`, `JSON.parse()`, le
  parseur ICS et la chaîne temporaire d’export allouent des objets ou du texte
  en plus. Le hint mémoire est approximatif, et les limites ne garantissent pas
  l’absence de pression RAM. La lecture/écriture contre une véritable instance
  Peergos reste à valider.

## Sources primaires et commits

- [Peergos — Custom Apps](https://book.peergos.org/features/apps.html) décrit
  les routes du store privé sans garantir sa taille maximale ni le streaming.
- [MDN — `Response.body`](https://developer.mozilla.org/en-US/docs/Web/API/Response/body)
  et [`ReadableStreamDefaultReader.cancel()`](https://developer.mozilla.org/en-US/docs/Web/API/ReadableStreamDefaultReader/cancel)
  documentent le flux Fetch et son annulation.
- [MDN — `Navigator.deviceMemory`](https://developer.mozilla.org/en-US/docs/Web/API/Navigator/deviceMemory)
  précise que le hint est approximatif, limité et ne mesure pas la mémoire libre.
- Frontend : `9e9c82b`, `b77ac2a`; tests : `27df2b7`, `5b9d6cc`.
