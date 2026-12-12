import { parseMediaReleaseCatalog } from './media-catalog.mjs';

export const MAX_MEDIA_CATALOG_BYTES = 5 * 1024 * 1024;

const DEFAULT_API_BASE = '/peergos-api/v0';

export class MediaCatalogError extends Error {
  constructor(message, status = 0) {
    super(message);
    this.name = 'MediaCatalogError';
    this.status = status;
  }
}

function normalizedApiBase(value) {
  const raw = typeof value === 'string' && value.trim() ? value.trim() : DEFAULT_API_BASE;
  if (raw.startsWith('//') || /[\u0000-\u0020\u007f]/.test(raw)) {
    throw new TypeError('L’adresse de l’API Peergos est invalide.');
  }

  let url;
  try {
    url = new URL(raw, globalThis.location?.href || 'https://guuu.invalid/');
  } catch {
    throw new TypeError('L’adresse de l’API Peergos est invalide.');
  }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) {
    throw new TypeError('L’adresse de l’API Peergos est invalide.');
  }

  return url.origin === 'https://guuu.invalid'
    ? url.pathname.replace(/\/+$/, '')
    : url.href.replace(/\/+$/, '');
}

function safeGrant(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)
    || value.stale !== false
    || typeof value.grantId !== 'string'
    || !value.grantId.trim()
    || value.grantId === '.'
    || value.grantId === '..'
    || /[\\/\u0000-\u001f\u007f]/.test(value.grantId)
    || typeof value.path !== 'string') {
    throw new MediaCatalogError('Peergos n’a pas fourni un droit de lecture valide pour le dossier choisi.');
  }

  const rawPath = value.path;
  if (rawPath.startsWith('//') || rawPath.includes('\\') || /[\u0000-\u001f\u007f]/.test(rawPath)) {
    throw new MediaCatalogError('Le chemin du dossier choisi est invalide.');
  }
  const relativePath = rawPath.startsWith('/') ? rawPath.slice(1) : rawPath;
  const trimmedPath = relativePath.replace(/\/+$/, '');
  const segments = trimmedPath ? trimmedPath.split('/') : [];
  if (segments.some((segment) => !segment || segment === '.' || segment === '..' || segment.startsWith('.'))) {
    throw new MediaCatalogError('Le chemin du dossier choisi contient un segment interdit.');
  }

  return {
    grantId: value.grantId,
    segments,
    folderLabel: trimmedPath || 'Dossier partagé'
  };
}

async function expectOk(fetchImpl, url, label) {
  let response;
  try {
    response = await fetchImpl(url, {
      method: 'GET',
      credentials: 'same-origin',
      headers: { Accept: 'application/json' }
    });
  } catch {
    throw new MediaCatalogError(`Impossible de joindre Peergos pour ${label}.`);
  }
  if (!response || typeof response.ok !== 'boolean') {
    throw new MediaCatalogError(`Réponse invalide de Peergos pour ${label}.`);
  }
  if (!response.ok) {
    const subject = response.status === 404 && label === 'le catalogue partagé'
      ? 'Le dossier choisi ne contient pas de catalog.json.'
      : `Peergos a répondu HTTP ${response.status} pour ${label}.`;
    throw new MediaCatalogError(subject, Number(response.status) || 0);
  }
  return response;
}

async function readBoundedJson(response, maxBytes) {
  const contentLength = response.headers?.get?.('Content-Length');
  if (contentLength !== null && contentLength !== undefined && String(contentLength).trim() !== '') {
    if (!/^\d+$/.test(String(contentLength).trim())) {
      throw new MediaCatalogError('Peergos a annoncé une taille de catalogue invalide.');
    }
    if (Number(contentLength) > maxBytes) {
      try { await response.body?.cancel?.(); } catch { /* The response will be discarded. */ }
      throw new MediaCatalogError(`Le catalogue dépasse la limite de ${Math.floor(maxBytes / 1024 / 1024)} Mio.`);
    }
  }

  const reader = response.body?.getReader?.();
  if (!reader) {
    throw new MediaCatalogError('La lecture du catalogue ne permet pas de vérifier sa taille.');
  }

  const chunks = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!(value instanceof Uint8Array)) throw new MediaCatalogError('Peergos a transmis un catalogue invalide.');
      total += value.byteLength;
      if (total > maxBytes) {
        try { await reader.cancel(); } catch { /* The response will be discarded. */ }
        throw new MediaCatalogError(`Le catalogue dépasse la limite de ${Math.floor(maxBytes / 1024 / 1024)} Mio.`);
      }
      chunks.push(value);
    }
  } catch (error) {
    if (error instanceof MediaCatalogError) throw error;
    throw new MediaCatalogError('La lecture du catalogue partagé a échoué.');
  } finally {
    try { reader.releaseLock(); } catch { /* A cancelled reader may already be released. */ }
  }

  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }

  let text;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    throw new MediaCatalogError('Le catalogue partagé n’est pas un texte UTF-8 valide.');
  }
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
  try {
    return JSON.parse(text);
  } catch {
    throw new MediaCatalogError('Le fichier catalog.json contient un JSON invalide.');
  }
}

