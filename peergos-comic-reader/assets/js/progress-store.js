(() => {
  'use strict';

  const MIB = 1024 * 1024;
  const LIMITS = Object.freeze({
    maxProgressBytes: MIB,
    maxPickerBytes: MIB,
    maxItems: 10_000,
    maxPickerItems: 10_000,
    maxPathLength: 2_048,
    maxPage: 1_999,
    maxJsonDepth: 16,
    maxJsonTokens: 150_000,
    maxChunks: 8_192
  });

  function cancelBody(body) {
    if (!body || typeof body.cancel !== 'function') return Promise.resolve();
    try { return Promise.resolve(body.cancel()).catch(() => undefined); }
    catch (error) { return Promise.resolve(); }
  }

  function declaredLength(response) {
    const headers = response && response.headers;
    if (!headers || typeof headers.get !== 'function') return null;
    let raw;
    try { raw = headers.get('Content-Length'); } catch (error) { return null; }
    if (typeof raw !== 'string' || !/^\d+$/.test(raw)) return null;
    const value = Number(raw);
    return Number.isSafeInteger(value) ? value : null;
  }

  async function readBytesLimited(response, requestedMaxBytes) {
    if (!Number.isSafeInteger(requestedMaxBytes) || requestedMaxBytes <= 0) {
      throw new RangeError('La limite de lecture JSON est invalide.');
    }
    const maxBytes = Math.min(requestedMaxBytes, LIMITS.maxProgressBytes);
    const body = response && response.body;
    const declared = declaredLength(response);
    if (declared !== null && declared > maxBytes) {
      await cancelBody(body);
      throw new RangeError('La réponse dépasse la limite de taille autorisée.');
    }
    if (!body || typeof body.getReader !== 'function') {
      await cancelBody(body);
      throw new TypeError('La réponse ne fournit pas de flux lisible borné.');
    }

    let reader;
    try { reader = body.getReader(); }
    catch (error) {
      await cancelBody(body);
      throw new TypeError('Le flux de réponse ne peut pas être lu de façon bornée.');
    }

    const chunks = [];
    let totalBytes = 0;
    let totalChunks = 0;
    try {
      while (true) {
        const result = await reader.read();
        if (result.done) break;
        totalChunks += 1;
        if (totalChunks > LIMITS.maxChunks) throw new RangeError('La réponse contient trop de blocs.');
        const chunk = result.value;
        if (!(chunk instanceof Uint8Array) && !(ArrayBuffer.isView(chunk) && chunk.BYTES_PER_ELEMENT === 1)) {
          throw new TypeError('Le flux de réponse contient un bloc illisible.');
        }
        if (chunk.byteLength > maxBytes - totalBytes) throw new RangeError('La réponse dépasse la limite de taille autorisée.');
        if (chunk.byteLength) {
          chunks.push(chunk);
          totalBytes += chunk.byteLength;
        }
      }

      const bytes = new Uint8Array(totalBytes);
      let offset = 0;
      for (const chunk of chunks) {
        bytes.set(chunk, offset);
        offset += chunk.byteLength;
      }
      return bytes;
    } catch (error) {
      try { await reader.cancel(error); } catch (cancelError) { /* preserve the original error */ }
      throw error;
    } finally {
      chunks.length = 0;
      try { reader.releaseLock(); } catch (error) { /* preserve the read result */ }
    }
  }

  function checkJsonStructure(text, maxDepth, maxTokens) {
    let depth = 0;
    let tokens = 0;
    let inString = false;
    let escaped = false;
    let inPrimitive = false;

    for (let index = 0; index < text.length; index += 1) {
      const character = text[index];
      if (inString) {
        if (escaped) escaped = false;
        else if (character === '\\') escaped = true;
        else if (character === '"') inString = false;
        continue;
      }
      if (character === '"') {
        inString = true;
        inPrimitive = false;
        tokens += 1;
      } else if (character === '{' || character === '[') {
        inPrimitive = false;
        depth += 1;
        tokens += 1;
        if (depth > maxDepth) throw new RangeError('Le JSON dépasse la profondeur autorisée.');
      } else if (character === '}' || character === ']') {
        inPrimitive = false;
        depth -= 1;
        if (depth < 0) throw new SyntaxError('Le JSON contient des délimiteurs invalides.');
      } else if (character === ',' || character === ':') {
        inPrimitive = false;
        tokens += 1;
      } else if (/\s/.test(character)) {
        inPrimitive = false;
      } else if (!inPrimitive) {
        inPrimitive = true;
        tokens += 1;
      }
      if (tokens > maxTokens) throw new RangeError('Le JSON contient trop d’éléments.');
    }
    if (inString || depth !== 0) throw new SyntaxError('Le JSON est incomplet.');
  }

  function readJsonResponse(response, options = {}) {
    const requestedLimit = options && options.maxBytes;
    const maxBytes = Number.isSafeInteger(requestedLimit) && requestedLimit > 0
      ? Math.min(requestedLimit, LIMITS.maxProgressBytes)
      : LIMITS.maxProgressBytes;
    const requestedDepth = options && options.maxDepth;
    const maxDepth = Number.isSafeInteger(requestedDepth) && requestedDepth > 0
      ? Math.min(requestedDepth, LIMITS.maxJsonDepth)
      : LIMITS.maxJsonDepth;
    const requestedTokens = options && options.maxTokens;
    const maxTokens = Number.isSafeInteger(requestedTokens) && requestedTokens > 0
      ? Math.min(requestedTokens, LIMITS.maxJsonTokens)
      : LIMITS.maxJsonTokens;

    return readBytesLimited(response, maxBytes).then((bytes) => {
      let text;
      try { text = new TextDecoder('utf-8', { fatal: true }).decode(bytes); }
      catch (error) { throw new TypeError('La réponse contient du texte UTF‑8 invalide.'); }
      checkJsonStructure(text, maxDepth, maxTokens);
      try { return JSON.parse(text); }
      catch (error) { throw new SyntaxError('La réponse contient un JSON invalide.'); }
    });
  }

  function validateArchivePath(path) {
    if (typeof path !== 'string' || !path.startsWith('/') || path.startsWith('//') || path.length > LIMITS.maxPathLength || path.includes('\\')) return false;
    const parts = path.slice(1).split('/');
    if (!parts.length || parts.some((part) => !part || part === '.' || part === '..' || part.startsWith('.') || /[\u0000-\u001f\u007f]/.test(part))) return false;
    const filename = parts[parts.length - 1];
    const dot = filename.lastIndexOf('.');
    const extension = dot >= 0 ? filename.slice(dot + 1).toLowerCase() : '';
    return extension === 'cbz' || extension === 'zip';
  }

  function validatePickerPaths(value) {
    if (!Array.isArray(value)) throw new TypeError('Réponse de sélecteur Peergos invalide.');
    if (value.length > LIMITS.maxPickerItems) throw new RangeError('Le sélecteur contient trop de chemins.');
    if (value.some((path) => !validateArchivePath(path))) throw new TypeError('Le sélecteur contient un chemin de BD invalide.');
    return value;
  }

  function validateProgress(body) {
    if (!body || typeof body !== 'object' || Array.isArray(body) || Object.keys(body).length !== 1 || !Object.hasOwn(body, 'items')) {
      throw new TypeError('Le fichier de progression a une structure invalide.');
    }
    const items = body.items;
    if (!items || typeof items !== 'object' || Array.isArray(items)) {
      throw new TypeError('Le fichier de progression a une structure invalide.');
    }
    const paths = Object.keys(items);
    if (paths.length > LIMITS.maxItems) throw new RangeError('Le fichier de progression contient trop de livres.');
    for (const path of paths) {
      const entry = items[path];
      if (!validateArchivePath(path) || !entry || typeof entry !== 'object' || Array.isArray(entry)) {
        throw new TypeError('Le fichier de progression contient une entrée invalide.');
      }
      const fields = Object.keys(entry);
      if (fields.length !== 2 || !Object.hasOwn(entry, 'page') || !Object.hasOwn(entry, 'updatedAt')
        || !Number.isInteger(entry.page) || entry.page < 0 || entry.page > LIMITS.maxPage
        || !Number.isSafeInteger(entry.updatedAt) || entry.updatedAt < 0) {
        throw new TypeError('Le fichier de progression contient une entrée invalide.');
      }
    }
    return body;
  }

  class ComicReaderProgressStore {
    constructor(options = {}) {
      if (typeof options.url !== 'string' || !options.url) throw new TypeError('Progress store requires a URL.');
      if (typeof options.fetcher !== 'function') throw new TypeError('Progress store requires a fetcher.');
      this.url = options.url;
      this.fetcher = options.fetcher;
      this.saveQueue = Promise.resolve();
    }

    static readJsonResponse(response, options) {
      return readJsonResponse(response, options);
    }

    static validatePickerPaths(value) {
      return validatePickerPaths(value);
    }

    async load() {
      let response;
      try {
        response = await this.fetcher(this.url, { credentials: 'same-origin', headers: { Accept: 'application/json' } });
      } catch (error) {
        throw new Error('Impossible de lire la progression privée.');
      }
      if (response.status === 404) return { items: {} };
      if (!response.ok) throw new Error(`Lecture de progression refusée (HTTP ${response.status}).`);

      let body;
      try { body = await readJsonResponse(response, { maxBytes: LIMITS.maxProgressBytes, maxDepth: LIMITS.maxJsonDepth, maxTokens: LIMITS.maxJsonTokens }); }
      catch (error) { throw new Error('Le fichier de progression est invalide ou dépasse les limites de lecture.'); }
      try { return validateProgress(body); }
      catch (error) { throw new Error(error.message || 'Le fichier de progression a une structure invalide.'); }
    }

    save(snapshot) {
      if (!snapshot || !validateArchivePath(snapshot.path) || !Number.isInteger(snapshot.page) || snapshot.page < 0 || snapshot.page > LIMITS.maxPage) {
        return Promise.reject(new TypeError('Progress snapshot is invalid.'));
      }
      const captured = Object.freeze({ path: snapshot.path, page: snapshot.page });
      const operation = this.saveQueue.then(async () => {
        const progress = await this.load();
        if (!Object.hasOwn(progress.items, captured.path) && Object.keys(progress.items).length >= LIMITS.maxItems) {
          throw new RangeError('La progression contient le nombre maximal de livres.');
        }
        progress.items[captured.path] = { page: captured.page, updatedAt: Date.now() };
        let body;
        try { body = JSON.stringify(progress); }
        catch (error) { throw new Error('La progression ne peut pas être sérialisée.'); }
        let encoded;
        try { encoded = new TextEncoder().encode(body); }
        catch (error) { throw new Error('La progression ne peut pas être encodée en UTF‑8.'); }
        if (encoded.byteLength > LIMITS.maxProgressBytes) throw new RangeError('La progression dépasse la limite de taille autorisée; aucune donnée n’a été tronquée.');

        let response;
        try {
          response = await this.fetcher(this.url, {
            method: 'PUT',
            credentials: 'same-origin',
            headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
            body
          });
        } catch (error) {
          throw new Error('Impossible d’enregistrer la progression privée.');
        }
        if (!response.ok) throw new Error(`Enregistrement de progression refusé (HTTP ${response.status}).`);
        return progress;
      });
      this.saveQueue = operation.catch(() => undefined);
      return operation;
    }
  }

  ComicReaderProgressStore.LIMITS = LIMITS;

  if (typeof module !== 'undefined' && module.exports) module.exports = ComicReaderProgressStore;
  if (typeof window !== 'undefined') window.ComicReaderProgressStore = ComicReaderProgressStore;
})();
