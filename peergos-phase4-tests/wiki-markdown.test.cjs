const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const repoRoot = path.resolve(__dirname, '..');
const appPath = process.env.GUUU_WIKI_APP_SOURCE || path.join(repoRoot, 'peergos-wiki/assets/js/app.js');

function node(tagName, nodeType = 1, initialText = '') {
  const attributes = new Map();
  const element = {
    nodeType,
    tagName: nodeType === 1 ? String(tagName).toUpperCase() : undefined,
    nodeName: nodeType === 1 ? String(tagName).toUpperCase() : nodeType === 3 ? '#text' : '#document-fragment',
    childNodes: [],
    children: [],
    parentNode: null,
    className: '',
    attributes,
    append(...items) {
      for (let item of items) {
        if (typeof item === 'string') item = document.createTextNode(item);
        if (!item) continue;
        const nodes = item.nodeType === 11 ? [...item.childNodes] : [item];
        if (item.nodeType === 11) item.replaceChildren();
        for (const child of nodes) {
          child.parentNode = this;
          this.childNodes.push(child);
          if (child.nodeType === 1) this.children.push(child);
        }
      }
    },
    appendChild(item) { this.append(item); return item; },
    replaceChildren(...items) {
      for (const child of this.childNodes) child.parentNode = null;
      this.childNodes = [];
      this.children = [];
      this.append(...items);
    },
    setAttribute(name, value) { attributes.set(String(name).toLowerCase(), String(value)); },
    getAttribute(name) { return attributes.get(String(name).toLowerCase()) ?? null; },
    removeAttribute(name) { attributes.delete(String(name).toLowerCase()); },
  };
  let text = String(initialText ?? '');
  Object.defineProperty(element, 'textContent', {
    get() { return text + element.childNodes.map((child) => child.textContent).join(''); },
    set(value) {
      text = String(value ?? '');
      for (const child of element.childNodes) child.parentNode = null;
      element.childNodes = [];
      element.children = [];
    },
  });
  Object.defineProperty(element, 'innerHTML', {
    get() { throw new Error('Tests interdit `innerHTML` pendant le rendu Wiki.'); },
    set() { throw new Error('Tests interdit `innerHTML` pendant le rendu Wiki.'); },
  });
  for (const name of ['href', 'target', 'rel']) {
    Object.defineProperty(element, name, {
      get() { return attributes.get(name) || ''; },
      set(value) { attributes.set(name, String(value)); },
    });
  }
  element.classList = {
    add(...names) {
      element.className = [...new Set(`${element.className} ${names.join(' ')}`.trim().split(/\s+/).filter(Boolean))].join(' ');
    },
    contains(name) { return element.className.split(/\s+/).includes(name); },
  };
  element.contains = (candidate) => element === candidate || element.childNodes.some((child) => child.contains?.(candidate));
  return element;
}

const createdElements = [];
const document = {
  createElement(tagName) {
    const element = node(tagName);
    createdElements.push(element);
    return element;
  },
  createTextNode(value) { return node('#text', 3, value); },
  createDocumentFragment() { return node('#document-fragment', 11); },
  addEventListener() {},
};

function tree(root) {
  const result = [];
  const visit = (item) => {
    result.push(item);
    for (const child of item.childNodes || []) visit(child);
  };
  visit(root);
  return result;
}

function rendererHarness() {
  createdElements.length = 0;
  const window = { PEERGOS_API_BASE: '/peergos-api/v0', addEventListener() {} };
  vm.runInNewContext(fs.readFileSync(appPath, 'utf8'), {
    window,
    document,
    URL,
    URLSearchParams,
    console,
  }, { filename: appPath });
  assert.equal(typeof window.WikiMarkdownPreview?.render, 'function', 'Wiki exposes its DOM renderer for direct tests');
  return { renderer: window.WikiMarkdownPreview, window };
}

