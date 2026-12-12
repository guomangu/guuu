(() => {
  'use strict';

  class ComicReaderProgressStore {
    constructor(options = {}) {
      if (typeof options.url !== 'string' || !options.url) throw new TypeError('Progress store requires a URL.');
      if (typeof options.fetcher !== 'function') throw new TypeError('Progress store requires a fetcher.');
      this.url = options.url;
      this.fetcher = options.fetcher;
      this.saveQueue = Promise.resolve();
    }

    async load() {
      let response;
      try {
        response = await this.fetcher(this.url, { credentials: 'same-origin', headers: { Accept: 'application/json' } });
      } catch (error) {
        throw new Error('Impossible de lire la progression privée.');
      }
      if (response.status === 404) return { items: {} };
      if (!response.ok) throw new Error(`Lecture de progression refusée (HTTP ${response.status}).`);

      let body;
      try { body = await response.json(); }
      catch (error) { throw new Error('Le fichier de progression contient un JSON invalide.'); }
      if (!body || !body.items || typeof body.items !== 'object' || Array.isArray(body.items)) {
        throw new Error('Le fichier de progression a une structure invalide.');
      }
      return body;
    }

    save(snapshot) {
      if (!snapshot || typeof snapshot.path !== 'string' || !snapshot.path.startsWith('/') || !Number.isInteger(snapshot.page) || snapshot.page < 0) {
        return Promise.reject(new TypeError('Progress snapshot is invalid.'));
      }
      const captured = Object.freeze({ path: snapshot.path, page: snapshot.page });
      const operation = this.saveQueue.then(async () => {
        const progress = await this.load();
        progress.items[captured.path] = { page: captured.page, updatedAt: Date.now() };
        let response;
        try {
          response = await this.fetcher(this.url, {
            method: 'PUT',
            credentials: 'same-origin',
            headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
            body: JSON.stringify(progress)
          });
        } catch (error) {
          throw new Error('Impossible d’enregistrer la progression privée.');
        }
        if (!response.ok) throw new Error(`Enregistrement de progression refusé (HTTP ${response.status}).`);
        return progress;
      });
      this.saveQueue = operation.catch(() => undefined);
      return operation;
    }
  }

  if (typeof module !== 'undefined' && module.exports) module.exports = ComicReaderProgressStore;
  if (typeof window !== 'undefined') window.ComicReaderProgressStore = ComicReaderProgressStore;
})();
