((root, factory) => {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.ComicReaderImageLimits = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, () => {
  'use strict';

  const MAX_ENCODED_BYTES = 48 * 1024 * 1024;
  const MAX_PIXELS = 16_000_000;
  const MAX_HEADER_BYTES = 64 * 1024;
  const FORMATS = Object.freeze({ jpg: 'JPEG', jpeg: 'JPEG', png: 'PNG', webp: 'WEBP', gif: 'GIF' });
  const MIME_TYPES = Object.freeze({ JPEG: 'image/jpeg', PNG: 'image/png', WEBP: 'image/webp', GIF: 'image/gif' });
  const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  const JPEG_START_OF_FRAME = new Set([0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf]);

  function asBytes(input) {
    if (input instanceof Uint8Array) return input;
    if (input instanceof ArrayBuffer) return new Uint8Array(input);
    if (ArrayBuffer.isView(input)) return new Uint8Array(input.buffer, input.byteOffset, input.byteLength);
    throw new TypeError('En-tête d’image illisible.');
  }

  function extensionFormat(value) {
    const name = String(value || '').split(/[\\/]/).pop();
    const extension = name.includes('.') ? name.slice(name.lastIndexOf('.') + 1).toLowerCase() : name.toLowerCase();
    return FORMATS[extension] || null;
  }

  function matchesPrefix(bytes, signature) {
    const length = Math.min(bytes.length, signature.length);
    for (let index = 0; index < length; index += 1) {
      if (bytes[index] !== signature[index]) return false;
    }
    return bytes.length < signature.length ? null : true;
  }

  function uint16be(bytes, offset) { return (bytes[offset] << 8) | bytes[offset + 1]; }
  function uint32be(bytes, offset) { return (((bytes[offset] << 24) >>> 0) + (bytes[offset + 1] << 16) + (bytes[offset + 2] << 8) + bytes[offset + 3]); }
  function uint16le(bytes, offset) { return bytes[offset] | (bytes[offset + 1] << 8); }
  function uint24le(bytes, offset) { return bytes[offset] | (bytes[offset + 1] << 8) | (bytes[offset + 2] << 16); }
  function uint32le(bytes, offset) { return (bytes[offset] + (bytes[offset + 1] << 8) + (bytes[offset + 2] << 16) + (bytes[offset + 3] * 0x1000000)); }

  function dimensions(format, width, height, expectedExtension, maxPixels = MAX_PIXELS) {
    if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) || width <= 0 || height <= 0) {
      throw new Error('Dimensions d’image invalides ou absentes.');
    }
    if (width * height > maxPixels) throw new Error('Planche trop grande : maximum 16 millions de pixels par image.');
    const expectedFormat = extensionFormat(expectedExtension);
    if (!expectedFormat) throw new Error('Extension d’image non prise en charge.');
    if (expectedFormat !== format) throw new Error(`Le contenu de la planche est ${format}, mais son extension ne correspond pas.`);
    return { format, width, height };
  }

  function parseJpeg(bytes, expectedExtension, maxPixels) {
    if (bytes.length < 2) return null;
    if (bytes[0] !== 0xff || bytes[1] !== 0xd8) throw new Error('En-tête d’image inconnu ou invalide.');
    let offset = 2;
    while (offset < bytes.length) {
      if (bytes[offset] !== 0xff) throw new Error('En-tête JPEG mal formé.');
      while (offset < bytes.length && bytes[offset] === 0xff) offset += 1;
      if (offset >= bytes.length) return null;
      const marker = bytes[offset];
      offset += 1;
      if (marker === 0xd9 || marker === 0xda) throw new Error('L’en-tête JPEG ne contient pas de dimensions.');
      if (marker === 0x00) throw new Error('En-tête JPEG mal formé.');
      if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue;
      if (offset + 2 > bytes.length) return null;
      const segmentLength = uint16be(bytes, offset);
      if (segmentLength < 2) throw new Error('Segment JPEG mal formé.');
      if (JPEG_START_OF_FRAME.has(marker)) {
        if (segmentLength < 8) throw new Error('Segment JPEG de dimensions mal formé.');
        if (offset + segmentLength > bytes.length) return null;
        const height = uint16be(bytes, offset + 3);
        const width = uint16be(bytes, offset + 5);
        const components = bytes[offset + 7];
        if (!components || segmentLength < 8 + (3 * components)) throw new Error('Segment JPEG de dimensions mal formé.');
        return dimensions('JPEG', width, height, expectedExtension, maxPixels);
      }
      if (offset + segmentLength > bytes.length) return null;
      offset += segmentLength;
    }
    return null;
  }

  function parsePng(bytes, expectedExtension, maxPixels) {
    const match = matchesPrefix(bytes, PNG_SIGNATURE);
    if (match === null) return null;
    if (match === false) return undefined;
    if (bytes.length < 24) return null;
    const ihdrLength = uint32be(bytes, 8);
    if (ihdrLength !== 13 || bytes[12] !== 0x49 || bytes[13] !== 0x48 || bytes[14] !== 0x44 || bytes[15] !== 0x52) {
      throw new Error('En-tête PNG mal formé.');
    }
    return dimensions('PNG', uint32be(bytes, 16), uint32be(bytes, 20), expectedExtension, maxPixels);
  }

  function parseGif(bytes, expectedExtension, maxPixels) {
    const signature = [0x47, 0x49, 0x46];
    for (let index = 0; index < Math.min(bytes.length, signature.length); index += 1) {
      if (bytes[index] !== signature[index]) return undefined;
    }
    if (bytes.length < signature.length) return null;
    if (bytes.length < 6) return null;
    const header = String.fromCharCode(bytes[3], bytes[4], bytes[5]);
    if (header !== '87a' && header !== '89a') throw new Error('En-tête GIF mal formé.');
    if (bytes.length < 10) return null;
    return dimensions('GIF', uint16le(bytes, 6), uint16le(bytes, 8), expectedExtension, maxPixels);
  }

  function parseWebp(bytes, expectedExtension, maxPixels) {
    const signature = [0x52, 0x49, 0x46, 0x46];
    for (let index = 0; index < Math.min(bytes.length, signature.length); index += 1) {
      if (bytes[index] !== signature[index]) return undefined;
    }
    if (bytes.length < signature.length) return null;
    if (bytes.length < 12) return null;
    if (bytes[8] !== 0x57 || bytes[9] !== 0x45 || bytes[10] !== 0x42 || bytes[11] !== 0x50) {
      throw new Error('En-tête RIFF non reconnu comme une image WebP.');
    }
    if (bytes.length < 20) return null;
    const riffLength = uint32le(bytes, 4);
    const chunkLength = uint32le(bytes, 16);
    const chunk = String.fromCharCode(bytes[12], bytes[13], bytes[14], bytes[15]);
    if (riffLength < 12 || chunkLength > riffLength - 12) throw new Error('En-tête WebP mal formé.');
    if (chunk === 'VP8X') {
      if (chunkLength < 10) throw new Error('En-tête WebP VP8X mal formé.');
      if (bytes.length < 30) return null;
      return dimensions('WEBP', uint24le(bytes, 24) + 1, uint24le(bytes, 27) + 1, expectedExtension, maxPixels);
    }
    if (chunk === 'VP8 ') {
      if (chunkLength < 10) throw new Error('En-tête WebP VP8 mal formé.');
      if (bytes.length < 30) return null;
      if (bytes[23] !== 0x9d || bytes[24] !== 0x01 || bytes[25] !== 0x2a) throw new Error('En-tête WebP VP8 mal formé.');
      return dimensions('WEBP', uint16le(bytes, 26) & 0x3fff, uint16le(bytes, 28) & 0x3fff, expectedExtension, maxPixels);
    }
    if (chunk === 'VP8L') {
      if (chunkLength < 5) throw new Error('En-tête WebP VP8L mal formé.');
      if (bytes.length < 25) return null;
      if (bytes[20] !== 0x2f) throw new Error('En-tête WebP VP8L mal formé.');
      const bits = uint32le(bytes, 21);
      return dimensions('WEBP', (bits & 0x3fff) + 1, ((bits >>> 14) & 0x3fff) + 1, expectedExtension, maxPixels);
    }
    throw new Error('Encodage WebP non pris en charge.');
  }

  function inspect(input, expectedExtension, maxPixels = MAX_PIXELS) {
    const bytes = asBytes(input);
    if (!bytes.length) return null;
    if (!Number.isSafeInteger(maxPixels) || maxPixels <= 0) throw new TypeError('Plafond de pixels invalide.');
    let result;
    if (bytes[0] === 0xff) result = parseJpeg(bytes, expectedExtension, maxPixels);
    else {
      result = parsePng(bytes, expectedExtension, maxPixels);
      if (result === undefined) result = parseGif(bytes, expectedExtension, maxPixels);
      if (result === undefined) result = parseWebp(bytes, expectedExtension, maxPixels);
      if (result === undefined) throw new Error('En-tête d’image inconnu ou invalide.');
    }
    return result;
  }

  function declaredSize(entry) {
    const value = entry && entry._data && entry._data.uncompressedSize;
    if (!Number.isSafeInteger(value) || value <= 0) throw new Error('Taille décompressée invalide pour la planche.');
    return value;
  }

  function encodedLimitLabel(bytes) {
    const mebibyte = 1024 * 1024;
    return bytes >= mebibyte ? `${Math.floor(bytes / mebibyte)} Mio` : `${bytes} octets`;
  }

  function asChunk(value) {
    if (value instanceof Uint8Array) return value;
    if (value instanceof ArrayBuffer) return new Uint8Array(value);
    if (ArrayBuffer.isView(value)) return new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
    throw new Error('Flux de planche invalide.');
  }

  function collectEntry(entry, expectedExtension, options = {}) {
    const maxEncodedBytes = options.maxEncodedBytes === undefined ? MAX_ENCODED_BYTES : options.maxEncodedBytes;
    const maxHeaderBytes = options.maxHeaderBytes === undefined ? MAX_HEADER_BYTES : options.maxHeaderBytes;
    const maxPixels = options.maxPixels === undefined ? MAX_PIXELS : options.maxPixels;
    if (!Number.isSafeInteger(maxEncodedBytes) || maxEncodedBytes <= 0) return Promise.reject(new TypeError('Plafond d’octets invalide.'));
    if (!Number.isSafeInteger(maxHeaderBytes) || maxHeaderBytes <= 0 || maxHeaderBytes > MAX_HEADER_BYTES) return Promise.reject(new TypeError('Plafond d’en-tête invalide.'));
    if (!Number.isSafeInteger(maxPixels) || maxPixels <= 0) return Promise.reject(new TypeError('Plafond de pixels invalide.'));

    let size;
    let stream;
    try {
      size = declaredSize(entry);
      if (size > maxEncodedBytes) throw new Error(`Planche trop volumineuse : limite de ${encodedLimitLabel(maxEncodedBytes)} par image.`);
      if (!entry || typeof entry.internalStream !== 'function') throw new Error('Extraction limitée de la planche indisponible.');
      stream = entry.internalStream('uint8array');
    } catch (error) {
      return Promise.reject(error);
    }

    return new Promise((resolve, reject) => {
      let settled = false;
      let bytesRead = 0;
      let prefixLength = 0;
      let imageInfo = null;
      const prefix = new Uint8Array(maxHeaderBytes);
      let chunks = [];

      const fail = (error) => {
        if (settled) return;
        settled = true;
        chunks = [];
        try { stream.pause(); } catch (_) { /* A closed stream no longer needs pausing. */ }
        reject(error instanceof Error ? error : new Error('Impossible de lire la planche.'));
      };

      stream.on('data', (value) => {
        if (settled) return;
        try {
          const chunk = asChunk(value);
          if (!chunk.byteLength) return;
          if (chunk.byteLength > maxEncodedBytes - bytesRead) {
            fail(new Error(`Planche trop volumineuse : limite de ${encodedLimitLabel(maxEncodedBytes)} par image.`));
            return;
          }
          bytesRead += chunk.byteLength;
          if (typeof options.onBytes === 'function') options.onBytes(bytesRead);
          if (!imageInfo) {
            const copyLength = Math.min(chunk.byteLength, maxHeaderBytes - prefixLength);
            prefix.set(chunk.subarray(0, copyLength), prefixLength);
            prefixLength += copyLength;
            imageInfo = inspect(prefix.subarray(0, prefixLength), expectedExtension, maxPixels);
            if (!imageInfo && prefixLength >= maxHeaderBytes) throw new Error('En-tête d’image incomplet ou trop volumineux.');
          }
          chunks.push(chunk);
        } catch (error) {
          fail(error);
        }
      });
      stream.on('error', () => {
        fail(new Error('Archive ZIP invalide ou taille réelle différente de la déclaration.'));
      });
      stream.on('end', () => {
        if (settled) return;
        if (!imageInfo) {
          try { imageInfo = inspect(prefix.subarray(0, prefixLength), expectedExtension, maxPixels); }
          catch (error) { fail(error); return; }
          if (!imageInfo) { fail(new Error('En-tête d’image incomplet ou mal formé.')); return; }
        }
        if (bytesRead !== size) { fail(new Error('Archive ZIP invalide ou taille réelle différente de la déclaration.')); return; }
        try {
          const createBlob = options.createBlob || ((parts, type) => new Blob(parts, { type }));
          const blob = createBlob(chunks, MIME_TYPES[imageInfo.format]);
          chunks = [];
          settled = true;
          resolve({ blob, format: imageInfo.format, width: imageInfo.width, height: imageInfo.height, bytes: bytesRead });
        } catch (error) {
          fail(new Error('Impossible de préparer la planche dans le navigateur.'));
        }
      });
      try { stream.resume(); }
      catch (_) { fail(new Error('Impossible de démarrer la lecture de la planche.')); }
    });
  }

  return Object.freeze({
    MAX_ENCODED_BYTES,
    MAX_PIXELS,
    MAX_HEADER_BYTES,
    inspect,
    collectEntry,
    declaredSize
  });
});
