/**
 * The API stores and returns UTC ISO-8601 timestamps; the UI shows them in the
 * browser's local time zone.
 */

const pad = (n: number) => String(n).padStart(2, '0');

/** Value for <input type="datetime-local"> in local time. */
export function toLocalInputValue(date: Date): string {
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

/** Converts a datetime-local value (local wall-clock time) to a UTC ISO string. */
export function localInputToUtcIso(value: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/.exec(value);
  if (!m) throw new Error('Invalid date/time');
  const [, y, mo, d, h, mi] = m.map(Number) as [number, number, number, number, number, number];
  const local = new Date(y, mo - 1, d, h, mi, 0, 0);
  if (Number.isNaN(local.getTime()) || local.getMonth() !== mo - 1) throw new Error('Invalid date/time');
  return local.toISOString();
}

export const userTimeZone = (): string => Intl.DateTimeFormat().resolvedOptions().timeZone;

const dateTimeFmt = () =>
  new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });

export function formatDateTime(iso: string | null | undefined): string {
  if (!iso) return '—';
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? '—' : dateTimeFmt().format(d);
}

/** Compact list format: time today, "Mon 14 10:30" this week, otherwise the date. */
export function formatListTime(iso: string | null | undefined, now: Date = new Date()): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  const sameDay = d.toDateString() === now.toDateString();
  if (sameDay) return new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' }).format(d);
  const sameYear = d.getFullYear() === now.getFullYear();
  return new Intl.DateTimeFormat(undefined, {
    month: 'short',
    day: 'numeric',
    ...(sameYear ? { hour: 'numeric', minute: '2-digit' } : { year: 'numeric' }),
  }).format(d);
}

export function formatRelative(iso: string, now: Date = new Date()): string {
  const diffMs = new Date(iso).getTime() - now.getTime();
  const rtf = new Intl.RelativeTimeFormat(undefined, { numeric: 'auto' });
  const abs = Math.abs(diffMs);
  if (abs < 60_000) return rtf.format(Math.round(diffMs / 1000), 'second');
  if (abs < 3_600_000) return rtf.format(Math.round(diffMs / 60_000), 'minute');
  if (abs < 86_400_000) return rtf.format(Math.round(diffMs / 3_600_000), 'hour');
  return rtf.format(Math.round(diffMs / 86_400_000), 'day');
}

/**
 * Estimated time of the last send, taking the delay and the hourly cap into
 * account (fixed UTC-aligned windows, like the server). An estimate only:
 * other campaigns on the same sender share its capacity.
 */
export function estimateLastSend(
  start: Date,
  count: number,
  delayMs: number,
  hourlyLimit: number,
  windowMs = 3_600_000,
): Date {
  if (count <= 0) return start;
  let t = start.getTime();
  let window = Math.floor(t / windowMs);
  let inWindow = 0;
  for (let i = 0; i < count; i++) {
    if (i > 0) t += delayMs;
    if (Math.floor(t / windowMs) !== window) {
      window = Math.floor(t / windowMs);
      inWindow = 0;
    }
    if (inWindow >= hourlyLimit) {
      window += 1;
      t = window * windowMs;
      inWindow = 0;
    }
    inWindow++;
  }
  return new Date(t);
}

export function formatDuration(ms: number): string {
  if (ms < 60_000) return `${Math.round(ms / 1000)} s`;
  const minutes = Math.round(ms / 60_000);
  if (minutes < 60) return `${minutes} min`;
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return m ? `${h} h ${m} min` : `${h} h`;
}
