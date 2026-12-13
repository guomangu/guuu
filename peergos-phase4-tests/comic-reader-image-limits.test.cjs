const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const appDir = path.join(__dirname, '..', 'peergos-comic-reader');
const htmlPath = process.env.GUUU_COMIC_HTML_SOURCE || path.join(appDir, 'assets', 'index.html');
const appPath = process.env.GUUU_COMIC_APP_SOURCE || path.join(appDir, 'assets', 'js', 'app.js');
const resourceBudgetPath = process.env.GUUU_COMIC_RESOURCE_BUDGET_MODULE
  || path.join(appDir, 'assets', 'js', 'resource-budget.js');
const limits = require(path.join(appDir, 'assets', 'js', 'image-limits.js'));
const ComicReaderResourceBudget = require(resourceBudgetPath);
const JSZip = require(path.join(appDir, 'assets', 'vendor', 'jszip.min.js'));

function be32(target, offset, value) {
  target[offset] = (value >>> 24) & 0xff;
  target[offset + 1] = (value >>> 16) & 0xff;
  target[offset + 2] = (value >>> 8) & 0xff;
  target[offset + 3] = value & 0xff;
}

function le32(target, offset, value) {
  target[offset] = value & 0xff;
  target[offset + 1] = (value >>> 8) & 0xff;
  target[offset + 2] = (value >>> 16) & 0xff;
  target[offset + 3] = (value >>> 24) & 0xff;
}

function le24(target, offset, value) {
  target[offset] = value & 0xff;
  target[offset + 1] = (value >>> 8) & 0xff;
  target[offset + 2] = (value >>> 16) & 0xff;
}

function png(width, height) {
  const bytes = new Uint8Array(24);
  bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  be32(bytes, 8, 13);
  bytes.set([0x49, 0x48, 0x44, 0x52], 12);
  be32(bytes, 16, width);
  be32(bytes, 20, height);
  return bytes;
}

function jpeg(width, height) {
  return Uint8Array.from([
    0xff, 0xd8, 0xff, 0xc0, 0x00, 0x0b, 0x08,
    (height >>> 8) & 0xff, height & 0xff,
    (width >>> 8) & 0xff, width & 0xff,
    0x01, 0x01, 0x11, 0x00,
  ]);
}

function gif(width, height) {
  const bytes = new Uint8Array(10);
  bytes.set([0x47, 0x49, 0x46, 0x38, 0x39, 0x61]);
  bytes[6] = width & 0xff;
  bytes[7] = (width >>> 8) & 0xff;
  bytes[8] = height & 0xff;
  bytes[9] = (height >>> 8) & 0xff;
  return bytes;
}

function webpVp8x(width, height) {
  const bytes = new Uint8Array(30);
  bytes.set([0x52, 0x49, 0x46, 0x46]);
  le32(bytes, 4, bytes.length - 8);
  bytes.set([0x57, 0x45, 0x42, 0x50, 0x56, 0x50, 0x38, 0x58], 8);
  le32(bytes, 16, 10);
  le24(bytes, 24, width - 1);
  le24(bytes, 27, height - 1);
  return bytes;
}

function webpVp8(width, height) {
  const bytes = new Uint8Array(30);
  bytes.set([0x52, 0x49, 0x46, 0x46]);
  le32(bytes, 4, bytes.length - 8);
  bytes.set([0x57, 0x45, 0x42, 0x50, 0x56, 0x50, 0x38, 0x20], 8);
  le32(bytes, 16, 10);
  bytes.set([0x00, 0x00, 0x00, 0x9d, 0x01, 0x2a], 20);
  bytes[26] = width & 0xff;
  bytes[27] = (width >>> 8) & 0xff;
  bytes[28] = height & 0xff;
  bytes[29] = (height >>> 8) & 0xff;
  return bytes;
}

function webpVp8l(width, height) {
  const bytes = new Uint8Array(25);
  bytes.set([0x52, 0x49, 0x46, 0x46]);
  le32(bytes, 4, bytes.length - 8);
  bytes.set([0x57, 0x45, 0x42, 0x50, 0x56, 0x50, 0x38, 0x4c], 8);
  le32(bytes, 16, 5);
  bytes[20] = 0x2f;
  le32(bytes, 21, (width - 1) | ((height - 1) << 14));
  return bytes;
}

