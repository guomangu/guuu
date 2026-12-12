# Rapport QA — Cycle 22 : état fonctionnel et du preview

## Portée

Cycle documentaire : réconcilier la matrice fonctionnelle avec les rapports de tests et l’entrée Peergos observée. Aucun code ni service Peergos n’a été modifié; aucun compte, grant, bucket ou média utilisateur n’a été utilisé.

## Vérification de l’hôte

BrowserOS Neo a réutilisé une page `https://guuu.fr/` en lecture seule. La page répond **HTTP 200** et affiche « Rester connecté » (Peergos). L’écoute locale `10.8.0.4:8888` est le conteneur `guuu-peergos-test` publié sur `8000/tcp`; l’hôte fonctionne donc. Cela ne valide pas les Custom Apps, leurs grants ou leurs parcours après connexion. Aucun formulaire n’a été utilisé; seul `guuu.fr` a été ouvert.

Le serveur preview statique est distinct et partage la configuration par défaut `10.8.0.4:8888`; il ne doit pas tourner simultanément avec le runtime Peergos. Les succès historiques BrowserOS « 8/8 routes » concernaient le preview avec réponses simulées, pas l’instance Peergos active. Les routes des apps n’ont pas été revérifiées dans une session authentifiée pendant ce cycle.

## Suites automatisées

Commandes exécutées dans le worktree QA, synchronisé avec `main` au commit `54595b0` :

| Commande | Résultat |
| --- | ---: |
| `node --test peergos-mediacenter/tests/phase3.test.cjs` | **32/32** |
| `node --test peergos-phase4-tests/*.test.cjs` | **85/85** |
| `node --test peergos-phase4-tests/phase4-upload-queue.test.cjs` | **21/21** |
| `node --test peergos-phase4-tests/phase4-upload-navigation.test.cjs` | **4/4** |
| `node --test peergos-phase4-tests/wiki-markdown.test.cjs` | **5/5** |
| `node --test peergos-calendar-view/tests/media-release-catalog.test.cjs` | **23/23** |
| `python3 -m unittest discover -s tests/preview -p 'test_*.py' -v` | **44/44** |
| Phase 5, découverte `unittest` avec les deux tests d’intégration exclus (voir ci-dessous) | **103 réussis, 0 échec** |

La phase 4 globale contient déjà les tests file d’upload, navigation et Wiki; les commandes ciblées les ont également exécutés séparément. La suite Catalogue vérifie le changement du Cycle 19.

Pour éviter l’encodage vidéo et un pic mémoire pendant cet audit, deux seuls tests Phase 5 n’ont pas été exécutés : `test_actual_child_cgroup_limits_and_synthetic_ffmpeg_rss` (encodeur FFmpeg synthétique) et `test_actual_cgroup_memory_max_stops_an_oversized_synthetic_child` (enfant synthétique de 512 MiB). La sélection a été appliquée avant exécution avec ce runner inline, sans ajouter de fichier :

```sh
python3 - <<'PY'
import unittest
excluded = {
    'test_actual_child_cgroup_limits_and_synthetic_ffmpeg_rss',
    'test_actual_cgroup_memory_max_stops_an_oversized_synthetic_child',
}

def filter_suite(suite):
    filtered = unittest.TestSuite()
    for test in suite:
        if isinstance(test, unittest.TestSuite):
            filtered.addTests(filter_suite(test))
        elif getattr(test, '_testMethodName', None) not in excluded:
            filtered.addTest(test)
    return filtered

suite = filter_suite(unittest.defaultTestLoader.discover('tests/phase5', pattern='test_*.py'))
result = unittest.TextTestRunner(verbosity=1).run(suite)
raise SystemExit(0 if result.wasSuccessful() else 1)
PY
```

Les suites restantes Phase 5 couvrent les mocks, configurations et limites; **le total Phase 5 complet 105/105 n’est pas revendiqué comme rerun dans ce cycle**. Les suites preview utilisent des serveurs simulés locaux et des fichiers temporaires. Elles ne contactent ni le compte Peergos ni un service externe. Les suites P3/P4/Cycle19 et les suites preview ne prouvent pas le runtime Peergos réel.

`git diff --check` : PASS après rédaction du rapport.

## Limites

- Aucun lancement de Custom App Peergos authentifiée, consentement/révocation de grant, lecture/écriture réelle, ou test de route applicative après connexion.
- Aucun test de l’API réelle, de S3, d’upload/stream média, de ffmpeg/ffprobe réel ou du dossier musical.
- Les suites automatisées correspondantes sont unitaires, statiques ou simulées; elles ne remplacent pas la validation d’une instance Peergos réelle.