function editorHarness() {
  const elements = new Map();
  const documentListeners = new Map();
  const requests = [];
  const tagBySelector = {
    '#markdown': 'textarea', '#preview': 'div', '#save-note': 'button', '#save-as': 'button',
    '#new-note': 'button', '#choose-folder': 'button', '#write-folder': 'button', '#refresh': 'button',
    '#search': 'input', '#file-list': 'ul', '#file-count': 'p', '#status': 'p', '#save-mode': 'p',
    '#doc-title': 'h1',
  };
  const appDocument = {
    documentElement: { lang: '' },
    addEventListener(type, callback) { documentListeners.set(type, callback); },
    createElement(tagName) { return node(tagName); },
    createTextNode(value) { return node('#text', 3, value); },
    createDocumentFragment() { return node('#document-fragment', 11); },
    querySelector(selector) {
      if (!elements.has(selector)) {
        const element = node(tagBySelector[selector] || 'div');
        element.id = selector.replace(/^#/, '');
        element.value = '';
        element.disabled = false;
        element.dataset = {};
        element.listeners = new Map();
        element.addEventListener = (type, callback) => {
          const callbacks = element.listeners.get(type) || [];
          callbacks.push(callback);
          element.listeners.set(type, callbacks);
        };
        element.dispatch = async (type, event = {}) => {
          let result;
          for (const callback of element.listeners.get(type) || []) result = await callback({ target: element, ...event });
          return result;
        };
        elements.set(selector, element);
      }
      return elements.get(selector);
    },
  };
  const window = {
    PEERGOS_API_BASE: '/peergos-api/v0',
    addEventListener() {},
    confirm() { return true; },
    prompt() { return 'note.md'; },
  };
  const fetch = async (url, options = {}) => {
    requests.push({ url: String(url), ...options });
    return {
      ok: true,
      status: 200,
      async text() { return '# Initial'; },
      async json() { return {}; },
    };
  };
  vm.runInNewContext(fs.readFileSync(appPath, 'utf8'), {
    window,
    document: appDocument,
    location: { search: '?path=%2Fnotes%2Fexample.md' },
    navigator: { language: 'fr' },
    URL,
    URLSearchParams,
    fetch,
    console,
  }, { filename: appPath });
  return { appDocument, documentListeners, elements, requests, window };
}

test('Wiki renders its documented safe Markdown subset with allowlisted DOM elements', () => {
  const { renderer } = rendererHarness();
  const target = node('div');
  renderer.render([
    '# Titre',
    '',
    '- puce avec **gras**, *emphase* et `code`, foo_bar_baz, __constant__ et _nom_',
    '3. élément ordonné',
    '> citation',
    '',
    '```js',
    'const answer = 42 < 50;',
    '```',
    '[HTTP](http://example.test/a) et [HTTPS](https://example.test/b)',
  ].join('\n'), target);

  const elements = tree(target).filter((item) => item.nodeType === 1);
  const names = elements.map((item) => item.tagName);
  const allowed = new Set(['DIV', 'P', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'UL', 'OL', 'LI', 'BLOCKQUOTE', 'STRONG', 'EM', 'CODE', 'PRE', 'A']);
  assert.ok(names.every((name) => allowed.has(name)), `unexpected DOM element: ${names.find((name) => !allowed.has(name))}`);
  assert.equal(elements.find((item) => item.tagName === 'H1').textContent, 'Titre');
  assert.ok(elements.some((item) => item.tagName === 'UL'));
  const orderedList = elements.find((item) => item.tagName === 'OL');
  assert.ok(orderedList);
  assert.equal(orderedList.getAttribute('start'), '3', 'the ordered list preserves a non-default first number');
  assert.equal(elements.filter((item) => item.tagName === 'LI').length, 2);
  assert.ok(elements.some((item) => item.tagName === 'STRONG' && item.textContent === 'gras'));
  assert.ok(elements.some((item) => item.tagName === 'EM' && item.textContent === 'emphase'));
  assert.equal(elements.filter((item) => item.tagName === 'EM').length, 1, 'underscores remain literal and do not italicize identifiers');
  assert.ok(target.textContent.includes('foo_bar_baz, __constant__ et _nom_'));
  assert.ok(elements.some((item) => item.tagName === 'CODE' && item.textContent === 'code'));
  assert.ok(elements.some((item) => item.tagName === 'BLOCKQUOTE' && item.textContent === 'citation'));
  const fencedCode = elements.find((item) => item.tagName === 'PRE');
  assert.equal(fencedCode.children[0].tagName, 'CODE');
  assert.equal(fencedCode.textContent, 'const answer = 42 < 50;');

  const anchors = elements.filter((item) => item.tagName === 'A');
  assert.deepEqual(anchors.map((item) => item.href), ['http://example.test/a', 'https://example.test/b']);
  for (const anchor of anchors) {
    assert.equal(anchor.target, '_blank');
    assert.equal(anchor.rel, 'noopener noreferrer');
  }
});

test('Wiki keeps raw HTML, event attributes, image syntax and XSS-shaped labels inert text', () => {
  const { renderer } = rendererHarness();
  const target = node('div');
  const rawHtml = '<img src=x onerror=alert(1)><script>alert(1)</script><div onclick="alert(1)">texte</div>';
  const imageSyntax = '![alt](https://images.example.test/pixel.png)';
  const source = `${rawHtml}\n\n${imageSyntax}\n\n[<img src=x onerror=alert(1)>](https://safe.example.test/)\n\n[x" onclick="alert(1)](https://safe.example.test/)`;
  renderer.render(source, target);

  const elements = tree(target).filter((item) => item.nodeType === 1);
  assert.ok(target.textContent.includes(rawHtml));
  assert.ok(target.textContent.includes(imageSyntax), 'unsupported image Markdown remains visible as literal source');
  assert.ok(!elements.some((item) => ['IMG', 'SCRIPT', 'SVG', 'IFRAME'].includes(item.tagName)));
  assert.equal(elements.filter((item) => item.tagName === 'A').length, 2, 'only the two explicit safe Markdown links become anchors');
  assert.ok(elements.every((item) => [...item.attributes.keys()].every((name) => !/^on/i.test(name))));
  assert.ok(elements.slice(1).every((item) => createdElements.includes(item)), 'rendered elements were created through the allowlisted DOM builder');
});

test('Wiki leaves unsafe, malformed and protocol-relative link URLs as source text', () => {
  const { renderer } = rendererHarness();
  const target = node('div');
  const source = [
    '[javascript](javascript:alert(1))',
    '[data](data:text/html,<script>alert(1)</script>)',
    '[relative](//evil.example.test/path)',
    '[control](https://safe.example.test/\u0001payload)',
    '[malformed](https://[broken)',
    '[unclosed](https://safe.example.test/path',
  ].join('\n');
  assert.doesNotThrow(() => renderer.render(source, target));
  const elements = tree(target).filter((item) => item.nodeType === 1);
  assert.equal(elements.filter((item) => item.tagName === 'A').length, 0);
  assert.ok(target.textContent.includes('[javascript](javascript:alert(1))'));
  assert.ok(target.textContent.includes('[relative](//evil.example.test/path)'));
  assert.ok(target.textContent.includes('[control](https://safe.example.test/\u0001payload)'));
  assert.ok(target.textContent.includes('[malformed](https://[broken)'));
  assert.ok(!elements.some((item) => item.tagName === 'IMG'));
});

test('Wiki preserves malformed inline tokens and unclosed code fences without throwing or dropping source', () => {
  const { renderer } = rendererHarness();
  const target = node('div');
  const source = 'Texte **gras sans fermeture et `code sans fermeture\n2 * 3 * 4\n** bold **\n```js\nconst x = 1;';
  assert.doesNotThrow(() => renderer.render(source, target));
  assert.ok(target.textContent.includes('**gras sans fermeture'));
  assert.ok(target.textContent.includes('`code sans fermeture'));
  assert.ok(target.textContent.includes('2 * 3 * 4'));
  assert.ok(target.textContent.includes('** bold **'));
  assert.equal(tree(target).filter((item) => item.nodeType === 1 && ['EM', 'STRONG'].includes(item.tagName)).length, 0,
    'arithmetic asterisks and spaced emphasis delimiters remain literal');
  assert.ok(target.textContent.includes('```js'));
  assert.ok(target.textContent.includes('const x = 1;'));
});

test('Wiki bounds only the preview at 100,000 characters and keeps the editor and saved body complete', async () => {
  const { renderer } = rendererHarness();
  assert.equal(renderer.maxCharacters, 100000);
  const preview = node('div');
  const { appDocument, documentListeners, elements, requests } = editorHarness();
  const initialize = documentListeners.get('DOMContentLoaded');
  assert.equal(typeof initialize, 'function');
  await initialize();

  const editor = elements.get('#markdown');
  const completeSource = 'x'.repeat(100005);
  editor.value = completeSource;
  await editor.dispatch('input');
  renderer.render(editor.value, preview);

  const notice = tree(preview).find((item) => item.nodeType === 1 && item.className === 'preview-truncated');
  assert.ok(notice, 'preview announces that rendering was truncated');
  assert.equal(notice.getAttribute('role'), 'status');
  assert.match(notice.textContent, /texte complet reste disponible/i);
  assert.equal(editor.value, completeSource, 'rendering does not truncate the textarea source');
  const visibleSource = preview.childNodes
    .filter((item) => item.className !== 'preview-truncated')
    .map((item) => item.textContent)
    .join('');
  assert.equal(visibleSource.length, 100000, 'only the first 100,000 source characters are converted');

  await elements.get('#save-note').dispatch('click');
  const save = requests.find((request) => request.method === 'PUT');
  assert.ok(save, 'the authorized direct-file route still issues its normal PUT');
  assert.equal(save.body, completeSource, 'the saved request body preserves the full source, including text beyond the preview cap');
  assert.equal(editor.value, completeSource);
  assert.equal(appDocument.documentElement.lang, 'fr');
});

test('Wiki caps rendered lines and DOM nodes for newline-heavy notes', () => {
  const { renderer } = rendererHarness();
  assert.equal(renderer.maxLines, 2000);
  assert.equal(renderer.maxNodes, 1200);
  const target = node('div');
  const source = '\n'.repeat(100000);

  const stats = renderer.render(source, target);

  assert.ok(stats.linesScanned <= renderer.maxLines, 'line parsing stops at the documented budget');
  assert.ok(stats.nodesAppended <= renderer.maxNodes, 'the renderer never appends more than the total DOM node budget');
  assert.equal(tree(target).length - 1, stats.nodesAppended, 'the reported DOM count matches the constructed tree');
  assert.equal(stats.truncated, true);
  const notice = tree(target).find((item) => item.nodeType === 1 && item.className === 'preview-truncated');
  assert.ok(notice, 'line-budget exhaustion is visible');
  assert.equal(notice.getAttribute('role'), 'status');
  assert.match(notice.textContent, /limite|budget|aperçu/i);
});

test('Wiki caps inline token nodes and preserves the complete source on save', async () => {
  const { renderer } = rendererHarness();
  assert.equal(renderer.maxNodes, 1200);
  const target = node('div');
  const completeSource = '**x**'.repeat(26001);

  const stats = renderer.render(completeSource, target);

  assert.ok(stats.nodesAppended <= renderer.maxNodes, 'inline tokens share the global node budget');
  assert.equal(tree(target).length - 1, stats.nodesAppended, 'the reported node count includes nested inline nodes');
  assert.equal(stats.truncated, true);
  const notice = tree(target).find((item) => item.nodeType === 1 && item.className === 'preview-truncated');
  assert.ok(notice, 'inline-budget exhaustion is visible');
  assert.equal(notice.getAttribute('role'), 'status');

  const { documentListeners, elements, requests } = editorHarness();
  await documentListeners.get('DOMContentLoaded')();
  const editor = elements.get('#markdown');
  editor.value = completeSource;
  await editor.dispatch('input');
  const editorPreview = elements.get('#preview');
  assert.ok(tree(editorPreview).length - 1 <= renderer.maxNodes);
  assert.equal(editor.value, completeSource, 'preview limits never modify textarea contents');

  await elements.get('#save-note').dispatch('click');
  const save = requests.find((request) => request.method === 'PUT');
  assert.ok(save, 'the note continues through the existing save route');
  assert.equal(save.body, completeSource, 'the complete note, including text outside the rendered preview, is saved');
  assert.equal(editor.value, completeSource);
});
