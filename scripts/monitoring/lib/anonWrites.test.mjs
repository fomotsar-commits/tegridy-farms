// node --test scripts/monitoring/lib/anonWrites.test.mjs
//
// The public-key write probe (2026-12-16, after phishing posts went into the live chat through a
// leftover "Anyone can insert" rule). What is asserted: only the verb refused outright passes;
// every other answer (a row rule refusing, a constraint refusing, a write, no answer) is an alarm;
// the probe watches exactly the tables the migrations take INSERT away from anon; and each body it
// sends nulls a column the base schema makes NOT NULL, so the probe itself can never store a row.

import { strict as assert } from 'node:assert';
import test from 'node:test';
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { TABLES, findPublicConfig, judge, scriptsInShell } from './anonWrites.mjs';
import { run } from '../anonWriteProbe.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const MIGRATIONS = join(HERE, '..', '..', '..', 'frontend', 'supabase', 'migrations');
const stripSql = (s) => s.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/--[^\n]*/g, ' ');
const migrationSql = readdirSync(MIGRATIONS).filter((f) => f.endsWith('.sql')).sort()
  .map((f) => stripSql(readFileSync(join(MIGRATIONS, f), 'utf8'))).join('\n');

// Made up, and built at run time so no "KEY = <high-entropy string>" line exists for gitleaks.
const PUBLISHABLE = 'sb_publishable_' + 'TEST'.repeat(6);
const URL = 'https://abcdefghijklmnopqrst.supabase.co';
const DENIED = (t) => ({ status: 401, body: { code: '42501', message: `permission denied for table ${t}` } });

test('only the INSERT verb refused outright passes', () => {
  assert.deepEqual(judge('messages', DENIED('messages')), { ok: true });
  assert.equal(judge('messages', { status: 403, body: { code: '42501', message: 'permission denied for table messages' } }).ok, true);
});

test('a row rule refusing is still an alarm: the key holds INSERT again', () => {
  const v = judge('messages', { status: 401, body: { code: '42501', message: 'new row violates row-level security policy for table "messages"' } });
  assert.equal(v.ok, false);
  assert.match(v.line, /holds INSERT again/);
});

test('a constraint refusing means the permission and row checks both let it through', () => {
  const v = judge('messages', { status: 400, body: { code: '23502', message: 'null value in column "author" violates not-null constraint' } });
  assert.equal(v.ok, false);
  assert.match(v.line, /got past the permission AND row checks/);
});

test('a write, a server error and no answer are all alarms', () => {
  assert.match(judge('votes', { status: 201, body: null }).line, /WROTE a row/);
  assert.equal(judge('votes', { status: 500, body: { message: 'boom' } }).ok, false);
  assert.match(judge('votes', { error: 'timeout' }).line, /could not ask/);
  assert.equal(judge('votes', { status: 401, body: { code: '42501', message: 'something else' } }).ok, false);
});

test('the public config is taken only when the bundle names exactly one key and one project', () => {
  assert.deepEqual(findPublicConfig(`a="${URL}",b="${PUBLISHABLE}"`), { key: PUBLISHABLE, url: URL });
  assert.deepEqual(findPublicConfig(`"${URL}" "${URL}" "${PUBLISHABLE}" "${PUBLISHABLE}"`), { key: PUBLISHABLE, url: URL });
  assert.equal(findPublicConfig(`"${URL}"`), null);
  assert.equal(findPublicConfig(`"${URL}" "${PUBLISHABLE}" "${PUBLISHABLE}x9"`), null);
  assert.equal(findPublicConfig(`"${URL}" "https://zyxwvutsrqponmlkjihg.supabase.co" "${PUBLISHABLE}"`), null);
});

test('the shell lists the entry script first, then its preloads', () => {
  const html = '<link rel="modulepreload" href="/assets/a.js"><script type="module" crossorigin src="/assets/index-X.js"></script><link rel="modulepreload" crossorigin href="/assets/b.js">';
  assert.deepEqual(scriptsInShell(html), ['/assets/index-X.js', '/assets/a.js', '/assets/b.js']);
});

