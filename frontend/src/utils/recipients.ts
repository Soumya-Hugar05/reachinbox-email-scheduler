import Papa from 'papaparse';

/**
 * Client-side recipient parsing for instant feedback. The backend validates,
 * normalises and de-duplicates again with the same rules — the UI is never
 * trusted.
 */
const EMAIL_RE =
  /^[a-zA-Z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?(?:\.[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?)+$/;

const BOM = String.fromCharCode(0xfeff);
const stripBom = (text: string): string => (text.startsWith(BOM) ? text.slice(1) : text);

export const MAX_FILE_BYTES = 5 * 1024 * 1024;
export const ACCEPTED_EXTENSIONS = ['.csv', '.txt'];

export function normalizeEmail(raw: string): string {
  return raw
    .trim()
    .replace(/^<(.*)>$/, '$1')
    .trim()
    .replace(/^mailto:/i, '')
    .replace(/^["']|["']$/g, '')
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

export function analyzeRecipients(candidates: Iterable<string>): RecipientAnalysis {
  const seen = new Set<string>();
  const result: RecipientAnalysis = { valid: [], invalid: [], duplicates: [] };
  for (const raw of candidates) {
    if (!raw || raw.trim() === '') continue;
    const email = normalizeEmail(raw);
    if (!isValidEmail(email)) result.invalid.push(raw.trim());
    else if (seen.has(email)) result.duplicates.push(email);
    else {
      seen.add(email);
      result.valid.push(email);
    }
  }
  return result;
}

/** Comma, semicolon, newline or whitespace separated text. */
export function splitText(text: string): string[] {
  return text
    .split(/[\s,;]+/)
    .map((t) => t.trim())
    .filter(Boolean);
}

export interface ParsedRecipients extends RecipientAnalysis {
  /** Name of the detected email column for CSV files with a header. */
  column: string | null;
  rows: number;
}

const HEADER_RE = /^(e-?mail(\s*address)?|email_address|recipient|to)$/i;

/**
 * Parses CSV content. Picks the email column from the header when one is
 * present; otherwise picks the column with the most valid addresses in a
 * sample; if neither works every cell is considered.
 */
export function parseCsvText(text: string): ParsedRecipients {
  const parsed = Papa.parse<string[]>(stripBom(text), { skipEmptyLines: 'greedy' });
  const rows = parsed.data.filter((r) => Array.isArray(r) && r.some((c) => String(c).trim() !== ''));
  if (rows.length === 0) return { valid: [], invalid: [], duplicates: [], column: null, rows: 0 };

  const header = rows[0]!.map((c) => String(c).trim());
  let column: number | null = header.findIndex((h) => HEADER_RE.test(h));
  let bodyRows = rows;
  let columnName: string | null = null;

  if (column >= 0) {
    bodyRows = rows.slice(1);
    columnName = header[column] ?? null;
  } else {
    column = null;
    const headerLooksLikeData = header.some((c) => isValidEmail(c));
    const sample = rows.slice(0, 200);
    const width = Math.max(...sample.map((r) => r.length));
    let best = -1;
    let bestScore = 0;
    for (let c = 0; c < width; c++) {
      const score = sample.filter((r) => isValidEmail(String(r[c] ?? ''))).length;
      if (score > bestScore) {
        best = c;
        bestScore = score;
      }
    }
    if (best >= 0 && bestScore >= Math.max(1, Math.floor(sample.length * 0.5))) column = best;
    if (!headerLooksLikeData) {
      bodyRows = rows.slice(1);
      if (column !== null) columnName = header[column] || null;
    }
  }

  const candidates =
    column !== null
      ? bodyRows.map((r) => String(r[column] ?? ''))
      : bodyRows.flatMap((r) => r.flatMap((cell) => splitText(String(cell))));
  return { ...analyzeRecipients(candidates), column: columnName, rows: bodyRows.length };
}

export function parseTextList(text: string): ParsedRecipients {
  const tokens = splitText(stripBom(text));
  return { ...analyzeRecipients(tokens), column: null, rows: tokens.length };
}

export class RecipientFileError extends Error {}

function readFileText(file: File): Promise<string> {
  if (typeof file.text === 'function') return file.text();
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result ?? ''));
    reader.onerror = () => reject(reader.error ?? new Error('read failed'));
    reader.readAsText(file);
  });
}

export async function parseRecipientFile(file: File): Promise<ParsedRecipients> {
  const name = file.name.toLowerCase();
  const ext = ACCEPTED_EXTENSIONS.find((e) => name.endsWith(e));
  if (!ext) throw new RecipientFileError('Only .csv and .txt files are supported.');
  if (file.size === 0) throw new RecipientFileError('The file is empty.');
  if (file.size > MAX_FILE_BYTES) throw new RecipientFileError('The file is larger than 5 MB.');
  const text = await readFileText(file);
  return ext === '.csv' ? parseCsvText(text) : parseTextList(text);
}
