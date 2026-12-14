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
  assert.equal(result.events[0].extendedProps.dateMode, 'annual');
  assert.equal(result.events[1].start, '2025-01-03');
  assert.equal(result.events[1].end, '2025-01-04');
  assert.equal(result.events[1].allDay, true);
  assert.equal(result.events[1].extendedProps.dateMode, 'single');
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

test('accepte les bornes calendaires du contrat et refuse les années sans borne sûre', async () => {
  const { parseMediaReleaseCatalog, expandMediaReleaseEvents } = await parser();
  const result = parseMediaReleaseCatalog({ items: [
    item({ id: 'minimum', releaseDate: '0001-01-01', mediaPath: 'Boundaries/minimum.mp4' }),
    item({ id: 'maximum', releaseDate: '9998-12-31', mediaPath: 'Boundaries/maximum.mp4' }),
    item({ id: 'zero-year', releaseDate: '0000-01-01', mediaPath: 'Boundaries/zero-year.mp4' }),
    item({ id: 'year-9999', releaseDate: '9999-12-31', mediaPath: 'Boundaries/year-9999.mp4' }),
    item({ id: 'leap-day', releaseDate: '2024-02-29', mediaPath: 'Boundaries/leap-day.mp4' }),
  ] });

  assert.deepEqual(result.events.map((entry) => entry.start), [
    '0001-01-01', '9998-12-31', '2024-02-29',
  ]);
  assert.deepEqual(result.events.map((entry) => entry.end), [
    '0001-01-02', '9999-01-01', '2024-03-01',
  ]);
  const lastSupportedDay = expandMediaReleaseEvents(
    [result.events[1]], '9998-12-31', '9999-01-01',
  );
  assert.deepEqual(lastSupportedDay.events.map(({ start, end }) => ({ start, end })), [
    { start: '9998-12-31', end: '9999-01-01' },
  ], 'the exclusive range end may use the representable sentinel after the last supported date');
  assert.equal(result.skipped, 2);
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
  const { parseMediaReleaseCatalog } = await parser();
  const maxItems = 10_000;
  const items = Array.from({ length: maxItems + 2 }, (_, index) => item({
    id: `item-${index}`,
    mediaPath: `Films/item-${index}.mp4`,
    releaseDate: '2024-02-29',
  }));
  const result = parseMediaReleaseCatalog({ items });

  assert.equal(result.events.length, maxItems);
  assert.equal(result.accepted, maxItems);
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
  const persist = appSource.match(/async function persist\([^)]*\) \{([\s\S]*?)\n  \}\n\n  async function load\(\)/);
  const exportICS = appSource.match(/async function exportICS\(\) \{([\s\S]*?)\n  \}\n\n  async function [a-zA-Z]+\(/);
  assert.ok(persist, 'persist() function is present');
  assert.ok(exportICS, 'exportICS() function is present');
  assert.match(persist[1], /prepareEventList\(nextEvents\)/);
  assert.match(persist[1], /events:\s*preparedEvents/);
  assert.doesNotMatch(persist[1], /mediaEvents/);
  assert.match(exportICS[1], /serializeICS\(events\)/);
  assert.doesNotMatch(exportICS[1], /mediaEvents/);
});

