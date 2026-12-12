/**
 * Safe color values for Agenda events.
 *
 * RFC 7986 represents VEVENT colors using CSS3 color names. Keep the accepted
 * set intentionally small so imported iCalendar values can never become
 * arbitrary CSS and every option remains useful against FullCalendar's white
 * event text.
 */
export const DEFAULT_EVENT_COLOR = 'teal';

export const EVENT_COLOR_OPTIONS = Object.freeze([
  Object.freeze({ value: 'navy', label: 'Bleu nuit' }),
  Object.freeze({ value: 'firebrick', label: 'Rouge brique' }),
  Object.freeze({ value: 'darkgreen', label: 'Vert forêt' }),
  Object.freeze({ value: 'darkmagenta', label: 'Magenta' }),
  Object.freeze({ value: 'teal', label: 'Sarcelle' }),
  Object.freeze({ value: 'saddlebrown', label: 'Brun selle' }),
]);

const ALLOWED_EVENT_COLORS = new Set(EVENT_COLOR_OPTIONS.map(({ value }) => value));

/** Return whether a value names one of the supported CSS3 palette colors. */
export function isEventColor(value) {
  return typeof value === 'string'
    && ALLOWED_EVENT_COLORS.has(value.trim().toLowerCase());
}

/**
 * Return the canonical allowlisted color name.
 * Missing, malformed, or unsupported values consistently use the default.
 */
export function normalizeEventColor(value) {
  if (typeof value !== 'string') return DEFAULT_EVENT_COLOR;
  const canonical = value.trim().toLowerCase();
  return ALLOWED_EVENT_COLORS.has(canonical) ? canonical : DEFAULT_EVENT_COLOR;
}
