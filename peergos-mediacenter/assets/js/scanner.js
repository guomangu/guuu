(function (root) {
  "use strict";

  const VIDEO = new Set(["mp4", "webm", "mkv", "mov", "avi", "m4v"]);
  const AUDIO = new Set(["mp3", "flac", "ogg", "m4a", "aac", "wav", "opus", "m4b"]);
  const MAX_DEPTH = 12;
  const MAX_DIRECTORIES = 5000;
  const MAX_ITEMS = 10000;
  const MAX_SEASON_NUMBERS = 256;
  const MIB = 1024 * 1024;
  const MAX_METADATA_SCAN_BYTES = 32 * MIB;
  const METADATA_SCAN_CAPS = Object.freeze({ unknown: 8 * MIB, low: 8 * MIB, moderate: 16 * MIB, high: 24 * MIB, veryHigh: 32 * MIB });
  const MAX_METADATA_FILE_BYTES = 4 * MIB;
  const MAX_AUDIO_TAG_SCAN_BYTES = 32 * MIB;
  const AUDIO_TAG_PREFIX_BYTES = 65536;

  function extension(filename) {
    const dot = filename.lastIndexOf(".");
    return dot < 0 ? "" : filename.slice(dot + 1).toLowerCase();
  }

  function joinPath(parent, child) {
    return parent ? parent + "/" + child : child;
  }

  // Grant IDs identify capabilities, and selecting the same folder again can
  // produce a new one. Only well-formed absolute paths may identify a folder
  // across grants. Preserve case and Unicode exactly as Peergos supplies them.
  function absoluteGrantPath(value) {
    if (typeof value !== "string" || value.length > 8192 || !value.startsWith("/")) return null;
    const path = value.endsWith("/") ? value.slice(0, -1) : value;
    const segments = path.slice(1).split("/");
    if (!segments.length || segments.some((segment) => !segment || segment.startsWith(".")
      || /[\\\u0000-\u001f\u007f]/.test(segment))) return null;
    return path;
  }

  function absoluteFolderPath(rootPath, relativePath) {
    if (!rootPath) return null;
    if (!relativePath) return rootPath;
    const segments = relativePath.split("/");
    if (segments.some((segment) => !segment || segment.startsWith(".")
      || /[\\\u0000-\u001f\u007f]/.test(segment))) return null;
    return rootPath + "/" + relativePath;
  }

  function incompleteScan(reason) {
    const error = new Error(reason);
    error.code = "MEDIA_SCAN_INCOMPLETE";
    return error;
  }

  function folderReadError(error) {
    if (error && error.code === "MEDIA_DIRECTORY_TOO_LARGE" && typeof error.message === "string") {
      return incompleteScan(error.message);
    }
    return incompleteScan("Scan partiel non sauvegardé : un dossier n’a pas pu être lu. Vérifiez son accès puis réessayez.");
  }

  function scanLimitError(limit) {
    return incompleteScan("Scan partiel non sauvegardé : la limite de sécurité " + limit + " a été atteinte. Réessayez avec un dossier moins profond ou un périmètre plus restreint.");
  }

  function getMetadataScanBudget(memoryGiB) {
    const observedMemory = memoryGiB === undefined
      ? (root.navigator && Number.isFinite(root.navigator.deviceMemory) ? root.navigator.deviceMemory : null)
      : (Number.isFinite(memoryGiB) ? memoryGiB : null);
    const profile = observedMemory === null
      ? "unknown"
      : observedMemory <= 2 ? "low"
        : observedMemory <= 4 ? "moderate"
          : observedMemory <= 8 ? "high" : "veryHigh";
    return Math.min(METADATA_SCAN_CAPS[profile], MAX_METADATA_SCAN_BYTES);
  }

  function utf8ByteLength(value, limit) {
    let bytes = 0;
    for (let index = 0; index < value.length; index += 1) {
      const code = value.charCodeAt(index);
      if (code <= 0x7f) bytes += 1;
      else if (code <= 0x7ff) bytes += 2;
      else if (code >= 0xd800 && code <= 0xdbff && index + 1 < value.length) {
        const next = value.charCodeAt(index + 1);
        if (next >= 0xdc00 && next <= 0xdfff) {
          bytes += 4;
          index += 1;
        } else bytes += 3;
      } else bytes += 3;
      if (bytes > limit) return bytes;
    }
    return bytes;
  }

  function titleFromFilename(filename) {
    return filename.replace(/\.[^.]+$/, "").replace(/[._]+/g, " ").trim() || filename;
  }

  function cleanText(value, fallback, limit = 1000) {
    return typeof value === "string" && value.trim() ? value.trim().slice(0, limit) : (fallback || "");
  }

  function safeAudioFilename(value) {
    return typeof value === "string"
      && value.length > 0
      && value.length <= 255
      && value !== "."
      && value !== ".."
      && !/[\\/\u0000-\u001f\u007f]/.test(value)
      && AUDIO.has(extension(value));
  }

  function boundedNumber(value, minimum, maximum = Number.POSITIVE_INFINITY) {
    return typeof value === "number" && Number.isFinite(value) && value >= minimum && value <= maximum ? value : null;
  }

  function isoCalendarDate(value) {
    if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return "";
    if (value < "0001-01-01" || value > "9998-12-31") return "";
    const date = new Date(value + "T00:00:00.000Z");
    return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value ? value : "";
  }

  function metadataSource(value) {
    if (!value || value.provider !== "TMDb" || !["movie", "tv"].includes(value.mediaType)
      || !Number.isSafeInteger(value.id) || value.id < 1 || value.id > 999999999
      || typeof value.retrievedAt !== "string" || value.retrievedAt.length > 32
      || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/.test(value.retrievedAt)
      || !Number.isFinite(Date.parse(value.retrievedAt))) return null;
    return {
      provider: "TMDb", id: value.id, mediaType: value.mediaType,
      url: "https://www.themoviedb.org/" + value.mediaType + "/" + value.id,
      retrievedAt: value.retrievedAt,
    };
  }

  function seasonNumberFromFolderName(value) {
    const match = typeof value === "string" && value.trim().match(/^(?:saison|season)\s*0*(\d+)$/i);
    if (!match) return null;
    const number = Number(match[1]);
    return Number.isInteger(number) ? boundedNumber(number, 0, 9999) : null;
  }

  function emptyMetadata() {
    return {
      type: "",
      title: "",
      year: null,
      releaseDate: "",
      airDate: "",
      overview: "",
      genres: [],
      rating: null,
      durationMinutes: null,
      seasonNumber: null,
      episodeNumber: null,
      cast: [],
      videoFile: "",
      audioFile: "",
      artist: "",
      album: "",
      trackNumber: null,
      discNumber: null,
      tracks: [],
      subtitles: [],
    };
  }

  function normalizedMetadata(raw) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return emptyMetadata();
    const type = ["movie", "series", "episode", "music"].includes(raw.type) ? raw.type : "";
    return {
      type,
      title: cleanText(raw.title, "", 300),
      year: Number.isInteger(raw.year) ? boundedNumber(raw.year, 1800, 2200) : null,
      releaseDate: raw.type === "movie" ? isoCalendarDate(raw.releaseDate) : "",
      airDate: raw.type === "series" || raw.type === "episode" ? isoCalendarDate(raw.airDate) : "",
      overview: cleanText(raw.overview, "", 20000),
      genres: Array.isArray(raw.genres) ? raw.genres.filter((item) => typeof item === "string").slice(0, 30).map((item) => item.slice(0, 100)) : [],
      rating: boundedNumber(raw.rating, 0, 10),
      durationMinutes: boundedNumber(raw.durationMinutes, 0),
      // Episode numbering is optional sidecar metadata; season 0 represents specials.
      seasonNumber: Number.isInteger(raw.seasonNumber) ? boundedNumber(raw.seasonNumber, 0, 9999) : null,
      episodeNumber: Number.isInteger(raw.episodeNumber) ? boundedNumber(raw.episodeNumber, 0, 9999) : null,
      cast: Array.isArray(raw.cast) ? raw.cast.filter((item) => typeof item === "string").slice(0, 50).map((item) => item.slice(0, 200)) : [],
      videoFile: cleanText(raw.videoFile),
      audioFile: safeAudioFilename(raw.audioFile) ? raw.audioFile : "",
      artist: cleanText(raw.artist, "", 300),
      album: cleanText(raw.album, "", 300),
      trackNumber: Number.isInteger(raw.trackNumber) ? boundedNumber(raw.trackNumber, 1, 9999) : null,
      discNumber: Number.isInteger(raw.discNumber) ? boundedNumber(raw.discNumber, 1, 999) : null,
      source: metadataSource(raw.source),
      tracks: raw.type === "music" && Array.isArray(raw.tracks)
        ? (() => {
          const seen = new Set();
          return raw.tracks.slice(0, 1000).filter((entry) => {
            if (!entry || typeof entry !== "object" || Array.isArray(entry) || !safeAudioFilename(entry.audioFile) || seen.has(entry.audioFile)) return false;
            seen.add(entry.audioFile);
            return true;
          }).map((entry) => ({
            audioFile: entry.audioFile,
            title: cleanText(entry.title, titleFromFilename(entry.audioFile), 300),
            trackNumber: Number.isInteger(entry.trackNumber) ? boundedNumber(entry.trackNumber, 1, 9999) : null,
            discNumber: Number.isInteger(entry.discNumber) ? boundedNumber(entry.discNumber, 1, 999) : null,
          }));
        })()
        : [],
      subtitles: Array.isArray(raw.subtitles) ? raw.subtitles.filter((item) => item && typeof item === "object" && typeof item.file === "string").slice(0, 32).map((item) => ({
        file: cleanText(item.file, "", 255),
        lang: cleanText(item.lang, "und", 8),
        label: cleanText(item.label, cleanText(item.lang, "Sous-titres", 8), 100),
      })) : [],
    };
  }

  function indexFolderFiles(files) {
    const videoFiles = [];
    const audioFiles = [];
    const subtitleFiles = [];
    const subtitlesByName = new Map();
    let hasMetadata = false;
    let posterFile = "";
    let backdropFile = "";

    for (const file of files) {
      if (file === "metadata.json") hasMetadata = true;
      const suffix = extension(file);
      if (VIDEO.has(suffix)) videoFiles.push(file);
      if (AUDIO.has(suffix)) audioFiles.push(file);
      if (suffix === "vtt") {
        subtitleFiles.push(file);
        subtitlesByName.set(file.toLowerCase(), file);
      }
      if (!posterFile && /^poster\.(jpg|jpeg|png|webp)$/i.test(file)) posterFile = file;
      if (!backdropFile && /^backdrop\.(jpg|jpeg|png|webp)$/i.test(file)) backdropFile = file;
    }

    return { hasMetadata, videoFiles, audioFiles, subtitleFiles, subtitlesByName, posterFile, backdropFile };
  }

  function subtitleEntries(fileIndex, metadata, folderPath) {
    const declared = metadata.subtitles.map((entry) => {
      const path = entry.file;
      const name = path.split("/").pop();
      const actual = fileIndex.subtitlesByName.get(name.toLowerCase());
      if (!actual) return null;
      return {
        lang: cleanText(entry.lang, "und"),
        label: cleanText(entry.label, cleanText(entry.lang, "Sous-titres")),
        path: joinPath(folderPath, actual),
      };
    }).filter(Boolean);
    if (declared.length) return declared;
    return fileIndex.subtitleFiles.map((file) => ({
      lang: file.match(/(?:^|[_-])([a-z]{2,3})(?:[_-]|\.)/i)?.[1]?.toLowerCase() || "und",
      label: titleFromFilename(file),
      path: joinPath(folderPath, file),
    }));
  }

  function makeRecord(grantId, path, mediaFile, kind, meta, folderAssets) {
    const mediaPath = joinPath(path, mediaFile);
    const safeTitle = cleanText(meta.title, titleFromFilename(mediaFile));
    const record = {
      id: grantId + ":" + mediaPath,
      title: safeTitle,
      type: kind,
      year: meta.year,
      seasonNumber: kind === "episode" ? meta.seasonNumber : null,
      episodeNumber: kind === "episode" ? meta.episodeNumber : null,
      overview: meta.overview,
      genres: meta.genres,
      rating: meta.rating,
      durationMinutes: meta.durationMinutes,
      cast: meta.cast,
      grantId,
      relativePath: mediaPath,
      folderPath: path,
      mediaPath,
      posterPath: folderAssets.posterPath,
      backdropPath: folderAssets.backdropPath,
      videoFile: kind === "music" ? "" : mediaFile,
      subtitles: kind === "music" ? [] : folderAssets.subtitles.map((entry) => ({ ...entry })),
      children: [],
    };
    if (kind === "music") {
      record.artist = cleanText(meta.artist, "", 300);
      record.album = cleanText(meta.album || meta.title, "", 300);
      record.trackNumber = Number.isInteger(meta.trackNumber) ? boundedNumber(meta.trackNumber, 1, 9999) : null;
      record.discNumber = Number.isInteger(meta.discNumber) ? boundedNumber(meta.discNumber, 1, 999) : null;
    }
    if (kind === "movie" && meta.releaseDate) record.releaseDate = meta.releaseDate;
    if (kind === "episode" && meta.airDate) record.airDate = meta.airDate;
    if (meta.source) record.source = meta.source;
    return record;
  }

  function metadataForAudioFile(metadata, filename, tracksByFilename) {
    if (metadata.type !== "music") return metadata;
    const track = tracksByFilename.get(filename);
    if (track) return { ...metadata, ...track };
    if (metadata.tracks.length || !metadata.audioFile || metadata.audioFile !== filename) {
      return { ...metadata, title: titleFromFilename(filename), trackNumber: null, discNumber: null };
    }
    // Legacy, single-track sidecars keep their original title and numbering.
    return metadata;
  }

  async function audioMetadata(client, grantId, folderPath, filename, metadata, tracksByFilename, budget) {
    // Sidecars remain authoritative. Embedded tags fill missing fields, and
    // filenames remain available when a file has no supported tags.
    const sidecar = metadata.type && metadata.type !== "music"
      ? emptyMetadata()
      : metadataForAudioFile(metadata, filename, tracksByFilename);
    const track = tracksByFilename.get(filename);
    const declaredTitle = metadata.type === "music"
      ? (track && track.title) || (metadata.audioFile === filename ? metadata.title : "")
      : (!metadata.type ? metadata.title : "");
    let tags = {};
    const parser = root.MediaMetadata;
    if (["mp3", "flac", "m4a", "m4b", "ogg", "opus"].includes(extension(filename)) && parser && typeof parser.parseAudioTags === "function"
      && typeof client.readFilePrefix === "function" && budget.remaining > 0) {
      const limit = Math.min(AUDIO_TAG_PREFIX_BYTES, budget.remaining);
      // Reserve before reading, even on failure, to bound total network work.
      budget.remaining -= limit;
      try {
        const bytes = await client.readFilePrefix(grantId, joinPath(folderPath, filename), limit);
        tags = parser.parseAudioTags(bytes, filename) || {};
      } catch (_) { /* Missing or malformed tags must not hide a playable file. */ }
    }
    return {
      ...sidecar,
      title: cleanText(declaredTitle || tags.title || sidecar.title, titleFromFilename(filename), 300),
      artist: cleanText(sidecar.artist || tags.artist, "", 300),
      album: cleanText(sidecar.album || tags.album, "", 300),
      trackNumber: sidecar.trackNumber || tags.trackNumber || null,
      discNumber: sidecar.discNumber || tags.discNumber || null,
    };
  }

  async function readMetadata(client, grantId, path, hasMetadata, budget) {
    if (!hasMetadata) return emptyMetadata();
    if (!budget || budget.remaining <= 0) throw scanLimitError("de métadonnées cumulées");
    const suggestedFileLimit = typeof client.getMetadataFileBudget === "function"
      ? client.getMetadataFileBudget()
      : MAX_METADATA_FILE_BYTES;
    const fileLimit = Number.isSafeInteger(suggestedFileLimit) && suggestedFileLimit > 0
      ? Math.min(suggestedFileLimit, MAX_METADATA_FILE_BYTES)
      : MAX_METADATA_FILE_BYTES;
    const remainingBefore = budget.remaining;
    const requestedLimit = Math.min(fileLimit, remainingBefore);
    let text;
    try {
      text = await client.readFile(grantId, joinPath(path, "metadata.json"), { maxBytes: requestedLimit });
    } catch (error) {
      const consumedBytes = Number(error && error.bytesRead);
      if (Number.isSafeInteger(consumedBytes) && consumedBytes > 0) {
        budget.remaining = Math.max(0, remainingBefore - Math.min(consumedBytes, remainingBefore));
      }
      if (error && error.code === "MEDIA_METADATA_FILE_TOO_LARGE") {
        const reportedLimit = Number(error.limit);
        if (requestedLimit < fileLimit || (Number.isFinite(reportedLimit) && reportedLimit >= remainingBefore)) {
          throw scanLimitError("de métadonnées cumulées");
        }
      }
      // Bad or unavailable metadata should not make otherwise readable media disappear.
      return emptyMetadata();
    }
    if (typeof text !== "string") return emptyMetadata();
    const byteLength = utf8ByteLength(text, requestedLimit);
    if (byteLength > requestedLimit) {
      budget.remaining = Math.max(0, remainingBefore - Math.min(byteLength, remainingBefore));
      if (requestedLimit < fileLimit) throw scanLimitError("de métadonnées cumulées");
      return emptyMetadata();
    }
    budget.remaining -= byteLength;
    try {
      return normalizedMetadata(JSON.parse(text));
    } catch (error) {
      // Bad or unavailable metadata should not make otherwise readable media disappear.
      return emptyMetadata();
    }
  }

  async function scan(client, grants) {
    if (!client || typeof client.listFolder !== "function" || typeof client.readFile !== "function") {
      throw new TypeError("Scanner requires a Peergos client with folder and file reads");
    }
    if (!Array.isArray(grants)) throw new TypeError("Scanner grants must be an array");
    const validGrants = grants.filter((grant) => grant && typeof grant.grantId === "string" && grant.grantId && grant.stale !== true);
    if (!validGrants.length) return [];

    let directoryCount = 0;
    let itemCount = 0;
    const metadataBudget = { remaining: getMetadataScanBudget() };
    const audioTagBudget = { remaining: MAX_AUDIO_TAG_SCAN_BYTES };
    const records = [];
    const visited = new Set();
    const visitedAbsolute = new Set();
    // Visit ancestors first so a series still owns its episodes when a
    // season or episode folder was also selected independently.
    const orderedGrants = validGrants.map((grant, index) => {
      const path = absoluteGrantPath(grant.path);
      return { grant, path, depth: path ? path.split("/").length : Infinity, index };
    }).sort((left, right) => left.depth - right.depth || left.index - right.index);

    async function walk(grant, rootPath, folderPath, depth) {
      const key = JSON.stringify([grant.grantId, folderPath]);
      const absolute = absoluteFolderPath(rootPath, folderPath);
      if (visited.has(key) || (absolute && visitedAbsolute.has(absolute))) return [];
      if (depth > MAX_DEPTH) throw scanLimitError("de profondeur");
      if (directoryCount >= MAX_DIRECTORIES) throw scanLimitError("de dossiers");
      visited.add(key);
      if (absolute) visitedAbsolute.add(absolute);
      directoryCount += 1;

      let listing;
      try {
        listing = await client.listFolder(grant.grantId, folderPath);
      } catch (error) {
        // Never allow a partial tree to be mistaken for a complete catalogue.
        throw folderReadError(error);
      }
      const files = listing.files;
      const fileIndex = indexFolderFiles(files);
      const metadata = await readMetadata(client, grant.grantId, folderPath, fileIndex.hasMetadata, metadataBudget);
      const folderAssets = {
        posterPath: fileIndex.posterFile ? joinPath(folderPath, fileIndex.posterFile) : "",
        backdropPath: fileIndex.backdropFile ? joinPath(folderPath, fileIndex.backdropFile) : "",
        subtitles: subtitleEntries(fileIndex, metadata, folderPath),
      };
      const tracksByFilename = new Map(metadata.tracks.map((entry) => [entry.audioFile, entry]));
      const videoFiles = fileIndex.videoFiles;
      const audioFiles = fileIndex.audioFiles;
      const current = [];

      if (metadata.type === "series") {
        const seasonNumbers = [...new Set(listing.subFolders
          .map(seasonNumberFromFolderName)
          .filter((number) => number !== null))]
          .sort((left, right) => left - right)
          .slice(0, MAX_SEASON_NUMBERS);
        const series = {
          id: grant.grantId + ":" + (folderPath || "root"),
          title: cleanText(metadata.title, folderPath.split("/").pop() || "Séries"),
          type: "series",
          seasonNumbers,
          year: metadata.year,
          overview: metadata.overview,
          genres: metadata.genres,
          rating: metadata.rating,
          durationMinutes: metadata.durationMinutes,
          cast: metadata.cast,
          grantId: grant.grantId,
          relativePath: folderPath,
          folderPath,
          mediaPath: "",
          posterPath: folderAssets.posterPath,
          backdropPath: folderAssets.backdropPath,
          videoFile: "",
          subtitles: [],
          children: [],
        };
        if (metadata.airDate) series.airDate = metadata.airDate;
        if (metadata.source) series.source = metadata.source;
        for (const subfolder of listing.subFolders) {
          const descendants = await walk(grant, rootPath, joinPath(folderPath, subfolder), depth + 1);
          series.children.push(...descendants);
        }
        // Season folders are represented by seasonNumbers; children contain playable media records only.
        series.children = series.children.filter((item) =>
          (item.type === "episode" || item.type === "movie") && Boolean(item.mediaPath));
        current.push(series);
      } else {
        let selectedVideo = "";
        if (metadata.videoFile) selectedVideo = videoFiles.find((file) => file === metadata.videoFile) || "";
        if (metadata.type === "movie" || metadata.type === "episode") {
          selectedVideo = selectedVideo || videoFiles[0] || "";
          if (selectedVideo) {
            if (itemCount >= MAX_ITEMS) throw scanLimitError("d’éléments");
            current.push(makeRecord(grant.grantId, folderPath, selectedVideo, metadata.type, metadata, folderAssets));
            itemCount += 1;
          }
        } else {
          // A music sidecar in a mixed folder must not rename video files
          // after the album or attach the album's metadata to them.
          const videoMetadata = metadata.type === "music" ? emptyMetadata() : metadata;
          for (const file of videoFiles) {
            if (itemCount >= MAX_ITEMS) throw scanLimitError("d’éléments");
            current.push(makeRecord(grant.grantId, folderPath, file, "movie", videoMetadata, folderAssets));
            itemCount += 1;
          }
        }
        for (const file of audioFiles) {
          if (itemCount >= MAX_ITEMS) throw scanLimitError("d’éléments");
          const audioMeta = await audioMetadata(client, grant.grantId, folderPath, file, metadata, tracksByFilename, audioTagBudget);
          current.push(makeRecord(grant.grantId, folderPath, file, "music", audioMeta, folderAssets));
          itemCount += 1;
        }
        for (const subfolder of listing.subFolders) {
          const descendants = await walk(grant, rootPath, joinPath(folderPath, subfolder), depth + 1);
          current.push(...descendants);
        }
      }
      return current;
    }

    for (const { grant, path } of orderedGrants) {
      records.push(...await walk(grant, path, "", 0));
    }
    return records;
  }

  root.MediaScanner = Object.freeze({ scan });
})(window);
