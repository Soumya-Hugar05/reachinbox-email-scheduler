/** Pure scheduling maths, shared by the API and the worker. */

export function effectiveDelayMs(requestedDelayMs: number, serverMinDelayMs: number): number {
  return Math.max(Math.max(0, Math.floor(requestedDelayMs)), serverMinDelayMs);
}

export function effectiveHourlyLimit(
  serverMax: number,
  ...limits: Array<number | null | undefined>
): number {
  return limits.reduce<number>(
    (acc, l) => (typeof l === 'number' && l > 0 ? Math.min(acc, Math.floor(l)) : acc),
    serverMax,
  );
}

/**
 * Initial timestamps: recipient i is planned for start + i * delay.
 * If the requested start is in the past the campaign starts "now".
 */
export function computeInitialSchedule(
  startAt: Date,
  count: number,
  delayMs: number,
  now: Date = new Date(),
): Date[] {
  const base = Math.max(startAt.getTime(), now.getTime());
  return Array.from({ length: count }, (_, i) => new Date(base + i * delayMs));
}

export interface RateWindow {
  index: number;
  start: number;
  end: number;
}

/**
 * Fixed windows aligned to the Unix epoch. With the default 3_600_000 ms
 * window this is exactly the UTC clock hour (e.g. 14:00:00.000–14:59:59.999Z).
 */
export function rateWindow(nowMs: number, windowMs: number): RateWindow {
  const index = Math.floor(nowMs / windowMs);
  const start = index * windowMs;
  return { index, start, end: start + windowMs };
}

/** Exponential backoff with ±20% jitter, capped. */
export function retryDelayMs(
  attempt: number,
  baseMs: number,
  maxMs = 60 * 60 * 1000,
  random: () => number = Math.random,
): number {
  const exp = Math.min(baseMs * 2 ** Math.max(0, attempt - 1), maxMs);
  const jitter = exp * 0.2 * (random() * 2 - 1);
  return Math.max(0, Math.round(exp + jitter));
}
