# QA Cycle 95 — tableaux Kanban bornés et validés sans troncature

## Constat

`loadBoard()` lisait le fichier `.kanban` et `boards.json` privé avec
`Response.json()`, ce qui consommait et analysait le corps complet avant que
les limites de colonnes et de cartes soient vérifiées. La validation
tronquait aussi des cartes et champs trop longs; une sauvegarde ultérieure
pouvait donc écraser le document source avec une version raccourcie.

## Changements intégrés

- Les deux chemins de lecture utilisent `Response.body` et un décodage UTF‑8
  strict. Un `Content-Length` décimal supérieur au profil est un précontrôle;
  le comptage réel de chaque fragment est autoritaire. Le flux est annulé si
  sa taille dépasse le plafond, si le nombre de fragments dépasse **8 192**,
  si le JSON dépasse **16 niveaux**, s’il est invalide, ou si le corps ne
  fournit pas de reader exploitable. Aucun repli `Response.json()` n’est
  utilisé.
- Le budget de lecture varie selon le hint `navigator.deviceMemory` :
  **4 Mio** si l’indice est absent/invalide ou ≤2 Gio, **8 Mio** au-dessus de
  2 et jusqu’à 4 Gio, **12 Mio** au-dessus de 4 et jusqu’à 8 Gio, **16 Mio**
  au-dessus de 8 Gio. Le plafond absolu est **16 Mio**. Ce hint est
  approximatif, limité selon les navigateurs et ne mesure pas la mémoire libre
  ni le heap disponible; le profil `unknown` reste donc prudent.
- La validation rejette les tableaux hors contrat sans les couper : maximum
  **30 colonnes** et **500 cartes par colonne**. Les limites de texte sont
  contrôlées avant toute normalisation : titre du tableau **120** caractères,
  colonne **80**, titre de carte **160**, description **5 000**, étiquette
  **40**, échéance **10**, identifiant **128**; les couleurs doivent être
  valides. Les champs optionnels absents gardent leurs valeurs par défaut.
  Les limites des champs UI natives restent en place.
- Si le chargement échoue, l’interface affiche une erreur, passe en état
  `loadFailed`, désactive les modifications, et ne sauvegarde jamais le
  tableau vide de repli. « Nouveau tableau » demande une confirmation avant
  de repartir sur un store privé. Les erreurs de taille de sauvegarde restent
  visibles; le tableau chargé demeure modifiable.
- Avant un PUT ou un export, un préflight mesure récursivement la taille JSON
  UTF‑8 et sa profondeur. Une taille au-dessus du budget n’émet aucun appel
  réseau; aucune troncature n’est effectuée. La sérialisation n’a lieu
  qu’après ce préflight.

## Audit Preview et stockage

Les audits backend et DB sont restés en lecture seule. La Preview API applique
`MAX_JSON_BYTES = 1 MiB` à son store `boards.json`; son routeur générique
`/save/` autorise jusqu’à **64 Mio**. La preview ne comporte pas de fixture
`.kanban` dédiée et ses limites ne démontrent pas le comportement du store
Peergos réel. Aucun schéma de base ou migration n’est utilisé par Kanban.
La documentation Peergos décrit les routes de store privé GET/PUT, sans
garantir la taille maximale ou le streaming du store; la défense ajoutée est
côté client. Aucun changement backend, DB ou migration n’était justifié.

## Validation automatisée

- `node --test peergos-phase4-tests/phase4.test.cjs` : **96/96 PASS**.
- `python3 tools/run_validation.py` : **6/6 suites PASS**, code 0.
- `node --check peergos-kanban/assets/js/app.js` : PASS.
- `git diff --check HEAD~4..HEAD` : PASS avant la mise à jour documentaire.
- Les cas Kanban couvrent la taille exacte et **+1**, `Content-Length`
  absent/sous-estimé/supérieur, annulation du flux, body absent, UTF‑8 invalide,
  JSON invalide/profond, limite exacte et dépassement des cartes/champs, état
  sans sauvegarde après un chargement invalide, et dépassement d’un tableau
  édité sans PUT.

## Sources et choix

- [MDN — `Response.body`](https://developer.mozilla.org/en-US/docs/Web/API/Response/body)
  décrit le corps Fetch comme un `ReadableStream`; les limites réseau sont
  donc vérifiées pendant sa lecture.
- [MDN — `ReadableStreamDefaultReader.cancel()`](https://developer.mozilla.org/en-US/docs/Web/API/ReadableStreamDefaultReader/cancel)
  décrit l’annulation du flux quand le consommateur n’a plus besoin des données;
  l’application annule au dépassement et en cas d’erreur de lecture.
- [MDN — `Navigator.deviceMemory`](https://developer.mozilla.org/en-US/docs/Web/API/Navigator/deviceMemory)
  indique que la valeur est approximative, arrondie pour limiter le fingerprinting,
  non standard et à disponibilité limitée. Elle sert uniquement à choisir un
  budget advisory; elle ne donne aucune mesure de RAM libre.
- La documentation [Peergos Custom Apps](https://book.peergos.org/features/apps.html)
  n’établit pas de plafond de taille pour le store privé; le cap Preview reste
  une preuve limitée au simulateur.

## Revue navigateur et limites

- **BrowserOS : BLOQUÉE / NON EXÉCUTÉE.** La preview ciblée est
  `https://guuu.fr/`; l’erreur HTTP 521 déjà observée a empêché la revue.
  Aucune nouvelle navigation n’a été tentée et aucune capture n’est disponible.
- Les tests utilisent des flux et données synthétiques. Aucun service Preview
  ou Peergos, grant, bucket S3, secret ou média utilisateur n’a été démarré,
  consulté ou modifié.
- Les plafonds limitent les octets reçus et la taille JSON acceptée, mais
  `JSON.parse()` construit toujours un graphe d’objets et les chaînes temporaires
  ajoutent de la mémoire. L’indice mémoire du navigateur ne garantit donc pas
  l’absence de pression RAM. La lecture et sauvegarde sur une vraie instance
  Peergos restent à valider.
