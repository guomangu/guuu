const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const calendarRoot = path.resolve(__dirname, '..');
const appSource = fs.readFileSync(path.join(calendarRoot, 'assets/js/app.js'), 'utf8');

function item(overrides = {}) {
  return {
    id: 'media-1',
    type: 'movie',
    title: 'Film de test',
    releaseDate: '2024-02-29',
    grantId: 'grant-1',
    mediaPath: 'Films/Film de test/movie.mp4',
    ...overrides,
  };
}

function grant(overrides = {}) {
  return { grantId: 'read-grant', path: 'Media partagée', stale: false, ...overrides };
}

function jsonResponse(value, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { get: () => null },
    json: async () => value,
  };
}

function streamResponse(text, contentLength = String(new TextEncoder().encode(text).byteLength)) {
  const bytes = new TextEncoder().encode(text);
  let cancelled = false;
  const body = new ReadableStream({
    start(controller) {
      controller.enqueue(bytes);
      controller.close();
    },
    cancel() { cancelled = true; },
  });
  return {
    ok: true,
    status: 200,
    headers: { get: (name) => name.toLowerCase() === 'content-length' ? contentLength : null },
    body,
    wasCancelled: () => cancelled,
  };
}

async function parser() {
  return import('../assets/js/media-catalog.mjs');
}

async function client() {
  return import('../assets/js/media-catalog-client.mjs');
}

test('parse les dates de sortie des films et épisodes en événements all-day', async () => {
  const { parseMediaReleaseCatalog } = await parser();
  const result = parseMediaReleaseCatalog({ items: [
    item({ title: '<img src=x onerror=alert(1)>', releaseDate: '2024-02-29' }),
    item({ id: 'episode-1', type: 'episode', title: 'Épisode pilote', releaseDate: undefined, airDate: '2025-01-03', mediaPath: 'Série/S01E01.mkv' }),
  ] });

  assert.equal(result.events.length, 2);
  assert.equal(result.events[0].title, '<img src=x onerror=alert(1)>');
  assert.equal(result.events[0].start, '2024-02-29');
  assert.equal(result.events[0].end, '2024-03-01');
  assert.equal(result.events[0].allDay, true);
  assert.equal(result.events[0].extendedProps.readOnlySource, 'media-catalog');
  assert.equal(result.events[1].start, '2025-01-03');
  assert.equal(result.events[1].end, '2025-01-04');
  assert.equal(result.events[1].allDay, true);
});

test('ignore dates invalides, dates non calendaires et titre manquant', async () => {
  const { parseMediaReleaseCatalog } = await parser();
  const result = parseMediaReleaseCatalog({ items: [
    item({ id: 'leap-ok', releaseDate: '2024-02-29' }),
    item({ id: 'leap-bad', releaseDate: '2023-02-29' }),
    item({ id: 'month-bad', releaseDate: '2024-13-01' }),
    item({ id: 'shape-bad', releaseDate: '2024-2-01' }),
    item({ id: 'missing-date', releaseDate: undefined }),
    item({ id: 'missing-title', title: '   ' }),
  ] });

  assert.deepEqual(result.events.map((entry) => entry.id), ['media-release:leap-ok']);
  assert.equal(result.accepted, 1);
  assert.equal(result.skipped, 5);
});

test('ignore les types de contenu non pris en charge', async () => {
  const { parseMediaReleaseCatalog } = await parser();
  const result = parseMediaReleaseCatalog({ items: [item({ type: 'music' })] });
  assert.equal(result.events.length, 0);
  assert.equal(result.accepted, 0);
  assert.equal(result.skipped, 1);
});

test('déduplique avec une identité stable et conserve l’ordre du premier élément', async () => {
  const { parseMediaReleaseCatalog } = await parser();
  const first = item({ id: 'same-item', title: 'Premier titre' });
  const duplicate = item({ id: 'same-item', title: 'Titre dupliqué' });
  const result = parseMediaReleaseCatalog({ items: [first, duplicate] });
  const again = parseMediaReleaseCatalog({ items: [first, duplicate] });

  assert.equal(result.events.length, 1);
  assert.equal(result.events[0].title, 'Premier titre');
  assert.equal(result.events[0].id, again.events[0].id);
  assert.equal(result.skipped, 1);
});

test('borne les éléments du catalogue et signale une troncature', async () => {
  const { parseMediaReleaseCatalog, MAX_MEDIA_RELEASE_ITEMS } = await parser();
  assert.equal(MAX_MEDIA_RELEASE_ITEMS, 10_000);
  const items = Array.from({ length: MAX_MEDIA_RELEASE_ITEMS + 2 }, (_, index) => item({
    id: `item-${index}`,
    releaseDate: '2024-02-29',
  }));
  const result = parseMediaReleaseCatalog({ items });

  assert.equal(result.events.length, MAX_MEDIA_RELEASE_ITEMS);
  assert.equal(result.accepted, MAX_MEDIA_RELEASE_ITEMS);
  assert.equal(result.skipped, 2);
  assert.equal(result.truncated, true);
});

test('le picker annulé ne déclenche aucune lecture de catalogue', async () => {
  const { loadSharedMediaCatalog } = await client();
  const requests = [];
  const result = await loadSharedMediaCatalog('/peergos-api/v0', {
    fetchImpl: async (url, options) => {
      requests.push({ url, options });
      return jsonResponse([]);
    },
  });

  assert.equal(result.cancelled, true);
  assert.equal(requests.length, 1);
  assert.match(requests[0].url, /\/folders\?persist=true$/);
  assert.equal(requests[0].options.method, 'GET');
});

