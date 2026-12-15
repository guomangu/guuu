(() => {
  'use strict';

  const configuredApiBase = typeof window.PEERGOS_API_BASE === 'string' ? window.PEERGOS_API_BASE.trim() : '';
  const API = configuredApiBase.replace(/\/+$/, '') || '/peergos-api/v0';
  const $ = (selector) => document.querySelector(selector);
  const state = {
    grants: [], files: [], current: null, dirty: false, directFolder: null, filePage: 1, scanBusy: false,
    openRequestId: 0, pendingOpenId: 0, openController: null,
    documentVersion: 0, editVersion: 0, saveCurrentBusy: false, saveCurrentDocumentVersion: null,
    saveCurrentPending: null, saveAsBusy: false, saveAsPending: null, backgroundSaveHistory: [],
  };

  function createWikiModuleLifecycle(options) {
    const settings = options || {};
    const isDirty = typeof settings.isDirty === 'function' ? settings.isDirty : () => false;
    const confirmAction = typeof settings.confirm === 'function' ? settings.confirm : () => false;
    let approvedUnload = false;
    let approvalTimer = null;
    let approvalTimerScheduled = false;

    function scheduleExpiry(callback) {
      try {
        if (typeof settings.setTimeout === 'function') return { scheduled: true, id: settings.setTimeout(callback, 1500) };
        if (typeof window === 'object' && typeof window.setTimeout === 'function') return { scheduled: true, id: window.setTimeout(callback, 1500) };
        if (typeof globalThis === 'object' && typeof globalThis.setTimeout === 'function') return { scheduled: true, id: globalThis.setTimeout(callback, 1500) };
      } catch (error) {
        return { scheduled: false, id: null };
      }
      return { scheduled: false, id: null };
    }

    function cancelExpiry(timerId) {
      try {
        if (typeof settings.clearTimeout === 'function') settings.clearTimeout(timerId);
        else if (typeof window === 'object' && typeof window.clearTimeout === 'function') window.clearTimeout(timerId);
        else if (typeof globalThis === 'object' && typeof globalThis.clearTimeout === 'function') globalThis.clearTimeout(timerId);
      } catch { /* Expiry still clears the token when no cancel API is exposed. */ }
    }

    function clearApproval() {
      approvedUnload = false;
      if (approvalTimerScheduled) cancelExpiry(approvalTimer);
      approvalTimer = null;
      approvalTimerScheduled = false;
    }

    function consumeApprovedUnload() {
      if (!approvedUnload) return false;
      // Consuming the bypass clears only its boolean. The short expiry timer
      // remains harmless and prevents a stale token if no unload follows.
      approvedUnload = false;
      return true;
    }

    async function navigateFromShell(action, shellConfirm) {
      if (typeof action !== 'function') return false;
      try {
        const ask = typeof shellConfirm === 'function' ? shellConfirm : confirmAction;
        if (isDirty() && !await ask('Les modifications non enregistrées seront perdues. Enregistrez avant de quitter. Continuer ?')) return false;
      } catch (error) {
        return false;
      }
      clearApproval();
      approvedUnload = true;
      const expiry = scheduleExpiry(clearApproval);
      approvalTimer = expiry.id;
      approvalTimerScheduled = expiry.scheduled;
      try {
        action();
        // A missing timer API is tolerated by Peergos harnesses. The shell's
        // iframe navigation fires beforeunload synchronously; if it does not,
        // clear the token here so it cannot suppress a later unrelated unload.
        if (!approvalTimerScheduled && approvedUnload) clearApproval();
        return true;
      } catch (error) {
        clearApproval();
        return false;
      }
    }

    return Object.freeze({
      navigateFromShell,
      consumeApprovedUnload,
      get dirty() { return isDirty(); },
    });
  }

  window.GUUUModuleLifecycleFactory = createWikiModuleLifecycle;
  const moduleLifecycle = createWikiModuleLifecycle({
    isDirty: () => state.dirty,
    confirm: (message) => window.confirm(message),
  });
  window.GUUUModuleLifecycle = moduleLifecycle;
  const SCAN_CONTROL_SELECTORS = Object.freeze(['#choose-folder', '#write-folder', '#refresh']);
  let scanControlDisabledStates = [];
  const FILES_PER_PAGE = 50;
  const MAX_PREVIEW_CHARACTERS = 100000;
  const MAX_PREVIEW_LINES = 2000;
  const MAX_PREVIEW_NODES = 1200;
  const MIB = 1024 * 1024;
  const HARD_MAX_NOTE_BYTES = 8 * MIB;
  const NOTE_BYTE_BUDGETS = Object.freeze({
    unknown: 1 * MIB,
    constrained: 1 * MIB,
    low: 2 * MIB,
    moderate: 4 * MIB,
    capable: HARD_MAX_NOTE_BYTES,
  });
  const HARD_MAX_DIRECTORY_RESPONSE_BYTES = 256 * 1024;
  const HARD_MAX_DIRECTORY_SCAN_BYTES = 8 * MIB;
  const HARD_MAX_DIRECTORY_SCAN_DIRECTORIES = 800;
  const HARD_MAX_DIRECTORY_SCAN_FILES = 4000;
  const DIRECTORY_RESPONSE_BYTE_BUDGETS = Object.freeze({
    unknown: HARD_MAX_DIRECTORY_RESPONSE_BYTES,
    constrained: HARD_MAX_DIRECTORY_RESPONSE_BYTES,
    low: HARD_MAX_DIRECTORY_RESPONSE_BYTES,
    moderate: HARD_MAX_DIRECTORY_RESPONSE_BYTES,
    capable: HARD_MAX_DIRECTORY_RESPONSE_BYTES,
  });
  const DIRECTORY_SCAN_BYTE_BUDGETS = Object.freeze({
    unknown: 1 * MIB,
    constrained: 1 * MIB,
    low: 2 * MIB,
    moderate: 4 * MIB,
    capable: HARD_MAX_DIRECTORY_SCAN_BYTES,
  });

  function selectNoteResourceBudget(deviceMemory) {
    let profile = 'unknown';
    if (typeof deviceMemory === 'number' && Number.isFinite(deviceMemory) && deviceMemory > 0) {
      if (deviceMemory <= 2) profile = 'constrained';
      else if (deviceMemory <= 4) profile = 'low';
      else if (deviceMemory <= 8) profile = 'moderate';
      else profile = 'capable';
    }
    return Object.freeze({ profile, maxBytes: Math.min(NOTE_BYTE_BUDGETS[profile], HARD_MAX_NOTE_BYTES) });
  }

  function selectWikiDirectoryResourceBudget(deviceMemory) {
    let profile = 'unknown';
    if (typeof deviceMemory === 'number' && Number.isFinite(deviceMemory) && deviceMemory > 0) {
      if (deviceMemory <= 2) profile = 'constrained';
      else if (deviceMemory <= 4) profile = 'low';
      else if (deviceMemory <= 8) profile = 'moderate';
      else profile = 'capable';
    }
    return Object.freeze({
      profile,
      maxResponseBytes: Math.min(DIRECTORY_RESPONSE_BYTE_BUDGETS[profile], HARD_MAX_DIRECTORY_RESPONSE_BYTES),
      maxScanBytes: Math.min(DIRECTORY_SCAN_BYTE_BUDGETS[profile], HARD_MAX_DIRECTORY_SCAN_BYTES),
      maxDirectories: HARD_MAX_DIRECTORY_SCAN_DIRECTORIES,
      maxFiles: HARD_MAX_DIRECTORY_SCAN_FILES,
    });
  }

  let reportedDeviceMemory = null;
  try {
    reportedDeviceMemory = typeof navigator === 'object' ? navigator.deviceMemory : null;
  } catch { /* Missing/blocked hardware hints use the conservative profile. */ }
  const NOTE_RESOURCE_BUDGET = selectNoteResourceBudget(reportedDeviceMemory);
  const DIRECTORY_RESOURCE_BUDGET = selectWikiDirectoryResourceBudget(reportedDeviceMemory);
  // Test seam exposes only immutable limits/profile selection, never file or grant data.
  window.WikiNoteResourceBudget = Object.freeze({
    ...NOTE_RESOURCE_BUDGET,
    hardMaxBytes: HARD_MAX_NOTE_BYTES,
    select: selectNoteResourceBudget,
  });
  // Public test seam contains only limits and profile selection, never grants or files.
  window.WikiDirectoryResourceBudget = Object.freeze({
    ...DIRECTORY_RESOURCE_BUDGET,
    hardMaxResponseBytes: HARD_MAX_DIRECTORY_RESPONSE_BYTES,
    hardMaxScanBytes: HARD_MAX_DIRECTORY_SCAN_BYTES,
    hardMaxDirectories: HARD_MAX_DIRECTORY_SCAN_DIRECTORIES,
    hardMaxFiles: HARD_MAX_DIRECTORY_SCAN_FILES,
    select: selectWikiDirectoryResourceBudget,
  });

  function setStatus(message, kind = 'info') {
    const node = $('#status'); node.textContent = message; node.dataset.kind = kind;
  }

  function renderBackgroundSaveFeedback() {
    const node = $('#background-save-feedback');
    if (!node) return;
    node.textContent = state.backgroundSaveHistory.map((item) => item.message).join(' ');
    const latest = state.backgroundSaveHistory[state.backgroundSaveHistory.length - 1];
    if (latest) node.dataset.kind = latest.kind;
  }

  function rememberBackgroundWrite(record) {
    if (!record.background) {
      record.background = true;
      record.kind = 'info';
      record.message = `La sauvegarde de « ${record.label} » continue en arrière-plan.`;
      state.backgroundSaveHistory.push(record);
    }
    const completed = state.backgroundSaveHistory.filter((item) => item.state !== 'pending');
    while (completed.length > 3) {
      const oldest = completed.shift();
      state.backgroundSaveHistory.splice(state.backgroundSaveHistory.indexOf(oldest), 1);
    }
    renderBackgroundSaveFeedback();
  }

  function announcePendingBackgroundWrites() {
    [state.saveCurrentPending, state.saveAsPending].forEach((record) => {
      if (record && state.documentVersion !== record.documentVersion) rememberBackgroundWrite(record);
    });
  }

  function finishBackgroundWrite(record, error = null) {
    if (!record || state.documentVersion === record.documentVersion) return false;
    rememberBackgroundWrite(record);
    const failed = error !== null && error !== undefined;
    record.state = failed ? 'error' : 'success';
    record.kind = failed ? 'error' : 'success';
    record.message = failed
      ? `La sauvegarde en arrière-plan de « ${record.label} » a échoué. ${error.message || 'Erreur inconnue.'}`
      : `La sauvegarde en arrière-plan de « ${record.label} » a réussi.`;
    renderBackgroundSaveFeedback();
    return true;
  }

  function captureDocumentLabel(file = state.current) {
    return file && typeof file.title === 'string' && file.title.trim()
      ? file.title.trim().replace(/\s+/g, ' ')
      : 'Brouillon sans titre';
  }

  function beginWikiScan() {
    if (state.scanBusy) return false;
    state.scanBusy = true;
    scanControlDisabledStates = SCAN_CONTROL_SELECTORS.map((selector) => {
      const control = $(selector);
      if (!control) return null;
      const wasDisabled = control.disabled === true;
      control.disabled = true;
      return { control, wasDisabled };
    }).filter(Boolean);
    const list = $('#file-list');
    if (list) list.setAttribute('aria-busy', 'true');
    setStatus('Scan Wiki en cours. Les actions de scan sont temporairement désactivées.');
    return true;
  }

  function endWikiScan() {
    if (!state.scanBusy) return;
    state.scanBusy = false;
    for (const { control, wasDisabled } of scanControlDisabledStates) control.disabled = wasDisabled;
    scanControlDisabledStates = [];
    const list = $('#file-list');
    if (list) list.setAttribute('aria-busy', 'false');
  }

  function relativeSegments(path) {
    if (typeof path !== 'string' || path.startsWith('/') || path.startsWith('\\')) throw new TypeError('Chemin relatif attendu.');
    if (!path) return [];
    return path.split('/').map((part) => {
      if (!part || part === '.' || part === '..' || part.startsWith('.') || /[\\\u0000-\u001f\u007f]/.test(part)) throw new TypeError('Chemin de note invalide.');
      return part;
    });
  }

  function absoluteSegments(path) {
    if (typeof path !== 'string' || !path.startsWith('/') || path.startsWith('//') || path.includes('\\')) throw new TypeError('Chemin Peergos invalide.');
    if (path === '/') return [];
    return path.slice(1).split('/').map((part) => {
      if (!part || part === '.' || part === '..' || part.startsWith('.') || /[\u0000-\u001f\u007f]/.test(part)) throw new TypeError('Chemin Peergos invalide.');
      return part;
    });
  }

  function directUrl(path) { return `${API}/${absoluteSegments(path).map(encodeURIComponent).join('/')}`; }
  function grantUrl(grantId, path = '') {
    if (typeof grantId !== 'string' || !grantId || /[\\/\u0000-\u001f\u007f]/.test(grantId)) throw new TypeError('Identifiant de grant invalide.');
    return `${API}/folder/${encodeURIComponent(grantId)}/${relativeSegments(path).map(encodeURIComponent).join('/')}`;
  }

  async function response(url, options = {}) {
    const result = await fetch(url, { credentials: 'same-origin', ...options });
    if (!result.ok) throw new Error(`Peergos a répondu HTTP ${result.status}.`);
    return result;
  }

  function directoryLimitError(scope, maxBytes) {
    const label = maxBytes >= MIB ? `${maxBytes / MIB} Mio` : `${Math.round(maxBytes / 1024)} Kio`;
    return new Error(scope === 'scan'
      ? `L’indexation du dossier dépasse le budget de ${label} pour le profil ${DIRECTORY_RESOURCE_BUDGET.profile}. Le catalogue actuel est conservé.`
      : `La réponse du dossier dépasse la limite de ${label} pour le profil ${DIRECTORY_RESOURCE_BUDGET.profile}. Le catalogue actuel est conservé.`);
  }

  function newDirectoryScanBudget() {
    return {
      maxBytes: DIRECTORY_RESOURCE_BUDGET.maxScanBytes,
      usedBytes: 0,
      maxDirectories: HARD_MAX_DIRECTORY_SCAN_DIRECTORIES,
      scannedDirectories: 0,
      maxFiles: HARD_MAX_DIRECTORY_SCAN_FILES,
      scannedFiles: 0,
    };
  }

  function recordScannedDirectory(scanBudget) {
    if (scanBudget.scannedDirectories >= scanBudget.maxDirectories) {
      throw new Error('L’indexation a atteint le nombre maximal de dossiers. Le catalogue actuel est conservé.');
    }
    scanBudget.scannedDirectories += 1;
  }

  function assertScannedFileCapacity(scanBudget) {
    if (scanBudget.scannedFiles >= scanBudget.maxFiles) {
      throw new Error('L’indexation a atteint le nombre maximal de notes. Le catalogue actuel est conservé.');
    }
  }

  function recordScannedFile(scanBudget) {
    assertScannedFileCapacity(scanBudget);
    scanBudget.scannedFiles += 1;
  }

  async function cancelDirectoryReader(reader, body, reason) {
    if (reader && typeof reader.cancel === 'function') {
      try { await reader.cancel(reason); return; } catch { /* Preserve the primary read or size error. */ }
    }
    await cancelResponseBody(body, reason);
  }

  async function readJsonResponseLimited(result, scanBudget = null) {
    const body = result.body;
    const maxResponseBytes = Math.min(DIRECTORY_RESOURCE_BUDGET.maxResponseBytes, HARD_MAX_DIRECTORY_RESPONSE_BYTES);
    const remainingScanBytes = scanBudget
      ? Math.min(scanBudget.maxBytes - scanBudget.usedBytes, HARD_MAX_DIRECTORY_SCAN_BYTES - scanBudget.usedBytes)
      : HARD_MAX_DIRECTORY_SCAN_BYTES;
    const rawLength = result.headers && typeof result.headers.get === 'function'
      ? result.headers.get('Content-Length')
      : null;
    if (typeof rawLength === 'string' && /^\d+$/.test(rawLength)) {
      const declaredLength = Number(rawLength);
      if (Number.isSafeInteger(declaredLength)) {
        const exceedsResponseCap = declaredLength > maxResponseBytes;
        const exceedsScanCap = scanBudget && declaredLength > remainingScanBytes;
        if (exceedsResponseCap || exceedsScanCap) {
          const error = directoryLimitError(exceedsScanCap ? 'scan' : 'response', exceedsScanCap ? remainingScanBytes : maxResponseBytes);
          await cancelResponseBody(body, error);
          throw error;
        }
      }
    }

    if (!body || typeof body.getReader !== 'function') {
      await cancelResponseBody(body);
      throw new Error('Lecture progressive indisponible. Le catalogue actuel est conservé.');
    }

    let reader;
    try { reader = body.getReader(); }
    catch {
      await cancelResponseBody(body);
      throw new Error('Lecture progressive indisponible. Le catalogue actuel est conservé.');
    }
    if (!reader || typeof reader.read !== 'function') {
      await cancelDirectoryReader(reader, body);
      throw new Error('Lecture progressive indisponible. Le catalogue actuel est conservé.');
    }

    const chunks = [];
    let responseBytes = 0;
    let cancelled = false;
    try {
      const decoder = new TextDecoder('utf-8', { fatal: true });
      while (true) {
        const item = await reader.read();
        if (!item || typeof item.done !== 'boolean') throw new Error('Flux JSON Peergos invalide. Le catalogue actuel est conservé.');
        if (item.done) break;
        const value = item.value;
        if (!value || !ArrayBuffer.isView(value) || !Number.isSafeInteger(value.byteLength) || value.byteLength < 0) {
          throw new Error('Flux JSON Peergos invalide. Le catalogue actuel est conservé.');
        }
        const exceedsResponseCap = value.byteLength > maxResponseBytes - responseBytes;
        const exceedsScanCap = scanBudget && value.byteLength > remainingScanBytes - responseBytes;
        if (exceedsResponseCap || exceedsScanCap) {
          const scope = exceedsScanCap ? 'scan' : 'response';
          const limit = exceedsScanCap ? remainingScanBytes : maxResponseBytes;
          const error = directoryLimitError(scope, limit);
          cancelled = true;
          await cancelDirectoryReader(reader, body, error);
          throw error;
        }
        responseBytes += value.byteLength;
        if (scanBudget) scanBudget.usedBytes += value.byteLength;
        const decoded = decoder.decode(value, { stream: true });
        if (decoded) chunks.push(decoded);
      }
      const finalChunk = decoder.decode();
      if (finalChunk) chunks.push(finalChunk);
    } catch (error) {
      if (!cancelled) {
        cancelled = true;
        await cancelDirectoryReader(reader, body, error);
      }
      if (error instanceof TypeError && /encoded data|encoding/i.test(error.message)) {
        throw new Error('La réponse JSON de Peergos n’est pas un texte UTF-8 valide. Le catalogue actuel est conservé.');
      }
      throw error;
    } finally {
      try { reader.releaseLock(); } catch { /* Older/test stream readers may omit this method. */ }
    }

    try { return JSON.parse(chunks.join('')); }
    catch { throw new Error('La réponse JSON de Peergos est invalide. Le catalogue actuel est conservé.'); }
  }

  async function grants() {
    const result = await response(`${API}/grants/`, { headers: { Accept: 'application/json' } });
    const body = await readJsonResponseLimited(result);
    if (!Array.isArray(body) || body.some((grant) => !grant || typeof grant.grantId !== 'string' || !grant.grantId || typeof grant.stale !== 'boolean')) {
      throw new Error('Réponse de grants Peergos invalide. Le catalogue actuel est conservé.');
    }
    return body.filter((grant) => !grant.stale);
  }

  async function askForGrant(write = false) {
    const query = write ? '?persist=true&write=true' : '?persist=true';
    const result = await response(`${API}/folders/${query}`, { headers: { Accept: 'application/json' } });
    const body = await readJsonResponseLimited(result);
    if (!Array.isArray(body) || body.some((grant) => !grant || typeof grant.grantId !== 'string' || !grant.grantId || typeof grant.stale !== 'boolean')) {
      throw new Error('Réponse du sélecteur Peergos invalide. Le catalogue actuel est conservé.');
    }
    const grant = body.find((entry) => entry && typeof entry.grantId === 'string' && entry.grantId && typeof entry.stale === 'boolean' && !entry.stale);
    return grant || null;
  }

  async function folderListing(url, scanBudget) {
    const result = await response(url, { headers: { Accept: 'application/json' } });
    const body = await readJsonResponseLimited(result, scanBudget);
    if (!body || !Array.isArray(body.files) || !Array.isArray(body.subFolders)
      || body.files.some((name) => typeof name !== 'string')
      || body.subFolders.some((name) => typeof name !== 'string')) {
      throw new Error('Réponse de dossier Peergos invalide. Le catalogue actuel est conservé.');
    }
    return body;
  }

  function noteBudgetLabel(maxBytes = NOTE_RESOURCE_BUDGET.maxBytes) {
    return maxBytes >= MIB ? `${maxBytes / MIB} Mio` : `${Math.round(maxBytes / 1024)} Kio`;
  }

  function oversizedNoteError(maxBytes = NOTE_RESOURCE_BUDGET.maxBytes) {
    return new Error(`Cette note dépasse la limite de lecture de ${noteBudgetLabel(maxBytes)} pour le profil ${NOTE_RESOURCE_BUDGET.profile}. Elle n’a pas été chargée et reste intacte dans Peergos.`);
  }

  async function cancelResponseBody(body, reason) {
    if (!body || typeof body.cancel !== 'function') return;
    try { await body.cancel(reason); } catch { /* Cancellation is best-effort; do not hide the primary failure. */ }
  }

  async function readResponseTextLimited(result, maxBytes = NOTE_RESOURCE_BUDGET.maxBytes) {
    const body = result.body;
    const rawLength = result.headers && typeof result.headers.get === 'function'
      ? result.headers.get('Content-Length')
      : null;
    if (typeof rawLength === 'string' && /^\d+$/.test(rawLength)) {
      const declaredLength = Number(rawLength);
      if (Number.isSafeInteger(declaredLength) && declaredLength > maxBytes) {
        const error = oversizedNoteError(maxBytes);
        await cancelResponseBody(body, error);
        throw error;
      }
    }

    if (!body || typeof body.getReader !== 'function') {
      await cancelResponseBody(body);
      throw new Error('Lecture progressive indisponible : la note est restée inchangée.');
    }

    let reader;
    try { reader = body.getReader(); }
    catch {
      await cancelResponseBody(body);
      throw new Error('Lecture progressive indisponible : la note est restée inchangée.');
    }
    const chunks = [];
    let totalBytes = 0;
    let cancelled = false;
    try {
      // Strict decoding prevents silently replacing malformed note bytes with U+FFFD.
      // decode() throws for bad sequences and the catch below cancels the response.
      const decoder = new TextDecoder('utf-8', { fatal: true });
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (!value || !Number.isSafeInteger(value.byteLength) || value.byteLength < 0) {
          throw new Error('Flux Markdown invalide : la note est restée inchangée.');
        }
        if (value.byteLength > maxBytes - totalBytes) {
          cancelled = true;
          try { await reader.cancel(); } catch { /* The size failure remains the useful error. */ }
          throw oversizedNoteError(maxBytes);
        }
        totalBytes += value.byteLength;
        const decoded = decoder.decode(value, { stream: true });
        if (decoded) chunks.push(decoded);
      }
      const finalChunk = decoder.decode();
      if (finalChunk) chunks.push(finalChunk);
      return chunks.join('');
    } catch (error) {
      if (!cancelled) {
        try { await reader.cancel(error); } catch { /* Preserve the original read error. */ }
      }
      throw error;
    } finally {
      try { reader.releaseLock(); } catch { /* Some test/older stream readers have no releasable lock. */ }
    }
  }

  async function readText(url, signal, requireFile = false) {
    const result = await response(url, signal ? { signal } : {});
    const contentType = result.headers && typeof result.headers.get === 'function'
      ? result.headers.get('Content-Type') || '' : '';
    if (requireFile && /(?:^|\/)\w*(?:\+)?json(?:\s*;|$)/i.test(contentType)) {
      await cancelResponseBody(result.body);
      throw new Error('Ce chemin désigne une réponse JSON. Sélectionnez une note Markdown dans Peergos.');
    }
    const text = await readResponseTextLimited(result);
    // Some Peergos responses do not include a content type. A directory
    // listing must never become an editable note even if its name ends in .md.
    if (requireFile && text.trimStart().startsWith('{')) {
      let listing;
      try { listing = JSON.parse(text); } catch { /* Ordinary Markdown may start with a brace. */ }
      if (listing && Array.isArray(listing.files) && Array.isArray(listing.subFolders)) {
        throw new Error('Ce chemin désigne un dossier. Sélectionnez une note Markdown dans Peergos.');
      }
    }
    return text;
  }

  function utf8ByteLengthAtMost(value, maxBytes = NOTE_RESOURCE_BUDGET.maxBytes) {
    if (typeof value !== 'string' || value.length > maxBytes) return null;
    if (typeof TextEncoder !== 'function') throw new Error('Le contrôle UTF-8 est indisponible sur ce navigateur. Aucune sauvegarde n’a été envoyée.');
    const encoder = new TextEncoder();
    let totalBytes = 0;
    let offset = 0;
    const chunkCharacters = 16384;
    while (offset < value.length) {
      let end = Math.min(value.length, offset + chunkCharacters);
      if (end < value.length) {
        const last = value.charCodeAt(end - 1);
        const next = value.charCodeAt(end);
        if (last >= 0xD800 && last <= 0xDBFF && next >= 0xDC00 && next <= 0xDFFF) end -= 1;
      }
      totalBytes += encoder.encode(value.slice(offset, end)).byteLength;
      if (totalBytes > maxBytes) return null;
      offset = end;
    }
    return totalBytes;
  }

  function assertNoteWithinBudget(value) {
    if (utf8ByteLengthAtMost(value) === null) throw oversizedNoteError();
  }
  function markdownPath(path) { return /\.(?:md|markdown)$/i.test(path); }
  function cleanFileName(name) { return String(name).replace(/[/\\\u0000-\u001f\u007f]/g, '').replace(/^\.+/, '').trim().slice(0, 100); }

  async function scanGrant(grant, scanBudget = newDirectoryScanBudget()) {
    const files = [];
    const visited = new Set();
    async function walk(path, depth) {
      if (visited.has(path)) return;
      if (depth > 12) throw new Error('L’indexation a atteint la profondeur maximale du dossier. Le catalogue actuel est conservé.');
      recordScannedDirectory(scanBudget);
      visited.add(path);
      const listing = await folderListing(grantUrl(grant.grantId, path), scanBudget);
      for (const name of listing.files) {
        if (typeof name !== 'string' || !markdownPath(name)) continue;
        const relativePath = path ? `${path}/${name}` : name;
        relativeSegments(relativePath);
        assertScannedFileCapacity(scanBudget);
        files.push({ mode: 'grant', grantId: grant.grantId, relativePath, title: name });
        recordScannedFile(scanBudget);
      }
      for (const folder of listing.subFolders) {
        const child = path ? `${path}/${folder}` : folder;
        relativeSegments(child);
        await walk(child, depth + 1);
      }
    }
    await walk('', 0);
    return files;
  }

  async function scanDirectFolder(path, scanBudget = newDirectoryScanBudget()) {
    const files = [];
    const visited = new Set();
    async function walk(folder, depth) {
      if (visited.has(folder)) return;
      if (depth > 12) throw new Error('L’indexation a atteint la profondeur maximale du dossier. Le catalogue actuel est conservé.');
      recordScannedDirectory(scanBudget);
      visited.add(folder);
      const listing = await folderListing(directUrl(folder), scanBudget);
      for (const name of listing.files) {
        if (typeof name !== 'string' || !markdownPath(name)) continue;
        const fullPath = `${folder.replace(/\/$/, '')}/${name}`;
        absoluteSegments(fullPath);
        assertScannedFileCapacity(scanBudget);
        files.push({ mode: 'direct-readonly', directPath: fullPath, title: fullPath.split('/').pop() });
        recordScannedFile(scanBudget);
      }
      for (const child of listing.subFolders) {
        await walk(`${folder.replace(/\/$/, '')}/${child}`, depth + 1);
      }
    }
    await walk(path, 0);
    return files;
  }

  function renderFileList() {
    const list = $('#file-list'); list.replaceChildren();
    const filter = $('#search').value.trim().toLocaleLowerCase();
    const visible = state.files.filter((file) => file.title.toLocaleLowerCase().includes(filter));
    const fileCount = $('#file-count');
    const formattedTotal = state.files.length.toLocaleString('fr-FR');
    if (!state.files.length) fileCount.textContent = 'Aucune note';
    else if (!filter) fileCount.textContent = `${formattedTotal} note${state.files.length === 1 ? '' : 's'}`;
    else if (!visible.length) fileCount.textContent = `Aucun résultat sur ${formattedTotal} note${state.files.length === 1 ? '' : 's'}`;
    else fileCount.textContent = `${visible.length.toLocaleString('fr-FR')} résultat${visible.length === 1 ? '' : 's'} sur ${formattedTotal} note${state.files.length === 1 ? '' : 's'}`;
    const pagination = $('#file-pagination');
    const pageCount = Math.ceil(visible.length / FILES_PER_PAGE);
    state.filePage = Math.max(1, Math.min(state.filePage, pageCount || 1));
    const previous = $('#previous-page');
    const next = $('#next-page');
    const pageIndicator = $('#page-indicator');
    if (!visible.length) {
      const empty = document.createElement('li'); empty.className = 'empty';
      empty.textContent = state.files.length ? 'Aucun résultat.' : 'Aucune note Markdown trouvée.';
      list.append(empty);
      pagination.hidden = true;
      pageIndicator.textContent = state.files.length ? 'Aucun résultat pour ce filtre.' : 'Aucune page de notes.';
      previous.disabled = true; next.disabled = true;
      return;
    }
    const start = (state.filePage - 1) * FILES_PER_PAGE;
    const end = Math.min(start + FILES_PER_PAGE, visible.length);
    visible.slice(start, end).forEach((file) => {
      const row = document.createElement('li'); row.className = 'file-entry';
      const button = document.createElement('button'); button.type = 'button'; button.textContent = file.title; button.title = file.title;
      const isCurrent = state.current && state.current.mode === file.mode && state.current.title === file.title
        && state.current.grantId === file.grantId
        && (file.mode === 'grant' ? state.current.relativePath === file.relativePath : state.current.directPath === file.directPath);
      if (isCurrent) { button.classList.add('active'); button.setAttribute('aria-current', 'true'); }
      button.addEventListener('click', () => openFile(file)); row.append(button); list.append(row);
    });
    pagination.hidden = pageCount <= 1;
    previous.disabled = state.filePage <= 1;
    next.disabled = state.filePage >= pageCount;
    pageIndicator.textContent = `Page ${state.filePage} sur ${pageCount} · notes ${start + 1} à ${end} sur ${visible.length}`;
  }

  function moveFilePage(delta) {
    const filter = $('#search').value.trim().toLocaleLowerCase();
    const matchingCount = state.files.filter((file) => file.title.toLocaleLowerCase().includes(filter)).length;
    const pageCount = Math.ceil(matchingCount / FILES_PER_PAGE);
    state.filePage = Math.max(1, Math.min(state.filePage + delta, pageCount || 1));
    renderFileList();
  }

  function safeLinkUrl(value) {
    if (typeof value !== 'string' || !value || /[\u0000-\u001f\u007f-\u009f\\\s]/.test(value)) return null;
    if (!/^https?:\/\//i.test(value) || value.startsWith('//')) return null;
    try {
      const url = new URL(value);
      if ((url.protocol !== 'http:' && url.protocol !== 'https:') || !url.hostname || url.username || url.password) return null;
      return url.href;
    } catch { return null; }
  }

  function appendPreviewNode(parent, node, budget) {
    const limit = budget.reserveNotice ? MAX_PREVIEW_NODES : MAX_PREVIEW_NODES - 2;
    if (budget.nodes >= limit) {
      budget.exhausted = true;
      return false;
    }
    parent.append(node);
    budget.nodes += 1;
    return true;
  }

  function canAppendPreviewNodes(budget, count) {
    const limit = budget.reserveNotice ? MAX_PREVIEW_NODES : MAX_PREVIEW_NODES - 2;
    if (budget.nodes + count > limit) {
      budget.exhausted = true;
      return false;
    }
    return true;
  }

  function appendPreviewText(parent, value, budget) {
    return appendPreviewNode(parent, document.createTextNode(String(value)), budget);
  }

  function appendInline(parent, source, budget, depth = 0) {
    const text = String(source);
    if (depth >= 8) return appendPreviewText(parent, text, budget);

    // This small tokenizer recognizes only complete tokens. An unmatched delimiter
    // therefore remains part of a text node instead of being dropped or interpreted.
    const tokens = /`([^`\r\n]+)`|\[([^\]\r\n]+)\]\(([^)\r\n]+)\)|\*\*([^*\r\n]+)\*\*|\*([^*\r\n]+)\*/g;
    let cursor = 0;
    let match;
    while ((match = tokens.exec(text))) {
      if (match[2] !== undefined && match.index > 0 && text[match.index - 1] === '!') {
        const imageStart = match.index - 1;
        if (imageStart > cursor && !appendPreviewText(parent, text.slice(cursor, imageStart), budget)) return false;
        if (!appendPreviewText(parent, `!${match[0]}`, budget)) return false;
        cursor = tokens.lastIndex;
        continue;
      }
      if (match.index > cursor && !appendPreviewText(parent, text.slice(cursor, match.index), budget)) return false;
      const raw = match[0];
      const formattedText = match[4] === undefined ? match[5] : match[4];
      if (formattedText !== undefined && (/^\s|\s$/.test(formattedText))) {
        if (!appendPreviewText(parent, raw, budget)) return false;
        cursor = tokens.lastIndex;
        continue;
      }
      if (match[1] !== undefined) {
        const code = document.createElement('code');
        if (!appendPreviewNode(parent, code, budget) || !appendPreviewText(code, match[1], budget)) return false;
      } else if (match[2] !== undefined) {
        const href = safeLinkUrl(match[3]);
        if (!href) {
          if (!appendPreviewText(parent, raw, budget)) return false;
        }
        else {
          const anchor = document.createElement('a');
          anchor.href = href; anchor.target = '_blank'; anchor.rel = 'noopener noreferrer';
          if (!appendPreviewNode(parent, anchor, budget) || !appendInline(anchor, match[2], budget, depth + 1)) return false;
        }
      } else if (match[4] !== undefined) {
        const strong = document.createElement('strong');
        if (!appendPreviewNode(parent, strong, budget) || !appendInline(strong, match[4], budget, depth + 1)) return false;
      } else {
        const emphasis = document.createElement('em');
        if (!appendPreviewNode(parent, emphasis, budget) || !appendInline(emphasis, match[5], budget, depth + 1)) return false;
      }
      cursor = tokens.lastIndex;
    }
    if (cursor < text.length && !appendPreviewText(parent, text.slice(cursor), budget)) return false;
    return !budget.exhausted;
  }

  function nextPreviewLine(source, offset) {
    const newline = source.indexOf('\n', offset);
    const carriage = source.indexOf('\r', offset);
    let end = source.length;
    if (newline !== -1) end = Math.min(end, newline);
    if (carriage !== -1) end = Math.min(end, carriage);
    if (end === source.length) return { text: source.slice(offset), nextOffset: source.length + 1, hasNext: false };
    const width = source[end] === '\r' && source[end + 1] === '\n' ? 2 : 1;
    return { text: source.slice(offset, end), nextOffset: end + width, hasNext: true };
  }

  function renderPreview(markdown, previewTarget = $('#preview')) {
    if (!previewTarget || typeof previewTarget.replaceChildren !== 'function') return;
    previewTarget.replaceChildren();
    const fullSource = String(markdown);
    const charactersTruncated = fullSource.length > MAX_PREVIEW_CHARACTERS;
    let source = fullSource.slice(0, MAX_PREVIEW_CHARACTERS);
    // Avoid ending the preview on half of a UTF-16 surrogate pair.
    const lastCodeUnit = source.charCodeAt(source.length - 1);
    if (charactersTruncated && lastCodeUnit >= 0xD800 && lastCodeUnit <= 0xDBFF) source = source.slice(0, -1);
    const budget = { nodes: 0, exhausted: false, reserveNotice: false };
    let offset = 0;
    let linesScanned = 0;
    let linesTruncated = false;
    let list = null;
    let listType = null;
    let hasContent = false;

    while (offset <= source.length && linesScanned < MAX_PREVIEW_LINES && !budget.exhausted) {
      const current = nextPreviewLine(source, offset);
      const line = current.text;
      offset = current.nextOffset;
      linesScanned += 1;
      const fence = line.match(/^ {0,3}(`{3,})(.*)$/);
      if (fence) {
        const fenceLength = fence[1].length;
        const codeLines = [];
        let closedFence = false;
        let hasNext = current.hasNext;
        while (hasNext && linesScanned < MAX_PREVIEW_LINES) {
          const codeLine = nextPreviewLine(source, offset);
          offset = codeLine.nextOffset;
          linesScanned += 1;
          hasNext = codeLine.hasNext;
          const closingFence = codeLine.text.match(/^ {0,3}(`+)\s*$/);
          if (closingFence && closingFence[1].length >= fenceLength) { closedFence = true; break; }
          codeLines.push(codeLine.text);
        }
        if (!closedFence) codeLines.unshift(line);
        const pre = document.createElement('pre'); const code = document.createElement('code');
        const codeText = codeLines.join('\n');
        if (!canAppendPreviewNodes(budget, codeText ? 3 : 2)
          || !appendPreviewNode(previewTarget, pre, budget)
          || !appendPreviewNode(pre, code, budget)
          || (codeText && !appendPreviewText(code, codeText, budget))) break;
        hasContent = true;
        list = null; listType = null;
        if (!closedFence && linesScanned >= MAX_PREVIEW_LINES && offset <= source.length) linesTruncated = true;
        continue;
      }

      const heading = line.match(/^(#{1,6})\s+(.+)$/);
      const bullet = line.match(/^\s*[-*+]\s+(.+)$/);
      const ordered = line.match(/^\s*(\d{1,9})[.)]\s+(.+)$/);
      if (bullet || ordered) {
        const nextType = bullet ? 'ul' : 'ol';
        if (!list || listType !== nextType) {
          list = document.createElement(nextType);
          if (ordered && Number(ordered[1]) !== 1) list.setAttribute('start', String(Number(ordered[1])));
          if (!canAppendPreviewNodes(budget, 2)) break;
          if (!appendPreviewNode(previewTarget, list, budget)) break;
          listType = nextType;
        }
        const item = document.createElement('li');
        if (!appendPreviewNode(list, item, budget) || !appendInline(item, bullet ? bullet[1] : ordered[2], budget)) break;
        hasContent = true;
        continue;
      }
      list = null; listType = null;
      if (!line.trim()) continue;
      let node;
      if (heading) node = document.createElement(`h${heading[1].length}`);
      else if (/^>\s?/.test(line)) node = document.createElement('blockquote');
      else node = document.createElement('p');
      const body = heading ? heading[2] : /^>\s?/.test(line) ? line.replace(/^>\s?/, '') : line;
      if (!appendPreviewNode(previewTarget, node, budget) || !appendInline(node, body, budget)) break;
      hasContent = true;
    }

    if (linesScanned >= MAX_PREVIEW_LINES && offset <= source.length) linesTruncated = true;

    if (!hasContent) {
      const empty = document.createElement('p'); empty.className = 'empty';
      if (appendPreviewNode(previewTarget, empty, budget)) appendPreviewText(empty, 'Aperçu vide.', budget);
    }
    const truncated = charactersTruncated || linesTruncated || budget.exhausted;
    if (truncated) {
      const reasons = [];
      if (charactersTruncated) reasons.push(`${MAX_PREVIEW_CHARACTERS.toLocaleString('fr-FR')} caractères`);
      if (linesTruncated) reasons.push(`${MAX_PREVIEW_LINES.toLocaleString('fr-FR')} lignes`);
      if (budget.exhausted) reasons.push(`${MAX_PREVIEW_NODES.toLocaleString('fr-FR')} nœuds`);
      const notice = document.createElement('p'); notice.className = 'preview-truncated'; notice.setAttribute('role', 'status');
      budget.reserveNotice = true;
      appendPreviewNode(previewTarget, notice, budget);
      appendPreviewText(notice, `Aperçu limité (${reasons.join(', ')}). Le texte complet reste disponible dans l’éditeur et pour l’enregistrement.`, budget);
    }
    return { linesScanned, nodesAppended: budget.nodes, truncated };
  }

  // Expose the renderer as a small, dependency-free test surface.
  window.WikiMarkdownPreview = Object.freeze({
    render: renderPreview,
    maxCharacters: MAX_PREVIEW_CHARACTERS,
    maxLines: MAX_PREVIEW_LINES,
    maxNodes: MAX_PREVIEW_NODES
  });

  function invalidatePendingOpen(message) {
    if (!state.pendingOpenId) return;
    state.openRequestId += 1;
    state.pendingOpenId = 0;
    const controller = state.openController;
    state.openController = null;
    try { controller?.abort(); } catch { /* The request token still prevents stale UI updates. */ }
    if (message) setStatus(message);
  }

  function createReadController() {
    try { return typeof AbortController === 'function' ? new AbortController() : null; }
    catch { return null; }
  }

  function captureEditorSnapshot(body = $('#markdown').value) {
    return { documentVersion: state.documentVersion, editVersion: state.editVersion, body };
  }

  function snapshotMatchesEditor(snapshot) {
    return state.documentVersion === snapshot.documentVersion
      && state.editVersion === snapshot.editVersion
      && $('#markdown').value === snapshot.body;
  }

  function saveButtonShouldBeDisabled() {
    if (state.saveCurrentBusy) return true;
    return !state.current || !canSave(state.current);
  }

  function currentSaveMode() {
    if (state.saveCurrentBusy) {
      if (state.saveCurrentDocumentVersion === state.documentVersion) {
        return state.dirty
          ? 'Enregistrement en cours; les modifications plus récentes restent à enregistrer.'
          : 'Enregistrement…';
      }
    }
    if (!state.current) return 'Brouillon local';
    if (state.dirty) return canSave(state.current) ? 'Modifications non enregistrées' : 'Brouillon local';
    if (canSave(state.current)) return 'Écriture autorisée';
    return state.current.mode === 'direct-file' ? 'Fichier choisi dans Peergos' : 'Lecture seule';
  }

  function syncSaveCurrentControl() {
    const saveButton = $('#save-note');
    const saveMode = $('#save-mode');
    if (!saveButton || !saveMode) return;
    saveMode.setAttribute('role', 'status');
    saveMode.setAttribute('aria-live', 'polite');
    saveMode.setAttribute('aria-atomic', 'true');
    saveButton.disabled = saveButtonShouldBeDisabled();
    if (state.saveCurrentBusy && state.saveCurrentDocumentVersion === state.documentVersion) {
      saveButton.setAttribute('aria-busy', 'true');
    } else {
      // The global single-flight may belong to a different note now displayed.
      saveButton.removeAttribute('aria-busy');
    }
    saveMode.textContent = currentSaveMode();
  }

  function syncSaveCurrentButtonState() {
    const saveButton = $('#save-note');
    if (!saveButton) return;
    saveButton.disabled = saveButtonShouldBeDisabled();
    if (state.saveCurrentBusy && state.saveCurrentDocumentVersion === state.documentVersion) {
      saveButton.setAttribute('aria-busy', 'true');
    } else {
      saveButton.removeAttribute('aria-busy');
    }
  }

  function updateDirty() {
    state.editVersion += 1;
    invalidatePendingOpen('Ouverture annulée : vos nouvelles modifications restent dans l’éditeur.');
    state.dirty = true;
    syncSaveCurrentControl();
  }

  function canSave(file = state.current) {
    if (!file) return false;
    if (file.mode === 'direct-file') return true;
    if (file.mode === 'grant') return state.grants.some((grant) => grant.grantId === file.grantId && grant.stale !== true && grant.write === true);
    return false;
  }

  async function openFile(file) {
    if (state.dirty && !window.confirm('Les modifications non enregistrées seront perdues. Continuer ?')) return;
    invalidatePendingOpen();
    const requestId = ++state.openRequestId;
    const documentVersion = state.documentVersion;
    const editVersion = state.editVersion;
    const controller = createReadController();
    state.pendingOpenId = requestId;
    state.openController = controller;
    setStatus(`Chargement de la note : ${file.title}`);
    try {
      const url = file.mode === 'grant' ? grantUrl(file.grantId, file.relativePath) : directUrl(file.directPath);
      const text = await readText(url, controller ? controller.signal : undefined, file.mode === 'direct-file');
      // Cancellation is best-effort; tokens and editor versions remain authoritative.
      if (state.openRequestId !== requestId || state.pendingOpenId !== requestId
        || state.documentVersion !== documentVersion || state.editVersion !== editVersion) return;
      state.pendingOpenId = 0;
      state.openController = null;
      state.current = { ...file };
      state.documentVersion += 1;
      state.editVersion += 1;
      announcePendingBackgroundWrites();
      state.dirty = false;
      $('#doc-title').textContent = file.title;
      $('#markdown').disabled = false;
      $('#markdown').value = text;
      syncSaveCurrentControl();
      renderPreview(text); renderFileList();
      setStatus(`Note ouverte : ${file.title}`);
    } catch (error) {
      if (state.openRequestId !== requestId || state.pendingOpenId !== requestId || controller?.signal?.aborted) return;
      setStatus(error.message || 'Impossible de lire la note.', 'error');
    } finally {
      if (state.pendingOpenId === requestId) {
        state.pendingOpenId = 0;
        state.openController = null;
      }
    }
  }

  async function saveCurrent() {
    if (state.saveCurrentBusy) return;
    const file = state.current;
    if (!file || !canSave(file)) { setStatus('Cette note est en lecture seule. Autorisez explicitement l’écriture du dossier ou ouvrez le fichier depuis Peergos.', 'error'); return; }
    const body = $('#markdown').value;
    try {
      assertNoteWithinBudget(body);
    } catch (error) { setStatus(error.message || 'La note dépasse la limite de taille.', 'error'); return; }
    const snapshot = captureEditorSnapshot(body);
    const pendingWrite = {
      documentVersion: snapshot.documentVersion,
      label: captureDocumentLabel(file),
      state: 'pending',
      background: false,
      message: '',
      kind: 'info',
    };
    const url = file.mode === 'grant' ? grantUrl(file.grantId, file.relativePath) : directUrl(file.directPath);
    const saveButton = $('#save-note');
    let savedSnapshot = false;
    state.saveCurrentBusy = true;
    state.saveCurrentDocumentVersion = snapshot.documentVersion;
    state.saveCurrentPending = pendingWrite;
    syncSaveCurrentControl();
    setStatus('Enregistrement de la note en cours.');
    try {
      await response(url, { method: 'PUT', headers: { 'Content-Type': 'text/markdown; charset=utf-8' }, body });
      if (state.documentVersion !== snapshot.documentVersion) {
        finishBackgroundWrite(pendingWrite);
        return;
      }
      if (snapshotMatchesEditor(snapshot)) {
        state.dirty = false;
        savedSnapshot = true;
        $('#save-mode').textContent = 'Enregistré';
        setStatus('Note enregistrée dans Peergos.', 'success');
      } else {
        state.dirty = true;
        saveButton.disabled = saveButtonShouldBeDisabled();
        $('#save-mode').textContent = state.current && canSave(state.current) ? 'Modifications non enregistrées' : 'Brouillon local';
        setStatus('La version envoyée est enregistrée, mais des modifications plus récentes restent à enregistrer.');
      }
    } catch (error) {
      if (state.documentVersion === snapshot.documentVersion) {
        setStatus(error.message || 'L’enregistrement a échoué.', 'error');
        $('#save-mode').textContent = currentSaveModeAfterCurrentWrite();
      } else {
        finishBackgroundWrite(pendingWrite, error);
      }
    } finally {
      state.saveCurrentBusy = false;
      state.saveCurrentDocumentVersion = null;
      state.saveCurrentPending = null;
      if (state.documentVersion !== snapshot.documentVersion) {
        syncSaveCurrentButtonState();
      } else if (savedSnapshot) {
        saveButton.removeAttribute('aria-busy');
        saveButton.disabled = true;
      } else {
        syncSaveCurrentControl();
      }
    }
  }

  function currentSaveModeAfterCurrentWrite() {
    if (!state.current) return 'Brouillon local';
    if (state.dirty) return canSave(state.current) ? 'Modifications non enregistrées' : 'Brouillon local';
    return canSave(state.current) ? 'Écriture autorisée' : state.current.mode === 'direct-file' ? 'Fichier choisi dans Peergos' : 'Lecture seule';
  }

  async function saveAs() {
    if (state.saveAsBusy) return;
    const body = $('#markdown').value;
    try { assertNoteWithinBudget(body); }
    catch (error) { setStatus(error.message || 'La note dépasse la limite de taille.', 'error'); return; }
    const snapshot = captureEditorSnapshot(body);
    const sourceLabel = captureDocumentLabel();
    const saveAsButton = $('#save-as');
    state.saveAsBusy = true;
    saveAsButton.disabled = true;
    saveAsButton.setAttribute('aria-busy', 'true');
    try {
      const name = cleanFileName(window.prompt('Nom du fichier Markdown à enregistrer :', state.current ? state.current.title : 'note.md') || '');
      if (!name) return;
      const filename = /\.(?:md|markdown)$/i.test(name) ? name : `${name}.md`;
      const pendingWrite = {
        documentVersion: snapshot.documentVersion,
        label: `${sourceLabel} — ${filename}`,
        state: 'pending',
        background: false,
        message: '',
        kind: 'info',
      };
      state.saveAsPending = pendingWrite;
      await response(`${API}/save/${encodeURIComponent(filename)}`, { method: 'POST', headers: { 'Content-Type': 'text/markdown; charset=utf-8' }, body });
      if (state.documentVersion !== snapshot.documentVersion) {
        finishBackgroundWrite(pendingWrite);
        return;
      }
      if (snapshotMatchesEditor(snapshot)) {
        state.dirty = false;
        $('#save-note').disabled = true;
        $('#save-mode').textContent = state.saveCurrentBusy && state.saveCurrentDocumentVersion !== snapshot.documentVersion
          ? currentSaveMode()
          : 'Exporté';
        setStatus('Le dialogue Peergos a reçu la note. Choisissez son emplacement dans Drive.', 'success');
      } else {
        state.dirty = true;
        syncSaveCurrentControl();
        setStatus('La version exportée a été envoyée, mais des modifications plus récentes restent à enregistrer.');
      }
    } catch (error) {
      if (state.documentVersion === snapshot.documentVersion) setStatus(error.message || 'La sauvegarde Peergos a échoué.', 'error');
      else finishBackgroundWrite(state.saveAsPending, error);
    } finally {
      state.saveAsPending = null;
      state.saveAsBusy = false;
      saveAsButton.removeAttribute('aria-busy');
      saveAsButton.disabled = false;
    }
  }

  function newNote() {
    if (state.dirty && !window.confirm('Les modifications non enregistrées seront perdues. Continuer ?')) return;
    invalidatePendingOpen();
    state.documentVersion += 1;
    state.editVersion += 1;
    announcePendingBackgroundWrites();
    state.current = null; state.dirty = true;
    $('#doc-title').textContent = 'Nouvelle note'; $('#markdown').disabled = false; $('#markdown').value = '# Nouvelle note\n\n';
    $('#save-note').disabled = true; $('#save-mode').textContent = 'Brouillon'; renderPreview($('#markdown').value); renderFileList();
    setStatus('Brouillon local. Utilisez « Enregistrer sous… » ou accordez un dossier en écriture.');
  }

  async function chooseFolder(write = false) {
    if (!beginWikiScan()) return;
    try {
      setStatus(write ? 'Le sélecteur va demander un consentement d’écriture explicite.' : 'Choisissez un dossier à lire.');
      const grant = await askForGrant(write);
      if (!grant) { setStatus('Sélection annulée. Aucun accès n’a été ajouté.'); return; }
      const files = await scanGrant(grant, newDirectoryScanBudget());
      state.grants = [...state.grants.filter((entry) => entry.grantId !== grant.grantId), grant];
      state.files = files; state.filePage = 1; renderFileList();
      if (write && grant.write !== true) { setStatus('Le grant est en lecture seule. Le consentement d’écriture n’a pas été accordé.', 'error'); }
      else setStatus(`${files.length} note(s) Markdown trouvée(s). ${grant.write === true ? 'Écriture autorisée par le grant.' : 'Lecture seule.'}`);
    } catch (error) { setStatus(error.message || 'Le sélecteur Peergos a échoué.', 'error'); }
    finally { endWikiScan(); }
  }

  async function refresh() {
    if (!beginWikiScan()) return;
    try {
      const nextGrants = (await grants()).filter((grant) => grant.stale !== true);
      const scanBudget = newDirectoryScanBudget();
      const nextFiles = [];
      for (const grant of nextGrants) nextFiles.push(...await scanGrant(grant, scanBudget));
      state.grants = nextGrants;
      state.files = nextFiles; state.filePage = 1; renderFileList();
      setStatus(`${state.files.length} note(s) indexée(s) dans les grants actifs.`);
    } catch (error) { setStatus(error.message || 'Impossible de charger les grants.', 'error'); }
    finally { endWikiScan(); }
  }

  async function loadDirectContext(path) {
    // Folder launch paths may carry a trailing separator. The API expects
    // individual absolute segments, so remove only that separator.
    const folderLaunch = path.endsWith('/');
    if (path !== '/') path = path.replace(/\/+$/, '');
    absoluteSegments(path);
    if (!folderLaunch && markdownPath(path)) { await openFile({ mode: 'direct-file', directPath: path, title: path.split('/').pop() }); return; }
    if (!beginWikiScan()) return;
    try {
      const files = await scanDirectFolder(path, newDirectoryScanBudget());
      state.directFolder = path;
      state.files = files; state.filePage = 1; renderFileList();
      setStatus('Dossier ouvert en lecture. Pour modifier un fichier, ouvrez-le depuis Peergos ou autorisez un grant d’écriture.');
    } finally { endWikiScan(); }
  }

  function bind() {
    const saveMode = $('#save-mode');
    if (saveMode) {
      saveMode.setAttribute('role', 'status');
      saveMode.setAttribute('aria-live', 'polite');
      saveMode.setAttribute('aria-atomic', 'true');
    }
    $('#choose-folder').addEventListener('click', () => chooseFolder(false));
    $('#write-folder').addEventListener('click', () => chooseFolder(true));
    $('#refresh').addEventListener('click', refresh);
    $('#new-note').addEventListener('click', newNote);
    $('#save-note').addEventListener('click', saveCurrent);
    $('#save-as').addEventListener('click', saveAs);
    $('#previous-page').addEventListener('click', () => moveFilePage(-1));
    $('#next-page').addEventListener('click', () => moveFilePage(1));
    $('#search').addEventListener('input', () => { state.filePage = 1; renderFileList(); });
    $('#markdown').addEventListener('input', () => { updateDirty(); renderPreview($('#markdown').value); });
    window.addEventListener('beforeunload', (event) => {
      if (moduleLifecycle.consumeApprovedUnload()) return;
      if (state.dirty) { event.preventDefault(); event.returnValue = ''; }
    });
  }

  async function initialize() {
    const params = new URLSearchParams(location.search);
    document.documentElement.lang = params.get('lang') || navigator.language || 'fr';
    const limitNode = $('#note-limit');
    if (limitNode) limitNode.textContent = `${noteBudgetLabel()} — profil ${NOTE_RESOURCE_BUDGET.profile}`;
    bind();
    const contextPath = params.get('path');
    if (contextPath) {
      try { await loadDirectContext(contextPath); }
      catch (error) { setStatus('Impossible d’ouvrir ce fichier ou dossier Peergos : ' + error.message, 'error'); }
    } else await refresh();
  }

  document.addEventListener('DOMContentLoaded', initialize, { once: true });
})();
