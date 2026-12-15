const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');
const { webcrypto } = require('node:crypto');
const { TextEncoder } = require('node:util');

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
  const creditLinks = [...html.matchAll(/<a\b[^>]*\bhref=["']https:\/\/www\.themoviedb\.org\/?["'][^>]*>/gi)];
  assert.equal(creditLinks.length, 1, 'Only the explicit TMDb attribution link may be external');
  assert.match(creditLinks[0][0], /\brel=["']noopener noreferrer["']/i);
  assert.match(html, /<details\b[^>]*class=["']metadata-credits["'][^>]*>[\s\S]*?<a\b[^>]*href=["']https:\/\/www\.themoviedb\.org\/?["']/i);
  const assetsHtml = html.replace(creditLinks[0][0], '');
  const localRefs = [...assetsHtml.matchAll(/(?:src|href)=["']([^"']+)["']/gi)].map((match) => match[1]);
  const generatedPublicRefs = new Set(['js/media-limits.generated.js']);
  assert.equal(
    localRefs.filter((ref) => generatedPublicRefs.has(ref)).length,
    1,
    'HTML must reference the expected generated public media config exactly once',
  );
  for (const ref of localRefs) {
    assert.doesNotMatch(ref, /^(?:https?:)?\/\//i, `external HTML asset reference: ${ref}`);
    // This allowlisted file is generated from .env during packaging and is ignored by Git.
    // P3 checks that the stable public path is wired into HTML, not that local generation ran.
    if (generatedPublicRefs.has(ref)) continue;
    if (ref.startsWith('/')) {
      assert.ok([
        '/', '/apps/pdf-studio/', '/apps/kanban/', '/apps/clip-studio/',
        '/apps/calendar-view/', '/apps/podcaster/', '/apps/comic-reader/', '/apps/wiki/',
      ].includes(ref), `unknown same-origin app route: ${ref}`);
      continue;
    }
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

test('pagination buttons hidden by the page state are removed from the CSS layout', () => {
  const css = fs.readFileSync(path.join(appRoot, 'assets', 'css', 'app.css'), 'utf8');
  const hiddenButtonRule = css.match(/\.media-pagination\s+\.button\[hidden\]\s*\{([^}]*)\}/i);
  assert.ok(hiddenButtonRule, 'pagination needs a specific hidden-button rule that beats its flex display rule');
  assert.match(hiddenButtonRule[1], /(?:^|;)\s*display\s*:\s*none\s*;?/i);

  const visibleButtonRule = css.match(/(?:^|\})\s*\.button\s*\{([^}]*)\}/i);
  assert.ok(visibleButtonRule, 'base button layout rule must remain present');
  assert.match(visibleButtonRule[1], /(?:^|;)\s*display\s*:\s*inline-flex\s*;?/i);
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

test('light theme controls and status messages meet WCAG contrast from their CSS tokens', (t) => {
  const css = fs.readFileSync(path.join(appRoot, 'assets', 'css', 'app.css'), 'utf8');
  const html = fs.readFileSync(path.join(appRoot, 'assets', 'index.html'), 'utf8');
  const normalize = (value) => value.trim().replace(/\s+/g, ' ');
  const rules = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map(([, selector, declarations]) => ({
    selectors: selector.split(',').map(normalize),
    declarations,
  }));
  const blockFor = (selector) => {
    const matches = rules.filter((candidate) => candidate.selectors.includes(normalize(selector)));
    assert.ok(matches.length, `missing CSS rule for ${selector}`);
    return matches.map((rule) => rule.declarations).join('\n');
  };
  const declaration = (block, property, context) => {
    const match = block.match(new RegExp(`(?:^|;)\\s*${property.replace(/[.*+?^${}()|[\\]\\]/g, '\\$&')}\\s*:\\s*([^;]+)`, 'i'));
    assert.ok(match, `missing ${property} declaration in ${context}`);
    return match[1].trim();
  };

  const darkRoot = blockFor(':root');
  const lightRoot = blockFor(':root[data-theme="light"]');
  const lightTokens = new Map([...lightRoot.matchAll(/(--[\w-]+)\s*:\s*([^;]+);/g)]
    .map(([, name, value]) => [name, value.trim()]));
  const token = (name) => {
    assert.ok(lightTokens.has(name), `missing light theme token ${name}`);
    return lightTokens.get(name);
  };
  const color = (value, context, depth = 0, underlay = null) => {
    assert.ok(depth < 5, `cyclic CSS variable in ${context}`);
    const variable = value.match(/^var\((--[\w-]+)\)$/);
    if (variable) return color(token(variable[1]), context, depth + 1, underlay);
    const rgba = value.match(/^rgba\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*,\s*([\d.]+)\s*\)$/i);
    if (rgba) {
      assert.ok(underlay, `an opaque underlay is required to resolve ${value} for ${context}`);
      const base = color(underlay, `${context} underlay`, depth + 1);
      const alpha = Number(rgba[4]);
      assert.ok(alpha >= 0 && alpha <= 1, `invalid alpha in ${value}`);
      return rgba.slice(1, 4).map((channel, index) => Number(channel) * alpha + base[index] * (1 - alpha));
    }
    const hex = value.match(/^#([\da-f]{3}|[\da-f]{6})$/i);
    assert.ok(hex, `expected a resolvable hex color for ${context}, received ${value}`);
    const digits = hex[1].length === 3 ? [...hex[1]].map((digit) => digit + digit).join('') : hex[1];
    return [0, 2, 4].map((offset) => Number.parseInt(digits.slice(offset, offset + 2), 16));
  };
  const luminance = (rgb) => rgb.map((channel) => {
    const normalized = channel / 255;
    return normalized <= 0.04045 ? normalized / 12.92 : ((normalized + 0.055) / 1.055) ** 2.4;
  }).reduce((sum, channel, index) => sum + channel * [0.2126, 0.7152, 0.0722][index], 0);
  const contrast = (foreground, background) => {
    const values = [luminance(foreground), luminance(background)].sort((a, b) => b - a);
    return (values[0] + 0.05) / (values[1] + 0.05);
  };
  const assertContrast = (label, foreground, background, minimum, backgroundUnderlay = null) => {
    const ratio = contrast(
      color(foreground, `${label} foreground`),
      color(background, `${label} background`, 0, backgroundUnderlay),
    );
    t.diagnostic(`${label}: ${ratio.toFixed(2)}:1 (minimum ${minimum}:1)`);
    assert.ok(ratio >= minimum, `${label} contrast ${ratio.toFixed(2)}:1 is below ${minimum}:1`);
    return ratio;
  };
  const styled = (selector, property) => declaration(
    blockFor(`:root[data-theme="light"] ${selector}`), property, selector,
  );
  const background = token('--bg');
  const topbar = styled('.topbar', 'background');
  const white = token('--control-surface');
  const hover = token('--control-hover');

  // The actual Scanner control uses .button-quiet; ensure its visible class is covered.
  const scanner = html.match(/<button\b(?=[^>]*\bid\s*=\s*(["'])scan-button\1)[^>]*>/i);
  assert.ok(scanner, 'the Scanner button must exist');
  assert.match(scanner[0], /\bclass\s*=\s*(["'])[^"']*\bbutton-quiet\b[^"']*\1/i);
  const quietColor = styled('.button-quiet', 'color');
  const quietBorder = styled('.button-quiet', 'border-color');
  const quietBackground = styled('.button-quiet', 'background');
  const quietHoverBackground = styled('.button-quiet:hover', 'background');
  assert.equal(quietBorder, 'var(--control-border)');
  assert.equal(quietBackground, 'var(--control-surface)');
  assert.equal(quietHoverBackground, 'var(--control-hover)');
  assertContrast('Scanner button label', quietColor, white, 4.5);
  assertContrast('Scanner button border', quietBorder, white, 3);
  assertContrast('Scanner button border on hover', quietBorder, hover, 3);

  const nav = styled('.nav-link:not(:hover):not(.is-active)', 'color');
  assert.equal(nav, 'var(--text-secondary)');
  assertContrast('Inactive navigation', nav, topbar, 4.5, background);
  const activeUnderline = styled('.nav-link.is-active::after', 'background');
  assert.equal(activeUnderline, 'var(--accent)');
  assertContrast('Active navigation underline', activeUnderline, topbar, 3, background);

  const action = styled('.text-button', 'color');
  const actionHover = styled('.text-button:hover', 'color');
  assert.equal(action, 'var(--text-secondary)');
  assert.equal(actionHover, 'var(--accent-text)');
  assertContrast('Action link', action, background, 4.5);
  assertContrast('Action link hover', actionHover, background, 4.5);

  const secondary = token('--text-secondary');
  const muted = token('--text-muted');
  assert.equal(styled('.content-section .eyebrow', 'color'), 'var(--text-muted)');
  assert.equal(styled('.empty-copy', 'color'), 'var(--text-muted)');
  assert.equal(styled('.muted-copy', 'color'), 'var(--text-muted)');
  assertContrast('Secondary text', secondary, background, 4.5);
  assertContrast('Empty copy', muted, background, 4.5);
  assertContrast('Muted copy', muted, background, 4.5);
  assertContrast('Eyebrow', muted, background, 4.5);

  const searchLabel = styled('.search-box input::placeholder', 'color');
  const shortcut = styled('.search-box kbd', 'color');
  const shortcutBorder = styled('.search-box kbd', 'border-color');
  const shortcutSurface = styled('.search-box kbd', 'background');
  assert.equal(searchLabel, 'var(--text-secondary)');
  assert.equal(shortcut, 'var(--text-secondary)');
  assert.equal(shortcutBorder, 'var(--control-border)');
  assertContrast('Search placeholder', searchLabel, white, 4.5);
  assertContrast('Search shortcut', shortcut, shortcutSurface, 4.5);
  assertContrast('Search shortcut border', shortcutBorder, shortcutSurface, 3);

  for (const [kind, foregroundToken, backgroundToken, borderToken] of [
    ['info', '--status-confirmation-text', '--status-confirmation-background', '--status-confirmation-border'],
    ['success', '--status-confirmation-text', '--status-confirmation-background', '--status-confirmation-border'],
    ['loading', '--status-loading-text', '--status-loading-background', '--status-loading-border'],
    ['error', '--status-error-text', '--status-error-background', '--status-error-border'],
  ]) {
    const selector = kind === 'info'
      ? '.status-banner[data-kind="info"]'
      : `.status-banner[data-kind="${kind}"]`;
    const rule = blockFor(`:root[data-theme="light"] ${selector}`);
    const foreground = declaration(rule, 'color', `${kind} status`);
    const surface = declaration(rule, 'background', `${kind} status`);
    const border = declaration(rule, 'border-color', `${kind} status`);
    assert.equal(foreground, `var(${foregroundToken})`, `${kind} status must use its text token`);
    assert.equal(surface, `var(${backgroundToken})`, `${kind} status must use its background token`);
    assert.equal(border, `var(${borderToken})`, `${kind} status must use its border token`);
    assertContrast(`${kind} status text`, foreground, surface, 4.5);
    assertContrast(`${kind} status border`, border, surface, 3);
  }

  const avatarBorder = styled('.avatar-button', 'border-color');
  assert.equal(avatarBorder, 'var(--accent-text)');
  assertContrast('Avatar icon control boundary', avatarBorder, token('--control-accent-soft'), 3);
  const controlBorders = [
    ['search box', '.search-box', white, 'var(--control-border)'],
    ['quiet button', '.button-quiet', white, 'var(--control-border)'],
    ['glass button', '.button-glass', white, 'var(--control-border)'],
    ['filter group', '.filter-pills', white, 'var(--control-border)'],
    ['episode control', '.episode-button', white, 'var(--control-border)'],
    ['media tag', '.tag', white, 'var(--control-border)'],
  ];
  for (const [label, selector, surface, expectedBorder] of controlBorders) {
    const border = styled(selector, 'border-color');
    assert.equal(border, expectedBorder, `${label} must use the expected visible border token`);
    assertContrast(`${label} boundary`, border, surface, 3);
  }
  const accent = token('--accent');
  assertContrast('Primary control fill', accent, background, 3);
  assertContrast('Primary control fill on hover', token('--accent-text'), background, 3);

  // Light-only tokens and rules must not leak into the default dark theme.
  for (const [name, value] of [
    ['--bg', '#090b10'], ['--text', '#f5f6fa'], ['--muted', '#9da3b2'], ['--accent', '#c1f56b'],
  ]) {
    assert.equal(declaration(darkRoot, name, 'dark :root'), value, `${name} dark theme value changed`);
  }
  for (const name of [
    '--text-secondary', '--text-muted', '--control-border', '--control-surface', '--control-hover',
    '--control-accent-soft', '--status-confirmation-text', '--status-confirmation-background',
    '--status-confirmation-border', '--status-loading-text', '--status-loading-background',
    '--status-loading-border', '--status-error-text', '--status-error-background', '--status-error-border',
  ]) {
    assert.ok(!darkRoot.includes(name), `${name} must remain scoped to the light theme`);
  }
  for (const rule of rules.filter(({ declarations }) => /var\(--(?:text-secondary|text-muted|control-|status-)/.test(declarations))) {
    assert.ok(rule.selectors.every((selector) => selector.startsWith(':root[data-theme="light"]')),
      `light palette rule escaped its theme scope: ${rule.selectors.join(', ')}`);
  }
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

function loadBrowserScript(relativePath, fetchImpl, globals = {}) {
  const window = { fetch: fetchImpl, TextDecoder, TextEncoder };
  const context = {
    window,
    fetch: fetchImpl,
    TextDecoder,
    TextEncoder,
    URL,
    URLSearchParams,
    encodeURIComponent,
    decodeURIComponent,
    console,
  };
  Object.assign(context, globals);
  vm.createContext(context);
  vm.runInContext(fs.readFileSync(path.join(appRoot, relativePath), 'utf8'), context, {
    filename: relativePath,
  });
  return window;
}

function jsonResponse(payload, status = 200) {
  const json = JSON.stringify(payload);
  const bytes = new TextEncoder().encode(json);
  const response = streamedJsonResponse(bytes, { contentLength: bytes.byteLength });
  response.ok = status >= 200 && status < 300;
  response.status = status;
  response.json = async () => payload;
  response.text = async () => json;
  return response;
}

function streamedJsonResponse(bytes, {
  contentLength = bytes.byteLength,
  chunkBytes = 16384,
  includeBody = true,
  onRead = () => {},
  onCancel = () => {},
} = {}) {
  let offset = 0;
  const reader = {
    async read() {
      onRead();
      if (offset >= bytes.byteLength) return { done: true, value: undefined };
      const end = Math.min(bytes.byteLength, offset + chunkBytes);
      const value = bytes.subarray(offset, end);
      offset = end;
      return { done: false, value };
    },
    async cancel(reason) { onCancel(reason); },
  };
  const headers = {
    get(name) {
      return name.toLowerCase() === 'content-length' && contentLength !== null
        ? String(contentLength)
        : null;
    },
  };
  return {
    ok: true,
    status: 200,
    headers,
    body: includeBody ? { getReader() { return reader; }, async cancel(reason) { onCancel(reason); } } : null,
    async json() { throw new Error('bounded private data must not call Response.json()'); },
    async text() { throw new Error('bounded private data must not fall back to Response.text()'); },
    reader,
  };
}

function exactLengthPrivateData(name, byteLength) {
  const prefix = name === 'catalog.json' ? '{"items":[],"padding":"' : '{"items":{},"padding":"';
  const suffix = '"}';
  const paddingBytes = byteLength - new TextEncoder().encode(prefix + suffix).byteLength;
  assert.ok(paddingBytes >= 0, 'requested private-data fixture must fit its JSON wrapper');
  const json = prefix + 'x'.repeat(paddingBytes) + suffix;
  assert.equal(new TextEncoder().encode(json).byteLength, byteLength);
  return new TextEncoder().encode(json);
}

function exactLengthDirectoryListing(byteLength) {
  const prefix = '{"files":[],"subFolders":[],"padding":"';
  const suffix = '"}';
  const paddingBytes = byteLength - new TextEncoder().encode(prefix + suffix).byteLength;
  assert.ok(paddingBytes >= 0, 'requested directory-listing fixture must fit its JSON wrapper');
  const json = prefix + 'x'.repeat(paddingBytes) + suffix;
  const bytes = new TextEncoder().encode(json);
  assert.equal(bytes.byteLength, byteLength);
  return bytes;
}

function exactLengthMetadata(byteLength, title = 'Metadata') {
  const prefix = JSON.stringify({ type: 'movie', title }).slice(0, -1) + ',"padding":"';
  const suffix = '"}';
  const paddingBytes = byteLength - new TextEncoder().encode(prefix + suffix).byteLength;
  assert.ok(paddingBytes >= 0, 'requested metadata fixture must fit its JSON wrapper');
  const json = prefix + 'x'.repeat(paddingBytes) + suffix;
  const bytes = new TextEncoder().encode(json);
  assert.equal(bytes.byteLength, byteLength);
  return { json, bytes };
}

function maximumSchemaMusicMetadata() {
  const firstAudioFile = `🎼${'🎼'.repeat(239)}-0000.mp3`;
  return {
    schemaVersion: 1,
    type: 'music',
    title: 'T'.repeat(300),
    artist: 'A'.repeat(300),
    album: 'B'.repeat(300),
    audioFile: firstAudioFile,
    overview: 'é'.repeat(20000),
    genres: Array.from({ length: 30 }, (_, index) => `G${String(index).padStart(98, 'x')}`),
    cast: Array.from({ length: 50 }, (_, index) => `C${String(index).padStart(198, 'x')}`),
    tracks: Array.from({ length: 1000 }, (_, index) => ({
      audioFile: `🎼${'🎼'.repeat(239)}-${String(index).padStart(4, '0')}.mp3`,
      title: '🎬'.repeat(300),
      trackNumber: index + 1,
      discNumber: 999,
    })),
    subtitles: Array.from({ length: 32 }, (_, index) => ({
      file: `${'🎞'.repeat(240)}-${String(index).padStart(3, '0')}.vtt`,
      lang: 'fr-CA',
      label: 'S'.repeat(100),
    })),
  };
}

function exactLengthGrantList(byteLength) {
  const prefix = '[{"grantId":"stale-grant","path":"","write":false,"persist":false,"granted":1,"stale":true,"padding":"';
  const suffix = '"}]';
  const paddingBytes = byteLength - new TextEncoder().encode(prefix + suffix).byteLength;
  assert.ok(paddingBytes >= 0, 'requested grants fixture must fit its JSON wrapper');
  const json = prefix + 'x'.repeat(paddingBytes) + suffix;
  const bytes = new TextEncoder().encode(json);
  assert.equal(bytes.byteLength, byteLength);
  return bytes;
}

function syntheticMediaCatalog(count) {
  return {
    items: Array.from({ length: count }, (_, index) => {
      const title = 'Film ' + String(index + 1).padStart(5, '0');
      const folderPath = 'Films/' + title;
      const mediaPath = folderPath + '/' + title + '.mkv';
      return {
        id: 'synthetic-grant:' + mediaPath,
        title,
        type: 'movie',
        year: null,
        seasonNumber: null,
        episodeNumber: null,
        overview: '',
        genres: [],
        rating: null,
        durationMinutes: null,
        cast: [],
        grantId: 'synthetic-grant',
        relativePath: mediaPath,
        folderPath,
        mediaPath,
        posterPath: '',
        backdropPath: '',
        videoFile: title + '.mkv',
        subtitles: [],
        children: [],
      };
    }),
  };
}

function loadMediaScanner(fetchImpl, testLimits = {}) {
  const window = loadBrowserScript('assets/js/peergos-client.js', fetchImpl);
  const context = {
    window,
    URL,
    URLSearchParams,
    encodeURIComponent,
    decodeURIComponent,
    console,
  };
  vm.createContext(context);
  let scannerSource = fs.readFileSync(path.join(appRoot, 'assets/js/scanner.js'), 'utf8');
  for (const [name, value] of Object.entries(testLimits)) {
    assert.ok(['MAX_DEPTH', 'MAX_DIRECTORIES', 'MAX_ITEMS', 'MAX_METADATA_SCAN_BYTES'].includes(name), `unsupported test-only scanner limit: ${name}`);
    assert.ok(Number.isInteger(value) && value >= 0, `invalid test-only scanner limit: ${name}`);
    const declaration = name === 'MAX_METADATA_SCAN_BYTES'
      ? new RegExp(`const ${name} = \\d+(?:\\s*\\*\\s*MIB)?;`, 'g')
      : new RegExp(`const ${name} = \\d+;`, 'g');
    assert.equal([...scannerSource.matchAll(declaration)].length, 1, `${name} must have exactly one scanner declaration`);
    // Test smaller ceilings through the same production branches without allocating thousands of records.
    scannerSource = scannerSource.replace(declaration, `const ${name} = ${value};`);
  }
  vm.runInContext(scannerSource, context, {
    filename: 'assets/js/scanner.js',
  });
  return { window, scanner: window.MediaScanner };
}

function loadMediaUploadQueue(limits = {}, navigator = undefined, document = undefined) {
  const window = { PEERGOS_MEDIA_LIMITS: limits };
  if (navigator !== undefined) window.navigator = navigator;
  if (document !== undefined) window.document = document;
  const context = {
    window,
    console,
    Date,
    setTimeout: (callback, delay) => ({ callback, delay }),
    clearTimeout: () => {},
  };
  vm.createContext(context);
  vm.runInContext(fs.readFileSync(path.join(appRoot, 'assets/js/upload-queue.js'), 'utf8'), context, {
    filename: 'assets/js/upload-queue.js',
  });
  return window.MediaUploadQueue;
}

function syntheticVideoFile(size, name = 'synthetic.mkv') {
  return {
    name,
    type: 'video/x-matroska',
    size,
    webkitRelativePath: 'selected/' + name,
    slice(start, end) {
      return { start, end, size: end - start };
    },
  };
}

function makeSyntheticUploadQueue({
  limits = {},
  options = {},
  fetchHandler,
  navigator = { deviceMemory: 8, hardwareConcurrency: 8 },
  document = undefined,
} = {}) {
  const uploadCalls = [];
  const remoteChecks = [];
  const mediaQueue = loadMediaUploadQueue(limits, navigator, document);
  const queueOptions = { ...options };
  const explicitFetchHandler = queueOptions.fetchImpl;
  delete queueOptions.fetchImpl;
  const queue = mediaQueue.createQueue({
    client: {
      listUploadFolder: async () => ({ files: [], subFolders: [] }),
      uploadFileUrl: () => '/synthetic-upload',
    },
    checkRemote: async (_grant, relativePath) => {
      remoteChecks.push(relativePath);
      return false;
    },
    locks: {
      request: (_name, _lockOptions, callback) => Promise.resolve().then(() => callback({ name: 'synthetic-lock' })),
    },
    fetchImpl: async (url, request) => {
      uploadCalls.push(request);
      const handler = fetchHandler || explicitFetchHandler;
      return handler ? handler(url, request, uploadCalls.length) : { ok: true, status: 201 };
    },
    ...queueOptions,
  });
  return { queue, uploadCalls, remoteChecks };
}

const syntheticWritableGrant = {
  grantId: 'synthetic-grant',
  write: true,
  stale: false,
  persist: true,
  granted: 1,
};

test('device hints set a conservative advisory upload-duty ceiling', () => {
  const mediaQueue = loadMediaUploadQueue();
  const ceiling = mediaQueue.deviceDutyCycleCeiling;

  assert.equal(ceiling(8, 8), 30, 'capable device hints stay within the global ceiling');
  assert.equal(ceiling(1, 8), 5, 'very low memory hint starts at a low duty cycle');
  assert.equal(ceiling(2, 8), 10, 'low memory hint limits duty');
  assert.equal(ceiling(4, 8), 20, 'moderate memory hint limits duty');
  assert.equal(ceiling(8, 2), 10, 'low core count limits duty');
  assert.equal(ceiling(8, 4), 20, 'moderate core count limits duty');
  assert.equal(ceiling(8, 8), 30, 'higher core count does not exceed the hard cap');
  assert.equal(ceiling(undefined, 8), 15, 'a missing memory hint uses a conservative ceiling');
  assert.equal(ceiling(8, undefined), 15, 'a missing core hint uses a conservative ceiling');
  assert.equal(ceiling(undefined, undefined), 10, 'unknown devices use the lowest default ceiling');
  assert.equal(ceiling(8, 8, 7), 7, 'a configured lower cap wins');
  assert.equal(ceiling(8, 8, 90), 30, 'a requested cap cannot exceed the global maximum');
  assert.equal(ceiling(8, 8, 0), 30, 'invalid requested caps fall back to the safe global default');
  assert.equal(ceiling(NaN, Infinity), 10, 'invalid device hints are treated as unknown');
});

test('upload chunk ceilings adapt to advisory device hints and configured caps without user-agent sniffing', () => {
  const mediaQueue = loadMediaUploadQueue();
  const chunkSize = mediaQueue.deviceUploadChunkSize;
  const KiB = 1024;
  const MiB = 1024 * KiB;

  assert.equal(chunkSize(1, 2), 256 * KiB, 'a weak phone hint uses a 256 KiB chunk');
  assert.equal(chunkSize(2, 2), 256 * KiB, 'a two-GiB/two-core hint remains conservative');
  assert.equal(chunkSize(4, 4), 512 * KiB, 'a moderate device hint uses a 512 KiB chunk');
  assert.equal(chunkSize(8, 8), MiB, 'a capable desktop hint stays within the 1 MiB absolute cap');
  assert.equal(chunkSize(8, 8, 384 * KiB), 384 * KiB, 'a lower configured cap wins');
  assert.equal(chunkSize(8, 8, 4 * MiB), MiB, 'a configured cap cannot exceed the absolute maximum');
  assert.equal(chunkSize(undefined, undefined), 256 * KiB, 'unknown devices use the conservative fallback');

  const unknownTvA = makeSyntheticUploadQueue({ navigator: { userAgent: 'TV model A' } });
  const unknownTvB = makeSyntheticUploadQueue({ navigator: { userAgent: 'TV model B' } });
  assert.equal(unknownTvA.queue.getState().chunkSizeCeiling, 256 * KiB);
  assert.equal(unknownTvB.queue.getState().chunkSizeCeiling, 256 * KiB,
    'user-agent text is not used to infer a more capable device class');

  const configuredCap = makeSyntheticUploadQueue({
    limits: { uploadChunkBytes: 384 * KiB },
    navigator: { deviceMemory: 8, hardwareConcurrency: 8 },
  });
  assert.equal(configuredCap.queue.getState().chunkSizeCeiling, 384 * KiB,
    'the queue respects the configured cap even with strong device hints');
});

test('configured upload duty ceiling defaults to 30% and clamps higher values for a capable synthetic device', () => {
  const defaultQueue = makeSyntheticUploadQueue();
  const oversizedConfigQueue = makeSyntheticUploadQueue({
    limits: { uploadDutyCyclePercent: 75 },
  });
  const oversizedSettingQueue = makeSyntheticUploadQueue({
    options: { uploadDutyCyclePercent: 75 },
  });

  assert.equal(defaultQueue.queue.getState().uploadDutyCyclePercent, 30);
  assert.equal(defaultQueue.queue.getState().effectiveUploadDutyCyclePercent, 30);
  assert.equal(oversizedConfigQueue.queue.getState().uploadDutyCyclePercent, 30);
  assert.equal(oversizedConfigQueue.queue.getState().effectiveUploadDutyCyclePercent, 30);
  assert.equal(oversizedSettingQueue.queue.getState().uploadDutyCyclePercent, 30);
  assert.equal(oversizedSettingQueue.queue.getState().effectiveUploadDutyCyclePercent, 30);
});

test('upload chunks stay sequential and clamp configured chunk size to one MiB', async () => {
  let activeRequests = 0;
  let maximumActiveRequests = 0;
  const { queue, uploadCalls } = makeSyntheticUploadQueue({
    limits: { uploadChunkBytes: 64 * 1024 * 1024, uploadDutyCyclePercent: 30 },
    options: {
      sleep: async () => {},
    },
    fetchHandler: async () => {
      activeRequests += 1;
      maximumActiveRequests = Math.max(maximumActiveRequests, activeRequests);
      await Promise.resolve();
      activeRequests -= 1;
      return { ok: true, status: 201 };
    },
  });

  queue.enqueue([syntheticVideoFile(3 * 1024 * 1024 + 1)]);
  assert.equal(queue.getState().chunkSize, 1024 * 1024);
  await queue.start(syntheticWritableGrant);

  assert.equal(maximumActiveRequests, 1, 'only one network request may be active');
  assert.deepEqual(uploadCalls.map((call) => [call.method, call.body.start, call.body.end, call.body.size]), [
    ['PUT', 0, 1024 * 1024, 1024 * 1024],
    ['PATCH', 1024 * 1024, 2 * 1024 * 1024, 1024 * 1024],
    ['PATCH', 2 * 1024 * 1024, 3 * 1024 * 1024, 1024 * 1024],
    ['PATCH', 3 * 1024 * 1024, 3 * 1024 * 1024 + 1, 1],
  ]);
  assert.equal(queue.getItems()[0].status, 'done');
  assert.equal(queue.getItems()[0].progress, 1);
});

test('pause during duty wait preserves confirmed progress and resume continues at that offset', async () => {
  let monotonicNow = 0;
  let queue;
  let requestedPause = false;
  const { queue: createdQueue, uploadCalls } = makeSyntheticUploadQueue({
    options: {
      onCheckpoint: (reason) => { if (reason === 'upload-attempt') monotonicNow += 5; },
      chunkSize: 2,
      uploadDutyCyclePercent: 30,
      now: () => monotonicNow,
      sleep: async (durationMs) => {
        monotonicNow += durationMs;
        if (!requestedPause) {
          requestedPause = true;
          void queue.pause();
        }
      },
    },
    fetchHandler: async () => {
      monotonicNow += 0;
      return { ok: true, status: 201 };
    },
  });
  queue = createdQueue;

  queue.enqueue([syntheticVideoFile(4)]);
  await queue.start(syntheticWritableGrant);
  const paused = queue.getItems()[0];
  assert.equal(uploadCalls.length, 1);
  assert.equal(paused.status, 'paused');
  assert.equal(paused.offset, 2);
  assert.equal(paused.progress, 0.5);

  await queue.start(syntheticWritableGrant);
  const completed = queue.getItems()[0];
  assert.equal(uploadCalls.length, 2);
  assert.equal(uploadCalls[1].method, 'PATCH');
  assert.equal(uploadCalls[1].body.start, 2);
  assert.equal(completed.status, 'done');
  assert.equal(completed.offset, 4);
  assert.equal(completed.progress, 1);
});

test('upload queue fails closed without a usable cross-task lock', async () => {
  for (const locks of [null, {}]) {
    let remoteChecks = 0;
    let uploadRequests = 0;
    const { queue } = makeSyntheticUploadQueue({
      options: {
        locks,
        checkRemote: async () => { remoteChecks += 1; return false; },
        fetchImpl: async () => { uploadRequests += 1; return { ok: true, status: 201 }; },
      },
    });
    queue.enqueue([syntheticVideoFile(1)]);
    await assert.rejects(queue.start(syntheticWritableGrant), (error) => error.code === 'MEDIA_RESOURCE_LOCK_UNAVAILABLE');
    assert.equal(remoteChecks, 0);
    assert.equal(uploadRequests, 0);
  }
});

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

test('Media Center private JSON data reads and writes stay within adaptive byte budgets', async (t) => {
  const mebibyte = 1024 * 1024;

  await t.test('catalog and progress budgets adapt conservatively and remain hard capped', () => {
    const window = loadBrowserScript('assets/js/peergos-client.js', async () => jsonResponse({}));
    const cases = [
      [undefined, 8, 1],
      [1, 8, 1],
      [2, 8, 1],
      [3, 16, 2],
      [6, 24, 4],
      [16, 32, 8],
    ];
    for (const [deviceMemory, catalogMiB, progressMiB] of cases) {
      window.navigator = deviceMemory === undefined ? {} : { deviceMemory };
      assert.equal(window.PeergosClient.getDataBudget('catalog.json'), catalogMiB * mebibyte);
      assert.equal(window.PeergosClient.getDataBudget('watch-progress.json'), progressMiB * mebibyte);
    }
    assert.throws(() => window.PeergosClient.getDataBudget('other.json'), /unsupported|private app data/i);
  });

  await t.test('10,000 scanner-shaped catalog items fit the conservative unknown profile for read and write', async () => {
    let response;
    const calls = [];
    const window = loadBrowserScript('assets/js/peergos-client.js', async (_url, options = {}) => {
      calls.push(options.method || 'GET');
      return options.method === 'PUT' ? { ok: true, status: 204 } : response;
    });
    window.navigator = {};
    const catalog = syntheticMediaCatalog(10000);
    const serialized = JSON.stringify(catalog);
    const bytes = new TextEncoder().encode(serialized);
    const cap = window.PeergosClient.getDataBudget('catalog.json');
    assert.ok(bytes.byteLength < cap, 'fixture should represent a realistic large catalog below the unknown-profile cap');

    await window.PeergosClient.writeData('catalog.json', catalog);
    response = streamedJsonResponse(bytes, { contentLength: bytes.byteLength, chunkBytes: 256 * 1024 });
    const restored = await window.PeergosClient.readData('catalog.json');

    assert.deepEqual(calls, ['PUT', 'GET']);
    assert.equal(restored.items.length, 10000);
    assert.equal(restored.items[0].title, 'Film 00001');
    assert.equal(restored.items[9999].title, 'Film 10000');
  });

  await t.test('a chunked response exactly at the progress cap is accepted without Response.json()', async () => {
    let response;
    const window = loadBrowserScript('assets/js/peergos-client.js', async () => response);
    window.navigator = { deviceMemory: 2 };
    const cap = window.PeergosClient.getDataBudget('watch-progress.json');
    response = streamedJsonResponse(exactLengthPrivateData('watch-progress.json', cap), {
      chunkBytes: 12001,
      contentLength: cap,
    });

    const result = await window.PeergosClient.readData('watch-progress.json');
    assert.equal(result.items && typeof result.items, 'object');
    assert.equal(new TextEncoder().encode(JSON.stringify(result)).byteLength, cap);
    assert.ok(response.reader);
  });

  await t.test('missing or underreported Content-Length does not bypass the actual cap and cancels the reader', async (t) => {
    for (const [label, contentLength] of [['absent', null], ['underreported', 1]]) {
      await t.test(label, async () => {
        let response;
        let reads = 0;
        let cancels = 0;
        const window = loadBrowserScript('assets/js/peergos-client.js', async () => response);
        window.navigator = { deviceMemory: 2 };
        const cap = window.PeergosClient.getDataBudget('watch-progress.json');
        response = streamedJsonResponse(exactLengthPrivateData('watch-progress.json', cap + 1), {
          chunkBytes: 64 * 1024,
          contentLength,
          onRead() { reads += 1; },
          onCancel() { cancels += 1; },
        });

        await assert.rejects(window.PeergosClient.readData('watch-progress.json'), (error) => {
          assert.equal(error.code, 'PRIVATE_DATA_TOO_LARGE');
          return true;
        });
        assert.ok(reads > 0, 'the implementation must count the actual streamed bytes');
        assert.ok(cancels > 0, 'an oversized body should be cancelled promptly');
      });
    }
  });

  await t.test('an oversized Content-Length is rejected before reading the body', async () => {
    let response;
    let reads = 0;
    const window = loadBrowserScript('assets/js/peergos-client.js', async () => response);
    window.navigator = { deviceMemory: 2 };
    const cap = window.PeergosClient.getDataBudget('watch-progress.json');
    response = streamedJsonResponse(new TextEncoder().encode('{"items":{}}'), {
      contentLength: cap + 1,
      onRead() { reads += 1; },
    });

    await assert.rejects(window.PeergosClient.readData('watch-progress.json'), (error) => error.code === 'PRIVATE_DATA_TOO_LARGE');
    assert.equal(reads, 0, 'a trustworthy numeric over-limit hint is rejected before body consumption');
  });

  await t.test('an extremely fragmented response is cancelled after the chunk-count ceiling', async () => {
    let response;
    let reads = 0;
    let cancels = 0;
    const window = loadBrowserScript('assets/js/peergos-client.js', async () => response);
    window.navigator = { deviceMemory: 2 };
    const bytes = new TextEncoder().encode('{"items":{},"padding":"' + 'x'.repeat(9000) + '"}');
    response = streamedJsonResponse(bytes, {
      chunkBytes: 1,
      onRead() { reads += 1; },
      onCancel() { cancels += 1; },
    });

    await assert.rejects(window.PeergosClient.readData('watch-progress.json'), (error) => error.code === 'PRIVATE_DATA_STREAM_TOO_FRAGMENTED');
    assert.ok(reads <= 8193, 'the stream should be rejected close to its chunk-count ceiling');
    assert.ok(cancels > 0, 'a fragmented body should be cancelled');
  });

  await t.test('missing streams, invalid UTF-8 and invalid JSON fail closed', async (t) => {
    await t.test('missing response body', async () => {
      let jsonCalls = 0;
      const window = loadBrowserScript('assets/js/peergos-client.js', async () => ({
        ok: true,
        status: 200,
        headers: { get: () => null },
        body: null,
        async json() { jsonCalls += 1; return { items: {} }; },
        async text() { jsonCalls += 1; return '{"items":{}}'; },
      }));
      await assert.rejects(window.PeergosClient.readData('watch-progress.json'));
      assert.equal(jsonCalls, 0, 'unbounded json/text fallbacks are forbidden');
    });

    await t.test('malformed UTF-8', async () => {
      let response;
      const window = loadBrowserScript('assets/js/peergos-client.js', async () => response);
      window.navigator = { deviceMemory: 2 };
      response = streamedJsonResponse(Uint8Array.from([0x7b, 0x22, 0x69, 0x74, 0x65, 0x6d, 0x73, 0x22, 0x3a, 0x7b, 0x7d, 0x2c, 0x22, 0x78, 0x22, 0x3a, 0x22, 0xc3, 0x22, 0x7d]));
      await assert.rejects(window.PeergosClient.readData('watch-progress.json'));
    });

    await t.test('malformed JSON', async () => {
      let response;
      const window = loadBrowserScript('assets/js/peergos-client.js', async () => response);
      window.navigator = { deviceMemory: 2 };
      response = streamedJsonResponse(new TextEncoder().encode('{"items":'));
      await assert.rejects(window.PeergosClient.readData('watch-progress.json'));
    });

    await t.test('invalid private-data shape', async () => {
      let response;
      const window = loadBrowserScript('assets/js/peergos-client.js', async () => response);
      window.navigator = { deviceMemory: 2 };
      response = streamedJsonResponse(new TextEncoder().encode('{"items":[]}'));
      await assert.rejects(window.PeergosClient.readData('watch-progress.json'));
    });
  });

  await t.test('writeData refuses oversized JSON before PUT and still accepts a valid small document', async () => {
    let calls = [];
    const window = loadBrowserScript('assets/js/peergos-client.js', async (url, options = {}) => {
      calls.push({ url: String(url), options });
      return { ok: true, status: 204 };
    });
    window.navigator = { deviceMemory: 2 };
    const cap = window.PeergosClient.getDataBudget('watch-progress.json');
    await assert.rejects(window.PeergosClient.writeData('watch-progress.json', {
      items: {}, padding: 'x'.repeat(cap),
    }), (error) => error.code === 'PRIVATE_DATA_TOO_LARGE');
    assert.equal(calls.length, 0, 'an oversized object must not issue a PUT');

    await window.PeergosClient.writeData('watch-progress.json', { items: {} });
    assert.equal(calls.length, 1);
    assert.equal(calls[0].options.method, 'PUT');
    assert.deepEqual(JSON.parse(calls[0].options.body), { items: {} });
  });

  await t.test('writeData bounded preflight preserves exact JSON bytes and refuses unsupported data without a full stringify', async (t) => {
    const cap = 1024 * 1024;

    await t.test('accepts a serialized JSON body exactly at the byte cap with Unicode and escapes', async () => {
      const calls = [];
      const window = loadBrowserScript('assets/js/peergos-client.js', async (_url, options = {}) => {
        calls.push(options);
        return { ok: true, status: 204 };
      });
      window.navigator = { deviceMemory: 2 };
      assert.equal(window.PeergosClient.getDataBudget('watch-progress.json'), cap);

      const value = {
        items: {},
        marker: 'quote" backslash\\ newline\n nul\u0000 café 🧪 lone\uD800',
        padding: '',
      };
      const baselineBytes = new TextEncoder().encode(JSON.stringify(value)).byteLength;
      value.padding = 'x'.repeat(cap - baselineBytes);
      const expectedBody = JSON.stringify(value);
      const expectedBytes = new TextEncoder().encode(expectedBody).byteLength;
      assert.equal(expectedBytes, cap, 'the expected JSON serialization, rather than raw source strings, is exactly at the cap');
      assert.match(expectedBody, /\\n/);
      assert.match(expectedBody, /\\u0000/i);
      assert.match(expectedBody, /\\ud800/i);
      assert.match(expectedBody, /café 🧪/);

      await window.PeergosClient.writeData('watch-progress.json', value);
      assert.equal(calls.length, 1);
      assert.equal(calls[0].method, 'PUT');
      assert.equal(calls[0].body, expectedBody, 'accepted payloads preserve the exact JSON.stringify representation');
      assert.equal(new TextEncoder().encode(calls[0].body).byteLength, expectedBytes);
    });

    await t.test('rejects one byte over the cap before serializing the root object or sending a PUT', async () => {
      const calls = [];
      const value = { items: {}, marker: 'é"\\\n🧪', padding: '' };
      const baseBytes = new TextEncoder().encode(JSON.stringify(value)).byteLength;
      value.padding = 'x'.repeat(cap + 1 - baseBytes);
      const expectedBytes = new TextEncoder().encode(JSON.stringify(value)).byteLength;
      assert.equal(expectedBytes, cap + 1);

      let fullRootStringifies = 0;
      const jsonFacade = Object.create(JSON);
      jsonFacade.stringify = function stringify(candidate, ...args) {
        if (candidate === value) fullRootStringifies += 1;
        return JSON.stringify(candidate, ...args);
      };
      const window = loadBrowserScript('assets/js/peergos-client.js', async (_url, options = {}) => {
        calls.push(options);
        return { ok: true, status: 204 };
      }, { JSON: jsonFacade });
      window.navigator = { deviceMemory: 2 };

      await assert.rejects(window.PeergosClient.writeData('watch-progress.json', value), (error) => {
        assert.equal(error.code, 'PRIVATE_DATA_TOO_LARGE');
        return true;
      });
      assert.equal(fullRootStringifies, 0, 'oversize detection must stop before JSON.stringify receives the full document');
      assert.equal(calls.length, 0, 'an oversize document must not issue a PUT');
    });

    await t.test('preserves ordinary JSON.stringify semantics and property order for plain data', async () => {
      const calls = [];
      const window = loadBrowserScript('assets/js/peergos-client.js', async (_url, options = {}) => {
        calls.push(options);
        return { ok: true, status: 204 };
      });
      window.navigator = { deviceMemory: 2 };
      const value = {
        items: { '10': 'ten', '2': 'two', omitted: undefined, nan: NaN, positiveInfinity: Infinity },
        array: [undefined, NaN, Infinity, -Infinity, 'é'],
        title: '東京 🧪',
      };
      const expected = JSON.stringify(value);
      assert.ok(new TextEncoder().encode(expected).byteLength > expected.length, 'fixture includes multibyte and escaped JSON data');

      await window.PeergosClient.writeData('watch-progress.json', value);
      assert.equal(calls.length, 1);
      assert.equal(calls[0].body, expected, 'undefined omission, array nulls, non-finite numbers, and key order match JSON.stringify');
      assert.deepEqual(JSON.parse(calls[0].body), JSON.parse(expected));
    });

    await t.test('fails closed on accessors, custom toJSON/prototypes, dates, BigInt, cycles, and excess depth', async (t) => {
      const cases = [];
      let getterCalls = 0;
      const withGetter = { items: {} };
      Object.defineProperty(withGetter, 'sideEffect', {
        enumerable: true,
        get() { getterCalls += 1; return 'must not run'; },
      });
      cases.push(['getter', withGetter]);

      let toJsonCalls = 0;
      cases.push(['custom toJSON', { items: {}, nested: { toJSON() { toJsonCalls += 1; return 'must not run'; } } }]);
      cases.push(['custom prototype', { items: {}, nested: Object.assign(Object.create({ inherited: true }), { value: 1 }) }]);
      cases.push(['Date instance', { items: {}, nested: new Date(0) }]);
      cases.push(['BigInt', { items: {}, nested: 1n }]);
      const cyclic = { items: {} };
      cyclic.self = cyclic;
      cases.push(['cycle', cyclic]);
      const tooDeep = { items: {} };
      let node = tooDeep;
      for (let index = 0; index < 80; index += 1) {
        node.next = {};
        node = node.next;
      }
      cases.push(['excessive depth', tooDeep]);

      let putCount = 0;
      const window = loadBrowserScript('assets/js/peergos-client.js', async () => {
        putCount += 1;
        return { ok: true, status: 204 };
      });
      window.navigator = { deviceMemory: 2 };
      for (const [label, value] of cases) {
        await t.test(label, async () => {
          await assert.rejects(window.PeergosClient.writeData('watch-progress.json', value));
          assert.equal(putCount, 0, `${label} must be rejected before PUT`);
        });
      }
      assert.equal(getterCalls, 0, 'preflight must not invoke getters');
      assert.equal(toJsonCalls, 0, 'preflight must not invoke custom toJSON methods');
    });

    await t.test('rejects a prototype proxy before its ownKeys trap runs', async () => {
      let ownKeysCalls = 0;
      const proxyPrototype = new Proxy({}, {
        ownKeys(target) {
          ownKeysCalls += 1;
          return Reflect.ownKeys(target);
        },
      });
      const items = Object.create(proxyPrototype);
      Object.defineProperty(items, 'visible', { value: 1, enumerable: true, configurable: true, writable: true });
      const value = { items };
      let putCount = 0;
      const window = loadBrowserScript('assets/js/peergos-client.js', async () => {
        putCount += 1;
        return { ok: true, status: 204 };
      });
      window.navigator = { deviceMemory: 2 };

      await assert.rejects(window.PeergosClient.writeData('watch-progress.json', value), (error) => {
        assert.equal(error.code, 'PRIVATE_DATA_UNSUPPORTED_VALUE');
        return true;
      });
      assert.equal(ownKeysCalls, 0, 'invalid prototype detection must precede inherited for-in enumeration');
      assert.equal(putCount, 0);
    });

    await t.test('stops at the node ceiling for a large object whose properties would all be omitted', async () => {
      const omitted = {};
      for (let index = 0; index < 500001; index += 1) omitted[index] = undefined;
      const value = { items: {}, omitted };
      let fullRootStringifies = 0;
      let putCount = 0;
      const jsonFacade = Object.create(JSON);
      jsonFacade.stringify = function stringify(candidate, ...args) {
        if (candidate === value) fullRootStringifies += 1;
        return JSON.stringify(candidate, ...args);
      };
      const window = loadBrowserScript('assets/js/peergos-client.js', async () => {
        putCount += 1;
        return { ok: true, status: 204 };
      }, { JSON: jsonFacade });
      window.navigator = { deviceMemory: 2 };

      await assert.rejects(window.PeergosClient.writeData('watch-progress.json', value), (error) => {
        assert.equal(error.code, 'PRIVATE_DATA_UNSUPPORTED_VALUE');
        return true;
      });
      assert.equal(fullRootStringifies, 0, 'omitted values still count toward the bounded preflight and cannot trigger full serialization');
      assert.equal(putCount, 0);
    });
  });

  await t.test('synthetic CPU diagnostic compares legacy stringify/count with bounded write preflight', async () => {
    function countSerializedUtf8(value) {
      let bytes = 0;
      for (let index = 0; index < value.length; index += 1) {
        const code = value.charCodeAt(index);
        if (code <= 0x7f) bytes += 1;
        else if (code <= 0x7ff) bytes += 2;
        else if (code >= 0xd800 && code <= 0xdbff && index + 1 < value.length) {
          const next = value.charCodeAt(index + 1);
          if (next >= 0xdc00 && next <= 0xdfff) {
            bytes += 4;
            index += 1;
          } else bytes += 3;
        } else bytes += 3;
      }
      return bytes;
    }

    const catalog = syntheticMediaCatalog(10000);
    const referenceJson = JSON.stringify(catalog);
    const referenceBytes = new TextEncoder().encode(referenceJson).byteLength;
    assert.equal(countSerializedUtf8(referenceJson), referenceBytes, 'legacy counter matches encoded JSON bytes for the synthetic catalog');

    let putCount = 0;
    const window = loadBrowserScript('assets/js/peergos-client.js', async () => {
      putCount += 1;
      return { ok: true, status: 204 };
    });
    window.navigator = { deviceMemory: 2 };
    assert.ok(referenceBytes < window.PeergosClient.getDataBudget('catalog.json'));

    const legacy = () => countSerializedUtf8(JSON.stringify(catalog));
    const boundedWrite = () => window.PeergosClient.writeData('catalog.json', catalog);
    // Warm both paths before collecting process CPU (user + system), without a timing threshold.
    legacy();
    await boundedWrite();
    const iterations = 3;
    const legacyStart = process.cpuUsage();
    for (let index = 0; index < iterations; index += 1) legacy();
    const legacyCpu = process.cpuUsage(legacyStart);
    const boundedStart = process.cpuUsage();
    for (let index = 0; index < iterations; index += 1) await boundedWrite();
    const boundedCpu = process.cpuUsage(boundedStart);
    const legacyTotal = legacyCpu.user + legacyCpu.system;
    const boundedTotal = boundedCpu.user + boundedCpu.system;

    console.log(`[Cycle 103 synthetic CPU] catalog=${referenceBytes} UTF-8 bytes; warmup=1 each; measured=${iterations} each; legacy stringify+count user/system=${legacyCpu.user}/${legacyCpu.system}us total=${legacyTotal}us; bounded preflight+stringify+mock PUT user/system=${boundedCpu.user}/${boundedCpu.system}us total=${boundedTotal}us; no timing threshold`);
    assert.equal(putCount, iterations + 1, 'bounded path completed each synthetic accepted write');
  });
});

test('Media Center grants and folder listings stay within adaptive streamed JSON budgets', async (t) => {
  const mebibyte = 1024 * 1024;
  const window = loadBrowserScript('assets/js/peergos-client.js', async () => jsonResponse({}));
  window.navigator = {};
  assert.equal(window.PeergosClient.getApiResponseBudget('listing'), 4 * mebibyte, 'unknown devices use the conservative listing budget');
  assert.equal(window.PeergosClient.getApiResponseBudget('grants'), 256 * 1024, 'unknown devices use the conservative grants budget');
  for (const [deviceMemory, listingMiB] of [[2, 4], [3, 8], [6, 12], [16, 16]]) {
    assert.equal(window.PeergosClient.getApiResponseBudget('listing', deviceMemory), listingMiB * mebibyte);
  }
  assert.equal(window.PeergosClient.getApiResponseBudget('listing', 128), 16 * mebibyte, 'the hard listing cap cannot grow with large reported memory');
  assert.throws(() => window.PeergosClient.getApiResponseBudget('other'), /unsupported|budget|response/i);

  await t.test('directory response exactly at its byte cap and grant response exactly at its cap are accepted', async () => {
    const calls = [];
    let response;
    const clientWindow = loadBrowserScript('assets/js/peergos-client.js', async (url) => {
      calls.push(String(url));
      return response;
    });
    clientWindow.navigator = {};
    const listingCap = clientWindow.PeergosClient.getApiResponseBudget('listing');
    response = streamedJsonResponse(exactLengthDirectoryListing(listingCap), {
      contentLength: null,
      chunkBytes: 128 * 1024,
    });
    const listing = await clientWindow.PeergosClient.listFolder('synthetic-grant', '');
    assert.equal(listing.files.length, 0);
    assert.equal(listing.subFolders.length, 0);

    response = streamedJsonResponse(exactLengthDirectoryListing(listingCap), {
      contentLength: null,
      chunkBytes: 128 * 1024,
    });
    const uploadListing = await clientWindow.PeergosClient.listUploadFolder({
      grantId: 'synthetic-grant', write: true, stale: false,
    }, '');
    assert.equal(uploadListing.files.length, 0);
    assert.equal(uploadListing.subFolders.length, 0);

    const grantCap = clientWindow.PeergosClient.getApiResponseBudget('grants');
    response = streamedJsonResponse(exactLengthGrantList(grantCap), {
      contentLength: grantCap,
      chunkBytes: 64 * 1024,
    });
    const grants = await clientWindow.PeergosClient.listGrants();
    assert.equal(grants.length, 1);
    assert.equal(grants[0].grantId, 'stale-grant');
    assert.deepEqual(calls, [
      '/peergos-api/v0/folder/synthetic-grant/',
      '/peergos-api/v0/folder/synthetic-grant/',
      '/peergos-api/v0/grants/',
    ]);
  });

  await t.test('directory response cap plus one is rejected even with absent or underreported Content-Length', async (t) => {
    for (const [label, contentLength] of [['absent', null], ['underreported', 1]]) {
      await t.test(label, async () => {
        let response;
        let reads = 0;
        let cancels = 0;
        const clientWindow = loadBrowserScript('assets/js/peergos-client.js', async () => response);
        clientWindow.navigator = {};
        const cap = clientWindow.PeergosClient.getApiResponseBudget('listing');
        response = streamedJsonResponse(exactLengthDirectoryListing(cap + 1), {
          contentLength,
          chunkBytes: 256 * 1024,
          onRead() { reads += 1; },
          onCancel() { cancels += 1; },
        });

        await assert.rejects(clientWindow.PeergosClient.listFolder('synthetic-grant', ''), (error) => {
          assert.ok(['API_RESPONSE_TOO_LARGE', 'MEDIA_DIRECTORY_TOO_LARGE'].includes(error.code));
          return true;
        });
        assert.ok(reads > 0);
        assert.ok(cancels > 0, 'the listing body is cancelled as soon as the real count exceeds the cap');
      });
    }
  });

  await t.test('upload destination listing uses the same cap and stops before any file upload', async () => {
    let response;
    const clientWindow = loadBrowserScript('assets/js/peergos-client.js', async () => response);
    clientWindow.navigator = {};
    const cap = clientWindow.PeergosClient.getApiResponseBudget('listing');
    response = streamedJsonResponse(exactLengthDirectoryListing(cap + 1), {
      contentLength: null,
      chunkBytes: 256 * 1024,
    });
    await assert.rejects(clientWindow.PeergosClient.listUploadFolder({
      grantId: 'synthetic-grant', write: true, stale: false,
    }, ''), (error) => ['API_RESPONSE_TOO_LARGE', 'MEDIA_DIRECTORY_TOO_LARGE'].includes(error.code));

    const uploads = [];
    const queueClient = Object.assign({}, clientWindow.PeergosClient, {
      async listUploadFolder(grant, relativePath) {
        return clientWindow.PeergosClient.listUploadFolder(grant, relativePath);
      },
    });
    response = streamedJsonResponse(exactLengthDirectoryListing(cap + 1), {
      contentLength: null,
      chunkBytes: 256 * 1024,
    });
    const queue = loadMediaUploadQueue({}, { deviceMemory: 8, hardwareConcurrency: 8 }).createQueue({
      client: queueClient,
      locks: { request: (_name, _lockOptions, callback) => Promise.resolve().then(() => callback({ name: 'synthetic-lock' })) },
      fetchImpl: async (_url, request) => {
        uploads.push(request);
        return { ok: true, status: 201 };
      },
      sleep: async () => {},
    });
    queue.enqueue([syntheticVideoFile(1)]);
    await queue.start(syntheticWritableGrant);
    assert.equal(queue.getItems()[0].status, 'failed');
    assert.equal(uploads.length, 0, 'an unverifiable oversized destination listing blocks the upload request');
  });

  await t.test('oversized declared response is rejected before the first read', async () => {
    let reads = 0;
    let cancels = 0;
    const clientWindow = loadBrowserScript('assets/js/peergos-client.js', async () => streamedJsonResponse(
      new TextEncoder().encode('{"files":[],"subFolders":[]}'),
      {
        contentLength: 4 * mebibyte + 1,
        onRead() { reads += 1; },
        onCancel() { cancels += 1; },
      },
    ));
    clientWindow.navigator = {};
    await assert.rejects(clientWindow.PeergosClient.listFolder('synthetic-grant', ''), (error) =>
      ['API_RESPONSE_TOO_LARGE', 'MEDIA_DIRECTORY_TOO_LARGE'].includes(error.code));
    assert.equal(reads, 0);
    assert.ok(cancels > 0);
  });

  await t.test('all grant-picker endpoints reject oversized responses without falling back to Response.json()', async (t) => {
    const methods = [
      ['listGrants', (client) => client.listGrants()],
      ['requestGrant', (client) => client.requestGrant({ persist: true })],
      ['requestUploadGrant', (client) => client.requestUploadGrant()],
    ];
    for (const [name, invoke] of methods) {
      await t.test(name, async () => {
        let jsonCalls = 0;
        let response;
        const clientWindow = loadBrowserScript('assets/js/peergos-client.js', async () => response);
        clientWindow.navigator = {};
        const cap = clientWindow.PeergosClient.getApiResponseBudget('grants');
        const oversized = exactLengthGrantList(cap + 1);
        const stream = streamedJsonResponse(oversized, { contentLength: null, chunkBytes: 64 * 1024 });
        response = Object.assign({}, stream, {
          async json() { jsonCalls += 1; throw new Error('an unbounded JSON fallback is forbidden'); },
        });

        await assert.rejects(invoke(clientWindow.PeergosClient), (error) =>
          ['API_RESPONSE_TOO_LARGE', 'API_RESPONSE_INVALID'].includes(error.code));
        assert.equal(jsonCalls, 0);
      });
    }
  });

  await t.test('the grants record-count ceiling accepts the boundary and rejects one additional record', async (t) => {
    const makeGrants = (count) => Array.from({ length: count }, (_unused, index) => ({
      grantId: `stale-${index}`,
      path: '',
      write: false,
      persist: false,
      granted: index + 1,
      stale: true,
    }));
    for (const [label, count, shouldAccept] of [
      ['exact count cap', 4096, true],
      ['one beyond count cap', 4097, false],
    ]) {
      await t.test(label, async () => {
        let response;
        const clientWindow = loadBrowserScript('assets/js/peergos-client.js', async () => response);
        clientWindow.navigator = { deviceMemory: 16 };
        const bytes = new TextEncoder().encode(JSON.stringify(makeGrants(count)));
        assert.ok(bytes.byteLength < clientWindow.PeergosClient.getApiResponseBudget('grants'), 'record-count fixture remains below byte cap');
        response = streamedJsonResponse(bytes, { contentLength: bytes.byteLength, chunkBytes: 64 * 1024 });

        if (shouldAccept) {
          assert.equal((await clientWindow.PeergosClient.listGrants()).length, count);
        } else {
          await assert.rejects(clientWindow.PeergosClient.listGrants(), (error) =>
            ['INVALID_API_RESPONSE', 'API_RESPONSE_TOO_LARGE', 'API_RESPONSE_TOO_MANY_ENTRIES'].includes(error.code));
        }
      });
    }
  });

  await t.test('folder listing rejects missing stream, malformed UTF-8/JSON, excessive depth, and tiny-chunk floods', async (t) => {
    const invalidUtf8 = Uint8Array.from([
      0x7b, 0x22, 0x66, 0x69, 0x6c, 0x65, 0x73, 0x22, 0x3a, 0x5b, 0x5d,
      0x2c, 0x22, 0x73, 0x75, 0x62, 0x46, 0x6f, 0x6c, 0x64, 0x65, 0x72, 0x73,
      0x22, 0x3a, 0x5b, 0x5d, 0x2c, 0x22, 0x78, 0x22, 0x3a, 0x22, 0xc3, 0x22, 0x7d,
    ]);
    let tooDeep = { files: [], subFolders: [] };
    for (let depth = 0; depth < 10; depth += 1) tooDeep = { child: tooDeep };
    const cases = [
      ['missing body', () => ({ ok: true, status: 200, headers: { get: () => null }, body: null, async json() { throw new Error('must not fallback'); } })],
      ['invalid UTF-8', () => streamedJsonResponse(invalidUtf8)],
      ['invalid JSON', () => streamedJsonResponse(new TextEncoder().encode('{"files":'))],
      ['excessive JSON depth', () => streamedJsonResponse(new TextEncoder().encode(JSON.stringify(tooDeep)))],
      ['tiny chunk flood', () => streamedJsonResponse(new TextEncoder().encode('{"files":[],"subFolders":[],"padding":"' + 'x'.repeat(9000) + '"}'), { chunkBytes: 1 })],
    ];
    for (const [label, createResponse] of cases) {
      await t.test(label, async () => {
        const clientWindow = loadBrowserScript('assets/js/peergos-client.js', async () => createResponse());
        clientWindow.navigator = {};
        await assert.rejects(clientWindow.PeergosClient.listFolder('synthetic-grant', ''));
      });
    }
  });

  await t.test('directory listing file and subfolder cardinality is rejected above its contract', async (t) => {
    const maximumFiles = 10000;
    const maximumFolders = 5000;
    const acceptedWindow = loadBrowserScript('assets/js/peergos-client.js', async () => streamedJsonResponse(
      new TextEncoder().encode(JSON.stringify({
        files: Array.from({ length: maximumFiles }, (_unused, index) => `f${index}.txt`),
        subFolders: Array.from({ length: maximumFolders }, (_unused, index) => `d${index}`),
      })),
    ));
    acceptedWindow.navigator = {};
    const accepted = await acceptedWindow.PeergosClient.listFolder('synthetic-grant', '');
    assert.equal(accepted.files.length, maximumFiles);
    assert.equal(accepted.subFolders.length, maximumFolders);

    for (const [label, files, subFolders] of [
      ['too many files', maximumFiles + 1, 0],
      ['too many folders', 0, maximumFolders + 1],
    ]) {
      await t.test(label, async () => {
        const clientWindow = loadBrowserScript('assets/js/peergos-client.js', async () => streamedJsonResponse(
          new TextEncoder().encode(JSON.stringify({
            files: Array.from({ length: files }, (_unused, index) => `f${index}.txt`),
            subFolders: Array.from({ length: subFolders }, (_unused, index) => `d${index}`),
          })),
        ));
        clientWindow.navigator = {};
        await assert.rejects(clientWindow.PeergosClient.listFolder('synthetic-grant', ''), (error) =>
          ['API_RESPONSE_INVALID', 'MEDIA_DIRECTORY_TOO_LARGE'].includes(error.code));
      });
    }
  });

  await t.test('the scan rejects an oversized listing without replacing the displayed catalog or sending a PUT', async () => {
    let cancels = 0;
    const { window: clientWindow, scanner } = loadMediaScanner(async (url) => {
      if (String(url) === '/peergos-api/v0/folder/synthetic-grant/') {
        return streamedJsonResponse(new TextEncoder().encode('{"files":[],"subFolders":["Media"]}'));
      }
      const cap = 4 * mebibyte;
      return streamedJsonResponse(exactLengthDirectoryListing(cap + 1), {
        contentLength: null,
        chunkBytes: 256 * 1024,
        onCancel() { cancels += 1; },
      });
    });
    clientWindow.navigator = {};
    const harness = loadCatalogSaveHarness({ scanner });
    const oldCatalog = [{
      id: 'existing-movie', type: 'movie', title: 'Catalogue existant',
      grantId: 'synthetic-grant', relativePath: 'Existing/film.mp4', mediaPath: 'Existing/film.mp4', addedAt: 123,
    }];
    const writes = [];
    harness.hooks.state.items = oldCatalog;
    harness.hooks.renderHome();
    harness.hooks.renderLibrary();
    const previousHome = harness.getElement('#recent-row').textContent;
    const previousLibrary = harness.getElement('#library-grid').textContent;
    harness.hooks.state.client = Object.assign({}, clientWindow.PeergosClient, {
      async writeData(name, value) { writes.push({ name, value: catalogSnapshot(value) }); },
    });

    await harness.hooks.scanLibrary();

    assert.strictEqual(harness.hooks.state.items, oldCatalog);
    assert.equal(harness.getElement('#recent-row').textContent, previousHome);
    assert.equal(harness.getElement('#library-grid').textContent, previousLibrary);
    assert.equal(writes.length, 0, 'an oversized root listing never persists a partial scan');
    assert.ok(cancels > 0);
    assert.match(harness.getElement('#status-banner').textContent, /partiel|limite.*sûre|répartiss|dossier plus petit/i);
  });

  await t.test('failed grant refresh leaves the previous active grant array intact', async () => {
    const clientWindow = loadBrowserScript('assets/js/peergos-client.js', async () => {
      const cap = 256 * 1024;
      return streamedJsonResponse(exactLengthGrantList(cap + 1), { contentLength: null, chunkBytes: 64 * 1024 });
    });
    clientWindow.navigator = {};
    const harness = loadCatalogSaveHarness();
    const previousGrants = [{ grantId: 'active-grant', stale: false, write: false }];
    harness.hooks.state.grants = previousGrants;
    harness.hooks.state.client = clientWindow.PeergosClient;

    await assert.rejects(harness.hooks.refreshGrants());

    assert.strictEqual(harness.hooks.state.grants, previousGrants);
  });
});

test('Media Center metadata sidecars are bounded before decoding and parsing', async (t) => {
  const mebibyte = 1024 * 1024;

  await t.test('schema-max 1,000-track album fits the hard per-file cap', async () => {
    let response;
    const window = loadBrowserScript('assets/js/peergos-client.js', async () => response);
    window.navigator = { deviceMemory: 16 };
    const cap = window.PeergosClient.getMetadataFileBudget(16);
    assert.equal(cap, 4 * mebibyte, 'schema-max sidecars have a fixed 4 MiB hard ceiling');

    const metadata = maximumSchemaMusicMetadata();
    const serialized = JSON.stringify(metadata);
    const bytes = new TextEncoder().encode(serialized);
    assert.equal(metadata.tracks.length, 1000);
    assert.ok(bytes.byteLength > 2 * mebibyte, 'fixture exercises the schema maximum rather than a compact album');
    assert.ok(bytes.byteLength < cap, 'schema-max album remains below the hard per-file cap');
    response = streamedJsonResponse(bytes, { contentLength: bytes.byteLength, chunkBytes: 64 * 1024 });

    const result = await window.PeergosClient.readFile('music-grant', 'Albums/Album/metadata.json');
    assert.equal(result, serialized, 'sidecar is returned intact without Response.text()');
    assert.equal(JSON.parse(result).tracks.length, 1000);
  });

  await t.test('exact per-call byte cap is accepted and a stream at cap plus one is cancelled', async (t) => {
    const callCap = 128;
    const exact = exactLengthMetadata(callCap, 'Exact boundary');
    let response;
    const exactWindow = loadBrowserScript('assets/js/peergos-client.js', async () => response);
    exactWindow.navigator = {};
    response = streamedJsonResponse(exact.bytes, { contentLength: callCap, chunkBytes: 17 });
    assert.equal(await exactWindow.PeergosClient.readFile('grant', 'Album/metadata.json', { maxBytes: callCap }), exact.json);

    for (const [label, contentLength] of [['absent', null], ['underreported', 1]]) {
      await t.test(label, async () => {
        let cancels = 0;
        let reads = 0;
        const clientWindow = loadBrowserScript('assets/js/peergos-client.js', async () => response);
        clientWindow.navigator = {};
        response = streamedJsonResponse(exactLengthMetadata(callCap + 1).bytes, {
          contentLength,
          chunkBytes: 13,
          onRead() { reads += 1; },
          onCancel() { cancels += 1; },
        });
        await assert.rejects(
          clientWindow.PeergosClient.readFile('grant', 'Album/metadata.json', { maxBytes: callCap }),
          (error) => error.code === 'MEDIA_METADATA_FILE_TOO_LARGE' && error.limit === callCap,
        );
        assert.ok(reads > 0, 'actual streamed bytes are counted despite absent or false Content-Length');
        assert.ok(cancels > 0, 'oversized body is cancelled');
      });
    }
  });

  await t.test('declared oversize rejects before reading and cancels promptly', async () => {
    let reads = 0;
    let cancels = 0;
    let response;
    const window = loadBrowserScript('assets/js/peergos-client.js', async () => response);
    window.navigator = {};
    response = streamedJsonResponse(new TextEncoder().encode('{"title":"Small"}'), {
      contentLength: 129,
      chunkBytes: 16,
      onRead() { reads += 1; },
      onCancel() { cancels += 1; },
    });
    await assert.rejects(
      window.PeergosClient.readFile('grant', 'Album/metadata.json', { maxBytes: 128 }),
      (error) => error.code === 'MEDIA_METADATA_FILE_TOO_LARGE',
    );
    assert.equal(reads, 0);
    assert.ok(cancels > 0);
  });

  await t.test('missing, malformed and excessively fragmented streams fail closed', async (t) => {
    const cases = [
      ['missing body', () => ({ ok: true, status: 200, headers: { get: () => null }, body: null, async text() { throw new Error('unbounded text fallback forbidden'); } })],
      ['invalid UTF-8', () => streamedJsonResponse(Uint8Array.from([0x7b, 0x22, 0x74, 0x69, 0x74, 0x6c, 0x65, 0x22, 0x3a, 0x22, 0xc3, 0x22, 0x7d]))],
      ['fragment flood', () => streamedJsonResponse(new TextEncoder().encode('x'.repeat(9000)), { chunkBytes: 1 })],
    ];
    for (const [label, createResponse] of cases) {
      await t.test(label, async () => {
        const window = loadBrowserScript('assets/js/peergos-client.js', async () => createResponse());
        window.navigator = {};
        await assert.rejects(window.PeergosClient.readFile('grant', 'Album/metadata.json'));
      });
    }
  });
});

test('Media Center bounds non-metadata text file reads', async (t) => {
  const hardCap = 4 * 1024 * 1024;

  await t.test('valid UTF-8 text survives multibyte characters split across chunks', async () => {
    const text = 'Sous-titres français : café, été, 漢字, 🎬\n';
    const bytes = new TextEncoder().encode(text);
    let response;
    let textCalls = 0;
    let arrayBufferCalls = 0;
    let requestedUrl = '';
    const window = loadBrowserScript('assets/js/peergos-client.js', async (url) => {
      requestedUrl = String(url);
      return response;
    });
    response = streamedJsonResponse(bytes, { contentLength: null, chunkBytes: 1 });
    response.text = async () => { textCalls += 1; throw new Error('unbounded Response.text() is forbidden'); };
    response.arrayBuffer = async () => { arrayBufferCalls += 1; throw new Error('unbounded arrayBuffer() is forbidden'); };

    assert.equal(await window.PeergosClient.readFile('grant-1', 'Subs/épisode.vtt'), text);
    assert.equal(requestedUrl, '/peergos-api/v0/folder/grant-1/Subs/%C3%A9pisode.vtt');
    assert.equal(textCalls, 0);
    assert.equal(arrayBufferCalls, 0);
  });

  await t.test('the exact 4 MiB hard cap is accepted and a caller cannot raise it', async () => {
    let response;
    const bytes = new TextEncoder().encode('x'.repeat(hardCap));
    const window = loadBrowserScript('assets/js/peergos-client.js', async () => response);
    const cap = window.PeergosClient.getMetadataFileBudget();
    assert.equal(cap, hardCap);
    response = streamedJsonResponse(bytes, { contentLength: hardCap, chunkBytes: 64 * 1024 });

    const result = await window.PeergosClient.readFile('grant-1', 'Subs/long.vtt', { maxBytes: hardCap + 1 });
    assert.equal(result.length, hardCap);
  });

  for (const [label, contentLength] of [['absent', null], ['underreported', 1]]) {
    await t.test(`runtime counter rejects cap plus one with Content-Length ${label}`, async () => {
      let cancels = 0;
      let reads = 0;
      let textCalls = 0;
      let arrayBufferCalls = 0;
      let response;
      const bytes = new TextEncoder().encode('x'.repeat(hardCap + 1));
      const window = loadBrowserScript('assets/js/peergos-client.js', async () => response);
      response = streamedJsonResponse(bytes, {
        contentLength,
        chunkBytes: 32 * 1024,
        onRead() { reads += 1; },
        onCancel() { cancels += 1; },
      });
      response.text = async () => { textCalls += 1; throw new Error('unbounded Response.text() is forbidden'); };
      response.arrayBuffer = async () => { arrayBufferCalls += 1; throw new Error('unbounded arrayBuffer() is forbidden'); };

      await assert.rejects(
        window.PeergosClient.readFile('grant-1', 'Subs/large.vtt'),
        (error) => error.code === 'MEDIA_TEXT_FILE_TOO_LARGE' && error.limit === hardCap,
      );
      assert.ok(reads > 0, 'actual streamed bytes are counted despite absent or understated length');
      assert.ok(cancels > 0, 'the over-limit stream is cancelled');
      assert.equal(textCalls, 0);
      assert.equal(arrayBufferCalls, 0);
    });
  }

  await t.test('excessive chunk fragmentation fails closed and cancels', async () => {
    let cancels = 0;
    let reads = 0;
    let response;
    const bytes = new Uint8Array(8193);
    const window = loadBrowserScript('assets/js/peergos-client.js', async () => response);
    response = streamedJsonResponse(bytes, {
      contentLength: null,
      chunkBytes: 1,
      onRead() { reads += 1; },
      onCancel() { cancels += 1; },
    });

    await assert.rejects(
      window.PeergosClient.readFile('grant-1', 'Subs/fragmented.vtt'),
      (error) => error.code === 'MEDIA_TEXT_FILE_INVALID',
    );
    assert.equal(reads, 8193, 'the reader stops on the first chunk beyond the 8192 chunk cap');
    assert.ok(cancels > 0);
  });

  await t.test('invalid UTF-8 and missing body fail without text or arrayBuffer fallbacks', async (t) => {
    for (const [label, makeResponse] of [
      ['invalid UTF-8', () => streamedJsonResponse(Uint8Array.from([0x63, 0x61, 0x66, 0xc3]), { contentLength: null })],
      ['missing readable body', () => streamedJsonResponse(new Uint8Array(0), { includeBody: false })],
    ]) {
      await t.test(label, async () => {
        let textCalls = 0;
        let arrayBufferCalls = 0;
        let response;
        const window = loadBrowserScript('assets/js/peergos-client.js', async () => response);
        response = makeResponse();
        response.text = async () => { textCalls += 1; throw new Error('unbounded Response.text() is forbidden'); };
        response.arrayBuffer = async () => { arrayBufferCalls += 1; throw new Error('unbounded arrayBuffer() is forbidden'); };

        await assert.rejects(
          window.PeergosClient.readFile('grant-1', 'Subs/bad.vtt'),
          (error) => error.code === 'MEDIA_TEXT_FILE_INVALID',
        );
        assert.equal(textCalls, 0);
        assert.equal(arrayBufferCalls, 0);
      });
    }
  });
});

test('scanner applies a cumulative metadata budget without publishing partial catalogs', async (t) => {
  const albumNames = ['Album A', 'Album B'];

  function makeScanFetch(sidecars, metadataCalls = []) {
    const base = '/peergos-api/v0/folder/metadata-grant/';
    return async (url) => {
      const requestUrl = decodeURIComponent(String(url));
      if (requestUrl === base) return jsonResponse({ files: [], subFolders: albumNames });
      for (const albumName of albumNames) {
        const albumPath = `${base}${albumName}`;
        if (requestUrl === albumPath) {
          return jsonResponse({ files: [`${albumName}.mp3`, 'metadata.json'], subFolders: [] });
        }
        if (requestUrl === `${albumPath}/metadata.json`) {
          metadataCalls.push(requestUrl);
          return streamedJsonResponse(sidecars[albumName].bytes, {
            contentLength: sidecars[albumName].bytes.byteLength,
            chunkBytes: 31,
          });
        }
      }
      return jsonResponse({}, 404);
    };
  }

  const sidecars = {
    'Album A': exactLengthMetadata(128, 'Album A'),
    'Album B': exactLengthMetadata(192, 'Album B'),
  };
  const exactScanBytes = sidecars['Album A'].bytes.byteLength + sidecars['Album B'].bytes.byteLength;

  await t.test('metadata total exactly at the scan budget completes', async () => {
    const metadataCalls = [];
    const { window, scanner } = loadMediaScanner(makeScanFetch(sidecars, metadataCalls), {
      MAX_METADATA_SCAN_BYTES: exactScanBytes,
    });
    window.navigator = {};
    const records = await scanner.scan(window.PeergosClient, [{ grantId: 'metadata-grant', stale: false }]);
    assert.equal(records.length, 2);
    assert.deepEqual(metadataCalls, [
      '/peergos-api/v0/folder/metadata-grant/Album A/metadata.json',
      '/peergos-api/v0/folder/metadata-grant/Album B/metadata.json',
    ]);
    assert.deepEqual(Array.from(records, (record) => record.title), ['Album A', 'Album B']);
  });

  await t.test('one byte beyond the cumulative budget preserves the previous UI catalog and sends no PUT', async () => {
    const metadataCalls = [];
    const writes = [];
    const { window, scanner } = loadMediaScanner(makeScanFetch(sidecars, metadataCalls), {
      MAX_METADATA_SCAN_BYTES: exactScanBytes - 1,
    });
    window.navigator = {};
    const harness = loadCatalogSaveHarness({ scanner });
    const oldCatalog = [{
      id: 'existing', type: 'movie', title: 'Catalogue existant', grantId: 'metadata-grant',
      relativePath: 'Existing/film.mp4', mediaPath: 'Existing/film.mp4', addedAt: 123,
    }];
    harness.hooks.state.items = oldCatalog;
    harness.hooks.state.grants = [{ grantId: 'metadata-grant', stale: false, write: false, persist: true }];
    harness.hooks.renderHome();
    harness.hooks.renderLibrary();
    const previousHome = harness.getElement('#recent-row').textContent;
    const previousLibrary = harness.getElement('#library-grid').textContent;
    harness.hooks.state.client = Object.assign({}, window.PeergosClient, {
      async writeData(name, value) { writes.push({ name, value: catalogSnapshot(value) }); },
    });

    await harness.hooks.scanLibrary();

    assert.strictEqual(harness.hooks.state.items, oldCatalog);
    assert.equal(harness.getElement('#recent-row').textContent, previousHome);
    assert.equal(harness.getElement('#library-grid').textContent, previousLibrary);
    assert.equal(writes.length, 0);
    assert.equal(metadataCalls.length, 2, 'the second sidecar is cancelled at the exact remaining scan budget');
    assert.match(harness.getElement('#status-banner').textContent, /métadonn|partiel|limite/i);
  });

  await t.test('an individually oversized or invalid sidecar falls back to a safe filename', async (t) => {
    const malformedBytes = new TextEncoder().encode('{"type":"movie","title":"Ignore this metadata"');
    const scenarios = [
      ['oversized individual sidecar', Object.assign(new Error('metadata sidecar too large'), {
        code: 'MEDIA_METADATA_FILE_TOO_LARGE', limit: 4 * 1024 * 1024,
      })],
      ['malformed JSON sidecar', null],
    ];
    for (const [label, readError] of scenarios) {
      await t.test(label, async () => {
        const { window, scanner } = loadMediaScanner(async (url) => {
          if (String(url).endsWith('/')) return jsonResponse({ files: ['Fallback.mp4', 'metadata.json'], subFolders: [] });
          if (String(url).endsWith('/metadata.json')) {
            if (readError) throw readError;
            return streamedJsonResponse(malformedBytes);
          }
          return jsonResponse({}, 404);
        }, { MAX_METADATA_SCAN_BYTES: 8 * 1024 * 1024 });
        window.navigator = {};
        const client = readError
          ? Object.assign({}, window.PeergosClient, { async readFile() { throw readError; } })
          : window.PeergosClient;
        const records = await scanner.scan(client, [{ grantId: 'metadata-grant', stale: false }]);
        assert.equal(records.length, 1);
        assert.equal(records[0].title, 'Fallback');
      });
    }
  });

  await t.test('metadata JSON nesting beyond the safety depth falls back without aborting the media scan', async () => {
    const nestedValue = '['.repeat(128) + '0' + ']'.repeat(128);
    const bytes = new TextEncoder().encode(`{"type":"movie","title":"Must not be used","nested":${nestedValue}}`);
    const { window, scanner } = loadMediaScanner(async (url) => {
      if (String(url).endsWith('/')) return jsonResponse({ files: ['Fallback.mp4', 'metadata.json'], subFolders: [] });
      if (String(url).endsWith('/metadata.json')) return streamedJsonResponse(bytes);
      return jsonResponse({}, 404);
    }, { MAX_METADATA_SCAN_BYTES: 1024 * 1024 });
    window.navigator = {};
    const records = await scanner.scan(window.PeergosClient, [{ grantId: 'metadata-grant', stale: false }]);
    assert.equal(records.length, 1);
    assert.equal(records[0].title, 'Fallback');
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

test('scanner traverses folder files a constant number of times and preserves film and music output order', async () => {
  const traversalMethods = new Set([
    'every', 'filter', 'find', 'findIndex', 'flat', 'flatMap', 'forEach', 'includes',
    'indexOf', 'lastIndexOf', 'map', 'reduce', 'reduceRight', 'slice', 'some',
  ]);
  function countFolderTraversals(sourceFiles) {
    const stats = { passes: 0, indexReads: 0 };
    const files = new Proxy(sourceFiles, {
      get(target, property, receiver) {
        if (property === Symbol.iterator) {
          const iterator = Reflect.get(target, property, target);
          return function countedIterator() {
            stats.passes += 1;
            return iterator.call(target);
          };
        }
        if (traversalMethods.has(property)) {
          const method = Array.prototype[property];
          return function countedMethod(...args) {
            stats.passes += 1;
            return Reflect.apply(method, target, args);
          };
        }
        if (typeof property === 'string' && /^(?:0|[1-9]\d*)$/.test(property)) stats.indexReads += 1;
        return Reflect.get(target, property, receiver);
      },
    });
    return {
      files,
      traversalCount() {
        return stats.passes + Math.floor(stats.indexReads / sourceFiles.length);
      },
    };
  }
  const { scanner } = loadMediaScanner(async () => jsonResponse({}));

  async function scanFilms(count) {
    const names = Array.from({ length: count }, (_unused, index) => `Film_${String(index + 1).padStart(2, '0')}.mkv`);
    const { files, traversalCount } = countFolderTraversals([
      ...names,
      'Poster.PNG',
      'BackDrop.JpG',
      'Sub_FR.vtt',
      'loose_en.vtt',
      'metadata.json',
    ]);
    const client = {
      async listFolder(_grantId, folderPath) {
        return folderPath === '' ? { files: [], subFolders: ['Films'] } : { files, subFolders: [] };
      },
      async readFile(_grantId, relativePath) {
        assert.equal(relativePath, 'Films/metadata.json');
        return JSON.stringify({
          subtitles: [{ lang: 'fr', file: 'Captions/Sub_FR.vtt', label: 'Sous-titres français' }],
        });
      },
    };
    const records = await scanner.scan(client, [{ grantId: `film-${count}`, stale: false }]);
    const output = Array.from(records, (record) => ({
      title: record.title,
      type: record.type,
      mediaPath: record.mediaPath,
      posterPath: record.posterPath,
      backdropPath: record.backdropPath,
      subtitles: Array.from(record.subtitles, (subtitle) => ({
        lang: subtitle.lang,
        label: subtitle.label,
        path: subtitle.path,
      })),
    }));
    return { output, passes: traversalCount() };
  }

  const oneFilm = await scanFilms(1);
  const manyFilms = await scanFilms(12);
  const expectedFilm = (number) => ({
    title: `Film ${String(number).padStart(2, '0')}`,
    type: 'movie',
    mediaPath: `Films/Film_${String(number).padStart(2, '0')}.mkv`,
    posterPath: 'Films/Poster.PNG',
    backdropPath: 'Films/BackDrop.JpG',
    subtitles: [{ lang: 'fr', label: 'Sous-titres français', path: 'Films/Sub_FR.vtt' }],
  });
  assert.deepEqual(oneFilm.output, [expectedFilm(1)]);
  assert.deepEqual(manyFilms.output, Array.from({ length: 12 }, (_unused, index) => expectedFilm(index + 1)));
  assert.equal(manyFilms.passes, oneFilm.passes, 'the number of full folder-file passes must not grow with media count');
  assert.equal(oneFilm.passes, 1, 'folder files are indexed in one pass');

  const { files: musicFiles, traversalCount: musicTraversalCount } = countFolderTraversals([
    '01 - Opening.mp3', '02 - Theme.mp3', '03 - Bonus.mp3', 'metadata.json',
  ]);
  const musicClient = {
    async listFolder(_grantId, folderPath) {
      return folderPath === '' ? { files: [], subFolders: ['Album'] } : { files: musicFiles, subFolders: [] };
    },
    async readFile(_grantId, relativePath) {
      assert.equal(relativePath, 'Album/metadata.json');
      return JSON.stringify({
        type: 'music',
        title: 'The Album',
        artist: 'Example Artist',
        album: 'The Album',
        tracks: [
          { audioFile: '01 - Opening.mp3', title: 'Opening Theme', trackNumber: 1, discNumber: 1 },
          { audioFile: '02 - Theme.mp3', title: 'Second Track', trackNumber: 2, discNumber: 1 },
          { audioFile: '03 - Bonus.mp3', title: 'Bonus Track', trackNumber: 3, discNumber: 2 },
        ],
      });
    },
  };
  const musicRecords = await scanner.scan(musicClient, [{ grantId: 'music', stale: false }]);
  assert.deepEqual(Array.from(musicRecords, (record) => ({
    title: record.title,
    mediaPath: record.mediaPath,
    artist: record.artist,
    album: record.album,
    trackNumber: record.trackNumber,
    discNumber: record.discNumber,
  })), [
    { title: 'Opening Theme', mediaPath: 'Album/01 - Opening.mp3', artist: 'Example Artist', album: 'The Album', trackNumber: 1, discNumber: 1 },
    { title: 'Second Track', mediaPath: 'Album/02 - Theme.mp3', artist: 'Example Artist', album: 'The Album', trackNumber: 2, discNumber: 1 },
    { title: 'Bonus Track', mediaPath: 'Album/03 - Bonus.mp3', artist: 'Example Artist', album: 'The Album', trackNumber: 3, discNumber: 2 },
  ]);
  assert.equal(musicTraversalCount(), 1, 'music folder files are indexed in one pass');
});

test('scanner rejects folder failures and every traversal ceiling instead of returning partial catalogs', async (t) => {
  const apiRoot = '/peergos-api/v0/folder/synthetic-grant';
  const rootListing = (subFolders = [], files = []) => ({ files, subFolders });
  const scenarios = [
    {
      name: 'nested network failure',
      fetch: async (url) => {
        if (String(url) === `${apiRoot}/`) return jsonResponse(rootListing(['Films']));
        throw new Error('synthetic network failure');
      },
    },
    {
      name: 'nested HTTP 503',
      fetch: async (url) => String(url) === `${apiRoot}/`
        ? jsonResponse(rootListing(['Films']))
        : jsonResponse({}, 503),
    },
    {
      name: 'maximum depth',
      limits: { MAX_DEPTH: 2 },
      fetch: async (url) => {
        const relative = String(url).slice(`${apiRoot}/`.length);
        const depth = relative ? relative.split('/').length : 0;
        return jsonResponse(rootListing(depth <= 2 ? [`D${depth}`] : []));
      },
    },
    {
      name: 'maximum directories',
      limits: { MAX_DIRECTORIES: 3 },
      fetch: async (url) => String(url) === `${apiRoot}/`
        ? jsonResponse(rootListing(Array.from({ length: 3 }, (_, index) => `D${index}`)))
        : jsonResponse(rootListing()),
    },
    {
      name: 'maximum media items',
      limits: { MAX_ITEMS: 4 },
      fetch: async () => jsonResponse(rootListing([], Array.from({ length: 5 }, (_, index) => `Film-${index}.mp4`))),
    },
  ];

  for (const scenario of scenarios) {
    await t.test(scenario.name, async () => {
      const { window, scanner } = loadMediaScanner(scenario.fetch, scenario.limits);
      await assert.rejects(
        scanner.scan(window.PeergosClient, [{ grantId: 'synthetic-grant', stale: false, path: '/Media' }]),
        (error) => error?.code === 'MEDIA_SCAN_INCOMPLETE',
        'an inaccessible or truncated branch must reject with the explicit incomplete-scan code',
      );
    });
  }
});

test('Media Center preserves the displayed catalog and sends no PUT after an incomplete scan', async (t) => {
  const apiRoot = '/peergos-api/v0/folder/synthetic-grant';
  const failures = [
    ['nested network failure', {}, async (url) => {
      if (String(url) === `${apiRoot}/`) return jsonResponse({ files: [], subFolders: ['Films'] });
      throw new Error('synthetic network failure');
    }],
    ['nested HTTP 503', {}, async (url) => String(url) === `${apiRoot}/`
      ? jsonResponse({ files: [], subFolders: ['Films'] })
      : jsonResponse({}, 503)],
    ['depth truncation', { MAX_DEPTH: 2 }, async (url) => {
      const relative = String(url).slice(`${apiRoot}/`.length);
      const depth = relative ? relative.split('/').length : 0;
      return jsonResponse({ files: [], subFolders: depth <= 2 ? [`D${depth}`] : [] });
    }],
    ['directory truncation', { MAX_DIRECTORIES: 3 }, async (url) => String(url) === `${apiRoot}/`
      ? jsonResponse({ files: [], subFolders: Array.from({ length: 3 }, (_, index) => `D${index}`) })
      : jsonResponse({ files: [], subFolders: [] })],
    ['item truncation', { MAX_ITEMS: 4 }, async () => jsonResponse({
      files: Array.from({ length: 5 }, (_, index) => `Film-${index}.mp4`),
      subFolders: [],
    })],
  ];

  for (const [label, limits, fetchImpl] of failures) {
    await t.test(label, async () => {
      const { window, scanner } = loadMediaScanner(fetchImpl, limits);
      const harness = loadCatalogSaveHarness({ scanner });
      const oldCatalog = [{
        id: 'existing-movie',
        type: 'movie',
        title: 'Catalogue existant',
        grantId: 'synthetic-grant',
        relativePath: 'Existing/film.mp4',
        mediaPath: 'Existing/film.mp4',
        addedAt: 123,
      }];
      const writes = [];
      harness.hooks.state.items = oldCatalog;
      harness.hooks.renderHome();
      harness.hooks.renderLibrary();
      const previousHome = harness.getElement('#recent-row').textContent;
      const previousLibrary = harness.getElement('#library-grid').textContent;
      harness.hooks.state.client = Object.assign({}, window.PeergosClient, {
        async writeData(name, value) { writes.push({ name, value: catalogSnapshot(value) }); },
      });

      await harness.hooks.scanLibrary();

      assert.equal(harness.getScanCount(), 1, 'one scan attempt was made');
      assert.strictEqual(harness.hooks.state.items, oldCatalog, 'the previous catalog array remains the active state');
      assert.equal(harness.getElement('#recent-row').textContent, previousHome, 'home continues to show the previous catalog');
      assert.equal(harness.getElement('#library-grid').textContent, previousLibrary, 'library continues to show the previous catalog');
      assert.equal(writes.length, 0, 'an incomplete result never issues a catalog PUT');
      assert.match(harness.getElement('#status-banner').textContent, /partiel/i, 'status explicitly says the partial scan was not saved');
      assert.match(harness.getElement('#status-banner').textContent, /réessay/i, 'status suggests retrying the scan');
    });
  }
});

test('Media Center accepts a complete empty library scan and persists an empty catalog', async () => {
  const { window, scanner } = loadMediaScanner(async () => jsonResponse({ files: [], subFolders: [] }));
  const harness = loadCatalogSaveHarness({ scanner });
  const writes = [];
  harness.hooks.state.client = Object.assign({}, window.PeergosClient, {
    async writeData(name, value) { writes.push({ name, value: catalogSnapshot(value) }); },
  });

  await harness.hooks.scanLibrary();

  assert.equal(harness.getScanCount(), 1);
  assert.deepEqual(Array.from(harness.hooks.state.items), [], 'a truly empty library replaces any previous state with an empty result');
  assert.equal(writes.length, 1);
  assert.equal(writes[0].name, 'catalog.json');
  assert.deepEqual(writes[0].value.items, []);
  assert.match(harness.getElement('#status-banner').textContent, /aucun média compatible/i);
});

test('Media Center renders home once per scan/progress state transition', async (t) => {
  const createHarness = ({ progressReady, readData, scanner } = {}) => {
    const harness = loadCatalogSaveHarness({ scanner, instrumentRenderHome: true });
    harness.hooks.state.progressReady = progressReady;
    const reads = [];
    const writes = [];
    const continueRow = harness.getElement('#continue-row');
    let continueRowReplacements = 0;
    const replaceContinueChildren = continueRow.replaceChildren.bind(continueRow);
    continueRow.replaceChildren = (...children) => {
      continueRowReplacements += 1;
      return replaceContinueChildren(...children);
    };
    harness.hooks.state.client = {
      async readData(name) {
        reads.push(name);
        return readData(name);
      },
      async writeData(name, snapshot) {
        writes.push({ name, snapshot: catalogSnapshot(snapshot) });
        return 200;
      },
    };
    return { harness, reads, writes, getContinueRowReplacementCount() { return continueRowReplacements; } };
  };

  await t.test('progress already ready: one home render and one resume-row render', async () => {
    const { harness, reads, writes, getContinueRowReplacementCount } = createHarness({ progressReady: true, readData: async () => { throw new Error('must not reload'); } });
    await harness.hooks.scanLibrary();
    assert.equal(harness.getRenderHomeCount(), 1);
    assert.equal(getContinueRowReplacementCount(), 1);
    assert.deepEqual(reads, [], 'a ready progress store is not loaded again during scan');
    assert.equal(writes.length, 1, 'the completed scan still saves its catalog');
    assert.match(harness.getElement('#recent-row').textContent, /Film synthétique de test/);
  });

  await t.test('successful progress reload: one full home render plus one targeted resume-row refresh', async () => {
    const mediaPath = 'Films/film-synthetique.mkv';
    const { harness, reads, writes, getContinueRowReplacementCount } = createHarness({
      progressReady: false,
      readData: async (name) => {
        assert.equal(name, 'watch-progress.json');
        return {
          items: {
            [mediaPath]: { positionSeconds: 42, durationSeconds: 120, completed: false, updatedAt: 123 },
          },
        };
      },
    });
    await harness.hooks.scanLibrary();
    assert.equal(harness.getRenderHomeCount(), 1, 'scan renders the full home once before loading progress');
    assert.equal(getContinueRowReplacementCount(), 2, 'loadProgress refreshes only the resume row after loading progress');
    assert.deepEqual(reads, ['watch-progress.json']);
    assert.equal(writes.length, 1);
    assert.equal(harness.hooks.state.progressReady, true);
    assert.equal(harness.getElement('#continue-row').children.length, 1);
    assert.equal(paginationCardTitle(harness.getElement('#continue-row').children[0]), 'Film synthétique de test');
  });

  await t.test('progress reload failure: keep the one initial home and resume-row render', async () => {
    const { harness, reads, writes, getContinueRowReplacementCount } = createHarness({
      progressReady: false,
      readData: async () => { throw new Error('synthetic progress GET failure'); },
    });
    await harness.hooks.scanLibrary();
    assert.equal(harness.getRenderHomeCount(), 1, 'failed loadProgress must not trigger another home render');
    assert.equal(getContinueRowReplacementCount(), 1, 'failed loadProgress leaves the initial resume row intact');
    assert.deepEqual(reads, ['watch-progress.json']);
    assert.equal(writes.length, 1, 'the catalog scan remains saveable despite the progress GET failure');
    assert.equal(harness.hooks.state.progressReady, false);
    assert.match(harness.getElement('#recent-row').textContent, /Film synthétique de test/);
  });

  await t.test('valid 404 progress response is accepted and gets one targeted resume-row refresh', async () => {
    const { harness, reads, writes, getContinueRowReplacementCount } = createHarness({ progressReady: false, readData: async () => null });
    await harness.hooks.scanLibrary();
    assert.equal(harness.getRenderHomeCount(), 1, 'the valid 404 does not trigger a second full home render');
    assert.equal(getContinueRowReplacementCount(), 2, 'a valid empty progress store refreshes the resume row once');
    assert.deepEqual(reads, ['watch-progress.json']);
    assert.equal(writes.length, 1);
    assert.equal(harness.hooks.state.progressReady, true);
    assert.deepEqual(JSON.parse(JSON.stringify(harness.hooks.state.progress.items)), {});
    assert.equal(harness.getElement('#continue-row').children.length, 0);
    assert.match(harness.getElement('#recent-row').textContent, /Film synthétique de test/);
  });

  await t.test('empty catalog with a valid empty progress store has no extra home render', async () => {
    const scanner = { async scan() { return { items: [] }; } };
    const { harness, reads, writes, getContinueRowReplacementCount } = createHarness({ progressReady: false, readData: async () => null, scanner });
    await harness.hooks.scanLibrary();
    assert.equal(harness.getRenderHomeCount(), 1, 'an empty catalog avoids a redundant loaded-state home render');
    assert.equal(getContinueRowReplacementCount(), 2, 'the empty catalog refreshes only the resume row for the valid progress response');
    assert.deepEqual(reads, ['watch-progress.json']);
    assert.equal(writes.length, 1);
    assert.deepEqual(Array.from(harness.hooks.state.items), []);
    assert.equal(harness.hooks.state.progressReady, true);
    assert.match(harness.getElement('#status-banner').textContent, /aucun média compatible/i);
  });
});

test('Resume row updates on Home return but stays untouched during hidden player checkpoints', async () => {
  const harness = loadCatalogSaveHarness({
    includeHomeNavigation: true,
    playerControls: true,
    captureIntervals: true,
  });
  const itemA = {
    id: 'resume-a',
    type: 'movie',
    title: 'Film A',
    grantId: 'synthetic-grant',
    mediaPath: 'Films/film-a.mkv',
    relativePath: 'Films/film-a.mkv',
    addedAt: 2,
  };
  const itemB = {
    id: 'resume-b',
    type: 'movie',
    title: 'Film B',
    grantId: 'synthetic-grant',
    mediaPath: 'Films/film-b.mkv',
    relativePath: 'Films/film-b.mkv',
    addedAt: 1,
  };
  harness.hooks.state.items = [itemA, itemB];
  await harness.hooks.prepareProgressKeys([itemA, itemB]);
  const keyA = harness.hooks.getProgressStorageKey(itemA);
  const keyB = harness.hooks.getProgressStorageKey(itemB);
  harness.hooks.state.progressReady = true;
  harness.hooks.state.progress = {
    items: {
      [keyB]: { positionSeconds: 20, durationSeconds: 120, updatedAt: 200, completed: false },
    },
  };
  const writes = [];
  harness.hooks.state.client = {
    fileUrl(grantId, path) { return `https://guuu.test/peergos-api/v0/folder/${grantId}/${path}`; },
    async writeData(name, snapshot) {
      writes.push({ name, snapshot: catalogSnapshot(snapshot) });
      return 200;
    },
  };
  let fakeNow = 1000;
  harness.context.Date = class extends Date {
    static now() { fakeNow += 1000; return fakeNow; }
  };
  harness.hooks.bindEvents();
  harness.hooks.renderHome();

  const continueRow = harness.getElement('#continue-row');
  const rowTitles = () => continueRow.children.map(paginationCardTitle);
  assert.deepEqual(rowTitles(), ['Film B'], 'the initial Home row contains only the existing resumable title');
  const countReplaceChildren = (element) => {
    let count = 0;
    const original = element.replaceChildren.bind(element);
    element.replaceChildren = (...children) => {
      count += 1;
      return original(...children);
    };
    return () => count;
  };
  const continueRenders = countReplaceChildren(continueRow);
  const recentRenders = countReplaceChildren(harness.getElement('#recent-row'));
  const seriesRenders = countReplaceChildren(harness.getElement('#series-row'));
  const musicRenders = countReplaceChildren(harness.getElement('#music-row'));
  const player = harness.getElement('#video-player');

  harness.hooks.openPlayer(itemA);
  assert.equal(harness.hooks.state.activeView, 'player');
  player.onplay();
  assert.equal(harness.intervalCallbacks.length, 1, 'player starts one periodic checkpoint timer');
  assert.equal(harness.intervalCallbacks[0].delay, 15000);
  player.currentTime = 30;
  await player.onpause();
  assert.equal(writes.length, 1, 'pause sends exactly its progress checkpoint');
  assert.equal(writes[0].name, 'watch-progress.json');
  assert.equal(harness.hooks.state.progress.items[keyA].positionSeconds, 30);
  assert.deepEqual(rowTitles(), ['Film B'], 'a pause in the player leaves the hidden Home row unchanged');
  assert.equal(continueRenders(), 0, 'progress persistence does not render a hidden Resume row');

  player.currentTime = 45;
  harness.intervalCallbacks[0].callback();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(writes.length, 2, 'the periodic checkpoint sends one progress PUT and no extra render-triggered PUT');
  assert.equal(writes[1].name, 'watch-progress.json');
  assert.equal(writes[1].snapshot.items[keyA].positionSeconds, 45);
  assert.deepEqual(rowTitles(), ['Film B']);
  assert.equal(continueRenders(), 0, '15-second persistence leaves the hidden row untouched');

  await harness.homeNavButton.dispatch('click');
  assert.equal(harness.hooks.state.activeView, 'home');
  assert.equal(continueRenders(), 1, 'returning Home refreshes the dirty Resume row exactly once');
  assert.deepEqual(rowTitles(), ['Film A', 'Film B'], 'the updated checkpoint moves Film A to the most recent position');
  assert.equal(recentRenders(), 0, 'navigation refreshes only the Resume row, not every Home row');
  assert.equal(seriesRenders(), 0);
  assert.equal(musicRenders(), 0);
  assert.equal(writes.length, 2, 'rendering the Resume row does not send an extra progress PUT');

  harness.hooks.openPlayer(itemA);
  player.onplay();
  player.currentTime = player.duration;
  player.ended = true;
  await player.onended();
  for (let turn = 0; turn < 10 && writes.length < 4; turn += 1) await new Promise((resolve) => setImmediate(resolve));
  assert.equal(writes.length, 4, 'reopening a started item captures its prior checkpoint, then completion sends one more PUT');
  assert.equal(writes[3].snapshot.items[keyA].completed, true);
  assert.deepEqual(rowTitles(), ['Film A', 'Film B'], 'the hidden row remains unchanged until Home is shown');
  assert.equal(continueRenders(), 1);

  await harness.homeNavButton.dispatch('click');
  assert.equal(continueRenders(), 2, 'the completion refreshes the Resume row once on Home return');
  assert.deepEqual(rowTitles(), ['Film B'], 'completed playback is removed from Resume');
  assert.equal(recentRenders(), 0);
  assert.equal(seriesRenders(), 0);
  assert.equal(musicRenders(), 0);
  assert.equal(writes.length, 4, 'the targeted completion refresh sends no extra PUT');
});

test('Player Back restores the view that launched playback instead of a stale selected item', async (t) => {
  const makeItem = (id, title, type = 'movie', addedAt = 1) => ({
    id,
    type,
    title,
    grantId: 'synthetic-grant',
    mediaPath: `Synthetic/${id}.mkv`,
    relativePath: `Synthetic/${id}.mkv`,
    addedAt,
  });
  const makeHarness = async (items, makeProgressItems = () => ({})) => {
    const harness = loadCatalogSaveHarness({
      includeHomeNavigation: true,
      instrumentRenderHome: true,
      playerControls: true,
    });
    harness.hooks.state.items = items;
    await harness.hooks.prepareProgressKeys(items);
    harness.hooks.state.progressReady = true;
    harness.hooks.state.progress = { items: makeProgressItems(harness.hooks) };
    const writes = [];
    harness.hooks.state.client = {
      fileUrl(grantId, path) { return `https://guuu.test/peergos-api/v0/folder/${grantId}/${path}`; },
      async writeData(name, snapshot) {
        writes.push({ name, snapshot: catalogSnapshot(snapshot) });
        return 200;
      },
    };
    harness.hooks.bindEvents();
    harness.hooks.renderHome();
    const counters = new Map();
    for (const selector of ['#continue-row', '#recent-row', '#series-row', '#music-row', '#library-grid', '#search-results']) {
      const element = harness.getElement(selector);
      let replacements = 0;
      const original = element.replaceChildren.bind(element);
      element.replaceChildren = (...children) => {
        replacements += 1;
        return original(...children);
      };
      counters.set(selector, () => replacements);
    }
    return { harness, writes, counters };
  };
  const cardNamed = (cards, title) => {
    const card = cards.find((candidate) => paginationCardTitle(candidate) === title);
    assert.ok(card, `expected a rendered card for ${title}`);
    return card;
  };
  const playButton = (card) => {
    const button = card.children.find((child) => child.className === 'card-play');
    assert.ok(button, 'each synthetic media card exposes its sibling Play control');
    return button;
  };
  const backFromPlayer = (harness) => harness.getElement('#player-back').dispatch('click');
  const assertNoWritesOrFullHomeRender = (harness, writes) => {
    assert.equal(writes.length, 0, 'launching and returning from playback sends no progress PUT');
    assert.equal(harness.getRenderHomeCount(), 1, 'navigation does not rebuild the full Home view');
  };
  const assertPlayerBackName = (harness, destination) => {
    const button = harness.getElement('#player-back');
    assert.equal(button.textContent.trim(), 'Retour', `${destination}: the visible Player Back label stays generic`);
    const ariaLabel = button.getAttribute('aria-label');
    assert.ok(!ariaLabel || ariaLabel === 'Retour', `${destination}: the accessible name stays generic`);
  };

  await t.test('Details A → Home → play card B → Back returns Home', async () => {
    const itemA = makeItem('movie-a', 'Film A', 'movie', 1);
    const itemB = makeItem('movie-b', 'Film B', 'movie', 2);
    const { harness, writes, counters } = await makeHarness([itemA, itemB]);
    await openCardDetails(cardNamed(harness.getElement('#recent-row').children, 'Film A'));
    assert.equal(harness.hooks.state.activeView, 'details');
    assert.strictEqual(harness.hooks.state.selected, itemA);
    await harness.homeNavButton.dispatch('click');
    assert.equal(harness.hooks.state.activeView, 'home');

    await playButton(cardNamed(harness.getElement('#recent-row').children, 'Film B')).dispatch('click');
    assert.equal(harness.hooks.state.activeView, 'player');
    assert.equal(harness.hooks.state.playerReturnView, 'home', 'the player snapshots Home rather than stale Details A');
    assertPlayerBackName(harness, 'Home launch');
    await backFromPlayer(harness);
    assert.equal(harness.hooks.state.activeView, 'home');
    assertPlayerBackName(harness, 'Home destination');
    assertNoWritesOrFullHomeRender(harness, writes);
    for (const selector of ['#continue-row', '#recent-row', '#series-row', '#music-row']) {
      assert.equal(counters.get(selector)(), 0, `Back does not rerender ${selector} when Resume is clean`);
    }
  });

  await t.test('play from the Home Resume row returns Home', async () => {
    const item = makeItem('resume-a', 'Reprise A', 'movie', 1);
    const { harness, writes, counters } = await makeHarness([item], (hooks) => ({
      [hooks.getProgressStorageKey(item)]: {
        positionSeconds: 30,
        durationSeconds: 120,
        updatedAt: 50,
        completed: false,
      },
    }));
    const resumeCard = cardNamed(harness.getElement('#continue-row').children, 'Reprise A');
    await playButton(resumeCard).dispatch('click');
    assert.equal(harness.hooks.state.activeView, 'player');
    assert.equal(harness.hooks.state.playerReturnView, 'home');
    assertPlayerBackName(harness, 'Resume launch');
    await backFromPlayer(harness);
    assert.equal(harness.hooks.state.activeView, 'home');
    assertPlayerBackName(harness, 'Resume destination');
    assert.deepEqual(harness.getElement('#continue-row').children.map(paginationCardTitle), ['Reprise A']);
    assertNoWritesOrFullHomeRender(harness, writes);
    assert.equal(counters.get('#continue-row')(), 0, 'clean Resume data does not require an extra row render');
  });

  await t.test('play from category Library page two preserves the category and page', async () => {
    const movies = Array.from({ length: 49 }, (_, index) => {
      const number = index + 1;
      return makeItem(`library-${number}`, `Film ${String(number).padStart(3, '0')}`, 'movie', number);
    });
    const { harness, writes, counters } = await makeHarness(movies);
    harness.hooks.openLibrary('movie');
    await harness.getElement('#library-page-next').dispatch('click');
    assert.equal(harness.hooks.state.libraryPage, 2);
    assert.equal(harness.getElement('#library-page-status').textContent, '49–49 sur 49 · Page 2 sur 2');
    const card = cardNamed(harness.getElement('#library-grid').children, 'Film 001');
    await playButton(card).dispatch('click');
    assert.equal(harness.hooks.state.playerReturnView, 'library');
    assertPlayerBackName(harness, 'Library launch');
    await backFromPlayer(harness);
    assert.equal(harness.hooks.state.activeView, 'library');
    assert.equal(harness.hooks.state.activeCategory, 'movie');
    assert.equal(harness.hooks.state.libraryPage, 2);
    assert.equal(harness.getElement('#library-page-status').textContent, '49–49 sur 49 · Page 2 sur 2');
    assert.deepEqual(harness.getElement('#library-grid').children.map(paginationCardTitle), ['Film 001']);
    assertNoWritesOrFullHomeRender(harness, writes);
    assert.equal(counters.get('#library-grid')(), 2, 'Back preserves the existing category page without rebuilding its grid');
  });

  await t.test('play from search page two preserves Home search context', async () => {
    const movies = Array.from({ length: 49 }, (_, index) => {
      const number = index + 1;
      return makeItem(`search-${number}`, `Film ${String(number).padStart(3, '0')}`, 'movie', number);
    });
    const { harness, writes, counters } = await makeHarness(movies);
    const searchInput = harness.getElement('#search-input');
    searchInput.value = 'Film';
    await searchInput.dispatch('input');
    await harness.getElement('#search-page-next').dispatch('click');
    assert.equal(harness.hooks.state.searchPage, 2);
    assert.equal(harness.getElement('#search-page-status').textContent, '49–49 sur 49 · Page 2 sur 2');
    const card = cardNamed(harness.getElement('#search-results').children, 'Film 049');
    await playButton(card).dispatch('click');
    assert.equal(harness.hooks.state.playerReturnView, 'home');
    assertPlayerBackName(harness, 'Search launch');
    await backFromPlayer(harness);
    assert.equal(harness.hooks.state.activeView, 'home');
    assert.equal(harness.hooks.state.searchQuery, 'Film');
    assert.equal(harness.hooks.state.searchPage, 2);
    assert.equal(harness.getElement('#search-page-status').textContent, '49–49 sur 49 · Page 2 sur 2');
    assert.deepEqual(harness.getElement('#search-results').children.map(paginationCardTitle), ['Film 049']);
    assertNoWritesOrFullHomeRender(harness, writes);
    assert.equal(counters.get('#search-results')(), 2, 'Back keeps the existing search page without rebuilding it');
  });

  await t.test('Details playback returns to the selected movie Details', async () => {
    const movie = makeItem('details-movie', 'Film Details', 'movie', 1);
    const { harness, writes } = await makeHarness([movie]);
    await openCardDetails(cardNamed(harness.getElement('#recent-row').children, 'Film Details'));
    await harness.getElement('#detail-play').dispatch('click');
    assert.equal(harness.hooks.state.playerReturnView, 'details');
    assertPlayerBackName(harness, 'Details launch');
    await backFromPlayer(harness);
    assert.equal(harness.hooks.state.activeView, 'details');
    assertPlayerBackName(harness, 'Details destination');
    assert.strictEqual(harness.hooks.state.selected, movie);
    assert.equal(harness.getElement('#detail-title').textContent, 'Film Details');
    assert.equal(writes.length, 0, 'Details playback navigation does not persist progress by itself');
  });

  await t.test('series episode playback returns to the current series Details', async () => {
    const episode = {
      id: 'episode-one',
      type: 'episode',
      title: 'Episode One',
      mediaPath: 'Series/Season 1/S01E01.mkv',
      relativePath: 'Series/Season 1/S01E01.mkv',
      seasonNumber: 1,
      episodeNumber: 1,
    };
    const series = {
      id: 'series-a',
      type: 'series',
      title: 'Serie A',
      grantId: 'synthetic-grant',
      relativePath: 'Series/Serie A',
      mediaPath: 'Series/Serie A',
      children: [episode],
    };
    const { harness, writes } = await makeHarness([series]);
    harness.hooks.showDetails(series);
    assert.equal(harness.hooks.state.activeView, 'details');
    await harness.getElement('#detail-play').dispatch('click');
    assert.equal(harness.hooks.state.activeView, 'player');
    assert.equal(harness.hooks.state.activeMedia.title, 'Episode One');
    assert.equal(harness.hooks.state.playerReturnView, 'details');
    assertPlayerBackName(harness, 'Episode Details launch');
    await backFromPlayer(harness);
    assert.equal(harness.hooks.state.activeView, 'details');
    assertPlayerBackName(harness, 'Episode Details destination');
    assert.strictEqual(harness.hooks.state.selected, series);
    assert.equal(harness.getElement('#detail-title').textContent, 'Serie A');
    assert.equal(writes.length, 0, 'series episode navigation does not add a progress PUT');
  });
});

test('Details Back restores its Home or Library source and detail close always returns Home', async (t) => {
  const makeItem = (id, title, type = 'movie', addedAt = 1) => ({
    id,
    type,
    title,
    grantId: 'synthetic-grant',
    mediaPath: `Synthetic/${id}.mkv`,
    relativePath: `Synthetic/${id}.mkv`,
    addedAt,
  });
  const makeHarness = (items) => {
    const harness = loadCatalogSaveHarness({
      includeHomeNavigation: true,
      instrumentRenderHome: true,
      playerControls: true,
    });
    harness.hooks.state.items = items;
    harness.hooks.state.progressReady = true;
    harness.hooks.state.progress = { items: {} };
    const writes = [];
    harness.hooks.state.client = {
      fileUrl(grantId, path) { return `https://guuu.test/peergos-api/v0/folder/${grantId}/${path}`; },
      async writeData(name, snapshot) {
        writes.push({ name, snapshot: catalogSnapshot(snapshot) });
        return 200;
      },
    };
    harness.hooks.bindEvents();
    harness.hooks.renderHome();
    const counters = new Map();
    for (const selector of ['#continue-row', '#recent-row', '#series-row', '#music-row', '#library-grid', '#search-results']) {
      const element = harness.getElement(selector);
      let replacements = 0;
      const original = element.replaceChildren.bind(element);
      element.replaceChildren = (...children) => {
        replacements += 1;
        return original(...children);
      };
      counters.set(selector, () => replacements);
    }
    return { harness, writes, counters };
  };
  const cardNamed = (cards, title) => {
    const card = cards.find((candidate) => paginationCardTitle(candidate) === title);
    assert.ok(card, `expected a rendered card for ${title}`);
    return card;
  };
  const assertDetailBackName = (harness, destination) => {
    const button = harness.getElement('#detail-back');
    assert.equal(button.textContent.trim(), 'Retour', `${destination}: the visible detail-back label stays generic`);
    const ariaLabel = button.getAttribute('aria-label');
    assert.ok(!ariaLabel || ariaLabel === 'Retour', `${destination}: the accessible name stays generic`);
  };
  const assertNoWritesOrFullHomeRender = (harness, writes) => {
    assert.equal(writes.length, 0, 'details navigation sends no progress PUT');
    assert.equal(harness.getRenderHomeCount(), 1, 'details navigation does not rebuild the full Home view');
  };

  await t.test('Home card Details Back returns Home', async () => {
    const movie = makeItem('home-details', 'Film Home', 'movie', 1);
    const { harness, writes, counters } = makeHarness([movie]);
    await openCardDetails(cardNamed(harness.getElement('#recent-row').children, 'Film Home'));
    assert.equal(harness.hooks.state.activeView, 'details');
    assert.equal(harness.hooks.state.detailReturnView, 'home');
    assertDetailBackName(harness, 'Home details');
    await harness.getElement('#detail-back').dispatch('click');
    assert.equal(harness.hooks.state.activeView, 'home');
    assertDetailBackName(harness, 'Home destination');
    assertNoWritesOrFullHomeRender(harness, writes);
    for (const selector of ['#continue-row', '#recent-row', '#series-row', '#music-row']) {
      assert.equal(counters.get(selector)(), 0, `${selector} is not rebuilt when details returns Home`);
    }
  });

  await t.test('Films page two Details Back preserves Library category and page', async () => {
    const movies = Array.from({ length: 49 }, (_, index) => {
      const number = index + 1;
      return makeItem(`detail-library-${number}`, `Film ${String(number).padStart(3, '0')}`, 'movie', number);
    });
    const { harness, writes, counters } = makeHarness(movies);
    harness.hooks.openLibrary('movie');
    await harness.getElement('#library-page-next').dispatch('click');
    assert.equal(harness.hooks.state.libraryPage, 2);
    const card = cardNamed(harness.getElement('#library-grid').children, 'Film 001');
    await openCardDetails(card);
    assert.equal(harness.hooks.state.detailReturnView, 'library');
    assertDetailBackName(harness, 'Library details');
    const libraryReplacements = counters.get('#library-grid')();
    await harness.getElement('#detail-back').dispatch('click');
    assert.equal(harness.hooks.state.activeView, 'library');
    assert.equal(harness.hooks.state.activeCategory, 'movie');
    assert.equal(harness.hooks.state.libraryPage, 2);
    assert.equal(harness.getElement('#library-page-status').textContent, '49–49 sur 49 · Page 2 sur 2');
    assert.deepEqual(harness.getElement('#library-grid').children.map(paginationCardTitle), ['Film 001']);
    assert.equal(counters.get('#library-grid')(), libraryReplacements, 'detail Back preserves the rendered Library page');
    assertDetailBackName(harness, 'Library destination');
    assertNoWritesOrFullHomeRender(harness, writes);
  });

  await t.test('search page two Details Back preserves Home query and page', async () => {
    const movies = Array.from({ length: 49 }, (_, index) => {
      const number = index + 1;
      return makeItem(`detail-search-${number}`, `Film ${String(number).padStart(3, '0')}`, 'movie', number);
    });
    const { harness, writes, counters } = makeHarness(movies);
    const searchInput = harness.getElement('#search-input');
    searchInput.value = 'Film';
    await searchInput.dispatch('input');
    await harness.getElement('#search-page-next').dispatch('click');
    assert.equal(harness.hooks.state.searchPage, 2);
    await openCardDetails(cardNamed(harness.getElement('#search-results').children, 'Film 049'));
    assert.equal(harness.hooks.state.detailReturnView, 'home');
    assertDetailBackName(harness, 'Search details');
    const searchReplacements = counters.get('#search-results')();
    await harness.getElement('#detail-back').dispatch('click');
    assert.equal(harness.hooks.state.activeView, 'home');
    assert.equal(harness.hooks.state.searchQuery, 'Film');
    assert.equal(harness.hooks.state.searchPage, 2);
    assert.equal(harness.getElement('#search-page-status').textContent, '49–49 sur 49 · Page 2 sur 2');
    assert.deepEqual(harness.getElement('#search-results').children.map(paginationCardTitle), ['Film 049']);
    assert.equal(counters.get('#search-results')(), searchReplacements, 'detail Back preserves search results without rerendering');
    assertDetailBackName(harness, 'Search Home destination');
    assertNoWritesOrFullHomeRender(harness, writes);
  });

  await t.test('series episode Player Back then Details Back returns to the series Library', async () => {
    const episode = {
      id: 'detail-episode-one',
      type: 'episode',
      title: 'Episode One',
      mediaPath: 'Series/Season 1/S01E01.mkv',
      relativePath: 'Series/Season 1/S01E01.mkv',
      seasonNumber: 1,
      episodeNumber: 1,
    };
    const series = {
      id: 'detail-series',
      type: 'series',
      title: 'Serie Library',
      grantId: 'synthetic-grant',
      mediaPath: 'Series/Serie Library',
      relativePath: 'Series/Serie Library',
      children: [episode],
    };
    const { harness, writes } = makeHarness([series]);
    harness.hooks.openLibrary('series');
    await openCardDetails(cardNamed(harness.getElement('#library-grid').children, 'Serie Library'));
    assert.equal(harness.hooks.state.detailReturnView, 'library');
    assertDetailBackName(harness, 'Series details');
    await harness.getElement('#detail-play').dispatch('click');
    assert.equal(harness.hooks.state.playerReturnView, 'details');
    await harness.getElement('#player-back').dispatch('click');
    assert.equal(harness.hooks.state.activeView, 'details');
    assert.strictEqual(harness.hooks.state.selected, series);
    assert.equal(harness.getElement('#detail-title').textContent, 'Serie Library');
    assertDetailBackName(harness, 'Series details after player return');
    await harness.getElement('#detail-back').dispatch('click');
    assert.equal(harness.hooks.state.activeView, 'library');
    assert.equal(harness.hooks.state.activeCategory, 'series');
    assert.equal(harness.hooks.state.libraryPage, 1);
    assert.deepEqual(harness.getElement('#library-grid').children.map(paginationCardTitle), ['Serie Library']);
    assertNoWritesOrFullHomeRender(harness, writes);
  });

  await t.test('detail close continues to return Home from Library Details', async () => {
    const movie = makeItem('close-library', 'Film Close', 'movie', 1);
    const { harness, writes } = makeHarness([movie]);
    harness.hooks.openLibrary('movie');
    await openCardDetails(cardNamed(harness.getElement('#library-grid').children, 'Film Close'));
    assert.equal(harness.hooks.state.detailReturnView, 'library');
    await harness.getElement('#detail-close').dispatch('click');
    assert.equal(harness.hooks.state.activeView, 'home', 'Close remains an explicit Home action');
    assertNoWritesOrFullHomeRender(harness, writes);
  });
});

test('Escape returns from Details to its source and is a no-op in other views', async (t) => {
  const makeItem = (id, title, type = 'movie', addedAt = 1) => ({
    id,
    type,
    title,
    grantId: 'synthetic-grant',
    mediaPath: `Synthetic/${id}.mkv`,
    relativePath: `Synthetic/${id}.mkv`,
    addedAt,
  });
  const createHarness = (items) => {
    const harness = loadCatalogSaveHarness({ includeHomeNavigation: true, playerControls: true });
    harness.hooks.state.items = items;
    harness.hooks.state.progressReady = true;
    harness.hooks.state.progress = { items: {} };
    const writes = [];
    harness.hooks.state.client = {
      fileUrl(grantId, path) { return `https://guuu.test/peergos-api/v0/folder/${grantId}/${path}`; },
      async writeData(name, snapshot) {
        writes.push({ name, snapshot: catalogSnapshot(snapshot) });
        return 200;
      },
    };
    harness.hooks.bindEvents();
    harness.hooks.renderHome();
    return { harness, writes };
  };
  const cardNamed = (cards, title) => {
    const card = cards.find((candidate) => paginationCardTitle(candidate) === title);
    assert.ok(card, `expected a rendered card for ${title}`);
    return card;
  };
  const pressEscape = (harness) => harness.dispatchDocumentEvent('keydown', { key: 'Escape' });
  const assertDetailBackName = (harness, context) => {
    const button = harness.getElement('#detail-back');
    assert.equal(button.textContent.trim(), 'Retour', `${context}: visible detail-back label`);
    const ariaLabel = button.getAttribute('aria-label');
    assert.ok(!ariaLabel || ariaLabel === 'Retour', `${context}: accessible name stays Retour`);
  };

  await t.test('Home Details returns Home and keeps the generic detail Back label', async () => {
    const movie = makeItem('escape-home', 'Film Home Escape');
    const { harness, writes } = createHarness([movie]);
    await openCardDetails(cardNamed(harness.getElement('#recent-row').children, movie.title));
    assert.equal(harness.hooks.state.activeView, 'details');
    assert.equal(harness.hooks.state.detailReturnView, 'home');
    assertDetailBackName(harness, 'Home Details');
    pressEscape(harness);
    assert.equal(harness.hooks.state.activeView, 'home');
    assert.equal(writes.length, 0, 'Escape navigation does not persist progress');
  });

  await t.test('Films page two Details returns to the same category and page', async () => {
    const movies = Array.from({ length: 49 }, (_, index) => {
      const number = index + 1;
      return makeItem(`escape-library-${number}`, `Escape Film ${String(number).padStart(3, '0')}`, 'movie', number);
    });
    const { harness, writes } = createHarness(movies);
    harness.hooks.openLibrary('movie');
    await harness.getElement('#library-page-next').dispatch('click');
    await openCardDetails(cardNamed(harness.getElement('#library-grid').children, 'Escape Film 001'));
    assert.equal(harness.hooks.state.activeView, 'details');
    assert.equal(harness.hooks.state.detailReturnView, 'library');
    assertDetailBackName(harness, 'Library Details');
    pressEscape(harness);
    assert.equal(harness.hooks.state.activeView, 'library');
    assert.equal(harness.hooks.state.activeCategory, 'movie');
    assert.equal(harness.hooks.state.libraryPage, 2);
    assert.equal(harness.getElement('#library-page-status').textContent, '49–49 sur 49 · Page 2 sur 2');
    assert.deepEqual(harness.getElement('#library-grid').children.map(paginationCardTitle), ['Escape Film 001']);
    assert.equal(writes.length, 0, 'Escape navigation does not persist progress');
  });

  await t.test('Search page two Details returns Home with its query and page', async () => {
    const movies = Array.from({ length: 49 }, (_, index) => {
      const number = index + 1;
      return makeItem(`escape-search-${number}`, `Escape Film ${String(number).padStart(3, '0')}`, 'movie', number);
    });
    const { harness, writes } = createHarness(movies);
    const searchInput = harness.getElement('#search-input');
    searchInput.value = 'Escape Film';
    await searchInput.dispatch('input');
    await harness.getElement('#search-page-next').dispatch('click');
    await openCardDetails(cardNamed(harness.getElement('#search-results').children, 'Escape Film 049'));
    assert.equal(harness.hooks.state.activeView, 'details');
    assert.equal(harness.hooks.state.detailReturnView, 'home');
    assertDetailBackName(harness, 'Search Details');
    pressEscape(harness);
    assert.equal(harness.hooks.state.activeView, 'home');
    assert.equal(harness.hooks.state.searchQuery, 'Escape Film');
    assert.equal(harness.hooks.state.searchPage, 2);
    assert.equal(harness.getElement('#search-page-status').textContent, '49–49 sur 49 · Page 2 sur 2');
    assert.deepEqual(harness.getElement('#search-results').children.map(paginationCardTitle), ['Escape Film 049']);
    assert.equal(writes.length, 0, 'Escape navigation does not persist progress');
  });

  await t.test('Escape outside Details leaves Home, Library, and Player unchanged', async () => {
    const movie = makeItem('escape-noop', 'Escape no-op');
    const { harness, writes } = createHarness([movie]);
    pressEscape(harness);
    assert.equal(harness.hooks.state.activeView, 'home');

    harness.hooks.openLibrary('movie');
    pressEscape(harness);
    assert.equal(harness.hooks.state.activeView, 'library');
    assert.equal(harness.hooks.state.activeCategory, 'movie');

    harness.hooks.openPlayer(movie);
    assert.equal(harness.hooks.state.activeView, 'player');
    pressEscape(harness);
    assert.equal(harness.hooks.state.activeView, 'player');
    await harness.getElement('#player-back').dispatch('click');
    assert.equal(harness.hooks.state.activeView, 'library', 'Player Back remains independent from Escape');
    assert.equal(writes.length, 0, 'Escape and Player Back navigation do not persist progress');
  });
});

test('Media Center cards expose independent, keyboard-operable Details and Play controls', async (t) => {
  const item = {
    id: 'card-controls',
    type: 'movie',
    title: 'Carte contrôles',
    grantId: 'synthetic-grant',
    relativePath: 'Synthetic/carte-controles.mp4',
    mediaPath: 'Synthetic/carte-controles.mp4',
    addedAt: 1,
  };
  const makeHarness = () => {
    const harness = loadCatalogSaveHarness({ includeHomeNavigation: true, playerControls: true });
    harness.hooks.state.items = [item];
    harness.hooks.state.progressReady = true;
    harness.hooks.state.progress = { items: {} };
    const writes = [];
    harness.hooks.state.client = {
      fileUrl(grantId, path) { return `https://guuu.test/peergos-api/v0/folder/${grantId}/${path}`; },
      async writeData(name, snapshot) {
        writes.push({ name, snapshot: catalogSnapshot(snapshot) });
        return 200;
      },
    };
    harness.hooks.bindEvents();
    harness.hooks.renderHome();
    return { harness, writes, card: harness.getElement('#recent-row').children[0] };
  };
  const assertActionTree = (card) => {
    assert.equal(card.tagName, 'ARTICLE');
    assert.equal(card.getAttribute('role'), null, 'the wrapper is not exposed as a button');
    assert.equal(card.tabIndex, -1, 'the noninteractive card wrapper is not in the Tab order');
    const details = detailsButton(card);
    const play = cardPlayButton(card);
    assert.ok(card.children.includes(details) && card.children.includes(play), 'Details and Play are direct sibling controls');
    assert.equal(details.tagName, 'BUTTON');
    assert.equal(play.tagName, 'BUTTON');
    assert.equal(details.getAttribute('aria-label'), `Afficher ${item.title}`);
    assert.equal(play.getAttribute('aria-label'), `Lire ${item.title}`);
    const hasInteractiveDescendant = (node) => node.children.some((child) =>
      ['BUTTON', 'A', 'INPUT', 'SELECT', 'TEXTAREA'].includes(child.tagName)
      || ['button', 'link', 'checkbox', 'radio', 'switch'].includes(child.getAttribute('role') || '')
      || hasInteractiveDescendant(child));
    assert.equal(hasInteractiveDescendant(details), false, 'the Details button contains no interactive descendants');
    assert.equal(hasInteractiveDescendant(play), false, 'the Play button contains no interactive descendants');
    return { details, play };
  };
  const assertNoWrites = (writes) => assert.equal(writes.length, 0, 'card navigation does not save progress');

  await t.test('DOM semantics and accessible names keep both native buttons independent', () => {
    const { card } = makeHarness();
    assertActionTree(card);
  });

  await t.test('clicking Details opens only Details', async () => {
    const { harness, writes, card } = makeHarness();
    const { details } = assertActionTree(card);
    await details.dispatch('click');
    assert.equal(harness.hooks.state.activeView, 'details');
    assert.strictEqual(harness.hooks.state.selected, item);
    assertNoWrites(writes);
  });

  await t.test('clicking Play opens only Player', async () => {
    const { harness, writes, card } = makeHarness();
    const { play } = assertActionTree(card);
    await play.dispatch('click');
    assert.equal(harness.hooks.state.activeView, 'player');
    assert.strictEqual(harness.hooks.state.activeMedia, item);
    assert.equal(harness.hooks.state.selected, null, 'Play does not first navigate to or select Details');
    assertNoWrites(writes);
  });

  for (const key of ['Enter', ' ']) {
    await t.test(`${key === ' ' ? 'Space' : key} activates Details without preventing the native button click`, async () => {
      const { harness, writes, card } = makeHarness();
      const { details } = assertActionTree(card);
      await activateCardButtonByKeyboard(details, key);
      assert.equal(details.lastDispatchedEvent.type, 'click', 'the native click follows an unprevented keydown');
      assert.equal(harness.hooks.state.activeView, 'details');
      assert.strictEqual(harness.hooks.state.selected, item);
      assertNoWrites(writes);
    });

    await t.test(`${key === ' ' ? 'Space' : key} activates Play without opening Details`, async () => {
      const { harness, writes, card } = makeHarness();
      const { play } = assertActionTree(card);
      await activateCardButtonByKeyboard(play, key);
      assert.equal(play.lastDispatchedEvent.type, 'click', 'the native click follows an unprevented keydown');
      assert.equal(harness.hooks.state.activeView, 'player');
      assert.strictEqual(harness.hooks.state.activeMedia, item);
      assert.equal(harness.hooks.state.selected, null, 'keyboard Play never triggers the sibling Details action');
      assertNoWrites(writes);
    });
  }
});

test('Media Center Details navigation moves visible focus and preserves keyboard context without writes', async (t) => {
  const cssPath = path.join(appRoot, 'assets/css/app.css');
  const css = fs.readFileSync(cssPath, 'utf8');
  const viewTargets = ['hero-title', 'library-title', 'detail-title', 'player-title'];
  for (const id of viewTargets) {
    const openingTag = pageElementOpeningTag(id);
    assert.equal(pageElementAttribute(openingTag, 'tabindex'), '-1', `#${id} is programmatically focusable without joining the Tab order`);
    assert.match(pageElementAttribute(openingTag, 'class') || '', /\bview-focus-target\b/, `#${id} uses the shared focus-visible style`);
  }
  assert.match(css, /\.view-focus-target:focus\s*\{[^}]*outline\s*:\s*3px\s+solid\s+var\(--accent\)/i,
    'view headings need a visible outline after both keyboard and programmatic focus');
  assert.match(css, /#search-input:focus\s*\{[^}]*outline\s*:\s*3px\s+solid\s+var\(--accent\)/i,
    'the search field needs a visible outline when restored after Details');
  const searchOpeningTag = pageElementOpeningTag('search-input');
  assert.equal(pageElementAttribute(searchOpeningTag, 'tabindex'), null,
    'the native search input stays in the normal Tab order');

  const makeItem = (id, title, type = 'movie', addedAt = 1) => ({
    id,
    type,
    title,
    grantId: 'synthetic-grant',
    mediaPath: `Synthetic/${id}.mkv`,
    relativePath: `Synthetic/${id}.mkv`,
    addedAt,
  });
  const createHarness = (items) => {
    const harness = loadCatalogSaveHarness({ includeHomeNavigation: true, instrumentRenderHome: true, playerControls: true });
    harness.hooks.state.items = items;
    harness.hooks.state.progressReady = true;
    harness.hooks.state.progress = { items: {} };
    const writes = [];
    harness.hooks.state.client = {
      fileUrl(grantId, path) { return `https://guuu.test/peergos-api/v0/folder/${grantId}/${path}`; },
      async writeData(name, snapshot) {
        writes.push({ name, snapshot: catalogSnapshot(snapshot) });
        return 200;
      },
    };
    harness.hooks.bindEvents();
    harness.hooks.renderHome();
    return { harness, writes };
  };
  const focusIs = (harness, selector, message) => {
    assert.strictEqual(harness.document.activeElement, harness.getElement(selector), message);
  };
  const assertNoWritesOrFullHomeRender = (harness, writes) => {
    assert.equal(writes.length, 0, 'focus transitions perform no progress PUT');
    assert.equal(harness.getRenderHomeCount(), 1, 'focus transitions do not rerender the full Home view');
  };
  const pressEscape = (harness) => harness.dispatchDocumentEvent('keydown', { key: 'Escape' });
  const cardNamed = (cards, title) => {
    const card = cards.find((candidate) => paginationCardTitle(candidate) === title);
    assert.ok(card, `expected a rendered card for ${title}`);
    return card;
  };

  await t.test('clicking a Home card focuses Details, and Retour returns focus to the visible Home title', async () => {
    const movie = makeItem('focus-home', 'Focus Home');
    const { harness, writes } = createHarness([movie]);
    await openCardDetails(cardNamed(harness.getElement('#recent-row').children, movie.title));
    assert.equal(harness.hooks.state.activeView, 'details');
    assert.equal(harness.getElement('#detail-title').textContent, movie.title);
    focusIs(harness, '#detail-title', 'click activation focuses the newly displayed Details title');
    await harness.getElement('#detail-back').dispatch('click');
    assert.equal(harness.hooks.state.activeView, 'home');
    assert.equal(harness.getElement('#detail-back').textContent.trim(), 'Retour');
    focusIs(harness, '#hero-title', 'return to plain Home focuses its visible heading, not the sr-only page title');
    assertNoWritesOrFullHomeRender(harness, writes);
  });

  await t.test('Enter on a Home card focuses Details, Escape restores Home, and close remains Home', async () => {
    const movie = makeItem('focus-enter', 'Focus Enter');
    const { harness, writes } = createHarness([movie]);
    const card = cardNamed(harness.getElement('#recent-row').children, movie.title);
    await activateCardButtonByKeyboard(detailsButton(card), 'Enter');
    assert.equal(harness.hooks.state.activeView, 'details', 'Enter activates the focused media card');
    focusIs(harness, '#detail-title', 'keyboard activation moves focus into the new view');
    pressEscape(harness);
    assert.equal(harness.hooks.state.activeView, 'home', 'Escape returns from Home Details');
    focusIs(harness, '#hero-title', 'Escape restores focus to visible Home content');

    harness.hooks.openLibrary('movie');
    await openCardDetails(cardNamed(harness.getElement('#library-grid').children, movie.title));
    await harness.getElement('#detail-close').dispatch('click');
    assert.equal(harness.hooks.state.activeView, 'home', 'Close continues to return Home');
    focusIs(harness, '#hero-title', 'closing Details places focus at Home content');
    assertNoWritesOrFullHomeRender(harness, writes);
  });

  await t.test('Library page two Details and Player return keep page context and focus the destination', async () => {
    const movies = Array.from({ length: 49 }, (_, index) => {
      const number = index + 1;
      return makeItem(`focus-library-${number}`, `Library Focus ${String(number).padStart(3, '0')}`, 'movie', number);
    });
    const { harness, writes } = createHarness(movies);
    harness.hooks.openLibrary('movie');
    await harness.getElement('#library-page-next').dispatch('click');
    const card = cardNamed(harness.getElement('#library-grid').children, 'Library Focus 001');
    await activateCardButtonByKeyboard(detailsButton(card), 'Enter');
    assert.equal(harness.hooks.state.activeView, 'details');
    focusIs(harness, '#detail-title', 'Library card Enter focuses Details');
    await harness.getElement('#detail-play').dispatch('click');
    assert.equal(harness.hooks.state.activeView, 'player');
    focusIs(harness, '#player-title', 'Player view receives focus at its title');
    await harness.getElement('#player-back').dispatch('click');
    assert.equal(harness.hooks.state.activeView, 'details');
    focusIs(harness, '#detail-title', 'Player Back restores focus to the Details heading');
    await harness.getElement('#detail-back').dispatch('click');
    assert.equal(harness.hooks.state.activeView, 'library');
    assert.equal(harness.hooks.state.activeCategory, 'movie');
    assert.equal(harness.hooks.state.libraryPage, 2);
    assert.equal(harness.getElement('#library-page-status').textContent, '49–49 sur 49 · Page 2 sur 2');
    focusIs(harness, '#library-title', 'Details Back returns focus to the Library heading');
    assertNoWritesOrFullHomeRender(harness, writes);
  });

  await t.test('search page two Escape restores the search field and preserves query and page', async () => {
    const movies = Array.from({ length: 49 }, (_, index) => {
      const number = index + 1;
      return makeItem(`focus-search-${number}`, `Search Focus ${String(number).padStart(3, '0')}`, 'movie', number);
    });
    const { harness, writes } = createHarness(movies);
    const searchInput = harness.getElement('#search-input');
    searchInput.value = 'Search Focus';
    await searchInput.dispatch('input');
    await harness.getElement('#search-page-next').dispatch('click');
    await openCardDetails(cardNamed(harness.getElement('#search-results').children, 'Search Focus 049'));
    focusIs(harness, '#detail-title', 'search result activation focuses Details');
    pressEscape(harness);
    assert.equal(harness.hooks.state.activeView, 'home');
    assert.equal(harness.hooks.state.searchQuery, 'Search Focus');
    assert.equal(harness.hooks.state.searchPage, 2);
    assert.equal(searchInput.value, 'Search Focus');
    assert.equal(harness.getElement('#search-page-status').textContent, '49–49 sur 49 · Page 2 sur 2');
    focusIs(harness, '#search-input', 'search return restores focus to the live query field');
    assertNoWritesOrFullHomeRender(harness, writes);
  });

  await t.test('Escape outside Details is a focus no-op', async () => {
    const movie = makeItem('focus-escape-noop', 'Escape no-op');
    const { harness, writes } = createHarness([movie]);
    const searchInput = harness.getElement('#search-input');
    searchInput.focus();
    pressEscape(harness);
    assert.equal(harness.hooks.state.activeView, 'home');
    focusIs(harness, '#search-input', 'Escape in Home does not move focus');

    harness.hooks.openLibrary('movie');
    focusIs(harness, '#library-title', 'explicit Library navigation focuses its heading');
    pressEscape(harness);
    assert.equal(harness.hooks.state.activeView, 'library');
    focusIs(harness, '#library-title', 'Escape in Library does not move focus');

    harness.hooks.openPlayer(movie);
    focusIs(harness, '#player-title', 'explicit Player navigation focuses its heading');
    pressEscape(harness);
    assert.equal(harness.hooks.state.activeView, 'player');
    focusIs(harness, '#player-title', 'Escape in Player does not move focus');
    assertNoWritesOrFullHomeRender(harness, writes);
  });
});

test('scanner bounds untrusted sidecar numbers and accepts only JSON numbers', async () => {
  const responses = new Map([
    ['/peergos-api/v0/folder/grant-1/', { files: [], subFolders: ['Films'] }],
    ['/peergos-api/v0/folder/grant-1/Films', { files: ['Outliers.mp4', 'metadata.json'], subFolders: [] }],
    ['/peergos-api/v0/folder/grant-1/Films/metadata.json', {
      type: 'movie', title: 'Outliers', year: 2301, rating: 10.1, durationMinutes: -1, releaseDate: '2024-02-30',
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
  assert.equal(records[0].releaseDate, undefined, 'an impossible release date is not copied into the catalog');

  responses.set('/peergos-api/v0/folder/grant-1/Films/metadata.json', {
    type: 'movie', title: 'Outliers', year: '2024', rating: '8.5', durationMinutes: '90', releaseDate: '2024-2-29',
  });
  const stringNumbers = await window.MediaScanner.scan(window.PeergosClient, [{ grantId: 'grant-1', stale: false, path: '/Media' }]);
  assert.equal(stringNumbers[0].year, null);
  assert.equal(stringNumbers[0].rating, null);
  assert.equal(stringNumbers[0].durationMinutes, null);
  assert.equal(stringNumbers[0].releaseDate, undefined, 'non-canonical date strings are omitted');
});

test('scanner accepts bounded calendar years and leap dates while omitting out-of-contract years', async () => {
  const root = '/peergos-api/v0/folder/grant-1';
  const fixtures = [
    { folder: 'Minimum', type: 'movie', field: 'releaseDate', value: '0001-01-01' },
    { folder: 'Maximum', type: 'movie', field: 'releaseDate', value: '9998-12-31' },
    { folder: 'Leap', type: 'movie', field: 'releaseDate', value: '2024-02-29' },
    { folder: 'Year9999', type: 'movie', field: 'releaseDate', value: '9999-12-31' },
    { folder: 'Year0000', type: 'movie', field: 'releaseDate', value: '0000-01-01' },
    { folder: 'Episode9999', type: 'episode', field: 'airDate', value: '9999-12-31' },
  ];
  const responses = new Map([[`${root}/`, { files: [], subFolders: fixtures.map(({ folder }) => folder) }]]);
  for (const fixture of fixtures) {
    const directory = `${root}/${fixture.folder}`;
    responses.set(directory, { files: [`${fixture.folder}.mp4`, 'metadata.json'], subFolders: [] });
    responses.set(`${directory}/metadata.json`, {
      type: fixture.type,
      title: fixture.folder,
      [fixture.field]: fixture.value,
    });
  }
  const window = loadBrowserScript('assets/js/peergos-client.js', async (url) => {
    const value = responses.get(decodeURIComponent(String(url)));
    return value ? jsonResponse(value) : jsonResponse({}, 404);
  });
  vm.runInContext(fs.readFileSync(path.join(appRoot, 'assets/js/scanner.js'), 'utf8'), vm.createContext({ window, console, URL, URLSearchParams, encodeURIComponent, decodeURIComponent }));

  const records = await window.MediaScanner.scan(window.PeergosClient, [{ grantId: 'grant-1', stale: false, path: '/Media' }]);
  const byTitle = new Map(records.map((record) => [record.title, record]));
  assert.equal(byTitle.get('Minimum').releaseDate, '0001-01-01');
  assert.equal(byTitle.get('Maximum').releaseDate, '9998-12-31');
  assert.equal(byTitle.get('Leap').releaseDate, '2024-02-29');
  assert.equal(byTitle.get('Year9999').releaseDate, undefined);
  assert.equal(byTitle.get('Year0000').releaseDate, undefined);
  assert.equal(byTitle.get('Episode9999').airDate, undefined);
});

test('scanner indexes pipeline movie, series, episode and music sidecars without inventing audiobook/comic views', async () => {
  const root = '/peergos-api/v0/folder/grant-1';
  const responses = new Map([
    [`${root}/`, { files: [], subFolders: ['Media'] }],
    [`${root}/Media`, { files: [], subFolders: ['Films', 'Series', 'Musique', 'Podcasts', 'BD'] }],
    [`${root}/Media/Films`, { files: ['Inception (2010).mp4', 'poster.png', 'backdrop.jpg', 'metadata.json'], subFolders: [] }],
    [`${root}/Media/Films/metadata.json`, {
      schemaVersion: 1, type: 'movie', title: 'Inception', year: 2010,
      releaseDate: '2010-07-16',
      videoFile: 'Inception (2010).mp4', posterFile: 'poster.png', backdropFile: 'backdrop.jpg',
    }],
    [`${root}/Media/Series`, { files: ['poster.jpg', 'metadata.json'], subFolders: ['Saison 01'] }],
    [`${root}/Media/Series/metadata.json`, {
      schemaVersion: 1, type: 'series', title: 'Example Series', year: 2024, airDate: '2024-01-05', posterFile: 'poster.jpg',
    }],
    [`${root}/Media/Series/Saison 01`, { files: [], subFolders: ['S01E01 - Pilot'] }],
    [`${root}/Media/Series/Saison 01/S01E01 - Pilot`, { files: ['S01E01 - Pilot.mp4', 'metadata.json'], subFolders: [] }],
    [`${root}/Media/Series/Saison 01/S01E01 - Pilot/metadata.json`, {
      schemaVersion: 1, type: 'episode', title: 'Pilot', seriesTitle: 'Example Series',
      seasonNumber: 1, episodeNumber: 1, airDate: '2024-02-29', videoFile: 'S01E01 - Pilot.mp4',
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
  assert.equal(byType.get('Inception').releaseDate, '2010-07-16');
  assert.equal(byType.get('Inception').posterPath, 'Media/Films/poster.png');
  assert.equal(byType.get('Inception').backdropPath, 'Media/Films/backdrop.jpg');
  const series = byType.get('Example Series');
  assert.equal(series.type, 'series');
  assert.equal(series.airDate, '2024-01-05');
  assert.equal(series.children.length, 1);
  assert.equal(series.children[0].title, 'Pilot');
  assert.equal(series.children[0].type, 'episode');
  assert.equal(series.children[0].seasonNumber, 1);
  assert.equal(series.children[0].episodeNumber, 1);
  assert.equal(series.children[0].airDate, '2024-02-29');
  assert.equal(series.children[0].videoFile, 'S01E01 - Pilot.mp4');
  assert.equal(byType.get('Track').type, 'music');
  assert.equal(byType.get('Book').type, 'music', 'audiobook remains a generic audio record in the current catalogue');
  assert.equal(byType.has('Issue'), false, 'CBZ is not indexed as a comic view');
  assert.equal(records.some((record) => record.type === 'audiobook' || record.type === 'comic'), false);
});

test('scanner applies per-track metadata and falls back to safe filenames for unlisted album audio', async () => {
  const root = '/peergos-api/v0/folder/grant-music-tracks';
  const responses = new Map([
    [`${root}/`, { files: [], subFolders: ['Album'] }],
    [`${root}/Album`, {
      files: ['01 - Opening.mp3', '02 - Theme.mp3', '03 - Bonus.mp3', 'metadata.json'],
      subFolders: [],
    }],
    [`${root}/Album/metadata.json`, {
      schemaVersion: 1,
      type: 'music',
      title: 'The Album',
      artist: 'Example Artist',
      album: 'The Album',
      audioFile: '01 - Opening.mp3',
      tracks: [
        { audioFile: '01 - Opening.mp3', title: 'Opening Theme', trackNumber: 1, discNumber: 1 },
        { audioFile: '02 - Theme.mp3', title: 'Second Track', trackNumber: 2, discNumber: 2 },
      ],
    }],
  ]);
  const window = loadBrowserScript('assets/js/peergos-client.js', async (url) => {
    const value = responses.get(decodeURIComponent(String(url)));
    if (!value) return jsonResponse({}, 404);
    return jsonResponse(value);
  });
  vm.runInContext(fs.readFileSync(path.join(appRoot, 'assets/js/scanner.js'), 'utf8'), vm.createContext({ window, console, URL, URLSearchParams, encodeURIComponent, decodeURIComponent }));

  const records = await window.MediaScanner.scan(window.PeergosClient, [{ grantId: 'grant-music-tracks', stale: false }]);
  const byPath = new Map(records.map((record) => [record.mediaPath, record]));
  const first = byPath.get('Album/01 - Opening.mp3');
  assert.equal(first.title, 'Opening Theme');
  assert.equal(first.artist, 'Example Artist');
  assert.equal(first.album, 'The Album');
  assert.equal(first.trackNumber, 1);
  assert.equal(first.discNumber, 1);

  const second = byPath.get('Album/02 - Theme.mp3');
  assert.equal(second.title, 'Second Track');
  assert.equal(second.trackNumber, 2);
  assert.equal(second.discNumber, 2);
  assert.equal(second.artist, 'Example Artist');
  assert.equal(second.album, 'The Album');

  const unlisted = byPath.get('Album/03 - Bonus.mp3');
  assert.equal(unlisted.title, '03 - Bonus');
  assert.equal(unlisted.artist, 'Example Artist');
  assert.equal(unlisted.album, 'The Album');
  assert.equal(unlisted.trackNumber, null);
  assert.equal(unlisted.discNumber, null);

  const app = fs.readFileSync(path.join(appRoot, 'assets/js/app.js'), 'utf8');
  const metaStart = app.indexOf('  function metaLine(item) {');
  const metaEnd = app.indexOf('\n  }', metaStart) + 4;
  const metaLine = app.slice(metaStart, metaEnd);
  assert.ok(metaStart >= 0 && metaEnd > metaStart, 'music metadata formatter remains a testable function boundary');
  assert.match(metaLine, /item\.artist/);
  assert.match(metaLine, /item\.album/);
  assert.match(metaLine, /item\.trackNumber/);
  assert.match(metaLine, /item\.discNumber/);
  assert.match(app, /title\.textContent\s*=\s*mediaTitle\(item\)/, 'track title renders through textContent');
  assert.match(app, /meta\.textContent\s*=.*metaLine\(item\)/, 'track and album metadata render through textContent');
});

test('scanner preserves a legacy single-track album sidecar and uses filenames for its other tracks', async () => {
  const root = '/peergos-api/v0/folder/grant-legacy-music';
  const responses = new Map([
    [`${root}/`, { files: ['Legacy One.flac', 'Legacy Two.flac', 'metadata.json'], subFolders: [] }],
    [`${root}/metadata.json`, {
      schemaVersion: 1,
      type: 'music',
      title: 'Legacy Album Title',
      artist: 'Legacy Artist',
      album: 'Legacy Album',
      audioFile: 'Legacy One.flac',
      trackNumber: 7,
      discNumber: 2,
    }],
  ]);
  const window = loadBrowserScript('assets/js/peergos-client.js', async (url) => {
    const value = responses.get(decodeURIComponent(String(url)));
    if (!value) return jsonResponse({}, 404);
    return jsonResponse(value);
  });
  vm.runInContext(fs.readFileSync(path.join(appRoot, 'assets/js/scanner.js'), 'utf8'), vm.createContext({ window, console, URL, URLSearchParams, encodeURIComponent, decodeURIComponent }));

  const records = await window.MediaScanner.scan(window.PeergosClient, [{ grantId: 'grant-legacy-music', stale: false }]);
  const byPath = new Map(records.map((record) => [record.mediaPath, record]));
  const legacy = byPath.get('Legacy One.flac');
  assert.equal(legacy.title, 'Legacy Album Title', 'legacy single-track title behavior remains intact');
  assert.equal(legacy.artist, 'Legacy Artist');
  assert.equal(legacy.album, 'Legacy Album');
  assert.equal(legacy.trackNumber, 7);
  assert.equal(legacy.discNumber, 2);

  const unlisted = byPath.get('Legacy Two.flac');
  assert.equal(unlisted.title, 'Legacy Two');
  assert.equal(unlisted.artist, 'Legacy Artist');
  assert.equal(unlisted.album, 'Legacy Album');
  assert.equal(unlisted.trackNumber, null);
  assert.equal(unlisted.discNumber, null);
});

test('scanner keeps safe episode numbering metadata and rejects invalid values', async () => {
  const root = '/peergos-api/v0/folder/grant-episodes';
  const responses = new Map([
    [`${root}/`, { files: [], subFolders: ['Saison 04', 'Spéciaux', 'Bonus'] }],
    [`${root}/Saison 04`, { files: [], subFolders: ['Episode prioritaire', 'Episode invalide'] }],
    [`${root}/Saison 04/Episode prioritaire`, { files: ['prioritaire.mp4', 'metadata.json'], subFolders: [] }],
    [`${root}/Saison 04/Episode prioritaire/metadata.json`, {
      type: 'episode', title: 'Prioritaire', seasonNumber: 2, episodeNumber: 10, airDate: '2024-02-29', videoFile: 'prioritaire.mp4',
    }],
    [`${root}/Saison 04/Episode invalide`, { files: ['invalide.mp4', 'metadata.json'], subFolders: [] }],
    [`${root}/Saison 04/Episode invalide/metadata.json`, {
      type: 'episode', title: 'Invalide', seasonNumber: 10000, episodeNumber: '3', airDate: '2023-02-29', videoFile: 'invalide.mp4',
    }],
    [`${root}/Spéciaux`, { files: ['special.mp4', 'metadata.json'], subFolders: [] }],
    [`${root}/Spéciaux/metadata.json`, {
      type: 'episode', title: 'Spécial', seasonNumber: 0, episodeNumber: 1, videoFile: 'special.mp4',
    }],
    [`${root}/Bonus`, { files: ['bonus.mp4', 'metadata.json'], subFolders: [] }],
    [`${root}/Bonus/metadata.json`, {
      type: 'episode', title: 'Bonus', seasonNumber: null, episodeNumber: null, videoFile: 'bonus.mp4',
    }],
  ]);
  const window = loadBrowserScript('assets/js/peergos-client.js', async (url) => {
    const value = responses.get(decodeURIComponent(String(url)));
    return value ? jsonResponse(value) : jsonResponse({}, 404);
  });
  vm.runInContext(fs.readFileSync(path.join(appRoot, 'assets/js/scanner.js'), 'utf8'), vm.createContext({ window, console, URL, URLSearchParams, encodeURIComponent, decodeURIComponent }));

  const records = await window.MediaScanner.scan(window.PeergosClient, [{ grantId: 'grant-episodes', stale: false, path: '/Series' }]);
  const episodes = records.flatMap((record) => record.type === 'series' ? record.children : [record]).filter((record) => record.type === 'episode');
  const byTitle = new Map(episodes.map((episode) => [episode.title, episode]));
  assert.deepEqual(
    [byTitle.get('Prioritaire').seasonNumber, byTitle.get('Prioritaire').episodeNumber],
    [2, 10],
    'explicit sidecar numbers must survive even when the folder implies another season',
  );
  assert.deepEqual(
    [byTitle.get('Invalide').seasonNumber, byTitle.get('Invalide').episodeNumber],
    [null, null],
    'out-of-range and non-number values must be rejected instead of coerced',
  );
  assert.deepEqual(
    [byTitle.get('Spécial').seasonNumber, byTitle.get('Spécial').episodeNumber],
    [0, 1],
    'season zero must remain available for specials',
  );
  assert.deepEqual(
    [byTitle.get('Bonus').seasonNumber, byTitle.get('Bonus').episodeNumber],
    [null, null],
    'missing numbering must remain unknown for the interface path/name fallback',
  );
  assert.equal(byTitle.get('Prioritaire').grantId, 'grant-episodes');
  assert.equal(byTitle.get('Prioritaire').relativePath, 'Saison 04/Episode prioritaire/prioritaire.mp4');
  assert.equal(byTitle.get('Prioritaire').airDate, '2024-02-29');
  assert.equal(byTitle.get('Invalide').airDate, undefined, 'an impossible episode air date is omitted');
});

test('scanner retains deduplicated empty season folders without turning folders into playable children', async () => {
  const root = '/peergos-api/v0/folder/series-grant';
  const subfolders = ['Saison 2', 'Season 02', 'Saison 0', 'Season 3', 'Saison 10000', 'Saison bonus'];
  const responses = new Map([
    [`${root}/`, { files: ['metadata.json'], subFolders: subfolders }],
    [`${root}/metadata.json`, { type: 'series', title: 'Série avec saisons vides' }],
    ...subfolders.map((name) => [`${root}/${name}`, { files: [], subFolders: [] }]),
  ]);
  const window = loadBrowserScript('assets/js/peergos-client.js', async (url) => {
    const value = responses.get(decodeURIComponent(String(url)));
    return value ? jsonResponse(value) : jsonResponse({}, 404);
  });
  vm.runInContext(fs.readFileSync(path.join(appRoot, 'assets/js/scanner.js'), 'utf8'), vm.createContext({ window, console, URL, URLSearchParams, encodeURIComponent, decodeURIComponent }));

  const records = await window.MediaScanner.scan(window.PeergosClient, [{ grantId: 'series-grant', stale: false }]);
  assert.equal(records.length, 1);
  assert.deepEqual(Array.from(records[0].seasonNumbers), [0, 2, 3]);
  assert.deepEqual(Array.from(records[0].children), [], 'season folders stay absent from playable episode children');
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

function loadMediaCenterFallbackHelpers(fetchCalls = []) {
  const window = {
    fetch: async (...args) => { fetchCalls.push(args); return jsonResponse({}); },
    localStorage: undefined,
  };
  const document = { addEventListener() {} };
  const context = {
    window,
    document,
    URL,
    URLSearchParams,
    navigator: { language: 'fr' },
    console: { info() {}, warn() {}, error() {} },
    setInterval() { return 1; },
    clearInterval() {},
  };
  vm.createContext(context);
  vm.runInContext(fs.readFileSync(path.join(appRoot, 'assets/js/app.js'), 'utf8'), context, {
    filename: 'assets/js/app.js',
  });
  return window;
}

class SeasonTestElement {
  constructor(tagName = 'div') {
    this.tagName = tagName.toUpperCase();
    this.children = [];
    this.attributes = new Map();
    this.listeners = new Map();
    this.dataset = {};
    this.style = {};
    this.className = '';
    this.classList = { contains: () => false, toggle() {} };
    this.hidden = false;
    this.disabled = false;
    this.value = '';
    this._text = '';
  }

  set textContent(value) {
    this._text = String(value ?? '');
    this.children = [];
  }

  get textContent() {
    return this._text + this.children.map((child) => child.textContent).join('');
  }

  append(...nodes) {
    this._text = '';
    this.children.push(...nodes);
  }

  replaceChildren(...nodes) {
    this._text = '';
    this.children = [...nodes];
  }

  setAttribute(name, value) { this.attributes.set(name, String(value)); }
  getAttribute(name) { return this.attributes.get(name) ?? null; }
  addEventListener(type, callback) {
    const listeners = this.listeners.get(type) || [];
    listeners.push(callback);
    this.listeners.set(type, listeners);
  }
  dispatch(type) {
    const event = { type, target: this, currentTarget: this, preventDefault() {} };
    for (const listener of this.listeners.get(type) || []) listener(event);
  }
  querySelectorAll(selector) {
    const className = selector.startsWith('.') ? selector.slice(1) : null;
    const tagName = className ? null : selector.toUpperCase();
    const matches = [];
    const visit = (node) => {
      if (className ? node.className.split(/\s+/).includes(className) : node.tagName === tagName) matches.push(node);
      node.children.forEach(visit);
    };
    this.children.forEach(visit);
    return matches;
  }
}

function loadSeasonSelectorHarness() {
  const nodes = new Map();
  const getNode = (selector) => {
    if (!nodes.has(selector)) nodes.set(selector, new SeasonTestElement(selector === '#episode-season-select' ? 'select' : 'div'));
    return nodes.get(selector);
  };
  const document = {
    querySelector: getNode,
    querySelectorAll: () => [],
    createElement: (tagName) => new SeasonTestElement(tagName),
    addEventListener() {},
  };
  const window = { addEventListener() {}, localStorage: undefined };
  const sourcePath = path.join(appRoot, 'assets/js/app.js');
  let source = fs.readFileSync(sourcePath, 'utf8');
  const playerStart = source.indexOf('  function openPlayer(item) {');
  const playerEnd = source.indexOf('  async function loadCatalogCache(', playerStart);
  assert.ok(playerStart >= 0 && playerEnd > playerStart, 'player function boundaries support a test-only playback spy');
  source = source.slice(0, playerStart)
    + '  function openPlayer(item) { window.__seasonPlayCalls.push(item); }\n\n'
    + source.slice(playerEnd);
  const registration = "  document.addEventListener('DOMContentLoaded', initialize, { once: true });\n})();";
  assert.ok(source.includes(registration), 'app bootstrap marker for test-only instrumentation is present');
  const instrumented = source.replace(registration, "  window.__seasonTestHooks = { bindEvents, initializeCastControls, resetCastSession, orderedSeasonGroups, renderEpisodes, renderSelectedSeasonEpisodes, state };\n" + registration);
  const context = {
    window,
    document,
    URL,
    URLSearchParams,
    navigator: { language: 'fr' },
    console: { info() {}, warn() {}, error() {} },
    setInterval() { return 1; },
    clearInterval() {},
  };
  window.__seasonPlayCalls = [];
  vm.createContext(context);
  vm.runInContext(instrumented, context, { filename: 'assets/js/app.js (season test harness)' });
  window.__seasonTestHooks.state.seasonBySeries ||= new Map();
  return { hooks: window.__seasonTestHooks, getNode, window };
}

test('season selector is keyboard-native, labelled, and announces the filtered episode list', () => {
  const html = fs.readFileSync(path.join(appRoot, 'assets/index.html'), 'utf8');
  const select = html.match(/<select\b(?=[^>]*\bid\s*=\s*(["'])episode-season-select\1)[^>]*>/i);
  assert.ok(select, 'a native select control must be available for keyboard navigation');
  assert.match(html, /<label\b(?=[^>]*\bfor\s*=\s*(["'])episode-season-select\1)[^>]*>\s*Saison\s*<\/label>/i);
  assert.match(select[0], /\baria-controls\s*=\s*(["'])episode-season-episodes\1/i);
  assert.match(select[0], /\baria-describedby\s*=\s*(["'])episode-season-help\1/i);
  assert.match(html, /id\s*=\s*(["'])episode-season-episodes\1[^>]*\baria-live\s*=\s*(["'])polite\2/i);
  assert.match(html, /id\s*=\s*(["'])episode-empty\1[^>]*\brole\s*=\s*(["'])status\2/i);
  assert.match(html, /id\s*=\s*(["'])detail-play\1[^>]*>[\s\S]*?Lire[\s\S]*?<\/button>/i, 'the existing Lire action remains available on series details');
});

test('season selector groups by metadata with path fallback, sorts numerically, filters, remembers selection, and safely plays the chosen episode', () => {
  const { hooks, getNode, window } = loadSeasonSelectorHarness();
  const series = {
    id: 'series:one',
    type: 'series',
    title: 'Série de test',
    grantId: 'parent-grant',
    seasonNumbers: [0, 1, 2, 3],
    children: [
      { title: 'Spécial', seasonNumber: 0, episodeNumber: 1, grantId: 'special-grant', relativePath: 'S00E01 - Special.mkv' },
      { title: 'Numéro de saison prioritaire', seasonNumber: 1, episodeNumber: 10, grantId: 'episode-grant', relativePath: 'Season 2/S02E02 - Later.mkv' },
      { title: 'Premier épisode', seasonNumber: null, episodeNumber: null, relativePath: 'Season 2/S02E01 - First.mkv' },
      { title: 'Dixième épisode via nom', seasonNumber: null, episodeNumber: null, relativePath: 'Season 2/Episode 10 - Last.mkv' },
      { title: '<img src=x onerror=alert(1)>', seasonNumber: null, episodeNumber: null, grantId: 'unknown-grant', relativePath: 'Extras/Behind the scenes.mkv' },
    ],
  };
  hooks.state.selected = series;
  hooks.bindEvents();
  hooks.renderEpisodes(series);

  const selector = getNode('#episode-season-select');
  const episodeContainer = getNode('#episode-season-episodes');
  const empty = getNode('#episode-empty');
  assert.equal(selector.hidden, false);
  assert.deepEqual(selector.children.map((option) => [option.value, option.textContent]), [
    ['0', 'Spéciaux'],
    ['1', 'Saison 1'],
    ['2', 'Saison 2'],
    ['3', 'Saison 3'],
    ['unknown', 'Saison inconnue'],
  ]);
  assert.equal(selector.value, '0', 'specials sort first');
  assert.equal(empty.hidden, true);
  assert.deepEqual(episodeContainer.querySelectorAll('.episode-name').map((node) => node.textContent), ['Spécial']);

  selector.value = '2';
  selector.dispatch('change');
  assert.equal(hooks.state.selected, series, 'changing season keeps the same selected series');
  assert.deepEqual(episodeContainer.querySelectorAll('.episode-name').map((node) => node.textContent), [
    'Premier épisode',
    'Dixième épisode via nom',
  ], 'folder and episode-name fallbacks sort episodes numerically within a season');
  const firstSeasonTwoButton = episodeContainer.querySelectorAll('.episode-button')[0];
  firstSeasonTwoButton.dispatch('click');
  assert.equal(window.__seasonPlayCalls.length, 1);
  assert.equal(window.__seasonPlayCalls[0].grantId, 'parent-grant', 'episode playback inherits the series grant when the episode has no grant id');
  assert.equal(window.__seasonPlayCalls[0].relativePath, 'Season 2/S02E01 - First.mkv');
  assert.equal(firstSeasonTwoButton.getAttribute('aria-label'), 'Épisode 1 : Premier épisode');

  getNode('#detail-play').dispatch('click');
  assert.equal(window.__seasonPlayCalls[1].title, 'Spécial', 'the existing Lire button starts the first playable episode');
  assert.equal(window.__seasonPlayCalls[1].grantId, 'special-grant');
  window.__seasonPlayCalls.length = 0;

  selector.value = '1';
  selector.dispatch('change');
  assert.deepEqual(episodeContainer.querySelectorAll('.episode-name').map((node) => node.textContent), ['Numéro de saison prioritaire'], 'metadata season wins over a conflicting folder/name');
  const metadataEpisode = episodeContainer.querySelectorAll('.episode-button')[0];
  metadataEpisode.dispatch('click');
  assert.equal(window.__seasonPlayCalls.length, 1);
  assert.equal(window.__seasonPlayCalls[0].grantId, 'episode-grant');
  assert.equal(window.__seasonPlayCalls[0].relativePath, 'Season 2/S02E02 - Later.mkv', 'playback retains the original relative path');
  assert.equal(window.__seasonPlayCalls[0].seasonNumber, 1);

  selector.value = 'unknown';
  selector.dispatch('change');
  const unsafeTitle = episodeContainer.querySelectorAll('.episode-name')[0];
  assert.equal(unsafeTitle.textContent, '<img src=x onerror=alert(1)>');
  assert.deepEqual(episodeContainer.querySelectorAll('img'), [], 'untrusted title text is never parsed as HTML');
  const unknownButton = episodeContainer.querySelectorAll('.episode-button')[0];
  unknownButton.dispatch('click');
  assert.equal(window.__seasonPlayCalls[1].grantId, 'unknown-grant');
  assert.equal(window.__seasonPlayCalls[1].relativePath, 'Extras/Behind the scenes.mkv');
  assert.equal(unknownButton.querySelectorAll('.episode-number')[0].textContent, '—', 'an unknown episode number stays unknown instead of becoming episode 00');
  assert.equal(unknownButton.getAttribute('aria-label'), 'Épisode sans numéro : <img src=x onerror=alert(1)>');

  hooks.renderEpisodes(series);
  assert.equal(selector.value, 'unknown', 'season selection is remembered when the same series is reopened');
  assert.deepEqual(episodeContainer.querySelectorAll('.episode-name').map((node) => node.textContent), ['<img src=x onerror=alert(1)>']);
  assert.equal(typeof hooks.state.seasonBySeries.get, 'function', 'the season selection map is available');
  assert.equal(hooks.state.seasonBySeries.get('series:one'), 'unknown', 'the current season is remembered by series id');

  selector.value = '3';
  selector.dispatch('change');
  assert.deepEqual(episodeContainer.children, [], 'an empty indexed season has no stale episode rows');
  assert.equal(empty.hidden, false);
  assert.equal(empty.textContent, 'Aucun épisode indexé pour Saison 3.');
});

test('series with no indexed episodes hides the season control and announces an empty state', () => {
  const { hooks, getNode } = loadSeasonSelectorHarness();
  hooks.renderEpisodes({ id: 'empty-series', type: 'series', children: [] });
  assert.equal(getNode('#episode-season-picker').hidden, true, 'the inaccessible season label/control wrapper is hidden when no seasons exist');
  assert.equal(getNode('#episode-season-select').hidden, true);
  assert.equal(getNode('#episode-empty').hidden, false);
  assert.equal(getNode('#episode-empty').textContent, 'Aucun épisode indexé pour cette série.');
  assert.deepEqual(getNode('#episode-season-episodes').children, []);
});

test('FUSE mount-root helpers accept absolute paths and reject relative, traversal, and control paths', () => {
  const window = loadMediaCenterFallbackHelpers();
  const fuse = window.MediaCenterFuse;
  assert.ok(fuse, 'app exposes the same FUSE path helpers used by the UI');
  assert.equal(fuse.storageKey, 'guuu.media-center.fuse-mount-root.v1');
  assert.equal(fuse.normalizeMountRoot('/mnt/peergos/Media/'), '/mnt/peergos/Media');
  assert.equal(fuse.normalizeMountRoot('C:\\Users\\gamo\\Peergos\\'), 'C:\\Users\\gamo\\Peergos');
  assert.equal(fuse.normalizeMountRoot('/'), '/');
  assert.equal(fuse.normalizeGrantPath('/Preview/'), 'Preview');
  assert.equal(fuse.normalizeGrantPath('/'), '');
  for (const value of ['//Preview', '/Preview/..', '/Preview\\secret', `/Preview\u0001`]) {
    assert.equal(fuse.normalizeGrantPath(value), null, `unsafe grant path was accepted: ${JSON.stringify(value)}`);
  }
  for (const value of ['relative/mount', 'C:relative', '/mnt/../etc', '/mnt/Media/..', `/mnt/Media\u0001`]) {
    assert.equal(fuse.normalizeMountRoot(value), null, `unsafe mount root was accepted: ${JSON.stringify(value)}`);
  }
});

test('FUSE relative media paths reject absolute paths, traversal, empty segments, controls, and backslashes', () => {
  const fuse = loadMediaCenterFallbackHelpers().MediaCenterFuse;
  assert.equal(fuse.normalizeRelativePath('Films/Feature Name.mkv'), 'Films/Feature Name.mkv');
  for (const value of ['', '/etc/passwd', '../outside.mkv', 'Films/../../outside.mkv', 'Films//movie.mkv', 'Films\\movie.mkv', `Films/movie\u007f.mkv`]) {
    assert.equal(fuse.normalizeRelativePath(value), null, `unsafe media path was accepted: ${JSON.stringify(value)}`);
  }
});

test('FUSE final-path composition preserves relative segments and uses the mount-root separator', () => {
  const fuse = loadMediaCenterFallbackHelpers().MediaCenterFuse;
  assert.equal(fuse.buildLocalPath('/mnt/peergos', 'Films/Season 1/Movie.mkv'), '/mnt/peergos/Films/Season 1/Movie.mkv');
  assert.equal(fuse.buildLocalPath('C:\\Peergos\\Drive', 'Films/Season 1/Movie.mkv'), 'C:\\Peergos\\Drive\\Films\\Season 1\\Movie.mkv');
  assert.equal(fuse.buildLocalPath('/mnt/peergos', 'synthetic-unsupported-codec.mkv', '/Preview'), '/mnt/peergos/Preview/synthetic-unsupported-codec.mkv');
  assert.equal(fuse.buildLocalPath('C:\\Peergos\\Drive', 'synthetic-unsupported-codec.mkv', '/Preview'), 'C:\\Peergos\\Drive\\Preview\\synthetic-unsupported-codec.mkv');
  assert.equal(fuse.buildLocalPath('/mnt/peergos', '../outside.mkv'), null);
  assert.equal(fuse.buildLocalPath('relative', 'Films/Movie.mkv'), null);
  assert.equal(fuse.buildLocalPath('/mnt/peergos', 'movie.mkv', '/Preview/..'), null);
});

test('mount-root persistence uses only injected local storage and never the Peergos API', () => {
  const calls = [];
  const fuse = loadMediaCenterFallbackHelpers(calls).MediaCenterFuse;
  const values = new Map();
  const storage = {
    getItem(key) { return values.has(key) ? values.get(key) : null; },
    setItem(key, value) { values.set(key, String(value)); },
    removeItem(key) { values.delete(key); },
  };

  const saved = fuse.saveMountRoot('/mnt/peergos/Media/', storage);
  assert.equal(saved.ok, true);
  assert.equal(saved.mountRoot, '/mnt/peergos/Media');
  assert.equal(saved.persisted, true);
  assert.equal(values.get('guuu.media-center.fuse-mount-root.v1'), '/mnt/peergos/Media');
  const loaded = fuse.loadMountRoot(storage);
  assert.equal(loaded.mountRoot, '/mnt/peergos/Media');
  assert.equal(loaded.invalidStored, false);

  const rejected = fuse.saveMountRoot('/mnt/../etc', storage);
  assert.equal(rejected.ok, false);
  assert.equal(values.get('guuu.media-center.fuse-mount-root.v1'), '/mnt/peergos/Media');
  values.set('guuu.media-center.fuse-mount-root.v1', '../outside');
  assert.equal(fuse.loadMountRoot(storage).invalidStored, true);
  assert.deepEqual(calls, [], 'saving/loading the mount root must not issue API requests');
});

test('media error details distinguish unsupported source, network, decode, abort, and unknown errors', () => {
  const playback = loadMediaCenterFallbackHelpers().MediaCenterPlayback;
  assert.ok(playback, 'app exposes the error details used by the player handler');
  const unsupported = playback.errorDetails(4);
  assert.equal(unsupported.kind, 'unsupported');
  assert.equal(unsupported.showFallback, true);
  assert.match(unsupported.message, /format|codec|navigateur/i);
  const network = playback.errorDetails(2);
  assert.equal(network.kind, 'network');
  assert.equal(network.showFallback, false);
  assert.match(network.message, /r[eé]seau|charg|connexion/i);
  const decode = playback.errorDetails(3);
  assert.equal(decode.kind, 'decode');
  assert.equal(decode.showFallback, false);
  assert.match(decode.message, /d[eé]cod|fichier|corromp/i);
  assert.equal(playback.errorDetails(1).kind, 'aborted');
  assert.equal(playback.errorDetails(0).kind, 'unknown');
});

test('media file URLs allow the page origin and configured preview API origin only', () => {
  const resolve = loadMediaCenterFallbackHelpers().MediaCenterPlayback.resolveTrustedFileUrl;
  assert.equal(typeof resolve, 'function', 'app exposes the URL allowlist used before loading media');

  const pageHref = 'https://guuu.fr/';
  const mediaPath = '/peergos-api/v0/folder/preview-readonly/Film.mkv';
  const sameOrigin = 'https://guuu.fr/peergos-api/v0/folder/preview-readonly/Film.mkv';
  const previewApiBase = 'https://api.guuu.fr/peergos-api/v0';
  const apiMediaUrl = 'https://api.guuu.fr/peergos-api/v0/folder/preview-readonly/Film.mkv';

  assert.equal(resolve(mediaPath, pageHref, ''), sameOrigin, 'same-origin file URLs remain the default');
  assert.equal(resolve(mediaPath, pageHref, undefined), sameOrigin, 'an absent API config still permits relative same-origin URLs');
  assert.equal(resolve(apiMediaUrl, pageHref, ''), '', 'a cross-origin API is rejected until explicitly configured');
  assert.equal(resolve(apiMediaUrl, pageHref, previewApiBase), apiMediaUrl, 'the configured preview API origin is trusted');
  assert.equal(resolve('https://media-attacker.example/Film.mkv', pageHref, previewApiBase), '', 'unconfigured third-party hosts are rejected');
  assert.equal(resolve('https://user:secret@api.guuu.fr/Film.mkv', pageHref, previewApiBase), '', 'credential-bearing URLs are rejected');
  assert.equal(resolve('javascript:alert(1)', pageHref, previewApiBase), '', 'non-HTTP schemes are rejected');
});

test('player errors stop progress polling without overwriting the saved position', () => {
  const app = fs.readFileSync(path.join(appRoot, 'assets/js/app.js'), 'utf8');
  const handler = app.match(/player\.onerror\s*=\s*\(\)\s*=>\s*\{([\s\S]*?)\n\s*\};/);
  assert.ok(handler, 'player error handler must be present');

  const savedProgress = { items: { 'preview-readonly/Film.mkv': { positionSeconds: 73, durationSeconds: 120, completed: false } } };
  const state = { progress: savedProgress, progressTimer: 41, activeView: 'player' };
  const player = { error: { code: 4 }, currentTime: 0 };
  const clearedTimers = [];
  let persistCalls = 0;
  const playerMessages = [];
  let fallbackCalls = 0;
  let hideFallbackCalls = 0;
  let currentSession = true;
  const context = {
    state,
    player,
    castSource: null,
    isCurrentPlayerSession() { return currentSession; },
    window: {
      clearInterval(timer) { clearedTimers.push(timer); },
      MediaCenterPlayback: { errorDetails: () => ({ message: 'Codec non pris en charge.', showFallback: true }) },
    },
    showPlayerMessage(message) { playerMessages.push(message); },
    showCodecFallback() { fallbackCalls += 1; },
    hideCodecFallback() { hideFallbackCalls += 1; },
    persistProgress() { persistCalls += 1; state.progress = { items: {} }; },
  };

  const runHandler = () => vm.runInNewContext(`(() => {${handler[1]}})()`, context);
  runHandler();
  assert.deepEqual(clearedTimers, [41], 'the periodic persistence interval must stop on playback error');
  assert.equal(state.progressTimer, null, 'the stopped interval handle must be cleared');
  assert.equal(state.progress.items['preview-readonly/Film.mkv'].positionSeconds, 73, 'an error at time zero must preserve the previous saved position');
  assert.equal(persistCalls, 0, 'the error handler must not persist a reset position');

  state.progressTimer = 52;
  currentSession = false;
  runHandler();
  assert.deepEqual(clearedTimers, [41], 'an old item error cannot clear the current player timer');
  assert.equal(state.progressTimer, 52);
  assert.equal(playerMessages.length, 1, 'a stale error cannot replace the current player notice');
  assert.equal(fallbackCalls, 1, 'a stale error cannot open the codec fallback');
  assert.equal(hideFallbackCalls, 0);

  currentSession = true;
  state.activeView = 'home';
  runHandler();
  assert.deepEqual(clearedTimers, [41], 'an off-screen player error cannot clear polling state');
  assert.equal(state.progressTimer, 52);
  assert.equal(playerMessages.length, 1, 'an off-screen player error is ignored');
  assert.equal(fallbackCalls, 1);
});

test('fallback controls are named, announced, manually copyable, and keep native HTML5 playback', () => {
  const html = fs.readFileSync(path.join(appRoot, 'assets/index.html'), 'utf8');
  const app = fs.readFileSync(path.join(appRoot, 'assets/js/app.js'), 'utf8');
  const fallbackPanel = html.match(/<section\b(?=[^>]*\bid\s*=\s*(["'])codec-fallback\1)[^>]*>/i);
  assert.ok(fallbackPanel, 'codec recovery must be grouped in a named section');
  assert.match(fallbackPanel[0], /aria-labelledby\s*=\s*(["'])codec-fallback-title\1/i);
  assert.match(html, /id\s*=\s*(["'])codec-fallback-title\1/i);
  assert.match(fallbackPanel[0], /\bhidden\b/, 'codec recovery must remain hidden before an unsupported-source error');
  const video = html.match(/<video\b(?=[^>]*\bid\s*=\s*(["'])video-player\1)[^>]*>/i);
  assert.ok(video);
  assert.match(video[0], /\bcontrols\b/);
  assert.match(video[0], /\bplaysinline\b/);
  assert.match(html, /id\s*=\s*(["'])fuse-mount-root\1/);
  assert.match(html, /<label\b[^>]*\bfor\s*=\s*(["'])fuse-mount-root\1[^>]*>/i);
  const copyButton = html.match(/<button\b(?=[^>]*\bid\s*=\s*(["'])copy-fuse-path\1)[^>]*>[\s\S]*?<\/button\s*>/i);
  assert.ok(copyButton, 'an accessible local-path copy button must exist');
  assert.match(copyButton[0].replace(/<[^>]*>/g, ' '), /copier.*chemin/i);
  assert.match(html, /id\s*=\s*(["'])fuse-path-output\1[^>]*\breadonly\b/i);
  assert.match(html, /aria-live\s*=\s*(["'])polite\1/i);
  assert.match(html, /ne peut pas lancer une application de bureau/i);
  assert.match(html, /VLC ou MPV/i);
  assert.match(app, /window\.navigator\s*&&\s*window\.navigator\.clipboard/);
  assert.match(app, /clipboard\.writeText\(path\)/);
  assert.match(app, /\.select\(\)|\.setSelectionRange\(/);
  assert.match(app, /mediaPath\(|relativePath/);
  assert.match(app, /onpause\s*=|ontimeupdate\s*=/);
  assert.match(app, /player\.append\(track\)/, 'subtitle tracks must continue to be attached to HTML5 media');
  assert.match(app, /if\s*\(details\.showFallback\)\s*showCodecFallback\(\)/, 'the recovery panel is selected by the dedicated unsupported-source error result');
  assert.match(app, /kind === ['"]unsupported['"]|MEDIA_ERR_SRC_NOT_SUPPORTED/);
});

test('Peergos player offers explicit private pairing and keeps native remote playback disabled', () => {
  const html = fs.readFileSync(path.join(appRoot, 'assets/index.html'), 'utf8');
  const app = fs.readFileSync(path.join(appRoot, 'assets/js/app.js'), 'utf8');
  const castButton = html.match(/<button\b(?=[^>]*\bid\s*=\s*(["'])player-cast\1)[^>]*>/i)?.[0];
  assert.ok(castButton, 'the player exposes a Cast status control');
  assert.match(castButton, /\bdisabled(?:\s|>)/i, 'pairing is disabled until the player capability is checked');
  assert.match(castButton, /aria-expanded=["']false["']/i, 'the pairing panel starts collapsed');
  assert.match(castButton, /aria-controls=["']cast-panel["']/i, 'the control identifies its pairing panel');
  assert.match(castButton, /\baria-describedby\s*=\s*(["'])player-cast-help\1/i, 'the control points to its explanation');

  const castHelp = html.match(/<p\b(?=[^>]*\bid\s*=\s*(["'])player-cast-help\1)[^>]*>([\s\S]*?)<\/p\s*>/i);
  assert.ok(castHelp, 'the explanation is present and visible in the player');
  const helpText = castHelp[2].replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
  assert.match(helpText, /navigateur compatible/i);
  assert.match(helpText, /Aucun grant ni URL privée n’est transmis/i);
  assert.match(helpText, /lecture locale reste disponible/i);
  assert.match(html, /id=["']cast-source-verified["'][^>]*type=["']checkbox["']/i, 'the user explicitly confirms the fingerprint');
  assert.match(html, /id=["']cast-start["'][^>]*disabled/i, 'transmission starts disabled');
  assert.match(html, /id=["']cast-stop["']/i, 'the user can stop and clear the session');
  assert.match(app, /castSource\.start\(media, castFingerprint\)/, 'the confirmed fingerprint is passed to the private session');
  assert.match(app, /resetCastSession\('', true\)/, 'leaving the player clears the pairing');

  const video = pageElementOpeningTag('video-player');
  const audio = pageElementOpeningTag('audio-player');
  for (const tag of [video, audio]) {
    assert.match(tag, /\bcontrols(?:\s|>)/i, 'media keeps native controls');
    assert.match(tag, /\bdisableRemotePlayback(?:\s|>)/i, 'media disables native remote playback');
    assert.equal(pageElementAttribute(tag, 'controlslist'), 'noremoteplayback');
    assert.equal(pageElementAttribute(tag, 'x-webkit-airplay'), 'deny');
    assert.equal(pageElementAttribute(tag, 'preload'), 'metadata');
  }
  assert.match(video, /\bplaysinline(?:\s|>)/i, 'video retains inline playback');
  assert.doesNotMatch(audio, /\bplaysinline(?:\s|>)/i, 'audio does not gain an inapplicable video-only attribute');

  const scriptSources = [...html.matchAll(/<script\b[^>]*\bsrc\s*=\s*(["'])(.*?)\1/gi)].map((match) => match[2]);
  assert.ok(scriptSources.every((src) => !/^https?:\/\//i.test(src)), 'the app loads no remote scripts or SDKs');
  assert.doesNotMatch(html, /gstatic\.com|cast_sender\.js|smartview|msf-2\.0/i, 'Google and Samsung SDKs are not embedded');
  assert.doesNotMatch(app, /webkitShowPlaybackTargetPicker|chrome\.cast|cast\.framework|msf\.search|\.remote\.prompt/i, 'no picker or SDK handler can transmit the grant route');
  assert.match(app, /player\.onpause\s*=/, 'local pause continues to checkpoint progress');
  assert.match(app, /player\.ontimeupdate\s*=/, 'local playback continues periodic progress updates');
  assert.match(app, /player\.append\(track\)/, 'VTT subtitles remain attached to local video playback');
});

test('cast source requires an explicit fingerprint confirmation and clears the session on stop', async () => {
  const { hooks, getNode, window } = loadSeasonSelectorHarness();
  const calls = [];
  const fingerprint = 'a'.repeat(64);
  let finishStart;
  window.location = { href: 'https://sandbox.guuu.fr/modules/peergos-mediacenter/assets/index.html?pgi=' + 'b'.repeat(32) };
  window.navigator = { serviceWorker: { controller: { scriptURL: 'https://sandbox.guuu.fr/guuu-sw-sandbox.js' } } };
  window.isSecureContext = true;
  window.crypto = { subtle: {} };
  window.RTCPeerConnection = function () {};
  getNode('#video-player').captureStream = () => ({});
  getNode('#cast-panel').hidden = true;
  window.GuuuCast = { Source: class {
    async createOffer() { calls.push('offer'); return 'offer'; }
    async acceptAnswer(answer) { calls.push(['answer', answer]); return fingerprint; }
    start(media, verified) {
      calls.push(['start', media, verified]);
      return new Promise((resolve) => { finishStart = resolve; });
    }
    stop() { calls.push('stop'); }
  } };
  const tick = () => new Promise((resolve) => setImmediate(resolve));
  hooks.initializeCastControls();
  assert.equal(getNode('#cast-receiver-url').value, 'https://guuu.fr/guuu-cast/');
  getNode('#player-cast').dispatch('click');
  assert.equal(getNode('#cast-panel').hidden, false);
  getNode('#cast-create-offer').dispatch('click');
  await tick();
  assert.equal(getNode('#cast-offer').value, 'offer');
  getNode('#cast-answer').value = 'answer';
  getNode('#cast-answer').dispatch('input');
  getNode('#cast-import-answer').dispatch('click');
  await tick();
  assert.equal(getNode('#cast-source-fingerprint').textContent, fingerprint);
  getNode('#cast-start').dispatch('click');
  assert.deepEqual(calls, ['offer', ['answer', 'answer']], 'no transmission without confirmation');
  getNode('#cast-source-verified').checked = true;
  getNode('#cast-source-verified').dispatch('change');
  getNode('#cast-start').dispatch('click');
  await tick();
  assert.equal(calls[2][0], 'start');
  assert.equal(calls[2][2], fingerprint);
  getNode('#cast-stop').dispatch('click');
  assert.equal(calls[3], 'stop');
  assert.equal(getNode('#cast-offer').value, '');
  assert.equal(getNode('#cast-answer').value, '');
  assert.equal(getNode('#cast-source-fingerprint').textContent, '');
  finishStart();
  await tick();
  assert.match(getNode('#cast-status').textContent, /arrêtée/);
});

test('receiver asks for consent and fingerprint before attaching any stream', async () => {
  const nodes = new Map();
  const getNode = (selector) => {
    if (!nodes.has(selector)) nodes.set(selector, new SeasonTestElement());
    return nodes.get(selector);
  };
  const video = getNode('#receiver-video');
  video.pause = () => {};
  video.play = async () => {};
  const calls = [];
  const fingerprint = 'c'.repeat(64);
  const stream = {};
  const window = {
    isSecureContext: true, crypto: { subtle: {} }, RTCPeerConnection: function () {},
    addEventListener() {},
    GuuuCast: { Receiver: class {
      constructor(options) { this.options = options; }
      async acceptOffer(offer) { calls.push(['offer', offer]); return { answer: 'answer', fingerprint }; }
      async confirm(value) { calls.push(['confirm', value]); this.options.onStream(stream); }
      stop() { calls.push('stop'); }
    } },
  };
  const context = { window, document: { querySelector: getNode } };
  vm.runInNewContext(fs.readFileSync(path.join(appRoot, 'assets/js/cast-receiver.js'), 'utf8'), context);
  const tick = () => new Promise((resolve) => setImmediate(resolve));
  getNode('#receiver-offer').value = 'offer';
  getNode('#receiver-offer').dispatch('input');
  getNode('#receiver-accept').dispatch('click');
  assert.equal(calls.length, 0, 'preparation requires consent');
  getNode('#receiver-consent').checked = true;
  getNode('#receiver-consent').dispatch('change');
  getNode('#receiver-accept').dispatch('click');
  await tick();
  assert.deepEqual(calls, [['offer', 'offer']]);
  assert.equal(getNode('#receiver-fingerprint').textContent, fingerprint);
  assert.equal(video.srcObject, null);
  getNode('#receiver-confirm').dispatch('click');
  assert.equal(calls.length, 1, 'no stream before fingerprint verification');
  getNode('#receiver-verified').checked = true;
  getNode('#receiver-verified').dispatch('change');
  getNode('#receiver-confirm').dispatch('click');
  await tick();
  assert.equal(calls[1][1], fingerprint);
  assert.equal(video.srcObject, stream);
  getNode('#receiver-stop').dispatch('click');
  assert.equal(video.srcObject, null);
  assert.equal(getNode('#receiver-answer').value, '');
  assert.equal(getNode('#receiver-fingerprint').textContent, '');
  assert.equal(calls[2], 'stop');
});

test('scanner indexes only the named synthetic unsupported-codec fixture for playback error testing', async () => {
  const fixture = 'synthetic-unsupported-codec.mkv';
  const window = loadBrowserScript('assets/js/peergos-client.js', async (url) => {
    const request = decodeURIComponent(String(url));
    if (request === '/peergos-api/v0/folder/preview-readonly/') {
      return jsonResponse({ files: [fixture], subFolders: [] });
    }
    return jsonResponse({}, 404);
  });
  vm.runInContext(fs.readFileSync(path.join(appRoot, 'assets/js/scanner.js'), 'utf8'), vm.createContext({ window, console, URL, URLSearchParams, encodeURIComponent, decodeURIComponent }));
  const records = await window.MediaScanner.scan(window.PeergosClient, [{ grantId: 'preview-readonly', stale: false, path: '/Preview' }]);
  assert.equal(records.length, 1);
  assert.equal(records[0].title, 'synthetic-unsupported-codec');
  assert.equal(records[0].relativePath, 'synthetic-unsupported-codec.mkv', 'scanner paths are relative to the granted folder');
  assert.equal(records[0].type, 'movie');
  assert.deepEqual(Array.from(records[0].subtitles), []);
});

function progressPersistenceElement() {
  const classes = new Set();
  return {
    textContent: '',
    hidden: true,
    disabled: false,
    dataset: {},
    style: {
      setProperty(name, value) { this[name] = String(value); },
      removeProperty(name) { const previous = this[name] || ''; delete this[name]; return previous; },
      getPropertyValue(name) { return this[name] || ''; },
    },
    classList: {
      add(value) { classes.add(value); },
      remove(value) { classes.delete(value); },
      contains(value) { return classes.has(value); },
      toggle(value, force) {
        if (force === undefined ? !classes.has(value) : force) classes.add(value);
        else classes.delete(value);
        return classes.has(value);
      },
    },
    currentTime: 0,
    duration: 120,
    ended: false,
    paused: true,
    children: [],
    addEventListener() {},
    append(...nodes) { this.children.push(...nodes); },
    replaceChildren(...nodes) { this.children = [...nodes]; },
    querySelectorAll() { return []; },
    setAttribute() {},
    removeAttribute() {},
    load() {},
    pause() { this.paused = true; },
    play() { this.paused = false; return Promise.resolve(); },
    focus() { this.focused = true; },
  };
}

function loadProgressPersistenceHarness() {
  const elements = new Map();
  const document = {
    documentElement: { lang: '', dataset: {}, style: {} },
    querySelector(selector) {
      if (!elements.has(selector)) {
        const element = progressPersistenceElement();
        if (selector === '#retry-progress-state') element.hidden = false;
        elements.set(selector, element);
      }
      return elements.get(selector);
    },
    querySelectorAll() { return []; },
    createElement() { return progressPersistenceElement(); },
    addEventListener() {},
  };
  const window = {
    HTMLMediaElement: { MEDIA_ERR_ABORTED: 1, MEDIA_ERR_NETWORK: 2, MEDIA_ERR_DECODE: 3, MEDIA_ERR_SRC_NOT_SUPPORTED: 4 },
    crypto: webcrypto,
    MediaCenterPlayback: {
      resolveTrustedFileUrl(value) { return value; },
      errorDetails() { return { message: 'synthetic playback error', showFallback: false }; },
    },
    PEERGOS_API_BASE: '/peergos-api/v0',
    location: { href: 'https://guuu.test/', search: '' },
    addEventListener() {},
    scrollTo() {},
    clearInterval() {},
    setInterval() { return 1; },
  };
  const bootstrap = "  document.addEventListener('DOMContentLoaded', initialize, { once: true });\n})();";
  let source = fs.readFileSync(path.join(appRoot, 'assets/js/app.js'), 'utf8');
  assert.ok(source.includes(bootstrap), 'application bootstrap marker supports private progress-state instrumentation');
  source = source.replace(bootstrap, [
    '  window.__progressPersistenceTestHooks = { state, loadProgress, persistProgress, captureActiveProgress, retryProgressState, progressData, prepareProgressKeys, getProgressStorageKey, renderHome, openPlayer, reconcileActivePlayerProgress };',
    bootstrap,
  ].join('\n'));
  const context = {
    window,
    document,
    navigator: { language: 'fr' },
    URL,
    URLSearchParams,
    console: { info() {}, warn() {}, error() {} },
    setInterval() { return 1; },
    clearInterval() {},
    setTimeout,
    clearTimeout,
    TextEncoder,
    Date,
  };
  vm.createContext(context);
  vm.runInContext(source, context, { filename: 'assets/js/app.js (progress persistence harness)' });
  return {
    hooks: window.__progressPersistenceTestHooks,
    window,
    elements,
    getElement(selector) { return document.querySelector(selector); },
  };
}

function progressSnapshot(value) {
  return JSON.parse(JSON.stringify(value));
}

async function prepareProgressTestItems(hooks, items) {
  hooks.state.items = items;
  const grantIds = [...new Set(items.map((item) => item.grantId).filter(Boolean))];
  hooks.state.grants = grantIds.map((grantId) => ({ grantId, stale: false }));
  hooks.state.catalogCoversActiveGrants = true;
  await hooks.prepareProgressKeys(items);
  return items.map((item) => hooks.getProgressStorageKey(item));
}

function resumeRowEntries(row) {
  return row.children.map((card) => {
    const details = card.children[0];
    const poster = details.children.find((child) => child.className === 'poster-wrap');
    const info = details.children.find((child) => child.className === 'card-info');
    const labels = info.children.find((child) => child.className === 'card-labels');
    const fill = poster.children.find((child) => child.className === 'progress-fill');
    return {
      title: labels.children[0].textContent,
      summary: labels.children[1].textContent,
      width: fill.style.width,
    };
  });
}

test('Media Center playback progress is stable within a grant and isolated across grants', async () => {
  const { hooks, getElement } = loadProgressPersistenceHarness();
  const sharedPath = 'Music/shared-track.m4a';
  const itemA = { type: 'music', title: 'Track from A', grantId: 'grant-a-secret', mediaPath: sharedPath };
  const itemB = { type: 'music', title: 'Track from B', grantId: 'grant-b-secret', mediaPath: sharedPath };
  const [keyA, keyB] = await prepareProgressTestItems(hooks, [itemA, itemB]);

  assert.equal(typeof keyA, 'string');
  assert.equal(typeof keyB, 'string');
  assert.notEqual(keyA, keyB, 'the same relative path under different grants gets different storage keys');
  assert.equal(hooks.getProgressStorageKey({ ...itemA }), keyA, 'a new object for the same grant and media gets the stable key');

  const writes = [];
  hooks.state.progress = { items: {} };
  hooks.state.progressReady = true;
  hooks.state.client = {
    async writeData(name, value) { writes.push({ name, value: progressSnapshot(value) }); },
  };
  await hooks.persistProgress(itemA, { currentTime: 24, duration: 120, ended: false });
  await hooks.persistProgress(itemB, { currentTime: 60, duration: 120, ended: false });

  assert.deepEqual(Object.keys(hooks.state.progress.items).sort(), [keyA, keyB].sort());
  assert.equal(hooks.state.progress.items[keyA].positionSeconds, 24);
  assert.equal(hooks.state.progress.items[keyB].positionSeconds, 60);
  assert.ok(writes.length >= 2);
  const serializedWrites = JSON.stringify(writes);
  assert.doesNotMatch(serializedWrites, /grant-a-secret|grant-b-secret/);
  assert.doesNotMatch(serializedWrites, /https?:\/\/|\/peergos-api\/v0\/folder\//);

  hooks.renderHome();
  const cardsByTitle = new Map(resumeRowEntries(getElement('#continue-row')).map((entry) => [entry.title, entry]));
  assert.equal(cardsByTitle.get('Track from A').width, '20%');
  assert.equal(cardsByTitle.get('Track from B').width, '50%');
});

test('Media Center reads a legacy path-only checkpoint when exactly one active grant owns that path', async () => {
  const { hooks, getElement } = loadProgressPersistenceHarness();
  const item = { type: 'music', title: 'Legacy track', grantId: 'legacy-grant', mediaPath: 'Music/legacy.m4a' };
  await prepareProgressTestItems(hooks, [item]);
  hooks.state.catalogCoversActiveGrants = false;
  hooks.state.progress = {
    items: {
      [item.mediaPath]: { positionSeconds: 60, durationSeconds: 120, updatedAt: 1, completed: false },
    },
  };

  hooks.renderHome();
  const entries = resumeRowEntries(getElement('#continue-row'));
  assert.equal(entries.length, 1);
  assert.deepEqual(entries[0], { title: 'Legacy track', summary: '1 min vus', width: '50%' });
});

test('Media Center allows legacy progress for a uniquely owned path in a complete multi-grant catalogue', async () => {
  const { hooks, getElement } = loadProgressPersistenceHarness();
  const itemA = { type: 'music', title: 'Unique legacy track', grantId: 'legacy-owner', mediaPath: 'Music/unique.m4a' };
  const itemB = { type: 'movie', title: 'Other grant', grantId: 'other-grant', mediaPath: 'Films/other.mkv' };
  await prepareProgressTestItems(hooks, [itemA, itemB]);
  hooks.state.progress = {
    items: {
      [itemA.mediaPath]: { positionSeconds: 30, durationSeconds: 120, updatedAt: 1, completed: false },
    },
  };

  hooks.renderHome();
  const entries = resumeRowEntries(getElement('#continue-row'));
  assert.deepEqual(entries.map((entry) => entry.title), ['Unique legacy track']);
  assert.equal(entries[0].width, '25%');
});

test('Media Center refuses legacy path-only progress when a multi-grant catalogue is incomplete', async () => {
  const { hooks, getElement } = loadProgressPersistenceHarness();
  const item = { type: 'music', title: 'Possibly ambiguous', grantId: 'visible-grant', mediaPath: 'Music/incomplete-catalogue.m4a' };
  await prepareProgressTestItems(hooks, [item]);
  hooks.state.grants.push({ grantId: 'unscanned-grant', stale: false });
  hooks.state.catalogCoversActiveGrants = false;
  hooks.state.progress = {
    items: {
      [item.mediaPath]: { positionSeconds: 30, durationSeconds: 120, updatedAt: 1, completed: false },
    },
  };

  hooks.renderHome();
  assert.equal(getElement('#continue-row').children.length, 0, 'an incomplete multi-grant catalogue cannot establish a unique legacy owner');
});

test('Media Center ignores a legacy path-only checkpoint when two grants share the path', async () => {
  const { hooks, getElement } = loadProgressPersistenceHarness();
  const sharedPath = 'Music/legacy-shared.m4a';
  const items = [
    { type: 'music', title: 'Legacy A', grantId: 'legacy-grant-a', mediaPath: sharedPath },
    { type: 'music', title: 'Legacy B', grantId: 'legacy-grant-b', mediaPath: sharedPath },
  ];
  await prepareProgressTestItems(hooks, items);
  hooks.state.progress = {
    items: {
      [sharedPath]: { positionSeconds: 60, durationSeconds: 120, updatedAt: 1, completed: false },
    },
  };

  hooks.renderHome();
  assert.equal(getElement('#continue-row').children.length, 0, 'ambiguous legacy progress is not attributed to either grant');
  assert.equal(getElement('#continue-section').hidden, true);
});

test('Media Center loadedmetadata and delayed reconciliation use the selected grant scoped key', async () => {
  const { hooks, getElement } = loadProgressPersistenceHarness();
  const sharedPath = 'Film/shared.mkv';
  const itemA = { type: 'movie', title: 'Film A', grantId: 'player-grant-a', mediaPath: sharedPath };
  const itemB = { type: 'movie', title: 'Film B', grantId: 'player-grant-b', mediaPath: sharedPath };
  const [keyA, keyB] = await prepareProgressTestItems(hooks, [itemA, itemB]);
  hooks.state.progressReady = true;
  hooks.state.progress = {
    items: {
      [keyA]: { positionSeconds: 18, durationSeconds: 120, updatedAt: 1, completed: false },
      [keyB]: { positionSeconds: 66, durationSeconds: 120, updatedAt: 2, completed: false },
    },
  };
  hooks.state.client = {
    fileUrl(grantId, path) { return `https://guuu.test/peergos-api/v0/folder/${grantId}/${path}`; },
    async writeData() { return 200; },
  };

  const video = getElement('#video-player');
  video.hidden = false;
  video.currentTime = 5;
  video.duration = 120;
  hooks.state.activeMedia = itemB;
  hooks.reconcileActivePlayerProgress();
  assert.equal(video.currentTime, 66, 'late reconciliation restores the checkpoint for the active grant');

  video.currentTime = 0;
  hooks.openPlayer(itemB);
  assert.equal(typeof video.onloadedmetadata, 'function');
  video.onloadedmetadata();
  assert.equal(video.currentTime, 66, 'loadedmetadata restores the same grant-scoped checkpoint');
  video.onplay();

  video.currentTime = 41;
  hooks.state.activeMedia = itemA;
  hooks.captureActiveProgress();
  hooks.state.activeMedia = itemB;
  video.currentTime = 66;
  hooks.captureActiveProgress();
  assert.equal(hooks.state.progress.items[keyA].positionSeconds, 41, 'capture before switching items writes under the outgoing grant key');
  assert.equal(hooks.state.progress.items[keyB].positionSeconds, 66, 'the incoming grant keeps its own checkpoint');
});

test('Media Center refuses new path-only progress writes without Web Crypto', async () => {
  const { hooks, window } = loadProgressPersistenceHarness();
  const item = { type: 'music', title: 'No crypto', grantId: 'no-crypto-grant', mediaPath: 'Music/no-crypto.m4a' };
  window.crypto = null;
  hooks.state.items = [item];
  hooks.state.grants = [{ grantId: item.grantId, stale: false }];
  await hooks.prepareProgressKeys([item]).catch(() => false);
  assert.equal(hooks.getProgressStorageKey(item), null);
  hooks.state.progressReady = true;
  hooks.state.progress = { items: {} };
  let writeCount = 0;
  hooks.state.client = { async writeData() { writeCount += 1; } };

  await hooks.persistProgress(item, { currentTime: 30, duration: 120, ended: false });
  assert.equal(writeCount, 0);
  assert.deepEqual(hooks.state.progress.items, {}, 'the path-only key is not used as a fallback for new writes');
});

test('Media Center progress remains fail-closed after network, HTTP, JSON, or shape read errors', async (t) => {
  const failures = [
    ['network failure', async () => { throw new Error('network unavailable'); }],
    ['HTTP 503', async () => { throw Object.assign(new Error('HTTP 503'), { status: 503 }); }],
    ['invalid JSON', async () => { throw new SyntaxError('Unexpected token in JSON'); }],
    ['missing items object', async () => ({})],
    ['invalid JSON shape', async () => ({ items: [] })],
    ['null items value', async () => ({ items: null })],
  ];

  for (const [label, createResult] of failures) {
    await t.test(label, async () => {
      const { hooks, elements } = loadProgressPersistenceHarness();
      const item = { grantId: 'fail-closed-grant', mediaPath: 'Film/test.mkv' };
      await prepareProgressTestItems(hooks, [item]);
      const puts = [];
      hooks.state.client = {
        readData: createResult,
        async writeData(name, value) { puts.push({ name, value: progressSnapshot(value) }); },
      };
      const loaded = await hooks.loadProgress();
      assert.equal(loaded, false, `${label} must keep the store unavailable`);
      assert.equal(hooks.state.progressReady, false);
      assert.equal(elements.get('#progress-state-warning').hidden, false, 'the persistence warning remains visible');
      assert.equal(elements.get('#retry-progress-state').hidden, false, 'Retry stays visible with the warning');
      assert.equal(elements.get('#retry-progress-state').disabled, false, 'Retry is available after a read failure');

      hooks.state.activeMedia = item;
      await hooks.persistProgress(hooks.state.activeMedia, { currentTime: 23, duration: 120, ended: false });
      assert.equal(puts.length, 0, 'a failed read must never trigger a replacement PUT');
    });
  }
});

test('Media Center accepts a 404 as a new empty progress store and saves its first checkpoint', async () => {
  const { hooks, elements } = loadProgressPersistenceHarness();
  const item = { grantId: 'new-progress-grant', mediaPath: 'Film/new.mkv' };
  const [key] = await prepareProgressTestItems(hooks, [item]);
  const puts = [];
  hooks.state.client = {
    async readData() { return null; },
    async writeData(name, value) { puts.push({ name, value: progressSnapshot(value) }); },
  };

  assert.equal(await hooks.loadProgress(), true);
  assert.equal(hooks.state.progressReady, true);
  assert.equal(elements.get('#progress-state-warning').hidden, true);
  hooks.state.activeMedia = item;
  await hooks.persistProgress(hooks.state.activeMedia, { currentTime: 19, duration: 120, ended: false });

  assert.equal(puts.length, 1);
  assert.equal(puts[0].name, 'watch-progress.json');
  assert.equal(puts[0].value.items[key].positionSeconds, 19);
});

test('Media Center retry loads remote data before writing and preserves a later checkpoint and other titles', async () => {
  const { hooks, elements, getElement } = loadProgressPersistenceHarness();
  const currentItem = { grantId: 'retry-grant', mediaPath: 'Film/current.mkv' };
  const [currentKey] = await prepareProgressTestItems(hooks, [currentItem]);
  const player = getElement('#video-player');
  player.hidden = false;
  player.currentTime = 23;
  player.duration = 120;
  player.ended = false;
  const remote = {
    items: {
      [currentKey]: { positionSeconds: 45, durationSeconds: 120, updatedAt: 12, completed: false },
      'Film/other.mkv': { positionSeconds: 71, durationSeconds: 100, updatedAt: 11, completed: false },
    },
  };
  let reads = 0;
  const puts = [];
  hooks.state.client = {
    async readData() {
      reads += 1;
      if (reads === 1) throw new Error('temporary outage');
      return remote;
    },
    async writeData(name, value) { puts.push({ name, value: progressSnapshot(value) }); },
  };

  assert.equal(await hooks.loadProgress(), false);
  hooks.state.activeMedia = currentItem;
  await hooks.persistProgress(currentItem, player);
  assert.equal(puts.length, 0, 'local playback during an outage cannot overwrite the saved document');

  assert.equal(await hooks.retryProgressState(), true);
  assert.equal(reads, 2, 'Retry must read the remote document before enabling persistence');
  assert.equal(elements.get('#progress-state-warning').hidden, true);
  assert.equal(puts.length, 0, 'a remote checkpoint that is already further ahead needs no replacement PUT');
  assert.equal(hooks.state.progress.items[currentKey].positionSeconds, 45, 'the more advanced remote checkpoint wins');
  assert.equal(hooks.state.progress.items['Film/other.mkv'].positionSeconds, 71, 'unrelated remote checkpoints are preserved');
  assert.equal(player.currentTime, 45, 'the active player resumes from the more advanced remote checkpoint');
});

test('Media Center retry preserves local completion recorded during a read outage', async () => {
  const { hooks, getElement } = loadProgressPersistenceHarness();
  const currentItem = { grantId: 'completion-grant', mediaPath: 'Film/completed.mkv' };
  const [currentKey] = await prepareProgressTestItems(hooks, [currentItem]);
  const player = getElement('#video-player');
  player.hidden = false;
  player.currentTime = 119;
  player.duration = 120;
  player.ended = true;
  const remote = {
    items: {
      [currentKey]: { positionSeconds: 115, durationSeconds: 120, updatedAt: 12, completed: false },
      'Film/other.mkv': { positionSeconds: 54, durationSeconds: 100, updatedAt: 11, completed: false },
    },
  };
  let reads = 0;
  const puts = [];
  hooks.state.client = {
    async readData() {
      reads += 1;
      if (reads === 1) throw new Error('temporary outage');
      return remote;
    },
    async writeData(name, value) { puts.push({ name, value: progressSnapshot(value) }); },
  };

  assert.equal(await hooks.loadProgress(), false);
  hooks.state.activeMedia = currentItem;
  await hooks.persistProgress(currentItem, player, true);
  assert.equal(puts.length, 0, 'completion during an outage remains local until a safe read succeeds');

  assert.equal(await hooks.retryProgressState(), true);
  assert.equal(puts.length, 1);
  assert.equal(puts[0].value.items[currentKey].completed, true, 'local completion must take precedence over an incomplete remote checkpoint');
  assert.equal(puts[0].value.items[currentKey].positionSeconds, 0);
  assert.equal(puts[0].value.items['Film/other.mkv'].positionSeconds, 54, 'unrelated remote progress remains intact');
});

test('Media Center retry treats replayed active playback as incomplete after an offline completion', async () => {
  const { hooks, getElement } = loadProgressPersistenceHarness();
  const currentItem = { grantId: 'replay-grant', mediaPath: 'Film/replayed.mkv' };
  const [currentKey] = await prepareProgressTestItems(hooks, [currentItem]);
  const player = getElement('#video-player');
  player.hidden = false;
  player.currentTime = 120;
  player.duration = 120;
  player.ended = true;
  const remote = {
    items: {
      [currentKey]: { positionSeconds: 5, durationSeconds: 120, updatedAt: 12, completed: false },
    },
  };
  let reads = 0;
  const puts = [];
  hooks.state.client = {
    fileUrl(grantId, path) { return `/peergos-api/v0/folder/${grantId}/${path}`; },
    async readData() {
      reads += 1;
      if (reads === 1) throw new Error('temporary outage');
      return remote;
    },
    async writeData(name, value) { puts.push({ name, value: progressSnapshot(value) }); },
  };

  hooks.openPlayer(currentItem);
  player.onplay();
  player.currentTime = 120;
  player.ended = true;

  assert.equal(await hooks.loadProgress(), false);
  hooks.state.activeMedia = currentItem;
  await hooks.persistProgress(currentItem, player, true);
  player.currentTime = 14;
  player.ended = false;

  assert.equal(await hooks.retryProgressState(), true);
  assert.equal(puts.length, 1);
  assert.equal(puts[0].value.items[currentKey].completed, false, 'active replay must replace the stale completion marker');
  assert.equal(puts[0].value.items[currentKey].positionSeconds, 14, 'the replay checkpoint must be retained');
});

test('Media Center keeps failed PUTs visible and Retry reloads before resending the retained snapshot', async () => {
  const { hooks, elements } = loadProgressPersistenceHarness();
  const item = { grantId: 'write-retry-grant', mediaPath: 'Film/write-retry.mkv' };
  const [key] = await prepareProgressTestItems(hooks, [item]);
  const puts = [];
  let reads = 0;
  hooks.state.client = {
    async readData() { reads += 1; return { items: {} }; },
    async writeData(name, value) {
      puts.push({ name, value: progressSnapshot(value) });
      if (puts.length === 1) throw new Error('temporary write outage');
    },
  };

  assert.equal(await hooks.loadProgress(), true);
  await hooks.persistProgress(item, { currentTime: 26, duration: 120, ended: false });
  assert.equal(hooks.state.progressSaveBlocked, true);
  assert.equal(elements.get('#progress-state-warning').hidden, false, 'a failed PUT stays visible to the user');
  assert.match(elements.get('#progress-state-message').textContent, /sauvegard/i);
  assert.equal(elements.get('#retry-progress-state').disabled, false, 'Retry remains available after a failed PUT');
  assert.equal(puts[0].value.items[key].positionSeconds, 26);

  assert.equal(await hooks.retryProgressState(), true);
  assert.equal(reads, 2, 'Retry must reload the remote document before resending a failed PUT');
  assert.equal(puts.length, 2);
  assert.deepEqual(puts[1].value, puts[0].value, 'Retry resends the retained complete snapshot');
  assert.equal(hooks.state.progressSaveBlocked, false);
  assert.equal(elements.get('#progress-state-warning').hidden, true);
});

test('Media Center failed PUT retry merges a fresh remote document before writing', async () => {
  const { hooks } = loadProgressPersistenceHarness();
  const item = { grantId: 'remote-merge-grant', mediaPath: 'Film/remote-merge.mkv' };
  const [key] = await prepareProgressTestItems(hooks, [item]);
  const writes = [];
  let reads = 0;
  let remote = { items: { 'Film/existing.mkv': { positionSeconds: 20, updatedAt: 4, completed: false } } };
  hooks.state.client = {
    async readData() { reads += 1; return remote; },
    async writeData(name, value) {
      writes.push({ name, value: progressSnapshot(value) });
      if (writes.length === 1) throw new Error('ambiguous write response');
    },
  };

  assert.equal(await hooks.loadProgress(), true);
  await hooks.persistProgress(item, { currentTime: 26, duration: 120, ended: false });
  assert.equal(hooks.state.progressSaveBlocked, true);
  remote = {
    items: {
      [key]: { positionSeconds: 8, durationSeconds: 120, updatedAt: 1, completed: false },
      'Film/existing.mkv': { positionSeconds: 20, updatedAt: 4, completed: false },
      'Film/added-remotely.mkv': { positionSeconds: 41, updatedAt: 5, completed: false },
    },
  };

  assert.equal(await hooks.retryProgressState(), true);
  assert.equal(reads, 2, 'the retry GET observes changes written after the failed PUT');
  assert.equal(writes.length, 2);
  assert.equal(writes[1].value.items[key].positionSeconds, 26, 'the more recent local playback checkpoint is merged');
  assert.equal(writes[1].value.items['Film/existing.mkv'].positionSeconds, 20, 'pre-existing remote data survives');
  assert.equal(writes[1].value.items['Film/added-remotely.mkv'].positionSeconds, 41, 'new remote data survives');
});

test('Media Center failed PUT retry preserves the latest immutable pending snapshot when its reload GET fails', async () => {
  const { hooks, elements } = loadProgressPersistenceHarness();
  const item = { grantId: 'get-retry-grant', mediaPath: 'Film/get-retry.mkv' };
  await prepareProgressTestItems(hooks, [item]);
  const writes = [];
  let reads = 0;
  hooks.state.client = {
    async readData() {
      reads += 1;
      if (reads === 2) throw Object.assign(new Error('HTTP 503 during retry'), { status: 503 });
      return { items: { 'Film/other.mkv': { positionSeconds: reads === 1 ? 12 : 37, updatedAt: reads, completed: false } } };
    },
    async writeData(name, value) {
      writes.push({ name, value: progressSnapshot(value) });
      if (writes.length === 1) throw new Error('temporary write outage');
    },
  };

  assert.equal(await hooks.loadProgress(), true);
  await hooks.persistProgress(item, { currentTime: 31, duration: 120, ended: false });
  assert.equal(writes.length, 1);

  assert.equal(await hooks.retryProgressState(), false, 'a failed refresh cannot authorize another PUT');
  assert.equal(reads, 2);
  assert.equal(writes.length, 1, 'no second PUT is sent until the reload succeeds');
  const pendingAtReadFailure = hooks.state.progressPendingSnapshot;
  assert.strictEqual(pendingAtReadFailure, hooks.state.progress, 'the pending snapshot shares the immutable progress state');
  assert.equal(pendingAtReadFailure.items[hooks.getProgressStorageKey(item)].positionSeconds, 31);
  assert.equal(elements.get('#progress-state-warning').hidden, false, 'the failed refresh remains visible');
  assert.equal(elements.get('#retry-progress-state').disabled, false, 'Retry remains available');

  await hooks.persistProgress(item, { currentTime: 42, duration: 120, ended: false });
  assert.strictEqual(hooks.state.progressPendingSnapshot, hooks.state.progress, 'a newer checkpoint replaces the pending snapshot while writes are blocked');
  assert.notStrictEqual(hooks.state.progressPendingSnapshot, pendingAtReadFailure, 'progress updates replace, rather than mutate, the captured state');
  assert.equal(pendingAtReadFailure.items[hooks.getProgressStorageKey(item)].positionSeconds, 31, 'the failed-read snapshot remains unchanged');
  assert.equal(hooks.state.progressPendingSnapshot.items[hooks.getProgressStorageKey(item)].positionSeconds, 42);
  assert.equal(writes.length, 1, 'a blocked writer does not send the newer checkpoint before a successful reload');

  assert.equal(await hooks.retryProgressState(), true, 'a later successful reload can retry the newest pending checkpoint');
  assert.equal(reads, 3);
  assert.equal(writes.length, 2);
  assert.equal(writes[1].value.items[hooks.getProgressStorageKey(item)].positionSeconds, 42);
  assert.equal(elements.get('#progress-state-warning').hidden, true, 'a successful retry clears the warning');
  assert.equal(hooks.state.progressSaveBlocked, false, 'successful retry clears the blocked state');
});

test('Media Center completed-state conflicts use timestamps and favor completion on ties or invalid times', async (t) => {
  const scenarios = [
    ['newer remote completion wins over a local replay', 'newer', true],
    ['equal timestamps keep remote completion', 'equal', true],
    ['invalid remote timestamp keeps completion', 'invalid', true],
    ['older remote completion yields to newer local playback', 'older', false],
  ];

  for (const [label, remoteTimestamp, expectedCompleted] of scenarios) {
    await t.test(label, async () => {
      const { hooks, getElement } = loadProgressPersistenceHarness();
      const item = { grantId: 'conflict-grant', mediaPath: `Film/conflict-${remoteTimestamp}.mkv` };
      const [key] = await prepareProgressTestItems(hooks, [item]);
      const player = getElement('#video-player');
      player.hidden = false;
      player.currentTime = 14;
      player.duration = 120;
      player.ended = false;
      const writes = [];
      let reads = 0;
      hooks.state.client = {
        async readData() {
          reads += 1;
          if (reads === 1) throw new Error('initial read unavailable');
          const localUpdatedAt = hooks.state.progress.items[key].updatedAt;
          const updatedAt = remoteTimestamp === 'newer' ? localUpdatedAt + 1
            : remoteTimestamp === 'equal' ? localUpdatedAt
              : remoteTimestamp === 'older' ? localUpdatedAt - 1 : 'invalid';
          return { items: {
            [key]: { positionSeconds: 0, durationSeconds: 120, updatedAt, completed: true },
          } };
        },
        async writeData(name, value) { writes.push({ name, value: progressSnapshot(value) }); },
      };

      assert.equal(await hooks.loadProgress(), false);
      hooks.state.activeMedia = item;
      await hooks.persistProgress(item, player, false);
      assert.equal(await hooks.retryProgressState(), true);
      assert.equal(reads, 2);
      assert.equal(hooks.state.progress.items[key].completed, expectedCompleted);
      assert.equal(hooks.state.progress.items[key].positionSeconds, expectedCompleted ? 0 : 14);
      assert.equal(writes.length, expectedCompleted ? 0 : 1, 'only a newer local replay requires a replacement PUT');
      if (!expectedCompleted) {
        assert.equal(writes[0].value.items[key].completed, false);
        assert.equal(writes[0].value.items[key].positionSeconds, 14);
      }
    });
  }
});

test('Media Center local completion conflicts use timestamps and favor completion on ties or invalid times', async (t) => {
  const scenarios = [
    ['newer remote incomplete state wins over local completion', 'newer', false],
    ['equal timestamps keep local completion', 'equal', true],
    ['invalid remote timestamp keeps local completion', 'invalid', true],
    ['older remote incomplete state yields to local completion', 'older', true],
  ];

  for (const [label, remoteTimestamp, expectedCompleted] of scenarios) {
    await t.test(label, async () => {
      const { hooks, getElement } = loadProgressPersistenceHarness();
      const item = { grantId: 'local-complete-grant', mediaPath: `Film/local-complete-${remoteTimestamp}.mkv` };
      const [key] = await prepareProgressTestItems(hooks, [item]);
      const player = getElement('#video-player');
      player.hidden = false;
      player.currentTime = 120;
      player.duration = 120;
      player.ended = true;
      const writes = [];
      let reads = 0;
      hooks.state.client = {
        async readData() {
          reads += 1;
          if (reads === 1) throw new Error('initial read unavailable');
          const localUpdatedAt = hooks.state.progress.items[key].updatedAt;
          const updatedAt = remoteTimestamp === 'newer' ? localUpdatedAt + 1
            : remoteTimestamp === 'equal' ? localUpdatedAt
              : remoteTimestamp === 'older' ? localUpdatedAt - 1 : 'invalid';
          return { items: {
            [key]: { positionSeconds: 35, durationSeconds: 120, updatedAt, completed: false },
          } };
        },
        async writeData(name, value) { writes.push({ name, value: progressSnapshot(value) }); },
      };

      assert.equal(await hooks.loadProgress(), false);
      hooks.state.activeMedia = item;
      await hooks.persistProgress(item, player, true);
      assert.equal(await hooks.retryProgressState(), true);
      assert.equal(reads, 2);
      assert.equal(hooks.state.progress.items[key].completed, expectedCompleted);
      assert.equal(hooks.state.progress.items[key].positionSeconds, expectedCompleted ? 0 : 35);
      assert.equal(writes.length, expectedCompleted ? 1 : 0);
      if (expectedCompleted) {
        assert.equal(writes[0].value.items[key].completed, true);
        assert.equal(writes[0].value.items[key].positionSeconds, 0);
      }
    });
  }
});

test('Media Center progress PUTs keep captured immutable snapshots and coalesce pending updates', async () => {
  const { hooks } = loadProgressPersistenceHarness();
  const item = { grantId: 'queue-grant', mediaPath: 'Film/queue.mkv' };
  const [key] = await prepareProgressTestItems(hooks, [item]);
  const writes = [];
  let activeWrites = 0;
  let maximumActiveWrites = 0;
  let persisted = null;
  hooks.state.client = {
    async readData() { return { items: {} }; },
    writeData(name, value) {
      activeWrites += 1;
      maximumActiveWrites = Math.max(maximumActiveWrites, activeWrites);
      return new Promise((resolve) => writes.push({ name, value, complete() { activeWrites -= 1; persisted = progressSnapshot(value); resolve(200); } }));
    },
  };
  await hooks.loadProgress();
  hooks.state.activeMedia = item;
  const player = { currentTime: 11, duration: 120, ended: false };
  const first = hooks.persistProgress(item, player);
  assert.equal(writes.length, 1, 'the first checkpoint starts exactly one PUT');
  const firstWrite = writes[0].value;
  const firstWriteAtCapture = progressSnapshot(firstWrite);
  assert.strictEqual(firstWrite, hooks.state.progress, 'writeData receives the immutable progress state without a stringify/parse clone');
  assert.equal(firstWrite.items[key].positionSeconds, 11);

  player.currentTime = 22;
  const second = hooks.persistProgress(item, player);
  player.currentTime = 33;
  const third = hooks.persistProgress(item, player);

  assert.equal(writes.length, 1, 'only one PUT may be active before its deferred response');
  assert.strictEqual(hooks.state.progressPendingSnapshot, hooks.state.progress, 'the pending snapshot shares the current immutable state');
  assert.equal(JSON.stringify(firstWrite), JSON.stringify(firstWriteAtCapture), 'the first in-flight snapshot remains unchanged while pending updates are coalesced');

  player.currentTime = 44;
  const fourth = hooks.persistProgress(item, player);
  assert.notStrictEqual(hooks.state.progress, firstWrite, 'a later checkpoint creates a new progress state');
  assert.strictEqual(hooks.state.progressPendingSnapshot, hooks.state.progress, 'the latest update replaces the pending snapshot');
  assert.equal(JSON.stringify(firstWrite), JSON.stringify(firstWriteAtCapture), 'a newer checkpoint cannot mutate the in-flight write');

  writes[0].complete();
  for (let turn = 0; turn < 10 && writes.length < 2; turn += 1) await new Promise((resolve) => setImmediate(resolve));
  assert.equal(writes.length, 2, 'pending updates are coalesced into one follow-up PUT');
  assert.strictEqual(writes[1].value, hooks.state.progress, 'the follow-up PUT uses the latest immutable state');
  assert.equal(writes[1].value.items[key].positionSeconds, 44);
  assert.equal(JSON.stringify(firstWrite), JSON.stringify(firstWriteAtCapture), 'coalescing does not mutate an already captured PUT');
  writes[1].complete();
  await Promise.all([first, second, third, fourth]);

  assert.equal(maximumActiveWrites, 1, 'there must never be overlapping progress PUTs');
  assert.equal(activeWrites, 0);
  assert.equal(persisted.items[key].positionSeconds, 44, 'the latest checkpoint must win');
});

test('Media Center primary navigation exposes exactly the current page without false current states', async () => {
  const html = fs.readFileSync(path.join(appRoot, 'assets/index.html'), 'utf8');
  const navMarkup = html.match(/<nav\b(?=[^>]*\bclass=["'][^"']*\bprimary-nav\b[^"']*["'])[^>]*>([\s\S]*?)<\/nav\s*>/i);
  assert.ok(navMarkup, 'the page includes its primary navigation landmark');
  const markupButtons = [...navMarkup[1].matchAll(/<button\b[^>]*>/gi)].map(([tag]) => tag);
  const markupAttribute = (tag, name) => tag.match(new RegExp(`\\b${name}\\s*=\\s*(["'])(.*?)\\1`, 'i'))?.[2] ?? null;
  const initialCurrent = markupButtons.filter((tag) => markupAttribute(tag, 'aria-current') === 'page');
  const initialActive = markupButtons.filter((tag) => (markupAttribute(tag, 'class') || '').split(/\s+/).includes('is-active'));
  assert.equal(initialCurrent.length, 1, 'Home is the single current page before JavaScript runs');
  assert.equal(markupAttribute(initialCurrent[0], 'data-view'), 'home');
  assert.deepEqual(initialActive, initialCurrent, 'initial current and visual active states identify the same Home control');

  const harness = loadCatalogSaveHarness({ includeAllNavigation: true });
  harness.hooks.state.items = [];
  harness.hooks.state.progressReady = true;
  harness.hooks.state.progress = { items: {} };
  const writes = [];
  harness.hooks.state.client = { async writeData(...args) { writes.push(args); return 200; } };
  harness.hooks.bindEvents();

  const assertNavigationState = (label, currentView = null) => {
    const ariaCurrent = harness.navButtons.filter((button) => button.getAttribute('aria-current') === 'page');
    const anyCurrent = harness.navButtons.filter((button) => button.getAttribute('aria-current') !== null);
    const active = harness.navButtons.filter((button) => button.classList.contains('is-active'));
    const expected = currentView === null ? [] : [currentView];
    assert.deepEqual(ariaCurrent.map((button) => button.dataset.view), expected, `${label}: current page`);
    assert.deepEqual(anyCurrent.map((button) => button.dataset.view), expected, `${label}: no stale aria-current value`);
    assert.deepEqual(active.map((button) => button.dataset.view), expected, `${label}: legacy active styling remains aligned`);
    assert.equal(writes.length, 0, `${label}: navigation performs no PUT`);
  };

  assertNavigationState('initial Home', 'home');
  for (const view of ['home', 'movie', 'series', 'music']) {
    const button = harness.navButtons.find((candidate) => candidate.dataset.view === view);
    assert.ok(button, `${view} navigation button exists`);
    await button.dispatch('click');
    assertNavigationState(view === 'home' ? 'Home' : `${view} library`, view);
    if (view !== 'home') {
      assert.equal(harness.hooks.state.activeView, 'library');
      assert.equal(harness.hooks.state.activeCategory, view);
    } else {
      assert.equal(harness.hooks.state.activeView, 'home');
    }
  }

  await harness.getElement('button[data-view="resume"]').dispatch('click');
  assert.equal(harness.hooks.state.activeView, 'library');
  assert.equal(harness.hooks.state.activeCategory, 'resume');
  assertNavigationState('Library/Reprendre');

  harness.hooks.setView('details');
  assertNavigationState('Details');
  harness.hooks.setView('player');
  assertNavigationState('Player');
});

function catalogSaveTestElement(tagName = 'div', focusState = null) {
  const listeners = new Map();
  const attributes = new Map();
  const classes = new Set();
  let text = '';
  const element = {
    tagName: String(tagName).toUpperCase(),
    children: [],
    dataset: {},
    style: {
      setProperty(name, value) { this[name] = String(value); },
      removeProperty(name) { const previous = this[name] || ''; delete this[name]; return previous; },
      getPropertyValue(name) { return this[name] || ''; },
    },
    hidden: false,
    disabled: false,
    className: '',
    type: '',
    tabIndex: String(tagName).toUpperCase() === 'BUTTON' ? 0 : -1,
    value: '',
    src: '',
    alt: '',
    loading: '',
    lastDispatchedEvent: null,
    classList: {
      add(name) { classes.add(name); },
      remove(name) { classes.delete(name); },
      contains(name) { return classes.has(name); },
      toggle(name, force) {
        const enabled = force === undefined ? !classes.has(name) : Boolean(force);
        if (enabled) classes.add(name); else classes.delete(name);
        return enabled;
      },
    },
    set textContent(value) {
      text = String(value ?? '');
      this.children = [];
    },
    get textContent() {
      return text + this.children.map((child) => child.textContent || '').join('');
    },
    addEventListener(type, callback) {
      const callbacks = listeners.get(type) || [];
      callbacks.push(callback);
      listeners.set(type, callbacks);
    },
    eventListenerCount(type) { return listeners.get(type)?.length || 0; },
    async dispatch(type, properties = {}) {
      if (this.disabled) return [];
      const event = {
        ...properties,
        type,
        target: this,
        currentTarget: this,
        defaultPrevented: false,
        preventDefault() { this.defaultPrevented = true; },
        stopPropagation() {},
      };
      this.lastDispatchedEvent = event;
      return Promise.all((listeners.get(type) || []).map((callback) => callback(event)));
    },
    setAttribute(name, value) { attributes.set(name, String(value)); },
    getAttribute(name) { return attributes.get(name) ?? null; },
    removeAttribute(name) { attributes.delete(name); },
    focus() {
      if (focusState) focusState.activeElement = element;
    },
    append(...nodes) {
      text = '';
      this.children.push(...nodes);
    },
    replaceChildren(...nodes) {
      text = '';
      this.children = [...nodes];
    },
    insertBefore(node, before) {
      const currentIndex = this.children.indexOf(node);
      if (currentIndex >= 0) this.children.splice(currentIndex, 1);
      const index = before ? this.children.indexOf(before) : -1;
      if (index < 0) this.children.push(node);
      else this.children.splice(index, 0, node);
    },
    querySelectorAll() { return []; },
    remove() {},
  };
  return element;
}

function buttonMarkupLabels(id) {
  const html = fs.readFileSync(path.join(appRoot, 'assets/index.html'), 'utf8');
  const button = html.match(new RegExp(`<button\\b(?=[^>]*\\bid\\s*=\\s*(["'])${id}\\1)[^>]*>[\\s\\S]*?<\\/button\\s*>`, 'i'))?.[0];
  assert.ok(button, `button #${id} must exist in the page markup`);
  const openingTag = button.match(/^<button\b[^>]*>/i)?.[0] || '';
  const ariaLabel = openingTag.match(/\baria-label\s*=\s*(["'])(.*?)\1/i)?.[2] || '';
  const visibleText = button
    .replace(/<span\b(?=[^>]*\baria-hidden\s*=\s*(["'])true\1)[^>]*>[\s\S]*?<\/span\s*>/gi, ' ')
    .replace(/<[^>]*>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return { ariaLabel, visibleText };
}

function pageElementOpeningTag(id) {
  const html = fs.readFileSync(path.join(appRoot, 'assets/index.html'), 'utf8');
  const openingTags = [...html.matchAll(/<([a-z][\w-]*)\b[^>]*>/gi)].map(([tag]) => tag);
  const openingTag = openingTags.find((tag) => new RegExp(`\\bid\\s*=\\s*(["'])${id}\\1`, 'i').test(tag));
  assert.ok(openingTag, `#${id} must exist in the page markup`);
  return openingTag;
}

function pageElementAttribute(openingTag, name) {
  return openingTag.match(new RegExp(`\\b${name}\\s*=\\s*(["'])(.*?)\\1`, 'i'))?.[2] ?? null;
}

function loadCatalogSaveHarness(options = {}) {
  const elements = new Map();
  const documentListeners = new Map();
  const windowListeners = new Map();
  const focusState = { activeElement: null };
  const getElement = (selector) => {
    if (!elements.has(selector)) {
      const element = catalogSaveTestElement(selector.startsWith('#') ? 'div' : 'div', focusState);
      if (selector.startsWith('#')) element.id = selector.slice(1);
      if (selector === '#player-stage') element.dataset.videoFit = 'contain';
      if (selector === '#catalog-save-warning' || selector === '#metadata-panel') element.hidden = true;
      if (selector === '#retry-catalog-save') element.textContent = 'Réessayer la sauvegarde';
      if (selector === '#detail-back') {
        const labels = buttonMarkupLabels('detail-back');
        element.textContent = labels.visibleText;
        if (labels.ariaLabel) element.setAttribute('aria-label', labels.ariaLabel);
      }
      if (options.playerControls && selector === '#player-back') {
        const labels = buttonMarkupLabels('player-back');
        element.textContent = labels.visibleText;
        if (labels.ariaLabel) element.setAttribute('aria-label', labels.ariaLabel);
      }
      if (options.playerControls && (selector === '#video-player' || selector === '#audio-player')) {
        element.currentTime = 0;
        element.duration = 120;
        element.ended = false;
        element.paused = true;
        element.pause = () => { element.paused = true; };
        element.load = () => {};
        element.play = () => { element.paused = false; return Promise.resolve(); };
      }
      elements.set(selector, element);
    }
    return elements.get(selector);
  };
  const resumeButton = catalogSaveTestElement('button', focusState);
  resumeButton.dataset.view = 'resume';
  elements.set('button[data-view="resume"]', resumeButton);
  const navButtons = [];
  if (options.includeHomeNavigation || options.includeAllNavigation) {
    const html = fs.readFileSync(path.join(appRoot, 'assets/index.html'), 'utf8');
    const primaryNav = html.match(/<nav\b(?=[^>]*\bclass=["'][^"']*\bprimary-nav\b[^"']*["'])[^>]*>([\s\S]*?)<\/nav\s*>/i);
    assert.ok(primaryNav, 'synthetic navigation controls come from the real primary-nav markup');
    const markupButtons = [...primaryNav[1].matchAll(/<button\b[^>]*>/gi)].map(([tag]) => tag);
    const selectedMarkupButtons = options.includeAllNavigation
      ? markupButtons
      : markupButtons.filter((tag) => /\bdata-view\s*=\s*(["'])home\1/i.test(tag));
    for (const tag of selectedMarkupButtons) {
      const attribute = (name) => tag.match(new RegExp(`\\b${name}\\s*=\\s*(["'])(.*?)\\1`, 'i'))?.[2] ?? null;
      const view = attribute('data-view');
      assert.ok(view, 'each primary navigation button declares its view');
      const button = catalogSaveTestElement('button', focusState);
      button.dataset.view = view;
      for (const className of (attribute('class') || '').split(/\s+/).filter(Boolean)) button.classList.add(className);
      const current = attribute('aria-current');
      if (current !== null) button.setAttribute('aria-current', current);
      button.textContent = tag.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
      navButtons.push(button);
      elements.set(`button.nav-link[data-view="${view}"]`, button);
    }
  }
  const homeNavButton = navButtons.find((button) => button.dataset.view === 'home') || null;
  const sortButtons = [];
  if (options.includeSortControls) {
    const html = fs.readFileSync(path.join(appRoot, 'assets/index.html'), 'utf8');
    const sortGroup = html.match(/<div\b(?=[^>]*\bclass=["'][^"']*\bfilter-pills\b[^"']*["'])[^>]*>([\s\S]*?)<\/div\s*>/i);
    assert.ok(sortGroup, 'synthetic sort controls come from the real filter-pills markup');
    for (const [tag] of sortGroup[1].matchAll(/<button\b[^>]*>/gi)) {
      const attribute = (name) => tag.match(new RegExp(`\\b${name}\\s*=\\s*(["'])(.*?)\\1`, 'i'))?.[2] ?? null;
      const sort = attribute('data-sort');
      assert.ok(sort, 'each synthetic sort button declares its sort key');
      const button = catalogSaveTestElement('button', focusState);
      button.dataset.sort = sort;
      button.type = attribute('type') || '';
      if (button.type) button.setAttribute('type', button.type);
      for (const className of (attribute('class') || '').split(/\s+/).filter(Boolean)) button.classList.add(className);
      const pressed = attribute('aria-pressed');
      if (pressed !== null) button.setAttribute('aria-pressed', pressed);
      button.textContent = tag.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
      sortButtons.push(button);
    }
  }
  const document = {
    documentElement: { lang: '', dataset: {}, style: {} },
    get activeElement() { return focusState.activeElement; },
    querySelector: getElement,
    querySelectorAll(selector) {
      if (selector === '[data-view]') return [resumeButton, ...navButtons];
      if (selector === '.nav-link' || selector === '.primary-nav .nav-link') return navButtons;
      if (selector === '.filter-pill') return sortButtons;
      return [];
    },
    createElement(tagName) { return catalogSaveTestElement(tagName, focusState); },
    addEventListener(type, callback) {
      const callbacks = documentListeners.get(type) || [];
      callbacks.push(callback);
      documentListeners.set(type, callbacks);
    },
  };
  const window = {
    PEERGOS_API_BASE: '/peergos-api/v0',
    crypto: webcrypto,
    location: { href: 'https://guuu.test/', search: '' },
    addEventListener(type, callback) {
      const callbacks = windowListeners.get(type) || [];
      callbacks.push(callback);
      windowListeners.set(type, callbacks);
    },
    clearInterval() {},
    clearTimeout() {},
    setInterval(callback, delay) {
      if (options.captureIntervals) {
        intervalCallbacks.push({ callback, delay });
        return intervalCallbacks.length;
      }
      return 1;
    },
    setTimeout() { return 1; },
    scrollTo() {},
  };
  if (options.metadata) window.MediaMetadata = options.metadata;
  if (options.playerControls) {
    window.MediaCenterPlayback = { resolveTrustedFileUrl(value) { return value; } };
  }
  const intervalCallbacks = [];
  const bootstrap = "  document.addEventListener('DOMContentLoaded', initialize, { once: true });\n})();";
  const source = fs.readFileSync(path.join(appRoot, 'assets/js/app.js'), 'utf8');
  assert.ok(source.includes(bootstrap), 'application bootstrap marker supports private catalogue-save instrumentation');
  const arrayOperationInstrumentation = options.instrumentArrayOperations ? `
    window.__phase3ArrayOperationCounts = { filter: 0, sort: 0 };
    (() => {
      const originalFilter = Array.prototype.filter;
      const originalSort = Array.prototype.sort;
      Array.prototype.filter = function (...args) {
        window.__phase3ArrayOperationCounts.filter += 1;
        return originalFilter.apply(this, args);
      };
      Array.prototype.sort = function (...args) {
        window.__phase3ArrayOperationCounts.sort += 1;
        return originalSort.apply(this, args);
      };
    })();
  ` : '';
  const renderHomeInstrumentation = options.instrumentRenderHome ? [
    '  window.__phase58RenderHomeCount = 0;',
    '  const __phase58OriginalRenderHome = renderHome;',
    '  renderHome = function (...args) {',
    '    window.__phase58RenderHomeCount += 1;',
    '    return __phase58OriginalRenderHome(...args);',
    '  };',
  ] : [];
  const instrumented = arrayOperationInstrumentation + source.replace(bootstrap, [
    ...renderHomeInstrumentation,
    '  window.__catalogSaveTestHooks = { state, openMetadataPanel, resetMetadataPanel, searchMetadata, previewMetadata, applyMetadata, preserveMetadataOverrides, renderUploadQueue, loadCatalogCache, scanLibrary, saveCatalogSnapshot, retryCatalogSave, bindEvents, refreshGrants, renderHome, renderLibrary, openLibrary, openSearch, showDetails, openPlayer, setView, persistProgress, prepareProgressKeys, getProgressStorageKey };',
    bootstrap,
  ].join('\n'));
  const context = {
    window,
    document,
    navigator: { language: 'fr' },
    URL,
    URLSearchParams,
    console: { info() {}, warn() {}, error() {} },
    setInterval() { return 1; },
    clearInterval() {},
    setTimeout() { return 1; },
    clearTimeout() {},
    Date,
    TextEncoder,
    AbortController,
    Map,
    Set,
  };
  vm.createContext(context);
  vm.runInContext(instrumented, context, { filename: 'assets/js/app.js (catalog save harness)' });
  let scanCount = 0;
  const scannedItems = [{
    id: 'synthetic-movie-1',
    type: 'movie',
    title: 'Film synthétique de test',
    grantId: 'synthetic-grant',
    relativePath: 'Films/film-synthetique.mkv',
    mediaPath: 'Films/film-synthetique.mkv',
    addedAt: 123,
  }];
  window.MediaScanner = options.scanner
    ? {
      async scan(...args) {
        scanCount += 1;
        return options.scanner.scan(...args);
      },
    }
    : {
      async scan(_client, grants) {
        scanCount += 1;
        assert.deepEqual(JSON.parse(JSON.stringify(grants)), [{ grantId: 'synthetic-grant', stale: false }]);
        return { items: JSON.parse(JSON.stringify(scannedItems)) };
      },
    };
  const hooks = window.__catalogSaveTestHooks;
  hooks.state.grants = [{ grantId: 'synthetic-grant', stale: false }];
  hooks.state.progressReady = true;
  return {
    hooks,
    window,
    document,
    elements,
    getElement,
    navButtons,
    context,
    dispatchDocumentEvent(type, event = {}) {
      const dispatched = {
        ...event,
        type,
        target: document,
        preventDefault() { this.defaultPrevented = true; },
      };
      for (const callback of documentListeners.get(type) || []) callback(dispatched);
      return dispatched;
    },
    async dispatchWindowEvent(type, event = {}) {
      const dispatched = { ...event, type, target: window };
      return Promise.all((windowListeners.get(type) || []).map((callback) => callback(dispatched)));
    },
    sortButtons,
    homeNavButton,
    intervalCallbacks,
    getArrayOperationCounts() {
      const counts = window.__phase3ArrayOperationCounts;
      return counts ? { filter: counts.filter, sort: counts.sort } : { filter: 0, sort: 0 };
    },
    getRenderHomeCount() { return window.__phase58RenderHomeCount ?? 0; },
    getScanCount() { return scanCount; },
    scannedItems,
  };
}

async function createPlaybackStartHarness({ type = 'movie', savedPositionSeconds = 42 } = {}) {
  const mediaPath = type === 'music' ? 'Music/synthetic-track.m4a' : 'Films/synthetic-film.mp4';
  const item = {
    id: `autoplay-${type}`,
    type,
    title: `Synthetic ${type}`,
    grantId: 'synthetic-grant',
    relativePath: mediaPath,
    mediaPath,
  };
  const harness = loadCatalogSaveHarness({ playerControls: true, captureIntervals: true });
  const { hooks } = harness;
  hooks.state.items = [item];
  hooks.state.grants = [{ grantId: item.grantId, stale: false }];
  hooks.state.catalogCoversActiveGrants = true;
  await hooks.prepareProgressKeys([item]);
  const key = hooks.getProgressStorageKey(item);
  hooks.state.progressReady = true;
  hooks.state.progress = {
    items: savedPositionSeconds === null ? {} : {
      [key]: { positionSeconds: savedPositionSeconds, durationSeconds: 120, updatedAt: 123, completed: false },
    },
  };
  const writes = [];
  hooks.state.client = {
    fileUrl(grantId, path) { return `/peergos-api/v0/folder/${grantId}/${path}`; },
    async writeData(name, snapshot) {
      writes.push({ name, snapshot: catalogSnapshot(snapshot) });
      return 200;
    },
  };
  hooks.bindEvents();
  hooks.openPlayer(item);
  const player = harness.getElement(type === 'music' ? '#audio-player' : '#video-player');
  return { harness, item, key, player, writes, message: harness.getElement('#player-message') };
}

function deferredPlaybackResult() {
  let resolve;
  let reject;
  const promise = new Promise((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
}

function playbackError(name, message = name) {
  return Object.assign(new Error(message), { name });
}

function settlePlaybackPromise() {
  return new Promise((resolve) => setImmediate(resolve));
}

test('Media Center explains a blocked automatic start for video and audio without zero checkpoints', async (t) => {
  for (const type of ['movie', 'music']) {
    await t.test(type, async () => {
      const { harness, item, key, player, writes, message } = await createPlaybackStartHarness({ type });
      const attempt = deferredPlaybackResult();
      player.play = () => attempt.promise;
      player.onloadedmetadata();
      attempt.reject(playbackError('NotAllowedError'));
      await settlePlaybackPromise();

      assert.equal(message.hidden, false, 'the visible player status asks the user to start playback');
      assert.match(message.textContent, /Appuyez sur Lecture dans le lecteur/i);
      assert.equal(harness.hooks.state.playerPlaybackStarted, false, 'a rejected play promise is not treated as playback');
      assert.equal(harness.intervalCallbacks.length, 0, 'progress polling is not scheduled before a real play event');

      player.currentTime = 24;
      await player.onpause();
      player.ontimeupdate();
      await harness.dispatchWindowEvent('pagehide');
      await settlePlaybackPromise();

      assert.equal(writes.length, 0, 'pause, timeupdate and pagehide at a finite playback position before onplay do not issue a progress PUT');
      assert.equal(harness.hooks.state.progress.items[key].positionSeconds, 42, 'the prior bookmark is preserved instead of replaced by zero');
      assert.equal(harness.hooks.state.progress.items[key].completed, false);
      assert.equal(harness.hooks.state.activeMedia, item);
      player.currentTime = 0;
      await player.onpause();
      await harness.dispatchWindowEvent('pagehide');
      assert.equal(writes.length, 0, 'a zero-position event also cannot write a checkpoint before real playback');
      assert.equal(harness.hooks.state.progress.items[key].positionSeconds, 42);
    });
  }
});

test('Media Center ignores AbortError and stale play rejections after a media change or navigation', async (t) => {
  await t.test('AbortError after a pre-play pause changes no status or checkpoint', async () => {
    const { harness, key, player, writes, message } = await createPlaybackStartHarness();
    const attempt = deferredPlaybackResult();
    player.play = () => attempt.promise;
    player.onloadedmetadata();
    const messageBeforeAbort = { text: message.textContent, hidden: message.hidden };
    player.currentTime = 24;
    await player.onpause();
    attempt.reject(playbackError('AbortError'));
    await settlePlaybackPromise();

    assert.deepEqual({ text: message.textContent, hidden: message.hidden }, messageBeforeAbort, 'AbortError is not reported as an autoplay failure');
    assert.equal(writes.length, 0, 'a pause before the real play event is not persisted');
    assert.equal(harness.hooks.state.progress.items[key].positionSeconds, 42);
  });

  await t.test('late NotAllowedError after switching to another item is ignored', async () => {
    const { harness, player, writes, message } = await createPlaybackStartHarness();
    const oldAttempt = deferredPlaybackResult();
    player.play = () => oldAttempt.promise;
    player.onloadedmetadata();

    const nextItem = {
      id: 'autoplay-next', type: 'movie', title: 'Second video', grantId: 'synthetic-grant',
      relativePath: 'Films/second.mp4', mediaPath: 'Films/second.mp4',
    };
    harness.hooks.openPlayer(nextItem);
    const currentMessage = { text: message.textContent, hidden: message.hidden };
    oldAttempt.reject(playbackError('NotAllowedError'));
    await settlePlaybackPromise();

    assert.equal(harness.hooks.state.activeMedia, nextItem);
    assert.deepEqual({ text: message.textContent, hidden: message.hidden }, currentMessage, 'an old rejection cannot replace the next item’s status');
    assert.doesNotMatch(message.textContent, /Appuyez sur Lecture/i);
    assert.equal(writes.length, 0, 'switching away from an unstarted item does not save its zero position');
  });

  await t.test('late NotAllowedError after leaving Player is ignored', async () => {
    const { harness, player, writes, message } = await createPlaybackStartHarness();
    const attempt = deferredPlaybackResult();
    player.play = () => attempt.promise;
    player.onloadedmetadata();
    harness.hooks.setView('home');
    const currentMessage = { text: message.textContent, hidden: message.hidden };
    attempt.reject(playbackError('NotAllowedError'));
    await settlePlaybackPromise();

    assert.equal(harness.hooks.state.activeView, 'home');
    assert.deepEqual({ text: message.textContent, hidden: message.hidden }, currentMessage, 'an off-screen player rejection does not announce a stale prompt');
    assert.equal(writes.length, 0);
  });
});

test('Media Center only starts progress persistence on the real play event and supports play() without a Promise', async (t) => {
  await t.test('real onplay clears the refusal message and enables normal pause saves', async () => {
    const { harness, key, player, writes, message } = await createPlaybackStartHarness();
    let playCalls = 0;
    player.play = () => {
      playCalls += 1;
      return Promise.reject(playbackError('NotAllowedError'));
    };
    player.onloadedmetadata();
    await settlePlaybackPromise();
    assert.match(message.textContent, /Appuyez sur Lecture dans le lecteur/i);
    assert.equal(playCalls, 1, 'the application does not retry play() automatically');
    assert.equal(writes.length, 0);

    player.onplay();
    assert.equal(message.hidden, true, 'the real play event clears the refusal notice');
    assert.equal(harness.hooks.state.playerPlaybackStarted, true);
    assert.equal(harness.intervalCallbacks.length, 1, 'progress polling begins only after onplay');
    player.currentTime = 58;
    await player.onpause();
    assert.equal(writes.length, 1, 'normal progress is saved after real playback starts');
    assert.equal(writes[0].name, 'watch-progress.json');
    assert.equal(writes[0].snapshot.items[key].positionSeconds, 58);
  });

  await t.test('legacy play() returning undefined does not throw or show a false refusal', async () => {
    const { harness, player, writes, message } = await createPlaybackStartHarness({ savedPositionSeconds: null });
    let playCalls = 0;
    player.play = () => { playCalls += 1; return undefined; };
    assert.doesNotThrow(() => player.onloadedmetadata());
    await settlePlaybackPromise();
    assert.equal(playCalls, 1);
    assert.doesNotMatch(message.textContent, /Appuyez sur Lecture/i);
    assert.equal(harness.hooks.state.playerPlaybackStarted, false, 'undefined play() is not itself proof of playback');
    assert.equal(harness.intervalCallbacks.length, 0);
    assert.equal(writes.length, 0);
    player.onplay();
    assert.equal(message.hidden, true, 'the native play event still activates the older-browser path');
  });
});

test('Media Center keeps codec fallback handling and ignores an old item error', async () => {
  const { harness, player, message, writes } = await createPlaybackStartHarness();
  const oldOnError = player.onerror;

  const nextItem = {
    id: 'codec-next', type: 'movie', title: 'Current video', grantId: 'synthetic-grant',
    relativePath: 'Films/current.mp4', mediaPath: 'Films/current.mp4',
  };
  harness.hooks.openPlayer(nextItem);
  const currentPlayer = harness.getElement('#video-player');
  currentPlayer.play = () => Promise.resolve();
  currentPlayer.onloadedmetadata();
  currentPlayer.onplay();
  const currentTimer = harness.hooks.state.progressTimer;

  currentPlayer.play = () => Promise.reject(playbackError('NotAllowedError'));
  currentPlayer.onloadedmetadata();
  await settlePlaybackPromise();
  assert.match(message.textContent, /Appuyez sur Lecture dans le lecteur/i);
  const writeCountBeforeStaleError = writes.length;
  currentPlayer.error = { code: 4 };
  oldOnError();
  assert.match(message.textContent, /Appuyez sur Lecture dans le lecteur/i, 'a stale codec error cannot replace the current refusal notice');
  assert.equal(harness.hooks.state.progressTimer, currentTimer, 'a stale onerror cannot clear the current player timer');
  assert.equal(writes.length, writeCountBeforeStaleError, 'a stale codec error cannot write progress');

  currentPlayer.onerror();
  assert.equal(message.textContent, harness.window.MediaCenterPlayback.errorDetails(4).message, 'a current codec error keeps the existing browser-specific message');
  assert.equal(harness.getElement('#codec-fallback').hidden, false, 'a current codec error still opens the existing fallback');
});

function catalogSnapshot(value) {
  return JSON.parse(JSON.stringify(value));
}

function catalogPendingDocument(value) {
  return typeof value === 'string' ? JSON.parse(value) : catalogSnapshot(value);
}

function paginationCardTitle(card) {
  const details = card.children.find((child) => child.className === 'card-details');
  const label = details?.getAttribute('aria-label') || card.getAttribute('aria-label') || '';
  return String(label).replace(/^(?:Afficher|Détails)\s+/, '');
}

function detailsButton(card) {
  const button = card.children.find((child) => child.className === 'card-details');
  assert.ok(button, 'each synthetic media card exposes a sibling Details control');
  return button;
}

function cardPlayButton(card) {
  const button = card.children.find((child) => child.className === 'card-play');
  assert.ok(button, 'each synthetic media card exposes a sibling Play control');
  return button;
}

async function openCardDetails(card) {
  return detailsButton(card).dispatch('click');
}

async function activateCardButtonByKeyboard(button, key) {
  assert.ok(['Enter', ' '].includes(key), 'native button activation uses Enter or Space');
  button.focus();
  await button.dispatch('keydown', { key });
  const keydown = button.lastDispatchedEvent;
  if (!keydown?.defaultPrevented) await button.dispatch('click');
}

test('Media Center paginates category and search grids and keeps only the latest 12 resume cards', async () => {
  const harness = loadCatalogSaveHarness();
  const items = [];
  for (const [type, label, count] of [['movie', 'Film', 49], ['series', 'Série', 49], ['music', 'Musique', 49]]) {
    for (let index = 1; index <= count; index += 1) {
      const title = `Cycle 56 ${label} ${String(index).padStart(3, '0')}`;
      items.push({
        id: `synthetic-${type}-${index}`,
        type,
        title,
        grantId: 'synthetic-grant',
        relativePath: `Synthetic/${title}.mp4`,
        mediaPath: `Synthetic/${title}.mp4`,
        addedAt: items.length + 1,
      });
    }
  }
  harness.hooks.state.items = items;
  await harness.hooks.prepareProgressKeys(items);
  harness.hooks.state.progress = { items: {} };
  items.forEach((item, index) => {
    harness.hooks.state.progress.items[harness.hooks.getProgressStorageKey(item)] = {
      positionSeconds: 30 + index,
      durationSeconds: 180,
      completed: false,
      updatedAt: index + 1,
    };
  });
  harness.hooks.bindEvents();
  harness.hooks.renderHome();

  const resumeCards = harness.getElement('#continue-row').children;
  assert.equal(resumeCards.length, 12, 'home only renders the twelve most recently updated resumable titles');
  assert.deepEqual(
    resumeCards.map(paginationCardTitle),
    items.slice(-12).reverse().map((item) => item.title),
    'resume cards are ordered by latest progress update',
  );
  assert.equal(harness.hooks.state.items.length, 147, 'the home cap does not remove other catalogue entries');

  const allResumeButton = harness.getElement('button[data-view="resume"]');
  await allResumeButton.dispatch('click');
  assert.equal(harness.getElement('#library-title').textContent, 'Reprendre la lecture');
  const libraryGrid = harness.getElement('#library-grid');
  const libraryPagination = harness.getElement('#library-pagination');
  const libraryPrevious = harness.getElement('#library-page-prev');
  const libraryStatus = harness.getElement('#library-page-status');
  const libraryNext = harness.getElement('#library-page-next');
  assert.equal(libraryGrid.children.length, 48, 'the all-resume view is capped at 48 cards per page');
  assert.equal(libraryPagination.hidden, false);
  assert.equal(libraryStatus.textContent, '1–48 sur 147 · Page 1 sur 4');
  assert.equal(libraryPrevious.disabled, true);
  assert.equal(libraryNext.disabled, false);
  const allResumeTitles = libraryGrid.children.map(paginationCardTitle);
  await libraryNext.dispatch('click');
  assert.equal(libraryGrid.children.length, 48, 'the second resume page remains capped at 48 cards');
  assert.equal(libraryStatus.textContent, '49–96 sur 147 · Page 2 sur 4');
  allResumeTitles.push(...libraryGrid.children.map(paginationCardTitle));
  await libraryNext.dispatch('click');
  assert.equal(libraryGrid.children.length, 48);
  assert.equal(libraryStatus.textContent, '97–144 sur 147 · Page 3 sur 4');
  allResumeTitles.push(...libraryGrid.children.map(paginationCardTitle));
  await libraryNext.dispatch('click');
  assert.equal(libraryGrid.children.length, 3);
  assert.equal(libraryStatus.textContent, '145–147 sur 147 · Page 4 sur 4');
  assert.equal(libraryNext.disabled, true);
  allResumeTitles.push(...libraryGrid.children.map(paginationCardTitle));
  assert.equal(new Set(allResumeTitles).size, 147, 'all resumable titles remain reachable beyond the home limit');
  assert.deepEqual(new Set(allResumeTitles), new Set(items.map((item) => item.title)));

  harness.hooks.openLibrary('movie');
  assert.equal(libraryGrid.children.length, 48, 'page one renders no more than 48 movie cards');
  assert.equal(libraryPagination.hidden, false);
  assert.equal(libraryStatus.textContent, '1–48 sur 49 · Page 1 sur 2');
  assert.equal(libraryPrevious.disabled, true);
  assert.equal(libraryNext.disabled, false);
  const movieTitles = libraryGrid.children.map(paginationCardTitle);

  await libraryNext.dispatch('click');
  assert.equal(libraryGrid.children.length, 1, 'the final category page contains only the remaining card');
  assert.equal(libraryStatus.textContent, '49–49 sur 49 · Page 2 sur 2');
  assert.equal(libraryPrevious.disabled, false);
  assert.equal(libraryNext.disabled, true);
  movieTitles.push(...libraryGrid.children.map(paginationCardTitle));
  await libraryNext.dispatch('click');
  assert.equal(libraryGrid.children.length, 1, 'a disabled next button cannot advance past the last page');
  await libraryPrevious.dispatch('click');
  assert.equal(libraryStatus.textContent, '1–48 sur 49 · Page 1 sur 2');
  assert.equal(new Set(movieTitles).size, 49, 'category navigation exposes each movie exactly once');

  harness.hooks.openLibrary('series');
  assert.equal(libraryGrid.children.length, 48, 'series pagination is also capped at 48 cards');
  assert.equal(libraryStatus.textContent, '1–48 sur 49 · Page 1 sur 2', 'changing category resets to page one');
  assert.equal(libraryPrevious.disabled, true);
  assert.equal(libraryNext.disabled, false);
  const seriesTitles = libraryGrid.children.map(paginationCardTitle);
  await libraryNext.dispatch('click');
  assert.equal(libraryGrid.children.length, 1);
  assert.equal(libraryStatus.textContent, '49–49 sur 49 · Page 2 sur 2');
  assert.equal(libraryNext.disabled, true);
  seriesTitles.push(...libraryGrid.children.map(paginationCardTitle));
  assert.deepEqual(new Set(seriesTitles), new Set(items.filter((item) => item.type === 'series').map((item) => item.title)));

  harness.hooks.openLibrary('music');
  assert.equal(libraryGrid.children.length, 48, 'music pagination resets to page one after changing categories');
  assert.equal(libraryStatus.textContent, '1–48 sur 49 · Page 1 sur 2');
  const musicTitles = libraryGrid.children.map(paginationCardTitle);
  await libraryNext.dispatch('click');
  assert.equal(libraryGrid.children.length, 1);
  assert.equal(libraryStatus.textContent, '49–49 sur 49 · Page 2 sur 2');
  musicTitles.push(...libraryGrid.children.map(paginationCardTitle));
  assert.deepEqual(new Set(musicTitles), new Set(items.filter((item) => item.type === 'music').map((item) => item.title)));
  harness.hooks.openLibrary('movie');
  assert.equal(libraryGrid.children.length, 48, 'switching back from the music second page resets movie pagination');
  assert.equal(libraryStatus.textContent, '1–48 sur 49 · Page 1 sur 2');

  const searchInput = harness.getElement('#search-input');
  const searchGrid = harness.getElement('#search-results');
  const searchPagination = harness.getElement('#search-pagination');
  const searchPrevious = harness.getElement('#search-page-prev');
  const searchStatus = harness.getElement('#search-page-status');
  const searchNext = harness.getElement('#search-page-next');
  const html = fs.readFileSync(path.join(appRoot, 'assets/index.html'), 'utf8');
  const attributeForId = (tagName, id, name) => {
    const openingTag = html.match(new RegExp(`<${tagName}\\b(?=[^>]*\\bid\\s*=\\s*(["'])${id}\\1)[^>]*>`, 'i'))?.[0];
    assert.ok(openingTag, `#${id} must exist as a <${tagName}> in the UI markup`);
    return openingTag.match(new RegExp(`\\b${name}\\s*=\\s*(["'])(.*?)\\1`, 'i'))?.[2] ?? null;
  };
  assert.equal(attributeForId('button', 'library-page-prev', 'aria-label'), 'Page précédente de la bibliothèque');
  assert.equal(attributeForId('button', 'library-page-next', 'aria-label'), 'Page suivante de la bibliothèque');
  assert.equal(attributeForId('button', 'search-page-prev', 'aria-label'), 'Page précédente des résultats');
  assert.equal(attributeForId('button', 'search-page-next', 'aria-label'), 'Page suivante des résultats');
  for (const id of ['library-page-status', 'search-page-status']) {
    assert.equal(attributeForId('span', id, 'role'), 'status');
    assert.equal(attributeForId('span', id, 'aria-live'), 'polite');
    assert.equal(attributeForId('span', id, 'aria-atomic'), 'true');
  }

  searchInput.value = 'Cycle 56';
  await searchInput.dispatch('input');
  assert.equal(searchGrid.children.length, 48, 'search page one is capped at 48 cards');
  assert.equal(searchPagination.hidden, false);
  assert.equal(searchStatus.textContent, '1–48 sur 147 · Page 1 sur 4');
  assert.equal(searchPrevious.disabled, true);
  assert.equal(searchNext.disabled, false);
  const searchTitles = searchGrid.children.map(paginationCardTitle);

  await searchNext.dispatch('click');
  assert.equal(searchGrid.children.length, 48);
  assert.equal(searchStatus.textContent, '49–96 sur 147 · Page 2 sur 4');
  assert.equal(searchPrevious.disabled, false);
  assert.equal(searchNext.disabled, false);
  searchTitles.push(...searchGrid.children.map(paginationCardTitle));
  await searchNext.dispatch('click');
  assert.equal(searchGrid.children.length, 48);
  assert.equal(searchStatus.textContent, '97–144 sur 147 · Page 3 sur 4');
  assert.equal(searchNext.disabled, false);
  searchTitles.push(...searchGrid.children.map(paginationCardTitle));
  await searchNext.dispatch('click');
  assert.equal(searchGrid.children.length, 3);
  assert.equal(searchStatus.textContent, '145–147 sur 147 · Page 4 sur 4');
  assert.equal(searchNext.disabled, true);
  searchTitles.push(...searchGrid.children.map(paginationCardTitle));
  await searchPrevious.dispatch('click');
  assert.equal(searchGrid.children.length, 48, 'previous search-page navigation returns to the preceding page');
  assert.equal(searchStatus.textContent, '97–144 sur 147 · Page 3 sur 4');
  await searchNext.dispatch('click');
  assert.equal(searchGrid.children.length, 3, 'next search-page navigation restores the last page');
  assert.equal(searchStatus.textContent, '145–147 sur 147 · Page 4 sur 4');
  await searchNext.dispatch('click');
  assert.equal(searchGrid.children.length, 3, 'a disabled search next button cannot advance past the last page');
  assert.equal(new Set(searchTitles).size, 147, 'search pagination exposes all matching catalogue titles once');
  assert.deepEqual(new Set(searchTitles), new Set(items.map((item) => item.title)));

  searchInput.value = 'Cycle 56 Film';
  await searchInput.dispatch('input');
  assert.equal(searchStatus.textContent, '1–48 sur 49 · Page 1 sur 2', 'a changed query starts on its first page');
  searchInput.value = 'Cycle 56';
  await searchInput.dispatch('input');
  assert.equal(searchStatus.textContent, '1–48 sur 147 · Page 1 sur 4');
  await searchNext.dispatch('click');
  assert.equal(searchStatus.textContent, '49–96 sur 147 · Page 2 sur 4');
  harness.hooks.openLibrary('movie');
  await libraryNext.dispatch('click');
  assert.equal(libraryStatus.textContent, '49–49 sur 49 · Page 2 sur 2');
  harness.hooks.openLibrary('series');
  assert.equal(libraryStatus.textContent, '1–48 sur 49 · Page 1 sur 2', 'changing category resets only the library page');
  assert.equal(searchStatus.textContent, '49–96 sur 147 · Page 2 sur 4', 'library navigation does not change the active search page');

  searchInput.value = 'Cycle 56 Musique';
  await searchInput.dispatch('input');
  assert.equal(searchGrid.children.length, 48, 'changing the query replaces the prior page with the first page of new matches');
  assert.equal(searchStatus.textContent, '1–48 sur 49 · Page 1 sur 2', 'a query change resets search to page one');
  assert.equal(searchPagination.hidden, false);
  assert.equal(searchPrevious.disabled, true);
  assert.equal(searchNext.disabled, false);
  await searchNext.dispatch('click');
  assert.equal(searchGrid.children.length, 1);
  assert.equal(searchStatus.textContent, '49–49 sur 49 · Page 2 sur 2');
  searchInput.value = 'Cycle 56';
  await searchInput.dispatch('input');
  assert.equal(searchGrid.children.length, 48);
  assert.equal(searchStatus.textContent, '1–48 sur 147 · Page 1 sur 4', 'changing the query again returns to page one');

  searchInput.value = 'Cycle 56 Film 001';
  await searchInput.dispatch('input');
  assert.equal(searchGrid.children.length, 1);
  assert.equal(searchStatus.textContent, '1–1 sur 1 · Page 1 sur 1');
  assert.equal(searchPagination.hidden, false, 'a single result keeps its page and total announcement visible');
  assert.equal(searchPrevious.hidden, true);
  assert.equal(searchNext.hidden, true);

  searchInput.value = 'aucun résultat Cycle 56';
  await searchInput.dispatch('input');
  assert.equal(searchGrid.children.length, 0);
  assert.equal(searchPagination.hidden, true, 'zero results hide pagination controls');
  assert.equal(harness.getElement('#search-empty').hidden, false, 'zero results expose the empty message');
  searchInput.value = '';
  await searchInput.dispatch('input');
  assert.equal(searchPagination.hidden, true, 'clearing search hides stale pagination controls');
  assert.equal(harness.hooks.state.items.length, 147, 'pagination and search keep every catalogue item available');
});

test('Media Center caches derived category and resume lists until their source identity or sort changes', async () => {
  const html = fs.readFileSync(path.join(appRoot, 'assets/index.html'), 'utf8');
  const sortGroupMarkup = html.match(/<div\b(?=[^>]*\bclass=["'][^"']*\bfilter-pills\b[^"']*["'])[^>]*>([\s\S]*?)<\/div\s*>/i);
  assert.ok(sortGroupMarkup, 'the sort controls are present in the library view');
  const sortMarkup = [...sortGroupMarkup[1].matchAll(/<button\b[^>]*>/gi)].map(([tag]) => tag);
  const markupAttribute = (tag, name) => tag.match(new RegExp(`\\b${name}\\s*=\\s*(["'])(.*?)\\1`, 'i'))?.[2] ?? null;
  const initialRecent = sortMarkup.find((tag) => markupAttribute(tag, 'data-sort') === 'recent');
  const initialTitle = sortMarkup.find((tag) => markupAttribute(tag, 'data-sort') === 'title');
  assert.ok(initialRecent && initialTitle, 'both native sort controls are in the page markup');
  assert.equal(markupAttribute(initialRecent, 'type'), 'button');
  assert.equal(markupAttribute(initialTitle, 'type'), 'button');
  assert.equal(markupAttribute(initialRecent, 'aria-pressed'), 'true', 'Recent is initially the pressed sort');
  assert.equal(markupAttribute(initialTitle, 'aria-pressed'), 'false', 'Title is initially not pressed');
  assert.match(markupAttribute(initialRecent, 'class') || '', /\bis-active\b/);
  assert.doesNotMatch(markupAttribute(initialTitle, 'class') || '', /\bis-active\b/);

  const harness = loadCatalogSaveHarness({ includeSortControls: true, instrumentArrayOperations: true });
  const items = [];
  for (let index = 1; index <= 49; index += 1) {
    const title = `Film ${String(index).padStart(3, '0')}`;
    items.push({
      id: `cache-movie-${index}`,
      type: 'movie',
      title,
      grantId: 'synthetic-grant',
      mediaPath: `Cache/${title}.mp4`,
      relativePath: `Cache/${title}.mp4`,
      addedAt: index,
    });
  }
  for (const [type, title, addedAt] of [
    ['series', 'Serie Alpha', 1001],
    ['series', 'Serie Zulu', 1003],
    ['series', 'Serie Beta', 1002],
    ['music', 'Music Zulu', 2001],
    ['music', 'Music Alpha', 2003],
    ['music', 'Music Beta', 2002],
  ]) {
    items.push({
      id: `cache-${type}-${title.toLowerCase().replaceAll(' ', '-')}`,
      type,
      title,
      grantId: 'synthetic-grant',
      mediaPath: `Cache/${title}.mp3`,
      relativePath: `Cache/${title}.mp3`,
      addedAt,
    });
  }

  const toVmArray = (value) => {
    harness.context.__phase57FixtureJson = JSON.stringify(value);
    return vm.runInContext('JSON.parse(__phase57FixtureJson)', harness.context);
  };
  const progressDocument = (entries) => ({
    items: Object.fromEntries(entries.map(([title, updatedAt]) => {
      const item = items.find((candidate) => candidate.title === title);
      return [harness.hooks.getProgressStorageKey(item), { positionSeconds: 30, durationSeconds: 180, completed: false, updatedAt }];
    })),
  });
  const snapshots = () => harness.getArrayOperationCounts();
  const assertCallsIncrease = (before, after, description) => {
    assert.ok(after.filter > before.filter, `${description} must recalculate the source filter`);
    assert.ok(after.sort > before.sort, `${description} must recalculate the sorted view`);
  };
  const libraryTitles = () => harness.getElement('#library-grid').children.map(paginationCardTitle);

  harness.hooks.state.items = toVmArray(items);
  await harness.hooks.prepareProgressKeys(harness.hooks.state.items);
  harness.hooks.state.progress = progressDocument([
    ['Film 001', 50],
    ['Serie Alpha', 70],
    ['Music Beta', 90],
    ['Film 049', 80],
  ]);
  const writes = [];
  harness.hooks.state.client = {
    fileUrl(grantId, path) { return `https://guuu.test/peergos-api/v0/folder/${grantId}/${path}`; },
    async writeData(...args) { writes.push(args); return 200; },
  };
  harness.hooks.bindEvents();
  const assertSortState = (activeSort) => {
    const pressed = harness.sortButtons.filter((button) => button.getAttribute('aria-pressed') === 'true');
    const active = harness.sortButtons.filter((button) => button.classList.contains('is-active'));
    assert.deepEqual(pressed.map((button) => button.dataset.sort), [activeSort], 'exactly one sort control is pressed');
    assert.deepEqual(active.map((button) => button.dataset.sort), [activeSort], 'the pressed control matches the existing active class');
    assert.deepEqual(pressed, active, 'ARIA pressed state and visual active state identify the same button');
    for (const button of harness.sortButtons) {
      assert.equal(button.type, 'button', `${button.dataset.sort} remains a native non-submit button`);
      assert.equal(button.getAttribute('type'), 'button');
      assert.equal(button.eventListenerCount('keydown'), 0, 'the application does not intercept native button keyboard activation');
      assert.equal(button.eventListenerCount('keyup'), 0, 'the application does not add custom key-up activation');
      assert.equal(button.eventListenerCount('keypress'), 0, 'the application does not add custom keypress activation');
    }
    assert.equal(writes.length, 0, 'sort navigation performs no PUT');
  };
  assertSortState('recent');

  let before = snapshots();
  harness.hooks.openLibrary('movie');
  let after = snapshots();
  assertCallsIncrease(before, after, 'the first movie render');
  assert.equal(harness.getElement('#library-grid').children.length, 48);
  assert.equal(libraryTitles()[0], 'Film 049', 'movie recent order starts with the greatest addedAt');
  assert.equal(libraryTitles().at(-1), 'Film 002');

  await harness.getElement('#library-page-next').dispatch('click');
  assert.equal(libraryTitles().length, 1, 'the second category page has one remaining movie');
  assert.equal(libraryTitles()[0], 'Film 001');
  assert.deepEqual(snapshots(), after, 'changing page reuses the already-derived movie list without filter or sort calls');
  await harness.getElement('#library-page-prev').dispatch('click');
  assert.deepEqual(snapshots(), after, 'returning to page one also reuses the cached movie list');

  const replacementItems = items.map((item) => item.title === 'Film 049' ? { ...item, title: 'Film 999' } : item);
  before = snapshots();
  harness.hooks.state.items = toVmArray(replacementItems);
  harness.hooks.renderLibrary();
  after = snapshots();
  assertCallsIncrease(before, after, 'replacing state.items with a new array identity');
  assert.equal(libraryTitles()[0], 'Film 999', 'the replacement catalogue is reflected in the cached view');

  before = snapshots();
  harness.hooks.openLibrary('series');
  after = snapshots();
  assertCallsIncrease(before, after, 'changing from movies to series');
  assert.deepEqual(libraryTitles(), ['Serie Zulu', 'Serie Beta', 'Serie Alpha'], 'series retain descending addedAt order');

  before = snapshots();
  harness.hooks.openLibrary('music');
  after = snapshots();
  assertCallsIncrease(before, after, 'changing from series to music');
  assert.deepEqual(libraryTitles(), ['Music Alpha', 'Music Beta', 'Music Zulu'], 'music retain descending addedAt order');

  before = snapshots();
  harness.hooks.openLibrary('movie');
  after = snapshots();
  assertCallsIncrease(before, after, 'changing from music back to movies');
  before = snapshots();
  await harness.sortButtons.find((button) => button.dataset.sort === 'title').dispatch('click');
  after = snapshots();
  assertCallsIncrease(before, after, 'changing the sort to title');
  assertSortState('title');
  assert.equal(libraryTitles()[0], 'Film 001', 'title sorting is alphabetic');
  assert.equal(libraryTitles().at(-1), 'Film 048');
  before = snapshots();
  await harness.sortButtons.find((button) => button.dataset.sort === 'recent').dispatch('click');
  after = snapshots();
  assertCallsIncrease(before, after, 'changing the sort back to recent');
  assertSortState('recent');
  assert.equal(libraryTitles()[0], 'Film 999', 'recent sorting reflects replacement titles and descending addedAt');

  before = snapshots();
  harness.hooks.openLibrary('resume');
  after = snapshots();
  assertCallsIncrease(before, after, 'opening the resume list');
  assert.deepEqual(libraryTitles(), ['Music Beta', 'Film 999', 'Serie Alpha', 'Film 001'], 'resume recent order follows updatedAt descending');

  before = snapshots();
  await harness.sortButtons.find((button) => button.dataset.sort === 'title').dispatch('click');
  after = snapshots();
  assertCallsIncrease(before, after, 'changing resume sort to title');
  assertSortState('title');
  assert.deepEqual(libraryTitles(), ['Film 001', 'Film 999', 'Music Beta', 'Serie Alpha'], 'resume title order is alphabetical');

  before = snapshots();
  harness.hooks.state.progress = progressDocument([
    ['Film 001', 50],
    ['Music Beta', 90],
    ['Serie Zulu', 100],
  ]);
  harness.hooks.renderLibrary();
  after = snapshots();
  assertCallsIncrease(before, after, 'replacing state.progress while the resume category is active');
  assert.deepEqual(libraryTitles(), ['Film 001', 'Music Beta', 'Serie Zulu'], 'the new progress identity adds and removes resumable titles');
  assert.equal(writes.length, 0, 'the complete sort and render sequence performs no PUT');
});

test('Media Center cache read failures preserve the catalogue already displayed', async () => {
  const harness = loadCatalogSaveHarness();
  const previousItems = [{
    id: 'existing-item',
    title: 'Catalogue déjà affiché',
    grantId: 'synthetic-grant',
    mediaPath: 'Films/existing.mkv',
  }];
  harness.hooks.state.items = previousItems;
  harness.hooks.state.client = { async readData() { throw new Error('private data byte limit exceeded'); } };

  assert.equal(await harness.hooks.loadCatalogCache(), true);
  assert.deepEqual(harness.hooks.state.items, previousItems, 'a failed read must preserve the previously rendered catalogue items');
});

test('Media Center keeps scan results visible and offers Retry when catalog persistence fails', async (t) => {
  const failures = [
    ['network failure', async () => { throw new Error('network unavailable'); }],
    ['HTTP 503', async () => { throw Object.assign(new Error('HTTP 503'), { status: 503 }); }],
  ];

  for (const [label, createFailure] of failures) {
    await t.test(label, async () => {
      const harness = loadCatalogSaveHarness();
      const writes = [];
      harness.hooks.state.client = {
        async writeData(name, snapshot) {
          writes.push({ name, snapshot: catalogSnapshot(snapshot) });
          await createFailure();
        },
      };

      await harness.hooks.scanLibrary();

      assert.equal(harness.getScanCount(), 1, 'one scan produces the in-memory results');
      assert.equal(harness.hooks.state.items.length, 1, 'scan results stay in state after a failed PUT');
      assert.match(harness.getElement('#recent-row').textContent, /Film synthétique de test/, 'home renders scan results');
      assert.match(harness.getElement('#library-grid').textContent, /Film synthétique de test/, 'library view renders scan results');
      assert.equal(writes.length, 1);
      assert.equal(writes[0].name, 'catalog.json');
      assert.equal(
        harness.getElement('#status-banner').textContent,
        'Scan terminé — cache catalogue non sauvegardé. Réessayez sans relancer le scan.',
      );
      assert.equal(
        harness.getElement('#catalog-save-message').textContent,
        'Scan terminé — cache catalogue non sauvegardé. Les résultats restent affichés; réessayez sans relancer le scan.',
      );
      assert.equal(harness.getElement('#catalog-save-warning').hidden, false, 'warning remains visible');
      assert.equal(harness.getElement('#retry-catalog-save').hidden, false, 'Retry is available');
      assert.equal(harness.hooks.state.catalogSaveBlocked, true);
      assert.ok(harness.hooks.state.catalogSavePendingSnapshot, 'complete catalog snapshot remains pending');
      assert.strictEqual(
        harness.hooks.state.catalogSavePendingSnapshot.items,
        harness.hooks.state.items,
        'catalog persistence retains the scanned item array instead of duplicating its media records',
      );
      assert.deepEqual(
        catalogPendingDocument(harness.hooks.state.catalogSavePendingSnapshot).items,
        harness.scannedItems,
      );
    });
  }
});

test('Media Center catalog Retry is single-flight, reuses the full snapshot, and never rescans', async () => {
  const harness = loadCatalogSaveHarness();
  const writes = [];
  let activeWrites = 0;
  let maximumActiveWrites = 0;
  let releaseRetry;
  harness.hooks.state.client = {
    writeData(name, snapshot) {
      writes.push({ name, snapshot: catalogSnapshot(snapshot) });
      if (writes.length === 1) return Promise.reject(new Error('temporary network failure'));
      activeWrites += 1;
      maximumActiveWrites = Math.max(maximumActiveWrites, activeWrites);
      return new Promise((resolve) => {
        releaseRetry = () => {
          activeWrites -= 1;
          resolve(200);
        };
      });
    },
  };

  await harness.hooks.scanLibrary();
  const pendingReference = harness.hooks.state.catalogSavePendingSnapshot;
  const retryButton = harness.getElement('#retry-catalog-save');
  const expectedSnapshot = catalogPendingDocument(pendingReference);
  harness.hooks.bindEvents();
  const clickResult = retryButton.dispatch('click');
  assert.equal(retryButton.disabled, true, 'Retry disables itself while the idempotent PUT is active');
  const secondClick = await retryButton.dispatch('click');
  assert.deepEqual(secondClick, [], 'disabled Retry does not start a parallel submission');
  const simultaneousRetry = harness.hooks.retryCatalogSave();
  assert.equal(writes.length, 2, 'one failed scan PUT and exactly one Retry PUT');
  assert.equal(maximumActiveWrites, 1, 'catalog writes never overlap');
  assert.equal(harness.getScanCount(), 1, 'Retry does not invoke the scanner again');
  assert.deepEqual(writes[1].snapshot, expectedSnapshot, 'Retry re-emits the complete current pending snapshot');
  assert.strictEqual(harness.hooks.state.catalogSavePendingSnapshot, pendingReference, 'pending snapshot reference remains stable until success');
  assert.equal(harness.getElement('#catalog-save-warning').hidden, false, 'warning stays until PUT success');

  releaseRetry();
  await Promise.all([clickResult, simultaneousRetry]);

  assert.equal(activeWrites, 0);
  assert.equal(harness.getElement('#catalog-save-warning').hidden, true, 'warning clears only after successful PUT');
  assert.equal(harness.hooks.state.catalogSaveBlocked, false);
  assert.equal(harness.hooks.state.catalogSavePendingSnapshot, null);
  assert.equal(harness.getElement('#status-banner').textContent, 'Le catalogue a été sauvegardé sans relancer le scan.');
  assert.equal(harness.getScanCount(), 1);
});

test('Media Center keeps the catalog snapshot and warning after a failed Retry PUT', async () => {
  const harness = loadCatalogSaveHarness();
  const writes = [];
  harness.hooks.state.client = {
    async writeData(name, snapshot) {
      writes.push({ name, snapshot: catalogSnapshot(snapshot) });
      if (writes.length === 1) throw new Error('initial write failed');
      throw Object.assign(new Error('HTTP 503'), { status: 503 });
    },
  };

  await harness.hooks.scanLibrary();
  const pendingReference = harness.hooks.state.catalogSavePendingSnapshot;
  const pendingBeforeRetry = catalogPendingDocument(pendingReference);
  harness.hooks.bindEvents();
  await harness.getElement('#retry-catalog-save').dispatch('click');

  assert.equal(writes.length, 2);
  assert.deepEqual(writes[1].snapshot, pendingBeforeRetry, 'Retry keeps sending the same complete snapshot');
  assert.strictEqual(harness.hooks.state.catalogSavePendingSnapshot, pendingReference, 'failed Retry preserves the pending snapshot reference');
  assert.deepEqual(catalogPendingDocument(harness.hooks.state.catalogSavePendingSnapshot), pendingBeforeRetry);
  assert.equal(harness.getElement('#catalog-save-warning').hidden, false);
  assert.equal(harness.getElement('#retry-catalog-save').hidden, false);
  assert.equal(
    harness.getElement('#catalog-save-message').textContent,
    'Scan terminé — cache catalogue non sauvegardé. Les résultats restent affichés; réessayez sans relancer le scan.',
  );
  assert.equal(
    harness.getElement('#status-banner').textContent,
    'Nouvelle tentative de sauvegarde échouée; résultats conservés, aucun rescan effectué.',
  );
  assert.equal(harness.hooks.state.catalogSaveBlocked, true);
  assert.equal(harness.getScanCount(), 1, 'failed Retry still does not rescan');
});

test('video fit controls adapt to intrinsic dimensions, expose their state, and ignore invalid sizes', async () => {
  const { harness, player } = await createPlaybackStartHarness();
  const stage = harness.getElement('#player-stage');
  const controls = harness.getElement('#player-fit-controls');
  const contain = harness.getElement('#video-fit-contain');
  const cover = harness.getElement('#video-fit-cover');
  assert.equal(controls.hidden, false);
  assert.equal(stage.dataset.mediaKind, 'video');
  assert.equal(stage.dataset.videoFit, 'contain');
  player.videoWidth = 1080;
  player.videoHeight = 1920;
  player.onloadedmetadata();
  assert.equal(stage.style.getPropertyValue('--video-ratio'), String(1080 / 1920));
  await cover.dispatch('click');
  assert.equal(stage.dataset.videoFit, 'cover');
  assert.equal(cover.getAttribute('aria-pressed'), 'true');
  assert.equal(contain.getAttribute('aria-pressed'), 'false');
  player.videoWidth = 1920;
  player.videoHeight = 1080;
  player.onresize();
  assert.equal(stage.style.getPropertyValue('--video-ratio'), String(1920 / 1080));
  player.videoWidth = 0;
  player.videoHeight = 0;
  player.onresize();
  assert.equal(stage.style.getPropertyValue('--video-ratio'), String(1920 / 1080), 'invalid dimensions leave the last valid ratio');
  await contain.dispatch('click');
  assert.equal(stage.dataset.videoFit, 'contain');
  assert.equal(contain.getAttribute('aria-pressed'), 'true');
  assert.equal(cover.getAttribute('aria-pressed'), 'false');
});

test('audio hides video fit controls and clears the previous video ratio', async () => {
  const { harness } = await createPlaybackStartHarness({ type: 'music' });
  assert.equal(harness.getElement('#player-fit-controls').hidden, true);
  assert.equal(harness.getElement('#player-stage').dataset.mediaKind, 'audio');
  assert.equal(harness.getElement('#player-stage').style.getPropertyValue('--video-ratio'), '');
});

test('video fit layout provides an accessible group and preserves aspect ratio within the viewport', () => {
  const group = pageElementOpeningTag('player-fit-controls');
  assert.equal(pageElementAttribute(group, 'role'), 'group');
  assert.ok(pageElementAttribute(group, 'aria-label'));
  for (const id of ['video-fit-contain', 'video-fit-cover']) {
    const button = pageElementOpeningTag(id);
    assert.match(button, /^<button\b/i);
    assert.equal(pageElementAttribute(button, 'type'), 'button');
    assert.match(pageElementAttribute(button, 'aria-pressed'), /^(true|false)$/);
  }
  const css = fs.readFileSync(path.join(appRoot, 'assets/css/app.css'), 'utf8');
  assert.match(css, /aspect-ratio:\s*var\(--video-ratio/);
  assert.match(css, /object-fit:\s*contain/);
  assert.match(css, /\[data-video-fit=["']?cover["']?\]\s+video\s*\{[^}]*object-fit:\s*cover/);
  assert.match(css, /75vh/);
});

test('upload pacing subtracts network wait and bounds the remaining cooperative yield', async () => {
  for (const [networkMs, expectedWait] of [[0, 25], [5, 23], [40, 0], [1000, 0]]) {
    let clock = 0;
    const waits = [];
    const { queue, uploadCalls } = makeSyntheticUploadQueue({
      options: {
        chunkSize: 2,
        now: () => clock,
        onCheckpoint: (reason) => { if (reason === 'upload-attempt') clock += 12; },
        sleep: async (ms) => { waits.push(ms); clock += ms; },
      },
      fetchHandler: async () => { clock += networkMs; return { ok: true, status: 201 }; },
    });
    queue.enqueue([syntheticVideoFile(4)]);
    await queue.start(syntheticWritableGrant);
    assert.deepEqual(waits, expectedWait ? [expectedWait] : [], 'network time reduces the capped wait');
    assert.equal(uploadCalls.length, 2);
    assert.equal(queue.getItems()[0].status, 'done');
  }
});

test('visible and hidden timer delays remain diagnostic without reducing upload limits', async () => {
  for (const [beforeHidden, afterHidden] of [[false, false], [true, false], [false, true], [true, true]]) {
    let clock = 0;
    const document = { hidden: beforeHidden, visibilityState: beforeHidden ? 'hidden' : 'visible' };
    const waits = [];
    const { queue, uploadCalls } = makeSyntheticUploadQueue({
      document,
      options: {
        chunkSize: 2,
        now: () => clock,
        onCheckpoint: (reason) => { if (reason === 'upload-attempt') clock += 5; },
        sleep: async (ms) => {
          waits.push(ms);
          clock += ms + 100;
          document.hidden = afterHidden;
          document.visibilityState = afterHidden ? 'hidden' : 'visible';
        },
      },
    });
    const initial = queue.getState();
    queue.enqueue([syntheticVideoFile(6)]);
    await queue.start(syntheticWritableGrant);
    const final = queue.getState();
    assert.equal(waits.length, 2);
    assert.ok(waits.every((ms) => ms > 0 && ms <= 25));
    assert.deepEqual(uploadCalls.map((call) => call.body.size), [2, 2, 2]);
    assert.equal(final.chunkSize, initial.chunkSize);
    assert.equal(final.effectiveUploadDutyCyclePercent, initial.effectiveUploadDutyCyclePercent);
    assert.equal(final.lastEventLoopLagMs, afterHidden ? 0 : 100, "only visible-to-visible samples are retained");
  }
});

test('upload copy explains the bounded cooperative wait without promising a CPU quota', () => {
  const html = fs.readFileSync(path.join(appRoot, 'assets/index.html'), 'utf8');
  const app = fs.readFileSync(path.join(appRoot, 'assets/js/app.js'), 'utf8');
  const intro = html.match(/<p class="upload-intro">([\s\S]*?)<\/p>/)?.[1] || '';
  assert.match(intro, /temps passé à attendre le réseau est déduit/i);
  assert.match(intro, /25 ms/);
  assert.match(app, /temps réseau déjà écoulé est déduit/i);
  assert.match(app, /ne constitue pas un quota CPU/i);
  assert.match(app, /retards de timers ne réduisent pas la taille des blocs/i);
});

test('upload panel stays on Home while active work remains reachable from other views', async () => {
  const harness = loadCatalogSaveHarness({ playerControls: true });
  const panel = harness.getElement('#upload-panel');
  const activity = harness.getElement('#upload-activity');
  harness.hooks.bindEvents();
  for (const view of ['library', 'details', 'player']) {
    harness.hooks.setView(view);
    assert.equal(panel.hidden, true, view + ': upload controls must not precede the view');
    assert.equal(activity.hidden, true, view + ': no activity indicator for an empty queue');
  }
  harness.hooks.state.uploadHasWork = true;
  harness.hooks.setView('player');
  assert.equal(activity.hidden, false);
  assert.match(harness.getElement('#upload-activity-status').textContent, /attendent/i);
  harness.hooks.state.uploadRunning = true;
  harness.hooks.setView('library');
  assert.equal(activity.hidden, false);
  assert.match(harness.getElement('#upload-activity-status').textContent, /en cours/i);
  await harness.getElement('#upload-activity-open').dispatch('click');
  assert.equal(harness.hooks.state.activeView, 'home');
  assert.equal(panel.hidden, false);
  assert.equal(activity.hidden, true);
  assert.equal(harness.document.activeElement, harness.getElement('#upload-title'), 'return action focuses the upload heading');
});

test('upload activity follows queue changes while playback remains visible', () => {
  const harness = loadCatalogSaveHarness();
  const { hooks } = harness;
  let items = [{ id: 'one', relativePath: 'Film.mp4', size: 10, offset: 0, status: 'queued' }];
  let running = false;
  hooks.state.uploadQueue = {
    getItems: () => items,
    getState: () => ({
      running, maxFiles: 1000, maxBytes: 1024, chunkSize: 1024, chunkSizeCeiling: 1024,
      effectiveUploadDutyCyclePercent: 30, crossTabLockAvailable: true,
    }),
  };
  hooks.setView('player');
  hooks.renderUploadQueue();
  assert.equal(harness.getElement('#upload-panel').hidden, true);
  assert.equal(harness.getElement('#upload-activity').hidden, false, 'queued work is discoverable');
  running = true;
  items = [{ ...items[0], status: 'uploading', offset: 5 }];
  hooks.renderUploadQueue();
  assert.match(harness.getElement('#upload-activity-status').textContent, /en cours/i);
  running = false;
  items = [{ ...items[0], status: 'done', offset: 10 }];
  hooks.renderUploadQueue();
  assert.equal(harness.getElement('#upload-activity').hidden, true, 'completed work clears the indicator');
  assert.equal(hooks.state.activeView, 'player', 'queue updates do not navigate away from playback');
});

test('TMDb requires explicit search and selection, saves privately and preserves overrides on rescan', async () => {
  const calls = [];
  const writes = [];
  const item = { id: 'grant:film.mp4', grantId: 'grant', type: 'movie', title: 'Nom local',
    mediaPath: 'film.mp4', relativePath: 'film.mp4' };
  const result = { id: 12, type: 'movie', title: 'Titre TMDb', year: 2020, overview: 'Synopsis',
    genres: ['Drame'], cast: ['Actrice'], rating: 7, durationMinutes: 95,
    source: { provider: 'TMDb', id: 12, mediaType: 'movie', retrievedAt: '2026-12-15T00:00:00.000Z' } };
  const h = loadCatalogSaveHarness({ metadata: {
    async search(args) { calls.push(['search', args]); return [result]; },
    async details(args) { calls.push(['details', args]); return result; }
  } });
  h.hooks.state.items = [item];
  h.hooks.state.selected = item;
  h.hooks.state.grants = [{ grantId: 'grant', stale: false }];
  h.hooks.state.client = { async writeData(name, data) { writes.push({ name, data: JSON.parse(JSON.stringify(data)) }); } };
  h.hooks.openMetadataPanel();
  assert.equal(calls.length, 0, 'opening the panel does not transmit a title');
  assert.equal(h.getElement('#metadata-query').value, 'Nom local');
  h.getElement('#metadata-token').value = 'secret_token_123456';
  await h.hooks.searchMetadata({ preventDefault() {} });
  assert.equal(calls.length, 1);
  assert.equal(calls[0][1].query, 'Nom local');
  assert.equal(writes.length, 0, 'search does not persist');
  const button = h.getElement('#metadata-results').children[0].children[0];
  assert.match(button.textContent, /Titre TMDb/);
  await button.dispatch('click');
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(calls.length, 2);
  assert.equal(calls[1][1].id, 12);
  assert.equal(h.getElement('#metadata-token').value, '');
  assert.equal(h.getElement('#metadata-preview').hidden, false);
  assert.equal(writes.length, 0, 'preview does not persist');
  await h.hooks.applyMetadata();
  assert.equal(writes.length, 1);
  assert.equal(writes[0].name, 'catalog.json');
  assert.equal(writes[0].data.items[0].id, item.id);
  assert.equal(writes[0].data.items[0].title, 'Titre TMDb');
  assert.ok(!JSON.stringify(writes).includes('secret_token_123456'));
  assert.match(h.getElement('#metadata-save-status').textContent, /catalogue privé/);
  const rescanned = h.hooks.preserveMetadataOverrides([{ ...item, title: 'Nouveau nom local' }], h.hooks.state.items);
  assert.equal(rescanned[0].title, 'Titre TMDb');
  assert.equal(rescanned[0].mediaPath, item.mediaPath);
  assert.equal(rescanned[0].metadataOverride.id, 12);
  const different = h.hooks.preserveMetadataOverrides([{ ...item, grantId: 'other' }], h.hooks.state.items);
  assert.equal(different[0].title, 'Nom local', 'overrides cannot cross grants');
});

test('TMDb close aborts pending requests and failed private saves remain retryable', async () => {
  let signal;
  let resolveSearch;
  let fail = true;
  const item = { id: 'grant:film.mp4', grantId: 'grant', type: 'movie', title: 'Film', mediaPath: 'film.mp4' };
  const result = { id: 9, type: 'movie', title: 'Fiche',
    source: { provider: 'TMDb', id: 9, mediaType: 'movie', retrievedAt: '2026-12-15T00:00:00.000Z' } };
  const h = loadCatalogSaveHarness({ metadata: {
    search(args) { signal = args.signal; return new Promise(resolve => { resolveSearch = resolve; }); },
    async details() { return result; }
  } });
  h.hooks.state.items = [item];
  h.hooks.state.selected = item;
  h.hooks.state.grants = [{ grantId: 'grant', stale: false }];
  const writes = [];
  h.hooks.state.client = { async writeData(name, data) { if (fail) throw Error('offline'); writes.push({ name, data }); } };
  h.hooks.openMetadataPanel();
  h.getElement('#metadata-token').value = 'secret_token_123456';
  const pending = h.hooks.searchMetadata({ preventDefault() {} });
  h.hooks.resetMetadataPanel();
  assert.equal(signal.aborted, true);
  assert.equal(h.getElement('#metadata-token').value, '');
  resolveSearch([result]);
  await pending;
  assert.equal(h.getElement('#metadata-results').children.length, 0, 'late results are ignored');
  h.hooks.openMetadataPanel();
  h.getElement('#metadata-token').value = 'secret_token_123456';
  await h.hooks.previewMetadata('movie', 9, item);
  await h.hooks.applyMetadata();
  assert.match(h.getElement('#metadata-save-status').textContent, /échouée/);
  assert.ok(h.hooks.state.catalogSavePendingSnapshot);
  fail = false;
  assert.equal(await h.hooks.retryCatalogSave(), true);
  assert.equal(writes.length, 1);
  assert.ok(!JSON.stringify(writes).includes('secret_token_123456'));
});
