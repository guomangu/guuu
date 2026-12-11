import ICAL from '../vendor/ical.min.js';

(() => {
  'use strict';

  window.ICAL = ICAL;
  const DATA_URL = '/peergos-api/v0/data/calendar.json';
  const PICKER_URL = '/peergos-api/v0/file-picker?extension=ics';
  const SAVE_URL = '/peergos-api/v0/save/calendar.ics';
  const byId = (id) => document.getElementById(id);
  const dialog = byId('event-dialog');
  let calendar;
  let events = [];

  function status(message, kind = 'info') {
    const node = byId('status');
    node.textContent = message;
    node.dataset.kind = kind;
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

  function parseICS(text) {
    if (typeof window.ICAL === 'undefined') throw new Error('Le parseur iCalendar local n’est pas chargé.');
    const root = new window.ICAL.Component(window.ICAL.parse(text));
    return root.getAllSubcomponents('vevent').map((component) => {
      const event = new window.ICAL.Event(component);
      const start = event.startDate.toJSDate();
      const end = event.endDate.toJSDate();
      const allDay = Boolean(event.startDate.isDate);
      const rule = component.getFirstPropertyValue('rrule');
      return {
        id: String(event.uid || crypto.randomUUID()),
        title: String(event.summary || 'Sans titre'),
        start: allDay ? event.startDate.toString() : start.toISOString(),
        end: allDay ? event.endDate.toString() : end.toISOString(),
        allDay,
        location: String(event.location || ''),
        description: String(event.description || ''),
        rrule: rule && typeof rule.toString === 'function' ? rule.toString() : ''
      };
    });
  }

  function serializeICS(items) {
    const lines = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//guuu//Peergos Agenda//FR'];
    for (const item of items) {
      lines.push('BEGIN:VEVENT', `UID:${escapeICS(item.id)}`, `DTSTAMP:${new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z')}`);
      lines.push(item.allDay ? `DTSTART;VALUE=DATE:${parseDate(item.start, true)}` : `DTSTART:${parseDate(item.start, false)}`);
      lines.push(item.allDay ? `DTEND;VALUE=DATE:${parseDate(item.end, true)}` : `DTEND:${parseDate(item.end, false)}`);
      lines.push(`SUMMARY:${escapeICS(item.title)}`);
      if (item.location) lines.push(`LOCATION:${escapeICS(item.location)}`);
      if (item.description) lines.push(`DESCRIPTION:${escapeICS(item.description)}`);
      if (item.rrule) lines.push(`RRULE:${safeRRule(item.rrule)}`);
      lines.push('END:VEVENT');
    }
    lines.push('END:VCALENDAR');
    return lines.join('\r\n') + '\r\n';
  }

  function expandRecurring(item, rangeStart, rangeEnd) {
    const match = String(item.rrule || '').match(/(?:^|;)FREQ=(DAILY|WEEKLY|MONTHLY|YEARLY)(?:;|$)/i);
    if (!match) return [{ ...item }];
    const freq = match[1].toUpperCase();
    const interval = Math.max(1, Number((item.rrule.match(/(?:^|;)INTERVAL=(\d+)/i) || [])[1] || 1));
    const countText = (item.rrule.match(/(?:^|;)COUNT=(\d+)/i) || [])[1];
    const untilText = (item.rrule.match(/(?:^|;)UNTIL=([^;]+)/i) || [])[1];
    const countLimit = countText ? Number(countText) : Infinity;
    let until = null;
    if (untilText) {
      const matchUntil = untilText.match(/^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2})Z?)?$/);
      if (matchUntil) until = new Date(Date.UTC(Number(matchUntil[1]), Number(matchUntil[2]) - 1, Number(matchUntil[3]), Number(matchUntil[4] || 23), Number(matchUntil[5] || 59), Number(matchUntil[6] || 59)));
    }
    const initial = new Date(item.start);
    const duration = Math.max(0, new Date(item.end).getTime() - initial.getTime());
    const result = [];
    let cursor = new Date(initial);
    for (let index = 0; index < 600 && index < countLimit; index += 1) {
      if (until && cursor > until) break;
      if (cursor >= rangeEnd) break;
      if (cursor >= rangeStart) {
        const occurrenceEnd = new Date(cursor.getTime() + duration);
        result.push({ ...item, id: `${item.id}#${index}`, start: item.allDay ? cursor.toISOString().slice(0, 10) : cursor.toISOString(), end: item.allDay ? occurrenceEnd.toISOString().slice(0, 10) : occurrenceEnd.toISOString(), extendedProps: { sourceId: item.id } });
      }
      if (freq === 'DAILY') cursor.setDate(cursor.getDate() + interval);
      else if (freq === 'WEEKLY') cursor.setDate(cursor.getDate() + 7 * interval);
      else if (freq === 'MONTHLY') cursor.setMonth(cursor.getMonth() + interval);
      else cursor.setFullYear(cursor.getFullYear() + interval);
    }
    return result;
  }

  function calendarEvents(rangeStart, rangeEnd) {
    return events.flatMap((item) => expandRecurring(item, rangeStart, rangeEnd));
  }

  function refreshCalendar() {
    if (!calendar) return;
    const range = calendar.view;
    calendar.removeAllEvents();
    calendar.addEventSource(calendarEvents(range.activeStart, range.activeEnd));
  }

  async function persist() {
    try {
      const response = await fetch(DATA_URL, {
        method: 'PUT',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({ events, updatedAt: Date.now() })
      });
      if (!response.ok) throw new Error(`Peergos a répondu HTTP ${response.status}.`);
      status('Événements enregistrés dans les données privées de l’application.');
      refreshCalendar();
      return true;
    } catch (error) {
      status(`Enregistrement impossible : ${error.message}`, 'error');
      return false;
    }
  }

  async function load() {
    try {
      const response = await fetch(DATA_URL, { credentials: 'same-origin', headers: { Accept: 'application/json' } });
      if (response.status === 404) return;
      if (!response.ok) throw new Error(`Peergos a répondu HTTP ${response.status}.`);
      const value = await response.json();
      if (!value || !Array.isArray(value.events)) throw new Error('Le calendrier privé a un format invalide.');
      events = value.events.filter((item) => item && typeof item.id === 'string' && typeof item.start === 'string' && typeof item.end === 'string');
    } catch (error) {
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
    byId('event-recurrence').value = item ? ((item.rrule || '').match(/FREQ=(DAILY|WEEKLY|MONTHLY)/i) || [])[1]?.toUpperCase() || '' : '';
    byId('delete-event').hidden = !item;
    dialog.showModal();
    byId('event-title').focus();
  }

  function submitEditor(formEvent) {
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
    const item = {
      id,
      title: byId('event-title').value.trim(),
      start: allDay ? startValue : start.toISOString(),
      end: allDay ? endValue : end.toISOString(),
      allDay,
      location: byId('event-location').value.trim(),
      description: byId('event-description').value.trim(),
      rrule: recurrence ? `FREQ=${recurrence}` : ''
    };
    if (!item.title) return;
    const index = events.findIndex((entry) => entry.id === id);
    if (index >= 0) events[index] = item;
    else events.push(item);
    dialog.close();
    persist();
  }

  async function readPickedICS() {
    const response = await fetch(PICKER_URL, { credentials: 'same-origin', headers: { Accept: 'application/json' } });
    if (!response.ok) throw new Error(`Le sélecteur Peergos a répondu HTTP ${response.status}.`);
    const paths = await response.json();
    if (!Array.isArray(paths)) throw new Error('Réponse inattendue du sélecteur Peergos.');
    if (!paths.length) return '';
    if (typeof paths[0] !== 'string' || !paths[0].startsWith('/') || paths[0].startsWith('//')) throw new Error('Le chemin retourné par Peergos est invalide.');
    let segments;
    try { segments = paths[0].slice(1).split('/').map((part) => decodeURIComponent(part)); }
    catch { throw new Error('Le chemin retourné par Peergos contient un encodage invalide.'); }
    if (segments.some((part) => !part || part === '.' || part === '..' || part.startsWith('.') || part.includes('/') || part.includes('\\'))) throw new Error('Le chemin retourné par Peergos contient un segment interdit.');
    const encoded = '/' + segments.map((part) => encodeURIComponent(part)).join('/');
    const fileResponse = await fetch(`/peergos-api/v0${encoded}`, { credentials: 'same-origin' });
    if (!fileResponse.ok) throw new Error(`Lecture du fichier refusée (HTTP ${fileResponse.status}).`);
    return fileResponse.text();
  }

  async function importText(text) {
    const incoming = parseICS(text);
    if (!incoming.length) throw new Error('Aucun événement VEVENT n’a été trouvé.');
    const seen = new Set(events.map((item) => item.id));
    let imported = 0;
    for (const item of incoming) {
      if (!seen.has(item.id)) {
        events.push(item);
        seen.add(item.id);
        imported += 1;
      }
    }
    if (await persist()) status(`${imported} événement(s) ajouté(s) depuis le fichier iCalendar.`);
  }

  async function exportICS() {
    try {
      const response = await fetch(SAVE_URL, { method: 'PUT', credentials: 'same-origin', headers: { 'Content-Type': 'text/calendar; charset=utf-8' }, body: serializeICS(events) });
      if (!response.ok) throw new Error(`Peergos a répondu HTTP ${response.status}.`);
      status('Export iCalendar transmis au dialogue de sauvegarde Peergos.');
    } catch (error) {
      status(`Export impossible : ${error.message}`, 'error');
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
      dateClick: (info) => {
        if (info.allDay) {
          const date = info.dateStr.slice(0, 10);
          const tomorrow = new Date(`${date}T00:00:00Z`);
          tomorrow.setUTCDate(tomorrow.getUTCDate() + 1);
          openEditor({ id: '', title: '', location: '', description: '', allDay: true, start: date, end: tomorrow.toISOString().slice(0, 10) });
        } else openEditor(null, info.date);
      },
      eventClick: (info) => openEditor(events.find((item) => item.id === (info.event.extendedProps.sourceId || info.event.id))),
      datesSet: () => setTimeout(refreshCalendar, 0)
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
      events = events.filter((item) => item.id !== byId('event-id').value);
      dialog.close();
      await persist();
    });
    byId('export-ics').addEventListener('click', exportICS);
    byId('import-drive').addEventListener('click', async () => {
      try { const text = await readPickedICS(); if (text) await importText(text); }
      catch (error) { status(`Import Peergos impossible : ${error.message}`, 'error'); }
    });
    byId('import-file').addEventListener('change', async (event) => {
      const file = event.target.files && event.target.files[0];
      if (!file) return;
      try { await importText(await file.text()); }
      catch (error) { status(`Import impossible : ${error.message}`, 'error'); }
      finally { event.target.value = ''; }
    });
    load().then(refreshCalendar);
  }

  document.addEventListener('DOMContentLoaded', start, { once: true });
})();
