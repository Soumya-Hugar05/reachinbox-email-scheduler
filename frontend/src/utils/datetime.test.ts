import { describe, expect, it } from 'vitest';
import { estimateLastSend, formatDuration, localInputToUtcIso, toLocalInputValue } from './datetime';

describe('local datetime conversion', () => {
  it('round-trips a datetime-local value through UTC', () => {
    const d = new Date(2027, 2, 14, 9, 30);
    const value = toLocalInputValue(d);
    expect(value).toBe('2027-03-14T09:30');
    expect(new Date(localInputToUtcIso(value)).getTime()).toBe(d.getTime());
  });

  it('rejects malformed and impossible dates', () => {
    expect(() => localInputToUtcIso('2027-13-01T10:00')).toThrow();
    expect(() => localInputToUtcIso('2027-02-30T10:00')).toThrow();
    expect(() => localInputToUtcIso('tomorrow')).toThrow();
  });
});

describe('estimateLastSend', () => {
  const H = 3_600_000;
  const start = new Date(Date.UTC(2027, 0, 1, 10, 0, 0));

  it('spaces emails by the delay when under the hourly limit', () => {
    expect(estimateLastSend(start, 10, 2000, 100).getTime()).toBe(start.getTime() + 9 * 2000);
  });

  it('moves emails beyond the hourly limit into following UTC-hour windows', () => {
    // 5 per hour: emails 6-10 start at 11:00, 11-12 at 12:00.
    const last = estimateLastSend(start, 12, 1000, 5);
    expect(last.getTime()).toBe(start.getTime() + 2 * H + 1000);
  });

  it('returns the start for an empty campaign', () => {
    expect(estimateLastSend(start, 0, 1000, 5)).toEqual(start);
  });
});

describe('formatDuration', () => {
  it.each([
    [5000, '5 s'],
    [120_000, '2 min'],
    [3_600_000, '1 h'],
    [5_400_000, '1 h 30 min'],
  ])('%i ms → %s', (ms, text) => expect(formatDuration(ms)).toBe(text));
});
