(() => {
  'use strict';
  const $ = (selector) => document.querySelector(selector);
  const configuredApiBase = typeof window.PEERGOS_API_BASE === 'string' ? window.PEERGOS_API_BASE.trim() : '';
  const API_BASE = configuredApiBase.replace(/\/+$/, '') || '/peergos-api/v0';
  const ResourceBudget = window.PdfStudioResourceBudget;
  let deviceMemoryHint;
  try { deviceMemoryHint = typeof navigator === 'object' ? navigator.deviceMemory : undefined; } catch (_) { deviceMemoryHint = undefined; }
  const resourceBudget = ResourceBudget ? ResourceBudget.getBudget(deviceMemoryHint) : null;
  const state = { files: [], activeIndex: -1, busy: false };
  const status = (message, kind = 'info') => {
    const node = $('#status'); node.textContent = message; node.dataset.kind = kind;
  };
  function updateControls() {
    const main = $('#main');
    if (!main) return;
    main.dataset.busy = String(state.busy);
    main.setAttribute('aria-busy', String(state.busy));
    $('#signature').setAttribute('aria-disabled', String(state.busy));
    main.querySelectorAll('button, input, select').forEach((control) => { control.disabled = state.busy; });
    $('#add-pdf').disabled = state.busy;
    $('#merge').disabled = state.busy || state.files.length < 2;
    const hasActive = Boolean(activeFile());
    $('#save-active').disabled = state.busy || !hasActive;
    ['extract','delete-page','rotate-page','apply-signature','apply-text-signature'].forEach((id) => {
      $('#' + id).disabled = state.busy || !hasActive;
    });
    $('#pdf-list').querySelectorAll('button').forEach((button) => { button.disabled = state.busy; });
  }
  async function runHeavyOperation(action, fallbackMessage, onError) {
    if (state.busy) return;
    state.busy = true;
    try {
      updateControls();
      status('Traitement PDF en cours…');
      await action();
    } catch (error) {
      if (typeof onError === 'function') {
        try { onError(error); } catch (_) { /* Preserve the operation error and always release the lock. */ }
      }
      status(error && error.message ? error.message : fallbackMessage, 'error');
    } finally {
      state.busy = false;
      updateControls();
    }
  }
  const apiError = (response) => new Error(`Peergos a répondu HTTP ${response.status}.`);
  const safePickerPath = (value) => {
    if (typeof value !== 'string' || value.length > 2048 || !value.startsWith('/') || value.startsWith('//') || value.includes('\\') || /[\u0000-\u001f\u007f]/.test(value)) throw new Error('Chemin renvoyé par le sélecteur invalide ou trop long.');
    const segments = value.split('/').slice(1);
    if (!segments.length || segments.some((segment) => !segment || segment === '.' || segment === '..' || segment.startsWith('.'))) throw new Error('Le chemin choisi ne peut pas être utilisé en sécurité.');
    if (!/\.pdf$/i.test(segments[segments.length - 1])) throw new Error('Le sélecteur n’a pas renvoyé un fichier PDF.');
    return segments.map(encodeURIComponent).join('/');
  };
  async function pickPdf() {
    const response = await fetch(`${API_BASE}/file-picker/?extension=pdf`, { method: 'GET', headers: { Accept: 'application/json' } });
    if (!response.ok) throw apiError(response);
    if (!ResourceBudget || typeof ResourceBudget.readPickerJson !== 'function') throw new Error('La lecture bornée du sélecteur Peergos est indisponible.');
    const selected = await ResourceBudget.readPickerJson(response);
    if (!Array.isArray(selected)) throw new Error('Réponse inattendue du sélecteur Peergos.');
    if (selected.length > 1) throw new Error('Le sélecteur doit renvoyer un seul fichier PDF. Choisissez un document à la fois.');
    if (selected.length === 0) return null;
    if (typeof selected[0] !== 'string') throw new Error('Chemin renvoyé par le sélecteur invalide.');
    safePickerPath(selected[0]);
    return selected[0];
  }
  async function readPdf(path) {
    const safePath = safePickerPath(path);
    if (!ResourceBudget || !resourceBudget) throw new Error('Les limites de traitement PDF ne sont pas disponibles.');
    const currentBytes = state.files.reduce((total, file) => total + file.bytes.byteLength, 0);
    const aggregateRemaining = resourceBudget.aggregateBytes - currentBytes;
    if (aggregateRemaining <= 0) throw new RangeError(`La limite cumulée de ${resourceBudget.aggregateMiB} Mio pour les PDF chargés est atteinte.`);
    const maxBytes = Math.min(200 * 1024 * 1024, resourceBudget.perFileBytes, aggregateRemaining);
    const response = await fetch(`${API_BASE}/${safePath}`, { method: 'GET' });
    if (!response.ok) throw apiError(response);
    const bytes = await ResourceBudget.readResponseLimited(response, maxBytes);
    ResourceBudget.assertCanAdmitFileTotal(currentBytes, bytes.byteLength, resourceBudget);
    if (!bytes.length) throw new Error('Le PDF reçu est vide.');
    return bytes;
  }
  function safeName() {
    let name = $('#output-name').value.trim().replace(/[^\p{L}\p{N} ._()-]/gu, '-').replace(/\s+/g, ' ');
    if (!name) name = 'document-modifie.pdf';
    if (!name.toLowerCase().endsWith('.pdf')) name += '.pdf';
    return name.slice(0, 120);
  }
  async function exportPdf(bytes, filename = safeName()) {
    const response = await fetch(`${API_BASE}/save/${encodeURIComponent(filename)}`, {
      method: 'PUT', headers: { 'Content-Type': 'application/pdf' }, body: bytes
    });
    if (!response.ok) throw apiError(response);
    status(`Export demandé dans Peergos : ${filename}`, 'success');
  }
  function activeFile() { return state.files[state.activeIndex] || null; }
  function renderResourceBudget() {
    if (!resourceBudget) {
      $('#resource-budget-profile').textContent = 'Profil prudent — les limites de traitement ne sont pas disponibles.';
      $('#resource-budget-file').textContent = 'non disponible';
      $('#resource-budget-total').textContent = 'non disponible';
      return;
    }
    const labels = { unknown: 'prudent, mémoire inconnue', 'very-low': 'prudent, très faible', low: 'bas', moderate: 'modéré', high: 'élevé' };
    const hint = resourceBudget.deviceMemoryGiB === null
      ? 'Indice mémoire de l’appareil indisponible.'
      : `Indice mémoire approximatif du navigateur : ${resourceBudget.deviceMemoryGiB} Gio.`;
    $('#resource-budget-profile').textContent = `Profil ${labels[resourceBudget.profile] || 'prudent'} — ${hint}`;
    $('#resource-budget-file').textContent = `${resourceBudget.perFileMiB} Mio`;
    $('#resource-budget-total').textContent = `${resourceBudget.aggregateMiB} Mio`;
  }
  function renderFiles() {
    const list = $('#pdf-list'); list.replaceChildren();
    if (!state.files.length) { const empty = document.createElement('li'); empty.className = 'empty'; empty.textContent = 'Aucun document sélectionné.'; list.append(empty); }
    state.files.forEach((file, index) => {
      const row = document.createElement('li'); row.classList.toggle('selected', index === state.activeIndex);
      const select = document.createElement('button'); select.className = 'file-select'; select.type = 'button'; select.textContent = file.name; select.title = 'Définir comme PDF actif'; select.addEventListener('click', () => { if (state.busy) return; state.activeIndex = index; updateActive(); renderFiles(); });
      const meta = document.createElement('span'); meta.className = 'file-meta'; meta.textContent = `${file.pageCount} page${file.pageCount > 1 ? 's' : ''}`;
      const remove = document.createElement('button'); remove.className = 'button remove-file'; remove.type = 'button'; remove.textContent = 'Retirer'; remove.setAttribute('aria-label', `Retirer ${file.name}`); remove.addEventListener('click', () => { if (state.busy) return; state.files.splice(index, 1); if (state.activeIndex >= state.files.length) state.activeIndex = state.files.length - 1; updateActive(); renderFiles(); });
      row.append(select, meta, remove); list.append(row);
    });
    updateControls();
  }
  function updateActive() {
    const file = activeFile();
    $('#active-name').textContent = file ? `${file.name} — ${file.pageCount} page${file.pageCount > 1 ? 's' : ''}` : 'Chargez un document pour activer les outils.';
    const count = file ? file.pageCount : 1;
    $('#from-page').max = String(count); $('#to-page').max = String(count); $('#signature-page').max = String(count);
    updateControls();
  }
  async function addPdf(contextPath = null) {
    await runHeavyOperation(async () => {
      if (!resourceBudget) throw new Error('Les limites de traitement PDF ne sont pas disponibles.');
      const loaded = state.files.reduce((total, file) => total + file.bytes.byteLength, 0);
      if (resourceBudget.aggregateBytes <= loaded) throw new RangeError(`La limite cumulée de ${resourceBudget.aggregateMiB} Mio pour les PDF chargés est atteinte.`);
      if (!contextPath) status('Ouvrez le sélecteur Peergos et choisissez un PDF…');
      const path = contextPath || await pickPdf();
      if (!path) { status('Sélection annulée.'); return; }
      const bytes = await readPdf(path);
      ResourceBudget.assertCanAdmitFileTotal(loaded, bytes.byteLength, resourceBudget);
      const PDFDocument = window.PDFLib && window.PDFLib.PDFDocument;
      if (!PDFDocument) throw new Error('La bibliothèque PDF locale n’a pas pu être chargée.');
      const pdf = await PDFDocument.load(bytes);
      let name = path.split('/').pop();
      try { name = decodeURIComponent(name); } catch (_) { /* Keep the original display name if it is not URI-encoded. */ }
      state.files.push({ name, path, bytes, pageCount: pdf.getPageCount() });
      state.activeIndex = state.files.length - 1;
      renderFiles(); updateActive(); status(`${name} prêt pour le traitement.`, 'success');
    }, 'Impossible de lire ce PDF.');
  }
  async function mergePdfs() {
    if (state.files.length < 2) { status('Ajoutez au moins deux PDFs pour les fusionner.', 'error'); return; }
    await runHeavyOperation(async () => {
      const out = await window.PDFLib.PDFDocument.create();
      for (const file of state.files) {
        const source = await window.PDFLib.PDFDocument.load(file.bytes);
        const pages = await out.copyPages(source, source.getPageIndices());
        pages.forEach((page) => out.addPage(page));
      }
      await exportPdf(await out.save());
    }, 'La fusion a échoué.');
  }
  async function editActive(operation) {
    await runHeavyOperation(async () => {
      const active = activeFile();
      if (!active) return;
      const pdf = await window.PDFLib.PDFDocument.load(active.bytes);
      const count = pdf.getPageCount();
      const first = Number($('#from-page').value);
      const last = Number($('#to-page').value);
      if (operation === 'extract') {
        if (!Number.isInteger(first) || !Number.isInteger(last) || first < 1 || last < first || last > count) throw new Error(`Indiquez une plage comprise entre 1 et ${count}.`);
        const out = await window.PDFLib.PDFDocument.create();
        const pages = await out.copyPages(pdf, Array.from({ length: last - first + 1 }, (_, index) => first - 1 + index));
        pages.forEach((page) => out.addPage(page));
        await exportPdf(await out.save(), safeName().replace(/\.pdf$/i, '-pages.pdf'));
        return;
      }
      if (operation === 'delete') {
        if (!Number.isInteger(first) || first < 1 || first > count) throw new Error(`Indiquez une page comprise entre 1 et ${count}.`);
        if (count === 1) throw new Error('Impossible de supprimer la dernière page du document.');
        pdf.removePage(first - 1);
      }
      if (operation === 'rotate') {
        if (!Number.isInteger(first) || first < 1 || first > count) throw new Error(`Indiquez une page comprise entre 1 et ${count}.`);
        const page = pdf.getPage(first - 1);
        const angle = Number($('#rotation-angle').value);
        if (![90, 180].includes(angle)) throw new Error('Choisissez une rotation de 90° ou 180°.');
        page.setRotation(window.PDFLib.degrees((page.getRotation().angle + angle) % 360));
      }
      if (operation === 'sign') {
        const pageNumber = Number($('#signature-page').value);
        if (!Number.isInteger(pageNumber) || pageNumber < 1 || pageNumber > count) throw new Error(`Indiquez une page comprise entre 1 et ${count}.`);
        const canvas = $('#signature');
        if (!canvas.dataset.drawn) throw new Error('Dessinez d’abord la signature dans la zone.');
        const png = await pdf.embedPng(canvas.toDataURL('image/png'));
        const page = pdf.getPage(pageNumber - 1);
        const size = page.getSize();
        const width = Math.min(180, size.width * 0.3);
        page.drawImage(png, { x: Math.max(24, size.width - width - 36), y: 30, width, height: width * png.height / png.width });
      }
      if (operation === 'sign-text') {
        const pageNumber = Number($('#signature-page').value);
        const text = $('#signature-text').value.trim();
        if (!text) {
          const message = 'Saisissez le texte de la signature.';
          showSignatureTextError(message); status(message, 'error'); return;
        }
        if (text.length > 120) {
          const message = 'La signature ne peut pas dépasser 120 caractères.';
          showSignatureTextError(message); status(message, 'error'); return;
        }
        const pageInput = $('#signature-page');
        if (!Number.isInteger(pageNumber) || pageNumber < 1 || pageNumber > count) {
          const message = `Indiquez une page comprise entre 1 et ${count}.`;
          pageInput.setAttribute('aria-invalid', 'true'); pageInput.focus(); status(message, 'error'); return;
        }
        pageInput.removeAttribute('aria-invalid');
        clearSignatureTextError();
        await insertTextSignature(pdf, pageNumber, text);
      }
      active.bytes = await pdf.save(); active.pageCount = pdf.getPageCount();
      renderFiles(); updateActive(); await exportPdf(active.bytes);
    }, 'Le traitement du document a échoué.', (error) => {
      if (error.signatureText === true) showSignatureTextError(error.message);
    });
  }
  async function insertTextSignature(pdf, pageNumber, text) {
    const PDFLib = window.PDFLib;
    if (!PDFLib || !PDFLib.StandardFonts || !PDFLib.StandardFonts.Helvetica) throw new Error('La police PDF locale est indisponible.');
    const font = await pdf.embedFont(PDFLib.StandardFonts.Helvetica);
    const page = pdf.getPage(pageNumber - 1);
    const pageSize = page.getSize();
    const margin = 30;
    const availableWidth = pageSize.width - margin * 2;
    if (availableWidth <= 0 || pageSize.height < 48) throw new Error('Cette page est trop petite pour recevoir une signature.');

    let fontSize = 14;
    let textWidth;
    try {
      textWidth = font.widthOfTextAtSize(text, fontSize);
      while (textWidth > availableWidth && fontSize > 8) {
        fontSize -= 1;
        textWidth = font.widthOfTextAtSize(text, fontSize);
      }
    } catch (_) {
      throw Object.assign(new Error('Cette police accepte les caractères latins usuels, mais pas certains symboles saisis.'), { signatureText: true });
    }
    if (textWidth > availableWidth) throw Object.assign(new Error('La signature est trop longue pour cette page.'), { signatureText: true });
    const x = Math.max(margin, pageSize.width - textWidth - margin);
    const y = Math.max(12, Math.min(30, pageSize.height - fontSize - 12));
    page.drawText(text, { x, y, size: fontSize, font, color: PDFLib.rgb(0.09, 0.13, 0.24) });
  }
  function showSignatureTextError(message) {
    const input = $('#signature-text');
    const error = $('#signature-text-error');
    input.setAttribute('aria-invalid', 'true');
    error.textContent = message;
    error.hidden = false;
    input.focus();
  }
  function clearSignatureTextError() {
    const input = $('#signature-text');
    input.removeAttribute('aria-invalid');
    const error = $('#signature-text-error');
    error.textContent = '';
    error.hidden = true;
  }
  function setupSignature() {
    const canvas = $('#signature'); const context = canvas.getContext('2d');
    context.strokeStyle = '#16213b'; context.lineWidth = 3; context.lineCap = 'round'; context.lineJoin = 'round';
    let drawing = false;
    const point = (event) => { const rect = canvas.getBoundingClientRect(); return { x: (event.clientX - rect.left) * canvas.width / rect.width, y: (event.clientY - rect.top) * canvas.height / rect.height }; };
    canvas.addEventListener('pointerdown', (event) => { if (state.busy) return; drawing = true; canvas.setPointerCapture(event.pointerId); const p = point(event); context.beginPath(); context.moveTo(p.x,p.y); });
    canvas.addEventListener('pointermove', (event) => { if (!drawing || state.busy) return; const p = point(event); context.lineTo(p.x,p.y); context.stroke(); canvas.dataset.drawn = 'true'; });
    canvas.addEventListener('pointerup', () => { drawing = false; }); canvas.addEventListener('pointercancel', () => { drawing = false; });
    $('#clear-signature').addEventListener('click', () => { if (state.busy) return; context.clearRect(0,0,canvas.width,canvas.height); delete canvas.dataset.drawn; });
  }
  function init() {
    $('#add-pdf').addEventListener('click', () => addPdf());
    $('#merge').addEventListener('click', mergePdfs);
    $('#save-active').addEventListener('click', () => runHeavyOperation(async () => { const file=activeFile(); if (file) await exportPdf(file.bytes); }, 'L’export a échoué.'));
    $('#extract').addEventListener('click', () => editActive('extract'));
    $('#delete-page').addEventListener('click', () => editActive('delete'));
    $('#rotate-page').addEventListener('click', () => editActive('rotate'));
    $('#apply-signature').addEventListener('click', () => editActive('sign'));
    $('#apply-text-signature').addEventListener('click', () => editActive('sign-text'));
    $('#signature-text').addEventListener('input', clearSignatureTextError);
    $('#signature-page').addEventListener('input', (event) => event.target.removeAttribute('aria-invalid'));
    setupSignature(); renderResourceBudget(); renderFiles(); updateActive();
    const contextPath = window.location && window.location.search ? new URLSearchParams(window.location.search).get('path') : null;
    if (contextPath) addPdf(contextPath);
  }
  document.addEventListener('DOMContentLoaded', init, { once: true });
})();
