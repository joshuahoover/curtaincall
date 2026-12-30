#!/usr/bin/env node
/**
 * Generates a CurtainCall PBKDF2-SHA256 password hash compatible with src/api/password.ts.
 * Useful for setting the initial password of the migrated owner account (`owner-legacy`)
 * via `npx wrangler d1 execute curtaincall --remote --command "..."`.
 *
 * Usage:
 *   node scripts/hash-password.mjs
 */

import crypto from 'node:crypto';
import process from 'node:process';
import readline from 'node:readline';

const ITERATIONS = 100_000;
const SALT_BYTES = 16;
const KEY_BYTES = 32;

function toBase64Url(buf) {
  return buf.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

const rl = readline.createInterface({
  input: process.stdin,
  output: process.stderr,
});

rl.question('Enter password to hash (min 8 chars): ', (password) => {
  rl.close();
  if (!password || password.length < 8 || password.length > 128) {
    process.stderr.write('Password must be between 8 and 128 characters.\n');
    process.exit(1);
  }
  const salt = crypto.randomBytes(SALT_BYTES);
  const derived = crypto.pbkdf2Sync(password, salt, ITERATIONS, KEY_BYTES, 'sha256');
  const hash = `pbkdf2_sha256$${ITERATIONS}$${toBase64Url(salt)}$${toBase64Url(derived)}`;
  process.stdout.write(`${hash}\n`);
});
