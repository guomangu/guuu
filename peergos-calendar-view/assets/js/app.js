import ICAL from '../vendor/ical.min.js';
import { DEFAULT_EVENT_COLOR, normalizeEventColor } from './event-color.mjs';
import { loadSharedMediaCatalog } from './media-catalog-client.mjs';
import { expandMediaReleaseEvents } from './media-catalog.mjs';

(() => {
  'use strict';

  window.ICAL = ICAL;
  const configuredApiBase = typeof window.PEERGOS_API_BASE === 'string' ? window.PEERGOS_API_BASE.trim() : '';
  const API_BASE = configuredApiBase.replace(/\/+$/, '') || '/peergos-api/v0';
  const DATA_URL = `${API_BASE}/data/calendar.json`;
  const PICKER_URL = `${API_BASE}/file-picker/?extension=ics`;
  const SAVE_URL = `${API_BASE}/save/calendar.ics`;
  const byId = (id) => document.getElementById(id);
  const dialog = byId('event-dialog');
  const HARD_MAX_IMPORT_BYTES = 10 * 1024 * 1024;
  const MAX_IMPORT_CHARS = HARD_MAX_IMPORT_BYTES;
  const MAX_STORE_BYTES = 1024 * 1024;
  const MAX_PICKER_RESPONSE_BYTES = 64 * 1024;
  const MAX_EVENT_COUNT = 10000;
  const MAX_EVENT_RECORD_BYTES = 64 * 1024;
  const MAX_JSON_DEPTH = 64;
  const MAX_JSON_STRUCTURAL_TOKENS = 200000;
  const MAX_STREAM_CHUNKS = 8192;
  const MAX_TIMEZONE_COUNT = 100;
  const MAX_TIMEZONE_TOTAL_BYTES = 1024 * 1024;
  const MAX_EVENT_COMPONENT_CHARS = 256 * 1024;
  const MAX_TIMEZONE_CHARS = 64 * 1024;
  const MAX_RECURRENCE_STEPS = 20000;
  const MAX_RECURRENCE_OCCURRENCES = 5000;
  const MAX_MEDIA_OCCURRENCES = 2000;
  const RECURRENCE_CHUNK_SIZE = 200;
  let calendar;
  let events = [];
  let mediaEvents = [];
  let timezoneDefinitions = [];
  let calendarDataReady = false;
  let calendarEtag = null;
  let calendarWrittenBody = null;
  let calendarSaving = false;
  const timezoneCache = new Map();
  let refreshGeneration = 0;

  function getImportByteLimit() {
    const memoryGiB = Number(globalThis.navigator?.deviceMemory);
    if (!Number.isFinite(memoryGiB) || memoryGiB <= 2) return 2 * 1024 * 1024;
    if (memoryGiB <= 4) return 4 * 1024 * 1024;
    if (memoryGiB <= 8) return 8 * 1024 * 1024;
    return HARD_MAX_IMPORT_BYTES;
  }

  function utf8ByteLength(value) {
    let bytes = 0;
    for (let index = 0; index < value.length; index += 1) {
      const code = value.charCodeAt(index);
      if (code < 0x80) bytes += 1;
      else if (code < 0x800) bytes += 2;
      else if (code >= 0xd800 && code <= 0xdbff && index + 1 < value.length) {
        const next = value.charCodeAt(index + 1);
        if (next >= 0xdc00 && next <= 0xdfff) {
          bytes += 4;
          index += 1;
        } else bytes += 3;
      } else bytes += 3;
    }
    return bytes;
  }

  function checkContentLength(response, limit, label) {
    const raw = response?.headers?.get?.('Content-Length');
    if (typeof raw !== 'string' || !/^\d+$/.test(raw)) return;
    const declared = Number(raw);
    if (Number.isSafeInteger(declared) && declared > limit) {
      try {
        const body = response?.body;
        if (typeof body?.cancel === 'function') Promise.resolve(body.cancel()).catch(() => {});
        else if (typeof body?.getReader === 'function') {
          const reader = body.getReader();
          Promise.resolve(reader.cancel()).catch(() => {});
        }
      } catch {}
      throw new Error(`${label} dépasse la limite de taille autorisée.`);
    }
  }

  async function readBoundedStream(stream, limit, label) {
    if (!stream || typeof stream.getReader !== 'function') throw new Error(`Le navigateur ne fournit pas de flux lisible pour ${label}.`);
    if (typeof TextDecoder !== 'function') throw new Error('Le décodage UTF-8 strict n’est pas pris en charge par ce navigateur.');
    const reader = stream.getReader();
    const decoder = new TextDecoder('utf-8', { fatal: true });
    const parts = [];
    let bytes = 0;
    let chunks = 0;
    try {
      while (true) {
        const result = await reader.read();
        if (result.done) break;
        chunks += 1;
        if (chunks > MAX_STREAM_CHUNKS) throw new Error(`${label} contient trop de blocs de données.`);
        const chunk = result.value;
        if (!ArrayBuffer.isView(chunk)) throw new Error(`Le flux de ${label} contient un bloc invalide.`);
        bytes += chunk.byteLength;
        if (bytes > limit) throw new Error(`${label} dépasse la limite de taille autorisée.`);
        parts.push(decoder.decode(chunk, { stream: true }));
      }
      parts.push(decoder.decode());
      return parts.join('');
    } catch (error) {
      try { Promise.resolve(reader.cancel(error)).catch(() => {}); } catch {}
      if (error instanceof TypeError && /encoded data|encoding/i.test(error.message)) throw new Error(`${label} contient du texte UTF-8 invalide.`);
      throw error;
    } finally {
      try { reader.releaseLock(); } catch {}
    }
  }

  async function readBoundedResponse(response, limit, label) {
    checkContentLength(response, limit, label);
    return readBoundedStream(response?.body, limit, label);
  }

  function parseBoundedJSON(text, label) {
    let depth = 0;
    let structuralTokens = 0;
    let inString = false;
    let escaped = false;
    for (let index = 0; index < text.length; index += 1) {
      const character = text[index];
      if (inString) {
        if (escaped) escaped = false;
        else if (character === '\\') escaped = true;
        else if (character === '"') inString = false;
        continue;
      }
      if (character === '"') inString = true;
      else if (character === '{' || character === '[') {
        depth += 1;
        structuralTokens += 1;
        if (depth > MAX_JSON_DEPTH) throw new Error(`${label} dépasse la profondeur JSON autorisée.`);
      } else if (character === '}' || character === ']') {
        depth -= 1;
        structuralTokens += 1;
        if (depth < 0) throw new Error(`${label} contient un JSON invalide.`);
      } else if (character === ',' || character === ':') structuralTokens += 1;
      if (structuralTokens > MAX_JSON_STRUCTURAL_TOKENS) throw new Error(`${label} contient trop d’éléments JSON.`);
    }
    try {
      return JSON.parse(text);
    } catch {
      throw new Error(`${label} contient un JSON invalide.`);
    }
  }

  function status(message, kind = 'info', source = 'general') {
    const node = byId('status');
    node.textContent = message;
    node.dataset.kind = kind;
    node.dataset.source = source;
    node.hidden = !message;
  }

  function escapeICS(value) {
    return String(value || '').replace(/\\/g, '\\\\').replace(/\r\n|\r|\n/g, '\\n').replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/,/g, '\\,').replace(/;/g, '\\;');
  }

  function safeRRule(value) {
    const rule = String(value || '').replace(/^RRULE:/i, '');
    if (!rule || rule.length > 512 || !/^[\x21-\x7e]+$/.test(rule)) throw new Error('La règle de récurrence est vide, trop longue ou contient des caractères non ASCII/de contrôle.');
    const allowed = new Set(['FREQ', 'INTERVAL', 'COUNT', 'UNTIL', 'BYSECOND', 'BYMINUTE', 'BYHOUR', 'BYDAY', 'BYMONTHDAY', 'BYYEARDAY', 'BYWEEKNO', 'BYMONTH', 'BYSETPOS', 'WKST']);
    const parts = new Map();
    for (const component of rule.split(';')) {
      const match = component.match(/^([A-Z]+)=([A-Z0-9,+-]+)$/i);
      if (!match) throw new Error('La règle de récurrence a un format invalide.');
      const key = match[1].toUpperCase();
      const componentValue = match[2].toUpperCase();
      if (!allowed.has(key) || parts.has(key)) throw new Error('La règle de récurrence contient un élément non pris en charge.');
      parts.set(key, componentValue);
    }
    const frequencies = new Set(['SECONDLY', 'MINUTELY', 'HOURLY', 'DAILY', 'WEEKLY', 'MONTHLY', 'YEARLY']);
    if (!frequencies.has(parts.get('FREQ'))) throw new Error('La règle de récurrence ne contient pas une fréquence valide.');
    const numberList = (key, minimum, maximum, positive = false) => {
      if (!parts.has(key)) return;
      const values = parts.get(key).split(',');
      if (values.some((entry) => !/^[+-]?\d+$/.test(entry) || (positive && Number(entry) <= 0) || (minimum < 0 && Number(entry) === 0) || Number(entry) < minimum || Number(entry) > maximum)) throw new Error(`La règle de récurrence contient une valeur ${key} invalide.`);
    };
    numberList('INTERVAL', 1, Number.MAX_SAFE_INTEGER, true);
    numberList('COUNT', 1, Number.MAX_SAFE_INTEGER, true);
    numberList('BYSECOND', 0, 60);
    numberList('BYMINUTE', 0, 59);
    numberList('BYHOUR', 0, 23);
    numberList('BYMONTHDAY', -31, 31);
    numberList('BYYEARDAY', -366, 366);
    numberList('BYWEEKNO', -53, 53);
    numberList('BYMONTH', 1, 12, true);
    numberList('BYSETPOS', -366, 366);
    if (parts.has('BYDAY')) {
      const days = new Set(['MO', 'TU', 'WE', 'TH', 'FR', 'SA', 'SU']);
      const entries = parts.get('BYDAY').split(',');
      if (entries.some((entry) => {
        const match = entry.match(/^([+-]?\d{1,2})?(MO|TU|WE|TH|FR|SA|SU)$/);
        return !match || (match[1] !== undefined && (Number(match[1]) === 0 || Math.abs(Number(match[1])) > 53)) || !days.has(match[2]);
      })) throw new Error('La règle de récurrence contient une valeur BYDAY invalide.');
    }
    if (parts.has('WKST') && !/^(MO|TU|WE|TH|FR|SA|SU)$/.test(parts.get('WKST'))) throw new Error('La règle de récurrence contient une valeur WKST invalide.');
    if (parts.has('UNTIL') && !/^\d{8}(?:T\d{6}Z)?$/.test(parts.get('UNTIL'))) throw new Error('La règle de récurrence contient une valeur UNTIL invalide.');
    return rule;
  }

  function localInput(value) {
    const date = value instanceof Date ? value : new Date(value);
    const offsetDate = new Date(date.getTime() - date.getTimezoneOffset() * 60000);
    return offsetDate.toISOString().slice(0, 16);
  }

  function parseDate(value, allDay) {
    if (allDay && /^\d{4}-\d{2}-\d{2}$/.test(String(value))) return String(value).replace(/-/g, '');
    const parsed = new Date(value);
    if (!Number.isFinite(parsed.getTime())) throw new Error('Une date de l’événement est invalide.');
    return allDay ? parsed.toISOString().slice(0, 10).replace(/-/g, '') : parsed.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z');
  }

  function canonicalTimezone(source) {
    if (typeof source === 'string' && timezoneCache.has(source)) return timezoneCache.get(source);
    const component = typeof source === 'string'
      ? new window.ICAL.Component(window.ICAL.parse(source))
      : source;
    if (!component || component.name !== 'vtimezone') throw new Error('Une définition de fuseau iCalendar est invalide.');
    const zoneId = String(component.getFirstPropertyValue('tzid') || '');
    if (!/^[A-Za-z0-9._+-]+(?:\/[A-Za-z0-9._+-]+)*$/.test(zoneId)) throw new Error('Un identifiant de fuseau horaire est invalide.');
    const lines = ['BEGIN:VTIMEZONE', `TZID:${escapeICS(zoneId)}`];
    const allowed = new Set(['tzname', 'dtstart', 'tzoffsetfrom', 'tzoffsetto', 'rrule', 'rdate']);
    const children = component.getAllSubcomponents();
    if (children.length > 100) throw new Error('Une définition de fuseau horaire contient trop de règles.');
    for (const child of children) {
      if (!['standard', 'daylight'].includes(child.name)) continue;
      lines.push(`BEGIN:${child.name.toUpperCase()}`);
      for (const property of child.getAllProperties()) {
        if (!allowed.has(property.name)) continue;
        if (property.toICALString().length > 4096) throw new Error('Une propriété de fuseau horaire dépasse la limite autorisée.');
        if (property.name === 'rrule') safeRRule(property.getFirstValue().toString());
        lines.push(property.toICALString());
      }
      lines.push(`END:${child.name.toUpperCase()}`);
    }
    lines.push('END:VTIMEZONE');
    const canonical = new window.ICAL.Component(window.ICAL.parse(lines.join('\r\n') + '\r\n'));
    if (canonical.toString().length > MAX_TIMEZONE_CHARS) throw new Error('Une définition de fuseau horaire dépasse la limite de taille autorisée.');
    if (timezoneCache.size < 100) {
      timezoneCache.set(canonical.toString(), canonical);
      if (typeof source === 'string') timezoneCache.set(source, canonical);
    }
    return canonical;
  }

  function parseICS(text) {
    if (typeof window.ICAL === 'undefined') throw new Error('Le parseur iCalendar local n’est pas chargé.');
    const importByteLimit = Math.min(HARD_MAX_IMPORT_BYTES, getImportByteLimit());
    if (typeof text !== 'string' || text.length > MAX_IMPORT_CHARS || utf8ByteLength(text) > importByteLimit) throw new Error('Le fichier iCalendar dépasse la limite de taille autorisée pour le profil mémoire de cet appareil.');
    const root = new window.ICAL.Component(window.ICAL.parse(text));
    const timezoneById = new Map();
    const sourceZones = root.getAllSubcomponents('vtimezone');
    if (sourceZones.length > MAX_TIMEZONE_COUNT) throw new Error('Le calendrier contient trop de définitions de fuseau horaire.');
    let sourceZoneBytes = 0;
    for (const component of sourceZones) {
      const zoneId = String(component.getFirstPropertyValue('tzid') || '');
      const zone = canonicalTimezone(component);
      const zoneText = zone.toString();
      if (!zoneId || !/^[A-Za-z0-9._+-]+(?:\/[A-Za-z0-9._+-]+)*$/.test(zoneId) || zoneText.length > MAX_TIMEZONE_CHARS) throw new Error('Le fichier contient une définition de fuseau horaire invalide ou trop volumineuse.');
      sourceZoneBytes += utf8ByteLength(zoneText);
      if (sourceZoneBytes > MAX_TIMEZONE_TOTAL_BYTES) throw new Error('Les fuseaux horaires du calendrier dépassent la limite de taille autorisée.');
      window.ICAL.TimezoneService.register(zone);
      timezoneById.set(zoneId, zoneText);
    }
    const sourceEvents = root.getAllSubcomponents('vevent');
    if (sourceEvents.length > MAX_EVENT_COUNT) throw new Error('Le calendrier contient trop d’événements.');
    const imported = sourceEvents.map((component) => {
      const event = new window.ICAL.Event(component);
      const start = event.startDate.toJSDate();
      const end = event.endDate.toJSDate();
      const allDay = Boolean(event.startDate.isDate);
      const rule = component.getFirstPropertyValue('rrule');
      const startProperty = component.getFirstProperty('dtstart');
      const endProperty = component.getFirstProperty('dtend');
      const durationProperty = component.getFirstProperty('duration');
      const recurrenceProperties = component.getAllProperties().filter((property) => ['rrule', 'rdate', 'exdate'].includes(property.name)).map((property) => property.toICALString());
      if (recurrenceProperties.length > 100 || recurrenceProperties.some((property) => property.length > 4096) || recurrenceProperties.join('').length > MAX_EVENT_COMPONENT_CHARS) throw new Error('Les règles ou dates d’exception d’un événement dépassent la limite autorisée.');
      if (rule) safeRRule(rule.toString());
      const timezoneSource = [startProperty?.toICALString(), endProperty?.toICALString(), ...recurrenceProperties].filter(Boolean).join('\n');
      const usedZoneIds = new Set(Array.from(timezoneSource.matchAll(/TZID=([^;:\r\n]+)/gi), (match) => match[1].replace(/^"|"$/g, '')));
      if (usedZoneIds.size > 20 || [...usedZoneIds].some((id) => !/^[A-Za-z0-9._+-]+(?:\/[A-Za-z0-9._+-]+)*$/.test(id))) throw new Error('Un événement iCalendar contient un identifiant de fuseau invalide.');
      const timezones = [...usedZoneIds].map((tzid) => timezoneById.get(tzid)).filter(Boolean);
      if (timezones.some((zone) => zone.length > MAX_TIMEZONE_CHARS)) throw new Error('Une définition de fuseau iCalendar dépasse la limite de taille autorisée.');
      return {
        id: String(event.uid || crypto.randomUUID()),
        title: String(event.summary || 'Sans titre'),
        start: allDay ? event.startDate.toString() : start.toISOString(),
        end: allDay ? event.endDate.toString() : end.toISOString(),
        allDay,
        location: String(event.location || ''),
        description: String(event.description || ''),
        color: normalizeEventColor(component.getFirstPropertyValue('color')),
        rrule: rule && typeof rule.toString === 'function' ? rule.toString() : '',
        icalStart: startProperty ? startProperty.toICALString() : '',
        icalEnd: endProperty ? endProperty.toICALString() : '',
        icalDuration: durationProperty ? durationProperty.toICALString() : '',
        recurrenceProperties,
        icalTimezones: timezones
      };
    });
    imported.timezones = [...new Set(imported.flatMap((item) => item.icalTimezones))];
    const prepared = prepareEventList(imported, 'Le calendrier importé');
    prepared.timezones = imported.timezones;
    return prepared;
  }

  function boundedEventString(item, key, limit, required = false) {
    const value = item[key] ?? '';
    if (typeof value !== 'string' || value.length > limit || (required && !value)) throw new Error(`Le champ ${key} d’un événement est invalide ou trop volumineux.`);
    return value;
  }

  function prepareEventList(source, label = 'Le calendrier') {
    if (!Array.isArray(source)) throw new Error(`${label} contient une liste d’événements invalide.`);
    if (source.length > MAX_EVENT_COUNT) throw new Error(`${label} contient trop d’événements.`);
    const prepared = source.map((item) => {
      if (!item || typeof item !== 'object' || Array.isArray(item)) throw new Error(`${label} contient un événement invalide.`);
      const recurrenceProperties = item.recurrenceProperties === undefined ? [] : item.recurrenceProperties;
      const eventTimezones = item.icalTimezones === undefined ? [] : item.icalTimezones;
      if (!Array.isArray(recurrenceProperties) || recurrenceProperties.length > 100 || recurrenceProperties.some((property) => typeof property !== 'string' || property.length > 4096) || recurrenceProperties.join('').length > MAX_EVENT_COMPONENT_CHARS) {
        throw new Error(`${label} contient des règles de récurrence invalides ou trop volumineuses.`);
      }
      if (!Array.isArray(eventTimezones) || eventTimezones.length > 20 || eventTimezones.some((zone) => typeof zone !== 'string' || zone.length > MAX_TIMEZONE_CHARS)) {
        throw new Error(`${label} contient des fuseaux horaires invalides ou trop volumineux.`);
      }
      const rrule = boundedEventString(item, 'rrule', 512);
      if (rrule) safeRRule(rrule);
      const record = {
        id: boundedEventString(item, 'id', 256, true),
        title: boundedEventString(item, 'title', 4096),
        start: boundedEventString(item, 'start', 128, true),
        end: boundedEventString(item, 'end', 128, true),
        allDay: Boolean(item.allDay),
        location: boundedEventString(item, 'location', 4096),
        description: boundedEventString(item, 'description', 16384),
        color: normalizeEventColor(item.color),
        rrule,
        icalStart: boundedEventString(item, 'icalStart', 4096),
        icalEnd: boundedEventString(item, 'icalEnd', 4096),
        icalDuration: boundedEventString(item, 'icalDuration', 4096),
        recurrenceProperties: [...recurrenceProperties],
        icalTimezones: [...eventTimezones]
      };
      const recordBytes = utf8ByteLength(JSON.stringify(record));
      if (recordBytes > MAX_EVENT_RECORD_BYTES) throw new Error(`${label} contient un événement trop volumineux.`);
      return record;
    });
    return prepared;
  }

  function prepareTimezoneList(source, label = 'Le calendrier') {
    if (source === undefined) return [];
    if (!Array.isArray(source) || source.length > MAX_TIMEZONE_COUNT) throw new Error(`${label} contient trop de définitions de fuseau horaire.`);
    let totalBytes = 0;
    const prepared = source.map((zone) => {
      if (typeof zone !== 'string' || zone.length > MAX_TIMEZONE_CHARS) throw new Error(`${label} contient une définition de fuseau horaire invalide ou trop volumineuse.`);
      totalBytes += utf8ByteLength(zone);
      if (totalBytes > MAX_TIMEZONE_TOTAL_BYTES) throw new Error(`${label} dépasse la limite de stockage des fuseaux horaires.`);
      return zone;
    });
    return prepared;
  }

  function parsedProperty(line, expectedName) {
    if (typeof line !== 'string' || line.length > 4096 || /\r(?!\n)|\n(?![ \t])/.test(line)) throw new Error(`La propriété ${expectedName} est invalide ou trop longue.`);
    const unfolded = line.replace(/\r?\n[ \t]/g, '');
    const component = new window.ICAL.Component(window.ICAL.parse(`BEGIN:VEVENT\r\n${unfolded}\r\nEND:VEVENT\r\n`));
    const properties = component.getAllProperties();
    if (properties.length !== 1 || properties[0].name !== expectedName.toLowerCase()) throw new Error(`La propriété ${expectedName} enregistrée est invalide.`);
    return properties[0];
  }

  function eventComponent(item) {
    const lines = ['BEGIN:VEVENT', `UID:${escapeICS(item.id)}`, `DTSTAMP:${new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z')}`];
    const startLine = item.icalStart || (item.allDay ? `DTSTART;VALUE=DATE:${parseDate(item.start, true)}` : `DTSTART:${parseDate(item.start, false)}`);
    lines.push(parsedProperty(startLine, 'DTSTART').toICALString());
    if (item.icalEnd) lines.push(parsedProperty(item.icalEnd, 'DTEND').toICALString());
    else if (item.icalDuration) lines.push(parsedProperty(item.icalDuration, 'DURATION').toICALString());
    else {
      const endLine = item.allDay ? `DTEND;VALUE=DATE:${parseDate(item.end, true)}` : `DTEND:${parseDate(item.end, false)}`;
      lines.push(parsedProperty(endLine, 'DTEND').toICALString());
    }
    lines.push(`SUMMARY:${escapeICS(item.title)}`);
    if (item.location) lines.push(`LOCATION:${escapeICS(item.location)}`);
    if (item.description) lines.push(`DESCRIPTION:${escapeICS(item.description)}`);
    lines.push(`COLOR:${normalizeEventColor(item.color)}`);
    const recurrenceProperties = Array.isArray(item.recurrenceProperties) ? item.recurrenceProperties : (item.rrule ? [`RRULE:${safeRRule(item.rrule)}`] : []);
    if (recurrenceProperties.length > 100 || recurrenceProperties.join('').length > MAX_EVENT_COMPONENT_CHARS) throw new Error('Les propriétés de récurrence dépassent la limite autorisée.');
    const seen = new Set();
    for (const rawProperty of recurrenceProperties) {
      const propertyName = String(rawProperty).slice(0, String(rawProperty).indexOf(':')).split(';')[0].toUpperCase();
      if (!['RRULE', 'RDATE', 'EXDATE'].includes(propertyName)) throw new Error('Le calendrier contient une propriété de récurrence non autorisée.');
      const property = parsedProperty(rawProperty, propertyName);
      if (propertyName === 'RRULE') safeRRule(property.getFirstValue().toString());
      const key = property.toICALString();
      if (!seen.has(key)) {
        lines.push(key);
        seen.add(key);
      }
    }
    lines.push('END:VEVENT');
    return new window.ICAL.Component(window.ICAL.parse(lines.join('\r\n') + '\r\n'));
  }

  function canonicalTimezones(items, extraTimezones = timezoneDefinitions) {
    const usedIds = new Set();
    for (const item of items) {
      const source = [item.icalStart, item.icalEnd, ...(Array.isArray(item.recurrenceProperties) ? item.recurrenceProperties : [])].filter(Boolean).join('\n');
      for (const match of source.matchAll(/TZID=([^;:\r\n]+)/gi)) usedIds.add(match[1].replace(/^"|"$/g, ''));
    }
    if (usedIds.size > 20) throw new Error('Le calendrier référence trop de fuseaux horaires.');
    const allZones = [...new Set([...items.flatMap((item) => item.icalTimezones || []), ...extraTimezones])];
    const zones = new Map();
    let totalZoneChars = 0;
    for (const rawZone of allZones) {
      if (typeof rawZone !== 'string' || rawZone.length > MAX_TIMEZONE_CHARS) throw new Error('Une définition de fuseau iCalendar est invalide ou trop volumineuse.');
      const parsed = canonicalTimezone(rawZone);
      const id = String(parsed.getFirstPropertyValue('tzid') || '');
      if (id && usedIds.has(id)) {
        if (!zones.has(id)) totalZoneChars += parsed.toString().length;
        if (totalZoneChars > 1024 * 1024) throw new Error('Les fuseaux horaires du calendrier dépassent la limite de taille autorisée.');
        window.ICAL.TimezoneService.register(parsed);
        zones.set(id, parsed);
      }
    }
    return [...zones.values()];
  }

  function calendarComponent(items, extraTimezones = timezoneDefinitions) {
    const root = new window.ICAL.Component(window.ICAL.parse('BEGIN:VCALENDAR\r\nVERSION:2.0\r\nPRODID:-//guuu//Peergos Agenda//FR\r\nEND:VCALENDAR\r\n'));
    for (const zone of canonicalTimezones(items, extraTimezones)) root.addSubcomponent(zone);
    for (const item of items) root.addSubcomponent(eventComponent(item));
    return root;
  }

  function serializeICS(items, extraTimezones = items.timezones || timezoneDefinitions) {
    return calendarComponent(items, extraTimezones).toString();
  }

  function editorDatesChanged(existing, allDay, start, end) {
    if (!existing) return false;
    if (existing.allDay !== allDay) return true;
    if (allDay) return existing.start.slice(0, 10) !== start.slice(0, 10) || existing.end.slice(0, 10) !== end.slice(0, 10);
    return new Date(existing.start).getTime() !== new Date(start).getTime() || new Date(existing.end).getTime() !== new Date(end).getTime();
  }

  function recurrenceForSelection(existing, selection) {
    if (selection === '__preserve' && existing) {
      return {
        recurrenceProperties: Array.isArray(existing.recurrenceProperties) ? [...existing.recurrenceProperties] : (existing.rrule ? [`RRULE:${safeRRule(existing.rrule)}`] : []),
        rrule: existing.rrule || ''
      };
    }
    if (!selection) return { recurrenceProperties: [], rrule: '' };
    const recurrenceProperties = Array.isArray(existing?.recurrenceProperties)
      ? existing.recurrenceProperties.filter((property) => !/^RRULE(?:;|:)/i.test(property))
      : [];
    const rrule = `FREQ=${selection}`;
    recurrenceProperties.push(`RRULE:${safeRRule(rrule)}`);
    return { recurrenceProperties, rrule };
  }

  const yieldToBrowser = () => new Promise((resolve) => setTimeout(resolve, 0));

  async function expandRecurring(item, rangeStart, rangeEnd, options = {}) {
    const maxIterations = Math.max(1, Math.min(Number(options.maxIterations) || MAX_RECURRENCE_STEPS, MAX_RECURRENCE_STEPS));
    const maxOccurrences = Math.max(1, Math.min(Number(options.maxOccurrences) || MAX_RECURRENCE_OCCURRENCES, MAX_RECURRENCE_OCCURRENCES));
    const chunkSize = Math.max(1, Math.min(Number(options.chunkSize) || RECURRENCE_CHUNK_SIZE, 1000));
    const startBoundary = new Date(rangeStart);
    const endBoundary = new Date(rangeEnd);
    if (!Number.isFinite(startBoundary.getTime()) || !Number.isFinite(endBoundary.getTime()) || endBoundary <= startBoundary) return { events: [], truncated: false, iterations: 0, cancelled: false };
    const component = calendarComponent([item], options.timezones || timezoneDefinitions);
    const vevent = component.getFirstSubcomponent('vevent');
    const icalEvent = new window.ICAL.Event(vevent);
    if (!icalEvent.isRecurring()) {
      const start = icalEvent.startDate.toJSDate();
      const end = icalEvent.endDate.toJSDate();
      const visible = start < endBoundary && end > startBoundary;
      return { events: visible ? [{ ...item, start: item.allDay ? icalEvent.startDate.toString() : start.toISOString(), end: item.allDay ? icalEvent.endDate.toString() : end.toISOString(), extendedProps: { sourceId: item.id } }] : [], truncated: false, iterations: 1, cancelled: false };
    }
    const iterator = new window.ICAL.RecurExpansion({ component: vevent, dtstart: icalEvent.startDate });
    const result = [];
    let iterations = 0;
    let truncated = false;
    let cancelled = false;
    let rangeEnded = false;
    while (iterations < maxIterations && result.length < maxOccurrences) {
      if (options.isCancelled?.()) {
        cancelled = true;
        break;
      }
      const occurrence = iterator.next();
      if (!occurrence) break;
      iterations += 1;
      const occurrenceStart = occurrence.toJSDate();
      if (occurrenceStart >= endBoundary) {
        rangeEnded = true;
        break;
      }
      const occurrenceEndTime = occurrence.clone();
      occurrenceEndTime.addDuration(icalEvent.duration);
      const occurrenceEnd = occurrenceEndTime.toJSDate();
      if (occurrenceEnd > startBoundary) {
        result.push({
          ...item,
          id: `${item.id}#${iterations - 1}`,
          start: item.allDay ? occurrence.toString() : occurrenceStart.toISOString(),
          end: item.allDay ? occurrenceEndTime.toString() : occurrenceEnd.toISOString(),
          extendedProps: { sourceId: item.id }
        });
      }
      if (iterations % chunkSize === 0) {
        await yieldToBrowser();
        if (options.isCancelled?.()) {
          cancelled = true;
          break;
        }
      }
    }
    // One bounded lookahead distinguishes a series that ends exactly at a cap from a partial result.
    // The probe is included in `iterations` and in the view-wide work budget.
    if (!cancelled && !rangeEnded && !iterator.complete && (iterations >= maxIterations || result.length >= maxOccurrences)) {
      const next = iterator.next();
      iterations += 1;
      truncated = Boolean(next && next.toJSDate() < endBoundary);
    }
    return { events: result, truncated, iterations, cancelled };
  }

  async function expandEvents(items, rangeStart, rangeEnd, options = {}) {
    const maxTotalIterations = Math.max(1, Math.min(Number(options.maxTotalIterations) || 100000, 100000));
    const maxTotalOccurrences = Math.max(1, Math.min(Number(options.maxTotalOccurrences) || 12000, 12000));
    const maxIterationsPerItem = Math.max(1, Math.min(Number(options.maxIterationsPerItem) || MAX_RECURRENCE_STEPS, MAX_RECURRENCE_STEPS));
    const output = [];
    let totalIterations = 0;
    let truncated = false;
    let processedItems = 0;
    const isCancelled = options.isCancelled || (() => false);
    for (const item of items) {
      if (isCancelled()) return { events: [], truncated: false, iterations: totalIterations, cancelled: true };
      if (totalIterations >= maxTotalIterations || output.length >= maxTotalOccurrences) {
        truncated = true;
        break;
      }
      if (maxTotalIterations - totalIterations <= 1) {
        truncated = true;
        break;
      }
      const result = await expandRecurring(item, rangeStart, rangeEnd, {
        maxIterations: Math.min(maxIterationsPerItem, Math.max(1, maxTotalIterations - totalIterations - 1)),
        maxOccurrences: Math.min(MAX_RECURRENCE_OCCURRENCES, maxTotalOccurrences - output.length),
        isCancelled,
        timezones: options.timezones
      });
      if (result.cancelled) return { events: [], truncated: false, iterations: totalIterations, cancelled: true };
      output.push(...result.events);
      totalIterations += result.iterations;
      truncated ||= result.truncated;
      processedItems += 1;
      if (processedItems % RECURRENCE_CHUNK_SIZE === 0) {
        await yieldToBrowser();
        if (isCancelled()) return { events: [], truncated: false, iterations: totalIterations, cancelled: true };
      }
    }
    return { events: output, truncated, iterations: totalIterations, cancelled: false };
  }

  async function refreshCalendar() {
    if (!calendar) return { warnings: [], failed: true };
    const generation = ++refreshGeneration;
    const range = calendar.view;
    try {
      const result = await expandEvents(events, range.activeStart, range.activeEnd, { isCancelled: () => generation !== refreshGeneration });
      if (result.cancelled || generation !== refreshGeneration) return { warnings: [], stale: true };
      const mediaResult = expandMediaReleaseEvents(mediaEvents, range.activeStart, range.activeEnd, { maxOccurrences: MAX_MEDIA_OCCURRENCES });
      if (generation !== refreshGeneration) return { warnings: [], stale: true };
      calendar.removeAllEvents();
      calendar.addEventSource([...result.events, ...mediaResult.events]);
      const rangeWarnings = [];
      if (result.truncated) rangeWarnings.push('Certaines séries récurrentes dépassent la limite de calcul pour cette vue.');
      if (mediaResult.truncated) rangeWarnings.push('Les sorties du catalogue partagé dépassent la limite d’affichage de cette vue.');
      if (rangeWarnings.length) {
        status(`${rangeWarnings.join(' ')} Réduisez la période affichée pour voir davantage d’occurrences.`, 'warning', 'calendar-range');
      } else if (byId('status').dataset.source === 'calendar-range') {
        status('Toutes les occurrences de cette plage ont été calculées.');
      }
      return { warnings: rangeWarnings };
    } catch (error) {
      if (generation !== refreshGeneration) return { warnings: [], stale: true };
      calendar.removeAllEvents();
      status(`Calcul des récurrences impossible : ${error.message}`, 'error');
      return { warnings: [], failed: true };
    }
  }

  async function persist(nextEvents = events, nextTimezones = timezoneDefinitions, successMessage = 'Événements enregistrés dans les données privées de l’application.') {
    if (calendarSaving) return false;
    calendarSaving = true;
    let creating = false;
    try {
      if (!calendarDataReady) throw new Error('Le calendrier privé n’a pas été chargé correctement; aucun enregistrement ne sera envoyé.');
      const preparedEvents = prepareEventList(nextEvents);
      const sourceTimezones = prepareTimezoneList(nextTimezones);
      const preparedTimezones = prepareTimezoneList(canonicalTimezones(preparedEvents, sourceTimezones).map((zone) => zone.toString()));
      let estimatedBytes = utf8ByteLength(JSON.stringify(preparedTimezones)) + 256;
      for (const item of preparedEvents) {
        estimatedBytes += utf8ByteLength(JSON.stringify(item)) + 1;
        if (estimatedBytes > MAX_STORE_BYTES) throw new Error('Le calendrier dépasse la limite de 1 Mio du stockage privé. Réduisez le nombre ou la taille des événements.');
      }
      const body = JSON.stringify({ events: preparedEvents, timezones: preparedTimezones, updatedAt: Date.now() });
      if (utf8ByteLength(body) > MAX_STORE_BYTES) throw new Error('Le calendrier dépasse la limite de 1 Mio du stockage privé. Réduisez le nombre ou la taille des événements.');
      // PUT responses do not carry the new ETag. Read back the exact bytes
      // before reusing a version, and stop if another session changed it.
      if (calendarWrittenBody !== null) {
        const check = await fetch(DATA_URL, { credentials: 'same-origin', headers: { Accept: 'application/json' } });
        if (!check.ok || await readBoundedResponse(check, MAX_STORE_BYTES, 'Le calendrier privé') !== calendarWrittenBody) {
          calendarDataReady = false;
          throw new Error('Le calendrier a changé dans une autre session. Rechargez la page avant de continuer.');
        }
        calendarEtag = check.headers.get('ETag');
        calendarWrittenBody = null;
        if (!calendarEtag) { calendarDataReady = false; throw new Error('Peergos ne fournit pas de version du calendrier. Rechargez la page.'); }
      }
      creating = !calendarEtag && calendarWrittenBody === null;
      const response = await fetch(DATA_URL, {
        method: 'PUT',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json', ...(calendarEtag ? { 'If-Match': calendarEtag } : {}) },
        body
      });
      if (response.status === 412) { calendarDataReady = false; throw new Error('Le calendrier a changé dans une autre session. Rechargez la page avant de continuer.'); }
      if (!response.ok) throw new Error(`Peergos a répondu HTTP ${response.status}.`);
      calendarEtag = null;
      calendarWrittenBody = body;
      events = preparedEvents;
      timezoneDefinitions = preparedTimezones;
      status(successMessage);
      refreshCalendar();
      return true;
    } catch (error) {
      if (creating) calendarDataReady = false;
      status(`Enregistrement impossible : ${error.message}`, 'error');
      return false;
    } finally { calendarSaving = false; }
  }

  async function load() {
    try {
      const response = await fetch(DATA_URL, { credentials: 'same-origin', headers: { Accept: 'application/json' } });
      if (response.status === 404) {
        calendarDataReady = true;
        return;
      }
      if (!response.ok) throw new Error(`Peergos a répondu HTTP ${response.status}.`);
      calendarEtag = response.headers.get('ETag');
      if (!calendarEtag) throw new Error('Peergos ne fournit pas de version du calendrier. Aucun enregistrement ne sera envoyé.');
      calendarWrittenBody = null;
      const text = await readBoundedResponse(response, MAX_STORE_BYTES, 'Le calendrier privé');
      const value = parseBoundedJSON(text, 'Le calendrier privé');
      if (!value || typeof value !== 'object' || Array.isArray(value) || !Array.isArray(value.events)) throw new Error('Le calendrier privé a un format invalide.');
      const nextEvents = prepareEventList(value.events, 'Le calendrier privé');
      const nextTimezones = prepareTimezoneList(value.timezones, 'Le calendrier privé');
      canonicalTimezones(nextEvents, nextTimezones);
      events = nextEvents;
      timezoneDefinitions = nextTimezones;
      calendarDataReady = true;
    } catch (error) {
      calendarDataReady = false;
      status(`Chargement du calendrier impossible : ${error.message}`, 'error');
    }
  }

  function openEditor(item = null, start = new Date()) {
    byId('dialog-title').textContent = item ? 'Modifier l’événement' : 'Nouvel événement';
    byId('event-id').value = item ? item.id : '';
    byId('event-title').value = item ? item.title : '';
    const allDay = Boolean(item && item.allDay);
    byId('event-all-day').checked = allDay;
    byId('event-start').type = allDay ? 'date' : 'datetime-local';
    byId('event-end').type = allDay ? 'date' : 'datetime-local';
    byId('event-start').value = allDay ? item.start.slice(0, 10) : localInput(item ? item.start : start);
    byId('event-end').value = allDay ? item.end.slice(0, 10) : localInput(item ? item.end : new Date(new Date(start).getTime() + 60 * 60 * 1000));
    byId('event-location').value = item ? item.location || '' : '';
    byId('event-description').value = item ? item.description || '' : '';
    byId('event-color').value = normalizeEventColor(item ? item.color : DEFAULT_EVENT_COLOR);
    const recurrenceSelect = byId('event-recurrence');
    recurrenceSelect.querySelector('option[data-preserve-recurrence]')?.remove();
    const simpleRule = item && /^FREQ=(DAILY|WEEKLY|MONTHLY)$/i.test(item.rrule || '') ? item.rrule.match(/FREQ=(DAILY|WEEKLY|MONTHLY)/i)[1].toUpperCase() : '';
    const hasImportedRecurrence = item && (item.rrule || (item.recurrenceProperties || []).some((property) => /^(RDATE|EXDATE)(?:;|:)/i.test(property)));
    if (item && hasImportedRecurrence && !simpleRule) {
      const option = document.createElement('option');
      option.value = '__preserve';
      option.textContent = 'Préserver la récurrence importée';
      option.dataset.preserveRecurrence = 'true';
      recurrenceSelect.append(option);
      recurrenceSelect.value = '__preserve';
    } else recurrenceSelect.value = simpleRule;
    byId('delete-event').hidden = !item;
    dialog.showModal();
    byId('event-title').focus();
  }

  async function submitEditor(formEvent) {
    formEvent.preventDefault();
    const id = byId('event-id').value || crypto.randomUUID();
    const allDay = byId('event-all-day').checked;
    const startValue = byId('event-start').value;
    const endValue = byId('event-end').value;
    const start = allDay ? new Date(`${startValue}T00:00:00`) : new Date(startValue);
    const end = allDay ? new Date(`${endValue}T00:00:00`) : new Date(endValue);
    if (!Number.isFinite(start.getTime()) || !Number.isFinite(end.getTime()) || end <= start) {
      status('La date de fin doit être postérieure à la date de début.', 'error');
      return;
    }
    const recurrence = byId('event-recurrence').value;
    const index = events.findIndex((entry) => entry.id === id);
    const existing = index >= 0 ? events[index] : null;
    const updatedStart = allDay ? startValue : start.toISOString();
    const updatedEnd = allDay ? endValue : end.toISOString();
    const changedDates = editorDatesChanged(existing, allDay, updatedStart, updatedEnd);
    const hasRecurrence = Boolean(existing && (existing.rrule || (existing.recurrenceProperties || []).some((property) => /^(RDATE|EXDATE)(?:;|:)/i.test(property))));
    const importedComplex = Boolean(hasRecurrence && ((existing.icalStart || '').includes('TZID=') || (existing.icalEnd || '').includes('TZID=') || (existing.recurrenceProperties || []).some((property) => /^(RDATE|EXDATE)(?:;|:)/i.test(property)) || (existing.rrule && !/^FREQ=(DAILY|WEEKLY|MONTHLY)$/i.test(existing.rrule))));
    if (changedDates && importedComplex) {
      status('Pour préserver le fuseau horaire ou les exceptions d’une récurrence importée, modifiez ses dates dans un éditeur iCalendar puis réimportez-la.', 'error');
      return;
    }
    const item = {
      ...(existing || {}),
      id,
      title: byId('event-title').value.trim(),
      start: updatedStart,
      end: updatedEnd,
      allDay,
      location: byId('event-location').value.trim(),
      description: byId('event-description').value.trim(),
      color: normalizeEventColor(byId('event-color').value)
    };
    if (!item.title) return;
    if (!existing || changedDates) {
      item.icalStart = allDay ? `DTSTART;VALUE=DATE:${parseDate(item.start, true)}` : `DTSTART:${parseDate(item.start, false)}`;
      item.icalEnd = allDay ? `DTEND;VALUE=DATE:${parseDate(item.end, true)}` : `DTEND:${parseDate(item.end, false)}`;
      item.icalDuration = '';
    }
    const recurrenceState = recurrenceForSelection(existing, recurrence);
    item.recurrenceProperties = recurrenceState.recurrenceProperties;
    item.rrule = recurrenceState.rrule;
    const nextEvents = [...events];
    if (index >= 0) nextEvents[index] = item;
    else nextEvents.push(item);
    if (await persist(nextEvents, timezoneDefinitions)) dialog.close();
  }

  function safeICSPath(path) {
    if (typeof path !== 'string' || path.length > 2048 || !path.startsWith('/') || path.startsWith('//') || path.includes('\\') || /[\u0000-\u001f\u007f]/.test(path)) throw new Error('Choisissez un fichier iCalendar valide.');
    const segments = path.slice(1).split('/');
    if (segments.some((part) => !part || part === '.' || part === '..' || part.startsWith('.')) || !/\.ics$/i.test(segments[segments.length - 1])) throw new Error('Choisissez un fichier .ics, pas un dossier.');
    return '/' + segments.map(encodeURIComponent).join('/');
  }

  async function readICSPath(path) {
    const encoded = safeICSPath(path);
    const fileResponse = await fetch(`${API_BASE}${encoded}`, { credentials: 'same-origin' });
    if (!fileResponse.ok) throw new Error(`Lecture du fichier refusée (HTTP ${fileResponse.status}).`);
    return readBoundedResponse(fileResponse, getImportByteLimit(), 'Le fichier iCalendar');
  }

  async function readPickedICS() {
    const response = await fetch(PICKER_URL, { credentials: 'same-origin', headers: { Accept: 'application/json' } });
    if (!response.ok) throw new Error(`Le sélecteur Peergos a répondu HTTP ${response.status}.`);
    const pickerText = await readBoundedResponse(response, MAX_PICKER_RESPONSE_BYTES, 'La réponse du sélecteur Peergos');
    const paths = parseBoundedJSON(pickerText, 'La réponse du sélecteur Peergos');
    if (!Array.isArray(paths)) throw new Error('Réponse inattendue du sélecteur Peergos.');
    if (paths.length > 1000) throw new Error('Le sélecteur Peergos a retourné trop de chemins.');
    if (!paths.length) return '';
    return readICSPath(paths[0]);
  }

  async function importText(text) {
    const incoming = parseICS(text);
    if (!incoming.length) throw new Error('Aucun événement VEVENT n’a été trouvé.');
    const seen = new Set(events.map((item) => item.id));
    const newItems = [];
    for (const item of incoming) {
      if (seen.has(item.id)) continue;
      seen.add(item.id);
      newItems.push(item);
    }
    if (!newItems.length) {
      status('Aucun nouvel événement à ajouter : les identifiants existent déjà dans le calendrier.');
      return;
    }
    const nextEvents = prepareEventList([...events, ...newItems.map((item) => ({ ...item, icalTimezones: [] }))], 'Le calendrier après import');
    const nextTimezones = prepareTimezoneList(canonicalTimezones(nextEvents, [...timezoneDefinitions, ...incoming.timezones]).map((zone) => zone.toString()), 'Le calendrier après import');
    await persist(nextEvents, nextTimezones, `${newItems.length} événement(s) ajouté(s) depuis le fichier iCalendar.`);
  }

  async function exportICS() {
    try {
      if (!calendarDataReady) throw new Error('Le calendrier privé n’a pas été chargé correctement; aucun export ne sera envoyé.');
      const body = serializeICS(events);
      const exportByteLimit = Math.min(HARD_MAX_IMPORT_BYTES, getImportByteLimit());
      if (utf8ByteLength(body) > exportByteLimit) throw new Error(`L’export iCalendar dépasse la limite de ${Math.floor(exportByteLimit / (1024 * 1024))} Mio du profil mémoire de cet appareil. Réduisez le nombre ou la taille des événements.`);
      const response = await fetch(SAVE_URL, { method: 'PUT', credentials: 'same-origin', headers: { 'Content-Type': 'text/calendar; charset=utf-8' }, body });
      if (!response.ok) throw new Error(`Peergos a répondu HTTP ${response.status}.`);
      status('Export iCalendar transmis au dialogue de sauvegarde Peergos.');
    } catch (error) {
      status(`Export impossible : ${error.message}`, 'error');
    }
  }

  async function loadMediaCatalog() {
    const button = byId('load-media-catalog');
    if (button.disabled) return;
    button.disabled = true;
    try {
      const result = await loadSharedMediaCatalog(API_BASE);
      if (!result || result.cancelled) {
        status('Sélection du dossier annulée. Le catalogue déjà affiché est conservé.');
        return;
      }
      const previousMediaEvents = mediaEvents;
      mediaEvents = result.events;
      const refreshResult = await refreshCalendar();
      if (refreshResult?.failed) {
        mediaEvents = previousMediaEvents;
        await refreshCalendar();
        return;
      }
      const folder = result.folderLabel ? ` depuis « ${result.folderLabel} »` : '';
      const skipped = Number.isFinite(result.skipped) ? result.skipped : 0;
      const warnings = [...(refreshResult?.warnings || [])];
      if (result.truncated) warnings.push('Le catalogue a été limité au nombre maximal d’entrées.');
      const skippedText = skipped ? ` ${skipped} entrée(s) invalide(s) ou en double ignorée(s).` : '';
      const warningText = warnings.length ? ` ${warnings.join(' ')}` : '';
      const catalogWarnings = skipped > 0 || result.truncated;
      const statusSource = catalogWarnings ? 'general' : (warnings.length ? 'calendar-range' : 'general');
      status(`${result.accepted} sortie(s) chargée(s)${folder}, en lecture seule.${skippedText}${warningText}`, catalogWarnings || warnings.length ? 'warning' : 'info', statusSource);
    } catch (error) {
      const message = String(error?.message || 'Une erreur inconnue est survenue.').slice(0, 240);
      status(`Chargement du catalogue média impossible : ${message} Le catalogue précédent est conservé.`, 'error');
    } finally {
      button.disabled = false;
    }
  }

  function start() {
    const params = new URLSearchParams(window.location.search);
    document.body.dataset.theme = (params.get('theme') || '').includes('dark') ? 'dark' : 'light';
    if (!window.FullCalendar || !window.ICAL) {
      status('Une bibliothèque locale du calendrier n’a pas pu être chargée. Vérifiez les fichiers vendor installés avec cette app.', 'error');
      return;
    }
    calendar = new window.FullCalendar.Calendar(byId('calendar'), {
      initialView: 'dayGridMonth',
      headerToolbar: { left: 'prev,next today', center: 'title', right: 'dayGridMonth,timeGridWeek,timeGridDay,listWeek' },
      buttonText: { today: 'Aujourd’hui', month: 'Mois', week: 'Semaine', day: 'Jour', list: 'Agenda' },
      locale: params.get('lang') || navigator.language || 'fr',
      height: 'auto',
      editable: false,
      selectable: true,
      eventClassNames: (info) => info.event.extendedProps.readOnlySource === 'media-catalog' ? ['media-catalog-event'] : [],
      dateClick: (info) => {
        if (info.allDay) {
          const date = info.dateStr.slice(0, 10);
          const tomorrow = new Date(`${date}T00:00:00Z`);
          tomorrow.setUTCDate(tomorrow.getUTCDate() + 1);
          openEditor({ id: '', title: '', location: '', description: '', allDay: true, start: date, end: tomorrow.toISOString().slice(0, 10) });
        } else openEditor(null, info.date);
      },
      eventClick: (info) => {
        if (info.event.extendedProps.readOnlySource === 'media-catalog') {
          status('Cette sortie provient du catalogue partagé et ne peut pas être modifiée ici.');
          return;
        }
        const item = events.find((entry) => entry.id === (info.event.extendedProps.sourceId || info.event.id));
        if (item) openEditor(item);
      },
      datesSet: () => {
        refreshGeneration += 1;
        setTimeout(refreshCalendar, 0);
      }
    });
    calendar.render();
    byId('new-event').addEventListener('click', () => openEditor());
    byId('event-form').addEventListener('submit', submitEditor);
    byId('event-all-day').addEventListener('change', (event) => {
      const startInput = byId('event-start');
      const endInput = byId('event-end');
      const allDay = event.target.checked;
      const startPart = startInput.value.slice(0, 10);
      const endPart = endInput.value.slice(0, 10);
      startInput.type = allDay ? 'date' : 'datetime-local';
      endInput.type = allDay ? 'date' : 'datetime-local';
      startInput.value = allDay ? startPart : localInput(new Date(`${startPart}T00:00:00`));
      endInput.value = allDay ? endPart : localInput(new Date(`${endPart}T00:00:00`));
    });
    byId('cancel-event').addEventListener('click', () => dialog.close());
    byId('close-dialog').addEventListener('click', () => dialog.close());
    byId('delete-event').addEventListener('click', async () => {
      const nextEvents = events.filter((item) => item.id !== byId('event-id').value);
      if (await persist(nextEvents, timezoneDefinitions)) dialog.close();
    });
    byId('export-ics').addEventListener('click', exportICS);
    byId('load-media-catalog').addEventListener('click', loadMediaCatalog);
    byId('import-drive').addEventListener('click', async () => {
      try { const text = await readPickedICS(); if (text) await importText(text); }
      catch (error) { status(`Import Peergos impossible : ${error.message}`, 'error'); }
    });
    const contextPath = params.get('path');
    if (contextPath) {
      try {
        safeICSPath(contextPath);
        const importContext = document.createElement('button');
        importContext.type = 'button';
        importContext.textContent = 'Importer le fichier ouvert dans Peergos';
        byId('import-drive').insertAdjacentElement('afterend', importContext);
        importContext.addEventListener('click', async () => {
          importContext.disabled = true;
          try { await importText(await readICSPath(contextPath)); }
          catch (error) { status(`Import Peergos impossible : ${error.message}`, 'error'); }
          finally { importContext.disabled = false; }
        });
      } catch (error) { status(error.message, 'error'); }
    }
    byId('import-file').addEventListener('change', async (event) => {
      const file = event.target.files && event.target.files[0];
      if (!file) return;
      try {
        const importByteLimit = getImportByteLimit();
        if (Number.isFinite(file.size) && file.size > importByteLimit) throw new Error('Le fichier iCalendar dépasse la limite de taille autorisée pour le profil mémoire de cet appareil.');
        if (typeof file.stream !== 'function') throw new Error('Le navigateur ne permet pas de lire ce fichier en flux limité.');
        await importText(await readBoundedStream(file.stream(), importByteLimit, 'Le fichier iCalendar'));
      }
      catch (error) { status(`Import impossible : ${error.message}`, 'error'); }
      finally { event.target.value = ''; }
    });
    load().then(refreshCalendar);
  }

  window.CalendarRecurrence = { parseICS, serializeICS, expand: expandRecurring, expandEvents, editorDatesChanged, recurrenceForSelection, normalizeEventColor };
  document.addEventListener('DOMContentLoaded', start, { once: true });
})();
