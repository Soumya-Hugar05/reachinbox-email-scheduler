import { describe, expect, it } from 'vitest';
import { analyzeRecipients, isValidEmail, parseCsvText, parseRecipientFile, parseTextList, RecipientFileError } from './recipients';

describe('isValidEmail', () => {
  it.each(['a@b.co', 'First.Last+tag@Example.COM', '<x@y.org>', 'mailto:x@y.org'])('accepts %s', (e) => expect(isValidEmail(e)).toBe(true));
  it.each(['', 'plain', 'a@b', 'a@@b.com', '.a@b.com', 'a..b@c.com', 'a@b.c1', 'a b@c.com'])('rejects %s', (e) => expect(isValidEmail(e)).toBe(false));
});

describe('analyzeRecipients', () => {
  it('normalises, de-duplicates case-insensitively and reports invalid entries', () => {
    const r = analyzeRecipients(['A@x.com', 'a@X.com', 'bad', ' b@y.org ', '']);
    expect(r.valid).toEqual(['a@x.com', 'b@y.org']);
    expect(r.duplicates).toEqual(['a@x.com']);
    expect(r.invalid).toEqual(['bad']);
  });
});

describe('parseCsvText', () => {
  it('uses the header email column', () => {
    const r = parseCsvText('name,Email,company\nAnn,ann@x.com,X\nBob,bob@y.com,Y\nCat,not-an-email,Z\n');
    expect(r.column).toBe('Email');
    expect(r.valid).toEqual(['ann@x.com', 'bob@y.com']);
    expect(r.invalid).toEqual(['not-an-email']);
    expect(r.rows).toBe(3);
  });

  it('detects the email column without a recognised header', () => {
    const r = parseCsvText('who,contact\nAnn,ann@x.com\nBob,bob@y.com\n');
    expect(r.column).toBe('contact');
    expect(r.valid).toEqual(['ann@x.com', 'bob@y.com']);
  });

  it('handles headerless files where the first row is data', () => {
    const r = parseCsvText('ann@x.com,Ann\nbob@y.com,Bob\n');
    expect(r.valid).toEqual(['ann@x.com', 'bob@y.com']);
  });

  it('handles quoted fields, CRLF and a byte-order mark', () => {
    const bom = String.fromCharCode(0xfeff);
    const r = parseCsvText(`${bom}email,note\r\n"ann@x.com","hello, world"\r\n`);
    expect(r.valid).toEqual(['ann@x.com']);
  });
});

describe('parseTextList', () => {
  it('splits on newlines, commas, semicolons and spaces', () => {
    const r = parseTextList('a@x.com\nb@x.com, c@x.com; d@x.com e@x.com\na@x.com');
    expect(r.valid).toHaveLength(5);
    expect(r.duplicates).toEqual(['a@x.com']);
  });
});

describe('parseRecipientFile', () => {
  it('rejects unsupported extensions and empty files', async () => {
    await expect(parseRecipientFile(new File(['a@x.com'], 'list.xlsx'))).rejects.toBeInstanceOf(RecipientFileError);
    await expect(parseRecipientFile(new File([], 'list.csv'))).rejects.toThrow('empty');
  });

  it('parses .txt and .csv files', async () => {
    expect((await parseRecipientFile(new File(['a@x.com\nb@x.com'], 'list.txt'))).valid).toHaveLength(2);
    expect((await parseRecipientFile(new File(['email\na@x.com'], 'list.CSV'))).valid).toEqual(['a@x.com']);
  });
});
