/**
 * Pragmatic address validation (WHATWG "valid e-mail address" grammar plus
 * RFC 5321 length limits). It intentionally rejects quoted local parts and
 * IP-literal domains, which are not useful for bulk scheduling.
 */
const EMAIL_RE =
  /^[a-zA-Z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?(?:\.[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?)+$/;

export function normalizeEmail(raw: string): string {
  return raw
    .trim()
    .replace(/^<(.*)>$/, '$1')
    .trim()
    .replace(/^mailto:/i, '')
    .toLowerCase();
}

export function isValidEmail(raw: string): boolean {
  const email = normalizeEmail(raw);
  if (email.length === 0 || email.length > 254) return false;
  const [local, domain] = email.split('@');
  if (!local || !domain || local.length > 64) return false;
  if (local.startsWith('.') || local.endsWith('.') || local.includes('..')) return false;
  const tld = domain.split('.').pop() ?? '';
  if (!/^[a-z]{2,63}$|^xn--[a-z0-9-]{1,59}$/.test(tld)) return false;
  return EMAIL_RE.test(email);
}

export interface RecipientAnalysis {
  valid: string[];
  invalid: string[];
  duplicates: string[];
}

/** Validates, normalises and de-duplicates (case-insensitively) while preserving order. */
export function analyzeRecipients(candidates: Iterable<string>): RecipientAnalysis {
  const seen = new Set<string>();
  const valid: string[] = [];
  const invalid: string[] = [];
  const duplicates: string[] = [];
  for (const raw of candidates) {
    if (raw.trim() === '') continue;
    const email = normalizeEmail(raw);
    if (!isValidEmail(email)) {
      invalid.push(raw.trim());
    } else if (seen.has(email)) {
      duplicates.push(email);
    } else {
      seen.add(email);
      valid.push(email);
    }
  }
  return { valid, invalid, duplicates };
}

/** Splits free text (newline, comma, semicolon or whitespace separated) into tokens. */
export function splitRecipientText(text: string): string[] {
  return text
    .split(/[\s,;]+/)
    .map((t) => t.trim().replace(/^["']|["']$/g, ''))
    .filter(Boolean);
}
