// THE PUBLIC KEY MUST NOT WRITE (found 2026-12-16).
//
// The live chat table kept a hand-made "Anyone can insert" rule that every migration said was
// gone, and someone used it to post ~314 fake "claim your BAYLA" links into a room under 264 made-up
// authors. A check that reads the repo's migrations could not have seen it: the repo was right, the
// database was not. Only asking the database, the way an attacker does, sees it.
//
// So this asks, every half hour, with the very key and address the live site ships in its own main
// script: may an anonymous visitor INSERT into each table people write to through the SIWE proxy?
// The only healthy answer is Postgres refusing the VERB ("permission denied for table x", 42501):
// migrations 025 and 036 take INSERT away from `anon` on exactly these five tables.
//
// THE PROBE CAN NEVER STORE A ROW. Each body sets that table's NOT NULL owner column to null
// (messages.author, the others' wallet), so even a table left wide open refuses it at the NOT NULL
// constraint, after the permission and row checks this probe is here to watch. Pure functions only;
// the fetching is in ../anonWriteProbe.mjs.

// The tables /api/supabase-proxy writes for signed-in users. Each body is unstorable by design.
export const TABLES = Object.freeze([
  { table: 'messages', body: { author: null, text: 'anon-write probe', slug: 'anon-write-probe' } },
  { table: 'user_profiles', body: { wallet: null } },
  { table: 'user_favorites', body: { wallet: null, token_id: 'anon-write-probe' } },
  { table: 'user_watchlist', body: { wallet: null, token_id: 'anon-write-probe' } },
  { table: 'votes', body: { wallet: null, token_id: 'anon-write-probe', week: 'anon-write-probe' } },
]);

const KEY_RE = /sb_publishable_[A-Za-z0-9_-]{16,}/g;
const URL_RE = /https:\/\/([a-z0-9]{20})\.supabase\.co/g;

/**
 * The public key and project address, read out of a script the live site serves.
 * Returns null unless exactly one of each is there: two different keys or projects in one bundle
 * is not something to guess between.
 */
export function findPublicConfig(js) {
  const keys = [...new Set(js.match(KEY_RE) ?? [])];
  const urls = [...new Set([...js.matchAll(URL_RE)].map((m) => m[0]))];
  if (keys.length !== 1 || urls.length !== 1) return null;
  return { key: keys[0], url: urls[0] };
}

/** The scripts the app shell loads, entry first, then its preloads, in page order. */
export function scriptsInShell(html) {
  const entry = [...html.matchAll(/<script[^>]*type="module"[^>]*src="(\/assets\/[^"]+\.js)"/g)].map((m) => m[1]);
  const preload = [...html.matchAll(/<link[^>]*rel="modulepreload"[^>]*href="(\/assets\/[^"]+\.js)"/g)].map((m) => m[1]);
  return [...new Set([...entry, ...preload])];
}

/**
 * What one answer to an anonymous INSERT means. `ok` only for the verb refused outright.
 * @param {string} table
 * @param {{status: number, body: any} | {error: string}} answer
 */
export function judge(table, answer) {
  if ('error' in answer) {
    return { ok: false, line: `- ${table}: could not ask the database whether the public key may write (${answer.error})` };
  }
  const { status, body } = answer;
  const code = body && typeof body === 'object' ? body.code : undefined;
  const message = body && typeof body === 'object' && typeof body.message === 'string' ? body.message : '';
  if ((status === 401 || status === 403) && code === '42501' && /permission denied for table/i.test(message)) {
    return { ok: true };
  }
  if (status >= 200 && status < 300) {
    return { ok: false, line: `- ${table}: the PUBLIC key WROTE a row (HTTP ${status}). Anyone can post here as anyone.` };
  }
  if (code === '42501') {
    return { ok: false, line: `- ${table}: the public key holds INSERT again; only a row rule refused this one ("${message}"). Re-apply 025/036 (was 008 re-run?).` };
  }
  if (typeof code === 'string' && /^[0-9A-Z]{5}$/.test(code)) {
    return { ok: false, line: `- ${table}: the public key got past the permission AND row checks; only constraint ${code} stopped it ("${message}"). Anyone can post here as anyone.` };
  }
  return { ok: false, line: `- ${table}: unexpected answer to an anonymous INSERT (HTTP ${status}${code ? `, ${code}` : ''}): not the refusal 025/036 promise` };
}
