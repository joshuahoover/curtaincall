#!/usr/bin/env node
/**
 * Static D1 & SQLite performance/safety guardrails for CurtainCall.
 * Runs as part of `npm run lint` and CI to catch D1 anti-patterns before merge.
 *
 * Opt-out for rare justified cases:
 *   TypeScript: `// d1-guard-ignore: <rule-name> <reason>` on the line or line above
 *   SQL:        `-- d1-guard-ignore: <rule-name> <reason>` on the line or line above
 */

import console from 'node:console';
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SRC_DIR = path.join(ROOT_DIR, 'src');
const MIGRATIONS_DIR = path.join(ROOT_DIR, 'migrations');

const CASCADE_PARENT_TABLES = new Set([
  'users',
  'titles',
  'seasons',
  'sources',
  'source_mentions',
  'providers',
  'watchlist_items',
]);

/** @type {Array<{ file: string; line: number; rule: string; message: string }>} */
const violations = [];

function walkFiles(dir, extension) {
  const results = [];
  if (!fs.existsSync(dir)) return results;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...walkFiles(fullPath, extension));
    } else if (entry.isFile() && entry.name.endsWith(extension)) {
      results.push(fullPath);
    }
  }
  return results.sort();
}

function hasIgnoreComment(lines, lineIdx, ruleName) {
  const marker = `d1-guard-ignore: ${ruleName}`;
  const current = lines[lineIdx] ?? '';
  const prev = lineIdx > 0 ? lines[lineIdx - 1] ?? '' : '';
  return current.includes(marker) || prev.includes(marker);
}

function lineNumberAt(content, charIndex) {
  let line = 1;
  for (let i = 0; i < charIndex; i++) {
    if (content.charCodeAt(i) === 10) line++;
  }
  return line;
}

function relPath(absPath) {
  return path.relative(ROOT_DIR, absPath);
}