function expectImage(bytes, extension, format, width, height) {
  assert.deepEqual(limits.inspect(bytes, extension), { format, width, height });
}

class MockStream {
  constructor(chunks) {
    this.chunks = chunks;
    this.listeners = new Map();
    this.paused = false;
    this.resumed = false;
  }

  on(event, listener) {
    if (!this.listeners.has(event)) this.listeners.set(event, []);
    this.listeners.get(event).push(listener);
    return this;
  }

  emit(event, value) {
    for (const listener of this.listeners.get(event) || []) listener(value);
  }

  resume() {
    this.resumed = true;
    for (const chunk of this.chunks) {
      if (this.paused) break;
      this.emit('data', chunk);
    }
    if (!this.paused) this.emit('end');
    return this;
  }

  pause() {
    this.paused = true;
    return this;
  }
}

function mockEntry(chunks, declaredSize) {
  const stream = new MockStream(chunks);
  return {
    entry: {
      _data: { uncompressedSize: declaredSize },
      internalStream(type) {
        assert.equal(type, 'uint8array');
        return stream;
      },
    },
    stream,
  };
}

test('image byte and pixel ceilings are explicit', () => {
  assert.equal(limits.MAX_ENCODED_BYTES, 48 * 1024 * 1024);
  assert.equal(limits.MAX_PIXELS, 16_000_000);
  assert.equal(limits.MAX_HEADER_BYTES, 64 * 1024);
});

