(() => {
  'use strict';

  const DEFAULT_INPUT_BYTES = 32 * 1024 * 1024;
  const DEFAULT_OUTPUT_BYTES = 64 * 1024 * 1024;
  const DEFAULT_CLIP_TIMEOUT_SECONDS = 300;
  const MAX_CLIP_TIMEOUT_SECONDS = 900;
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
  const MEDIA_LOCK_UNAVAILABLE_MESSAGE = 'Le verrou média du navigateur n’a pas pu être demandé. Réessayez lorsque les autres tâches média sont terminées.';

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
    if (!manager || typeof manager.request !== 'function') return Promise.resolve().then(task);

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
    return `Cette édition navigateur accepte des fichiers jusqu’à ${formatLimit(MAX_INPUT_BYTES)}. Pour un média plus volumineux, utilisez FFmpeg local avec ingest-media.py.`;
  }

  async function cancelResponse(response) {
    try {
      if (response && response.body && typeof response.body.cancel === 'function') await response.body.cancel();
    } catch (error) {
      // The response body is being discarded after the configured size limit.
    }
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
    if (typeof path !== 'string' || !path.startsWith('/') || path.startsWith('//') || path.includes('\\')) throw new Error('Le chemin Peergos retourné est invalide.');
    let segments;
    try { segments = path.slice(1).split('/').map((part) => decodeURIComponent(part)); }
    catch { throw new Error('Le chemin Peergos contient un encodage invalide.'); }
    if (segments.some((part) => !part || part === '.' || part === '..' || part.startsWith('.') || part.includes('/') || part.includes('\\'))) throw new Error('Le chemin Peergos contient un segment interdit.');
    return '/' + segments.map((segment) => encodeURIComponent(segment)).join('/');
  }

  function extensionFrom(name) {
    const match = String(name).match(/\.([A-Za-z0-9]{1,8})$/);
    return match ? match[1].toLowerCase() : 'mp4';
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
    byId('process').disabled = !state.file;
    byId('progress-bar').style.width = '0%';
    byId('progress-text').textContent = 'Prêt';
    status('Source prête. Choisissez une opération puis lancez le traitement local.');
  }

  async function loadPeergosPath(path) {
    const safePath = relativeDrivePath(path);
    const ext = extensionFrom(safePath);
    if (!['mp4', 'mkv', 'avi', 'mov', 'webm'].includes(ext)) throw new Error('Ce type de fichier n’est pas pris en charge par Clip Studio.');
    return window.PeergosMediaResourceLock.run(async () => {
      clearSource();
      status('Lecture du fichier sélectionné dans Peergos…', 'loading');
      const response = await fetch(`${API_BASE}${safePath}`, { credentials: 'same-origin' });
      if (!response.ok) throw new Error(`Peergos n’a pas pu lire ce fichier (HTTP ${response.status}).`);
      const file = await readBoundedFile(response, safePath.split('/').pop(), MAX_INPUT_BYTES);
      showSource(file.name, file);
    });
  }

  async function pickFromPeergos() {
    try {
      const response = await fetch(`${API_BASE}/file-picker?extension=mp4,mkv,avi,mov,webm`, { credentials: 'same-origin', headers: { Accept: 'application/json' } });
      if (!response.ok) throw new Error(`Le sélecteur Peergos a répondu HTTP ${response.status}.`);
      const paths = await response.json();
      if (!Array.isArray(paths)) throw new Error('Réponse inattendue du sélecteur Peergos.');
      if (!paths.length) return;
      if (typeof paths[0] !== 'string') throw new Error('Chemin de fichier invalide.');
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
    if (state.busy) return;
    state.busy = true;
    byId('process').disabled = true;
    try {
      await window.PeergosMediaResourceLock.run(async () => {
        let ffmpeg = null;
        let inputName = '';
        let outputName = '';
        let inputBytes = null;
        let resultBytes = null;
        try {
          const operation = currentOperation();
          const outputExtension = expectedOutputExtension(operation);
          const startRaw = byId('start-time').value.trim();
          const start = startRaw ? Number(startRaw) : 0;
          const endRaw = byId('end-time').value.trim();
          const end = endRaw ? Number(endRaw) : null;
          if (!Number.isFinite(start) || start < 0) throw new Error('Le début doit être un nombre positif ou nul.');
          if (end !== null && (!Number.isFinite(end) || end <= start)) throw new Error('La fin doit être un nombre supérieur au début.');
          outputName = safeName(byId('output-name').value);
          if (extensionFrom(outputName) !== outputExtension) throw new Error(`Le nom de sortie doit se terminer par .${outputExtension}.`);
          if (!state.file || state.file.size > MAX_INPUT_BYTES) throw new Error(inputLimitMessage());
          ffmpeg = await ensureFFmpeg();
          const sourceExt = extensionFrom(state.name);
          inputName = `source.${sourceExt}`;
          if (outputName.toLowerCase() === inputName.toLowerCase()) throw new Error('Choisissez un nom différent de celui du fichier de travail.');
          inputBytes = new Uint8Array(await state.file.arrayBuffer());
          if (inputBytes.byteLength > MAX_INPUT_BYTES) throw new Error(inputLimitMessage());
          await ffmpeg.writeFile(inputName, inputBytes);
          inputBytes = null;
          state.outputLimitHit = false;
          const args = buildFFmpegArgs(operation, inputName, outputName, start, end);
          status('FFmpeg traite le média dans ce navigateur…', 'loading');
          byId('progress-bar').style.width = '0%';
          const exitCode = await executeWithDeadline(ffmpeg, args);
          if (exitCode !== 0) throw new Error(`FFmpeg a terminé avec le code ${exitCode}. Ce conteneur ou ce codec peut ne pas être inclus dans le moteur.`);
          if (state.outputLimitHit) throw new Error(`Le résultat dépasse le plafond de ${formatLimit(MAX_OUTPUT_BYTES)}. Réduisez la durée de l’extrait.`);
          resultBytes = await ffmpeg.readFile(outputName);
          if (resultBytes.byteLength > MAX_OUTPUT_BYTES) throw new Error(`Le résultat dépasse le plafond de ${formatLimit(MAX_OUTPUT_BYTES)} et n’a pas été exporté.`);
          await exportToPeergos(outputName, resultBytes);
          byId('progress-bar').style.width = '100%';
          byId('progress-text').textContent = 'Terminé';
          status('Export terminé. Enregistrez le fichier dans le dialogue Peergos.');
        } catch (error) {
          status(`Traitement impossible : ${error.message}`, 'error');
          byId('progress-text').textContent = 'Échec';
        } finally {
          inputBytes = null;
          resultBytes = null;
          if (ffmpeg) {
            // End the worker before the lock is released, including timeout paths.
            try { ffmpeg.terminate(); } catch (error) { /* The worker may already have stopped. */ }
            if (state.ffmpeg === ffmpeg) state.ffmpeg = null;
          }
          state.outputLimitHit = false;
        }
      });
    } catch (error) {
      status(`Traitement impossible : ${error.message}`, 'error');
      byId('progress-text').textContent = 'Échec';
    } finally {
      state.busy = false;
      byId('process').disabled = !state.file;
    }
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
        ? ' Web Locks coordonne upload et conversion entre apps et onglets de cette origine dans ce profil. Cette coordination ne plafonne pas le RSS du navigateur.'
        : ' Web Locks est indisponible : les opérations restent sérialisées dans cet onglet seulement; une tâche dans un autre onglet peut se chevaucher. Aucun plafond RSS navigateur n’est imposé.';
      limits.textContent = `Traitement mono-thread limité à ${formatLimit(MAX_INPUT_BYTES)} par source, ${formatLimit(MAX_OUTPUT_BYTES)} par résultat et ${CLIP_TIMEOUT_SECONDS} secondes. Les médias plus volumineux doivent être traités localement avec FFmpeg.${coordination}`;
    }
    const contextPath = new URLSearchParams(window.location.search).get('path');
    if (contextPath) loadPeergosPath(contextPath).catch((error) => status(`Ouverture impossible : ${error.message}`, 'error'));
  }

  document.addEventListener('DOMContentLoaded', start, { once: true });
})();