test('refreshCalendar n’expanse les sorties média que dans la plage FullCalendar visible', () => {
  assert.match(appSource, /expandMediaReleaseEvents\(mediaEvents,\s*range\.activeStart,\s*range\.activeEnd/);
  assert.match(appSource, /calendar\.addEventSource\(\[\.\.\.result\.events,\s*\.\.\.mediaResult\.events\]\)/);
});

test('les anniversaires des films se répètent sur les années visibles, pas les épisodes', async () => {
  const { parseMediaReleaseCatalog, expandMediaReleaseEvents } = await parser();
  const parsed = parseMediaReleaseCatalog({ items: [
    item({ id: 'film-anniversaire', title: 'Anniversaire', releaseDate: '2020-07-14' }),
    item({ id: 'episode-unique', type: 'episode', title: 'Épisode', releaseDate: undefined, airDate: '2025-03-06', mediaPath: 'Série/S01E01.mkv' }),
  ] });

  const expanded = expandMediaReleaseEvents(parsed.events, '2024-01-01', '2027-01-01');
  assert.equal(expanded.truncated, false);
  assert.deepEqual(expanded.events.filter((entry) => entry.extendedProps.dateMode === 'annual').map((entry) => entry.start), [
    '2024-07-14', '2025-07-14', '2026-07-14',
  ]);
  assert.deepEqual(expanded.events.filter((entry) => entry.extendedProps.dateMode === 'single').map((entry) => entry.start), ['2025-03-06']);
  for (const entry of expanded.events) {
    const nextDay = new Date(`${entry.start}T00:00:00Z`);
    nextDay.setUTCDate(nextDay.getUTCDate() + 1);
    assert.equal(entry.end, nextDay.toISOString().slice(0, 10));
    assert.equal(entry.allDay, true);
  }
});

test('un anniversaire du 29 février ne paraît que les années bissextiles et reste borné à la plage', async () => {
  const { parseMediaReleaseCatalog, expandMediaReleaseEvents } = await parser();
  const parsed = parseMediaReleaseCatalog({ items: [item({ id: 'film-bissextile', releaseDate: '2020-02-29' })] });
  const expanded = expandMediaReleaseEvents(parsed.events, '2023-01-01', '2029-01-01');
  assert.deepEqual(expanded.events.map((entry) => entry.start), ['2024-02-29', '2028-02-29']);
  assert.ok(expanded.events.every((entry) => entry.end === (entry.start.startsWith('2024') ? '2024-03-01' : '2028-03-01')));
  assert.deepEqual(expandMediaReleaseEvents(parsed.events, '2028-03-01', '2029-01-01').events, []);
  assert.deepEqual(expandMediaReleaseEvents(parsed.events, '2028-02-29', '2028-03-01').events.map((entry) => entry.start), ['2028-02-29']);
});

test('les occurrences d’anniversaire ont un id stable par année; type absent ou ambigu reste ponctuel', async () => {
  const { parseMediaReleaseCatalog, expandMediaReleaseEvents } = await parser();
  const parsed = parseMediaReleaseCatalog({ items: [
    item({ id: 'film-stable', releaseDate: '2020-05-04' }),
    item({ id: 'without-type', type: undefined, releaseDate: '2024-05-04', airDate: undefined, mediaPath: 'Unknown/movie.mp4' }),
    item({ id: 'ambiguous-series', type: 'series', releaseDate: '2024-06-07', airDate: undefined, mediaPath: 'Show/metadata.json' }),
  ] });
  const years = expandMediaReleaseEvents(parsed.events, '2024-01-01', '2026-01-01').events;
  const repeatedFilm = years.filter((entry) => entry.id.startsWith('media-release:film-stable:'));
  const unknownType = years.filter((entry) => entry.id === 'media-release:without-type');
  const series = years.filter((entry) => entry.id === 'media-release:ambiguous-series');
  assert.deepEqual(repeatedFilm.map((entry) => entry.id), ['media-release:film-stable:2024', 'media-release:film-stable:2025']);
  assert.equal(expandMediaReleaseEvents(parsed.events, '2024-05-04', '2024-05-05').events.find((entry) => entry.id.startsWith('media-release:film-stable:')).id, repeatedFilm[0].id);
  assert.deepEqual(unknownType.map((entry) => entry.start), ['2024-05-04']);
  assert.deepEqual(series.map((entry) => entry.start), ['2024-06-07']);
});

test('l’expansion borne le nombre d’occurrences de films', async () => {
  const { parseMediaReleaseCatalog, expandMediaReleaseEvents } = await parser();
  const parsed = parseMediaReleaseCatalog({ items: [item({ id: 'bounded-film', releaseDate: '2000-01-01' })] });
  const expanded = expandMediaReleaseEvents(parsed.events, '2000-01-01', '2030-01-01', { maxOccurrences: 3 });
  assert.equal(expanded.events.length, 3);
  assert.equal(expanded.truncated, true);
});

test('un clic sur une sortie média annonce la lecture seule et ne l’ouvre pas dans l’éditeur', () => {
  const handler = appSource.match(/eventClick:\s*\(info\)\s*=>\s*\{([\s\S]*?)\n\s*\},\n\s*datesSet:/);
  assert.ok(handler, 'FullCalendar click handler is present');
  assert.match(handler[1], /readOnlySource\s*===\s*['"]media-catalog['"]/);
  assert.match(handler[1], /return;/);
  assert.match(handler[1], /events\.find\(/);
  assert.match(handler[1], /openEditor\(item\)/);
});

