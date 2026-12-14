#!/usr/bin/env node
// Prints fresh SESSION_SECRET and ENCRYPTION_KEY values.
// Usage:  node scripts/generate-secrets.mjs
// With --write it fills empty values in backend/.env (creating it from
// backend/.env.example when missing). Existing values are never overwritten.
import { randomBytes } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync, copyFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const secrets = {
  SESSION_SECRET: randomBytes(48).toString('base64url'),
  ENCRYPTION_KEY: randomBytes(32).toString('hex'),
};

if (!process.argv.includes('--write')) {
  for (const [k, v] of Object.entries(secrets)) console.log(`${k}=${v}`);
  process.exit(0);
}

const envPath = join(root, 'backend', '.env');
if (!existsSync(envPath)) copyFileSync(join(root, 'backend', '.env.example'), envPath);

let text = readFileSync(envPath, 'utf8');
for (const [key, value] of Object.entries(secrets)) {
  const re = new RegExp(`^${key}=\\s*$`, 'm');
  if (re.test(text)) {
    text = text.replace(re, `${key}=${value}`);
    console.log(`Filled ${key} in backend/.env`);
  } else {
    console.log(`${key} already set in backend/.env — left unchanged`);
  }
}
writeFileSync(envPath, text);
