(function (root) {
  "use strict";

  const PREFIX_BYTES = 65536;
  const MAX_RESPONSE_BYTES = 512 * 1024;
  const MAX_RESPONSE_CHUNKS = 2048;
  const REQUEST_TIMEOUT_MS = 15000;

  function cleanText(value, max) {
    return typeof value === "string" ? value.replace(/[\u0000-\u001f\u007f]/g, " ").trim().slice(0, max) : "";
  }

  function numberTag(value) {
    const match = typeof value === "string" && /^\s*(\d{1,4})(?:\s*\/\s*\d{1,4})?\s*$/.exec(value);
    const number = match ? Number(match[1]) : 0;
    return number >= 1 && number <= 9999 ? number : null;
  }

  function synchsafe(bytes, offset) {
    if (offset + 4 > bytes.length) return -1;
    let value = 0;
    for (let i = offset; i < offset + 4; i += 1) {
      if (bytes[i] & 0x80) return -1;
      value = value * 128 + bytes[i];
    }
    return value;
  }

  function bigEndian(bytes, offset) {
    if (offset + 4 > bytes.length) return -1;
    return bytes[offset] * 0x1000000 + bytes[offset + 1] * 0x10000 + bytes[offset + 2] * 256 + bytes[offset + 3];
  }

  function littleEndian(bytes, offset) {
    if (offset + 4 > bytes.length) return -1;
    return bytes[offset] + bytes[offset + 1] * 256 + bytes[offset + 2] * 0x10000 + bytes[offset + 3] * 0x1000000;
  }

  function ascii(bytes, offset, length) {
    let value = "";
    for (let i = offset; i < offset + length && i < bytes.length; i += 1) value += String.fromCharCode(bytes[i]);
    return value;
  }

  function decode(bytes, encoding) {
    try {
      const Decoder = root.TextDecoder || (typeof TextDecoder === "function" ? TextDecoder : null);
      if (!Decoder) return "";
      return cleanText(new Decoder(encoding).decode(bytes).replace(/^\uFEFF/, "").split("\0")[0], 300);
    } catch (_) { return ""; }
  }

  function id3Text(bytes) {
    if (bytes.length < 2) return "";
    const encoding = bytes[0];
    const value = bytes.subarray(1);
    if (encoding === 0) return decode(value, "iso-8859-1");
    if (encoding === 3) return decode(value, "utf-8");
    if (encoding === 2) return decode(value, "utf-16be");
    if (encoding === 1) {
      if (value[0] === 0xfe && value[1] === 0xff) return decode(value.subarray(2), "utf-16be");
      if (value[0] === 0xff && value[1] === 0xfe) return decode(value.subarray(2), "utf-16le");
      return decode(value, "utf-16le");
    }
    return "";
  }

  function setTag(tags, name, value) {
    const text = cleanText(value, 300);
    if (!text) return;
    if (name === "title" || name === "artist" || name === "album") {
      if (!tags[name]) tags[name] = text;
    } else if (name === "trackNumber" || name === "discNumber") {
      if (!tags[name]) tags[name] = numberTag(text);
    }
  }

  function parseId3(bytes, tags) {
    if (bytes.length < 10 || ascii(bytes, 0, 3) !== "ID3") return;
    const version = bytes[3];
    // Extended headers, unsynchronisation and encrypted/compressed frames
    // are intentionally skipped when their layout cannot be safely decoded.
    if (![3, 4].includes(version) || (bytes[5] & 0xc0)) return;
    const size = synchsafe(bytes, 6);
    if (size < 0) return;
    const end = Math.min(bytes.length, size + 10);
    const names = { TIT2: "title", TPE1: "artist", TALB: "album", TRCK: "trackNumber", TPOS: "discNumber" };
    let offset = 10;
    for (let count = 0; count < 256 && offset + 10 <= end; count += 1) {
      const id = ascii(bytes, offset, 4);
      if (!/^[A-Z0-9]{4}$/.test(id)) break;
      const length = version === 4 ? synchsafe(bytes, offset + 4) : bigEndian(bytes, offset + 4);
      const flags = bytes[offset + 9];
      if (length < 0 || offset + 10 + length > end) break;
      if (names[id] && flags === 0 && length <= 4096) setTag(tags, names[id], id3Text(bytes.subarray(offset + 10, offset + 10 + length)));
      offset += 10 + length;
    }
  }

  function parseComments(bytes, start, end, tags) {
    const vendor = littleEndian(bytes, start);
    if (vendor < 0 || start + 8 + vendor > end) return;
    let pos = start + 4 + vendor;
    const count = littleEndian(bytes, pos);
    pos += 4;
    if (count < 0 || count > 256) return;
    const names = { TITLE: "title", ARTIST: "artist", ALBUM: "album", TRACKNUMBER: "trackNumber", DISCNUMBER: "discNumber" };
    for (let i = 0; i < count && pos + 4 <= end; i += 1) {
      const length = littleEndian(bytes, pos);
      pos += 4;
      if (length < 0 || pos + length > end) return;
      if (length <= 4096) {
        const entry = decode(bytes.subarray(pos, pos + length), "utf-8");
        const split = entry.indexOf("=");
        const name = split > 0 ? names[entry.slice(0, split).toUpperCase()] : "";
        if (name) setTag(tags, name, entry.slice(split + 1));
      }
      pos += length;
    }
  }

  function parseFlac(bytes, tags) {
    if (bytes.length < 8 || ascii(bytes, 0, 4) !== "fLaC") return;
    let offset = 4;
    for (let block = 0; block < 64 && offset + 4 <= bytes.length; block += 1) {
      const header = bytes[offset];
      const size = bytes[offset + 1] * 65536 + bytes[offset + 2] * 256 + bytes[offset + 3];
      const start = offset + 4;
      const end = start + size;
      if (end > bytes.length) break;
      if ((header & 0x7f) === 4 && size >= 8) parseComments(bytes, start, end, tags);
      offset = end;
      if (header & 0x80) break;
    }
  }

  function parseOgg(bytes, tags) {
    if (ascii(bytes, 0, 4) !== "OggS") return;
    let offset = 0, packet = [], size = 0, packetNumber = 0, serial = null;
    for (let page = 0; page < 64 && offset + 27 <= bytes.length; page += 1) {
      if (ascii(bytes, offset, 4) !== "OggS" || bytes[offset + 4] !== 0) return;
      const current = littleEndian(bytes, offset + 14);
      if (serial === null) serial = current;
      if (current !== serial) return;
      const count = bytes[offset + 26], table = offset + 27;
      let pos = table + count;
      if (pos > bytes.length) return;
      for (let i = 0; i < count; i += 1) {
        const length = bytes[table + i];
        if (pos + length > bytes.length || size + length > PREFIX_BYTES) return;
        packet.push(bytes.subarray(pos, pos + length));
        size += length;
        pos += length;
        if (length === 255) continue;
        const data = new Uint8Array(size);
        let target = 0;
        for (const chunk of packet) { data.set(chunk, target); target += chunk.length; }
        if (packetNumber === 0 && !((data[0] === 1 && ascii(data, 1, 6) === "vorbis") || ascii(data, 0, 8) === "OpusHead")) return;
        if (packetNumber === 1) {
          if (data[0] === 3 && ascii(data, 1, 6) === "vorbis") parseComments(data, 7, data.length, tags);
          else if (ascii(data, 0, 8) === "OpusTags") parseComments(data, 8, data.length, tags);
          return;
        }
        packetNumber += 1;
        packet = []; size = 0;
      }
      offset = pos;
    }
  }

  function parseMp4(bytes, tags) {
    if (bytes.length < 12 || ascii(bytes, 4, 4) !== "ftyp") return;
    const names = { "\u00a9nam": "title", "\u00a9ART": "artist", aART: "artist", "\u00a9alb": "album", trkn: "trackNumber", disk: "discNumber" };
    let boxes = 0;
    function walk(start, end, depth, parent) {
      if (depth > 6) return;
      for (let offset = start; offset + 8 <= end && boxes++ < 2048;) {
        const length = bigEndian(bytes, offset), type = ascii(bytes, offset + 4, 4);
        if (length < 8 || offset + length > end) return;
        const payload = offset + 8, next = offset + length;
        if ((parent === "" && type === "moov") || (parent === "moov" && type === "udta") ||
            ((parent === "moov" || parent === "udta") && type === "meta") ||
            (parent === "meta" && type === "ilst") || (parent === "ilst" && names[type])) {
          walk(payload + (type === "meta" ? 4 : 0), next, depth + 1, type);
        } else if (type === "data" && names[parent] && length >= 16) {
          const name = names[parent];
          if ((name === "trackNumber" || name === "discNumber") && length >= 20) {
            setTag(tags, name, String(bytes[payload + 10] * 256 + bytes[payload + 11]));
          } else if (length > 16 && length <= 4112) {
            setTag(tags, name, decode(bytes.subarray(payload + 8, next), "utf-8"));
          }
        }
        offset = next;
      }
    }
    walk(0, bytes.length, 0, "");
  }

  // Parse only a bounded prefix. Unsupported or incomplete tags yield an
  // empty record, allowing sidecars and filenames to remain usable.
  function parseAudioTags(bytes, _filename) {
    const tags = { title: "", artist: "", album: "", trackNumber: null, discNumber: null };
    if (!ArrayBuffer.isView(bytes)) return tags;
    const prefix = new Uint8Array(bytes.buffer, bytes.byteOffset, Math.min(bytes.byteLength, PREFIX_BYTES));
    parseId3(prefix, tags);
    parseFlac(prefix, tags);
    parseOgg(prefix, tags);
    parseMp4(prefix, tags);
    return tags;
  }

  function mediaType(type) {
    if (type === "movie") return "movie";
    if (type === "tv" || type === "series") return "tv";
    throw new TypeError("Type de média TMDb invalide.");
  }

  function validLanguage(language) {
    const value = language || "fr-FR";
    if (typeof value !== "string" || !/^[a-z]{2}(?:-[A-Z]{2})?$/.test(value)) throw new TypeError("Langue TMDb invalide.");
    return value;
  }

  function validDate(value) {
    if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return "";
    const date = new Date(value + "T00:00:00Z");
    return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value ? value : "";
  }

  function normalizeResult(raw, kind) {
    if (!raw || typeof raw !== "object" || !Number.isSafeInteger(raw.id) || raw.id < 1) return null;
    const title = cleanText(kind === "movie" ? raw.title || raw.original_title : raw.name || raw.original_name, 300);
    if (!title) return null;
    const date = validDate(kind === "movie" ? raw.release_date : raw.first_air_date);
    const genres = Array.isArray(raw.genres) ? raw.genres.slice(0, 30).map(g => cleanText(g && g.name, 100)).filter(Boolean) : [];
    const cast = Array.isArray(raw.credits && raw.credits.cast)
      ? raw.credits.cast.slice(0, 50).map(person => cleanText(person && person.name, 200)).filter(Boolean) : [];
    const rating = typeof raw.vote_average === "number" && Number.isFinite(raw.vote_average) && raw.vote_average >= 0 && raw.vote_average <= 10
      ? raw.vote_average : null;
    const runtime = kind === "movie" ? raw.runtime : Array.isArray(raw.episode_run_time) ? raw.episode_run_time[0] : null;
    return {
      id: raw.id, type: kind === "movie" ? "movie" : "series", title,
      year: date ? Number(date.slice(0, 4)) : null,
      releaseDate: kind === "movie" ? date : "", airDate: kind === "tv" ? date : "",
      overview: cleanText(raw.overview, 20000), genres, cast, rating,
      durationMinutes: Number.isSafeInteger(runtime) && runtime > 0 && runtime <= 10000 ? runtime : null,
      source: {
        provider: "TMDb", id: raw.id, mediaType: kind,
        url: "https://www.themoviedb.org/" + kind + "/" + raw.id,
        retrievedAt: new Date().toISOString(),
      },
    };
  }

  function sandboxAvailable() {
    try {
      const location = root.location;
      const controller = root.navigator && root.navigator.serviceWorker && root.navigator.serviceWorker.controller;
      const script = controller && new URL(controller.scriptURL, location.href);
      const page = new URL(location.href);
      return Boolean(script && script.origin === page.origin && /\/guuu-sw-sandbox\.js$/.test(script.pathname)
        && page.pathname === "/modules/peergos-mediacenter/assets/index.html"
        && /^[0-9a-fA-F]{32}$/.test(page.searchParams.get("pgi") || ""));
    } catch (_) { return false; }
  }

  function abortError() {
    const error = new Error("Recherche TMDb annulée.");
    error.name = "AbortError";
    return error;
  }

  async function boundedJson(response) {
    const declared = response.headers && response.headers.get("content-length");
    if (declared !== null && declared !== undefined && (!/^\d+$/.test(declared) || Number(declared) > MAX_RESPONSE_BYTES)) {
      if (response.body) { try { await response.body.cancel(); } catch (_) { /* best effort */ } }
      throw new Error("Réponse TMDb trop volumineuse.");
    }
    if (!response.body || typeof response.body.getReader !== "function") throw new Error("Réponse TMDb indisponible.");
    const reader = response.body.getReader();
    const Decoder = root.TextDecoder || (typeof TextDecoder === "function" ? TextDecoder : null);
    if (!Decoder) { try { await reader.cancel(); } catch (_) {} throw new Error("Lecture TMDb indisponible."); }
    const decoder = new Decoder("utf-8", { fatal: true });
    let text = "", length = 0, chunks = 0, complete = false;
    try {
      while (true) {
        const part = await reader.read();
        if (part.done) { complete = true; break; }
        if (!ArrayBuffer.isView(part.value) || ++chunks > MAX_RESPONSE_CHUNKS) throw new Error("Réponse TMDb invalide.");
        length += part.value.byteLength;
        if (length > MAX_RESPONSE_BYTES) throw new Error("Réponse TMDb trop volumineuse.");
        text += decoder.decode(part.value, { stream: true });
      }
      text += decoder.decode();
      return JSON.parse(text);
    } finally {
      if (!complete) { try { await reader.cancel(); } catch (_) { /* best effort */ } }
    }
  }

  async function request(path, params, token, signal) {
    if (typeof token !== "string" || !/^[A-Za-z0-9._-]{8,512}$/.test(token)) throw new TypeError("Jeton de lecture TMDb invalide.");
    if (!sandboxAvailable() || typeof root.fetch !== "function" || typeof root.AbortController !== "function") {
      throw new Error("La recherche TMDb nécessite le bac à sable Peergos connecté.");
    }
    if (signal && signal.aborted) throw abortError();
    const controller = new root.AbortController();
    const onAbort = () => controller.abort();
    if (signal && typeof signal.addEventListener === "function") signal.addEventListener("abort", onAbort, { once: true });
    const timer = setTimeout(onAbort, REQUEST_TIMEOUT_MS);
    try {
      const url = new URL("/guuu-tmdb/3/" + path, root.location.href);
      if (url.origin !== root.location.origin) throw new Error("Invalid origin");
      Object.entries(params).forEach(([key, value]) => url.searchParams.set(key, value));
      const response = await root.fetch(url.href, {
        method: "GET", headers: { Accept: "application/json", Authorization: "Bearer " + token },
        credentials: "omit", cache: "no-store", redirect: "error", referrerPolicy: "no-referrer", signal: controller.signal,
      });
      if (!response.ok) {
        if (response.body) { try { await response.body.cancel(); } catch (_) { /* best effort */ } }
        if (response.status === 401 || response.status === 403) throw new Error("Accès TMDb refusé.");
        if (response.status === 429) throw new Error("Limite de requêtes TMDb atteinte.");
        throw new Error("Service TMDb indisponible.");
      }
      return await boundedJson(response);
    } catch (error) {
      if (signal && signal.aborted) throw abortError();
      if (controller.signal.aborted) throw new Error("Délai de recherche TMDb dépassé.");
      // Never forward browser, server, URL or token details in error messages.
      if (error && ["Accès TMDb refusé.", "Limite de requêtes TMDb atteinte.", "Service TMDb indisponible.",
        "Réponse TMDb trop volumineuse.", "Réponse TMDb invalide.", "Réponse TMDb indisponible.", "Lecture TMDb indisponible."].includes(error.message)) throw error;
      throw new Error("Impossible de lire la réponse TMDb.");
    } finally {
      clearTimeout(timer);
      if (signal && typeof signal.removeEventListener === "function") signal.removeEventListener("abort", onAbort);
    }
  }

  // Explicit calls only. Search and details never load posters or expose a
  // token in a URL. The Peergos sandbox handles the narrow local route.
  async function search({ type, query, token, language, signal } = {}) {
    const kind = mediaType(type);
    const title = cleanText(query, 160);
    if (!title || typeof query !== "string" || query.trim().length > 160) throw new TypeError("Titre de recherche TMDb invalide.");
    const body = await request("search/" + kind, { query: title, language: validLanguage(language) }, token, signal);
    if (!body || !Array.isArray(body.results)) throw new Error("Réponse TMDb invalide.");
    return body.results.slice(0, 20).map(item => normalizeResult(item, kind)).filter(Boolean);
  }

  async function details({ type, id, token, language, signal } = {}) {
    const kind = mediaType(type);
    if (!Number.isSafeInteger(id) || id < 1 || id > 999999999) throw new TypeError("Identifiant TMDb invalide.");
    const body = await request(kind + "/" + id, { language: validLanguage(language), append_to_response: "credits" }, token, signal);
    const result = normalizeResult(body, kind);
    if (!result || result.id !== id) throw new Error("Réponse TMDb invalide.");
    return result;
  }

  function titleKey(value) {
    return cleanText(value, 160).normalize("NFKD").replace(/[\u0300-\u036f]/g, "")
      .toLocaleLowerCase("fr").replace(/[^\p{L}\p{N}]+/gu, " ").trim();
  }

  function matchTitle(entry, results) {
    const key = titleKey(entry.title);
    if (!key || !Array.isArray(results)) return null;
    const matches = results.filter(result => result && result.type === entry.type &&
      Number.isSafeInteger(result.id) && result.id > 0 && titleKey(result.title) === key &&
      (!entry.year || result.year === entry.year));
    return matches.length === 1 ? matches[0] : null;
  }

  function waitForRequest(signal) {
    return new Promise((resolve, reject) => {
      if (signal && signal.aborted) { reject(abortError()); return; }
      const onAbort = () => { clearTimeout(timer); reject(abortError()); };
      const timer = setTimeout(() => {
        if (signal) signal.removeEventListener("abort", onAbort);
        resolve();
      }, 1000);
      if (signal) signal.addEventListener("abort", onAbort, { once: true });
    });
  }

  // A bounded, sequential batch produces proposals only. The caller must ask
  // the user to approve each proposal before updating the private catalogue.
  async function enrichBatch({ entries, token, signal, onProgress, provider, pause = waitForRequest } = {}) {
    if (!Array.isArray(entries) || entries.length > 20) throw new TypeError("Lot TMDb invalide.");
    const api = provider || { search, details };
    const proposals = [];
    let skipped = 0, requests = 0, stopped = "";
    async function call(method, args) {
      if (signal && signal.aborted) throw abortError();
      if (requests++) await pause(signal);
      if (signal && signal.aborted) throw abortError();
      return api[method]({ ...args, token, signal, language: "fr-FR" });
    }
    for (let index = 0; index < entries.length; index += 1) {
      const entry = entries[index];
      if (typeof onProgress === "function") onProgress(index, entries.length);
      if (!entry || !["movie", "series"].includes(entry.type) || typeof entry.key !== "string" ||
          typeof entry.title !== "string" || !entry.title.trim() || entry.title.trim().length > 160 ||
          /[\\/\u0000-\u001f]/.test(entry.title)) {
        skipped += 1; continue;
      }
      try {
        const results = await call("search", { type: entry.type, query: entry.title });
        const match = matchTitle(entry, results);
        if (!match) { skipped += 1; continue; }
        const record = await call("details", { type: entry.type, id: match.id });
        if (record && record.id === match.id && record.type === entry.type) {
          proposals.push({ key: entry.key, metadata: record });
        } else skipped += 1;
      } catch (error) {
        if ((signal && signal.aborted) || error?.name === "AbortError") throw abortError();
        const known = ["Accès TMDb refusé.", "Limite de requêtes TMDb atteinte.", "Service TMDb indisponible.",
          "La recherche TMDB nécessite le bac à sable Peergos connecté."];
        stopped = known.includes(error?.message) ? error.message : "Recherche interrompue. Vérifiez la connexion.";
        break;
      }
    }
    if (typeof onProgress === "function") onProgress(entries.length, entries.length);
    return { proposals, skipped, stopped };
  }

  root.MediaMetadata = Object.freeze({ PREFIX_BYTES, parseAudioTags, sandboxAvailable, search, details, matchTitle, enrichBatch });
})(window);
