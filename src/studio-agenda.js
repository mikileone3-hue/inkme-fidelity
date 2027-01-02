// Calendar arithmetic uses noon; appointment instants use the studio time zone.
export const STUDIO_TIME_ZONE = 'Europe/Rome';
const romeParts = new Intl.DateTimeFormat('en-GB', {
  timeZone: STUDIO_TIME_ZONE, year: 'numeric', month: '2-digit', day: '2-digit',
  hour: '2-digit', minute: '2-digit', hourCycle: 'h23'
});

export function romeDateTime(value = new Date()) {
  const date = value instanceof Date ? value : new Date(value);
  if (!Number.isFinite(date.getTime())) return null;
  const parts = Object.fromEntries(romeParts.formatToParts(date).map(p => [p.type, p.value]));
  return { date: `${parts.year}-${parts.month}-${parts.day}`, time: `${parts.hour}:${parts.minute}` };
}

// Reject nonexistent and ambiguous wall times at daylight-saving transitions.
export function romeInstant(day, time) {
  if (!parseDay(day) || !validTime(time)) return null;
  const wall = Date.parse(day + 'T' + time + ':00Z');
  const matches = [60, 120].map(offset => new Date(wall - offset * 60000))
    .filter(date => {
      const local = romeDateTime(date);
      return local?.date === day && local.time === time;
    });
  return matches.length === 1 ? matches[0].toISOString() : null;
}

// Noon avoids daylight-saving transitions at midnight.
export function dayKey(date) {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function parseDay(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const [y, m, d] = value.split('-').map(Number);
  const date = new Date(y, m - 1, d, 12);
  return dayKey(date) === value ? date : null;
}

export function addDays(value, count) {
  const date = parseDay(value);
  if (!date) return null;
  date.setDate(date.getDate() + count);
  return dayKey(date);
}

export function addMonths(value, count) {
  const date = parseDay(value);
  if (!date) return null;
  const day = date.getDate();
  date.setDate(1);
  date.setMonth(date.getMonth() + count);
  const last = new Date(date.getFullYear(), date.getMonth() + 1, 0).getDate();
  date.setDate(Math.min(day, last));
  return dayKey(date);
}

export function weekStart(value) {
  const date = parseDay(value);
  return date ? addDays(value, -((date.getDay() + 6) % 7)) : null;
}

export function calendarDays(value, mode) {
  const date = parseDay(value);
  if (!date) return [];
  if (mode === 'day') return [value];
  if (mode === 'week') {
    const first = weekStart(value);
    return Array.from({ length: 7 }, (_, i) => addDays(first, i));
  }
  const first = dayKey(new Date(date.getFullYear(), date.getMonth(), 1, 12));
  const start = weekStart(first);
  const last = new Date(date.getFullYear(), date.getMonth() + 1, 0).getDate();
  const offset = (parseDay(first).getDay() + 6) % 7;
  return Array.from({ length: Math.ceil((offset + last) / 7) * 7 }, (_, i) => addDays(start, i));
}

export function validTime(value) {
  return typeof value === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(value);
}

export function confirmedConflict(appointments, date, time, duration, excludeId) {
  if (!parseDay(date) || !validTime(time) || !Number.isInteger(duration) || duration < 1) return false;
  const instant = romeInstant(date, time);
  if (!instant) return false;
  const start = Date.parse(instant);
  const end = start + duration * 60000;
  return appointments.some(a => {
    if (!a || String(a.id) === String(excludeId ?? '') ||
      String(a.status ?? '').toLowerCase() !== 'confermato' || !parseDay(a.date) || !validTime(a.time)) return false;
    const otherInstant = a.appointment_date || romeInstant(a.date, a.time);
    const other = Date.parse(otherInstant);
    const minutes = Number(a.duration_minutes);
    const length = Number.isInteger(minutes) && minutes > 0 && minutes <= 1440 ? minutes : 1440;
    return start < other + length * 60000 && other < end;
  });
}
