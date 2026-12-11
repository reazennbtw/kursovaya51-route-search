const ISO_UTC_TIMESTAMP = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})\.(\d{3})Z$/;

/**
 * Parse only canonical ISO UTC timestamps emitted by Date.prototype.toISOString().
 * Date() alone normalizes impossible dates such as February 30 into March, so
 * compare every UTC component with the original input before accepting it.
 */
export function parseIsoUtcTimestamp(value) {
  if (typeof value !== 'string') return null;
  const match = ISO_UTC_TIMESTAMP.exec(value);
  if (!match) return null;

  const [year, month, day, hour, minute, second, millisecond] = match.slice(1).map(Number);
  if (month < 1 || month > 12 || day < 1 || day > 31 || hour > 23 || minute > 59 || second > 59) {
    return null;
  }

  const date = new Date(0);
  date.setUTCFullYear(year, month - 1, day);
  date.setUTCHours(hour, minute, second, millisecond);
  if (
    date.getUTCFullYear() !== year ||
    date.getUTCMonth() !== month - 1 ||
    date.getUTCDate() !== day ||
    date.getUTCHours() !== hour ||
    date.getUTCMinutes() !== minute ||
    date.getUTCSeconds() !== second ||
    date.getUTCMilliseconds() !== millisecond
  ) {
    return null;
  }
  return date;
}

export function formatUtcTimestamp(value) {
  const date = parseIsoUtcTimestamp(value);
  if (!date) return '—';
  return `${new Intl.DateTimeFormat('ru-RU', {
    timeZone: 'UTC', day: '2-digit', month: '2-digit', year: 'numeric',
    hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
  }).format(date)} UTC`;
}
