import { describe, expect, it } from 'vitest';
import {
  computeInitialSchedule,
  effectiveDelayMs,
  effectiveHourlyLimit,
  rateWindow,
  retryDelayMs,
} from '../../src/utils/scheduling.js';

describe('effective delay', () => {
  it('uses the stricter (larger) of campaign and server delay', () => {
    expect(effectiveDelayMs(500, 2000)).toBe(2000);
    expect(effectiveDelayMs(5000, 2000)).toBe(5000);
    expect(effectiveDelayMs(-10, 0)).toBe(0);
  });
});

describe('effective hourly limit', () => {
  it('never exceeds the server maximum and takes the lowest configured limit', () => {
    expect(effectiveHourlyLimit(200)).toBe(200);
    expect(effectiveHourlyLimit(200, 50)).toBe(50);
    expect(effectiveHourlyLimit(200, 500)).toBe(200);
    expect(effectiveHourlyLimit(200, null, 30, undefined, 80)).toBe(30);
    expect(effectiveHourlyLimit(200, 0)).toBe(200);
  });
});

describe('initial schedule', () => {
  const now = new Date('2026-12-14T10:00:00.000Z');

  it('spaces recipients by the delay from the start time', () => {
    const start = new Date('2026-12-14T12:00:00.000Z');
    const times = computeInitialSchedule(start, 3, 2000, now).map((d) => d.toISOString());
    expect(times).toEqual([
      '2026-12-14T12:00:00.000Z',
      '2026-12-14T12:00:02.000Z',
      '2026-12-14T12:00:04.000Z',
    ]);
  });

  it('starts now when the requested start is in the past', () => {
    const times = computeInitialSchedule(new Date('2026-12-14T09:00:00.000Z'), 2, 1000, now);
    expect(times[0]!.toISOString()).toBe('2026-12-14T10:00:00.000Z');
    expect(times[1]!.toISOString()).toBe('2026-12-14T10:00:01.000Z');
  });
});

describe('rate-limit window', () => {
  it('aligns one-hour windows to UTC clock hours', () => {
    const t = Date.parse('2026-12-14T14:37:12.345Z');
    const w = rateWindow(t, 3_600_000);
    expect(new Date(w.start).toISOString()).toBe('2026-12-14T14:00:00.000Z');
    expect(new Date(w.end).toISOString()).toBe('2026-12-14T15:00:00.000Z');
  });

  it('boundaries belong to the next window', () => {
    const t = Date.parse('2026-12-14T15:00:00.000Z');
    expect(new Date(rateWindow(t, 3_600_000).start).toISOString()).toBe('2026-12-14T15:00:00.000Z');
    expect(rateWindow(t - 1, 3_600_000).index).toBe(rateWindow(t, 3_600_000).index - 1);
  });

  it('supports shortened windows for tests', () => {
    expect(rateWindow(12_500, 5000)).toEqual({ index: 2, start: 10_000, end: 15_000 });
  });
});

describe('retry back-off', () => {
  it('grows exponentially and is capped', () => {
    const noJitter = () => 0.5;
    expect(retryDelayMs(1, 1000, 60_000, noJitter)).toBe(1000);
    expect(retryDelayMs(2, 1000, 60_000, noJitter)).toBe(2000);
    expect(retryDelayMs(4, 1000, 60_000, noJitter)).toBe(8000);
    expect(retryDelayMs(20, 1000, 60_000, noJitter)).toBe(60_000);
  });

  it('applies at most ±20% jitter', () => {
    expect(retryDelayMs(3, 1000, 60_000, () => 0)).toBe(3200);
    expect(retryDelayMs(3, 1000, 60_000, () => 1)).toBe(4800);
  });
});