export function mediaCatalogUrl(apiBase, grantId, relativeSegments = []) {
  if (typeof grantId !== 'string' || !grantId.trim() || grantId === '.' || grantId === '..'
    || /[\\/\u0000-\u001f\u007f]/.test(grantId)) {
    throw new TypeError('Identifiant de dossier Peergos invalide.');
  }
  if (!Array.isArray(relativeSegments) || relativeSegments.some((segment) =>
    typeof segment !== 'string' || !segment || segment === '.' || segment === '..'
    || segment.startsWith('.') || /[\\/\u0000-\u001f\u007f]/.test(segment))) {
    throw new TypeError('Chemin de dossier Peergos invalide.');
  }
  const base = normalizedApiBase(apiBase);
  const encoded = [grantId, ...relativeSegments, 'catalog.json'].map(encodeURIComponent).join('/');
  return `${base}/folder/${encoded}`;
}

/**
 * Ask Peergos for a user-selected folder and read its catalog.json without
 * writing to the folder or the private Agenda calendar. The native picker
 * returns a one-element-or-empty array of READ_CHOSEN_FOLDER grants.
 */
export async function loadSharedMediaCatalog(apiBase, options = {}) {
  const fetchImpl = options.fetchImpl || globalThis.fetch;
  const maxBytes = options.maxBytes === undefined ? MAX_MEDIA_CATALOG_BYTES : options.maxBytes;
  if (typeof fetchImpl !== 'function') throw new TypeError('La fonction fetch n’est pas disponible.');
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 1 || maxBytes > MAX_MEDIA_CATALOG_BYTES) {
    throw new RangeError(`La limite du catalogue doit être comprise entre 1 octet et ${MAX_MEDIA_CATALOG_BYTES} octets.`);
  }

  const base = normalizedApiBase(apiBase);
  const pickerUrl = `${base}/folders?persist=true`;
  const pickerResponse = await expectOk(fetchImpl, pickerUrl, 'le sélecteur de dossier');
  let grants;
  try {
    grants = await pickerResponse.json();
  } catch {
    throw new MediaCatalogError('Peergos a renvoyé une réponse invalide pour le sélecteur de dossier.');
  }
  if (!Array.isArray(grants)) throw new MediaCatalogError('Peergos a renvoyé une liste de dossiers invalide.');
  if (grants.length === 0) {
    return { events: [], accepted: 0, skipped: 0, truncated: false, folderLabel: '', cancelled: true };
  }
  if (grants.length !== 1) {
    throw new MediaCatalogError('Choisissez un seul dossier partagé pour charger son catalogue.');
  }

  const grant = safeGrant(grants[0]);
  const catalogUrl = mediaCatalogUrl(base, grant.grantId, grant.segments);
  const catalogResponse = await expectOk(fetchImpl, catalogUrl, 'le catalogue partagé');
  const catalog = await readBoundedJson(catalogResponse, maxBytes);
  let result;
  try {
    result = parseMediaReleaseCatalog(catalog);
  } catch {
    throw new MediaCatalogError('Le catalogue partagé ne respecte pas le format attendu.');
  }
  if (!result || !Array.isArray(result.events)
    || !Number.isSafeInteger(result.accepted)
    || !Number.isSafeInteger(result.skipped)
    || typeof result.truncated !== 'boolean') {
    throw new MediaCatalogError('Le catalogue partagé ne respecte pas le format attendu.');
  }

  return {
    ...result,
    folderLabel: grant.folderLabel,
    cancelled: false
  };
}
