(function (root) {
  "use strict";

  const VIDEO = new Set(["mp4", "webm", "mkv", "mov", "avi", "m4v"]);
  const AUDIO = new Set(["mp3", "flac", "ogg", "m4a", "aac", "wav", "opus", "m4b"]);
  const MAX_DEPTH = 12;
  const MAX_DIRECTORIES = 5000;
  const MAX_ITEMS = 10000;
  const MAX_SEASON_NUMBERS = 256;

  function extension(filename) {
    const dot = filename.lastIndexOf(".");
    return dot < 0 ? "" : filename.slice(dot + 1).toLowerCase();
  }

  function joinPath(parent, child) {
    return parent ? parent + "/" + child : child;
  }

  function incompleteScan(reason) {
    const error = new Error(reason);
    error.code = "MEDIA_SCAN_INCOMPLETE";
    return error;
  }

  function folderReadError() {
    return incompleteScan("Scan partiel non sauvegardé : un dossier n’a pas pu être lu. Vérifiez son accès puis réessayez.");
  }

  function scanLimitError(limit) {
    return incompleteScan("Scan partiel non sauvegardé : la limite de sécurité " + limit + " a été atteinte. Réessayez avec un dossier moins profond ou un périmètre plus restreint.");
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

  function subtitleEntries(files, metadata, folderPath) {
    const byName = new Map(files.filter((file) => extension(file) === "vtt").map((file) => [file.toLowerCase(), file]));
    const declared = metadata.subtitles.map((entry) => {
      const path = entry.file;
      const name = path.split("/").pop();
      const actual = byName.get(name.toLowerCase());
      if (!actual) return null;
      return {
        lang: cleanText(entry.lang, "und"),
        label: cleanText(entry.label, cleanText(entry.lang, "Sous-titres")),
        path: joinPath(folderPath, actual),
      };
    }).filter(Boolean);
    if (declared.length) return declared;
    return files.filter((file) => extension(file) === "vtt").map((file) => ({
      lang: file.match(/(?:^|[_-])([a-z]{2,3})(?:[_-]|\.)/i)?.[1]?.toLowerCase() || "und",
      label: titleFromFilename(file),
      path: joinPath(folderPath, file),
    }));
  }

  function makeRecord(grantId, path, mediaFile, kind, meta, files) {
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
      posterPath: files.find((file) => /^poster\.(jpg|jpeg|png|webp)$/i.test(file)) ? joinPath(path, files.find((file) => /^poster\.(jpg|jpeg|png|webp)$/i.test(file))) : "",
      backdropPath: files.find((file) => /^backdrop\.(jpg|jpeg|png|webp)$/i.test(file)) ? joinPath(path, files.find((file) => /^backdrop\.(jpg|jpeg|png|webp)$/i.test(file))) : "",
      videoFile: kind === "music" ? "" : mediaFile,
      subtitles: kind === "music" ? [] : subtitleEntries(files, meta, path),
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
    return record;
  }

  function metadataForAudioFile(metadata, filename) {
    if (metadata.type !== "music") return metadata;
    const track = metadata.tracks.find((entry) => entry.audioFile === filename);
    if (track) return { ...metadata, ...track };
    if (metadata.tracks.length || !metadata.audioFile || metadata.audioFile !== filename) {
      return { ...metadata, title: titleFromFilename(filename), trackNumber: null, discNumber: null };
    }
    // Legacy, single-track sidecars keep their original title and numbering.
    return metadata;
  }

  async function readMetadata(client, grantId, path, files) {
    if (!files.includes("metadata.json")) return emptyMetadata();
    try {
      return normalizedMetadata(JSON.parse(await client.readFile(grantId, joinPath(path, "metadata.json"))));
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
    const records = [];
    const visited = new Set();

    async function walk(grant, folderPath, depth) {
      const key = grant.grantId + "\u0000" + folderPath;
      if (visited.has(key)) return [];
      if (depth > MAX_DEPTH) throw scanLimitError("de profondeur");
      if (directoryCount >= MAX_DIRECTORIES) throw scanLimitError("de dossiers");
      visited.add(key);
      directoryCount += 1;

      let listing;
      try {
        listing = await client.listFolder(grant.grantId, folderPath);
      } catch (error) {
        // Never allow a partial tree to be mistaken for a complete catalogue.
        throw folderReadError();
      }
      const files = listing.files;
      const metadata = await readMetadata(client, grant.grantId, folderPath, files);
      const mediaFiles = files.filter((file) => VIDEO.has(extension(file)) || AUDIO.has(extension(file)));
      const videoFiles = mediaFiles.filter((file) => VIDEO.has(extension(file)));
      const audioFiles = mediaFiles.filter((file) => AUDIO.has(extension(file)));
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
          posterPath: files.some((f) => /^poster\.(jpg|jpeg|png|webp)$/i.test(f)) ? joinPath(folderPath, files.find((f) => /^poster\.(jpg|jpeg|png|webp)$/i.test(f))) : "",
          backdropPath: files.some((f) => /^backdrop\.(jpg|jpeg|png|webp)$/i.test(f)) ? joinPath(folderPath, files.find((f) => /^backdrop\.(jpg|jpeg|png|webp)$/i.test(f))) : "",
          videoFile: "",
          subtitles: [],
          children: [],
        };
        if (metadata.airDate) series.airDate = metadata.airDate;
        for (const subfolder of listing.subFolders) {
          const descendants = await walk(grant, joinPath(folderPath, subfolder), depth + 1);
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
            current.push(makeRecord(grant.grantId, folderPath, selectedVideo, metadata.type, metadata, files));
            itemCount += 1;
          }
        } else {
          for (const file of videoFiles) {
            if (itemCount >= MAX_ITEMS) throw scanLimitError("d’éléments");
            current.push(makeRecord(grant.grantId, folderPath, file, "movie", metadata, files));
            itemCount += 1;
          }
        }
        for (const file of audioFiles) {
          if (itemCount >= MAX_ITEMS) throw scanLimitError("d’éléments");
          current.push(makeRecord(grant.grantId, folderPath, file, "music", metadataForAudioFile(metadata, file), files));
          itemCount += 1;
        }
        for (const subfolder of listing.subFolders) {
          const descendants = await walk(grant, joinPath(folderPath, subfolder), depth + 1);
          current.push(...descendants);
        }
      }
      return current;
    }

    for (const grant of validGrants) {
      records.push(...await walk(grant, "", 0));
    }
    return records;
  }

  root.MediaScanner = Object.freeze({ scan });
})(window);
