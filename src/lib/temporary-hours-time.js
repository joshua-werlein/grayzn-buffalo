const chicago = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'America/Chicago', year: 'numeric', month: '2-digit', day: '2-digit',
  hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
});

function parts(ms) {
  return Object.fromEntries(chicago.formatToParts(ms).map(part => [part.type, part.value]));
}

export function hoursDate(ms) {
  const {year, month, day} = parts(ms);
  return `${year}-${month}-${day}`;
}

export function dateOffset(date, days) {
  const ms = Date.parse(`${date}T00:00:00Z`);
  return new Date(ms + days * 86400000).toISOString().slice(0, 10);
}

export function validHoursDate(date) {
  return typeof date === 'string' && /^\d{4}-\d\d-\d\d$/.test(date)
    && Number.isFinite(Date.parse(date)) && dateOffset(date, 0) === date;
}

function wallMs(ms) {
  const p = parts(ms);
  return Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute, +p.second);
}

// Explicit ambiguous/nonexistent times need review. The default 2 AM expiry
// advances to the first valid wall minute on the spring transition.
export function hoursInstant(date, minutes, defaultExpiry = false) {
  if (!validHoursDate(date) || !Number.isInteger(minutes) || minutes < 0 || minutes >= 1440) return null;
  const wall = Date.parse(`${date}T00:00:00Z`) + minutes * 60000;
  const offsets = new Set([-86400000, 86400000].map(offset => wallMs(wall + offset) - wall - offset));
  for (let step = 0; step <= (defaultExpiry ? 120 : 0); step++) {
    const target = wall + step * 60000;
    const matches = [...offsets].map(offset => target - offset).filter(ms => wallMs(ms) === target);
    if (matches.length) return matches.length === 1 ? matches[0] : null;
  }
  return null;
}

export function hoursExpiry(date) {
  return hoursInstant(dateOffset(date, 1), 120, true);
}

export function hourMinute(ms) {
  const {hour, minute} = parts(ms);
  return +hour * 60 + +minute;
}

export function hoursClock(minutes) {
  const hour = Math.floor(minutes / 60);
  const minute = minutes % 60;
  return `${hour % 12 || 12}${minute ? ':' + String(minute).padStart(2, '0') : ''} ${hour < 12 ? 'AM' : 'PM'}`;
}
