# QA — Cycle 76 : pacing client multi-appareils

## Résultat

Le Media Center adapte désormais le plafond initial des blocs d’upload à des
indices navigateur grossiers et ralentit sous pression de la boucle JavaScript.
La file reste séquentielle. Ce mécanisme est coopératif et ne mesure pas les
ressources libres de l’appareil ni ne pose de quota système. Aucun changement
de lecteur n’est justifié par les métadonnées actuellement disponibles.

## Frontières vérifiées dans le code

| Surface | Ce que le code contrôle | Limite |
|---|---|---|
| Service Peergos côté Linux | Le runner et le contrôleur vérifient les limites cgroup/JVM du conteneur Peergos. | Ces limites n’incluent pas le navigateur du client ni les autres applications de l’hôte. |
| Queue d’upload Media Center | `upload-queue.js` découpe `File` avec `slice`, envoie un `PUT` initial puis des `PATCH` append, attend chaque `fetch` avant le bloc suivant et avance l’offset après succès HTTP. Le bloc ne dépasse pas 1 Mio. | La taille et le duty cycle modulent cette queue seulement; ils ne définissent pas une limite RAM ou CPU de l’OS. |
| Autres parcours Peergos | La borne de portée est la queue JS personnalisée ci-dessus. | Un upload initié par une autre interface Peergos et qui ne passe pas par cette queue n’est pas régulé par elle. Le comportement interne du téléverseur natif n’a pas été mesuré. |
| Lecture | Le player assigne les fichiers à des éléments HTML `audio`/`video` et laisse le navigateur décoder. | Le catalogue ne fournit pas codec, dimensions, débit et fréquence d’image; aucun `MediaCapabilities` précis ne peut donc guider un choix de flux ou de variante. |

Le signal de retard event-loop indique seulement la réactivité observée par le
JavaScript. La taille de `Blob`/`File`, la mise en tampon de `fetch`, le
décodage et la politique mémoire du navigateur restent sous le contrôle du
navigateur. La régulation client et le budget cgroup du service répondent à des
frontières distinctes.

## Profils de test synthétiques

Ces profils décrivent des valeurs injectées aux tests; ils ne constituent pas
une détection de téléphone, desktop ou téléviseur réel. Le code ne lit pas le
user-agent pour attribuer une classe.

| Fixture synthétique | Plafond de bloc initial | Plafond duty cycle | Observation |
|---|---:|---:|---|
| Faible : 1 Gio, 2 cœurs annoncés | 256 Kio | 5 % | Profil prudent testé. |
| Modéré : 4 Gio, 4 cœurs annoncés | 512 Kio | 20 % | Profil intermédiaire testé. |
| Plus capable : 8 Gio, 8 cœurs annoncés | Jusqu’à 1 Mio | 30 % maximum | Le cap configuré, s’il est plus bas, prévaut. |
| Inconnu ou navigateur TV sans hints | 256 Kio | 10 % | Un `userAgent` synthétique de TV est ignoré; les hints absents suffisent au fallback. |

Après un retard de réveil supérieur à 50 ms, le bloc suivant est réduit de
moitié jusqu’à 64 Kio et le duty cycle effectif est abaissé, avec un plancher
de 1 %. Après 30 secondes cumulées de sommeil dont le retard de réveil reste
au plus à 25 ms, la récupération ajoute au plus 64 Kio et un point de duty
cycle par intervalle, sans dépasser les plafonds initiaux (30 % au maximum).
Le bloc en cours n’est pas redimensionné; un seul `fetch` de bloc reste en vol.

## Lecture et appareils

`MediaCapabilities.decodingInfo()` évalue une configuration explicitement
décrite. Le catalogue actuel ne porte pas les détails codec et de cadence
nécessaires pour former cette configuration; le lecteur natif n’a donc pas
été modifié. Les informations réseau optionnelles ne représentent ni la RAM
libre ni la capacité de décodage. Aucun cast, appairage, découverte ou test
matériel n’a été réalisé; aucune conversion WASM n’a été activée. Les téléphones,
desktops et téléviseurs physiques restent non vérifiés.

## Vérifications automatisées

Validations exécutées sur `main` avant l’intégration de ce rapport :

| Commande | Résultat |
|---|---|
| `node --test peergos-mediacenter/tests/phase3.test.cjs` | PASS 135/135; inclut profils hints, fallback inconnu, adaptation sur retard, récupération, séquentialité des blocs et note UI. |
| `python3 tools/run_validation.py` | PASS 6/6 : P3 135/135; calendrier 23/23; Phase 4 157/157 sur 9 fichiers; Preview 61/61; Phase 5 sûre 23/23; audit manifests 8/8. |
| `node --check` sur `upload-queue.js`, `app.js`, les tests P3 et le test queue Phase 4 | PASS. |
| `git diff --check` | PASS. |

Les suites utilisent des fixtures, mocks et réponses synthétiques. Elles ne
démarrent pas Peergos, n’utilisent pas `.env`, ne lisent pas de média utilisateur
et ne contactent ni Peergos/S3 ni un appareil du réseau.

## Revue BrowserOS et éléments non vérifiés

**BLOQUÉE / NON EXÉCUTÉE** : les outils MCP BrowserOS Neo ne sont pas exposés à
la session malgré `python3 tools/browseros_neo.py ensure-running` exécuté pour
la relancer. Aucun navigateur alternatif, onglet ou serveur de preview n’a été
utilisé; l’URL n’a pas été vérifiée et aucune capture n’est disponible. Reprise
de la revue UI après connexion de BrowserOS MCP et redémarrage du client.
L’interface expose maintenant le bloc courant, son plafond indicatif, le
maximum absolu et l’absence de quota système, mais son rendu n’a pas été
confirmé visuellement.

Restent non vérifiés : comportement sur appareils réels, baisse de mémoire
effective pendant un transfert, buffering propre à chaque navigateur, parcours
d’upload des interfaces natives Peergos, lecture avec codecs réels et stabilité
en forte pression. Les indices du navigateur sont approximatifs; le plafond
duty cycle n’est pas un quota CPU global.

## Références de capacité

- [W3C Media Capabilities](https://www.w3.org/TR/media-capabilities/) et [MDN `decodingInfo()`](https://developer.mozilla.org/en-US/docs/Web/API/MediaCapabilities/decodingInfo) : une réponse concerne une configuration fournie, elle ne choisit pas un flux et ne prouve pas la fluidité sur tout appareil.
- [MDN `deviceMemory`](https://developer.mozilla.org/en-US/docs/Web/API/Navigator/deviceMemory) : valeur approximative, limitée et non standard; ce n’est pas la mémoire disponible.
- [MDN `hardwareConcurrency`](https://developer.mozilla.org/en-US/docs/Web/API/Navigator/hardwareConcurrency) : nombre annoncé qui peut être réduit par le navigateur; ce n’est pas un compteur de CPU libre.
- [MDN Network Information API](https://developer.mozilla.org/en-US/docs/Web/API/Network_Information_API), [`saveData`](https://developer.mozilla.org/en-US/docs/Web/API/NetworkInformation/saveData) et [brouillon WICG](https://wicg.github.io/netinfo/) : disponibilité limitée; ces signaux décrivent le réseau ou une préférence et ne certifient pas un plafond matériel.

Ces sources documentent les APIs; elles ne certifient pas les seuils choisis,
un plafond CPU/RAM matériel, ni la stabilité d’un téléphone, desktop ou TV.
