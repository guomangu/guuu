# Cycle 128 — Stockage et reprise des transferts

## Périmètre

Audit du contrat de la file Media Center et de son stockage de reprise. Le
lecteur et ses modes d’affichage ne nécessitent aucune migration de données.
Le téléversement natif de Peergos suit un autre chemin que cette file.

## Contrat observé

- `upload-session-store.js` utilise le sessionStorage du navigateur, avec un
  index par génération, un pointeur de validation et une entrée de progression
  par fichier. Le format versionné accepte jusqu’à 1 000 entrées et 2 Mio de
  manifeste. Il conserve chemins relatifs, tailles, dates, types, état, offset
  et dernière tentative. L’identité de destination est une empreinte SHA-256
  du grant. Les octets média et le grant brut ne sont pas enregistrés par ce
  stockage.
- `upload-queue.js` conserve le PUT initial, les PATCH séquentiels avec
  `X-Update-Range: append`, ainsi que le checkpoint synchrone avant chaque
  requête. Le nouvel ordonnancement ne modifie ni les offsets ni ce protocole.
  Un échec de stockage du checkpoint est signalé dans l’interface et la file
  courante peut continuer. Une reprise après rechargement n’est alors pas
  garantie.
- Une réponse réseau ambiguë conduit à une vérification avant reprise. La
  taille distante et le Content-Range doivent correspondre à la tentative,
  puis la dernière fenêtre, limitée à 1 Mio, est comparée à la source choisie
  à nouveau. Ce contrôle ne constitue pas un hachage intégral du fichier.
  Un conflit, une plage invalide ou un grant différent empêche la reprise
  automatique.
- Le verrou Web Locks coordonne les tâches média de ce profil et de cette
  origine de navigateur. Il ne coordonne pas les autres appareils. La file
  garde une seule requête d’écriture active et une limite de taille par bloc.
  Les données de reprise dépendent de la durée de vie de l’onglet et des quotas
  du navigateur.

## Vérification

Sur le worktree isolé, `node --test
peergos-phase4-tests/phase4-upload-session-store.test.cjs
peergos-phase4-tests/phase4-upload-session-recovery.test.cjs` a réussi,
41 tests sur 41. Ces tests utilisent des réponses et un stockage simulés.
Le test d’un grant réel, du service worker Peergos et d’un stockage S3 réel
reste distinct. Aucun compte, fichier média utilisateur ou service de
production n’a été utilisé.

Aucun schéma serveur, migration ou graine n’est requis pour ces changements.
