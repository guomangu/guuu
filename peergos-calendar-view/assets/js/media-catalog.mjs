const DEFAULT_MAX_ITEMS = 10_000;
const MAX_SOURCE_KEY_LENGTH = 2_048;
const MIN_MEDIA_DATE = '0001-01-01';
const MAX_MEDIA_DATE = '9998-12-31';

function isValidISOCalendarDate(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00.000Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

function isValidISODate(value) {
  return isValidISOCalendarDate(value) && value >= MIN_MEDIA_DATE && value <= MAX_MEDIA_DATE;
}

function nextISODate(value) {
  const date = new Date(`${value}T00:00:00.000Z`);
  date.setUTCDate(date.getUTCDate() + 1);
  return date.toISOString().split('T', 1)[0];
}

function safeTitle(value) {
  if (typeof value !== 'string') return '';
  return value
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 180);
}

function sourceKeys(item) {
  const keys = [];
  const id = typeof item.id === 'string' ? item.id.trim() : '';
  if (id && id.length <= MAX_SOURCE_KEY_LENGTH) keys.push(`id:${id}`);

  const grantId = typeof item.grantId === 'string' ? item.grantId.trim() : '';
  const path = [item.mediaPath, item.relativePath, item.path]
    .find((candidate) => typeof candidate === 'string' && candidate.trim());
  if (grantId && path && `${grantId}:${path}`.length <= MAX_SOURCE_KEY_LENGTH) keys.push(`path:${grantId}:${path}`);
  else if (path && path.length <= MAX_SOURCE_KEY_LENGTH) keys.push(`path:${path}`);

  const title = safeTitle(item.title);
  const date = item.type === 'movie' ? item.releaseDate : (item.airDate || item.releaseDate);
  if (!keys.length && title && isValidISODate(date)) keys.push(`fallback:${item.type}:${title}:${date}`);
  return [...new Set(keys)];
}

function stableEventId(key, item) {
  const publicId = typeof item.id === 'string' ? item.id.trim() : '';
  if (/^[A-Za-z0-9._-]{1,120}$/.test(publicId)) return `media-release:${publicId}`;

  // FNV-1a 64-bit keeps grant/path keys out of the visible FullCalendar id.
  // It is used for stable presentation identity, never as an authorization token.
  let hash = 0xcbf29ce484222325n;
  const prime = 0x100000001b3n;
  for (let index = 0; index < key.length; index += 1) {
    hash ^= BigInt(key.charCodeAt(index));
    hash = BigInt.asUintN(64, hash * prime);
  }
  return `media-release:${hash.toString(16).padStart(16, '0')}`;
}

/**
 * Convert untrusted Media Center catalog items into read-only calendar events.
 * Movies with releaseDate repeat as annual anniversaries. Episodes use a
 * one-time airDate/releaseDate. Ambiguous or missing types stay one-time.
 */
export function parseMediaReleaseCatalog(value, options = {}) {
  const rawLimit = options.maxItems ?? DEFAULT_MAX_ITEMS;
  const maxItems = Number.isSafeInteger(rawLimit) && rawLimit >= 0
    ? Math.min(rawLimit, DEFAULT_MAX_ITEMS)
    : DEFAULT_MAX_ITEMS;
  if (!value || typeof value !== 'object' || Array.isArray(value) || !Array.isArray(value.items)) {
    return { events: [], accepted: 0, skipped: 0, truncated: false };
  }

  const truncated = value.items.length > maxItems;
  const items = value.items.slice(0, maxItems);
  const events = [];
  const seen = new Set();
  let skipped = truncated ? value.items.length - maxItems : 0;

  for (const item of items) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      skipped += 1;
      continue;
    }
    const type = typeof item.type === 'string' ? item.type.trim().toLowerCase() : '';
    const unsupportedType = ['music', 'audiobook', 'comic', 'podcast', 'audio'].includes(type);
    const dateMode = type === 'movie' ? 'annual' : 'single';
    const date = type === 'movie' ? item.releaseDate
      : type === 'episode' ? (item.airDate || item.releaseDate)
        : !unsupportedType ? (item.airDate || item.releaseDate)
          : '';
    const title = safeTitle(item.title);
    const keys = sourceKeys(item);
    if (!title || !isValidISODate(date) || !keys.length) {
      skipped += 1;
      continue;
    }
    if (keys.some((key) => seen.has(key))) {
      skipped += 1;
      continue;
    }
    keys.forEach((key) => seen.add(key));
    events.push({
      id: stableEventId(keys[0], item),
      title,
      start: date,
      end: nextISODate(date),
      allDay: true,
      extendedProps: { readOnlySource: 'media-catalog', dateMode },
    });
  }

  return { events, accepted: events.length, skipped, truncated };
}