function checkTypeScriptFile(absPath) {
  const content = fs.readFileSync(absPath, 'utf8');
  const lines = content.split('\n');
  const file = relPath(absPath);

  // Rule 1: no-unbounded-delete
  // Match string/template literals containing `DELETE FROM <table>` without a `WHERE` clause
  const deleteRegex = /(['"`])([^'"`]*?\bDELETE\s+FROM\s+[a-zA-Z_][a-zA-Z0-9_]*[^'"`]*?)\1/gi;
  let match;
  while ((match = deleteRegex.exec(content)) !== null) {
    const sqlLiteral = match[2];
    if (/\bWHERE\b/i.test(sqlLiteral)) continue;
    const line = lineNumberAt(content, match.index);
    if (hasIgnoreComment(lines, line - 1, 'no-unbounded-delete')) continue;
    violations.push({
      file,
      line,
      rule: 'no-unbounded-delete',
      message:
        'Unbounded `DELETE FROM <table>` without `WHERE` causes full-table write amplification in D1. Diff changes and use targeted DELETE/UPSERT statements in `db.batch()` instead.',
    });
  }

  // Rule 2: no-unchunked-in-clause
  // Match dynamic `IN (${...})` SQL interpolation and verify `chunkArray(` is used nearby
  const inClauseRegex = /\bIN\s*\(\s*\$\{[^}]+\}\s*\)/gi;
  while ((match = inClauseRegex.exec(content)) !== null) {
    const line = lineNumberAt(content, match.index);
    if (hasIgnoreComment(lines, line - 1, 'no-unchunked-in-clause')) continue;
    const lookbackStart = Math.max(0, line - 26);
    const contextWindow = lines.slice(lookbackStart, line).join('\n');
    if (contextWindow.includes('chunkArray(')) continue;
    violations.push({
      file,
      line,
      rule: 'no-unchunked-in-clause',
      message:
        'Dynamic `IN (${...})` query must chunk IDs with `chunkArray(...)` (<= 90 params) to stay under D1\'s hard 100 bound-parameter limit.',
    });
  }

  // Rule 3: no-await-db-in-loop
  // Track brace depth inside `for (...) { ... }` and `while (...) { ... }` blocks and flag
  // `await ... .prepare(` directly inside loops instead of collecting statements for `db.batch()`.
  const loopStack = [];
  let braceDepth = 0;
  let pendingLoopHeader = false;
  let pendingLoopParens = 0;
  let awaitingLoopOpenBrace = false;

  for (let idx = 0; idx < lines.length; idx++) {
    const rawLine = lines[idx];
    // Strip line comments for lightweight token scanning
    const codeLine = rawLine.replace(/\/\/.*$/, '');

    // Detect `for (` or `while (` loop headers
    const loopHeaderMatch = /\b(?:for|while)\s*\(/.exec(codeLine);
    if (loopHeaderMatch && !pendingLoopHeader && !awaitingLoopOpenBrace) {
      pendingLoopHeader = true;
      pendingLoopParens = 0;
      const afterHeader = codeLine.slice(loopHeaderMatch.index);
      for (const ch of afterHeader) {
        if (ch === '(') pendingLoopParens++;
        else if (ch === ')') {
          pendingLoopParens--;
          if (pendingLoopParens === 0) {
            pendingLoopHeader = false;
            awaitingLoopOpenBrace = true;
            break;
          }
        }
      }
    } else if (pendingLoopHeader) {
      for (const ch of codeLine) {
        if (ch === '(') pendingLoopParens++;
        else if (ch === ')') {
          pendingLoopParens--;
          if (pendingLoopParens === 0) {
            pendingLoopHeader = false;
            awaitingLoopOpenBrace = true;
            break;
          }
        }
      }
    }

    for (const ch of codeLine) {
      if (ch === '{') {
        braceDepth++;
        if (awaitingLoopOpenBrace) {
          loopStack.push(braceDepth);
          awaitingLoopOpenBrace = false;
        }
      } else if (ch === '}') {
        if (loopStack.length > 0 && loopStack[loopStack.length - 1] === braceDepth) {
          loopStack.pop();
        }
        braceDepth = Math.max(0, braceDepth - 1);
      }
    }

    if (loopStack.length > 0) {
      const lookahead = lines.slice(idx, Math.min(lines.length, idx + 4)).join(' ');
      if (
        /\bawait\s+(?:this\.)?db\s*\.\s*prepare\s*\(/.test(lookahead) &&
        /\bawait\b/.test(codeLine)
      ) {
        if (!hasIgnoreComment(lines, idx, 'no-await-db-in-loop')) {
          violations.push({
            file,
            line: idx + 1,
            rule: 'no-await-db-in-loop',
            message:
              'Avoid `await db.prepare(...)` inside loops (causes N+1 D1 round trips). Collect statements and execute via `db.batch(stmts)` instead.',
          });
        }
      }
    }
  }
}

function checkMigrationFile(absPath) {
  const filename = path.basename(absPath);
  const numMatch = /^(\d+)_/.exec(filename);
  const migrationNum = numMatch ? Number(numMatch[1]) : 0;
  // Historical migrations <= 0012 are already applied in production; guard all new migrations > 0012.
  if (migrationNum <= 12) return;

  const content = fs.readFileSync(absPath, 'utf8');
  const lines = content.split('\n');
  const file = relPath(absPath);

  // Rule 4: no-low-selectivity-availability-region-index
  const lowSelRegex = /\bCREATE\s+(?:UNIQUE\s+)?INDEX\s+(?:IF\s+NOT\s+EXISTS\s+)?\S+\s+ON\s+availability\s*\(\s*region\b/gi;
  let match;
  while ((match = lowSelRegex.exec(content)) !== null) {
    const line = lineNumberAt(content, match.index);
    if (hasIgnoreComment(lines, line - 1, 'no-low-selectivity-availability-region-index')) continue;
    violations.push({
      file,
      line,
      rule: 'no-low-selectivity-availability-region-index',
      message:
        'Do not create an index on `availability` with low-selectivity `region` as the leading column; lead with `(title_id, season_id, region)` instead.',
    });
  }

  // Rule 5: drop-table-cascade-check
  const dropTableRegex = /\bDROP\s+TABLE\s+(?:IF\s+EXISTS\s+)?([a-zA-Z_][a-zA-Z0-9_]*)\b/gi;
  while ((match = dropTableRegex.exec(content)) !== null) {
    const tableName = match[1].toLowerCase();
    if (!CASCADE_PARENT_TABLES.has(tableName)) continue;
    const line = lineNumberAt(content, match.index);
    if (hasIgnoreComment(lines, line - 1, 'drop-table-cascade-check')) continue;
    const hasBackupPattern = /_backup\b/i.test(content);
    if (!hasBackupPattern) {
      violations.push({
        file,
        line,
        rule: 'drop-table-cascade-check',
        message: `\`DROP TABLE ${tableName}\` triggers ON DELETE CASCADE on child tables even with \`PRAGMA defer_foreign_keys = ON\`. Back up and restore dependent child tables (see 0010_allow_half_star_ratings.sql) or document why it is safe with \`-- d1-guard-ignore: drop-table-cascade-check <reason>\`.`,
      });
    }
  }
}

for (const tsFile of walkFiles(SRC_DIR, '.ts')) {
  checkTypeScriptFile(tsFile);
}
for (const sqlFile of walkFiles(MIGRATIONS_DIR, '.sql')) {
  checkMigrationFile(sqlFile);
}

if (violations.length > 0) {
  console.error(`\nD1 performance/safety guardrail check failed (${violations.length} violation(s)):\n`);
  for (const v of violations) {
    console.error(`  ${v.file}:${v.line} [${v.rule}]`);
    console.error(`    ${v.message}\n`);
  }
  process.exit(1);
}

console.log('D1 performance/safety static guardrails passed.');
