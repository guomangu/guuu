const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const appRoot = path.resolve(__dirname, '..');

test('Peergos manifest is valid and asks only for the required read and app-data permissions', () => {
  const manifestPath = path.join(appRoot, 'peergos-app.json');
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));

  assert.equal(manifest.schemaVersion, 1);
  assert.match(manifest.displayName, /^[A-Za-z0-9_-]{1,25}$/);
  assert.match(manifest.description, /^.{1,100}$/);
  assert.match(manifest.author, /^.{1,32}$/);
  assert.match(manifest.version, /^\d+\.\d+\.\d+-[A-Za-z0-9._-]+$/);
  assert.equal(manifest.launchable, true);
  assert.equal(manifest.folderAction, true);
  assert.equal(manifest.libraryFolders, true);
  assert.deepEqual([...manifest.permissions].sort(), ['READ_CHOSEN_FOLDER', 'STORE_APP_DATA']);
  assert.ok(manifest.fileExtensions.includes('mp4'));
  assert.ok(manifest.fileExtensions.includes('mp3'));
  assert.deepEqual(manifest.fileTypes, ['video', 'audio']);
});

test('entry point and styles use local assets only', () => {
  const htmlPath = path.join(appRoot, 'assets', 'index.html');
  const cssPath = path.join(appRoot, 'assets', 'css', 'app.css');
  assert.ok(fs.existsSync(htmlPath), 'assets/index.html must exist');
  assert.ok(fs.existsSync(cssPath), 'assets/css/app.css must exist');

  const html = fs.readFileSync(htmlPath, 'utf8');
  const css = fs.readFileSync(cssPath, 'utf8');
  const localRefs = [...html.matchAll(/(?:src|href)=["']([^"']+)["']/gi)].map((match) => match[1]);
  for (const ref of localRefs) {
    assert.doesNotMatch(ref, /^(?:https?:)?\/\//i, `external HTML asset reference: ${ref}`);
    if (!ref.startsWith('#') && !ref.startsWith('data:')) {
      assert.ok(fs.existsSync(path.resolve(path.dirname(htmlPath), ref)), `local asset does not exist: ${ref}`);
    }
  }
  assert.doesNotMatch(html, /<script\b[^>]*\bsrc\s*=\s*["'](?:https?:)?\/\//i);
  assert.doesNotMatch(css, /@import\s+(?:url\()?\s*["']?(?:https?:)?\/\//i);
  assert.doesNotMatch(css, /url\(\s*["']?(?:https?:)?\/\//i);
});

test('search and scanner controls expose descriptive accessible names', () => {
  const htmlPath = path.join(appRoot, 'assets', 'index.html');
  const html = fs.readFileSync(htmlPath, 'utf8');
  const attribute = (source, name) => {
    const match = source.match(new RegExp(`\\b${name}\\s*=\\s*(["'])(.*?)\\1`, 'i'));
    return match ? match[2] : '';
  };

  const searchInputMatch = html.match(/<input\b(?=[^>]*\bid\s*=\s*(["'])search-input\1)[^>]*>/i);
  assert.ok(searchInputMatch, '#search-input must exist');
  const explicitSearchName = attribute(searchInputMatch[0], 'aria-label');
  const labels = [...html.matchAll(/<label\b([^>]*)>([\s\S]*?)<\/label\s*>/gi)];
  const associatedLabel = labels.find(([, attrs, body]) =>
    attribute(attrs, 'for') === 'search-input' || /<input\b(?=[^>]*\bid\s*=\s*(["'])search-input\1)/i.test(body));
  const labelText = associatedLabel
    ? associatedLabel[2]
      .replace(/<([a-z][\w-]*)\b[^>]*\baria-hidden\s*=\s*(["'])true\2[^>]*>[\s\S]*?<\/\1\s*>/gi, ' ')
      .replace(/<kbd\b[^>]*>[\s\S]*?<\/kbd\s*>/gi, ' ')
      .replace(/<[^>]*>/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
    : '';
  const searchName = explicitSearchName || labelText;
  assert.match(searchName, /recherch|biblioth|m[eé]dia/i, 'search must have a descriptive accessible name');
  assert.doesNotMatch(searchName, /^\/$/, 'the / keyboard shortcut must not be the search name');
  assert.match(associatedLabel?.[2] || html, /<kbd\b[^>]*>\s*\/\s*<\/kbd\s*>/i, 'the visible / shortcut hint must remain');

  const scanButton = html.match(/<button\b(?=[^>]*\bid\s*=\s*(["'])scan-button\1)[^>]*>[\s\S]*?<\/button\s*>/i);
  assert.ok(scanButton, '#scan-button must exist');
  const scanName = attribute(scanButton[0].slice(0, scanButton[0].indexOf('>') + 1), 'aria-label');
  const visibleScanLabel = scanButton[0].replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ');
  assert.match(visibleScanLabel, /Scanner/i, 'the visible scan label must remain');
  assert.match(scanName, /Scanner/i, 'the accessible scan name must include the visible label');
});

test('hero theme colors stay readable over white banner art', () => {
  const cssPath = path.join(appRoot, 'assets', 'css', 'app.css');
  const css = fs.readFileSync(cssPath, 'utf8');
  const extractRule = (selector) => {
    const escaped = selector.replaceAll('.', '\\.');
    const match = css.match(new RegExp('(?:^|\\n)\\s*' + escaped + '\\s*\\{([^}]*)\\}'));
    assert.ok(match, 'missing CSS rule for ' + selector);
    return match[1];
  };
  const heroRule = extractRule('.hero');
  const token = (name) => {
    const match = heroRule.match(new RegExp('--hero-' + name + '\\s*:\\s*([^;]+);'));
    assert.ok(match, 'missing --hero-' + name + ' token');
    return match[1].trim();
  };
  const surfaceRule = extractRule('.hero-content');
  const countRule = extractRule('.hero-count');
  assert.match(surfaceRule, /background:\s*var\(--hero-contrast-surface\)/);
  assert.match(countRule, /background:\s*var\(--hero-contrast-surface\)/);

  const rgba = token('contrast-surface').match(/^rgba\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*,\s*([0-9.]+)\s*\)$/i);
  assert.ok(rgba, '--hero-contrast-surface must be an opaque-color overlay');
  const overlay = rgba.slice(1, 4).map(Number);
  const alpha = Number(rgba[4]);
  assert.ok(overlay.every((channel) => channel >= 0 && channel <= 255), 'surface RGB channels must be valid');
  assert.ok(alpha > 0 && alpha <= 1, 'surface alpha must be between zero and one');

  const white = [255, 255, 255];
  const background = overlay.map((channel, index) => Math.round(channel * alpha + white[index] * (1 - alpha)));
  const parseHex = (value, name) => {
    const match = value.match(/^#([0-9a-f]{6})$/i);
    assert.ok(match, '--hero-' + name + ' must be a six-digit hex color');
    return [0, 2, 4].map((offset) => Number.parseInt(match[1].slice(offset, offset + 2), 16));
  };
  const luminance = (rgb) => {
    const linear = rgb.map((channel) => {
      const value = channel / 255;
      return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
    });
    return linear[0] * 0.2126 + linear[1] * 0.7152 + linear[2] * 0.0722;
  };
  const ratio = (foreground) => {
    const values = [luminance(foreground), luminance(background)].sort((a, b) => b - a);
    return (values[0] + 0.05) / (values[1] + 0.05);
  };
  const assertRatio = (name, threshold) => {
    const actual = ratio(parseHex(token(name), name));
    assert.ok(actual >= threshold, '--hero-' + name + ' contrast ' + actual.toFixed(2) + ':1 is below ' + threshold + ':1 on white art');
    return actual;
  };

  const titleRule = extractRule('.hero h2');
  const metaRule = extractRule('.hero-meta');
  const bodyRule = extractRule('.hero-overview');
  const eyebrowRule = extractRule('.hero .eyebrow');
  const countNumberRule = extractRule('.hero-count span');
  assert.match(titleRule, /color:\s*var\(--hero-title-color\)/);
  assert.match(metaRule, /color:\s*var\(--hero-meta-color\)/);
  assert.match(bodyRule, /color:\s*var\(--hero-body-color\)/);
  assert.match(eyebrowRule, /color:\s*var\(--hero-eyebrow-color\)/);
  assert.match(countRule, /color:\s*var\(--hero-title-color\)/);
  assert.match(countNumberRule, /color:\s*var\(--hero-title-color\)/);
  assertRatio('title-color', 3);
  assertRatio('meta-color', 4.5);
  assertRatio('body-color', 4.5);
  assertRatio('eyebrow-color', 4.5);
});

test('browser code does not use dynamic evaluation or external script origins', () => {
  const jsRoot = path.join(appRoot, 'assets', 'js');
  assert.ok(fs.existsSync(jsRoot), 'assets/js must exist');
  const jsFiles = fs.readdirSync(jsRoot).filter((name) => name.endsWith('.js'));
  assert.ok(jsFiles.length > 0, 'expected local JavaScript modules');
  for (const name of jsFiles) {
    const source = fs.readFileSync(path.join(jsRoot, name), 'utf8');
    assert.doesNotMatch(source, /\beval\s*\(|\bnew\s+Function\s*\(/, `${name} uses dynamic evaluation`);
    assert.doesNotMatch(source, /(?:fetch|XMLHttpRequest|WebSocket)\s*\(\s*["']https?:\/\//i, `${name} references an external URL`);
  }
});

function loadBrowserScript(relativePath, fetchImpl) {
  const window = { fetch: fetchImpl };
  const context = {
    window,
    fetch: fetchImpl,
    URL,
    URLSearchParams,
    encodeURIComponent,
    decodeURIComponent,
    console,
  };
  vm.createContext(context);
  vm.runInContext(fs.readFileSync(path.join(appRoot, relativePath), 'utf8'), context, {
    filename: relativePath,
  });
  return window;
}

function jsonResponse(payload, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => payload,
    text: async () => JSON.stringify(payload),
  };
}

test('client requests and validates a persistent grant through the documented folder picker', async () => {
  const calls = [];
  const window = loadBrowserScript('assets/js/peergos-client.js', async (url, options = {}) => {
    calls.push({ url: String(url), options });
    return jsonResponse([{ grantId: 'grant-1', path: '/Media', persist: true, write: false, granted: 1, stale: false }]);
  });

  const grant = await window.PeergosClient.requestGrant({ persist: true });
  assert.equal(grant.grantId, 'grant-1');
  assert.equal(grant.persist, true);
  assert.equal(calls.length, 1);
  assert.match(calls[0].url, /\/peergos-api\/v0\/folders\/?\?persist=true$/);
  assert.equal(calls[0].options.method || 'GET', 'GET');
});

test('client handles picker cancellation and does not accept malformed grants', async (t) => {
  await t.test('cancellation returns no grant', async () => {
    const window = loadBrowserScript('assets/js/peergos-client.js', async () => jsonResponse([]));
    assert.equal(await window.PeergosClient.requestGrant({ persist: true }), null);
  });
  await t.test('an item without a valid grant id is ignored', async () => {
    const window = loadBrowserScript('assets/js/peergos-client.js', async () => jsonResponse([{ path: '/Media' }]));
    await assert.rejects(window.PeergosClient.requestGrant({ persist: true }));
  });
  await t.test('a response with the wrong top-level shape is rejected', async () => {
    const window = loadBrowserScript('assets/js/peergos-client.js', async () => jsonResponse({ grantId: 'grant-1' }));
    await assert.rejects(window.PeergosClient.requestGrant({ persist: true }));
  });
  await t.test('grant selection requires an explicit persistent request and persistent response', async () => {
    const response = [{ grantId: 'grant-1', path: '/Media', persist: false, write: false, granted: 1, stale: false }];
    const window = loadBrowserScript('assets/js/peergos-client.js', async () => jsonResponse(response));
    await assert.rejects(window.PeergosClient.requestGrant());
    await assert.rejects(window.PeergosClient.requestGrant({ persist: false }));
    await assert.rejects(window.PeergosClient.requestGrant({ persist: true }));

    const missingPersist = loadBrowserScript('assets/js/peergos-client.js', async () => jsonResponse([
      { grantId: 'grant-1', path: '/Media', write: false, granted: 1, stale: false },
    ]));
    await assert.rejects(missingPersist.PeergosClient.requestGrant({ persist: true }));

    const stale = loadBrowserScript('assets/js/peergos-client.js', async () => jsonResponse([
      { grantId: 'grant-1', path: '/Media', persist: true, write: false, granted: 1, stale: true },
    ]));
    await assert.rejects(stale.PeergosClient.requestGrant({ persist: true }));
    const staleWithoutPath = loadBrowserScript('assets/js/peergos-client.js', async () => jsonResponse([
      { grantId: 'grant-1', persist: true, write: false, granted: 1, stale: true },
    ]));
    const staleGrants = await staleWithoutPath.PeergosClient.listGrants();
    assert.equal(staleGrants.length, 1);
    assert.equal(staleGrants[0].stale, true);
    assert.equal(staleGrants[0].path, '');
    await assert.rejects(staleWithoutPath.PeergosClient.requestGrant({ persist: true }));

    for (const malformed of [
      { grantId: 'grant-1', persist: true, stale: false, granted: 1 },
      { grantId: 'grant-1', persist: true, write: false, stale: false },
      { grantId: 'grant-1', persist: true, write: false, granted: 1, stale: false },
    ]) {
      const invalid = loadBrowserScript('assets/js/peergos-client.js', async () => jsonResponse([malformed]));
      await assert.rejects(invalid.PeergosClient.requestGrant({ persist: true }));
    }

    const persistent = loadBrowserScript('assets/js/peergos-client.js', async () => jsonResponse([
      { grantId: 'grant-1', path: '/Media', persist: true, write: false, granted: 1, stale: false },
    ]));
    assert.equal((await persistent.PeergosClient.requestGrant({ persist: true })).persist, true);
  });
});

test('client constructs file URLs only from a grant id and a safe relative path', async () => {
  const window = loadBrowserScript('assets/js/peergos-client.js', async () => jsonResponse({ files: [], subFolders: [] }));
  const url = window.PeergosClient.fileUrl('grant-1', 'Films/A Film/video.mp4');
  assert.equal(url, '/peergos-api/v0/folder/grant-1/Films/A%20Film/video.mp4');
  assert.throws(() => window.PeergosClient.fileUrl('grant-1', '../secret.txt'));
  assert.throws(() => window.PeergosClient.fileUrl('grant-1', '/absolute/file.mp4'));
  for (const grantId of ['.', '..', 'grant/../other', 'grant\\..\\other', 'grant\nother']) {
    assert.throws(() => window.PeergosClient.fileUrl(grantId, 'Films/video.mp4'), undefined, `unsafe grant id: ${JSON.stringify(grantId)}`);
  }
});

test('scanner recurses only through approved grants and returns normalized media', async () => {
  const responses = new Map([
    ['/peergos-api/v0/folder/grant-1/', { files: [], subFolders: ['Films'] }],
    ['/peergos-api/v0/folder/grant-1/Films', { files: ['Example (2020).mp4', 'metadata.json', 'sub_fr.vtt'], subFolders: [] }],
    ['/peergos-api/v0/folder/grant-1/Films/metadata.json', { type: 'movie', title: 'Example', year: 2020, subtitles: [{ lang: 'fr', file: 'sub_fr.vtt' }] }],
  ]);
  const window = loadBrowserScript('assets/js/peergos-client.js', async (url) => {
    const value = responses.get(decodeURIComponent(String(url)));
    if (!value) return jsonResponse({}, 404);
    return jsonResponse(value);
  });
  vm.runInContext(fs.readFileSync(path.join(appRoot, 'assets/js/scanner.js'), 'utf8'), vm.createContext({ window, console, URL, URLSearchParams, encodeURIComponent, decodeURIComponent }));

  const client = window.PeergosClient;
  const records = await window.MediaScanner.scan(client, [{ grantId: 'grant-1', stale: false, path: '/Media' }]);
  assert.equal(records.length, 1);
  assert.equal(records[0].title, 'Example');
  assert.equal(records[0].type, 'movie');
  assert.equal(records[0].grantId, 'grant-1');
  assert.equal(records[0].relativePath, 'Films/Example (2020).mp4');
  assert.deepEqual(Array.from(records[0].subtitles, (track) => track.lang), ['fr']);
});

test('scanner bounds untrusted sidecar numbers and accepts only JSON numbers', async () => {
  const responses = new Map([
    ['/peergos-api/v0/folder/grant-1/', { files: [], subFolders: ['Films'] }],
    ['/peergos-api/v0/folder/grant-1/Films', { files: ['Outliers.mp4', 'metadata.json'], subFolders: [] }],
    ['/peergos-api/v0/folder/grant-1/Films/metadata.json', {
      type: 'movie', title: 'Outliers', year: 2301, rating: 10.1, durationMinutes: -1,
    }],
  ]);
  const window = loadBrowserScript('assets/js/peergos-client.js', async (url) => {
    const value = responses.get(decodeURIComponent(String(url)));
    return value ? jsonResponse(value) : jsonResponse({}, 404);
  });
  vm.runInContext(fs.readFileSync(path.join(appRoot, 'assets/js/scanner.js'), 'utf8'), vm.createContext({ window, console, URL, URLSearchParams, encodeURIComponent, decodeURIComponent }));
  const records = await window.MediaScanner.scan(window.PeergosClient, [{ grantId: 'grant-1', stale: false, path: '/Media' }]);
  assert.equal(records.length, 1);
  assert.equal(records[0].year, null);
  assert.equal(records[0].rating, null);
  assert.equal(records[0].durationMinutes, null);

  responses.set('/peergos-api/v0/folder/grant-1/Films/metadata.json', {
    type: 'movie', title: 'Outliers', year: '2024', rating: '8.5', durationMinutes: '90',
  });
  const stringNumbers = await window.MediaScanner.scan(window.PeergosClient, [{ grantId: 'grant-1', stale: false, path: '/Media' }]);
  assert.equal(stringNumbers[0].year, null);
  assert.equal(stringNumbers[0].rating, null);
  assert.equal(stringNumbers[0].durationMinutes, null);
});

test('scanner indexes pipeline movie, series, episode and music sidecars without inventing audiobook/comic views', async () => {
  const root = '/peergos-api/v0/folder/grant-1';
  const responses = new Map([
    [`${root}/`, { files: [], subFolders: ['Media'] }],
    [`${root}/Media`, { files: [], subFolders: ['Films', 'Series', 'Musique', 'Podcasts', 'BD'] }],
    [`${root}/Media/Films`, { files: ['Inception (2010).mp4', 'poster.png', 'backdrop.jpg', 'metadata.json'], subFolders: [] }],
    [`${root}/Media/Films/metadata.json`, {
      schemaVersion: 1, type: 'movie', title: 'Inception', year: 2010,
      videoFile: 'Inception (2010).mp4', posterFile: 'poster.png', backdropFile: 'backdrop.jpg',
    }],
    [`${root}/Media/Series`, { files: ['poster.jpg', 'metadata.json'], subFolders: ['Saison 01'] }],
    [`${root}/Media/Series/metadata.json`, {
      schemaVersion: 1, type: 'series', title: 'Example Series', year: 2024, posterFile: 'poster.jpg',
    }],
    [`${root}/Media/Series/Saison 01`, { files: [], subFolders: ['S01E01 - Pilot'] }],
    [`${root}/Media/Series/Saison 01/S01E01 - Pilot`, { files: ['S01E01 - Pilot.mp4', 'metadata.json'], subFolders: [] }],
    [`${root}/Media/Series/Saison 01/S01E01 - Pilot/metadata.json`, {
      schemaVersion: 1, type: 'episode', title: 'Pilot', seriesTitle: 'Example Series',
      seasonNumber: 1, episodeNumber: 1, videoFile: 'S01E01 - Pilot.mp4',
    }],
    [`${root}/Media/Musique`, { files: ['01 - Track.flac', 'metadata.json'], subFolders: [] }],
    [`${root}/Media/Musique/metadata.json`, {
      schemaVersion: 1, type: 'music', title: 'Track', audioFile: '01 - Track.flac',
    }],
    [`${root}/Media/Podcasts`, { files: ['Book.m4b', 'metadata.json'], subFolders: [] }],
    [`${root}/Media/Podcasts/metadata.json`, {
      schemaVersion: 1, type: 'audiobook', title: 'Book', audioFile: 'Book.m4b',
    }],
    [`${root}/Media/BD`, { files: ['Issue.cbz', 'metadata.json'], subFolders: [] }],
    [`${root}/Media/BD/metadata.json`, {
      schemaVersion: 1, type: 'comic', title: 'Issue', comicFile: 'Issue.cbz',
    }],
  ]);
  const window = loadBrowserScript('assets/js/peergos-client.js', async (url) => {
    const value = responses.get(decodeURIComponent(String(url)));
    if (!value) return jsonResponse({}, 404);
    return jsonResponse(value);
  });
  vm.runInContext(fs.readFileSync(path.join(appRoot, 'assets/js/scanner.js'), 'utf8'), vm.createContext({ window, console, URL, URLSearchParams, encodeURIComponent, decodeURIComponent }));
  const records = await window.MediaScanner.scan(window.PeergosClient, [{ grantId: 'grant-1', stale: false, persist: true, path: '/Media' }]);
  const byType = new Map(records.map((record) => [record.title, record]));
  assert.equal(byType.get('Inception').type, 'movie');
  assert.equal(byType.get('Inception').posterPath, 'Media/Films/poster.png');
  assert.equal(byType.get('Inception').backdropPath, 'Media/Films/backdrop.jpg');
  const series = byType.get('Example Series');
  assert.equal(series.type, 'series');
  assert.equal(series.children.length, 1);
  assert.equal(series.children[0].title, 'Pilot');
  assert.equal(series.children[0].type, 'episode');
  assert.equal(series.children[0].videoFile, 'S01E01 - Pilot.mp4');
  assert.equal(byType.get('Track').type, 'music');
  assert.equal(byType.get('Book').type, 'music', 'audiobook remains a generic audio record in the current catalogue');
  assert.equal(byType.has('Issue'), false, 'CBZ is not indexed as a comic view');
  assert.equal(records.some((record) => record.type === 'audiobook' || record.type === 'comic'), false);
});

test('scanner bounds untrusted sidecar text and subtitle collections', async () => {
  const responses = new Map([
    ['/peergos-api/v0/folder/grant-1/', {
      files: ['Long.mp4', 'metadata.json', `${'S'.repeat(251)}.vtt`, ...Array.from({ length: 31 }, (_, i) => `sub_${i}.vtt`)],
      subFolders: [],
    }],
    ['/peergos-api/v0/folder/grant-1/metadata.json', {
      type: 'movie', title: 'T'.repeat(500), overview: 'O'.repeat(25000),
      genres: ['G'.repeat(150), 'Drama'], cast: ['C'.repeat(300)],
      subtitles: Array.from({ length: 40 }, (_, index) => ({
        file: index === 0 ? `${'S'.repeat(251)}.vtt${'X'.repeat(50)}` : `sub_${index - 1}.vtt`,
        lang: 'fr-CA-LONG-LANGUAGE', label: 'L'.repeat(150),
      })),
    }],
  ]);
  const window = loadBrowserScript('assets/js/peergos-client.js', async (url) => {
    const value = responses.get(decodeURIComponent(String(url)));
    return value ? jsonResponse(value) : jsonResponse({}, 404);
  });
  vm.runInContext(fs.readFileSync(path.join(appRoot, 'assets/js/scanner.js'), 'utf8'), vm.createContext({ window, console, URL, URLSearchParams, encodeURIComponent, decodeURIComponent }));
  const records = await window.MediaScanner.scan(window.PeergosClient, [{ grantId: 'grant-1', stale: false, persist: true, path: '/Media' }]);
  assert.equal(records.length, 1);
  const [record] = records;
  assert.ok(record.title.length <= 300);
  assert.ok(record.overview.length <= 20000);
  assert.ok(record.genres.every((genre) => genre.length <= 100));
  assert.ok(record.cast.every((person) => person.length <= 200));
  assert.ok(record.subtitles.length <= 32);
  const listedVttFiles = new Set(responses.get('/peergos-api/v0/folder/grant-1/').files.filter((file) => file.endsWith('.vtt')));
  assert.ok(record.subtitles.every((subtitle) => {
    assert.equal(typeof subtitle.path, 'string');
    assert.ok(subtitle.path.length <= 255);
    assert.ok(!subtitle.path.startsWith('/') && !subtitle.path.split('/').includes('..'));
    assert.ok(listedVttFiles.has(subtitle.path), 'subtitle path resolves to a VTT in the granted folder');
    return subtitle.label.length <= 100 && subtitle.lang.length <= 8;
  }));
});