function boundaryDate(value) {
  if (value instanceof Date) {
    if (!Number.isFinite(value.getTime())) return '';
    const year = String(value.getFullYear()).padStart(4, '0');
    const month = String(value.getMonth() + 1).padStart(2, '0');
    const day = String(value.getDate()).padStart(2, '0');
    const result = `${year}-${month}-${day}`;
    return isValidISOCalendarDate(result) && result >= MIN_MEDIA_DATE && result <= '9999-12-31' ? result : '';
  }
  if (typeof value === 'string') {
    const result = value.slice(0, 10);
    return isValidISOCalendarDate(result) && result >= MIN_MEDIA_DATE && result <= '9999-12-31' ? result : '';
  }
  return '';
}

/**
 * Expand source releases only inside the FullCalendar visible range [start,end).
 * The output count and per-item year span are bounded to avoid untrusted catalogs
 * causing unbounded work. Annual movie occurrences keep a stable year-qualified id.
 */
export function expandMediaReleaseEvents(events, rangeStart, rangeEnd, options = {}) {
  const start = boundaryDate(rangeStart);
  const end = boundaryDate(rangeEnd);
  const rawLimit = options.maxOccurrences ?? DEFAULT_MAX_ITEMS;
  const maxOccurrences = Number.isSafeInteger(rawLimit) && rawLimit >= 0
    ? Math.min(rawLimit, DEFAULT_MAX_ITEMS)
    : DEFAULT_MAX_ITEMS;
  if (!start || !end || end <= start || !Array.isArray(events)) return { events: [], truncated: false };

  const output = [];
  let truncated = false;
  const add = (event, date, occurrenceYear = '') => {
    if (date < start || date >= end) return true;
    if (output.length >= maxOccurrences) {
      truncated = true;
      return false;
    }
    output.push({
      ...event,
      id: occurrenceYear ? `${event.id}:${occurrenceYear}` : event.id,
      start: date,
      end: nextISODate(date),
      allDay: true,
      extendedProps: { ...event.extendedProps, sourceId: event.id },
    });
    return true;
  };

  for (const event of events) {
    if (!event || !isValidISODate(event.start)) continue;
    if (event.extendedProps?.dateMode !== 'annual') {
      if (!add(event, event.start)) break;
      continue;
    }

    const sourceYear = Number(event.start.slice(0, 4));
    const monthDay = event.start.slice(5, 7) + event.start.slice(8, 10);
    const firstYear = Math.max(sourceYear, Number(start.slice(0, 4)));
    const lastYear = Math.min(9999, Number(end.slice(0, 4)));
    if (lastYear < firstYear) continue;
    const availableYears = lastYear - firstYear + 1;
    const yearsToScan = Math.min(availableYears, 500);
    if (yearsToScan < availableYears) truncated = true;

    for (let offset = 0; offset < yearsToScan; offset += 1) {
      const year = firstYear + offset;
      const occurrenceDate = `${String(year).padStart(4, '0')}-${monthDay.slice(0, 2)}-${monthDay.slice(2, 4)}`;
      if (!isValidISODate(occurrenceDate)) continue; // e.g. 29 February in a common year
      if (!add(event, occurrenceDate, year)) break;
    }
    if (truncated && output.length >= maxOccurrences) break;
  }

  return { events: output, truncated };
}
