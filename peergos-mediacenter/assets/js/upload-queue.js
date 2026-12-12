(function (root) {
  "use strict";

  const MAX_CHUNK_BYTES = 5 * 1024 * 1024;
  const VIDEO_MIME_TYPES = {
    mkv: new Set(["video/x-matroska", "application/x-matroska", "application/octet-stream"]),
    mp4: new Set(["video/mp4", "application/mp4", "application/octet-stream"]),
  };
  const CONTROL_CHARACTERS = /[\u0000-\u001f\u007f]/;

  function safeRelativePath(value) {
    if (typeof value !== "string" || !value || value.length > 4096 || CONTROL_CHARACTERS.test(value)) return null;
    if (value.startsWith("/") || value.startsWith("\\") || /^[a-z]:/i.test(value) || value.includes("\\")) return null;
    if (/%(?:2f|5c)/i.test(value)) return null;
    const segments = value.split("/");
    if (segments.some((segment) => !segment || segment === "." || segment === ".." || segment.startsWith("."))) return null;
    if (segments.some((segment) => segment.length > 255)) return null;
    return segments.map((segment) => segment.normalize("NFC")).join("/");
  }

  function relativePathFor(file) {
    const source = typeof file.webkitRelativePath === "string" && file.webkitRelativePath
      ? file.webkitRelativePath
      : file.name;
    if (typeof source !== "string" || !source) return null;
    const parts = source.split("/");
    const relative = parts.length > 1 ? parts.slice(1).join("/") : source;
    return safeRelativePath(relative);
  }

  function comparePaths(left, right) {
    if (left < right) return -1;
    if (left > right) return 1;
    return 0;
  }

  function validateFile(file) {
    if (!file || typeof file !== "object" || typeof file.slice !== "function" || typeof file.name !== "string") {
      return { relativePath: "", mimeType: "", error: "Fichier local invalide." };
    }

    const relativePath = relativePathFor(file);
    if (!relativePath) return { relativePath: file.name || "", mimeType: "", error: "Chemin relatif non valide ou non sûr." };

    const match = relativePath.match(/\.([^.\/]+)$/);
    const extension = match ? match[1].toLowerCase() : "";
    if (!Object.prototype.hasOwnProperty.call(VIDEO_MIME_TYPES, extension)) {
      return { relativePath, mimeType: "", error: "Seuls les fichiers MKV et MP4 sont acceptés." };
    }

    const claimedMime = typeof file.type === "string" ? file.type.split(";")[0].trim().toLowerCase() : "";
    const allowedMimes = VIDEO_MIME_TYPES[extension];
    if (claimedMime && !allowedMimes.has(claimedMime)) {
      return { relativePath, mimeType: "", error: "Le type MIME ne correspond pas à l’extension " + extension.toUpperCase() + "." };
    }

    const size = Number(file.size);
    if (!Number.isSafeInteger(size) || size < 0) {
      return { relativePath, mimeType: "", error: "La taille du fichier est invalide." };
    }

    return {
      relativePath,
      mimeType: claimedMime && claimedMime !== "application/octet-stream"
        ? claimedMime
        : (extension === "mkv" ? "video/x-matroska" : "video/mp4"),
      error: "",
    };
  }

  function parseContentRange(value) {
    if (typeof value !== "string") return null;
    const match = value.trim().match(/^bytes\s+(\d+)-(\d+)\/(\d+)$/i);
    if (!match) return null;
    const start = Number(match[1]);
    const end = Number(match[2]);
    const total = Number(match[3]);
    if (![start, end, total].every(Number.isSafeInteger) || start < 0 || end < start || total <= end) return null;
    return { start, end, total };
  }

  async function cancelResponseBody(response) {
    try {
      if (response && response.body && typeof response.body.cancel === "function") await response.body.cancel();
    } catch (error) {
      // The response body is only being discarded after an unsupported range.
    }
  }

  function equalBytes(left, right) {
    if (left.byteLength !== right.byteLength) return false;
    const leftBytes = new Uint8Array(left);
    const rightBytes = new Uint8Array(right);
    for (let index = 0; index < leftBytes.length; index += 1) {
      if (leftBytes[index] !== rightBytes[index]) return false;
    }
    return true;
  }

  function createQueue(options) {
    const settings = options || {};
    const client = settings.client || root.PeergosClient;
    const fetchImpl = typeof settings.fetchImpl === "function"
      ? settings.fetchImpl
      : (typeof root.fetch === "function" ? root.fetch.bind(root) : null);
    const onChange = typeof settings.onChange === "function" ? settings.onChange : function () {};
    const customCheckRemote = typeof settings.checkRemote === "function" ? settings.checkRemote : null;
    const customRangeProbe = typeof settings.rangeProbe === "function" ? settings.rangeProbe : null;
    const requestedChunkSize = Number(settings.chunkSize);
    const chunkSize = Number.isSafeInteger(requestedChunkSize) && requestedChunkSize > 0
      ? Math.min(MAX_CHUNK_BYTES, requestedChunkSize)
      : MAX_CHUNK_BYTES;
    const entries = [];
    const folderCache = new Map();
    let nextId = 1;
    let running = false;
    let pauseRequested = false;
    let stopRequested = false;
    let activeItemId = null;
    let currentGrant = null;
    let runPromise = null;
    let retrying = false;

    function snapshotItem(item) {
      return {
        id: item.id,
        relativePath: item.relativePath,
        size: item.size,
        mimeType: item.mimeType,
        status: item.status,
        offset: item.offset,
        progress: item.size === 0 ? (item.status === "done" ? 1 : 0) : Math.min(1, item.offset / item.size),
        error: item.error,
      };
    }

    function getItems() {
      return entries.map(snapshotItem);
    }

    function getState() {
      return {
        running,
        pauseRequested,
        stopRequested,
        activeCount: activeItemId ? 1 : 0,
        chunkSize,
      };
    }

    function emit() {
      onChange(getItems(), getState());
    }

    function validWritableGrant(grant) {
      return Boolean(
        grant
        && typeof grant.grantId === "string"
        && grant.grantId.trim()
        && !/[\\/\u0000-\u001f\u007f]/.test(grant.grantId)
        && grant.grantId !== "."
        && grant.grantId !== ".."
        && grant.write === true
        && grant.stale === false
        && typeof grant.persist === "boolean"
        && Number.isFinite(grant.granted)
      );
    }

    function enqueue(files) {
      const inputs = Array.from(files || []);
      const seen = new Set(entries.map((item) => item.relativePath).filter(Boolean));
      const added = [];
      for (const file of inputs) {
        const checked = validateFile(file);
        const size = Number.isSafeInteger(Number(file && file.size)) && Number(file.size) >= 0 ? Number(file.size) : 0;
        const duplicate = !checked.error && seen.has(checked.relativePath);
        if (!checked.error) seen.add(checked.relativePath);
        const item = {
          id: "upload-" + nextId++,
          file: file || null,
          relativePath: checked.relativePath,
          size,
          mimeType: checked.mimeType,
          status: checked.error ? "rejected" : (duplicate ? "duplicate" : "queued"),
          error: checked.error || (duplicate ? "Chemin déjà présent dans la sélection; fichier ignoré." : ""),
          offset: 0,
          lastAttempt: null,
          startedInSession: false,
          destinationGrantId: "",
          emptyFileSent: false,
          order: entries.length,
        };
        entries.push(item);
        added.push(item);
      }

      entries.sort((left, right) => comparePaths(left.relativePath, right.relativePath) || left.order - right.order);
      emit();
      return added.map(snapshotItem);
    }

    function validateClient() {
      if (!client || typeof client.listUploadFolder !== "function" || typeof client.uploadFileUrl !== "function") {
        throw new Error("Le client Peergos ne permet pas l’envoi de fichiers.");
      }
      if (!fetchImpl) throw new Error("Les requêtes réseau ne sont pas disponibles.");
    }

    async function listRemoteFolder(grant, relativePath) {
      const key = relativePath || "";
      if (folderCache.has(key)) return folderCache.get(key);
      let listing;
      try {
        listing = await client.listUploadFolder(grant, key);
      } catch (error) {
        if (!(error && error.status === 404) || !key) throw error;
        try {
          if (!folderCache.has("")) folderCache.set("", await client.listUploadFolder(grant, ""));
        } catch (rootError) {
          throw new Error("Le dossier Peergos est inaccessible ou le grant a expiré. Choisissez à nouveau un dossier inscriptible.");
        }
        listing = { files: [], subFolders: [] };
      }
      const result = {
        files: new Set(Array.isArray(listing.files) ? listing.files : []),
        subFolders: new Set(Array.isArray(listing.subFolders) ? listing.subFolders : []),
      };
      folderCache.set(key, result);
      return result;
    }

    async function remoteFileExists(grant, relativePath) {
      if (customCheckRemote) return Boolean(await customCheckRemote(grant, relativePath));
      const segments = relativePath.split("/");
      const name = segments.pop();
      const parent = segments.join("/");
      const listing = await listRemoteFolder(grant, parent);
      return listing.files.has(name) || listing.subFolders.has(name);
    }

    function rememberCreatedFile(relativePath) {
      const segments = relativePath.split("/");
      const name = segments.pop();
      const parent = segments.join("/");
      const listing = folderCache.get(parent);
      if (listing) listing.files.add(name);
    }

    async function defaultRangeProbe(grant, item, attempt) {
      const url = client.uploadFileUrl(grant, item.relativePath);
      let response;
      try {
        response = await fetchImpl(url, {
          method: "GET",
          headers: { Range: "bytes=0-0", Accept: "application/octet-stream" },
          cache: "no-store",
        });
      } catch (error) {
        return { state: "unknown", message: "La taille distante n’a pas pu être vérifiée." };
      }

      if (response.status === 404 && attempt.start === 0) return { state: "missing", remoteSize: 0 };
      const sizeHeader = response.headers && response.headers.get("Content-Range");
      if (response.status === 416 && typeof sizeHeader === "string") {
        const emptyMatch = sizeHeader.trim().match(/^bytes\s+\*\/0$/i);
        if (emptyMatch) return { state: "unwritten", remoteSize: 0 };
        return { state: "unknown", message: "Peergos n’a pas renvoyé une taille distante exploitable." };
      }

      const firstRange = parseContentRange(sizeHeader);
      if (response.status !== 206 || !firstRange || firstRange.start !== 0 || firstRange.end !== 0) {
        await cancelResponseBody(response);
        return { state: "unknown", message: "Peergos n’a pas confirmé le Content-Range; vérifiez le fichier dans Peergos avant de reprendre." };
      }

      if (firstRange.total === attempt.start) return { state: "unwritten", remoteSize: firstRange.total };
      if (firstRange.total !== attempt.end) {
        return { state: "unknown", remoteSize: firstRange.total, message: "La taille distante ne correspond pas au dernier bloc; aucune écriture n’a été relancée." };
      }

      const blockLength = attempt.end - attempt.start;
      if (blockLength === 0) return { state: "committed", remoteSize: 0, offset: 0 };
      if (blockLength > MAX_CHUNK_BYTES) return { state: "unknown", message: "Le bloc à vérifier dépasse la taille maximale." };

      let blockResponse;
      try {
        blockResponse = await fetchImpl(url, {
          method: "GET",
          headers: { Range: "bytes=" + attempt.start + "-" + (attempt.end - 1), Accept: "application/octet-stream" },
          cache: "no-store",
        });
      } catch (error) {
        return { state: "unknown", message: "Le dernier bloc distant n’a pas pu être comparé au fichier local." };
      }

      const range = parseContentRange(blockResponse.headers && blockResponse.headers.get("Content-Range"));
      if (
        blockResponse.status !== 206
        || !range
        || range.start !== attempt.start
        || range.end !== attempt.end - 1
        || range.total !== attempt.end
      ) {
        await cancelResponseBody(blockResponse);
        return { state: "unknown", message: "Peergos n’a pas confirmé la plage du dernier bloc; vérifiez le fichier avant de reprendre." };
      }

      const declaredLength = Number(blockResponse.headers && blockResponse.headers.get("Content-Length"));
      if (Number.isFinite(declaredLength) && declaredLength > MAX_CHUNK_BYTES) {
        await cancelResponseBody(blockResponse);
        return { state: "unknown", message: "La plage reçue dépasse 5 Mio; aucune reprise automatique n’a été faite." };
      }

      try {
        const remoteBytes = await blockResponse.arrayBuffer();
        if (remoteBytes.byteLength !== blockLength || remoteBytes.byteLength > MAX_CHUNK_BYTES) {
          return { state: "unknown", message: "La taille du dernier bloc distant est incohérente." };
        }
        const localBytes = await item.file.slice(attempt.start, attempt.end).arrayBuffer();
        if (!equalBytes(remoteBytes, localBytes)) {
          return { state: "unknown", message: "Le dernier bloc distant ne correspond pas au fichier local; vérifiez-le manuellement." };
        }
      } catch (error) {
        return { state: "unknown", message: "Le dernier bloc distant n’a pas pu être vérifié." };
      }

      return { state: "committed", remoteSize: attempt.end, offset: attempt.end };
    }

    async function probeRemote(grant, item) {
      if (!item.lastAttempt) return { state: "unknown", message: "Aucune tentative incertaine à vérifier." };
      if (customRangeProbe) return customRangeProbe(grant, item, item.lastAttempt);
      return defaultRangeProbe(grant, item, item.lastAttempt);
    }

    async function uploadItem(grant, item) {
      if (item.destinationGrantId && item.destinationGrantId !== grant.grantId && (item.offset > 0 || item.lastAttempt)) {
        item.status = "needs-review";
        item.error = "Le grant de destination a changé. Reprenez avec le même dossier Peergos pour éviter de mélanger deux destinations.";
        emit();
        return false;
      }

      if (item.offset === 0 && !item.startedInSession) {
        item.status = "checking";
        item.error = "";
        emit();
        let exists;
        try {
          exists = await remoteFileExists(grant, item.relativePath);
        } catch (error) {
          item.status = "failed";
          item.error = error && error.message ? error.message : "Le dossier Peergos ne peut pas être vérifié.";
          emit();
          return false;
        }
        if (pauseRequested) {
          item.status = "queued";
          emit();
          return false;
        }
        if (exists) {
          item.status = "duplicate";
          item.error = "Un fichier ou dossier de ce nom existe déjà dans Peergos; aucun remplacement n’a été demandé.";
          emit();
          return true;
        }
      }

      item.destinationGrantId = item.destinationGrantId || grant.grantId;
      item.status = "uploading";
      item.error = "";
      item.startedInSession = true;
      emit();

      while (item.offset < item.size || (item.size === 0 && !item.emptyFileSent)) {
        if (pauseRequested) {
          item.status = "paused";
          emit();
          return false;
        }

        const start = item.offset;
        const end = Math.min(item.size, start + chunkSize);
        const method = start === 0 ? "PUT" : "PATCH";
        const headers = { "Content-Type": item.mimeType, Accept: "application/json" };
        if (method === "PATCH") headers["X-Update-Range"] = "append";
        const chunk = item.file.slice(start, end);
        if (chunk.size > MAX_CHUNK_BYTES) {
          item.status = "failed";
          item.error = "Un bloc dépasse la taille maximale de 5 Mio.";
          emit();
          return false;
        }

        item.lastAttempt = { start, end, method };
        activeItemId = item.id;
        emit();
        let response;
        try {
          const url = client.uploadFileUrl(grant, item.relativePath);
          response = await fetchImpl(url, { method, headers, body: chunk });
        } catch (error) {
          item.status = "needs-review";
          item.error = "La connexion a été interrompue pendant l’envoi. L’état distant est incertain; vérifiez-le dans Peergos avant toute reprise.";
          activeItemId = null;
          emit();
          return false;
        }
        activeItemId = null;

        if (response.status === 409) {
          item.status = "duplicate";
          item.error = "Le fichier est apparu dans Peergos pendant l’envoi; le conflit a été ignoré.";
          item.lastAttempt = null;
          emit();
          return true;
        }
        if (method === "PUT" && response.status === 200) {
          item.status = "conflict";
          item.error = "Peergos a signalé une mise à jour (HTTP 200) après la vérification du doublon. Le fichier distant a peut-être été remplacé; vérifiez-le et arrêtez la file.";
          item.lastAttempt = null;
          emit();
          return false;
        }
        if (!response.ok) {
          const uncertain = response.status >= 500;
          item.status = uncertain ? "needs-review" : "failed";
          item.error = uncertain
            ? "Peergos a renvoyé une erreur serveur après l’envoi. L’état distant est incertain; vérifiez-le avant toute reprise."
            : (response.status === 403
              ? "Peergos a refusé l’écriture. Vérifiez que le grant autorise l’écriture."
              : response.status === 404
                ? "Le grant ou le chemin n’est plus disponible. Choisissez à nouveau un dossier inscriptible."
                : "Peergos a refusé le bloc (HTTP " + response.status + ").");
          if (!uncertain) item.lastAttempt = null;
          emit();
          return false;
        }

        item.offset = end;
        item.lastAttempt = null;
        item.emptyFileSent = item.size === 0;
        item.status = "uploading";
        rememberCreatedFile(item.relativePath);
        emit();

        if (pauseRequested) {
          item.status = "paused";
          emit();
          return false;
        }
      }

      item.status = "done";
      item.error = "";
      emit();
      return true;
    }

    async function processQueue(grant) {
      let shouldContinue = true;
      for (const item of entries) {
        if (!shouldContinue || pauseRequested || stopRequested) break;
        if (item.status !== "queued" && item.status !== "paused") continue;
        shouldContinue = await uploadItem(grant, item);
      }
    }

    function start(grant) {
      if (running) return runPromise;
      if (!validWritableGrant(grant)) {
        return Promise.reject(new Error("Le dossier de destination n’a pas un grant valide avec écriture autorisée."));
      }
      try {
        validateClient();
      } catch (error) {
        return Promise.reject(error);
      }
      if (currentGrant && currentGrant.grantId !== grant.grantId) folderCache.clear();
      currentGrant = grant;
      pauseRequested = false;
      stopRequested = false;
      running = true;
      runPromise = processQueue(grant)
        .catch((error) => {
          const active = entries.find((item) => item.id === activeItemId);
          if (active) {
            active.status = "failed";
            active.error = error && error.message ? error.message : "La file a échoué.";
          }
        })
        .finally(() => {
          activeItemId = null;
          running = false;
          runPromise = null;
          emit();
        });
      emit();
      return runPromise;
    }

    function pause() {
      pauseRequested = true;
      emit();
      return running ? runPromise : Promise.resolve();
    }

    function stopAfterCurrentBlock() {
      stopRequested = true;
      pauseRequested = true;
      emit();
      return running ? runPromise : Promise.resolve();
    }

    function stopAfterCurrentFile() {
      stopRequested = true;
      pauseRequested = false;
      emit();
      return running ? runPromise : Promise.resolve();
    }

    function markPartialForReview(message) {
      const explanation = typeof message === "string" && message.trim()
        ? message.trim()
        : "L’envoi est incomplet. Vérifiez le fichier dans Peergos avant toute nouvelle tentative.";
      let changed = false;
      for (const item of entries) {
        if ((item.offset > 0 || item.status === "needs-review" || item.status === "conflict") && item.status !== "done") {
          item.status = "needs-review";
          item.error = explanation;
          changed = true;
        }
      }
      if (changed) emit();
      return changed;
    }

    function remove(id) {
      const index = entries.findIndex((item) => item.id === id);
      if (index < 0) return false;
      const item = entries[index];
      if (item.status !== "queued" || item.offset !== 0 || activeItemId === item.id) return false;
      entries.splice(index, 1);
      emit();
      return true;
    }

    async function retry(id) {
      if (running || retrying) return false;
      const item = entries.find((entry) => entry.id === id);
      if (!item || (item.status !== "failed" && item.status !== "needs-review" && item.status !== "paused")) return false;
      if (!currentGrant || !validWritableGrant(currentGrant)) {
        item.status = "failed";
        item.error = "Choisissez à nouveau un dossier Peergos avec écriture avant de réessayer.";
        emit();
        return false;
      }
      if (item.destinationGrantId && item.destinationGrantId !== currentGrant.grantId && (item.offset > 0 || item.lastAttempt)) {
        item.status = "needs-review";
        item.error = "Choisissez à nouveau le même dossier Peergos que lors de cette tentative avant toute reprise.";
        emit();
        return false;
      }

      retrying = true;
      item.status = "checking";
      item.error = "";
      emit();
      try {
        if (item.lastAttempt) {
          const result = await probeRemote(currentGrant, item);
          if (result.state === "missing" && item.lastAttempt.start === 0) {
            item.offset = 0;
            item.lastAttempt = null;
          } else if (result.state === "unwritten" && result.remoteSize === item.lastAttempt.start) {
            item.offset = item.lastAttempt.start;
            item.lastAttempt = null;
          } else if (result.state === "committed" && result.offset === item.lastAttempt.end) {
            item.offset = result.offset;
            item.lastAttempt = null;
            if (item.offset === item.size) {
              item.status = "done";
              item.error = "";
              emit();
              return true;
            }
          } else {
            item.status = "needs-review";
            item.error = result.message || "L’état distant est incertain; vérifiez le fichier dans Peergos avant de reprendre.";
            emit();
            return false;
          }
        } else if (item.offset === 0) {
          const exists = await remoteFileExists(currentGrant, item.relativePath);
          if (exists) {
            item.status = "duplicate";
            item.error = "Un fichier ou dossier de ce nom existe déjà dans Peergos; aucun remplacement n’a été demandé.";
            emit();
            return false;
          }
        }
        item.status = item.offset > 0 ? "paused" : "queued";
        item.error = "";
        emit();
      } catch (error) {
        item.status = "failed";
        item.error = error && error.message ? error.message : "Le fichier distant n’a pas pu être vérifié.";
        emit();
        return false;
      } finally {
        retrying = false;
      }
      await start(currentGrant);
      return item.status === "done";
    }

    return Object.freeze({
      enqueue,
      start,
      pause,
      stopAfterCurrentBlock,
      stopAfterCurrentFile,
      markPartialForReview,
      remove,
      retry,
      getItems,
      getState,
    });
  }

  root.MediaUploadQueue = Object.freeze({
    MAX_CHUNK_BYTES,
    safeRelativePath,
    relativePathFor,
    validateFile,
    createQueue,
  });
})(window);
