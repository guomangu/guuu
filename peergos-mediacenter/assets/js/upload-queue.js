(function (root) {
  "use strict";

  const MAX_CHUNK_BYTES = 1 * 1024 * 1024;
  const MAX_RANGE_COMPARE_PART_BYTES = 1024 * 1024;
  const DEFAULT_CHUNK_BYTES = 1 * 1024 * 1024;
  const CONSERVATIVE_CHUNK_BYTES = 256 * 1024;
  const MODERATE_CHUNK_BYTES = 512 * 1024;
  const MIN_ADAPTIVE_CHUNK_BYTES = 64 * 1024;
  const CHUNK_RECOVERY_STEP_BYTES = 64 * 1024;
  const MAX_UPLOAD_DUTY_CYCLE_PERCENT = 30;
  const DEFAULT_UPLOAD_DUTY_CYCLE_PERCENT = 30;
  const PACING_SLICE_MS = 25;
  const EVENT_LOOP_LAG_REDUCTION_THRESHOLD_MS = 50;
  const EVENT_LOOP_LAG_RECOVERY_THRESHOLD_MS = 25;
  const DUTY_CYCLE_RECOVERY_INTERVAL_MS = 30_000;
  const DUTY_CYCLE_RECOVERY_STEP_PERCENT = 1;
  const MAX_QUEUE_FILES = 1000;
  const MAX_QUEUE_BYTES = 2 * 1024 * 1024 * 1024 * 1024;
  const MEDIA_RESOURCE_LOCK_NAME = "guuu-media-resource-v1";
  const MEDIA_LOCK_BUSY_MESSAGE = "Un upload ou un traitement média est déjà actif dans ce profil de navigateur. Terminez-le avant de démarrer cette tâche.";
  const MEDIA_LOCK_UNAVAILABLE_MESSAGE = "Ce navigateur ne permet pas de coordonner les tâches média. Aucun upload ou traitement ne sera démarré.";
  // Large folders can contain hundreds of rows. A 1 Hz progress snapshot keeps
  // the UI responsive without repeatedly cloning the whole queue at chunk rate.
  const PROGRESS_EMIT_INTERVAL_MS = 1000;
  const PUBLIC_LIMITS = root.PEERGOS_MEDIA_LIMITS && typeof root.PEERGOS_MEDIA_LIMITS === "object"
    ? root.PEERGOS_MEDIA_LIMITS
    : {};
  const VIDEO_MIME_TYPES = {
    mkv: new Set(["video/matroska", "video/x-matroska", "application/x-matroska", "application/octet-stream"]),
    mp4: new Set(["video/mp4", "application/mp4", "application/octet-stream"]),
  };
  const CONTROL_CHARACTERS = /[\u0000-\u001f\u007f]/;

  function mediaLockError(code, message) {
    const error = new Error(message);
    error.code = code;
    return error;
  }

  function mediaLockIsSupported(lockManager) {
    const manager = lockManager === undefined
      ? (root.navigator && root.navigator.locks)
      : lockManager;
    return Boolean(manager && typeof manager.request === "function");
  }

  function runWithMediaResourceLock(task, lockManager) {
    const manager = lockManager === undefined
      ? (root.navigator && root.navigator.locks)
      : lockManager;
    if (typeof task !== "function") return Promise.reject(new TypeError("La tâche média est invalide."));
    if (!manager || typeof manager.request !== "function") {
      return Promise.reject(mediaLockError("MEDIA_RESOURCE_LOCK_UNAVAILABLE", MEDIA_LOCK_UNAVAILABLE_MESSAGE));
    }

    let callbackEntered = false;
    let request;
    try {
      request = manager.request(MEDIA_RESOURCE_LOCK_NAME, { mode: "exclusive", ifAvailable: true }, async (lock) => {
        callbackEntered = true;
        if (!lock) throw mediaLockError("MEDIA_RESOURCE_BUSY", MEDIA_LOCK_BUSY_MESSAGE);
        return task();
      });
    } catch (error) {
      return Promise.reject(mediaLockError("MEDIA_RESOURCE_LOCK_UNAVAILABLE", MEDIA_LOCK_UNAVAILABLE_MESSAGE));
    }

    return Promise.resolve(request).catch((error) => {
      if (!callbackEntered && (!error || !["MEDIA_RESOURCE_BUSY", "MEDIA_RESOURCE_LOCK_UNAVAILABLE"].includes(error.code))) {
        throw mediaLockError("MEDIA_RESOURCE_LOCK_UNAVAILABLE", MEDIA_LOCK_UNAVAILABLE_MESSAGE);
      }
      throw error;
    });
  }

  root.PeergosMediaResourceLock = Object.freeze({
    name: MEDIA_RESOURCE_LOCK_NAME,
    run: runWithMediaResourceLock,
    isSupported: mediaLockIsSupported,
  });

  function configuredLimit(value, fallback, hardMaximum) {
    return Number.isSafeInteger(value) && value > 0 ? Math.min(value, hardMaximum) : fallback;
  }

  function deviceUploadChunkSize(memoryGiB, logicalCores, requestedCap = MAX_CHUNK_BYTES) {
    const requested = Number(requestedCap);
    const cap = Number.isSafeInteger(requested) && requested > 0
      ? Math.min(MAX_CHUNK_BYTES, requested)
      : MAX_CHUNK_BYTES;
    const hasMemoryHint = typeof memoryGiB === "number" && Number.isFinite(memoryGiB) && memoryGiB > 0;
    const hasCoreHint = Number.isSafeInteger(logicalCores) && logicalCores > 0;

    // These are coarse, privacy-preserving hints, not available-memory or
    // device-class measurements. Unknown browsers (including many TVs) stay
    // conservative instead of guessing that a full-sized request is safe.
    if (!hasMemoryHint || !hasCoreHint) return Math.min(cap, CONSERVATIVE_CHUNK_BYTES);
    if (memoryGiB <= 2 || logicalCores <= 2) return Math.min(cap, CONSERVATIVE_CHUNK_BYTES);
    if (memoryGiB <= 4 || logicalCores <= 4) return Math.min(cap, MODERATE_CHUNK_BYTES);
    return cap;
  }

  function deviceDutyCycleCeiling(memoryGiB, logicalCores, requestedCap = DEFAULT_UPLOAD_DUTY_CYCLE_PERCENT) {
    const requested = Number(requestedCap);
    const cap = Number.isFinite(requested) && requested > 0
      ? Math.min(MAX_UPLOAD_DUTY_CYCLE_PERCENT, requested)
      : DEFAULT_UPLOAD_DUTY_CYCLE_PERCENT;
    const hasMemoryHint = typeof memoryGiB === "number" && Number.isFinite(memoryGiB) && memoryGiB > 0;
    const hasCoreHint = Number.isSafeInteger(logicalCores) && logicalCores > 0;

    if (!hasMemoryHint && !hasCoreHint) return Math.min(cap, 10);

    const limits = [cap];
    if (hasMemoryHint) {
      limits.push(memoryGiB <= 1 ? 5 : (memoryGiB <= 2 ? 10 : (memoryGiB <= 4 ? 20 : 30)));
    } else {
      limits.push(15);
    }
    if (hasCoreHint) {
      limits.push(logicalCores <= 2 ? 10 : (logicalCores <= 4 ? 20 : 30));
    } else {
      limits.push(15);
    }
    return Math.min(...limits);
  }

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

  function byteView(value) {
    if (value instanceof Uint8Array) return value;
    if (value instanceof ArrayBuffer) return new Uint8Array(value);
    if (ArrayBuffer.isView(value)) return new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
    return null;
  }

  function equalByteRanges(left, leftOffset, right, rightOffset, length) {
    for (let index = 0; index < length; index += 1) {
      if (left[leftOffset + index] !== right[rightOffset + index]) return false;
    }
    return true;
  }

  async function compareRangeStreams(response, file, start, end) {
    const expectedLength = end - start;
    let localWindowStart = start;
    if (
      !response.body
      || typeof response.body.getReader !== "function"
      || !file
      || typeof file.slice !== "function"
    ) return false;

    const remoteReader = response.body.getReader();
    let remotePart = null;
    let localPart = null;
    let remoteOffset = 0;
    let localOffset = 0;
    let remoteDone = false;
    let localDone = false;
    let comparedBytes = 0;

    try {
      while (true) {
        if (!remotePart || remoteOffset >= remotePart.byteLength) {
          const next = await remoteReader.read();
          remoteDone = next.done === true;
          remotePart = remoteDone ? null : byteView(next.value);
          remoteOffset = 0;
          if (!remoteDone && (!remotePart || remotePart.byteLength > MAX_CHUNK_BYTES || remotePart.byteLength > expectedLength)) return false;
        }
        if (!localPart || localOffset >= localPart.byteLength) {
          if (localWindowStart >= end) {
            localDone = true;
            localPart = null;
          } else {
            const localWindowEnd = Math.min(end, localWindowStart + MAX_RANGE_COMPARE_PART_BYTES);
            const localSlice = file.slice(localWindowStart, localWindowEnd);
            if (!localSlice || typeof localSlice.arrayBuffer !== "function") return false;
            const localBuffer = await localSlice.arrayBuffer();
            if (localBuffer.byteLength !== localWindowEnd - localWindowStart) return false;
            localPart = new Uint8Array(localBuffer);
            localWindowStart = localWindowEnd;
            localDone = false;
          }
          localOffset = 0;
        }

        if (remoteDone || localDone) {
          return remoteDone && localDone && comparedBytes === expectedLength;
        }

        const length = Math.min(
          remotePart.byteLength - remoteOffset,
          localPart.byteLength - localOffset,
        );
        if (length <= 0 || comparedBytes + length > expectedLength || comparedBytes + length > MAX_CHUNK_BYTES) return false;
        if (!equalByteRanges(remotePart, remoteOffset, localPart, localOffset, length)) return false;
        remoteOffset += length;
        localOffset += length;
        comparedBytes += length;
      }
    } finally {
      if (!remoteDone) {
        try { await remoteReader.cancel(); } catch (error) { /* Response stream is already closed. */ }
      }
      try { remoteReader.releaseLock(); } catch (error) { /* Reader may already be released. */ }
    }
  }

  function createQueue(options) {
    const settings = options || {};
    const client = settings.client || root.PeergosClient;
    const fetchImpl = typeof settings.fetchImpl === "function"
      ? settings.fetchImpl
      : (typeof root.fetch === "function" ? root.fetch.bind(root) : null);
    const onChange = typeof settings.onChange === "function" ? settings.onChange : function () {};
    const onCheckpoint = typeof settings.onCheckpoint === "function" ? settings.onCheckpoint : function () { return true; };
    const customCheckRemote = typeof settings.checkRemote === "function" ? settings.checkRemote : null;
    const customRangeProbe = typeof settings.rangeProbe === "function" ? settings.rangeProbe : null;
    const lockManager = Object.prototype.hasOwnProperty.call(settings, "locks")
      ? settings.locks
      : (root.navigator && root.navigator.locks);
    const visibilityDocument = Object.prototype.hasOwnProperty.call(settings, "document")
      ? settings.document
      : root.document;
    const navigatorHints = root.navigator && typeof root.navigator === "object" ? root.navigator : {};
    const hasExplicitChunkSize = Object.prototype.hasOwnProperty.call(settings, "chunkSize")
      && settings.chunkSize !== undefined
      && settings.chunkSize !== null;
    const requestedChunkSize = Number(settings.chunkSize ?? PUBLIC_LIMITS.uploadChunkBytes ?? DEFAULT_CHUNK_BYTES);
    const configuredChunkSize = Number.isSafeInteger(requestedChunkSize) && requestedChunkSize > 0
      ? Math.min(MAX_CHUNK_BYTES, requestedChunkSize)
      : DEFAULT_CHUNK_BYTES;
    const chunkSizeCeiling = hasExplicitChunkSize
      ? configuredChunkSize
      : deviceUploadChunkSize(
        navigatorHints.deviceMemory,
        navigatorHints.hardwareConcurrency,
        configuredChunkSize,
      );
    let chunkSize = chunkSizeCeiling;
    const requestedDutyCycle = Number(
      settings.uploadDutyCyclePercent
      ?? PUBLIC_LIMITS.uploadDutyCyclePercent
      ?? DEFAULT_UPLOAD_DUTY_CYCLE_PERCENT,
    );
    const uploadDutyCyclePercent = Number.isFinite(requestedDutyCycle) && requestedDutyCycle > 0
      ? Math.min(MAX_UPLOAD_DUTY_CYCLE_PERCENT, requestedDutyCycle)
      : DEFAULT_UPLOAD_DUTY_CYCLE_PERCENT;
    const deviceUploadDutyCycleCeilingPercent = deviceDutyCycleCeiling(
      navigatorHints.deviceMemory,
      navigatorHints.hardwareConcurrency,
      uploadDutyCyclePercent,
    );
    const now = typeof settings.now === "function"
      ? settings.now
      : () => (root.performance && typeof root.performance.now === "function" ? root.performance.now() : Date.now());
    const sleep = typeof settings.sleep === "function"
      ? settings.sleep
      : (durationMs) => new Promise((resolve) => setTimeout(resolve, durationMs));
    const pageIsHidden = () => Boolean(visibilityDocument && (
      visibilityDocument.visibilityState === "hidden" || visibilityDocument.hidden === true
    ));
    const maxFiles = configuredLimit(
      settings.maxFiles ?? PUBLIC_LIMITS.uploadMaxFiles,
      MAX_QUEUE_FILES,
      MAX_QUEUE_FILES,
    );
    const maxBytes = configuredLimit(
      settings.maxBytes ?? PUBLIC_LIMITS.uploadMaxBytes,
      MAX_QUEUE_BYTES,
      MAX_QUEUE_BYTES,
    );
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
    let lastProgressEmit = 0;
    let progressEmitTimer = null;
    let orderRevision = 0;
    let effectiveUploadDutyCyclePercent = deviceUploadDutyCycleCeilingPercent;
    let lastEventLoopLagMs = 0;
    let lastDutyCycleAdjustmentPercent = 0;
    let responsiveSleepMsSinceRecovery = 0;
    let responsiveSleepMsSinceChunkRecovery = 0;
    let restoredSession = false;
    let expectedDestinationFingerprint = null;
    let activeDestinationFingerprint = null;
    let destinationFingerprintConfirmed = true;

    function snapshotItem(item) {
      const terminal = item.status === "done" || item.status === "duplicate" || item.status === "rejected";
      return {
        id: item.id,
        relativePath: item.relativePath,
        size: item.size,
        mimeType: item.mimeType,
        sourceAttached: Boolean(item.file),
        lastModified: item.lastModified,
        status: item.status,
        offset: item.offset,
        requiresRemoteVerification: !terminal && (
          Boolean(item.lastAttempt && (
            item.lastAttempt.end === item.lastAttempt.start
            || item.resumeVerifiedOffset !== item.lastAttempt.end
          ))
          || (item.offset > 0 && item.resumeVerifiedOffset !== item.offset)
        ),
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
        crossTabLockAvailable: mediaLockIsSupported(lockManager),
        activeCount: activeItemId ? 1 : 0,
        chunkSize,
        chunkSizeCeiling,
        uploadDutyCyclePercent,
        deviceUploadDutyCycleCeilingPercent,
        effectiveUploadDutyCyclePercent,
        lastEventLoopLagMs,
        lastDutyCycleAdjustmentPercent,
        maxFiles,
        maxBytes,
        orderRevision,
        queuedFiles: entries.filter((item) => item.status !== "duplicate" && item.status !== "rejected").length,
        queuedBytes: entries.reduce((total, item) => total + (item.status === "duplicate" || item.status === "rejected" ? 0 : item.size), 0),
      };
    }

    function emit() {
      if (progressEmitTimer !== null) {
        clearTimeout(progressEmitTimer);
        progressEmitTimer = null;
      }
      lastProgressEmit = Date.now();
      onChange(getItems(), getState());
    }

    function emitProgress() {
      const waitMs = PROGRESS_EMIT_INTERVAL_MS - (Date.now() - lastProgressEmit);
      if (waitMs <= 0) {
        lastProgressEmit = Date.now();
        onChange(getItems(), getState());
        return;
      }
      if (progressEmitTimer === null) {
        progressEmitTimer = setTimeout(() => {
          progressEmitTimer = null;
          lastProgressEmit = Date.now();
          onChange(getItems(), getState());
        }, waitMs);
      }
    }

    function checkpoint(reason, item) {
      try {
        // This is deliberately synchronous: callers can persist the attempt
        // before the corresponding PUT/PATCH starts. A failed checkpoint is
        // reported to the UI, but does not stop work already selected by the
        // user in this tab.
        if (item) {
          return onCheckpoint(reason, getSessionItemManifest(item), { itemOnly: true }) !== false;
        }
        return onCheckpoint(reason, getSessionManifest()) !== false;
      } catch (error) {
        return false;
      }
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
      const inputs = files && typeof files[Symbol.iterator] === "function" ? files : [];
      const seen = new Set(entries.map((item) => item.relativePath).filter(Boolean));
      const added = [];
      let totalQueuedBytes = entries.reduce((total, item) => total + (item.status === "duplicate" || item.status === "rejected" ? 0 : item.size), 0);
      let omittedByFileLimit = 0;
      let rejectedByByteLimit = 0;
      let inputIndex = 0;
      const inputLength = Number.isSafeInteger(Number(files && files.length)) ? Number(files.length) : null;
      for (const file of inputs) {
        if (entries.length >= maxFiles) {
          if (inputLength !== null) {
            omittedByFileLimit += Math.max(1, inputLength - inputIndex);
            break;
          }
          omittedByFileLimit += 1;
          inputIndex += 1;
          continue;
        }
        const checked = validateFile(file);
        const size = Number.isSafeInteger(Number(file && file.size)) && Number(file.size) >= 0 ? Number(file.size) : 0;
        const duplicate = !checked.error && seen.has(checked.relativePath);
        if (!checked.error) seen.add(checked.relativePath);
        const exceedsByteLimit = !checked.error && !duplicate && size > maxBytes - totalQueuedBytes;
        if (exceedsByteLimit) rejectedByByteLimit += 1;
        const error = checked.error || (duplicate
          ? "Chemin déjà présent dans la sélection; fichier ignoré."
          : (exceedsByteLimit ? "Le plafond total de la file serait dépassé; ce fichier a été refusé." : ""));
        const item = {
          id: "upload-" + nextId++,
          file: error ? null : file || null,
          relativePath: checked.relativePath,
          size,
          mimeType: checked.mimeType,
          lastModified: file && Number.isSafeInteger(Number(file.lastModified)) && Number(file.lastModified) >= 0
            ? Number(file.lastModified)
            : null,
          status: checked.error || exceedsByteLimit ? "rejected" : (duplicate ? "duplicate" : "queued"),
          error,
          offset: 0,
          lastAttempt: null,
          resumeVerifiedOffset: 0,
          derivedResumeRange: false,
          startedInSession: false,
          destinationGrantId: "",
          emptyFileSent: false,
          order: entries.length,
        };
        entries.push(item);
        added.push(item);
        if (item.status === "queued") totalQueuedBytes += item.size;
        inputIndex += 1;
      }

      if (added.length) {
        entries.sort((left, right) => comparePaths(left.relativePath, right.relativePath) || left.order - right.order);
        orderRevision += 1;
        checkpoint("enqueue");
      }
      emit();
      const result = added.map(snapshotItem);
      Object.defineProperty(result, "limitInfo", {
        value: { omittedByFileLimit, rejectedByByteLimit, maxFiles, maxBytes },
        enumerable: false,
      });
      return result;
    }

    function serializeSessionItem(item) {
      const persistedStatuses = new Set(["queued", "paused", "needs-review", "done", "duplicate", "rejected"]);
      const status = persistedStatuses.has(item.status) ? item.status : "needs-review";
      return {
        relativePath: item.relativePath,
        size: item.size,
        lastModified: Number.isSafeInteger(item.lastModified) && item.lastModified >= 0 ? item.lastModified : null,
        mimeType: item.mimeType,
        status,
        offset: item.offset,
        lastAttempt: item.lastAttempt && !item.derivedResumeRange
          ? { start: item.lastAttempt.start, end: item.lastAttempt.end }
          : null,
      };
    }

    function sessionManifest(fingerprint, items) {
      return {
        version: 1,
        updatedAt: Date.now(),
        destinationFingerprint: typeof fingerprint === "string" && fingerprint ? fingerprint : null,
        items,
      };
    }

    function sessionDestinationFingerprint(candidate) {
      if (restoredSession && !destinationFingerprintConfirmed) {
        // Keep only the original hash bound to the restored manifest until
        // the user reauthorizes and the selected grant matches it.
        return typeof expectedDestinationFingerprint === "string" && expectedDestinationFingerprint
          ? expectedDestinationFingerprint
          : null;
      }
      if (typeof candidate === "string" && candidate) return candidate;
      if (typeof activeDestinationFingerprint === "string" && activeDestinationFingerprint) {
        return activeDestinationFingerprint;
      }
      // This is retained only as hash metadata while a restored destination
      // grant is unverified. It never flips destinationFingerprintConfirmed.
      if (typeof expectedDestinationFingerprint === "string" && expectedDestinationFingerprint) {
        return expectedDestinationFingerprint;
      }
      return null;
    }

    function getSessionItemManifest(itemOrId) {
      const item = typeof itemOrId === "string"
        ? entries.find((entry) => entry.id === itemOrId)
        : entries.find((entry) => entry === itemOrId || (itemOrId && entry.id === itemOrId.id));
      if (!item) return null;
      return sessionManifest(sessionDestinationFingerprint(), [serializeSessionItem(item)]);
    }

    function getSessionManifest(destinationFingerprint) {
      const fingerprint = sessionDestinationFingerprint(destinationFingerprint);
      return sessionManifest(fingerprint, entries.map(serializeSessionItem));
    }

    function restoreSessionManifest(manifest) {
      if (running || entries.length) return { ok: false, reason: "La file en mémoire n’est pas vide." };
      if (!manifest || typeof manifest !== "object" || manifest.version !== 1 || !Array.isArray(manifest.items)) {
        return { ok: false, reason: "Le manifeste de reprise n’est pas valide." };
      }
      if (manifest.items.length > maxFiles || manifest.items.length > MAX_QUEUE_FILES) {
        return { ok: false, reason: "Le manifeste dépasse la limite de fichiers de la file." };
      }
      const fingerprint = manifest.destinationFingerprint;
      if (fingerprint !== null && (typeof fingerprint !== "string" || !/^[a-f0-9]{64}$/.test(fingerprint))) {
        return { ok: false, reason: "L’identité de destination du manifeste n’est pas valide." };
      }

      const statuses = new Set(["queued", "paused", "needs-review", "done", "duplicate", "rejected"]);
      const paths = new Set();
      const restored = [];
      let totalBytes = 0;
      let restoredNextId = nextId;
      for (let index = 0; index < manifest.items.length; index += 1) {
        const source = manifest.items[index];
        if (!source || typeof source !== "object") return { ok: false, reason: "Une entrée du manifeste n’est pas valide." };
        const relativePath = safeRelativePath(source.relativePath);
        const size = source.size;
        const offset = source.offset;
        const status = source.status;
        const lastModified = source.lastModified;
        const mimeType = source.mimeType;
        if (
          !relativePath
          || relativePath !== source.relativePath
          || paths.has(relativePath)
          || !Number.isSafeInteger(size)
          || size < 0
          || size > maxBytes
          || !Number.isSafeInteger(offset)
          || offset < 0
          || offset > size
          || (lastModified !== null && (!Number.isSafeInteger(lastModified) || lastModified < 0))
          || typeof mimeType !== "string"
          || mimeType.length > 255
          || !statuses.has(status)
        ) return { ok: false, reason: "Les chemins, tailles, types ou états du manifeste ne sont pas valides." };

        let lastAttempt = null;
        let derivedResumeRange = false;
        if (source.lastAttempt !== null) {
          if (!source.lastAttempt || typeof source.lastAttempt !== "object") {
            return { ok: false, reason: "Le dernier intervalle du manifeste n’est pas valide." };
          }
          const start = source.lastAttempt.start;
          const end = source.lastAttempt.end;
          if (
            !Number.isSafeInteger(start)
            || !Number.isSafeInteger(end)
            || start < 0
            || end < start
            || end > size
            || end - start > MAX_CHUNK_BYTES
            || (offset !== start && offset !== end)
          ) return { ok: false, reason: "Le dernier intervalle du manifeste ne correspond pas à sa progression." };
          lastAttempt = { start, end };
        }
        if (offset > 0 && status !== "done" && !lastAttempt) {
          lastAttempt = {
            start: Math.max(0, offset - MAX_RANGE_COMPARE_PART_BYTES),
            end: offset,
          };
          derivedResumeRange = true;
        }
        if (status === "done" && offset !== size) {
          return { ok: false, reason: "Une entrée terminée n’a pas une progression complète." };
        }

        paths.add(relativePath);
        if (status !== "duplicate" && status !== "rejected") {
          totalBytes += size;
          if (!Number.isSafeInteger(totalBytes) || totalBytes > maxBytes) {
            return { ok: false, reason: "Le manifeste dépasse le plafond cumulé de la file." };
          }
        }
        const terminal = status === "done" || status === "duplicate" || status === "rejected";
        restored.push({
          id: "upload-" + restoredNextId++,
          file: null,
          relativePath,
          size,
          mimeType,
          lastModified,
          status: terminal ? status : "needs-review",
          error: terminal ? "" : "Sélectionnez à nouveau la source exacte avant toute reprise.",
          offset,
          lastAttempt,
          resumeVerifiedOffset: null,
          derivedResumeRange,
          startedInSession: offset > 0 || Boolean(lastAttempt),
          destinationGrantId: "",
          emptyFileSent: status === "done" && size === 0,
          order: index,
        });
      }

      if (
        fingerprint === null
        && restored.some((item) => item.status !== "done" && (item.offset > 0 || item.lastAttempt !== null))
      ) {
        return { ok: false, reason: "Une reprise partielle exige l’empreinte de destination d’origine." };
      }

      entries.push(...restored);
      nextId = restoredNextId;
      expectedDestinationFingerprint = fingerprint;
      activeDestinationFingerprint = null;
      destinationFingerprintConfirmed = false;
      restoredSession = true;
      orderRevision += 1;
      emit();
      return { ok: true, restored: restored.length };
    }

    function attachReselectedFiles(files) {
      const inputs = files && typeof files[Symbol.iterator] === "function" ? Array.from(files) : [];
      const candidates = new Map();
      for (const file of inputs) {
        const checked = validateFile(file);
        if (checked.error) continue;
        const list = candidates.get(checked.relativePath) || [];
        list.push({ file, checked });
        candidates.set(checked.relativePath, list);
      }

      const result = { matched: 0, missing: 0, mismatched: 0, ambiguous: 0, extras: 0 };
      const accounted = new Set();
      for (const item of entries) {
        if (["done", "duplicate", "rejected"].includes(item.status)) continue;
        const matches = candidates.get(item.relativePath) || [];
        for (const candidate of matches) accounted.add(candidate.file);
        if (!matches.length) {
          item.file = null;
          item.status = "needs-review";
          item.error = "La source n’a pas été retrouvée dans la sélection; aucune reprise n’est possible.";
          result.missing += 1;
          continue;
        }
        if (matches.length !== 1) {
          item.file = null;
          item.status = "needs-review";
          item.error = "Plusieurs sources partagent ce chemin; la reprise est bloquée.";
          result.ambiguous += 1;
          continue;
        }

        const candidate = matches[0];
        const modified = Number.isSafeInteger(Number(candidate.file.lastModified)) && Number(candidate.file.lastModified) >= 0
          ? Number(candidate.file.lastModified)
          : null;
        if (
          candidate.checked.relativePath !== item.relativePath
          || Number(candidate.file.size) !== item.size
          || candidate.checked.mimeType !== item.mimeType
          || (item.lastModified !== null && modified !== item.lastModified)
        ) {
          item.file = null;
          item.status = "needs-review";
          item.error = "Le chemin, la taille, la date ou le type diffère de la source initiale; la reprise est bloquée.";
          result.mismatched += 1;
          continue;
        }

        item.file = candidate.file;
        item.startedInSession = item.offset > 0 || Boolean(item.lastAttempt);
        const requiresRemoteVerification = item.offset > 0 || Boolean(item.lastAttempt);
        item.status = requiresRemoteVerification ? "needs-review" : "queued";
        item.error = requiresRemoteVerification
          ? "Source réattachée. Vérifiez le dernier bloc distant avant de reprendre."
          : "";
        result.matched += 1;
      }
      result.extras = inputs.filter((file) => !accounted.has(file)).length;
      if (result.matched || result.missing || result.mismatched || result.ambiguous) {
        checkpoint("source-reselected");
        emit();
      }
      return result;
    }

    function confirmDestinationFingerprint(fingerprint) {
      const normalized = typeof fingerprint === "string" && fingerprint ? fingerprint : null;
      if (normalized !== null && !/^[a-f0-9]{64}$/.test(normalized)) return false;
      const partial = entries.some((item) => (item.offset > 0 || item.lastAttempt || item.startedInSession) && item.status !== "done");
      if (restoredSession && expectedDestinationFingerprint !== null && normalized !== expectedDestinationFingerprint) {
        destinationFingerprintConfirmed = false;
        return false;
      }
      if (restoredSession && expectedDestinationFingerprint === null && partial) {
        destinationFingerprintConfirmed = false;
        return false;
      }
      activeDestinationFingerprint = normalized;
      if (expectedDestinationFingerprint === null) expectedDestinationFingerprint = normalized;
      destinationFingerprintConfirmed = true;
      checkpoint("destination-selected");
      return true;
    }

    function discardSession() {
      if (running || retrying) return false;
      entries.length = 0;
      folderCache.clear();
      restoredSession = false;
      expectedDestinationFingerprint = null;
      activeDestinationFingerprint = null;
      destinationFingerprintConfirmed = true;
      currentGrant = null;
      nextId = 1;
      orderRevision += 1;
      emit();
      return true;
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
      const normalizeListing = (listing) => {
        if (!listing || !Array.isArray(listing.files) || !Array.isArray(listing.subFolders)) {
          throw new Error("Peergos n’a pas renvoyé un listing de dossier vérifiable.");
        }
        return { files: new Set(listing.files), subFolders: new Set(listing.subFolders) };
      };
      if (!key) {
        const result = normalizeListing(await client.listUploadFolder(grant, ""));
        folderCache.set("", result);
        return result;
      }

      const segments = key.split("/");
      let parentPath = "";
      let parentListing = await listRemoteFolder(grant, "");
      for (const segment of segments) {
        if (parentListing.files.has(segment)) {
          throw new Error("Un fichier occupe un segment du chemin de destination. Aucun nouvel envoi ne sera démarré.");
        }
        if (!parentListing.subFolders.has(segment)) {
          const absent = { files: new Set(), subFolders: new Set() };
          folderCache.set(key, absent);
          return absent;
        }

        const childPath = parentPath ? parentPath + "/" + segment : segment;
        let childResponse;
        try {
          childResponse = await client.listUploadFolder(grant, childPath);
        } catch (error) {
          throw new Error("Un dossier Peergos annoncé ne peut pas être vérifié. Aucun nouvel envoi ne sera démarré.");
        }
        parentListing = normalizeListing(childResponse);
        folderCache.set(childPath, parentListing);
        parentPath = childPath;
      }

      return parentListing;
    }

    async function remoteFileExists(grant, relativePath) {
      if (customCheckRemote) return Boolean(await customCheckRemote(grant, relativePath));
      const segments = relativePath.split("/");
      const name = segments.pop();
      const parent = segments.join("/");
      const listing = await listRemoteFolder(grant, parent);
      return listing.files.has(name) || listing.subFolders.has(name);
    }

    function invalidateRemoteFileListing(relativePath) {
      const segments = relativePath.split("/");
      segments.pop();
      for (let index = 0; index <= segments.length; index += 1) {
        folderCache.delete(segments.slice(0, index).join("/"));
      }
    }

    async function paceAfterUploadStep(activeDurationMs) {
      // Timer wake delay is an event-loop responsiveness signal, not CPU
      // measurement. Recompute the remaining target after every actual wake.
      const paceStartedAt = now();
      while (!pauseRequested) {
        const desiredWaitMs = activeDurationMs * (100 / effectiveUploadDutyCyclePercent - 1);
        const elapsedWaitMs = Math.max(0, now() - paceStartedAt);
        const remainingMs = Math.max(0, desiredWaitMs - elapsedWaitMs);
        if (remainingMs <= 0) break;
        const sliceMs = Math.min(PACING_SLICE_MS, remainingMs);
        const hiddenBeforeSleep = pageIsHidden();
        const sleepStartedAt = now();
        await sleep(sliceMs);
        const actualSleepMs = Math.max(0, now() - sleepStartedAt);
        if (hiddenBeforeSleep || pageIsHidden()) {
          // Background timer throttling is expected and cannot identify event-loop pressure.
          // Do not change adaptive limits or count this interval toward recovery.
          emitProgress();
          continue;
        }
        lastEventLoopLagMs = Math.max(0, actualSleepMs - sliceMs);
        const previousDutyCyclePercent = effectiveUploadDutyCyclePercent;
        const previousChunkSize = chunkSize;
        if (lastEventLoopLagMs > EVENT_LOOP_LAG_REDUCTION_THRESHOLD_MS) {
          effectiveUploadDutyCyclePercent = Math.max(1, effectiveUploadDutyCyclePercent / 2);
          const minimumChunkSize = Math.min(MIN_ADAPTIVE_CHUNK_BYTES, chunkSizeCeiling);
          const reducedChunkSize = Math.floor(chunkSize / 2 / MIN_ADAPTIVE_CHUNK_BYTES)
            * MIN_ADAPTIVE_CHUNK_BYTES;
          chunkSize = Math.max(minimumChunkSize, reducedChunkSize);
          responsiveSleepMsSinceRecovery = 0;
          responsiveSleepMsSinceChunkRecovery = 0;
        } else if (lastEventLoopLagMs <= EVENT_LOOP_LAG_RECOVERY_THRESHOLD_MS) {
          responsiveSleepMsSinceRecovery += actualSleepMs;
          responsiveSleepMsSinceChunkRecovery += actualSleepMs;
          if (responsiveSleepMsSinceRecovery >= DUTY_CYCLE_RECOVERY_INTERVAL_MS) {
            effectiveUploadDutyCyclePercent = Math.min(
              deviceUploadDutyCycleCeilingPercent,
              effectiveUploadDutyCyclePercent + DUTY_CYCLE_RECOVERY_STEP_PERCENT,
            );
            responsiveSleepMsSinceRecovery -= DUTY_CYCLE_RECOVERY_INTERVAL_MS;
          }
          if (responsiveSleepMsSinceChunkRecovery >= DUTY_CYCLE_RECOVERY_INTERVAL_MS) {
            chunkSize = Math.min(chunkSizeCeiling, chunkSize + CHUNK_RECOVERY_STEP_BYTES);
            responsiveSleepMsSinceChunkRecovery -= DUTY_CYCLE_RECOVERY_INTERVAL_MS;
          }
        } else {
          responsiveSleepMsSinceRecovery = 0;
          responsiveSleepMsSinceChunkRecovery = 0;
        }
        if (effectiveUploadDutyCyclePercent !== previousDutyCyclePercent) {
          lastDutyCycleAdjustmentPercent = effectiveUploadDutyCyclePercent - previousDutyCyclePercent;
        }
        if (
          effectiveUploadDutyCyclePercent !== previousDutyCyclePercent
          || chunkSize !== previousChunkSize
        ) {
          emit();
        } else {
          emitProgress();
        }
      }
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
      await cancelResponseBody(response);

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

      const rawLength = blockResponse.headers && blockResponse.headers.get("Content-Length");
      const declaredLength = rawLength === null || rawLength === undefined ? null : Number(rawLength);
      if (
        (Number.isSafeInteger(declaredLength) && declaredLength !== blockLength)
        || blockLength > MAX_CHUNK_BYTES
      ) {
        await cancelResponseBody(blockResponse);
        return { state: "unknown", message: "La taille de la plage reçue est incohérente ou dépasse 1 Mio; aucune reprise automatique n’a été faite." };
      }

      try {
        if (!await compareRangeStreams(blockResponse, item.file, attempt.start, attempt.end)) {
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

    async function probeRange(grant, item, attempt) {
      if (customRangeProbe) return customRangeProbe(grant, item, attempt);
      return defaultRangeProbe(grant, item, attempt);
    }

    async function verifyPreviousRemoteTail(grant, item, offset) {
      if (!Number.isSafeInteger(offset) || offset <= 0) return { state: "committed", offset: 0 };
      const start = Math.max(0, offset - MAX_RANGE_COMPARE_PART_BYTES);
      const result = await probeRange(grant, item, { start, end: offset });
      if (result.state === "committed" && result.offset === offset) return result;
      return {
        state: "unknown",
        message: result.message || "Le dernier bloc déjà présent ne correspond pas à la source; aucune reprise n’a été faite.",
      };
    }

    async function uploadItem(grant, item) {
      if (!item.file || typeof item.file.slice !== "function") {
        item.status = "needs-review";
        item.error = "Sélectionnez à nouveau la source exacte avant tout envoi.";
        emit();
        return false;
      }
      if (item.offset === 0 && item.lastAttempt) {
        item.status = "needs-review";
        item.error = "Une tentative précédente reste incertaine. Vérifiez son état dans Peergos avant tout nouvel envoi.";
        emit();
        return false;
      }
      if (item.offset > 0 && item.resumeVerifiedOffset !== item.offset) {
        item.status = "needs-review";
        item.error = "La progression n’a pas de plage distante vérifiable; la reprise est bloquée.";
        emit();
        return false;
      }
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
          item.file = null;
          item.error = "Un fichier ou dossier de ce nom existe déjà dans Peergos; aucun remplacement n’a été demandé.";
          emit();
          return true;
        }
        item.resumeVerifiedOffset = 0;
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
          item.error = "Un bloc dépasse la taille maximale de 1 Mio.";
          emit();
          return false;
        }

        item.lastAttempt = { start, end, method };
        item.derivedResumeRange = false;
        activeItemId = item.id;
        const uploadStepStartedAt = now();
        let response;
        try {
          const url = client.uploadFileUrl(grant, item.relativePath);
          checkpoint("upload-attempt", item);
          emitProgress();
          response = await fetchImpl(url, { method, headers, body: chunk });
        } catch (error) {
          item.status = "needs-review";
          item.error = "La connexion a été interrompue pendant l’envoi. L’état distant est incertain; vérifiez-le dans Peergos avant toute reprise.";
          activeItemId = null;
          emit();
          return false;
        }
        await cancelResponseBody(response);
        const uploadStepDurationMs = Math.max(0, now() - uploadStepStartedAt);
        activeItemId = null;

        if (response.status === 409) {
          item.status = "duplicate";
          item.file = null;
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
        item.resumeVerifiedOffset = end;
        item.emptyFileSent = item.size === 0;
        item.status = "uploading";
        rememberCreatedFile(item.relativePath);
        emitProgress();

        if (pauseRequested) {
          item.status = "paused";
          emit();
          return false;
        }
        await paceAfterUploadStep(uploadStepDurationMs);
        if (pauseRequested) {
          item.status = "paused";
          emit();
          return false;
        }
      }

      item.status = "done";
      item.error = "";
      item.file = null;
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
      if (restoredSession && !destinationFingerprintConfirmed) {
        const error = new Error("Confirmez exactement le même dossier Peergos avant toute reprise.");
        for (const item of entries) {
          if (item.status !== "done" && item.status !== "duplicate" && item.status !== "rejected") {
            item.status = "needs-review";
            item.error = error.message;
          }
        }
        emit();
        return Promise.reject(error);
      }
      const missingSource = entries.find((item) => ["queued", "paused"].includes(item.status) && !item.file);
      if (missingSource) {
        missingSource.status = "needs-review";
        missingSource.error = "Sélectionnez à nouveau la source exacte avant de démarrer la file.";
        emit();
        return Promise.reject(new Error(missingSource.error));
      }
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
      let callbackEntered = false;
      runPromise = runWithMediaResourceLock(async () => {
        callbackEntered = true;
        await processQueue(grant);
      }, lockManager)
        .catch((error) => {
          if (!callbackEntered) throw error;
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
      if (retrying) return false;
      const index = entries.findIndex((item) => item.id === id);
      if (index < 0) return false;
      const item = entries[index];
      if (running && item.status !== "queued") return false;
      const removable = item.status === "done"
        || (item.offset === 0 && !item.lastAttempt && ["queued", "rejected", "duplicate", "failed"].includes(item.status));
      if (!removable || activeItemId === item.id) return false;
      entries.splice(index, 1);
      orderRevision += 1;
      checkpoint("remove");
      emit();
      return true;
    }

    async function retry(id, selectedGrant) {
      if (running || retrying) return false;
      const item = entries.find((entry) => entry.id === id);
      if (!item || (item.status !== "failed" && item.status !== "needs-review" && item.status !== "paused")) return false;
      if (selectedGrant !== undefined) {
        if (!validWritableGrant(selectedGrant)) {
          item.status = "needs-review";
          item.error = "Choisissez à nouveau un dossier Peergos avec écriture avant de réessayer.";
          emit();
          return false;
        }
        if (currentGrant && currentGrant.grantId !== selectedGrant.grantId) folderCache.clear();
        currentGrant = selectedGrant;
      }
      if (restoredSession && !destinationFingerprintConfirmed) {
        item.status = "needs-review";
        item.error = "Confirmez exactement le même dossier Peergos avant toute reprise.";
        emit();
        return false;
      }
      if (!item.file || typeof item.file.slice !== "function") {
        item.status = "needs-review";
        item.error = "Sélectionnez à nouveau la source exacte avant de vérifier ou reprendre.";
        emit();
        return false;
      }
      if (item.offset > 0 && !item.lastAttempt) {
        item.lastAttempt = {
          start: Math.max(0, item.offset - MAX_RANGE_COMPARE_PART_BYTES),
          end: item.offset,
        };
        item.derivedResumeRange = true;
      }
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

      const previousStatus = item.status;
      retrying = true;
      running = true;
      pauseRequested = false;
      stopRequested = false;
      let callbackEntered = false;
      runPromise = runWithMediaResourceLock(async () => {
        callbackEntered = true;
        item.status = "checking";
        item.error = "";
        emit();
        try {
          if (item.lastAttempt) {
            const result = await probeRemote(currentGrant, item);
            if (item.derivedResumeRange) {
              if (result.state !== "committed" || result.offset !== item.offset) {
                item.status = "needs-review";
                item.error = result.message || "La plage distante ne confirme pas exactement la progression; aucune reprise n’a été faite.";
                emit();
                return false;
              }
              item.resumeVerifiedOffset = item.offset;
              if (item.offset === item.size) {
                item.status = "done";
                item.error = "";
                item.file = null;
                emit();
                return true;
              }
            } else if (result.state === "missing" && item.lastAttempt.start === 0) {
              invalidateRemoteFileListing(item.relativePath);
              item.offset = 0;
              item.lastAttempt = null;
              item.startedInSession = false;
              item.resumeVerifiedOffset = 0;
            } else if (result.state === "unwritten" && result.remoteSize === item.lastAttempt.start) {
              if (item.lastAttempt.start === 0) {
                invalidateRemoteFileListing(item.relativePath);
                const exists = await remoteFileExists(currentGrant, item.relativePath);
                if (exists) {
                  item.status = "duplicate";
                  item.file = null;
                  item.error = "Un fichier ou dossier vide existe déjà dans Peergos; aucun remplacement n’a été demandé.";
                  emit();
                  return false;
                }
                item.startedInSession = false;
                item.resumeVerifiedOffset = 0;
              } else {
                const previous = await verifyPreviousRemoteTail(currentGrant, item, item.lastAttempt.start);
                if (previous.state !== "committed") {
                  item.status = "needs-review";
                  item.error = previous.message || "Le dernier bloc distant ne correspond pas à la source; aucune reprise n’a été faite.";
                  emit();
                  return false;
                }
                item.startedInSession = true;
                item.resumeVerifiedOffset = item.lastAttempt.start;
              }
              item.offset = item.lastAttempt.start;
              if (item.offset === 0) item.lastAttempt = null;
            } else if (result.state === "committed" && result.offset === item.lastAttempt.end) {
              item.offset = result.offset;
              item.resumeVerifiedOffset = result.offset;
              if (item.offset === item.size) {
                item.status = "done";
                item.error = "";
                item.file = null;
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
          await processQueue(currentGrant);
          return item.status === "done";
        } catch (error) {
          item.status = "failed";
          item.error = error && error.message ? error.message : "Le fichier distant n’a pas pu être vérifié.";
          emit();
          return false;
        }
      }, lockManager)
        .catch((error) => {
          if (callbackEntered) item.status = "failed";
          else item.status = previousStatus;
          item.error = error && error.message ? error.message : MEDIA_LOCK_UNAVAILABLE_MESSAGE;
          emit();
          return false;
        })
        .finally(() => {
          retrying = false;
          activeItemId = null;
          running = false;
          runPromise = null;
          emit();
        });
      return runPromise;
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
      getSessionManifest,
      getSessionItemManifest,
      restoreSessionManifest,
      attachReselectedFiles,
      confirmDestinationFingerprint,
      discardSession,
    });
  }

  root.MediaUploadQueue = Object.freeze({
    MAX_CHUNK_BYTES,
    MEDIA_RESOURCE_LOCK_NAME,
    runWithMediaResourceLock,
    safeRelativePath,
    relativePathFor,
    validateFile,
    deviceDutyCycleCeiling,
    deviceUploadChunkSize,
    createQueue,
  });
})(window);
