# QA Cycle 10 — Extraction AAC dans Clip Studio

## Portée et résultat

Clip Studio propose maintenant l'extraction audio AAC en conteneur M4A, tout en
conservant la découpe/remux MP4 et l'extraction MP3. Le nom de sortie est
normalisé à `.m4a`; l'application refuse les extensions incompatibles avec
l'opération sélectionnée. L'encodage utilise `-vn -c:a aac -b:a 192k
-movflags +faststart`, et l'export porte le type MIME `audio/mp4`. L'audit du
contrat API confirme que `/save/<nom>` accepte le nom `.m4a`; aucun changement
backend ni schéma de base n'était nécessaire.

Le bundle local reste `@ffmpeg/ffmpeg` 0.12.10 avec `@ffmpeg/core` 0.12.6
mono-thread. Les versions, licences MIT et empreintes SHA déjà consignées dans
les notices ont été vérifiées; aucune dépendance nouvelle n'a été ajoutée.

## Tests automatisés

Validations exécutées sur la branche intégrée :

| Suite ou contrôle | Résultat |
|---|---|
| P4 — apps complémentaires | PASS, 34/34 |
| P3 — Media Center | PASS, 26/26 |
| P5 — ingestion média | PASS, 29/29 |
| Tests preview | PASS, 34/34, dont API preview 14/14 |
| `node --check` sur les fichiers JS/CJS hors vendors | PASS, 12 fichiers |
| `git diff --check` | PASS |

P4 vérifie le sélecteur AAC/M4A, les arguments FFmpeg, l'extension et le MIME
export, les contrats MP3/MP4, les plages et noms invalides, les extensions
manuellement incohérentes, les erreurs d'encodeur/export et le contraste du
thème clair. La régression calcule WCAG pour les couleurs CSS et vérifie que
les règles clair sont limitées à `body[data-theme=light]`; les couleurs par
défaut du thème sombre restent en place.

## Exécution du WASM sur fixture synthétique

Une fixture MP4 synthétique d'une seconde a été traitée par le bundle FFmpeg
WASM local avec l'opération AAC à 192 kbit/s. La sortie M4A mesure **17 061
octets**. `ffprobe` confirme un conteneur M4A, un unique flux audio AAC sans
vidéo, mono, 48 kHz, d'une durée de 1,002 s.

Mesure du processus Node exécutant le test WASM : pic RSS **167 728 KiB**
(environ 164 MiB), swap **0**, durée **0,51 s**. Cette valeur ne représente pas
le pic total d'un navigateur : elle exclut notamment le processus BrowserOS et
le reste de l'application ChatGPT.

Le plafond d'entrée de **200 MiB** est préexistant et inchangé. Il borne la
taille du fichier d'entrée que cette édition navigateur copie dans le heap
WASM, sans garantir ni plafonner à lui seul le RSS total. Le code relâche
`state.bytes` après copie vers FFmpeg et supprime les fichiers temporaires
FFmpeg en fin de traitement. Aucun seuil produit supplémentaire n'a été
introduit.

Ces mesures sur une fixture courte ne déterminent pas la cause du redémarrage
de l'application ChatGPT. La chronologie disponible situe un essai WASM
synthétique avant le redémarrage, sans conversion du MKV utilisateur; les
mesures d'un test isolé ne suffisent pas à établir un lien causal ni le pic
mémoire total au moment du redémarrage.

## Revue BrowserOS Neo

Statut : **PASS**. La revue a réutilisé l'onglet existant à
`https://guuu.fr/apps/clip-studio/?cycle10=aac`; les appels d'API sont passés
par `https://api.guuu.fr`.

| Parcours | Résultat observé |
|---|---|
| Opération et sortie | Le sélecteur « Extraire en AAC (M4A) » a été choisi et le nom est devenu `extrait.m4a`. |
| Fixture et traitement | Une fixture MP4 locale synthétique de 24 299 octets a été chargée, puis traitée avec succès par l'interface. |
| Export API mock | Le fichier de 17 061 octets a été envoyé à la route mock de sauvegarde via `api.guuu.fr`; `ffprobe` a confirmé le M4A AAC audio seul décrit ci-dessus. |
| Contraste en thème clair | Après le correctif, la capture BrowserOS confirme les textes lisibles : bouton secondaire **12,82:1**, libellé d'opération **9,32:1**, notes **7,71:1**, pied de page **5,89:1**. Le test vérifie que les règles clair restent scopées et préservent les valeurs par défaut du thème sombre. |
| Console | 0 erreur et 0 avertissement observés. |

L'API preview accepte `.m4a`; ses tests dédiés passent 14/14, inclus dans les
34 tests preview. Les données mock de la session ont été purgées, puis les
services canoniques ont été relancés depuis `.env`. Les listeners finaux sont
actifs sur `10.8.0.4:8888` et `10.8.0.4:3333`.

La route et la sauvegarde BrowserOS utilisent une API simulée. Elles ne
valident ni un grant réel, ni un téléversement vers le stockage Peergos réel,
ni une lecture en streaming depuis cet objet.

## Critères reportés

- Aucun fichier MKV du workspace n'a été ouvert, lu, copié, converti ou
  téléversé pendant ce cycle.
- Aucune musique du dossier
  `/home/gamo/ecotonomica/workspace/Legelungo` n'a été lue ou analysée.
- Après les cycles d'intégration, le test final **PENDING** doit téléverser le
  MKV vers le stockage Peergos réel et confirmer sa lecture en streaming depuis
  l'objet stocké, puis tester des pistes de `Legelungo`. Aucun résultat de mock
  ne sera présenté comme preuve de stockage Peergos réel.
