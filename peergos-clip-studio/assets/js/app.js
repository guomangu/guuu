(() => {
  'use strict';

  const MAX_INPUT_BYTES = 200 * 1024 * 1024;
  const configuredApiBase = typeof window.PEERGOS_API_BASE === 'string' ? window.PEERGOS_API_BASE.trim() : '';
  const API_BASE = configuredApiBase.replace(/\/+$/, '') || '/peergos-api/v0';
  const byId = (id) => document.getElementById(id);
  const state = { file: null, name: '', bytes: null, ffmpeg: null, busy: false };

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
    const args = [];
    if (operation === 'cut-mp4' && start > 0) args.push('-ss', String(start));
    args.push('-i', inputName);
    if (operation === 'cut-mp4' && end !== null) args.push('-t', String(end - start));
    if (operation === 'audio-mp3') args.push('-vn', '-c:a', 'libmp3lame', '-b:a', '192k');
    else if (operation === 'audio-aac') args.push('-vn', '-c:a', 'aac', '-b:a', '192k', '-movflags', '+faststart');
    else if (operation === 'cut-mp4' || operation === 'remux-mp4') args.push('-c', 'copy', '-movflags', '+faststart');
    else throw new Error('Choisissez une opération de traitement valide.');
    args.push(outputName);
    return args;
  }

  function showSource(name, file) {
    state.file = file || null;
    state.name = name;
    state.bytes = null;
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
    status('Lecture du fichier sélectionné dans Peergos…', 'loading');
    const response = await fetch(`${API_BASE}${safePath}`, { credentials: 'same-origin' });
    if (!response.ok) throw new Error(`Peergos n’a pas pu lire ce fichier (HTTP ${response.status}).`);
    const blob = await response.blob();
    if (blob.size > MAX_INPUT_BYTES) throw new Error('Ce fichier dépasse la limite de 200 MiB de cette édition navigateur. Utilisez FFmpeg sur un poste local pour ce fichier.');
    const file = new File([blob], safePath.split('/').pop(), { type: blob.type || 'application/octet-stream' });
    showSource(file.name, file);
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
      status('Ce fichier dépasse la limite de 200 MiB de cette édition navigateur.', 'error');
      event.target.value = '';
      return;
    }
    showSource(file.name, file);
    event.target.value = '';
  }

  async function getBytes() {
    if (!state.file) throw new Error('Sélectionnez d’abord une vidéo.');
    if (!state.bytes) state.bytes = new Uint8Array(await state.file.arrayBuffer());
    return state.bytes;
  }

  function localAsset(name) {
    return new URL(`vendor/ffmpeg/${name}`, document.baseURI).href;
  }

  async function ensureFFmpeg() {
    if (state.ffmpeg) return state.ffmpeg;
    if (!window.FFmpegWASM || typeof window.FFmpegWASM.FFmpeg !== 'function') throw new Error('Le wrapper FFmpeg local ne s’est pas chargé. Vérifiez les fichiers vendor.');
    status('Chargement du moteur mono-thread local (~31 MiB)…', 'loading');
    const ffmpeg = new window.FFmpegWASM.FFmpeg();
    ffmpeg.on('log', ({ message }) => { if (/error|failed/i.test(message)) byId('progress-text').textContent = message.slice(0, 180); });
    ffmpeg.on('progress', ({ progress }) => {
      const percent = Math.max(0, Math.min(100, Math.round((Number(progress) || 0) * 100)));
      byId('progress-bar').style.width = `${percent}%`;
      byId('progress-text').textContent = `Traitement local · ${percent}%`;
    });
    await ffmpeg.load({ coreURL: localAsset('ffmpeg-core.js'), wasmURL: localAsset('ffmpeg-core.wasm') });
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
      body: new Blob([bytes], { type: contentType })
    });
    if (!response.ok) throw new Error(`Le dialogue de sauvegarde Peergos a répondu HTTP ${response.status}.`);
  }

  async function processMedia() {
    if (state.busy) return;
    state.busy = true;
    byId('process').disabled = true;
    let ffmpeg = null;
    let inputName = '';
    let outputName = '';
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
      ffmpeg = await ensureFFmpeg();
      const sourceExt = extensionFrom(state.name);
      inputName = `source.${sourceExt}`;
      if (outputName.toLowerCase() === inputName.toLowerCase()) throw new Error('Choisissez un nom différent de celui du fichier de travail.');
      await ffmpeg.writeFile(inputName, await getBytes());
      state.bytes = null;
      const args = buildFFmpegArgs(operation, inputName, outputName, start, end);
      status('FFmpeg traite le média dans ce navigateur…', 'loading');
      byId('progress-bar').style.width = '0%';
      const exitCode = await ffmpeg.exec(args);
      if (exitCode !== 0) throw new Error(`FFmpeg a terminé avec le code ${exitCode}. Ce conteneur ou ce codec peut ne pas être inclus dans le moteur.`);
      const result = await ffmpeg.readFile(outputName);
      await exportToPeergos(outputName, result);
      byId('progress-bar').style.width = '100%';
      byId('progress-text').textContent = 'Terminé';
      status('Export terminé. Enregistrez le fichier dans le dialogue Peergos.');
    } catch (error) {
      status(`Traitement impossible : ${error.message}`, 'error');
      byId('progress-text').textContent = 'Échec';
    } finally {
      if (ffmpeg && inputName) await ffmpeg.deleteFile(inputName).catch(() => {});
      if (ffmpeg && outputName) await ffmpeg.deleteFile(outputName).catch(() => {});
      state.bytes = null;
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
    const contextPath = new URLSearchParams(window.location.search).get('path');
    if (contextPath) loadPeergosPath(contextPath).catch((error) => status(`Ouverture impossible : ${error.message}`, 'error'));
  }

  document.addEventListener('DOMContentLoaded', start, { once: true });
})();