test('lit le catalogue du grant choisi avec des GET same-origin encodés', async () => {
  const { loadSharedMediaCatalog } = await client();
  const requests = [];
  const catalogText = JSON.stringify({ items: [item()] });
  const result = await loadSharedMediaCatalog('/peergos-api/v0', {
    fetchImpl: async (url, options) => {
      requests.push({ url, options });
      if (requests.length === 1) return jsonResponse([grant()]);
      return streamResponse(catalogText);
    },
  });

  assert.equal(requests.length, 2);
  assert.equal(requests[0].options.method, 'GET');
  assert.equal(requests[1].options.method, 'GET');
  assert.equal(requests[0].options.credentials, 'same-origin');
  assert.equal(requests[1].options.credentials, 'same-origin');
  assert.match(requests[1].url, /\/folder\/read-grant\/Media%20partag%C3%A9e\/catalog\.json$/);
  assert.equal(result.folderLabel, 'Media partagée');
  assert.equal(result.events.length, 1);
  assert.ok(requests.every(({ options }) => options.method === 'GET'));
});

test('refuse les listes multi-dossiers, grants obsolètes et chemins avec traversal', async (t) => {
  const { loadSharedMediaCatalog } = await client();
  const cases = [
    { name: 'multiple', response: [grant(), grant({ grantId: 'other' })] },
    { name: 'stale', response: [grant({ stale: true })] },
    { name: 'traversal', response: [grant({ path: 'Media/../Private' })] },
  ];
  for (const entry of cases) {
    await t.test(entry.name, async () => {
      const requests = [];
      await assert.rejects(loadSharedMediaCatalog('/peergos-api/v0', {
        fetchImpl: async (url, options) => {
          requests.push({ url, options });
          return jsonResponse(entry.response);
        },
      }));
      assert.equal(requests.length, 1, 'must stop before reading a catalog');
    });
  }
});

test('signale un catalogue absent (404) sans tentative d’écriture', async () => {
  const { loadSharedMediaCatalog } = await client();
  const requests = [];
  await assert.rejects(loadSharedMediaCatalog('/peergos-api/v0', {
    fetchImpl: async (url, options) => {
      requests.push({ url, options });
      return requests.length === 1 ? jsonResponse([grant()]) : jsonResponse(null, 404);
    },
  }), /catalog\.json/);
  assert.ok(requests.every(({ options }) => options.method === 'GET'));
});

test('rejette un JSON de catalogue mal formé', async () => {
  const { loadSharedMediaCatalog } = await client();
  let requests = 0;
  await assert.rejects(loadSharedMediaCatalog('/peergos-api/v0', {
    fetchImpl: async () => {
      requests += 1;
      return requests === 1 ? jsonResponse([grant()]) : streamResponse('{"items":');
    },
  }), /JSON invalide/);
});

test('refuse Content-Length supérieur à la limite avant lecture du flux', async () => {
  const { loadSharedMediaCatalog } = await client();
  let requests = 0;
  let cancelled = false;
  const response = {
    ok: true,
    status: 200,
    headers: { get: (name) => name.toLowerCase() === 'content-length' ? '33' : null },
    body: { cancel: async () => { cancelled = true; } },
  };
  await assert.rejects(loadSharedMediaCatalog('/peergos-api/v0', {
    maxBytes: 32,
    fetchImpl: async () => (++requests === 1 ? jsonResponse([grant()]) : response),
  }), /dépasse la limite/);
  assert.equal(cancelled, true);
});

test('annule le flux si la taille réelle dépasse la limite', async () => {
  const { loadSharedMediaCatalog } = await client();
  let requests = 0;
  let cancelled = false;
  const bytes = new TextEncoder().encode(JSON.stringify({ items: [item()] }));
  const body = new ReadableStream({
    start(controller) { controller.enqueue(bytes); },
    cancel() { cancelled = true; },
  });
  await assert.rejects(loadSharedMediaCatalog('/peergos-api/v0', {
    maxBytes: 16,
    fetchImpl: async () => (++requests === 1
      ? jsonResponse([grant()])
      : { ok: true, status: 200, headers: { get: () => null }, body }),
  }), /dépasse la limite/);
  assert.equal(cancelled, true);
});

test('le calendrier privé n’inclut pas les événements média dans la persistence ou ICS', () => {
  const persist = appSource.match(/async function persist\(\) \{([\s\S]*?)\n  \}\n\n  async function load\(\)/);
  const exportICS = appSource.match(/async function exportICS\(\) \{([\s\S]*?)\n  \}\n\n  async function [a-zA-Z]+\(/);
  assert.ok(persist, 'persist() function is present');
  assert.ok(exportICS, 'exportICS() function is present');
  assert.match(persist[1], /events\.map\(/);
  assert.doesNotMatch(persist[1], /mediaEvents/);
  assert.match(exportICS[1], /serializeICS\(events\)/);
  assert.doesNotMatch(exportICS[1], /mediaEvents/);
});

test('un clic sur une sortie média annonce la lecture seule et ne l’ouvre pas dans l’éditeur', () => {
  const handler = appSource.match(/eventClick:\s*\(info\)\s*=>\s*\{([\s\S]*?)\n\s*\},\n\s*datesSet:/);
  assert.ok(handler, 'FullCalendar click handler is present');
  assert.match(handler[1], /readOnlySource\s*===\s*['"]media-catalog['"]/);
  assert.match(handler[1], /return;/);
  assert.match(handler[1], /events\.find\(/);
  assert.match(handler[1], /openEditor\(item\)/);
});

