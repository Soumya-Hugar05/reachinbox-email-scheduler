import { describe, expect, it } from 'vitest';
import {
  analyzeRecipients,
  isValidEmail,
  normalizeEmail,
  splitRecipientText,
} from '../../src/utils/email.js';

describe('email validation', () => {
  it.each([
    'jane@example.com',
    'Jane.Doe+tag@Sub.Example.co.uk',
    'a_b-c@domain.io',
    "o'reilly@example.org",
    'user@xn--bcher-kva.example',
  ])('accepts %s', (e) => expect(isValidEmail(e)).toBe(true));

  it.each([
    '',
    'plainaddress',
    '@example.com',
    'jane@',
    'jane@example',
    'jane@@example.com',
    'jane..doe@example.com',
    '.jane@example.com',
    'jane.@example.com',
    'jane@-example.com',
    'jane@example.c',
    'jane doe@example.com',
    `${'a'.repeat(65)}@example.com`,
    `a@${'b'.repeat(250)}.com`,
  ])('rejects %s', (e) => expect(isValidEmail(e)).toBe(false));

  it('normalises case, whitespace, mailto: and angle brackets', () => {
    expect(normalizeEmail('  <MAILTO:Jane@Example.COM> ')).toBe('jane@example.com');
    expect(normalizeEmail('mailto:Bob@x.io')).toBe('bob@x.io');
  });
});

describe('recipient analysis', () => {
  it('validates, de-duplicates case-insensitively and preserves order', () => {
    const r = analyzeRecipients(['b@x.io', 'A@x.io', 'bad', 'B@X.IO', ' a@x.io ', '', 'c@x.io']);
    expect(r.valid).toEqual(['b@x.io', 'a@x.io', 'c@x.io']);
    expect(r.invalid).toEqual(['bad']);
    expect(r.duplicates).toEqual(['b@x.io', 'a@x.io']);
  });

  it('handles 10,000 addresses quickly', () => {
    const list = Array.from({ length: 10_000 }, (_, i) => `user${i % 9000}@example.com`);
    const t = performance.now();
    const r = analyzeRecipients(list);
    expect(performance.now() - t).toBeLessThan(500);
    expect(r.valid).toHaveLength(9000);
    expect(r.duplicates).toHaveLength(1000);
  });
});

describe('splitRecipientText', () => {
  it('splits on commas, semicolons, newlines and whitespace and strips quotes', () => {
    expect(splitRecipientText('a@x.io, b@x.io;c@x.io\n"d@x.io"\r\n e@x.io\t f@x.io')).toEqual([
      'a@x.io',
      'b@x.io',
      'c@x.io',
      'd@x.io',
      'e@x.io',
      'f@x.io',
    ]);
  });
});
