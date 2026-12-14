import type { EmailStatus } from '@prisma/client';
import { describe, expect, it } from 'vitest';
import {
  CLAIMABLE_STATUSES,
  canTransition,
  isTerminal,
  predecessorsOf,
  TERMINAL_STATUSES,
  TRANSITIONS,
} from '../../src/utils/statusMachine.js';

const ALL = Object.keys(TRANSITIONS) as EmailStatus[];

describe('email status machine', () => {
  it('only claimable states can enter PROCESSING', () => {
    expect(predecessorsOf('PROCESSING').sort()).toEqual([...CLAIMABLE_STATUSES].sort());
  });

  it('terminal states never transition (prevents resends)', () => {
    for (const from of TERMINAL_STATUSES) {
      for (const to of ALL) expect(canTransition(from, to)).toBe(false);
      expect(isTerminal(from)).toBe(true);
    }
  });

  it('SENT, FAILED and DELIVERY_UNKNOWN are reachable only from PROCESSING', () => {
    for (const s of ['SENT', 'FAILED', 'DELIVERY_UNKNOWN'] as const) {
      expect(predecessorsOf(s)).toEqual(['PROCESSING']);
    }
  });

  it('a scheduled email cannot jump straight to SENT', () => {
    expect(canTransition('SCHEDULED', 'SENT')).toBe(false);
    expect(canTransition('RATE_LIMITED', 'SENT')).toBe(false);
  });

  it('throttling returns PROCESSING to a waiting state', () => {
    expect(canTransition('PROCESSING', 'RATE_LIMITED')).toBe(true);
    expect(canTransition('PROCESSING', 'SCHEDULED')).toBe(true);
    expect(canTransition('PROCESSING', 'RETRYING')).toBe(true);
  });
});
