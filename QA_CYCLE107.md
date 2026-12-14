# Cycle 107 — Prototype de flux média synthétique borné

**Statut :** spike local intégré; aucune intégration au lecteur ou à l’interface.
**Décision Cast : NO-GO maintenu** pour une activation produit ou une diffusion
sur appareil. Ce jalon ne qualifie ni WebRTC ni une plateforme TV.

## Prototype

[`tools/cast_stream_spike.mjs`](tools/cast_stream_spike.mjs) expose
`pumpSyntheticReadableStream()` et `createLazySyntheticStream()`. Le générateur
produit les octets à la demande avec `highWaterMark: 0`, sans préallouer la
taille totale. La pompe limite un chunk à **256 Kio**, la file applicative
annoncée à **1 Mio**, et attend une place suffisante avant le prochain
`reader.read()`. Elle impose un writer unique, vérifie le budget avant/après
`send()`, puis annule le reader et échoue sur abort, fermeture/erreur du
transport, erreur de lecture/envoi, chunk invalide ou trop grand. La pompe
préserve exactement l’ordre des octets; elle n’inclut pas de framing ou de
numéro de séquence permettant de détecter un paquet désordonné en dehors du
contrat du flux source.

La CLI `node tools/cast_stream_spike.mjs --measure` génère **16, 64 et 256
Mio**, compte les chunks et octets, calcule un SHA-256, et rapporte durée,
RSS/heap observés et version Node. Le transport de mesure draine immédiatement
et ne conserve pas le média.

## Validation

- `node --test tests/test_cast_stream_spike.cjs` : **24/24 PASS**, aucun échec,
  skip ou annulation. Couvre les trois tailles lazy, l’ordre exact, la
  contre-pression (aucune lecture source supplémentaire tant que le faux
  receiver sature la file), abort/close/error durant une lecture ou un envoi
  suspendu, annulation observée, oversize/type invalide, erreurs source/envoi
  et budget invalide.
- `node --check tools/cast_stream_spike.mjs` et
  `node --check tests/test_cast_stream_spike.cjs` : **PASS**.
- `node tools/cast_stream_spike.mjs --measure` : **PASS** pour 16/64/256 Mio,
  respectivement 64/256/1024 chunks; sur Node v22.23.4, une exécution a duré
  19,58/60,20/209,60 ms. Deux exécutions CLI distinctes ont échantillonné les
  pics RSS suivants : 70,1–70,4 / 93,1–94,7 / 95,2–95,8 Mio; les heaps pic
  échantillonnés étaient 5,0 / 5,1–5,9 / 5,1–5,6 Mio. Le CLI génère également
  un SHA-256 pour chaque fixture.
- `git diff --check` : **PASS**.
- BrowserOS : **NON EXÉCUTÉE**; aucun écran n’a changé. Aucun service,
  navigateur, receiver, TV, réseau ou site n’a été utilisé.

## Mémoire et limites de preuve

Pendant les tests ciblés, les échantillons par `process.memoryUsage()` ont
rapporté :

| Flux généré | Chunks | RSS départ → pic échantillonné | Heap départ → pic échantillonné |
|---:|---:|---:|---:|
| 16 Mio | 64 | 55,3 → 68,8 Mio | 6,0 → 6,7 Mio |
| 64 Mio | 256 | 69,2 → 101,0 Mio | 6,3 → 7,8 Mio |
| 256 Mio | 1 024 | 89,8 → 102,9 Mio | 7,1 → 8,9 Mio |

Ces échantillons incluent le runtime Node et le harnais de tests, sont pris au
moment des envois et ne sont **ni des seuils ni une mesure exhaustive du pic
RSS**. Le RSS de départ évolue au fil de l’exécution; les mesures CLI et celles
du harnais diffèrent (le harnais a observé jusqu’à 102,9 Mio RSS pour 256 Mio
de flux). Aucune conclusion de plafond machine ne peut en être tirée. La
source et le receiver sont synthétiques et le faux transport ne représente pas
les files navigateur, système, matériel, réseau ou RTC.

Le spike établit uniquement que ce helper lit progressivement un flux source
paresseux, borne sa file applicative rapportée et répond sans rester pendu aux
interruptions simulées. Il ne prouve pas le contrat `Response.body` d’un
Peergos déployé, l’authentification/appairage, le transport E2EE, le seek,
Range, les codecs, les plafonds CPU/RAM système ni la compatibilité Android TV,
tvOS ou Samsung Tizen. Aucun grant réel, fichier vidéo/audio, musique, secret,
bucket S3 ou téléviseur de référence n’a été touché. Aucun backend, schéma ou
état persistant n’est requis pour ce spike.
