(() => {
  'use strict';

  const $ = (selector) => document.querySelector(selector);
  const status = (message) => { $('#receiver-status').textContent = message; };
  let receiver = null;
  let generation = 0;
  let fingerprint = '';
  let confirmed = false;

  const supported = () => Boolean(
    window.isSecureContext && window.crypto?.subtle &&
    typeof window.RTCPeerConnection === 'function' &&
    typeof window.GuuuCast?.Receiver === 'function'
  );

  function updateButtons() {
    $('#receiver-accept').disabled = !supported() || Boolean(receiver) ||
      !$('#receiver-consent').checked || !$('#receiver-offer').value.trim();
    $('#receiver-confirm').disabled = !receiver || !fingerprint || confirmed || !$('#receiver-verified').checked;
    $('#receiver-stop').disabled = !receiver;
  }

  function reset(message = '') {
    ++generation;
    const current = receiver;
    receiver = null;
    fingerprint = '';
    confirmed = false;
    if (current) {
      try { current.stop(); } catch { /* The connection may already be closed. */ }
    }
    const video = $('#receiver-video');
    video.pause();
    video.srcObject = null;
    $('#receiver-view').hidden = true;
    $('#receiver-confirmation').hidden = true;
    $('#receiver-offer').value = '';
    $('#receiver-offer').readOnly = false;
    $('#receiver-answer').value = '';
    $('#receiver-fingerprint').textContent = '';
    $('#receiver-consent').checked = false;
    $('#receiver-consent').disabled = false;
    $('#receiver-verified').checked = false;
    updateButtons();
    status(message || (supported()
      ? 'Collez une offre pour préparer la réception.'
      : 'Une connexion HTTPS et un navigateur compatible WebRTC sont nécessaires.'));
  }

  $('#receiver-offer').addEventListener('input', updateButtons);
  $('#receiver-consent').addEventListener('change', updateButtons);
  $('#receiver-verified').addEventListener('change', updateButtons);

  $('#receiver-accept').addEventListener('click', async () => {
    if (!supported() || receiver || !$('#receiver-consent').checked || !$('#receiver-offer').value.trim()) return;
    const currentGeneration = ++generation;
    $('#receiver-offer').readOnly = true;
    $('#receiver-accept').disabled = true;
    $('#receiver-consent').disabled = true;
    try {
      receiver = new window.GuuuCast.Receiver({
        onState: (state) => {
          if (currentGeneration !== generation) return;
          if (state === 'error') reset('La connexion a échoué. Vérifiez le réseau et demandez une nouvelle offre.');
          else if (state === 'stopped') reset('La connexion a été arrêtée.');
          else if (state === 'gathering') status('Préparation de la réponse…');
          else if (state === 'connecting') status('Connexion au Media Center…');
          else if (state === 'awaiting-confirmation') status('Comparez les empreintes avant de confirmer la réception.');
        },
        onStream: (stream) => {
          if (currentGeneration !== generation || !confirmed) return;
          const video = $('#receiver-video');
          video.srcObject = stream;
          $('#receiver-view').hidden = false;
          status('Flux reçu. Utilisez les commandes du lecteur si la lecture ne démarre pas.');
          try {
            const playing = video.play();
            if (playing && typeof playing.catch === 'function') playing.catch(() => {
              if (currentGeneration === generation) status('Appuyez sur Lecture dans le lecteur pour démarrer.');
            });
          } catch { status('Appuyez sur Lecture dans le lecteur pour démarrer.'); }
        }
      });
      $('#receiver-stop').disabled = false;
      status('Préparation de la réponse…');
      const result = await receiver.acceptOffer($('#receiver-offer').value.trim());
      if (currentGeneration !== generation) return;
      if (!result || typeof result.answer !== 'string' || !/^[0-9a-f]{64}$/.test(result.fingerprint)) {
        throw new Error('Invalid response');
      }
      fingerprint = result.fingerprint;
      $('#receiver-answer').value = result.answer;
      $('#receiver-fingerprint').textContent = fingerprint;
      $('#receiver-confirmation').hidden = false;
      updateButtons();
      status('Transmettez la réponse, puis comparez les empreintes sur les deux appareils.');
    } catch {
      if (currentGeneration === generation) reset('Offre invalide ou connexion impossible. Demandez une nouvelle offre.');
    }
  });

  $('#receiver-copy').addEventListener('click', async () => {
    const field = $('#receiver-answer');
    if (!field.value) return;
    try {
      if (!window.navigator?.clipboard?.writeText) throw new Error('Clipboard unavailable');
      await window.navigator.clipboard.writeText(field.value);
      status('Réponse copiée.');
    } catch {
      field.focus();
      field.select();
      status('Copie automatique indisponible. Le texte est sélectionné pour une copie manuelle.');
    }
  });

  $('#receiver-confirm').addEventListener('click', async () => {
    if (!receiver || !fingerprint || confirmed || !$('#receiver-verified').checked) return;
    const currentGeneration = generation;
    confirmed = true;
    updateButtons();
    status('Réception confirmée. En attente de la source…');
    try {
      await receiver.confirm(fingerprint);
    } catch {
      if (currentGeneration === generation) reset('Confirmation impossible. Créez un nouvel appairage.');
    }
  });
  $('#receiver-stop').addEventListener('click', () => reset('Connexion arrêtée et informations d’appairage effacées.'));
  window.addEventListener('pagehide', () => reset());
  reset();
})();
