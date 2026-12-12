(() => {
  'use strict';
  const DISPOSED = Symbol('comic-resource-window-disposed');

  class ComicReaderPageWindow {
    constructor(options = {}) {
      if (typeof options.load !== 'function' || typeof options.release !== 'function') {
        throw new TypeError('ComicReaderPageWindow requires load and release callbacks.');
      }
      this.maxInflight = Number.isInteger(options.maxInflight) && options.maxInflight > 0 ? options.maxInflight : 2;
      this.maxResident = Number.isInteger(options.maxResident) && options.maxResident > 0 ? options.maxResident : 3;
      this.load = options.load;
      this.release = options.release;
      this.onReady = typeof options.onReady === 'function' ? options.onReady : () => {};
      this.onError = typeof options.onError === 'function' ? options.onError : () => {};
      this.active = new Set();
      this.inflight = new Set();
      this.resident = new Map();
      this.failed = new Set();
      this.disposed = false;
      this.disposePromise = null;
      this.resolveDispose = null;
    }

    activate(key) {
      if (this.disposed || key === undefined || key === null) return;
      if (!this.active.has(key)) this.failed.delete(key);
      this.active.add(key);
      this._pump();
    }

    deactivate(key) {
      this.active.delete(key);
      this.failed.delete(key);
      this._releaseResident(key);
      this._pump();
    }

    fail(key) {
      if (this.disposed || !this.active.has(key) || !this.resident.has(key)) return false;
      this.failed.add(key);
      this._releaseResident(key);
      this._pump();
      return true;
    }

    dispose() {
      if (this.disposePromise) return this.disposePromise;
      this.disposed = true;
      this.active.clear();
      this.failed.clear();
      for (const key of this.resident.keys()) this._releaseResident(key);
      if (this.inflight.size === 0) return Promise.resolve();
      this.disposePromise = new Promise((resolve) => { this.resolveDispose = resolve; });
      return this.disposePromise;
    }

    _releaseResident(key) {
      if (!this.resident.has(key)) return;
      const resource = this.resident.get(key);
      this.resident.delete(key);
      try { this.release(resource, key); } catch (error) { /* cleanup must not prevent other resources from being released */ }
    }

    _pump() {
      if (this.disposed) return;
      while (this.inflight.size < this.maxInflight && this.inflight.size + this.resident.size < this.maxResident) {
        const key = [...this.active].find((candidate) => !this.resident.has(candidate) && !this.inflight.has(candidate) && !this.failed.has(candidate));
        if (key === undefined) return;
        this.inflight.add(key);
        Promise.resolve()
          .then(() => this.disposed ? DISPOSED : this.load(key))
          .then((resource) => {
            if (resource === DISPOSED) return;
            if (this.disposed || !this.active.has(key)) {
              try { this.release(resource, key); } catch (error) { /* best effort for a stale completion */ }
              return;
            }
            this.resident.set(key, resource);
            try {
              this.onReady(key, resource);
            } catch (error) {
              this._releaseResident(key);
              this.failed.add(key);
              try { this.onError(key, error); } catch (callbackError) { /* observer callbacks must not break the queue */ }
            }
          })
          .catch((error) => {
            if (!this.disposed && this.active.has(key)) {
              this.failed.add(key);
              try { this.onError(key, error); } catch (callbackError) { /* observer callbacks must not break the queue */ }
            }
          })
          .finally(() => {
            this.inflight.delete(key);
            if (this.disposed) {
              if (this.inflight.size === 0 && this.resolveDispose) {
                this.resolveDispose();
                this.resolveDispose = null;
              }
            } else this._pump();
          });
      }
    }
  }

  if (typeof module !== 'undefined' && module.exports) module.exports = ComicReaderPageWindow;
  if (typeof window !== 'undefined') window.ComicReaderPageWindow = ComicReaderPageWindow;
})();
