/**
 * Creates a real Ethereal test inbox (https://ethereal.email).
 *
 *   npm run ethereal:create            # print credentials
 *   npm run ethereal:create -- --write # also fill empty SMTP_USER / SMTP_PASS in backend/.env
 *
 * Senders can also be created per user from the dashboard ("Add sender" ->
 * "New Ethereal inbox"), which calls the same Ethereal API.
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import nodemailer from 'nodemailer';

const account = await nodemailer.createTestAccount();
console.log('Ethereal account created');
console.log(`  Web inbox : ${account.web} (log in with the credentials below)`);
console.log(
  `  SMTP      : ${account.smtp.host}:${account.smtp.port} secure=${account.smtp.secure}`,
);
console.log(`SMTP_USER=${account.user}`);
console.log(`SMTP_PASS=${account.pass}`);

if (process.argv.includes('--write')) {
  const path = '.env';
  if (!existsSync(path)) {
    console.error('backend/.env not found. Run: node ../scripts/generate-secrets.mjs --write');
    process.exit(1);
  }
  let text = readFileSync(path, 'utf8');
  for (const [key, value] of [
    ['SMTP_USER', account.user],
    ['SMTP_PASS', account.pass],
  ] as const) {
    const re = new RegExp(`^${key}=\\s*$`, 'm');
    if (re.test(text)) {
      text = text.replace(re, `${key}=${value}`);
      console.log(`Filled ${key} in backend/.env`);
    } else {
      console.log(`${key} already set in backend/.env — left unchanged`);
    }
  }
  writeFileSync(path, text);
}
