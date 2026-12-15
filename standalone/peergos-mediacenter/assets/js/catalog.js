/* Private catalogue for the standalone Media Center. Only catalog.json is written. */
(function (root) {
  "use strict";
  const MAX_ITEMS = 10000;
  const MAX_DEPTH = 16;
  const TYPES = new Set(["movie", "series", "episode", "music"]);
  const TEXT_FIELDS = ["title", "overview", "artist", "album", "videoFile", "releaseDate", "airDate"];
  const NUMBER_FIELDS = ["year", "seasonNumber", "episodeNumber", "rating", "durationMinutes", "trackNumber", "discNumber"];

  function abortError() {
    const error = new Error("Analyse annulée. Le catalogue précédent est conservé.");
    error.name = "AbortError";
    return error;
  }
  function checkSignal(signal) { if (signal && signal.aborted) throw abortError(); }
  function invalid() { return new Error("Copie du catalogue invalide ou incompatible avec les dossiers autorisés."); }
  function pathValue(value, absolute = false) {
    if (typeof value !== "string" || value.length > 8192) return null;
    if (absolute) {
      if (!value.startsWith("/")) return null;
      if (value.endsWith("/")) value = value.slice(0, -1);
      if (!value) return null; // Never scan the Drive root.
    } else if (value.startsWith("/")) return null;
    const body = absolute ? value.slice(1) : value;
    if (!body) return absolute ? null : "";
    if (body.split("/").some(part => !part || part.startsWith(".") || /[\\\u0000-\u001f\u007f]/.test(part))) return null;
    return value;
  }
  function identity(sourcePath, relativePath) { return JSON.stringify([sourcePath, relativePath]); }
  function activeGrants(grants) {
    if (!Array.isArray(grants)) throw invalid();
    const byId = new Map(), byPath = new Map();
    for (const grant of grants) {
      if (!grant || grant.stale || grant.persist !== true || typeof grant.grantId !== "string" || !grant.grantId) continue;
      const path = pathValue(grant.path, true);
      if (!path || byId.has(grant.grantId)) continue;
      const clean = { ...grant, path };
      byId.set(grant.grantId, clean);
      if (!byPath.has(path)) byPath.set(path, clean);
    }
    return { byId, byPath, grants: [...byPath.values()] };
  }
  function signature(active) {
    return JSON.stringify([...active.byId.values()].map(g => [g.grantId, g.path]).sort((a, b) => a[0].localeCompare(b[0])));
  }
  function text(value, limit) {
    return typeof value === "string" ? value.replace(/[\u0000-\u001f\u007f]/g, " ").trim().slice(0, limit) : "";
  }
  function number(value, min, max) {
    return typeof value === "number" && Number.isFinite(value) && value >= min && value <= max ? value : null;
  }
  function sourceMetadata(value) {
    if (!value || value.provider !== "TMDb" || !["movie", "tv"].includes(value.mediaType)
      || !Number.isSafeInteger(value.id) || value.id < 1 || value.id > 999999999
      || typeof value.retrievedAt !== "string" || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/.test(value.retrievedAt)
      || !Number.isFinite(Date.parse(value.retrievedAt))) return null;
    return { provider: "TMDb", mediaType: value.mediaType, id: value.id,
      url: "https://www.themoviedb.org/" + value.mediaType + "/" + value.id, retrievedAt: value.retrievedAt };
  }
  function normalizeCatalog(raw, active, strict = false, scanned = false) {
    if (!raw || typeof raw !== "object" || !Array.isArray(raw.items) || raw.items.length > MAX_ITEMS
      || (!scanned && raw.schemaVersion !== 1)) throw invalid();
    if (strict && (!Array.isArray(raw.favorites) || !raw.lastOpened
      || typeof raw.lastOpened !== "object" || Array.isArray(raw.lastOpened))) throw invalid();
    const ids = new Set();
    let count = 0;
    function itemRecord(item, depth) {
      if (++count > MAX_ITEMS || depth > MAX_DEPTH || !item || typeof item !== "object" || !TYPES.has(item.type)) {
        if (strict) throw invalid();
        return null;
      }
      const relativePath = pathValue(item.relativePath);
      const declaredPath = item.sourcePath === undefined ? null : pathValue(item.sourcePath, true);
      // Old scanner records only carry a grant ID. Imported copies must name
      // their source and can never grant access through an imported ID.
      const grant = declaredPath
        ? active.byPath.get(declaredPath)
        : ((scanned || !strict) && item.sourcePath === undefined ? active.byId.get(item.grantId) : null);
      if (relativePath === null || !grant || (item.type !== "series" && !relativePath)) {
        if (strict) throw invalid();
        return null;
      }
      const id = identity(grant.path, relativePath);
      if (ids.has(id)) { if (strict) throw invalid(); return null; }
      ids.add(id);
      const result = { id, grantId: grant.grantId, sourcePath: grant.path, relativePath, type: item.type };
      for (const field of TEXT_FIELDS) result[field] = text(item[field], field === "overview" ? 20000 : 300);
      result.title = result.title || relativePath.split("/").pop() || grant.path.split("/").pop();
      for (const field of NUMBER_FIELDS) {
        const bounds = field === "rating" ? [0, 10] : field === "year" ? [1800, 2200] : [0, 1000000];
        result[field] = number(item[field], ...bounds);
      }
      for (const field of ["genres", "cast"]) {
        result[field] = Array.isArray(item[field]) ? item[field].slice(0, 50).map(v => text(v, 200)).filter(Boolean) : [];
      }
      result.seasonNumbers = Array.isArray(item.seasonNumbers)
        ? item.seasonNumbers.slice(0, 256).filter(v => Number.isInteger(v) && v >= 0 && v <= 9999) : [];
      for (const field of ["folderPath", "mediaPath", "posterPath", "backdropPath"]) {
        const value = item[field] === undefined ? "" : pathValue(item[field]);
        if (value === null && strict) throw invalid();
        result[field] = value || "";
      }
      if (item.type !== "series") {
        if (result.mediaPath && result.mediaPath !== relativePath) { if (strict) throw invalid(); return null; }
        result.mediaPath = relativePath;
      } else result.mediaPath = "";
      result.subtitles = Array.isArray(item.subtitles) ? item.subtitles.slice(0, 32).flatMap(sub => {
        const path = sub && pathValue(sub.path);
        return path ? [{ path, lang: text(sub.lang, 8), label: text(sub.label, 100) }] : [];
      }) : [];
      const source = sourceMetadata(item.source);
      if (source) result.source = source;
      result.children = [];
      if (item.children !== undefined && !Array.isArray(item.children)) { if (strict) throw invalid(); }
      if (Array.isArray(item.children)) {
        if (item.children.length > MAX_ITEMS) throw invalid();
        for (const child of item.children) {
          const normalized = itemRecord(child, depth + 1);
          if (normalized) result.children.push(normalized);
        }
      }
      return result;
    }
    const items = [];
    for (const item of raw.items) {
      const normalized = itemRecord(item, 0);
      if (normalized) items.push(normalized);
    }
    function validIdentity(id) {
      if (typeof id !== "string" || id.length > 16400) return false;
      let pair;
      try { pair = JSON.parse(id); } catch (_) { return false; }
      return Array.isArray(pair) && pair.length === 2 && pathValue(pair[0], true) === pair[0]
        && pathValue(pair[1]) === pair[1] && active.byPath.has(pair[0]) && identity(...pair) === id;
    }
    const favorites = [];
    if (!Array.isArray(raw.favorites) && raw.favorites !== undefined && strict) throw invalid();
    if (Array.isArray(raw.favorites)) {
      if (raw.favorites.length > MAX_ITEMS) throw invalid();
      const seen = new Set();
      for (const id of raw.favorites) {
        if (!validIdentity(id)) { if (strict) throw invalid(); continue; }
        if (!seen.has(id)) { seen.add(id); favorites.push(id); }
      }
    }
    const lastOpened = {};
    if (raw.lastOpened !== undefined && (!raw.lastOpened || typeof raw.lastOpened !== "object" || Array.isArray(raw.lastOpened))) {
      if (strict) throw invalid();
    } else if (raw.lastOpened) {
      const entries = Object.entries(raw.lastOpened);
      if (entries.length > MAX_ITEMS) throw invalid();
      for (const [id, timestamp] of entries) {
        if (!validIdentity(id) || !Number.isSafeInteger(timestamp) || timestamp < 0 || timestamp > 8640000000000000) {
          if (strict) throw invalid();
          continue;
        }
        lastOpened[id] = timestamp;
      }
    }
    return { schemaVersion: 1, items, favorites, lastOpened };
  }
  function findItem(items, id) {
    for (const item of items) {
      if (item.id === id || findItem(item.children, id)) return true;
    }
    return false;
  }
  function migrateLegacy(raw, mapping, active) {
    if (!raw || typeof raw !== "object" || raw.schemaVersion !== undefined
      || !Array.isArray(raw.items) || !Array.isArray(raw.grantIds) || raw.grantIds.length > 4096
      || !mapping || typeof mapping !== "object" || Array.isArray(mapping)) throw invalid();
    const sources = new Map(), oldIds = new Map();
    for (const oldId of raw.grantIds) {
      if (typeof oldId !== "string" || !oldId || oldId.length > 256 || /[\\/\u0000-\u001f\u007f]/.test(oldId)
        || sources.has(oldId) || !Object.prototype.hasOwnProperty.call(mapping, oldId)) throw invalid();
      const path = pathValue(mapping[oldId], true);
      if (!path || !active.byPath.has(path)) throw invalid();
      sources.set(oldId, path);
    }
    let count = 0;
    function migrateItem(item, depth) {
      if (++count > MAX_ITEMS || depth > MAX_DEPTH || !item || typeof item !== "object"
        || typeof item.id !== "string" || !item.id || item.id.length > 16400 || oldIds.has(item.id)
        || !sources.has(item.grantId) || pathValue(item.relativePath) === null) throw invalid();
      const sourcePath = sources.get(item.grantId);
      const id = identity(sourcePath, item.relativePath);
      oldIds.set(item.id, id);
      if (item.children !== undefined && !Array.isArray(item.children)) throw invalid();
      if (Array.isArray(item.children) && item.children.length > MAX_ITEMS) throw invalid();
      return { ...item, id, sourcePath, children: (item.children || []).map(child => migrateItem(child, depth + 1)) };
    }
    if (raw.items.length > MAX_ITEMS) throw invalid();
    const items = raw.items.map(item => migrateItem(item, 0));
    if (raw.favorites !== undefined && (!Array.isArray(raw.favorites) || raw.favorites.length > MAX_ITEMS)) throw invalid();
    const favorites = (raw.favorites || []).map(id => {
      if (!oldIds.has(id)) throw invalid();
      return oldIds.get(id);
    });
    if (raw.lastOpened !== undefined && (!raw.lastOpened || typeof raw.lastOpened !== "object"
      || Array.isArray(raw.lastOpened))) throw invalid();
    const entries = Object.entries(raw.lastOpened || {});
    if (entries.length > MAX_ITEMS) throw invalid();
    const lastOpened = {};
    for (const [oldId, timestamp] of entries) {
      if (!oldIds.has(oldId)) throw invalid();
      lastOpened[oldIds.get(oldId)] = timestamp;
    }
    return { schemaVersion: 1, items, favorites, lastOpened };
  }
  function publicCatalog(data) {
    // Return a detached copy so UI edits cannot bypass validation or persistence.
    return JSON.parse(JSON.stringify({ items: data.items, favorites: data.favorites, lastOpened: data.lastOpened }));
  }
  function create(client, scanner) {
    if (!client || !scanner || typeof scanner.scan !== "function") throw new TypeError("Catalogue indisponible.");
    let current = null;
    let tail = Promise.resolve();
    function serial(fn) {
      const result = tail.then(fn);
      tail = result.catch(() => {});
      return result;
    }
    async function read() {
      const raw = await client.readData("catalog.json");
      const active = activeGrants(await client.listGrants());
      current = raw === null ? { schemaVersion: 1, items: [], favorites: [], lastOpened: {} }
        : normalizeCatalog(raw, active);
      function countItems(items) {
        const pending = [items];
        let count = 0;
        while (pending.length) {
          for (const item of pending.pop()) {
            if (++count > MAX_ITEMS) throw invalid();
            if (Array.isArray(item && item.children)) pending.push(item.children);
          }
        }
        return count;
      }
      // Remove references to revoked sources from private storage as well as
      // the returned view. A failed write never exposes the removed entries.
      if (raw && (countItems(raw.items) !== countItems(current.items)
        || (Array.isArray(raw.favorites) && raw.favorites.length !== current.favorites.length)
        || (raw.lastOpened && Object.keys(raw.lastOpened).length !== Object.keys(current.lastOpened).length))) {
        await client.writeData("catalog.json", current);
      }
      return { data: current, active };
    }
    async function save(data) {
      await client.writeData("catalog.json", data);
      current = data;
      return publicCatalog(data);
    }
    function load() { return serial(async () => publicCatalog((await read()).data)); }
    async function addFolder() {
      const grant = await client.requestGrant({ persist: true });
      if (grant && (!grant.persist || grant.stale || !pathValue(grant.path, true))) throw invalid();
      return grant || null;
    }
    function scan({ onProgress, signal } = {}) {
      return serial(async () => {
        checkSignal(signal);
        const initial = await read();
        checkSignal(signal);
        let folders = 0, files = 0;
        function progress(phase) {
          if (typeof onProgress === "function") {
            try { onProgress({ phase, folders, files }); } catch (_) { /* observers are independent */ }
          }
        }
        // The shared scanner uses ordinary client methods. Stop scheduling work
        // after cancellation and reject promptly even if a request is in flight.
        async function boundedCall(method, args) {
          checkSignal(signal);
          let listener;
          const cancelled = new Promise((_, reject) => {
            if (signal && typeof signal.addEventListener === "function") {
              listener = () => reject(abortError());
              signal.addEventListener("abort", listener, { once: true });
            }
          });
          try {
            const result = await Promise.race([Promise.resolve().then(() => client[method](...args)), cancelled]);
            checkSignal(signal);
            if (method === "listFolder") {
              folders += 1;
              files += Array.isArray(result.files) ? result.files.length : 0;
              progress("scanning");
            }
            return result;
          } finally {
            if (listener) signal.removeEventListener("abort", listener);
          }
        }
        const adapter = { ...client };
        for (const method of ["listFolder", "readFile", "readFilePrefix"]) {
          if (typeof client[method] === "function") adapter[method] = (...args) => boundedCall(method, args);
        }
        progress("scanning");
        let items;
        try { items = await scanner.scan(adapter, initial.active.grants); }
        catch (error) { checkSignal(signal); throw error; }
        checkSignal(signal);
        // Re-read both permissions and saved preferences before committing.
        const latest = await read();
        checkSignal(signal);
        if (signature(initial.active) !== signature(latest.active)) {
          const error = new Error("Les autorisations ont changé. Relancez l’analyse.");
          error.code = "GRANTS_CHANGED";
          throw error;
        }
        const data = normalizeCatalog({ ...latest.data, items }, latest.active, false, true);
        checkSignal(signal);
        const result = await save(data);
        progress("complete");
        return result;
      });
    }
    function toggleFavorite(id) {
      return serial(async () => {
        const { data } = await read();
        if (!findItem(data.items, id)) throw invalid();
        const favorites = data.favorites.includes(id) ? data.favorites.filter(v => v !== id) : [...data.favorites, id];
        return save({ ...data, favorites });
      });
    }
    function markOpened(id) {
      return serial(async () => {
        const { data } = await read();
        if (!findItem(data.items, id)) throw invalid();
        return save({ ...data, lastOpened: { ...data.lastOpened, [id]: Date.now() } });
      });
    }
    function exportCopy() {
      return serial(async () => {
        const data = JSON.parse(JSON.stringify((await read()).data));
        function removeCapabilities(items) {
          for (const item of items) {
            delete item.grantId;
            removeCapabilities(item.children);
          }
        }
        removeCapabilities(data.items);
        return data;
      });
    }
    function importCopy(value, legacyMapping) {
      return serial(async () => {
        // Validate the entire copy against current grants before any write.
        const active = activeGrants(await client.listGrants());
        const candidate = value && value.schemaVersion === undefined
          ? migrateLegacy(value, legacyMapping, active) : value;
        const data = normalizeCatalog(candidate, active, true);
        return save(data);
      });
    }
    return Object.freeze({ load, addFolder, scan, toggleFavorite, markOpened, exportCopy, importCopy });
  }
  root.StandaloneCatalog = Object.freeze({ create });
})(window);
