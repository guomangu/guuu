(() => {
  'use strict';

  const DEFAULT_INPUT_BYTES = 32 * 1024 * 1024;
  const DEFAULT_OUTPUT_BYTES = 64 * 1024 * 1024;
  const DEFAULT_CLIP_TIMEOUT_SECONDS = 300;
  const MAX_CLIP_TIMEOUT_SECONDS = 900;
  const MAX_PICKER_RESPONSE_BYTES = 64 * 1024;
  const MAX_PICKER_RESPONSE_CHUNKS = 1024;
  const MAX_PICKER_JSON_DEPTH = 8;
  const MAX_PICKER_JSON_TOKENS = 128;
  const MAX_PICKER_PATH_LENGTH = 2048;
  const FFMPEG_THREADS = 1;
  const PUBLIC_LIMITS = window.PEERGOS_MEDIA_LIMITS && typeof window.PEERGOS_MEDIA_LIMITS === 'object'
    ? window.PEERGOS_MEDIA_LIMITS
    : {};
  const MAX_INPUT_BYTES = readConfiguredLimit(PUBLIC_LIMITS.clipInputMaxBytes, DEFAULT_INPUT_BYTES);
  const MAX_OUTPUT_BYTES = readConfiguredLimit(PUBLIC_LIMITS.clipOutputMaxBytes, DEFAULT_OUTPUT_BYTES);
  const CLIP_TIMEOUT_SECONDS = readConfiguredTimeout(PUBLIC_LIMITS.clipTimeoutSeconds);
  const CLIP_TIMEOUT_MS = CLIP_TIMEOUT_SECONDS * 1000;
  const configuredApiBase = typeof window.PEERGOS_API_BASE === 'string' ? window.PEERGOS_API_BASE.trim() : '';
  const API_BASE = configuredApiBase.replace(/\/+$/, '') || '/peergos-api/v0';
  const byId = (id) => document.getElementById(id);
  const state = { file: null, name: '', ffmpeg: null, busy: false, outputLimitHit: false };
  const MEDIA_RESOURCE_LOCK_NAME = 'guuu-media-resource-v1';
  const MEDIA_LOCK_BUSY_MESSAGE = 'Un upload ou un traitement média est déjà actif dans ce profil de navigateur. Terminez-le avant de démarrer cette tâche.';
  const MEDIA_LOCK_UNAVAILABLE_MESSAGE = 'Web Locks est indisponible : aucune tâche média ne démarre. Utilisez un navigateur compatible avec Web Locks.';
  const CLIP_PROCESSING_SUSPENDED_MESSAGE = 'Le traitement Clip Studio dans cette page est suspendu pour sécurité : cette interface ne lance ni ne sauvegarde une conversion. FFmpeg WASM travaille dans un Worker que la page ne peut pas limiter par quota CPU système ni mettre en pause. Le workflow CLI natif est distinct et manuel : python3 ingest-media.py clip --help. Il ne reçoit pas le fichier sélectionné ici.';

  function mediaLockError(code, message) {
    const error = new Error(message);
    error.code = code;
    return error;
  }

  function mediaLockIsSupported(lockManager) {
    const manager = lockManager === undefined
      ? (window.navigator && window.navigator.locks)
      : lockManager;
    return Boolean(manager && typeof manager.request === 'function');
  }

  function runWithMediaResourceLock(task, lockManager) {
    const manager = lockManager === undefined
      ? (window.navigator && window.navigator.locks)
      : lockManager;
    if (typeof task !== 'function') return Promise.reject(new TypeError('La tâche média est invalide.'));
    if (!manager || typeof manager.request !== 'function') {
      return Promise.reject(mediaLockError('MEDIA_RESOURCE_LOCK_UNAVAILABLE', MEDIA_LOCK_UNAVAILABLE_MESSAGE));
    }

    let callbackEntered = false;
    let request;
    try {
      request = manager.request(MEDIA_RESOURCE_LOCK_NAME, { mode: 'exclusive', ifAvailable: true }, async (lock) => {
        callbackEntered = true;
        if (!lock) throw mediaLockError('MEDIA_RESOURCE_BUSY', MEDIA_LOCK_BUSY_MESSAGE);
        return task();
      });
    } catch (error) {
      return Promise.reject(mediaLockError('MEDIA_RESOURCE_LOCK_UNAVAILABLE', MEDIA_LOCK_UNAVAILABLE_MESSAGE));
    }

    return Promise.resolve(request).catch((error) => {
      if (!callbackEntered && (!error || !['MEDIA_RESOURCE_BUSY', 'MEDIA_RESOURCE_LOCK_UNAVAILABLE'].includes(error.code))) {
        throw mediaLockError('MEDIA_RESOURCE_LOCK_UNAVAILABLE', MEDIA_LOCK_UNAVAILABLE_MESSAGE);
      }
      throw error;
    });
  }

  window.PeergosMediaResourceLock = Object.freeze({
    name: MEDIA_RESOURCE_LOCK_NAME,
    run: runWithMediaResourceLock,
    isSupported: mediaLockIsSupported,
  });

  function readConfiguredLimit(value, fallback) {
    return Number.isSafeInteger(value) && value > 0 ? Math.min(value, fallback) : fallback;
  }

  function readConfiguredTimeout(value) {
    return Number.isSafeInteger(value) && value > 0
      ? Math.min(value, MAX_CLIP_TIMEOUT_SECONDS)
      : DEFAULT_CLIP_TIMEOUT_SECONDS;
  }

  function formatLimit(bytes) {
    return `${Math.floor(bytes / 1048576)} MiB`;
  }

  function inputLimitMessage() {
    return `La sélection navigateur est limitée à ${formatLimit(MAX_INPUT_BYTES)}. Le workflow CLI natif est séparé et doit être lancé manuellement; il n’utilise pas le fichier sélectionné ici.`;
  }

  async function cancelResponse(response) {
    try {
      if (response && response.body && typeof response.body.cancel === 'function') await response.body.cancel();
    } catch (error) {
      // The response body is being discarded after the configured size limit.
    }
  }

  function declaredResponseLength(response) {
    let raw;
    try { raw = response && response.headers && response.headers.get('Content-Length'); }
    catch (_) { return null; }
    if (typeof raw !== 'string' || !/^\d+$/.test(raw.trim())) return null;
    const value = Number(raw.trim());
    return Number.isSafeInteger(value) ? value : null;
  }

  function assertPickerJsonStructure(text) {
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
        if (depth > MAX_PICKER_JSON_DEPTH) throw new RangeError('La réponse du sélecteur est trop imbriquée.');
      } else if (character === '}' || character === ']') {
        inPrimitive = false;
        depth -= 1;
        tokens += 1;
        if (depth < 0) throw new SyntaxError('La réponse du sélecteur est invalide.');
      } else if (character === ',' || character === ':') {
        inPrimitive = false;
        tokens += 1;
      } else if (/\s/.test(character)) {
        inPrimitive = false;
      } else if (!inPrimitive) {
        inPrimitive = true;
        tokens += 1;
      }
      if (tokens > MAX_PICKER_JSON_TOKENS) throw new RangeError('La réponse du sélecteur contient trop d’éléments.');
    }
    if (inString || depth !== 0) throw new SyntaxError('La réponse du sélecteur est incomplète.');
  }

  async function readPickerJson(response) {
    const body = response && response.body;
    const declaredLength = declaredResponseLength(response);
    if (declaredLength !== null && declaredLength > MAX_PICKER_RESPONSE_BYTES) {
      await cancelResponse(response);
      throw new RangeError('La réponse du sélecteur dépasse la limite de 64 Kio.');
    }
    if (!body || typeof body.getReader !== 'function') {
      await cancelResponse(response);
      throw new Error('Le sélecteur Peergos doit fournir un flux lisible pour borner sa réponse.');
    }

    let reader;
    try { reader = body.getReader(); }
    catch (_) {
      await cancelResponse(response);
      throw new Error('Le flux du sélecteur Peergos ne peut pas être lu de façon bornée.');
    }

    const chunks = [];
    let totalBytes = 0;
    let totalChunks = 0;
    let cancellationAttempted = false;
    const cancelReader = async () => {
      if (cancellationAttempted) return;
      cancellationAttempted = true;
      try { await reader.cancel(); } catch (_) { /* A closed stream may already be released. */ }
    };

    let bytes;
    try {
      while (true) {
        const result = await reader.read();
        if (result.done) break;
        totalChunks += 1;
        if (totalChunks > MAX_PICKER_RESPONSE_CHUNKS) throw new RangeError('La réponse du sélecteur contient trop de blocs.');
        const chunk = result.value;
        if (!(chunk instanceof Uint8Array)) throw new TypeError('Le flux du sélecteur Peergos contient un bloc invalide.');
        if (chunk.byteLength > MAX_PICKER_RESPONSE_BYTES - totalBytes) throw new RangeError('La réponse du sélecteur dépasse la limite de 64 Kio.');
        if (chunk.byteLength) {
          chunks.push(chunk);
          totalBytes += chunk.byteLength;
        }
      }

      bytes = new Uint8Array(totalBytes);
      let offset = 0;
      for (const chunk of chunks) {
        bytes.set(chunk, offset);
        offset += chunk.byteLength;
      }
    } catch (error) {
      await cancelReader();
      throw error;
    } finally {
      chunks.length = 0;
      try { reader.releaseLock(); } catch (_) { /* A closed stream may already be released. */ }
    }

    let text;
    try { text = new TextDecoder('utf-8', { fatal: true }).decode(bytes); }
    catch (_) { throw new TypeError('La réponse du sélecteur n’est pas un texte UTF‑8 valide.'); }
    assertPickerJsonStructure(text);
    try { return JSON.parse(text); }
    catch (_) { throw new SyntaxError('La réponse du sélecteur contient un JSON invalide.'); }
  }

  async function readBoundedFile(response, name, maximumBytes) {
    const declaredLength = Number(response.headers && response.headers.get('Content-Length'));
    if (Number.isSafeInteger(declaredLength) && declaredLength > maximumBytes) {
      await cancelResponse(response);
      throw new Error(inputLimitMessage());
    }
    if (!response.body || typeof response.body.getReader !== 'function') {
      await cancelResponse(response);
      throw new Error('Ce navigateur ne permet pas de borner la lecture du fichier Peergos. Téléchargez-le localement et utilisez FFmpeg sur votre poste.');
    }

    const reader = response.body.getReader();
    const chunks = [];
    let totalBytes = 0;
    try {
      while (true) {
        const part = await reader.read();
        if (part.done) break;
        totalBytes += part.value.byteLength;
        if (totalBytes > maximumBytes) {
          await reader.cancel();
          throw new Error(inputLimitMessage());
        }
        chunks.push(part.value);
      }
      const file = new File(chunks, name, { type: response.headers.get('Content-Type') || 'application/octet-stream' });
      return file;
    } catch (error) {
      try { await reader.cancel(); } catch (cancelError) { /* Stream is already closed. */ }
      throw error;
    } finally {
      chunks.length = 0;
      try { reader.releaseLock(); } catch (error) { /* A cancelled stream may already be released. */ }
    }
  }

  function clearSource() {
    state.file = null;
    state.name = '';
    byId('source-name').textContent = 'Aucune vidéo sélectionnée';
    byId('process').disabled = true;
  }

  function status(message, kind = 'info') {
    const node = byId('status');
    node.textContent = message;
    node.dataset.kind = kind;
  }

  function safeName(value) {
    const base = String(value || '').split(/[\\/]/).pop().replace(/[^A-Za-z0-9._-]/g, '_').replace(/^\.+/, '');
    if (!base || base.length > 100) throw new Error('Choisissez un nom de sortie simple de moins de 100 caractères.');
    return base;
  }

  function relativeDrivePath(path) {
    if (typeof path !== 'string' || path.length > MAX_PICKER_PATH_LENGTH || !path.startsWith('/') || path.startsWith('//') || path.includes('\\') || /[\u0000-\u001f\u007f]/.test(path)) throw new Error('Le chemin Peergos retourné est invalide ou trop long.');
    const segments = path.slice(1).split('/');
    if (segments.some((part) => !part || part === '.' || part === '..' || part.startsWith('.'))) throw new Error('Le chemin Peergos contient un segment interdit.');
    return '/' + segments.map((segment) => encodeURIComponent(segment)).join('/');
  }

  function extensionFrom(name) {
    const match = String(name).match(/\.([A-Za-z0-9]{1,8})$/);
    return match ? match[1].toLowerCase() : '';
  }

  function expectedOutputExtension(operation) {
    if (operation === 'cut-mp4' || operation === 'remux-mp4') return 'mp4';
    if (operation === 'audio-mp3') return 'mp3';
    if (operation === 'audio-aac') return 'm4a';
    throw new Error('Choisissez une opération de traitement valide.');
  }

  function buildFFmpegArgs(operation, inputName, outputName, start, end) {
    const args = ['-filter_threads', String(FFMPEG_THREADS)];
    if (operation === 'cut-mp4' && start > 0) args.push('-ss', String(start));
    args.push('-i', inputName);
    if (operation === 'cut-mp4' && end !== null) args.push('-t', String(end - start));
    if (operation === 'audio-mp3') args.push('-vn', '-c:a', 'libmp3lame', '-b:a', '192k');
    else if (operation === 'audio-aac') args.push('-vn', '-c:a', 'aac', '-b:a', '192k', '-movflags', '+faststart');
    else if (operation === 'cut-mp4' || operation === 'remux-mp4') args.push('-c', 'copy', '-movflags', '+faststart');
    else throw new Error('Choisissez une opération de traitement valide.');
    args.push('-threads:v', String(FFMPEG_THREADS), '-threads:a', String(FFMPEG_THREADS));
    args.push('-fs', String(MAX_OUTPUT_BYTES), outputName);
    return args;
  }

  function showSource(name, file) {
    state.file = file || null;
    state.name = name;
    byId('source-name').textContent = `${name}${file && Number.isFinite(file.size) ? ` · ${(file.size / 1048576).toFixed(1)} MiB` : ''}`;
    byId('process').disabled = true;
    byId('progress-bar').style.width = '0%';
    byId('progress-text').textContent = 'Traitement suspendu';
    status(CLIP_PROCESSING_SUSPENDED_MESSAGE);
  }

  async function loadPeergosPath(path) {
    const safePath = relativeDrivePath(path);
    const ext = extensionFrom(safePath);
    if (!['mp4', 'mkv', 'avi', 'mov', 'webm'].includes(ext)) throw new Error('Clip Studio ouvre un fichier vidéo, pas un dossier. Choisissez une vidéo avec le sélecteur Peergos.');
    let fileName;
    try { fileName = decodeURIComponent(safePath.split('/').pop()); }
    catch { throw new Error('Le nom du fichier Peergos contient un encodage invalide.'); }
    return window.PeergosMediaResourceLock.run(async () => {
      clearSource();
      status('Lecture du fichier sélectionné dans Peergos…', 'loading');
      const response = await fetch(`${API_BASE}${safePath}`, { credentials: 'same-origin' });
      if (!response.ok) throw new Error(`Peergos n’a pas pu lire ce fichier (HTTP ${response.status}).`);
      if ((response.headers.get('Content-Type') || '').toLowerCase().includes('application/json')) {
        await cancelResponse(response);
        throw new Error('Ce chemin désigne un dossier. Choisissez une vidéo avec le sélecteur Peergos.');
      }
      const file = await readBoundedFile(response, fileName, MAX_INPUT_BYTES);
      showSource(file.name, file);
    });
  }

  async function pickFromPeergos() {
    try {
      const response = await fetch(`${API_BASE}/file-picker/?extension=mp4,mkv,avi,mov,webm`, { credentials: 'same-origin', headers: { Accept: 'application/json' } });
      if (!response.ok) throw new Error(`Le sélecteur Peergos a répondu HTTP ${response.status}.`);
      const paths = await readPickerJson(response);
      if (!Array.isArray(paths)) throw new Error('Réponse inattendue du sélecteur Peergos.');
      if (!paths.length) return;
      if (paths.length > 1) throw new Error('Le sélecteur doit renvoyer un seul fichier vidéo. Choisissez un fichier à la fois.');
      if (typeof paths[0] !== 'string') throw new Error('Chemin de fichier invalide.');
      const selectedPath = relativeDrivePath(paths[0]);
      if (!['mp4', 'mkv', 'avi', 'mov', 'webm'].includes(extensionFrom(selectedPath))) throw new Error('Ce type de fichier n’est pas pris en charge par Clip Studio.');
      await loadPeergosPath(paths[0]);
    } catch (error) {
      status(`Sélection Peergos impossible : ${error.message}`, 'error');
    }
  }

  function pickLocalFile(event) {
    const file = event.target.files && event.target.files[0];
    if (!file) return;
    if (file.size > MAX_INPUT_BYTES) {
      clearSource();
      status(inputLimitMessage(), 'error');
      event.target.value = '';
      return;
    }
    showSource(file.name, file);
    event.target.value = '';
  }

  function localAsset(name) {
    return new URL(`vendor/ffmpeg/${name}`, document.baseURI).href;
  }

  async function ensureFFmpeg() {
    if (state.ffmpeg) return state.ffmpeg;
    if (!window.FFmpegWASM || typeof window.FFmpegWASM.FFmpeg !== 'function') throw new Error('Le wrapper FFmpeg local ne s’est pas chargé. Vérifiez les fichiers vendor.');
    status('Chargement du moteur mono-thread local (~31 MiB)…', 'loading');
    const ffmpeg = new window.FFmpegWASM.FFmpeg();
    ffmpeg.on('log', ({ message }) => {
      if (/file size limit exceeded/i.test(message)) state.outputLimitHit = true;
      if (/error|failed/i.test(message)) byId('progress-text').textContent = message.slice(0, 180);
    });
    ffmpeg.on('progress', ({ progress }) => {
      const percent = Math.max(0, Math.min(100, Math.round((Number(progress) || 0) * 100)));
      byId('progress-bar').style.width = `${percent}%`;
      byId('progress-text').textContent = `Traitement local · ${percent}%`;
    });
    try {
      await ffmpeg.load({ coreURL: localAsset('ffmpeg-core.js'), wasmURL: localAsset('ffmpeg-core.wasm') });
    } catch (error) {
      try { ffmpeg.terminate(); } catch (terminateError) { /* The worker may already have stopped. */ }
      throw error;
    }
    state.ffmpeg = ffmpeg;
    return ffmpeg;
  }

  function currentOperation() { return byId('operation').value; }

  function updateOutputExtension() {
    const operation = currentOperation();
    const input = byId('output-name').value;
    const base = input.replace(/\.[^.]*$/, '');
    byId('output-name').value = `${base || 'extrait'}.${expectedOutputExtension(operation)}`;
  }

  async function exportToPeergos(name, bytes) {
    const url = `${API_BASE}/save/${encodeURIComponent(name)}`;
    const lowerName = name.toLowerCase();
    const contentType = lowerName.endsWith('.mp3') ? 'audio/mpeg' : lowerName.endsWith('.m4a') ? 'audio/mp4' : 'video/mp4';
    const response = await fetch(url, {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': contentType },
      body: bytes
    });
    if (!response.ok) throw new Error(`Le dialogue de sauvegarde Peergos a répondu HTTP ${response.status}.`);
  }

  async function executeWithDeadline(ffmpeg, args) {
    let timer = null;
    const deadline = new Promise((resolve, reject) => {
      timer = setTimeout(() => {
        reject(new Error(`Le traitement a dépassé la limite de ${CLIP_TIMEOUT_SECONDS} secondes. Le moteur a été arrêté pour libérer ses ressources.`));
        try { ffmpeg.terminate(); } catch (error) { /* Termination is best-effort at the deadline. */ }
      }, CLIP_TIMEOUT_MS);
    });
    try {
      return await Promise.race([ffmpeg.exec(args, CLIP_TIMEOUT_MS), deadline]);
    } finally {
      if (timer !== null) clearTimeout(timer);
    }
  }

  async function processMedia() {
    byId('process').disabled = true;
    byId('progress-text').textContent = 'Traitement suspendu';
    status(CLIP_PROCESSING_SUSPENDED_MESSAGE);
    return false;
  }

  function start() {
    const theme = new URLSearchParams(window.location.search).get('theme') || '';
    document.body.dataset.theme = theme.includes('dark') ? 'dark' : 'light';
    byId('drive-picker').addEventListener('click', pickFromPeergos);
    byId('local-file').addEventListener('change', pickLocalFile);
    byId('process').addEventListener('click', processMedia);
    byId('operation').addEventListener('change', updateOutputExtension);
    const limits = byId('clip-resource-limits');
    if (limits) {
      const coordination = window.PeergosMediaResourceLock.isSupported()
        ? ' Web Locks coordonne les tâches média actives entre apps et onglets de cette origine dans ce profil; cela ne plafonne pas le CPU/RSS et ne débloque pas cette conversion.'
        : ' Web Locks est indisponible; aucune tâche média qui en dépend ne démarre.';
      limits.textContent = `La conversion navigateur reste suspendue pour sécurité : cette page ne mesure pas le CPU système et ne peut pas limiter ou mettre en pause FFmpeg WASM dans son Worker. Le chemin natif est distinct et manuel : python3 ingest-media.py clip --help; il ne reçoit pas le fichier choisi ici et ne sauvegarde pas son résultat dans Peergos.${coordination}`;
    }
    const contextPath = new URLSearchParams(window.location.search).get('path');
    if (contextPath) loadPeergosPath(contextPath).catch((error) => status(`Ouverture impossible : ${error.message}`, 'error'));
  }

  document.addEventListener('DOMContentLoaded', start, { once: true });
})();
