# QA Cycle 36 — Annulation sûre des traitements média natifs

Date : 2026-12-13  
État : intégré et validé sur `main`.

## Résultat

Le changement `e916d59` rend l’annulation par Ctrl-C sûre pour les conversions natives sans échéance. En cas d’interruption dans un scope actif, la procédure répète les actions de terminaison et la vérification `is-active` si un nouveau Ctrl-C survient pendant le contrôle. Le lanceur est attendu/récolté avant la libération du verrou. L’interruption pendant l’attente initiale du budget CPU ne crée aucun scope ni processus.

`clip_command` supprime sa sortie temporaire lors d’une interruption. La source n’est pas modifiée et la destination finale n’est pas publiée.

## Vérifications automatisées

Validées sur `main` :

- `PYTHONPATH=tests/phase5 python3 -m unittest test_media_resource_caps.AdaptiveCpuBudgetMathTests test_media_resource_caps.NativeClipCommandTests` — **20/20 réussis**.
- `python3 -m py_compile ingest-media.py` — réussi.
- `git diff --check` — réussi.

Les régressions couvrent :

1. Ctrl-C pendant l’attente CPU indéfinie : aucun scope ni `Popen`, verrou libéré.
2. Ctrl-C dans un scope actif : kill/stop/confirmation d’inactivité, attente et récolte du lanceur avant déverrouillage.
3. Un second Ctrl-C pendant `is-active` : la confirmation est retentée; le lanceur est récolté avant déverrouillage.
4. Interruption de Clip après écriture partielle simulée : temporaire et destination absents, octets de la source inchangés.

Les scénarios utilisent des mocks et des fichiers synthétiques temporaires.

## Limites de validation

Aucune exécution réelle de FFmpeg, systemd, cgroup, service ou média n’a été faite pour ce jalon. Aucun réseau, `.env`, bucket ou stockage réel n’a été utilisé. BrowserOS n’a pas été exécuté : le jalon ne modifie pas l’interface; la revue statique frontend indique que la conversion FFmpeg WASM reste fermée en mode fail-closed.

Le plafond natif de 30 % reste une approximation adaptative fondée sur l’échantillonnage et plafonnée par le quota de la scope; il ne constitue pas une garantie globale du CPU disponible. La régulation du navigateur utilise la réactivité de l’event loop comme signal indirect et ne constitue pas un quota CPU global. La conversion Clip WASM dans l’interface reste désactivée; le contrôle concerne le CLI natif.
