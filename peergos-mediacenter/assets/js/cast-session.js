/* Private, one-shot WebRTC casting. Signaling is exchanged by the user. */
(function (root) {
  'use strict';
  const VERSION = 1;
  const MAX_SDP = 128 * 1024;
  const MAX_SIGNAL = MAX_SDP + 256;
  const ICE_TIMEOUT = 15000;
  const CONNECTION_TIMEOUT = 30000;
  const CONFIRM_TIMEOUT = 120000;
  const CHANNEL = 'guuu-confirm-v1';
  const fingerprintPattern = /^[a-f0-9]{64}$/;

  function error(message) { return new Error(message); }
  function description(value, type) {
    if (!value || typeof value !== 'object' || value.type !== type ||
        typeof value.sdp !== 'string' || value.sdp.length > MAX_SDP ||
        !/^v=0\r?\n/.test(value.sdp) || /[\0]/.test(value.sdp)) {
      throw error('Description de session invalide.');
    }
    // Only host candidates are permitted. Relay and reflexive candidates can
    // disclose addresses or route media through external infrastructure.
    for (const line of value.sdp.split(/\r?\n/)) {
      if (/^a=candidate:/i.test(line) && !/\styp host(?:\s|$)/i.test(line)) {
        throw error('Seules les connexions locales sont autorisées.');
      }
    }
    return { type, sdp: value.sdp };
  }
  function parseSignal(text, type) {
    if (typeof text !== 'string' || text.length > MAX_SIGNAL) throw error('Signal invalide.');
    let value;
    try { value = JSON.parse(text); } catch (_) { throw error('Signal invalide.'); }
    if (!value || value.version !== VERSION ||
        Object.keys(value).some(key => !['version', 'type', 'sdp'].includes(key))) {
      throw error('Signal invalide.');
    }
    return description(value, type);
  }
  function serialize(desc) {
    return JSON.stringify({ version: VERSION, type: desc.type, sdp: desc.sdp });
  }
  async function fingerprint(offer, answer) {
    if (!root.crypto || !root.crypto.subtle || !root.TextEncoder) {
      throw error('Le contexte sécurisé est requis pour le cast.');
    }
    const transcript = JSON.stringify({ version: VERSION, offer, answer });
    const digest = await root.crypto.subtle.digest('SHA-256', new root.TextEncoder().encode(transcript));
    return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
  }
  function stopTrack(track) {
    try { if (track && typeof track.stop === 'function') track.stop(); } catch (_) { /* already stopped */ }
  }

  class Session {
    constructor(options = {}) {
      this.onState = typeof options.onState === 'function' ? options.onState : () => {};
      this.state = 'idle';
      this.closed = false;
      this.pc = null;
      this.channel = null;
      this.fingerprint = null;
      this.localConfirmed = false;
      this.remoteConfirmed = false;
      this.waiters = new Set();
      this.tracks = new Set();
    }
    emit(state) {
      if (this.state === state) return;
      this.state = state;
      try { this.onState(state); } catch (_) { /* observers do not control transport */ }
    }
    notify() { for (const wake of Array.from(this.waiters)) wake(); }
    assertOpen() { if (this.closed) throw error('Session de cast arrêtée.'); }
    waitFor(predicate, timeout, message) {
      this.assertOpen();
      if (predicate()) return Promise.resolve();
      return new Promise((resolve, reject) => {
        let timer;
        const finish = (err) => {
          clearTimeout(timer);
          this.waiters.delete(wake);
          if (err) reject(err); else resolve();
        };
        const wake = () => {
          if (this.closed) finish(error('Session de cast arrêtée.'));
          else if (predicate()) finish();
        };
        timer = setTimeout(() => finish(error(message)), timeout);
        this.waiters.add(wake);
        wake();
      });
    }
    async operation(fn) {
      this.assertOpen();
      let timer;
      let cancelledCleanup = () => {};
      try {
        const timeout = new Promise((_, reject) => {
          timer = setTimeout(() => reject(error('Délai de cast dépassé.')), CONNECTION_TIMEOUT);
        });
        // Closing the peer interrupts browser operations; waiters also wake on stop.
        const cancelled = new Promise((_, reject) => {
          const wake = () => {
            if (this.closed) { this.waiters.delete(wake); reject(error('Session de cast arrêtée.')); }
          };
          cancelledCleanup = () => this.waiters.delete(wake);
          this.waiters.add(wake);
        });
        const result = await Promise.race([Promise.resolve().then(fn), timeout, cancelled]);
        this.assertOpen();
        return result;
      } finally {
        clearTimeout(timer);
        cancelledCleanup();
      }
    }
    makePeer() {
      this.assertOpen();
      if (this.pc) throw error('Une session est déjà active.');
      if (!root.RTCPeerConnection) throw error('WebRTC est indisponible.');
      const pc = this.pc = new root.RTCPeerConnection({ iceServers: [] });
      pc.onicegatheringstatechange = () => this.notify();
      pc.onconnectionstatechange = () => {
        if (pc.connectionState === 'failed' || pc.connectionState === 'closed' ||
            pc.connectionState === 'disconnected') this.abort();
        else this.notify();
      };
      return pc;
    }
    bindChannel(channel) {
      if (this.channel || channel.label !== CHANNEL || channel.ordered === false) {
        try { channel.close(); } catch (_) {}
        this.abort();
        return;
      }
      this.channel = channel;
      channel.onopen = () => this.notify();
      channel.onclose = () => { if (!this.closed) this.abort(); };
      channel.onerror = () => { if (!this.closed) this.abort(); };
      channel.onmessage = event => {
        if (this.closed) return;
        try {
          if (typeof event.data !== 'string' || event.data.length > 200) throw error('Confirmation invalide.');
          const msg = JSON.parse(event.data);
          if (!msg || Object.keys(msg).length !== 3 || msg.version !== VERSION ||
              msg.type !== 'confirmed' || !this.fingerprint ||
              msg.fingerprint !== this.fingerprint || this.remoteConfirmed) {
            throw error('Confirmation invalide.');
          }
          this.remoteConfirmed = true;
          this.notify();
          this.maybePublish();
        } catch (_) { this.abort(); }
      };
    }
    maybePublish() {}
    async localDescription(type) {
      await this.waitFor(() => this.pc.iceGatheringState === 'complete', ICE_TIMEOUT, 'Collecte ICE trop longue.');
      return description(this.pc.localDescription, type);
    }
    async confirmLocal(value) {
      if (!fingerprintPattern.test(value || '') || value !== this.fingerprint || this.localConfirmed) {
        throw error('Empreinte de confirmation invalide.');
      }
      await this.waitFor(() => this.channel && this.channel.readyState === 'open',
        CONNECTION_TIMEOUT, 'Connexion de cast indisponible.');
      this.assertOpen();
      this.localConfirmed = true;
      this.channel.send(JSON.stringify({ version: VERSION, type: 'confirmed', fingerprint: value }));
      await this.waitFor(() => this.remoteConfirmed, CONFIRM_TIMEOUT, 'Confirmation distante expirée.');
      this.assertOpen();
    }
    cleanup() {
      if (this.closed) return;
      this.closed = true;
      this.notify();
      if (this.channel) {
        this.channel.onopen = this.channel.onclose = this.channel.onerror = this.channel.onmessage = null;
        try { this.channel.close(); } catch (_) {}
      }
      if (this.pc) {
        this.pc.onconnectionstatechange = this.pc.onicegatheringstatechange =
          this.pc.ondatachannel = this.pc.ontrack = null;
        try { this.pc.close(); } catch (_) {}
      }
      for (const track of this.tracks) stopTrack(track);
      this.tracks.clear();
      this.channel = null;
      this.pc = null;
    }
    abort() {
      if (this.closed) return;
      this.cleanup();
      this.emit('error');
    }
    stop() {
      if (this.closed) return;
      this.cleanup();
      this.emit('stopped');
    }
    async run(fn) {
      try { return await fn(); }
      catch (_) {
        this.abort();
        // Browser errors may contain SDP, addresses or other sensitive data.
        throw error('La session de cast a échoué ou a été arrêtée.');
      }
    }
  }

  class Source extends Session {
    async createOffer() {
      return this.run(async () => {
        const pc = this.makePeer();
        this.emit('gathering');
        this.senders = ['video', 'audio'].map(kind => ({
          kind, sender: pc.addTransceiver(kind, { direction: 'sendonly' }).sender
        }));
        this.bindChannel(pc.createDataChannel(CHANNEL, { ordered: true }));
        const offer = await this.operation(() => pc.createOffer());
        await this.operation(() => pc.setLocalDescription(offer));
        this.offer = await this.localDescription('offer');
        this.emit('awaiting-answer');
        return serialize(this.offer);
      });
    }
    async acceptAnswer(text) {
      return this.run(async () => {
        if (this.state !== 'awaiting-answer' || !this.offer) throw error('État invalide.');
        const answer = parseSignal(text, 'answer');
        this.fingerprint = await this.operation(() => fingerprint(this.offer, answer));
        await this.operation(() => this.pc.setRemoteDescription(answer));
        this.emit('awaiting-confirmation');
        return this.fingerprint;
      });
    }
    async start(mediaElement, value) {
      return this.run(async () => {
        if (this.state !== 'awaiting-confirmation') throw error('État invalide.');
        this.emit('connecting');
        await this.confirmLocal(value);
        const capture = mediaElement && (mediaElement.captureStream ||
          mediaElement.mozCaptureStream || mediaElement.webkitCaptureStream);
        if (typeof capture !== 'function') throw error('Capture indisponible.');
        const stream = capture.call(mediaElement);
        for (const track of stream.getTracks()) this.tracks.add(track);
        if (!this.tracks.size) throw error('Aucune piste disponible.');
        await Promise.all(this.senders.map(({ kind, sender }) =>
          this.operation(() => sender.replaceTrack(Array.from(this.tracks).find(t => t.kind === kind) || null))));
        this.emit('streaming');
      });
    }
  }

  class Receiver extends Session {
    constructor(options = {}) {
      super(options);
      this.onStream = typeof options.onStream === 'function' ? options.onStream : () => {};
      this.stream = null;
      this.published = false;
    }
    async acceptOffer(text) {
      return this.run(async () => {
        const offer = parseSignal(text, 'offer');
        const pc = this.makePeer();
        this.emit('gathering');
        this.stream = new root.MediaStream();
        pc.ondatachannel = event => this.bindChannel(event.channel);
        pc.ontrack = event => {
          if (this.closed) { stopTrack(event.track); return; }
          this.tracks.add(event.track);
          this.stream.addTrack(event.track);
          this.maybePublish();
        };
        await this.operation(() => pc.setRemoteDescription(offer));
        const answer = await this.operation(() => pc.createAnswer());
        await this.operation(() => pc.setLocalDescription(answer));
        const local = await this.localDescription('answer');
        this.fingerprint = await this.operation(() => fingerprint(offer, local));
        this.emit('awaiting-confirmation');
        return { answer: serialize(local), fingerprint: this.fingerprint };
      });
    }
    async confirm(value) {
      return this.run(async () => {
        if (this.state !== 'awaiting-confirmation') throw error('État invalide.');
        this.emit('connecting');
        await this.confirmLocal(value);
        this.maybePublish();
      });
    }
    maybePublish() {
      if (!this.closed && this.localConfirmed && this.remoteConfirmed &&
          this.stream && this.tracks.size && !this.published) {
        this.published = true;
        this.emit('streaming');
        try { this.onStream(this.stream); } catch (_) { /* observer */ }
      }
    }
  }

  root.GuuuCast = Object.freeze({ Source, Receiver });
})(typeof window !== 'undefined' ? window : globalThis);