test('Comic Reader loads the guard before app code and validates pages before creating object URLs', () => {
  const html = fs.readFileSync(htmlPath, 'utf8');
  const app = fs.readFileSync(appPath, 'utf8');
  const budgetScript = html.indexOf('js/resource-budget.js');
  const guardScript = html.indexOf('js/image-limits.js');
  const appScript = html.indexOf('js/app.js');
  const pageStart = app.indexOf('async function pageImage(');
  const pageEnd = app.indexOf('\n  function disposeVertical()', pageStart);
  const pageBody = app.slice(pageStart, pageEnd);
  const guardIndex = pageBody.indexOf('await IMAGE_LIMITS.collectEntry');
  const urlIndex = pageBody.indexOf('URL.createObjectURL(blob)');

  assert.ok(budgetScript >= 0 && guardScript >= 0 && appScript > budgetScript && appScript > guardScript,
    'resource budget and image guard scripts load before app.js');
  assert.ok(pageStart >= 0 && pageEnd > pageStart, 'pageImage remains a distinct extraction boundary');
  assert.ok(guardIndex >= 0 && urlIndex > guardIndex, 'image dimensions and output bytes validate before object URL creation');
  assert.doesNotMatch(pageBody, /entry\.async\(['"]blob['"]\)/, 'the app no longer uses whole-entry accumulation');
  assert.match(pageBody, /actualExpandedBytes/);
  assert.match(pageBody, /RESOURCE_PROFILE\.maxImageBytes/);
  assert.match(pageBody, /RESOURCE_PROFILE\.maxPixels/);
  assert.match(app, /RESOURCE_PROFILE\.maxUncompressedBytes/);
  assert.match(app, /RESOURCE_PROFILE\.maxPages/);
  assert.match(app, /RESOURCE_BUDGET\.readResponseLimited/);
  assert.doesNotMatch(app, /result\.arrayBuffer\(/, 'archive loading has no unbounded arrayBuffer fallback');
  assert.match(html, /id="status"[^>]*role="status"/);
});

test('profile image pixel and encoded-byte caps are enforced by the existing streamed image validator', async () => {
  const profile = ComicReaderResourceBudget.resolveProfile({});
  const nearPixelLimit = png(1414, 1414);
  const overPixelLimit = png(1415, 1415);
  assert.doesNotThrow(() => limits.inspect(nearPixelLimit, 'png', profile.maxPixels));
  assert.throws(() => limits.inspect(overPixelLimit, 'png', profile.maxPixels), /pixels/);

  const tooLarge = mockEntry([png(2, 2)], profile.maxImageBytes + 1);
  await assert.rejects(limits.collectEntry(tooLarge.entry, 'png', {
    maxEncodedBytes: profile.maxImageBytes,
    maxPixels: profile.maxPixels,
  }), /trop volumineuse/);
  assert.equal(tooLarge.stream.resumed, false, 'the selected profile rejects oversized pages before inflation');
});

test('small synthetic JPEG, PNG, GIF, and all WebP header variants expose dimensions', () => {
  expectImage(jpeg(4, 3), 'jpg', 'JPEG', 4, 3);
  expectImage(png(12, 8), 'png', 'PNG', 12, 8);
  expectImage(gif(5, 2), 'gif', 'GIF', 5, 2);
  expectImage(webpVp8x(11, 7), 'webp', 'WEBP', 11, 7);
  expectImage(webpVp8(10, 6), 'webp', 'WEBP', 10, 6);
  expectImage(webpVp8l(9, 5), 'webp', 'WEBP', 9, 5);
});

test('an image exactly at the pixel ceiling is accepted and one pixel over is rejected', () => {
  expectImage(png(4000, 4000), 'png', 'PNG', 4000, 4000);
  assert.throws(() => limits.inspect(png(4001, 4000), 'png'), /16 millions de pixels/);
});

test('zero, malformed, unknown, truncated, and extension-mismatched headers fail closed', async () => {
  assert.throws(() => limits.inspect(png(0, 10), 'png'), /Dimensions d’image/);
  assert.throws(() => limits.inspect(png(10, 0), 'png'), /Dimensions d’image/);

  const malformedPng = png(2, 2);
  be32(malformedPng, 8, 12);
  assert.throws(() => limits.inspect(malformedPng, 'png'), /PNG mal formé/);
  const malformedWebp = webpVp8x(2, 2);
  le32(malformedWebp, 16, 11);
  assert.throws(() => limits.inspect(malformedWebp, 'webp'), /WebP mal formé/);
  assert.throws(() => limits.inspect(Uint8Array.from([0xff, 0xd8, 0xff, 0xd9]), 'jpg'), /JPEG ne contient pas de dimensions/);
  assert.throws(() => limits.inspect(Uint8Array.from([0x41, 0x42, 0x43]), 'png'), /inconnu|invalide/);
  assert.throws(() => limits.inspect(png(2, 2), 'jpg'), /extension ne correspond pas/);
  assert.equal(limits.inspect(png(2, 2).subarray(0, 20), 'png'), null, 'a matching short prefix requests more bytes');
  assert.equal(limits.inspect(Uint8Array.from([0x47]), 'gif'), null, 'partial GIF signatures request more bytes');
  assert.equal(limits.inspect(Uint8Array.from([0x52, 0x49]), 'webp'), null, 'partial RIFF signatures request more bytes');

  let blobCalls = 0;
  const partial = mockEntry([png(2, 2).subarray(0, 20)], 20);
  await assert.rejects(limits.collectEntry(partial.entry, 'png', {
    maxEncodedBytes: 64,
    createBlob() { blobCalls += 1; return {}; },
  }), /incomplet|mal formé/);
  assert.equal(blobCalls, 0, 'truncated image input cannot create a Blob');

  const mismatched = mockEntry([png(2, 2)], 24);
  await assert.rejects(limits.collectEntry(mismatched.entry, 'jpg', {
    maxEncodedBytes: 64,
    createBlob() { blobCalls += 1; return {}; },
  }), /extension ne correspond pas/);
  assert.equal(blobCalls, 0, 'a format/extension mismatch cannot create a Blob');
});

test('incremental prefix validation accepts signature bytes split across stream chunks', async () => {
  const cases = [
    { extension: 'gif', bytes: gif(3, 2), chunks: [1, 1, 1, 1, 1, 1, 1, 1, 2], format: 'GIF' },
    { extension: 'webp', bytes: webpVp8x(3, 2), chunks: [1, 1, 2, 1, 2, 1, 1, 2, 1, 2, 2, 2, 2, 2, 2, 2, 2], format: 'WEBP' },
  ];

  for (const item of cases) {
    const chunks = [];
    let offset = 0;
    for (const size of item.chunks) {
      chunks.push(item.bytes.subarray(offset, offset + size));
      offset += size;
    }
    if (offset < item.bytes.length) chunks.push(item.bytes.subarray(offset));
    const { entry } = mockEntry(chunks, item.bytes.byteLength);
    const result = await limits.collectEntry(entry, item.extension, { maxEncodedBytes: 64 });
    assert.equal(result.format, item.format);
    assert.equal(result.blob.size, item.bytes.byteLength);
  }
});

test('streamed encoded bytes accept the exact small test cap and reject cap plus one before Blob creation', async () => {
  const image = png(2, 2);
  const atLimit = new Uint8Array(32);
  atLimit.set(image);
  const valid = mockEntry([atLimit.subarray(0, 7), atLimit.subarray(7)], 32);
  const result = await limits.collectEntry(valid.entry, 'png', { maxEncodedBytes: 32 });
  assert.equal(result.bytes, 32);
  assert.equal(result.blob.size, 32);

  let blobCalls = 0;
  let observedBytes = 0;
  const overLimit = new Uint8Array(33);
  overLimit.set(image);
  const over = mockEntry([overLimit.subarray(0, 24), overLimit.subarray(24)], 32);
  await assert.rejects(limits.collectEntry(over.entry, 'png', {
    maxEncodedBytes: 32,
    onBytes(count) { observedBytes = Math.max(observedBytes, count); },
    createBlob() { blobCalls += 1; return {}; },
  }), /trop volumineuse/);
  assert.equal(over.stream.paused, true, 'the stream pauses at the first over-limit chunk');
  assert.ok(observedBytes <= 32, 'the over-limit chunk is not counted or retained');
  assert.equal(blobCalls, 0, 'an over-limit image cannot create a Blob');
});

test('a size declaration above the cap is rejected before starting a stream', async () => {
  const { entry, stream } = mockEntry([png(2, 2)], 33);
  await assert.rejects(limits.collectEntry(entry, 'png', { maxEncodedBytes: 32 }), /trop volumineuse/);
  assert.equal(stream.resumed, false);
});

test('actual stream length must match the declared member size even below the byte cap', async () => {
  let blobCalls = 0;
  const { entry } = mockEntry([png(2, 2), Uint8Array.from([0x01])], 24);
  await assert.rejects(limits.collectEntry(entry, 'png', {
    maxEncodedBytes: 64,
    createBlob() { blobCalls += 1; return {}; },
  }), /taille réelle différente/);
  assert.equal(blobCalls, 0);
});

test('a tiny ZIP whose central directory understates output is still stopped by the actual byte counter', async () => {
  const archive = new JSZip();
  const actualImageBytes = Uint8Array.from({ length: 64 }, (_, index) => index);
  archive.file('page.png', actualImageBytes, { compression: 'STORE' });
  const bytes = await archive.generateAsync({ type: 'uint8array', compression: 'STORE' });
  let centralDirectoryOffset = -1;
  for (let offset = 0; offset + 46 <= bytes.length; offset += 1) {
    if (bytes[offset] === 0x50 && bytes[offset + 1] === 0x4b && bytes[offset + 2] === 0x01 && bytes[offset + 3] === 0x02) {
      centralDirectoryOffset = offset;
      break;
    }
  }
  assert.notEqual(centralDirectoryOffset, -1, 'synthetic archive has a central-directory entry');
  le32(bytes, centralDirectoryOffset + 24, 8);

  const loaded = await JSZip.loadAsync(bytes, { checkCRC32: false });
  const entry = loaded.file('page.png');
  assert.equal(entry._data.uncompressedSize, 8, 'the test archive declares fewer bytes than its actual output');
  let blobCalls = 0;
  await assert.rejects(limits.collectEntry(entry, 'png', {
    maxEncodedBytes: 16,
    createBlob() { blobCalls += 1; return {}; },
  }), /trop volumineuse/);
  assert.equal(blobCalls, 0, 'the actual over-limit stream cannot create a Blob');
});
