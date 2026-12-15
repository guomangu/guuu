(() => {
  'use strict';
  const $ = (selector) => document.querySelector(selector);
  const configuredApiBase = typeof window.PEERGOS_API_BASE === 'string' ? window.PEERGOS_API_BASE.trim() : '';
  const API_BASE = configuredApiBase.replace(/\/+$/, '') || '/peergos-api/v0';
  const state = { board: null, boardPath: null, loadFailed: false, activeColumn: null, activeCard: null, busy: false, saveQueued: false };
  let privateEtag = null;
  let privateWrittenBody = null;
  let privateBlocked = false;
  const status = (message, kind = 'info') => { const node=$('#status'); node.textContent=message; node.dataset.kind=kind; };
  const id = () => window.crypto && crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(16).slice(2)}`;
  const MIB = 1024 * 1024;
  const HARD_MAX_BOARD_BYTES = 16 * MIB;
  const BOARD_BYTE_BUDGETS = Object.freeze({ unknown: 4 * MIB, low: 4 * MIB, moderate: 8 * MIB, high: 12 * MIB, veryHigh: 16 * MIB });
  const MAX_BOARD_JSON_DEPTH = 16;
  const MAX_BOARD_STREAM_CHUNKS = 8192;
  const MAX_COLUMNS = 30;
  const MAX_CARDS_PER_COLUMN = 500;
  const MAX_COLUMN_NAME_CHARS = 80;
  const MAX_BOARD_TITLE_CHARS = 120;
  const MAX_CARD_TITLE_CHARS = 160;
  const MAX_CARD_LABEL_CHARS = 40;
  const MAX_CARD_DUE_CHARS = 10;
  const MAX_DESCRIPTION_CHARS = 5000;
  const MAX_INLINE_DEPTH = 4;

  function appError(code, message) {
    const error = new Error(message);
    error.code = code;
    return error;
  }

  function boardBudgetBytes() {
    const memoryGiB = typeof navigator !== 'undefined' && Number.isFinite(navigator.deviceMemory)
      ? navigator.deviceMemory
      : null;
    const profile = memoryGiB === null ? 'unknown'
      : memoryGiB <= 2 ? 'low'
        : memoryGiB <= 4 ? 'moderate'
          : memoryGiB <= 8 ? 'high' : 'veryHigh';
    return Math.min(BOARD_BYTE_BUDGETS[profile], HARD_MAX_BOARD_BYTES);
  }

  function boardTooLarge(limit) {
    const mib = Math.max(1, Math.ceil(limit / MIB));
    return appError('KANBAN_RESPONSE_TOO_LARGE', `Le tableau dépasse la limite de sécurité de ${mib} Mio pour cet appareil. Répartissez les cartes entre plusieurs tableaux.`);
  }

  function cancelResponseBody(response) {
    try {
      if (response.body && typeof response.body.cancel === 'function') {
        const cancellation = response.body.cancel();
        if (cancellation && typeof cancellation.catch === 'function') cancellation.catch(() => {});
      }
    } catch (error) {
      // Annulation au mieux; les limites de lecture restent autoritaires.
    }
  }

  function contentLength(response) {
    const raw = response.headers && typeof response.headers.get === 'function'
      ? response.headers.get('content-length')
      : null;
    if (typeof raw !== 'string' || !/^\s*\d+\s*$/.test(raw)) return null;
    const value = Number(raw.trim());
    return Number.isSafeInteger(value) ? value : null;
  }

  function assertJsonDepth(text, maxDepth) {
    let depth = 0;
    let inString = false;
    let escaped = false;
    for (let index = 0; index < text.length; index += 1) {
      const character = text.charCodeAt(index);
      if (inString) {
        if (escaped) escaped = false;
        else if (character === 0x5c) escaped = true;
        else if (character === 0x22) inString = false;
        continue;
      }
      if (character === 0x22) inString = true;
      else if (character === 0x7b || character === 0x5b) {
        depth += 1;
        if (depth > maxDepth) throw appError('KANBAN_BOARD_LIMIT', 'Le tableau dépasse la profondeur JSON maximale.');
      } else if (character === 0x7d || character === 0x5d) depth -= 1;
    }
  }

  async function readBoardResponse(response) {
    const limit = boardBudgetBytes();
    const declaredBytes = contentLength(response);
    if (declaredBytes !== null && declaredBytes > limit) {
      cancelResponseBody(response);
      throw boardTooLarge(limit);
    }
    if (!response.body || typeof response.body.getReader !== 'function' || typeof TextDecoder !== 'function') {
      cancelResponseBody(response);
      throw appError('KANBAN_RESPONSE_STREAM_UNAVAILABLE', 'Le tableau Peergos ne fournit pas de flux de lecture sûr. Rien n’a été sauvegardé.');
    }

    let reader;
    try {
      reader = response.body.getReader();
    } catch (error) {
      cancelResponseBody(response);
      throw appError('KANBAN_RESPONSE_STREAM_UNAVAILABLE', 'Le tableau Peergos ne fournit pas de flux de lecture sûr. Rien n’a été sauvegardé.');
    }

    const decoder = new TextDecoder('utf-8', { fatal: true });
    const chunks = [];
    let bytesRead = 0;
    let chunksRead = 0;
    let complete = false;
    try {
      while (true) {
        const part = await reader.read();
        if (part.done) {
          complete = true;
          break;
        }
        chunksRead += 1;
        if (chunksRead > MAX_BOARD_STREAM_CHUNKS) {
          try { await reader.cancel(); } catch (error) { /* best effort */ }
          throw appError('KANBAN_BOARD_LIMIT', 'Le flux du tableau contient trop de fragments. Rien n’a été sauvegardé.');
        }
        const chunk = part.value;
        if (!chunk || !ArrayBuffer.isView(chunk) || typeof chunk.byteLength !== 'number') {
          throw appError('KANBAN_INVALID_BOARD_JSON', 'Le flux du tableau est invalide. Rien n’a été sauvegardé.');
        }
        if (chunk.byteLength > limit - bytesRead) {
          try { await reader.cancel(); } catch (error) { /* best effort */ }
          throw boardTooLarge(limit);
        }
        bytesRead += chunk.byteLength;
        try {
          const decoded = decoder.decode(chunk, { stream: true });
          if (decoded) chunks.push(decoded);
        } catch (error) {
          throw appError('KANBAN_INVALID_BOARD_JSON', 'Le tableau contient du texte UTF‑8 invalide. Rien n’a été sauvegardé.');
        }
      }

      let tail;
      try { tail = decoder.decode(); }
      catch (error) { throw appError('KANBAN_INVALID_BOARD_JSON', 'Le tableau contient du texte UTF‑8 incomplet. Rien n’a été sauvegardé.'); }
      if (tail) chunks.push(tail);
      const text = chunks.join('');
      chunks.length = 0;
      assertJsonDepth(text, MAX_BOARD_JSON_DEPTH);
      try { return JSON.parse(text); }
      catch (error) { throw appError('KANBAN_INVALID_BOARD_JSON', 'Le contenu JSON du tableau est invalide. Rien n’a été sauvegardé.'); }
    } catch (error) {
      if (!complete) {
        try { await reader.cancel(); } catch (cancelError) { /* best effort */ }
      }
      if (error && error.code) throw error;
      throw appError('KANBAN_INVALID_BOARD_JSON', 'Impossible de lire complètement le tableau. Rien n’a été sauvegardé.');
    } finally {
      try { reader.releaseLock(); } catch (error) { /* le flux peut rester verrouillé après une erreur */ }
    }
  }

  function utf8ByteLength(value, limit = Number.POSITIVE_INFINITY) {
    let bytes = 0;
    for (let index = 0; index < value.length; index += 1) {
      const code = value.charCodeAt(index);
      if (code <= 0x7f) bytes += 1;
      else if (code <= 0x7ff) bytes += 2;
      else if (code >= 0xd800 && code <= 0xdbff && index + 1 < value.length) {
        const next = value.charCodeAt(index + 1);
        if (next >= 0xdc00 && next <= 0xdfff) { bytes += 4; index += 1; }
        else bytes += 3;
      } else bytes += 3;
      if (bytes > limit) return bytes;
    }
    return bytes;
  }

  function measureJsonUtf8(value, limit, depth = 0) {
    if (depth > MAX_BOARD_JSON_DEPTH) return limit + 1;
    const add = (left, right) => left > limit - right ? limit + 1 : left + right;
    if (value === null || typeof value === 'boolean' || typeof value === 'number' || typeof value === 'string') {
      return utf8ByteLength(JSON.stringify(value), limit);
    }
    if (Array.isArray(value)) {
      let bytes = 2 + Math.max(0, value.length - 1);
      if (bytes > limit) return limit + 1;
      for (const item of value) {
        const itemBytes = item === undefined || typeof item === 'function' || typeof item === 'symbol'
          ? 4
          : measureJsonUtf8(item, limit - bytes, depth + 1);
        bytes = add(bytes, itemBytes);
        if (bytes > limit) return bytes;
      }
      return bytes;
    }
    if (typeof value !== 'object') return 0;
    const keys = Object.keys(value).filter((key) => {
      const item = value[key];
      return item !== undefined && typeof item !== 'function' && typeof item !== 'symbol';
    });
    let bytes = 2 + Math.max(0, keys.length - 1);
    if (bytes > limit) return limit + 1;
    for (const key of keys) {
      const keyBytes = utf8ByteLength(JSON.stringify(key), limit - bytes);
      bytes = add(bytes, keyBytes + 1);
      if (bytes > limit) return bytes;
      const itemBytes = measureJsonUtf8(value[key], limit - bytes, depth + 1);
      bytes = add(bytes, itemBytes);
      if (bytes > limit) return bytes;
    }
    return bytes;
  }

  function serializeBoardWithinBudget(value) {
    assertBoardWithinBudget(value);
    const serialized = JSON.stringify(value);
    if (typeof serialized !== 'string') throw appError('KANBAN_INVALID_BOARD_JSON', 'Le tableau ne peut pas être sérialisé. Rien n’a été sauvegardé.');
    return serialized;
  }

  function assertBoardWithinBudget(value) {
    const limit = boardBudgetBytes();
    const measuredBytes = measureJsonUtf8(value, limit);
    if (measuredBytes > limit) throw boardTooLarge(limit);
    return measuredBytes;
  }

  function appendMarkdownText(parent, value) {
    if (value) parent.appendChild(document.createTextNode(value));
  }

  function markdownElement(tagName, className = '') {
    const element = document.createElement(tagName);
    if (className) element.className = className;
    return element;
  }

  function validMailtoAddress(address) {
    const split = address.lastIndexOf('@');
    if (split < 1 || split === address.length - 1) return false;
    const local = address.slice(0, split);
    const domain = address.slice(split + 1);
    if (local.length > 64 || local.startsWith('.') || local.endsWith('.') || local.includes('..') || !/^[A-Za-z0-9._%+-]+$/.test(local)) return false;
    const labels = domain.split('.');
    if (labels.length < 2) return false;
    return labels.every((label) => label.length > 0 && label.length <= 63 && /^[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?$/.test(label));
  }

  function safeMarkdownUrl(value) {
    if (typeof value !== 'string' || value.length < 1 || value.length > 2048 || value.trim() !== value || /[\u0000-\u0020\u007f\\]/.test(value)) return null;
    const schemeEnd = value.indexOf(':');
    if (schemeEnd < 1) return null;
    const scheme = value.slice(0, schemeEnd).toLowerCase();
    if (scheme !== 'http' && scheme !== 'https' && scheme !== 'mailto') return null;
    if (/%(?:00|0a|0d|7f)/i.test(value)) return null;
    if ((scheme === 'http' || scheme === 'https') && value.slice(schemeEnd + 1, schemeEnd + 3) !== '//') return null;
    try {
      const url = new URL(value);
      if (url.protocol !== `${scheme}:` || url.username || url.password) return null;
      if (scheme === 'http' || scheme === 'https') {
        if (!url.hostname) return null;
        const authorityStart = schemeEnd + 3;
        let authorityEnd = value.length;
        for (let index = authorityStart; index < value.length; index += 1) {
          if (value[index] === '/' || value[index] === '?' || value[index] === '#') { authorityEnd = index; break; }
        }
        if (value.slice(authorityStart, authorityEnd).includes('@')) return null;
      } else {
        if (url.hash || !validMailtoAddress(url.pathname)) return null;
      }
      return url.href;
    } catch (error) {
      return null;
    }
  }

  function findBracketEnd(source, start, depth = 0) {
    let nested = 0;
    for (let index = start; index < source.length; index += 1) {
      if (source[index] === '\\') { index += 1; continue; }
      if (source[index] === '[') {
        if (depth + nested >= MAX_INLINE_DEPTH) return -1;
        nested += 1;
      } else if (source[index] === ']') {
        if (nested === 0) return index;
        nested -= 1;
      }
    }
    return -1;
  }

  function findLinkParenEnd(source, start) {
    let nested = 0;
    for (let index = start; index < source.length; index += 1) {
      if (source[index] === '\\') { index += 1; continue; }
      if (source[index] === '(') {
        nested += 1;
        if (nested > MAX_INLINE_DEPTH) return -1;
      } else if (source[index] === ')') {
        if (nested === 0) return index;
        nested -= 1;
      }
    }
    return -1;
  }

  function findInlineDelimiter(source, start, delimiter) {
    let index = start;
    while (index < source.length) {
      const found = source.indexOf(delimiter, index);
      if (found < 0) return -1;
      let backslashes = 0;
      for (let cursor = found - 1; cursor >= 0 && source[cursor] === '\\'; cursor -= 1) backslashes += 1;
      if (backslashes % 2 === 0) return found;
      index = found + delimiter.length;
    }
    return -1;
  }

  function appendRefusal(parent, label, kind) {
    const refused = markdownElement('span', `markdown-${kind}-refused`);
    appendMarkdownText(refused, label || (kind === 'image' ? 'Image' : 'Lien'));
    const note = markdownElement('span', 'markdown-refusal');
    appendMarkdownText(note, kind === 'image' ? ' [image refusée]' : ' — lien refusé');
    refused.appendChild(note);
    parent.appendChild(refused);
  }

  function renderInlineMarkdown(parent, source, depth = 0, allowLinks = true) {
    if (depth >= MAX_INLINE_DEPTH) {
      appendMarkdownText(parent, source);
      return;
    }
    let plain = '';
    const flush = () => {
      appendMarkdownText(parent, plain);
      plain = '';
    };
    let index = 0;
    while (index < source.length) {
      if (source[index] === '\\' && index + 1 < source.length && '\\`*[]()!'.includes(source[index + 1])) {
        plain += source[index + 1];
        index += 2;
        continue;
      }

      const isImage = source.startsWith('![', index);
      const isLink = !isImage && allowLinks && source[index] === '[';
      if ((isImage || isLink) && depth < MAX_INLINE_DEPTH) {
        const labelStart = index + (isImage ? 2 : 1);
        const bracketEnd = findBracketEnd(source, labelStart, depth);
        if (bracketEnd >= 0 && source[bracketEnd + 1] === '(') {
          const parenEnd = findLinkParenEnd(source, bracketEnd + 2);
          if (parenEnd >= 0) {
            const label = source.slice(labelStart, bracketEnd);
            const destination = source.slice(bracketEnd + 2, parenEnd);
            flush();
            if (isImage) {
              appendRefusal(parent, label, 'image');
            } else {
              const href = safeMarkdownUrl(destination);
              if (!href) {
                appendRefusal(parent, source.slice(index, parenEnd + 1), 'link');
              } else {
                const anchor = markdownElement('a', 'markdown-link');
                anchor.href = href;
                anchor.target = '_blank';
                anchor.rel = 'noopener noreferrer';
                renderInlineMarkdown(anchor, label, depth + 1, false);
                parent.appendChild(anchor);
              }
            }
            index = parenEnd + 1;
            continue;
          }
        }
      }

      if (source[index] === '`') {
        const end = findInlineDelimiter(source, index + 1, '`');
        if (end > index + 1) {
          flush();
          const code = markdownElement('code', 'markdown-code');
          appendMarkdownText(code, source.slice(index + 1, end));
          parent.appendChild(code);
          index = end + 1;
          continue;
        }
      }

      let emphasis = '';
      let tag = '';
      if (source.startsWith('**', index)) { emphasis = '**'; tag = 'strong'; }
      else if (source[index] === '*') { emphasis = '*'; tag = 'em'; }
      if (emphasis) {
        const end = findInlineDelimiter(source, index + emphasis.length, emphasis);
        if (end > index + emphasis.length && source.slice(index + emphasis.length, end).trim()) {
          flush();
          const element = markdownElement(tag, `markdown-${tag}`);
          renderInlineMarkdown(element, source.slice(index + emphasis.length, end), depth + 1, allowLinks);
          parent.appendChild(element);
          index = end + emphasis.length;
          continue;
        }
      }

      plain += source[index];
      index += 1;
    }
    flush();
  }

  function readFence(line) {
    let offset = 0;
    while (offset < line.length && offset < 4 && line[offset] === ' ') offset += 1;
    if (offset > 3 || (line[offset] !== '`' && line[offset] !== '~')) return null;
    const marker = line[offset];
    let end = offset;
    while (end < line.length && line[end] === marker) end += 1;
    if (end - offset < 3) return null;
    return { marker, length: end - offset };
  }

  function readHeading(line) {
    let offset = 0;
    while (offset < line.length && offset < 4 && line[offset] === ' ') offset += 1;
    if (offset > 3 || line[offset] !== '#') return null;
    let end = offset;
    while (end < line.length && line[end] === '#') end += 1;
    const level = end - offset;
    if (level > 6 || (line[end] !== ' ' && line[end] !== '\t')) return null;
    while (end < line.length && (line[end] === ' ' || line[end] === '\t')) end += 1;
    return { level, text: line.slice(end) };
  }

  function readListMarker(line) {
    let offset = 0;
    let indentation = 0;
    while (offset < line.length && (line[offset] === ' ' || line[offset] === '\t')) {
      indentation += line[offset] === '\t' ? 2 : 1;
      offset += 1;
    }
    let tag = '';
    let contentStart = offset;
    let start = 1;
    const marker = line[offset];
    if ((marker === '-' || marker === '*' || marker === '+') && (line[offset + 1] === ' ' || line[offset + 1] === '\t')) {
      tag = 'ul';
      contentStart = offset + 1;
    } else if (marker >= '0' && marker <= '9') {
      let end = offset;
      while (end < line.length && line[end] >= '0' && line[end] <= '9' && end - offset < 9) end += 1;
      if (end === offset || (line[end] !== '.' && line[end] !== ')') || (line[end + 1] !== ' ' && line[end + 1] !== '\t')) return null;
      tag = 'ol';
      start = Number(line.slice(offset, end));
      if (!Number.isSafeInteger(start) || start < 1) return null;
      contentStart = end + 1;
    } else {
      return null;
    }
    while (contentStart < line.length && (line[contentStart] === ' ' || line[contentStart] === '\t')) contentStart += 1;
    return { tag, level: Math.min(2, Math.floor(indentation / 2)), content: line.slice(contentStart), start };
  }

  function renderListBlock(fragment, lines, startIndex) {
    const levels = [];
    let index = startIndex;
    while (index < lines.length) {
      const marker = readListMarker(lines[index]);
      if (!marker) break;
      let level = marker.level;
      if (level > levels.length) level = levels.length;
      while (levels.length > level + 1) levels.pop();

      let current = levels[level];
      if (level === 0) {
        if (!current || current.tag !== marker.tag) {
          const list = markdownElement(marker.tag, `markdown-list markdown-${marker.tag}`);
          if (marker.tag === 'ol') list.start = marker.start;
          fragment.appendChild(list);
          current = { tag: marker.tag, list, lastItem: null };
          levels[0] = current;
        }
      } else {
        const parent = levels[level - 1];
        if (!parent || !parent.lastItem) {
          level = 0;
          if (!current || current.tag !== marker.tag) {
            const list = markdownElement(marker.tag, `markdown-list markdown-${marker.tag}`);
            if (marker.tag === 'ol') list.start = marker.start;
            fragment.appendChild(list);
            current = { tag: marker.tag, list, lastItem: null };
            levels[0] = current;
          }
        } else if (!current || current.tag !== marker.tag) {
          const list = markdownElement(marker.tag, `markdown-list markdown-${marker.tag}`);
          if (marker.tag === 'ol') list.start = marker.start;
          parent.lastItem.appendChild(list);
          current = { tag: marker.tag, list, lastItem: null };
          levels[level] = current;
        }
      }

      const item = markdownElement('li', 'markdown-list-item');
      renderInlineMarkdown(item, marker.content);
      current.list.appendChild(item);
      current.lastItem = item;
      levels.length = level + 1;
      index += 1;
    }
    return index;
  }

  function isFenceEnd(line, fence) {
    let offset = 0;
    while (offset < line.length && offset < 4 && line[offset] === ' ') offset += 1;
    if (offset > 3) return false;
    let end = offset;
    while (end < line.length && line[end] === fence.marker) end += 1;
    if (end - offset < fence.length) return false;
    while (end < line.length && (line[end] === ' ' || line[end] === '\t')) end += 1;
    return end === line.length;
  }

  function renderMarkdown(source) {
    const fragment = document.createDocumentFragment();
    const text = typeof source === 'string' ? source.slice(0, MAX_DESCRIPTION_CHARS) : '';
    const lines = text.replace(/\r\n?/g, '\n').split('\n');
    let index = 0;
    while (index < lines.length) {
      while (index < lines.length && !lines[index].trim()) index += 1;
      if (index >= lines.length) break;
      const fence = readFence(lines[index]);
      if (fence) {
        index += 1;
        const codeLines = [];
        while (index < lines.length && !isFenceEnd(lines[index], fence)) {
          codeLines.push(lines[index]);
          index += 1;
        }
        if (index < lines.length) index += 1;
        const pre = markdownElement('pre', 'markdown-code-block');
        const code = markdownElement('code');
        appendMarkdownText(code, codeLines.join('\n'));
        pre.appendChild(code);
        fragment.appendChild(pre);
        continue;
      }
      const heading = readHeading(lines[index]);
      if (heading) {
        const element = markdownElement(`h${Math.min(heading.level, 3) + 3}`, 'markdown-heading');
        renderInlineMarkdown(element, heading.text);
        fragment.appendChild(element);
        index += 1;
        continue;
      }
      if (readListMarker(lines[index])) {
        index = renderListBlock(fragment, lines, index);
        continue;
      }
      const paragraphLines = [];
      while (index < lines.length && lines[index].trim() && !readFence(lines[index]) && !readHeading(lines[index]) && !readListMarker(lines[index])) {
        paragraphLines.push(lines[index]);
        index += 1;
      }
      if (paragraphLines.length) {
        const paragraph = markdownElement('p', 'markdown-paragraph');
        renderInlineMarkdown(paragraph, paragraphLines.join('\n'));
        fragment.appendChild(paragraph);
      }
    }
    return fragment;
  }

  window.KanbanMarkdown = Object.freeze({ render: renderMarkdown, maxLength: MAX_DESCRIPTION_CHARS });
  const emptyBoard = () => ({ schemaVersion: 1, title: 'Mon tableau', columns: [
    { id: id(), name: 'À faire', cards: [] }, { id: id(), name: 'En cours', cards: [] }, { id: id(), name: 'Terminé', cards: [] }
  ] });

  function invalidBoard(message) {
    throw appError('KANBAN_INVALID_BOARD_JSON', message || 'Ce tableau ne respecte pas le format Kanban attendu.');
  }

  function boardLimit(message) {
    throw appError('KANBAN_BOARD_LIMIT', message || 'Le tableau dépasse une limite de sécurité. Rien n’a été sauvegardé.');
  }

  function optionalText(record, key, maximum, fallback, options = {}) {
    if (!Object.prototype.hasOwnProperty.call(record, key)) return fallback;
    const value = record[key];
    if (typeof value !== 'string') invalidBoard(`Le champ « ${key} » doit être du texte.`);
    if (value.length > maximum) boardLimit(`Le champ « ${key} » dépasse la limite de ${maximum} caractères. Rien n’a été sauvegardé.`);
    if (options.nonEmpty && !value.trim()) invalidBoard(`Le champ « ${key} » ne peut pas être vide.`);
    return value;
  }

  function boardId(record, key) {
    if (!Object.prototype.hasOwnProperty.call(record, key)) return id();
    const value = record[key];
    if (typeof value !== 'string' || value.length < 1) invalidBoard(`L’identifiant « ${key} » est invalide.`);
    if (value.length > 128) boardLimit(`L’identifiant « ${key} » dépasse 128 caractères.`);
    return value;
  }

  function validateBoard(value) {
    if (!value || typeof value !== 'object' || Array.isArray(value) || !Array.isArray(value.columns) || value.columns.length < 1) invalidBoard();
    if (value.columns.length > MAX_COLUMNS) boardLimit(`Un tableau ne peut pas contenir plus de ${MAX_COLUMNS} colonnes.`);
    const title = optionalText(value, 'title', MAX_BOARD_TITLE_CHARS, 'Mon tableau', { nonEmpty: true });
    const columns = value.columns.map((column) => {
      if (!column || typeof column !== 'object' || Array.isArray(column) || !Array.isArray(column.cards)) invalidBoard('Une colonne du tableau est invalide.');
      if (column.cards.length > MAX_CARDS_PER_COLUMN) boardLimit(`Une colonne ne peut pas contenir plus de ${MAX_CARDS_PER_COLUMN} cartes.`);
      if (typeof column.name !== 'string') invalidBoard('Une colonne doit avoir un nom.');
      const name = optionalText(column, 'name', MAX_COLUMN_NAME_CHARS, '', { nonEmpty: true });
      const cards = column.cards.map((card) => {
        if (!card || typeof card !== 'object' || Array.isArray(card)) invalidBoard('Une carte du tableau est invalide.');
        const cardTitle = optionalText(card, 'title', MAX_CARD_TITLE_CHARS, undefined, { nonEmpty: true });
        if (cardTitle === undefined) invalidBoard('Une carte doit avoir un titre.');
        const description = optionalText(card, 'description', MAX_DESCRIPTION_CHARS, '');
        const label = optionalText(card, 'label', MAX_CARD_LABEL_CHARS, '');
        const due = optionalText(card, 'due', MAX_CARD_DUE_CHARS, '');
        const color = optionalText(card, 'color', 7, '#7c9cff');
        if (color && !/^#[0-9a-f]{6}$/i.test(color)) invalidBoard('La couleur d’une carte est invalide.');
        return { id: boardId(card, 'id'), title: cardTitle, description, label, color, due };
      });
      return { id: boardId(column, 'id'), name, cards };
    });
    return { schemaVersion: 1, title, columns };
  }
  function apiPath(path) {
    if (typeof path !== 'string' || path.length > 2048 || !path.startsWith('/') || path.startsWith('//')
      || /[\\\u0000-\u001f\u007f]/.test(path)) throw new Error('Le chemin du tableau choisi est invalide.');
    const segments=path.split('/').slice(1);
    if (!segments.length || segments.some((part)=>!part||part==='.'||part==='..'||part.startsWith('.'))
      || !/\.kanban$/i.test(segments[segments.length - 1])) throw new Error('Choisissez un fichier .kanban valide.');
    return API_BASE + '/' + segments.map(encodeURIComponent).join('/');
  }
  async function loadBoard() {
    state.boardPath = new URLSearchParams(location.search).get('path');
    state.loadFailed = false;
    try {
      if (state.boardPath) {
        const response=await fetch(apiPath(state.boardPath), { headers:{Accept:'application/json'} });
        if (!response.ok) { cancelResponseBody(response); throw new Error(`Impossible de lire le fichier choisi (HTTP ${response.status}).`); }
        state.board=validateBoard(await readBoardResponse(response)); $('#mode').textContent='Fichier .kanban choisi';
      } else {
        const response=await fetch(`${API_BASE}/data/boards.json`, { headers:{Accept:'application/json'} });
        if (response.status===404) { cancelResponseBody(response); state.board=emptyBoard(); }
        else { if(!response.ok) { cancelResponseBody(response); throw new Error(`Impossible de lire les données privées (HTTP ${response.status}).`); } privateEtag=response.headers.get('ETag'); if(!privateEtag) { cancelResponseBody(response); throw new Error('Peergos ne fournit pas de version du tableau privé.'); } const data=await readBoardResponse(response); state.board=validateBoard(data.board || data); }
        $('#mode').textContent='Tableau privé';
      }
    } catch(error) {
      state.board=emptyBoard();
      state.loadFailed=true;
      status(`${error.message} Rien n’a été sauvegardé. Choisissez « Nouveau tableau » pour repartir sur un tableau privé.`, 'error');
      $('#mode').textContent=state.boardPath ? 'Fichier Kanban non chargé' : 'Tableau privé non chargé';
    }
    $('#board-title').textContent=state.board.title; render();
  }
  async function saveBoard(showMessage=true) {
    if (!state.board) return;
    if (state.loadFailed) {
      status('Le tableau chargé est invalide ou inaccessible. Choisissez « Nouveau tableau » avant toute sauvegarde.', 'error');
      return;
    }
    if (state.busy) { state.saveQueued=true; return; }
    state.busy=true;
    let creating=false;
    try {
      const url=state.boardPath ? apiPath(state.boardPath) : `${API_BASE}/data/boards.json`;
      const payload=state.boardPath ? state.board : {board:state.board,updatedAt:Date.now()};
      const body=serializeBoardWithinBudget(payload);
      if (!state.boardPath) {
        if (privateBlocked) throw new Error('Rechargez la page pour vérifier le tableau privé avant de sauvegarder.');
        if (privateWrittenBody !== null) {
          const check=await fetch(url, {headers:{Accept:'application/json'}});
          if (!check.ok || JSON.stringify(await readBoardResponse(check)) !== privateWrittenBody || !(privateEtag=check.headers.get('ETag'))) {
            privateBlocked=true;
            throw new Error('Le tableau privé a changé ou sa version est indisponible. Rechargez la page.');
          }
          privateWrittenBody=null;
        }
      }
      creating=!state.boardPath && !privateEtag && privateWrittenBody===null;
      const response=await fetch(url, { method:'PUT', headers:{'Content-Type':'application/json',Accept:'application/json',...(!state.boardPath && privateEtag ? {'If-Match':privateEtag} : {})}, body });
      if (!state.boardPath && response.status===412) { privateBlocked=true; throw new Error('Le tableau privé a changé dans une autre session. Rechargez la page.'); }
      if(!response.ok) throw new Error(`La sauvegarde a échoué (HTTP ${response.status}).`);
      if (!state.boardPath) { privateEtag=null; privateWrittenBody=body; }
      if(showMessage) status(state.boardPath ? 'Fichier Kanban enregistré dans Peergos.' : 'Tableau privé enregistré dans les données de l’application.', 'success');
    } catch(error) { if(creating) privateBlocked=true; status(`${error.message} Le tableau reste modifiable; répartissez les cartes en tableaux plus petits si nécessaire.`, 'error'); }
    finally { state.busy=false; if(state.saveQueued){state.saveQueued=false;void saveBoard(false);} }
  }
  function render() {
    $('#board-title').textContent=state.board.title;
    $('#add-column').disabled=state.loadFailed;
    $('#export').disabled=state.loadFailed;
    $('#save-card').disabled=state.loadFailed;
    $('#delete-card').disabled=state.loadFailed;
    const board=$('#board'); board.replaceChildren();
    for (const column of state.board.columns) {
      const section=document.createElement('section'); section.className='column'; section.dataset.column=column.id;
      section.addEventListener('dragover',(event)=>{event.preventDefault();section.classList.add('drag-over');});
      section.addEventListener('dragleave',(event)=>{if(!section.contains(event.relatedTarget))section.classList.remove('drag-over');});
      section.addEventListener('drop',(event)=>{event.preventDefault();section.classList.remove('drag-over');const cardId=event.dataTransfer.getData('text/plain');moveCard(cardId,column.id);});
      const header=document.createElement('div');header.className='column-head';
      const title=document.createElement('h2');title.textContent=column.name;
      const count=document.createElement('span');count.className='column-count';count.textContent=String(column.cards.length);
      const rename=document.createElement('button');rename.className='icon-button';rename.type='button';rename.textContent='✎';rename.setAttribute('aria-label',`Renommer ${column.name}`);rename.disabled=state.loadFailed;rename.addEventListener('click',()=>renameColumn(column.id));
      const remove=document.createElement('button');remove.className='icon-button';remove.type='button';remove.textContent='×';remove.setAttribute('aria-label',`Supprimer ${column.name}`);remove.disabled=state.loadFailed||state.board.columns.length<=1;remove.addEventListener('click',()=>removeColumn(column.id));
      header.append(title,count,rename,remove);
      const list=document.createElement('div');list.className='card-list';list.setAttribute('aria-label',`Cartes ${column.name}`);
      if (!column.cards.length) { const empty=document.createElement('p');empty.className='empty-column';empty.textContent='Déposez une carte ici ou ajoutez-en une.';list.append(empty); }
      column.cards.forEach((card)=>list.append(makeCard(card)));
      const add=document.createElement('button');add.className='button add-card';add.type='button';add.textContent='＋ Ajouter une carte';add.disabled=state.loadFailed;add.addEventListener('click',()=>openCardDialog(column.id));
      section.append(header,list,add);board.append(section);
    }
  }
  function makeCard(card) {
    const article=document.createElement('article');article.className='task-card';article.draggable=!state.loadFailed;article.dataset.card=card.id;
    article.addEventListener('dragstart',(event)=>{event.dataTransfer.setData('text/plain',card.id);event.dataTransfer.effectAllowed='move';});
    const title=document.createElement('h3');
    const edit=document.createElement('button');edit.className='task-card-edit';edit.type='button';edit.textContent=card.title;edit.setAttribute('aria-label',`Modifier ${card.title}`);edit.disabled=state.loadFailed;
    edit.addEventListener('click',()=>{if(!state.loadFailed)openCardDialog(article.closest('.column').dataset.column,card.id);});
    title.append(edit);article.append(title);
    if(card.description){const description=document.createElement('div');description.className='task-description';description.append(renderMarkdown(card.description));article.append(description);}
    const meta=document.createElement('div');meta.className='card-meta';
    if(card.label){const label=document.createElement('span');label.className='label-chip';label.style.setProperty('--label',card.color);label.textContent=card.label;meta.append(label);}
    if(card.due){const due=document.createElement('time');due.dateTime=card.due;due.textContent=`Échéance ${card.due}`;meta.append(due);}
    if(meta.childElementCount)article.append(meta);
    article.addEventListener('click',(event)=>{if(event.target.closest?.('a,button'))return;if(!state.loadFailed)openCardDialog(article.closest('.column').dataset.column,card.id);});
    return article;
  }
  function moveCard(cardId,columnId) {
    if(state.loadFailed)return;
    let source=null;
    let sourceIndex=-1;
    for(const column of state.board.columns){sourceIndex=column.cards.findIndex((card)=>card.id===cardId);if(sourceIndex>=0){source=column;break;}}
    const target=state.board.columns.find((column)=>column.id===columnId);
    if(!source||!target)return;
    if(source!==target&&target.cards.length>=MAX_CARDS_PER_COLUMN){status(`Une colonne ne peut pas contenir plus de ${MAX_CARDS_PER_COLUMN} cartes.`,'error');return;}
    const [found]=source.cards.splice(sourceIndex,1);target.cards.push(found);render();saveBoard();
  }
  function renameColumn(columnId) {
    if(state.loadFailed)return;
    const column=state.board.columns.find((entry)=>entry.id===columnId);const name=prompt('Nom de la colonne',column.name);
    if(name&&name.trim()){
      const cleanName=name.trim();
      if(cleanName.length>MAX_COLUMN_NAME_CHARS){status(`Le nom d’une colonne est limité à ${MAX_COLUMN_NAME_CHARS} caractères.`,'error');return;}
      const candidate={...state.board,columns:state.board.columns.map((entry)=>entry.id===columnId?{...entry,name:cleanName}:entry)};
      try{assertBoardWithinBudget({board:candidate,updatedAt:Date.now()});}catch(error){status(error.message,'error');return;}
      column.name=cleanName;render();saveBoard();
    }
  }
  function removeColumn(columnId) {
    if(state.loadFailed||state.board.columns.length<=1)return;
    const index=state.board.columns.findIndex((entry)=>entry.id===columnId);if(index<0)return;
    const destination=state.board.columns[Math.max(0,index-1)];
    const removed=state.board.columns[index];
    if(destination.cards.length+removed.cards.length>MAX_CARDS_PER_COLUMN){status(`La colonne « ${destination.name} » atteindrait la limite de ${MAX_CARDS_PER_COLUMN} cartes. Déplacez d’abord des cartes.`,'error');return;}
    state.board.columns.splice(index,1);destination.cards.push(...removed.cards);render();saveBoard();
  }
  function openCardDialog(columnId,cardId=null) {
    if(state.loadFailed)return;
    state.activeColumn=columnId;state.activeCard=cardId;
    const card=cardId&&state.board.columns.find((column)=>column.id===columnId)?.cards.find((entry)=>entry.id===cardId);
    const destination=$('#card-status');destination.replaceChildren(...state.board.columns.map((column)=>{const option=document.createElement('option');option.value=column.id;option.textContent=column.name;option.selected=column.id===columnId;return option;}));
    $('#card-dialog-title').textContent=card?'Modifier la carte':'Nouvelle carte';$('#card-title').value=card?.title||'';$('#card-description').value=card?.description||'';$('#card-label').value=card?.label||'';$('#card-color').value=card?.color||'#7c9cff';$('#card-due').value=card?.due||'';$('#delete-card').hidden=!card;
    $('#card-dialog').showModal();$('#card-title').focus();
  }
  function saveCard() {
    if(state.loadFailed)return;
    const title=$('#card-title').value.trim();if(!title){$('#card-title').focus();return;}
    const column=state.board.columns.find((entry)=>entry.id===$('#card-status').value);if(!column)return;
    const description=$('#card-description').value;
    const label=$('#card-label').value.trim();
    const due=$('#card-due').value;
    if(title.length>MAX_CARD_TITLE_CHARS||description.length>MAX_DESCRIPTION_CHARS||label.length>MAX_CARD_LABEL_CHARS||due.length>MAX_CARD_DUE_CHARS){status('Le titre, la description, l’étiquette ou la date dépasse la limite autorisée.','error');return;}
    let source=null;
    let sourceIndex=-1;
    if(state.activeCard){
      for(const entry of state.board.columns){sourceIndex=entry.cards.findIndex((item)=>item.id===state.activeCard);if(sourceIndex>=0){source=entry;break;}}
      if(!source){status('La carte modifiée n’existe plus dans ce tableau.','error');return;}
    }
    if(!source&&column.cards.length>=MAX_CARDS_PER_COLUMN){status(`Une colonne ne peut pas contenir plus de ${MAX_CARDS_PER_COLUMN} cartes.`,'error');return;}
    if(source&&source!==column&&column.cards.length>=MAX_CARDS_PER_COLUMN){status(`Une colonne ne peut pas contenir plus de ${MAX_CARDS_PER_COLUMN} cartes.`,'error');return;}
    const value={id:state.activeCard||id(),title,description,label,color:$('#card-color').value,due};
    const candidateColumns=state.board.columns.map((entry)=>{
      if(entry===source){const cards=entry.cards.filter((_,index)=>index!==sourceIndex);return entry===column?{...entry,cards:[...cards,value]}:{...entry,cards};}
      if(entry===column)return {...entry,cards:[...entry.cards,value]};
      return entry;
    });
    const candidate={...state.board,columns:candidateColumns};
    try{assertBoardWithinBudget({board:candidate,updatedAt:Date.now()});}catch(error){status(error.message,'error');return;}
    if(source)source.cards.splice(sourceIndex,1);
    column.cards.push(value);
    $('#card-dialog').close();render();saveBoard();
  }
  async function exportBoard() {
    if(state.loadFailed){status('Le tableau chargé est invalide ou inaccessible; aucun fichier ne sera exporté.', 'error');return;}
    const name=(state.board.title.trim().replace(/[^\p{L}\p{N}._ -]/gu,'-').trim()||'tableau').replace(/\.kanban$/i,'')+'.kanban';
    try {const body=serializeBoardWithinBudget(state.board);const response=await fetch(`${API_BASE}/save/${encodeURIComponent(name)}`,{method:'PUT',headers:{'Content-Type':'application/json'},body});if(!response.ok)throw new Error(`Export impossible (HTTP ${response.status}).`);status(`Export demandé dans Peergos : ${name}`,'success');}
    catch(error){status(error.message,'error');}
  }
  function init() {
    $('#add-column').addEventListener('click',()=>{
      if(state.loadFailed)return;
      if(state.board.columns.length>=MAX_COLUMNS){status(`Un tableau ne peut pas contenir plus de ${MAX_COLUMNS} colonnes.`,'error');return;}
      const name=prompt('Nom de la nouvelle colonne','À planifier');
      if(name&&name.trim()){
        const cleanName=name.trim();
        if(cleanName.length>MAX_COLUMN_NAME_CHARS){status(`Le nom d’une colonne est limité à ${MAX_COLUMN_NAME_CHARS} caractères.`,'error');return;}
        const newColumn={id:id(),name:cleanName,cards:[]};
        const candidate={...state.board,columns:[...state.board.columns,newColumn]};
        try{assertBoardWithinBudget({board:candidate,updatedAt:Date.now()});}catch(error){status(error.message,'error');return;}
        state.board.columns.push(newColumn);render();saveBoard();
      }
    });
    $('#new-board').addEventListener('click',async()=>{
      if (state.busy) return;
      const button=$('#new-board'); button.disabled=true;
      try {
        const response=await fetch(`${API_BASE}/data/boards.json`, {headers:{Accept:'application/json'}});
        let etag=null;
        if (response.status===404) cancelResponseBody(response);
        else {
          if (!response.ok) { cancelResponseBody(response); throw new Error('Impossible de vérifier le tableau privé.'); }
          etag=response.headers.get('ETag');
          if (!etag) { cancelResponseBody(response); throw new Error('Peergos ne fournit pas de version du tableau privé.'); }
          await readBoardResponse(response);
          if (!window.confirm('Créer un tableau privé vide remplacera le tableau privé enregistré. Continuer ?')) return;
        }
        privateEtag=etag; privateWrittenBody=null; privateBlocked=false;
        state.board=emptyBoard();state.boardPath=null;state.loadFailed=false;$('#mode').textContent='Tableau privé';render();await saveBoard();
      } catch(error) { status(error.message,'error'); }
      finally { button.disabled=false; }
    });
    $('#export').addEventListener('click',exportBoard);
    $('#save-card').addEventListener('click',(event)=>{event.preventDefault();saveCard();});
    $('#delete-card').addEventListener('click',()=>{if(state.loadFailed)return;for(const column of state.board.columns)column.cards=column.cards.filter((card)=>card.id!==state.activeCard);$('#card-dialog').close();render();saveBoard();});
    $('#card-form').addEventListener('submit',(event)=>{event.preventDefault();saveCard();});
    loadBoard();
  }
  document.addEventListener('DOMContentLoaded',init,{once:true});
})();