test('the probe watches exactly the tables the migrations take INSERT away from anon', () => {
  const revoked = new Set();
  for (const m of migrationSql.matchAll(/REVOKE\s+([A-Z ,]+?)\s+ON\s+(?:TABLE\s+)?(?:public\.)?([a-z_]+)\s+FROM\s+([a-z_, ]+);/gi)) {
    const verbs = m[1].toUpperCase();
    const roles = m[3].split(',').map((r) => r.trim().toLowerCase());
    if (roles.includes('anon') && /\b(INSERT|ALL)\b/.test(verbs)) revoked.add(m[2].toLowerCase());
  }
  const userWritten = ['messages', 'user_profiles', 'user_favorites', 'user_watchlist', 'votes'];
  for (const t of userWritten) assert.ok(revoked.has(t), `no migration revokes anon INSERT on ${t}`);
  assert.deepEqual(TABLES.map((t) => t.table).sort(), [...userWritten].sort());
});

test('every probe body nulls a NOT NULL column, so the probe can never store a row', () => {
  for (const { table, body } of TABLES) {
    const ddl = migrationSql.match(new RegExp(`CREATE\\s+TABLE\\s+IF\\s+NOT\\s+EXISTS\\s+public\\.${table}\\s*\\(([\\s\\S]*?)\\n\\);`, 'i'));
    assert.ok(ddl, `no CREATE TABLE for ${table}`);
    const nulled = Object.keys(body).filter((k) => body[k] === null);
    assert.ok(nulled.length > 0, `${table}: the body nulls nothing`);
    const guarded = nulled.some((col) => new RegExp(`^\\s*${col}\\s+[^\\n]*\\b(NOT\\s+NULL|PRIMARY\\s+KEY)\\b`, 'im').test(ddl[1]));
    assert.ok(guarded, `${table}: none of ${nulled.join(', ')} is NOT NULL in the base schema`);
  }
});

function fakeFetch({ answers, shell, scripts }) {
  const calls = [];
  const fn = async (url, init = {}) => {
    calls.push({ url, init });
    const respond = (status, text) => ({ ok: status < 400, status, text: async () => text });
    if (url === 'https://site.test/') return respond(200, shell);
    if (url.startsWith('https://site.test/assets/')) return respond(200, scripts[url.slice('https://site.test'.length)] ?? '');
    const table = url.split('/rest/v1/')[1];
    const a = answers[table] ?? DENIED(table);
    return respond(a.status, JSON.stringify(a.body));
  };
  fn.calls = calls;
  return fn;
}

const SHELL = '<script type="module" src="/assets/index-1.js"></script><link rel="modulepreload" href="/assets/c.js">';

test('run: healthy says nothing, and sends the public key only, never a bearer token', async () => {
  const f = fakeFetch({ answers: {}, shell: SHELL, scripts: { '/assets/index-1.js': `x("${URL}","${PUBLISHABLE}")` } });
  const { lines, passed } = await run({ fetchImpl: f, site: 'https://site.test' });
  assert.deepEqual(lines, []);
  assert.equal(passed.length, TABLES.length);
  const posts = f.calls.filter((c) => c.init.method === 'POST');
  assert.equal(posts.length, TABLES.length);
  for (const p of posts) {
    assert.equal(p.init.headers.apikey, PUBLISHABLE);
    assert.equal(p.init.headers.Authorization, undefined);
    assert.ok(p.url.startsWith(`${URL}/rest/v1/`));
  }
});

test('run: an open table is named; the key is found in a preload when the entry lacks it', async () => {
  const f = fakeFetch({
    answers: { messages: { status: 400, body: { code: '23502', message: 'null value in column "author"' } } },
    shell: SHELL,
    scripts: { '/assets/index-1.js': 'nothing here', '/assets/c.js': `"${PUBLISHABLE}" "${URL}"` },
  });
  const { lines } = await run({ fetchImpl: f, site: 'https://site.test' });
  assert.equal(lines.length, 1);
  assert.match(lines[0], /^- messages: /);
});

test('run: no key in the site means an alarm, not a silent pass', async () => {
  const f = fakeFetch({ answers: {}, shell: SHELL, scripts: {} });
  const { lines, passed } = await run({ fetchImpl: f, site: 'https://site.test' });
  assert.equal(passed.length, 0);
  assert.match(lines[0], /nothing was asked/);
  assert.equal(f.calls.filter((c) => c.init.method === 'POST').length, 0);
});
