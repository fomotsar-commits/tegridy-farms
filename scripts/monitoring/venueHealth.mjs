#!/usr/bin/env node
// ============================================================
// venueHealth.mjs — the surfaces the synthetic monitor could not see
//
// THIS EXTENDS AN EXISTING MONITOR; IT DOES NOT REPLACE ONE
// ---------------------------------------------------------
// .github/workflows/synthetic-monitor.yml has probed production every 30
// minutes since 2026-06-10, and it WORKS: on 2026-09-04 it went red at 20:55
// and opened incident #385. Anything here that duplicated it would be a second
// alarm for one outage, so this file deliberately covers only what that
// workflow cannot reach, and its failures fold into the SAME incident rather
// than raising a rival one.
//
// The existing monitor already covers: the app shell on both apex domains, the
// www -> apex redirect, the Alchemy NFT floor-price path, the orderbook and the
// trades endpoint — each with a body-content assertion, not merely a 200.
//
// WHAT IT COULD NOT SEE, AND WHY THAT MATTERED
// --------------------------------------------
// Everything it probes is a Vercel surface. The indexer lives on Railway and
// had ZERO coverage — no /ready, no /graphql, nothing. So the second half of
// the 2026-09-04 incident went unseen: nginx caches its upstream IP at boot,
// the indexer redeployed onto a new internal address, and every proxied path
// died while the indexer itself sat there logging healthy. Solana RPC and the
// EVM RPC path (as against the NFT path) were likewise unwatched.
//
// WHY NOT A CLIENT BEACON, since that was the original proposal: a beacon
// cannot distinguish "broken" from "nobody visited" — both are silence, and
// during an outage traffic FALLS, so the signal gets quieter exactly when it
// should get louder. It also carries user data, needing a PrivacyPage §3
// amendment and §9's 14-day notice. A probe from outside has neither problem.
//
// WHAT IT CHECKS, AND WHY EACH ONE
// --------------------------------
// Every check below is a surface that was ACTUALLY DOWN on 2026-09-04, chosen
// so this probe would have caught that incident rather than a hypothetical one:
//
//   evm      /api/alchemy?endpoint=rpc — the proxy whose key was revoked. This
//            is THE check: it went on answering HTTP 200 with a JSON-RPC error
//            body, which is why nothing noticed. So a 200 is not enough here;
//            the body must carry a real block number.
//   solana   /api/solrpc — independent provider. Stayed up on 2026-09-04, and
//            that contrast is what localised the fault to Alchemy. Since
//            2026-11-30 it also fails when the slot came from a SPARE upstream
//            (the X-Solana-Upstream header is not 1): the venue still works, but
//            the keyed provider has stopped answering, and the spare is the
//            rate-limited public endpoint unless a second key is set.
//   indexer  the nginx /ready gate. Down for a different reason (nginx caches
//            the upstream IP at boot), which no client beacon would have
//            attributed correctly.
//   graphql  the indexer actually serving rows, not merely answering /ready.
//
// One from 2026-11-30, when the keyed Solana RPC's allowance ran out and no venue
// swap landed for 17 hours:
//
//   venue-tvl  /api/aggregator?resource=venue-tvl — the server's own Solana reads.
//            It said `"read": false` for Solana the whole time, and nothing was
//            watching it. Both Solana rows (pools, staking) must say `read: true`.
//
// One group was not part of that incident:
//
//   mint     /mint/<mint>.json and its picture: what a wallet reads from the link
//            written on a token. A missing file on this host answers 200 with the
//            app page, so each body must be the JSON the site's own list names
//            (frontend/scripts/lib/mint-identity.mjs) and each picture a real PNG.
//
//   pool-names  the share file of EVERY pool on the program, not only the committed
//            ones: each must give its pair's name. On 2026-12-16 a pool of two coins
//            off the pairing list got the generic "Memetics Pool Share", and nothing
//            here asked for its file (see `pool-names` below).
//
// EXIT CODES. 0 = every check passed, 1 = at least one failed. `--fails-only`
// always exits 0 and prints NOTHING when healthy: the caller decides what a
// failure means, and here the caller already owns an incident issue. A crash
// is reported as a failed check rather than a non-zero exit, so a broken probe
// pages on the venue's behalf instead of on its own.
//
// Usage:
//   node scripts/monitoring/venueHealth.mjs              # local, human output
//   node scripts/monitoring/venueHealth.mjs --fails-only # CI: one line per failure
//   node scripts/monitoring/venueHealth.mjs --self-test  # prove the checks can FAIL
// ============================================================

const FAILS_ONLY = process.argv.includes('--fails-only');
const SELF_TEST = process.argv.includes('--self-test');

const SITE = process.env.VENUE_SITE_URL || 'https://memetics.finance';
const INDEXER = process.env.VENUE_INDEXER_URL || 'https://nginx-production-7483.up.railway.app';

/** Per-request ceiling. Generous: a slow answer is still an answer. */
const TIMEOUT_MS = 20_000;

async function req(url, { method = 'GET', body, headers } = {}) {
  const ac = new AbortController();
  const t = setTimeout(() => ac.abort(), TIMEOUT_MS);
  try {
    const res = await fetch(url, {
      method,
      headers: { origin: SITE, ...(headers || {}) },
      body,
      signal: ac.signal,
    });
    const text = await res.text().catch(() => '');
    // Which Solana upstream answered /api/solrpc (1 = the keyed one); '' anywhere else.
    return { ok: res.ok, status: res.status, text, upstream: res.headers.get('x-solana-upstream') || '' };
  } catch (e) {
    return { ok: false, status: 0, text: '', error: e?.name === 'AbortError' ? `timeout after ${TIMEOUT_MS}ms` : String(e?.message || e) };
  } finally {
    clearTimeout(t);
  }
}

const json = (t) => { try { return JSON.parse(t); } catch { return null; } };

// ── token files ─────────────────────────────────────────────────────────────
// The site's own list of the tokens it serves a name and picture for. It has no
// imports, so a bare checkout can load it. If it cannot be loaded, that is one
// failed check below, never a probe that silently checks nothing.
const MINT = await import('../../frontend/scripts/lib/mint-identity.mjs').catch(() => null);

const PNG_SIGNATURE = '89504e470d0a1a0a';

/** GET a static file as it is served: status, type, the two cross-site headers and the body. */
async function reqFile(url) {
  const ac = new AbortController();
  const t = setTimeout(() => ac.abort(), TIMEOUT_MS);
  try {
    // No redirect is followed: a link written on chain has to answer by itself.
    const res = await fetch(url, { redirect: 'manual', signal: ac.signal });
    const body = Buffer.from(await res.arrayBuffer());
    return {
      status: res.status,
      type: res.headers.get('content-type') || '',
      corp: res.headers.get('cross-origin-resource-policy') || '',
      acao: res.headers.get('access-control-allow-origin') || '',
      // Set when Vercel's firewall answered instead of the site: a sweep stops on it.
      mitigated: res.headers.get('x-vercel-mitigated') || '',
      body,
    };
  } catch (e) {
    return { status: 0, type: '', corp: '', acao: '', mitigated: '', body: Buffer.alloc(0), error: e?.name === 'AbortError' ? `timeout after ${TIMEOUT_MS}ms` : String(e?.message || e) };
  } finally {
    clearTimeout(t);
  }
}

/** The picture a served metadata file names, only when it is on the site's own folder. */
function pictureUrl(file) {
  const image = json(file.body.toString('utf8'))?.image;
  return typeof image === 'string' && image.startsWith(`${MINT.SITE}${MINT.MINT_IMG_PATH}/`) ? image : null;
}

/**
 * Is this the file the list names for `token`, served so a wallet can use it? The app
 * page answering 200 fails here twice over: it is not JSON and it carries no name.
 */
export function mintVerdict(token, file, image) {
  if (file.error) return { ok: false, detail: file.error };
  if (file.status !== 200) return { ok: false, detail: `HTTP ${file.status}` };
  const body = json(file.body.toString('utf8'));
  if (body === null || typeof body !== 'object') {
    return { ok: false, detail: `200 but not JSON (served as ${file.type || 'no type'}): the app page answers 200 for a missing file` };
  }
  if (body.name !== token.name || body.symbol !== token.symbol) {
    return { ok: false, detail: `200 but it says ${JSON.stringify(body.name)} / ${JSON.stringify(body.symbol)}, not ${JSON.stringify(token.name)} / ${JSON.stringify(token.symbol)}` };
  }
  if (!/^application\/json\b/i.test(file.type)) return { ok: false, detail: `served as ${file.type || 'no type'}, not JSON` };
  if (file.corp !== 'cross-origin') {
    return { ok: false, detail: `Cross-Origin-Resource-Policy is ${file.corp || 'missing'}, so a page on another site cannot load it` };
  }
  // A web wallet reads the JSON with fetch() from its own page, which needs this one.
  if (file.acao !== '*') {
    return { ok: false, detail: `Access-Control-Allow-Origin is ${file.acao || 'missing'}, so a page on another site cannot read it` };
  }
  if (!image) return { ok: false, detail: `its picture is not under ${MINT.SITE}${MINT.MINT_IMG_PATH}/` };
  if (image.error) return { ok: false, detail: `picture: ${image.error}` };
  if (image.status !== 200) return { ok: false, detail: `picture: HTTP ${image.status}` };
  if (image.body.subarray(0, 8).toString('hex') !== PNG_SIGNATURE) {
    return { ok: false, detail: `picture: 200 but not a PNG (served as ${image.type || 'no type'})` };
  }
  if (image.corp !== 'cross-origin') {
    return { ok: false, detail: `picture: Cross-Origin-Resource-Policy is ${image.corp || 'missing'}, so a page on another site cannot show it` };
  }
  return { ok: true, detail: `${token.name} / ${token.symbol}, picture ${image.body.length.toLocaleString('en-US')} bytes` };
}

/** An address that can never be a token: a request for it must get the default file. */
const NO_SUCH_MINT = '1'.repeat(32);

function mintChecks() {
  if (!MINT) {
    return [{
      id: 'mint',
      what: 'Token files (/mint/)',
      parallel: true,
      run: async () => null,
      verdict: () => ({ ok: false, detail: 'the token list could not be loaded, so no token file was checked' }),
    }];
  }
  const check = (id, what, path, token) => ({
    id,
    what,
    parallel: true,
    run: async () => {
      const file = await reqFile(`${SITE}${path}`);
      const picture = file.error ? null : pictureUrl(file);
      return { file, image: picture ? await reqFile(picture) : null };
    },
    verdict: (r) => mintVerdict(token, r.file, r.image),
  });
  return [
    ...MINT.MINT_TOKENS.map((t) => check(`mint:${t.mint}.json`, `Token file (${MINT.metadataPath(t.mint)})`, MINT.metadataPath(t.mint), t)),
    check(`mint:${MINT.DEFAULT_FILE}`, `Token file (${MINT.MINT_PATH}/${MINT.DEFAULT_FILE})`, `${MINT.MINT_PATH}/${MINT.DEFAULT_FILE}`, MINT.DEFAULT_TOKEN),
    // The rewrite in vercel.json: without it this path answers the app page.
    check('mint:no-file', 'Token file for a mint with none (the default)', MINT.metadataPath(NO_SUCH_MINT), MINT.DEFAULT_TOKEN),
  ];
}

// ── every pool's share name ─────────────────────────────────────────────────
// On 2026-12-16 a pool of two coins that are neither SOL, USDC nor an island coin (pairing
// any token with any token, live that morning) got the generic "Memetics Pool Share" file:
// the server behind /mint/ did not know that kind of pool, and the probes above ask only
// for the files committed in the list, so nothing noticed until the pool's opener did.
// This asks for the share file of EVERY pool on the program and fails on any that does not
// give a pair's name. The server names every pool of ours (frontend/api/_lib/share-name.js;
// a coin with no ticker by its short address), so a generic name there is always a fault.
//
// The pools come from the site's own index (/api/pools?all=1) and their accounts through
// /api/solrpc, so this needs no package and no key. Skipped: a share with a committed file
// (the checks above hold it to its exact words), and a pool opened less than POOL_GRACE_S
// ago (the RPC behind the file may not have seen it yet, and the file says so for a
// minute). Files are asked one at a time, and the sweep stops if Vercel's firewall answers.

export const CP_SWAP_PROGRAM = 'EKS4C6xvV9A5DMWaWtVnFvi7ru78EhqRAoddEMpQ2BtT';
/** Where the pool program writes what this reads: cpswap/program.ts, held by frontend/api/__tests__/share-name.test.js. */
export const POOL_LAYOUT = Object.freeze({ len: 637, discriminator: 'f7ede3f5d7c3de46', lpMint: 136, openTime: 373 });
export const POOL_GRACE_S = 15 * 60;
/** A pair's name as the server writes it: "<coin>/<coin> LP". */
const PAIR_NAME = /^.+\/.+ LP$/;

const B58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
export function base58(bytes) {
  let n = 0n;
  for (const b of bytes) n = n * 256n + BigInt(b);
  let s = '';
  while (n > 0n) {
    s = B58[Number(n % 58n)] + s;
    n /= 58n;
  }
  for (const b of bytes) {
    if (b !== 0) break;
    s = `1${s}`;
  }
  return s;
}

/**
 * Which share files to ask for, from the index's pools and their accounts (getMultipleAccounts,
 * base64, in the same order). An entry that is not a pool of the program is a problem.
 */
export function sharesToAsk(pools, accounts, committed, nowS) {
  const ask = [];
  const problems = [];
  let young = 0;
  let skipped = 0;
  pools.forEach((pool, i) => {
    const a = accounts[i];
    if (!a || a.owner !== CP_SWAP_PROGRAM || !Array.isArray(a.data) || a.data[1] !== 'base64') {
      problems.push(`${pool} is in the pool index but is not an account of the pool program`);
      return;
    }
    const d = Buffer.from(a.data[0], 'base64');
    if (d.length !== POOL_LAYOUT.len || d.subarray(0, 8).toString('hex') !== POOL_LAYOUT.discriminator) {
      problems.push(`${pool} is in the pool index but does not read as a pool`);
      return;
    }
    const share = base58(d.subarray(POOL_LAYOUT.lpMint, POOL_LAYOUT.lpMint + 32));
    if (committed.has(share)) {
      skipped += 1;
      return;
    }
    if (nowS - Number(d.readBigUInt64LE(POOL_LAYOUT.openTime)) < POOL_GRACE_S) {
      young += 1;
      return;
    }
    ask.push({ pool, share });
  });
  return { ask, problems, young, skipped };
}

/** Every pool's share file, read as above: what `poolNamesVerdict` judges. */
async function readPoolNames() {
  if (!MINT) return { unread: 'the token list could not be loaded, so no pool share was checked' };
  const list = await req(`${SITE}/api/pools?all=1`);
  if (!list.ok) return { unread: `the pool index (/api/pools?all=1): ${list.error || `HTTP ${list.status}`}` };
  const index = json(list.text);
  if (!Array.isArray(index?.pools) || !index.pools.every((p) => typeof p === 'string')) {
    return { unread: 'the pool index (/api/pools?all=1): no pools[] in a 200 response' };
  }
  const accounts = [];
  for (let i = 0; i < index.pools.length; i += 100) {
    const batch = index.pools.slice(i, i + 100);
    const r = await req(`${SITE}/api/solrpc`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'getMultipleAccounts', params: [batch, { encoding: 'base64', commitment: 'confirmed' }] }),
    });
    const value = r.ok ? json(r.text)?.result?.value : null;
    if (!Array.isArray(value) || value.length !== batch.length) {
      return { unread: `the pools' accounts (/api/solrpc): ${r.error || (r.ok ? 'no result.value of the right length in a 200 response' : `HTTP ${r.status}`)}` };
    }
    accounts.push(...value);
  }
  const committed = new Set(MINT.MINT_TOKENS.map((t) => t.mint));
  const { ask, problems, young, skipped } = sharesToAsk(index.pools, accounts, committed, Math.floor(Date.now() / 1000));
  const files = [];
  let stopped = null;
  for (const s of ask) {
    const file = await reqFile(`${SITE}${MINT.metadataPath(s.share)}`);
    files.push({ ...s, file });
    if (file.mitigated) {
      stopped = `Vercel's firewall answered (x-vercel-mitigated: ${file.mitigated}), so the sweep stopped after ${files.length} of ${ask.length} files`;
      break;
    }
  }
  return { total: index.pools.length, truncated: index.truncated === true, problems, young, skipped, files, stopped };
}

/** Does every share file asked give its pool a pair's name? */
export function poolNamesVerdict(r) {
  if (r.unread) return { ok: false, detail: r.unread };
  const bad = [...r.problems];
  for (const { pool, share, file } of r.files) {
    const where = `pool ${pool} (share ${share})`;
    if (file.error) bad.push(`${where}: its file did not answer (${file.error})`);
    else if (file.status !== 200) bad.push(`${where}: its file answered HTTP ${file.status}`);
    else {
      const name = json(file.body.toString('utf8'))?.name;
      if (typeof name !== 'string') bad.push(`${where}: its file answered 200 but is not a token file (served as ${file.type || 'no type'})`);
      else if (!PAIR_NAME.test(name)) bad.push(`${where}: its file says ${JSON.stringify(name)}, not the pair's name`);
    }
  }
  if (r.stopped) bad.push(r.stopped);
  const counts = `${r.files.length} asked, ${r.skipped} with a committed file, ${r.young} under ${POOL_GRACE_S / 60} minutes old, of ${r.total} pools${r.truncated ? '; the index cut its list, so the rest were not asked' : ''}`;
  if (!bad.length) return { ok: true, detail: counts };
  const shown = bad.slice(0, 5).join('; ') + (bad.length > 5 ? `; and ${bad.length - 5} more` : '');
  return { ok: false, detail: `${bad.length} without a pair's name: ${shown} (${counts})` };
}

/**
 * The checks. Each returns { ok, detail } — `detail` is what a human reads at
 * 3am, so it names the observed value rather than repeating the check's name.
 *
 * Exported for --self-test, which drives each `verdict` against a synthetic
 * response to prove it can actually FAIL. A probe that cannot fail is
 * indistinguishable from one that is passing, which is the whole lesson of
 * this codebase's outage-as-zero work.
 */
export const CHECKS = [
  {
    id: 'evm',
    what: 'EVM RPC proxy (/api/alchemy)',
    run: () => req(`${SITE}/api/alchemy?endpoint=rpc`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'eth_blockNumber', params: [] }),
    }),
    // THE CHECK THAT WOULD HAVE CAUGHT 2026-09-04. A revoked key produced
    // HTTP 200 carrying {"error":{"code":-32600,"message":"Must be
    // authenticated!"}} — so status alone says "fine". Require a real block.
    verdict: (r) => {
      if (!r.ok) return { ok: false, detail: r.error || `HTTP ${r.status}` };
      const b = json(r.text);
      if (b?.error) return { ok: false, detail: `HTTP 200 carrying a JSON-RPC error: ${String(b.error.message).slice(0, 80)}` };
      const hex = b?.result;
      if (typeof hex !== 'string' || !/^0x[0-9a-f]+$/i.test(hex)) {
        return { ok: false, detail: `no block number in a 200 response` };
      }
      return { ok: true, detail: `block ${parseInt(hex, 16).toLocaleString('en-US')}` };
    },
  },
  {
    id: 'solana',
    what: 'Solana RPC proxy (/api/solrpc)',
    run: () => req(`${SITE}/api/solrpc`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'getSlot', params: [] }),
    }),
    verdict: (r) => {
      if (!r.ok) return { ok: false, detail: r.error || `HTTP ${r.status}` };
      const slot = json(r.text)?.result;
      if (!Number.isFinite(slot)) return { ok: false, detail: 'no slot in a 200 response' };
      // The slot came from a spare: the keyed provider (SOLANA_RPC_URL) did not answer.
      // Checked before the spare runs out too: read the provider's usage page first.
      if (r.upstream && r.upstream !== '1') {
        return { ok: false, detail: `slot ${slot.toLocaleString('en-US')}, but from spare upstream ${r.upstream}: the keyed Solana RPC (SOLANA_RPC_URL) is not answering; check its allowance` };
      }
      return { ok: true, detail: `slot ${slot.toLocaleString('en-US')}` };
    },
  },
  {
    id: 'venue-tvl',
    what: "The server's Solana reads (venue-tvl)",
    run: () => req(`${SITE}/api/aggregator?resource=venue-tvl`),
    verdict: (r) => {
      if (!r.ok) return { ok: false, detail: r.error || `HTTP ${r.status}` };
      const b = json(r.text);
      const rows = [...(Array.isArray(b?.chains) ? b.chains : []), ...(Array.isArray(b?.staking) ? b.staking : [])].filter((c) => c?.chain === 'solana');
      if (!rows.length) return { ok: false, detail: 'no Solana row in a 200 response' };
      const unread = rows.filter((c) => c.read !== true).length;
      return unread
        ? { ok: false, detail: `Solana not read (${unread} of ${rows.length} rows say read: false): the server cannot read Solana, and the swap's test run rides on the same upstreams` }
        : { ok: true, detail: `Solana read (${rows.length} rows)` };
    },
  },
  {
    id: 'indexer',
    what: 'Indexer readiness (/ready)',
    run: () => req(`${INDEXER}/ready`),
    // /ready 503s until the historical sync completes, which is correct and is
    // still "not serving". A timeout here has meant nginx holding a stale
    // upstream IP after an indexer redeploy — see the runbook.
    verdict: (r) => (r.ok
      ? { ok: true, detail: `HTTP ${r.status}` }
      : { ok: false, detail: r.error || `HTTP ${r.status}` }),
  },
  {
    id: 'graphql',
    what: 'Indexer serving rows (/graphql)',
    run: () => req(`${INDEXER}/graphql`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ query: '{ swaps(limit: 1) { items { id } } }' }),
    }),
    // /ready can pass while the schema is empty or the resolver is broken, so
    // this asks for an actual row shape rather than a 200.
    verdict: (r) => {
      if (!r.ok) return { ok: false, detail: r.error || `HTTP ${r.status}` };
      const b = json(r.text);
      if (b?.errors?.length) return { ok: false, detail: `GraphQL error: ${String(b.errors[0]?.message).slice(0, 80)}` };
      return Array.isArray(b?.data?.swaps?.items)
        ? { ok: true, detail: `${b.data.swaps.items.length} row(s)` }
        : { ok: false, detail: 'no data.swaps.items in a 200 response' };
    },
  },
  ...mintChecks(),
  {
    id: 'pool-names',
    what: "Every pool's share name (/mint/)",
    run: readPoolNames,
    verdict: poolNamesVerdict,
  },
];

/** Self-test cases for the token files: one probe per file, and every way a verdict fails. */
function mintCases(v) {
  if (!MINT) return [];
  const token = MINT.MINT_TOKENS[0];
  const served = (t, over = {}) => ({
    status: 200,
    type: 'application/json; charset=utf-8',
    corp: 'cross-origin',
    acao: '*',
    body: Buffer.from(MINT.serialize(MINT.metadataFor(t, 'a-00000000.png'))),
    ...over,
  });
  const png = (over = {}) => ({ status: 200, type: 'image/png', corp: 'cross-origin', body: Buffer.from(`${PNG_SIGNATURE}00`, 'hex'), ...over });
  const appPage = {
    status: 200,
    type: 'text/html; charset=utf-8',
    corp: 'same-site',
    body: Buffer.from('<!doctype html><html><head><script type="module" src="/assets/index-abc.js"></script></head></html>'),
  };
  const unread = { status: 0, type: '', corp: '', body: Buffer.alloc(0), error: `timeout after ${TIMEOUT_MS}ms` };
  const has = (id) => ({ ok: CHECKS.some((c) => c.id === id), detail: `no check with id ${id}` });
  return [
    ...MINT.metadataFileNames().map((name) => [`there is a probe for ${MINT.MINT_PATH}/${name}`, true, has(`mint:${name}`)]),
    ['there is a probe for a mint with no file', true, has('mint:no-file')],
    ['a token file probe passes the file and picture the site writes', true, mintVerdict(token, served(token), png())],
    ['a token file probe catches the app page answering 200', false, mintVerdict(token, appPage, null)],
    ['a token file probe catches the default file answering for a named mint', false, mintVerdict(token, served(MINT.DEFAULT_TOKEN), png())],
    ['a token file probe catches a file another site cannot load', false, mintVerdict(token, served(token, { corp: 'same-site' }), png())],
    ['a token file probe catches a file another site cannot read with fetch', false, mintVerdict(token, served(token, { acao: '' }), png())],
    ['a token file probe catches the cross-site header sent twice', false, mintVerdict(token, served(token, { acao: '*, *' }), png())],
    ['a token file probe catches JSON served as something else', false, mintVerdict(token, served(token, { type: 'text/plain' }), png())],
    ['a token file probe catches a 404', false, mintVerdict(token, served(token, { status: 404 }), png())],
    ['a token file probe catches a transport failure', false, mintVerdict(token, unread, null)],
    ['a token file probe catches the app page where the picture should be', false, mintVerdict(token, served(token), appPage)],
    ['a token file probe catches a missing picture', false, mintVerdict(token, served(token), png({ status: 404 }))],
    ['a token file probe catches a picture another site cannot show', false, mintVerdict(token, served(token), png({ corp: 'same-site' }))],
    ['a token file probe catches a picture that was never fetched', false, mintVerdict(token, served(token), null)],
    ['the no-file probe passes the default file', true, v('mint:no-file')({ file: served(MINT.DEFAULT_TOKEN), image: png() })],
    ['the no-file probe catches the app page', false, v('mint:no-file')({ file: appPage, image: null })],
  ];
}

/** Self-test cases for every pool's share name: what it asks for, and every way it fails. */
function poolNameCases() {
  if (!MINT) return [];
  const now = 2_000_000_000;
  const shareBytes = Buffer.alloc(32, 7);
  const poolAccount = ({ openedAgo = 3600, owner = CP_SWAP_PROGRAM, len = POOL_LAYOUT.len, disc = POOL_LAYOUT.discriminator } = {}) => {
    const d = Buffer.alloc(len);
    Buffer.from(disc, 'hex').copy(d, 0);
    if (len >= POOL_LAYOUT.openTime + 8) {
      shareBytes.copy(d, POOL_LAYOUT.lpMint);
      d.writeBigUInt64LE(BigInt(now - openedAgo), POOL_LAYOUT.openTime);
    }
    return { owner, data: [d.toString('base64'), 'base64'] };
  };
  const share = base58(shareBytes);
  const ask = (accounts, committed = new Set()) => sharesToAsk(accounts.map((_, i) => `pool${i}`), accounts, committed, now);
  const file = (name, over = {}) => ({ status: 200, type: 'application/json', mitigated: '', body: Buffer.from(JSON.stringify({ name, symbol: 'MEM-LP' })), ...over });
  const read = (files, over = {}) => ({ total: files.length, truncated: false, problems: [], young: 0, skipped: 0, stopped: null, files: files.map((f, i) => ({ pool: `pool${i}`, share: `share${i}`, file: f })), ...over });
  const asked = ask([poolAccount()]);
  return [
    ['there is a probe for every pool\'s share name', true, { ok: CHECKS.some((c) => c.id === 'pool-names'), detail: 'no check with id pool-names' }],
    ['base58 writes 32 zero bytes as 32 ones', true, { ok: base58(Buffer.alloc(32)) === '1'.repeat(32), detail: base58(Buffer.alloc(32)) }],
    ['base58 writes the last byte 1 as ...112', true, { ok: base58(Buffer.from([...Buffer.alloc(31), 1])) === `${'1'.repeat(31)}2`, detail: 'wrong' }],
    ['pool-names asks for the share file of an hour-old pool', true, { ok: asked.ask.length === 1 && asked.ask[0].share === share && asked.problems.length === 0, detail: JSON.stringify(asked) }],
    ['pool-names skips a share whose committed file the checks above hold', true, { ok: ask([poolAccount()], new Set([share])).skipped === 1, detail: 'not skipped' }],
    ['pool-names skips a pool opened a minute ago', true, { ok: ask([poolAccount({ openedAgo: 60 })]).young === 1, detail: 'not skipped' }],
    ['pool-names passes every share giving its pair a name', true, poolNamesVerdict(read([file('btrumpet/BIG BRAIN LP'), file('BAYLA/SOL LP')]))],
    ['pool-names catches the 2026-12-16 shape: a share with the generic name', false, poolNamesVerdict(read([file('BAYLA/SOL LP'), file(MINT.DEFAULT_TOKEN.name)]))],
    ['pool-names catches the app page answering 200', false, poolNamesVerdict(read([file('', { type: 'text/html', body: Buffer.from('<!doctype html><html></html>') })]))],
    ['pool-names catches a 503', false, poolNamesVerdict(read([file('', { status: 503 })]))],
    ['pool-names catches a file that did not answer', false, poolNamesVerdict(read([file('', { status: 0, error: `timeout after ${TIMEOUT_MS}ms` })]))],
    ['pool-names catches an index entry owned by another program', false, poolNamesVerdict(read([], { problems: ask([poolAccount({ owner: '11111111111111111111111111111111' })]).problems }))],
    ['pool-names catches an index entry that is not a pool', false, poolNamesVerdict(read([], { problems: ask([poolAccount({ len: 165 })]).problems }))],
    ['pool-names catches an index entry that is missing', false, poolNamesVerdict(read([], { problems: ask([null]).problems }))],
    ['pool-names catches the index not answering', false, poolNamesVerdict({ unread: 'the pool index (/api/pools?all=1): HTTP 502' })],
    ['pool-names catches a sweep the firewall stopped', false, poolNamesVerdict(read([file('BAYLA/SOL LP')], { stopped: "Vercel's firewall answered" }))],
  ];
}

// ── self-test ───────────────────────────────────────────────────────────────
// Each case drives one verdict against a synthetic response. Both directions
// are asserted: the failure it must catch, AND the healthy shape it must not
// flag. A monitor is worth exactly what its ability to go red is worth.
function selfTest() {
  const v = (id) => CHECKS.find((c) => c.id === id).verdict;
  const cases = [
    ['evm catches the 2026-09-04 shape: 200 + JSON-RPC error', false,
      v('evm')({ ok: true, status: 200, text: JSON.stringify({ jsonrpc: '2.0', id: 1, error: { code: -32600, message: 'Must be authenticated!' } }) })],
    ['evm catches a 200 with no result at all', false,
      v('evm')({ ok: true, status: 200, text: '{}' })],
    ['evm passes a real block number', true,
      v('evm')({ ok: true, status: 200, text: JSON.stringify({ result: '0x18b6d0e' }) })],
    ['evm catches a transport failure', false,
      v('evm')({ ok: false, status: 0, text: '', error: 'timeout after 20000ms' })],
    ['solana catches a 200 with no slot', false,
      v('solana')({ ok: true, status: 200, text: '{}' })],
    ['solana passes a real slot', true,
      v('solana')({ ok: true, status: 200, text: JSON.stringify({ result: 444653371 }) })],
    ['solana passes a slot from the keyed upstream', true,
      v('solana')({ ok: true, status: 200, text: JSON.stringify({ result: 444653371 }), upstream: '1' })],
    ['solana catches the keyed upstream not answering (a spare served the slot)', false,
      v('solana')({ ok: true, status: 200, text: JSON.stringify({ result: 444653371 }), upstream: '3' })],
    ['venue-tvl catches the 2026-11-30 shape: Solana not read, every other chain fine', false,
      v('venue-tvl')({ ok: true, status: 200, text: JSON.stringify({ chains: [{ chain: 'solana', read: false }, { chain: 'ethereum', read: true, usd: 1 }], staking: [{ chain: 'solana', read: false }] }) })],
    ['venue-tvl catches the staking row alone not read', false,
      v('venue-tvl')({ ok: true, status: 200, text: JSON.stringify({ chains: [{ chain: 'solana', read: true, usd: 1 }], staking: [{ chain: 'solana', read: false }] }) })],
    ['venue-tvl catches a 200 with no Solana row', false,
      v('venue-tvl')({ ok: true, status: 200, text: JSON.stringify({ chains: [{ chain: 'ethereum', read: true }] }) })],
    ['venue-tvl passes Solana read', true,
      v('venue-tvl')({ ok: true, status: 200, text: JSON.stringify({ chains: [{ chain: 'solana', read: true, usd: 17927.54 }], staking: [{ chain: 'solana', read: true, usd: 15249.24 }] }) })],
    ['graphql catches an errors[] body behind a 200', false,
      v('graphql')({ ok: true, status: 200, text: JSON.stringify({ errors: [{ message: 'Cannot query field' }] }) })],
    ['graphql passes real rows', true,
      v('graphql')({ ok: true, status: 200, text: JSON.stringify({ data: { swaps: { items: [{ id: '0xabc' }] } } }) })],
    ['graphql treats an empty-but-present list as up', true,
      v('graphql')({ ok: true, status: 200, text: JSON.stringify({ data: { swaps: { items: [] } } }) })],
    ['indexer catches a 503', false,
      v('indexer')({ ok: false, status: 503, text: '' })],
    ['indexer passes a 200', true,
      v('indexer')({ ok: true, status: 200, text: '' })],
    ['the token list loads', true,
      { ok: MINT !== null, detail: 'frontend/scripts/lib/mint-identity.mjs could not be imported' }],
    ...mintCases(v),
    ...poolNameCases(),
  ];

  let failed = 0;
  for (const [name, want, got] of cases) {
    const pass = got.ok === want;
    if (!pass) failed += 1;
    console.log(`${pass ? '  ok  ' : '  FAIL'} ${name}${pass ? '' : ` (wanted ok=${want}, got ok=${got.ok}: ${got.detail})`}`);
  }
  if (failed) {
    console.error(`\nvenueHealth self-test: ${failed} case(s) failed`);
    process.exit(1);
  }
  console.log(`\nvenueHealth self-test: ${cases.length} cases pass`);
}

// ── main ────────────────────────────────────────────────────────────────────
async function main() {
  if (SELF_TEST) return selfTest();

  const judge = async (c) => {
    let verdict;
    try {
      verdict = c.verdict(await c.run());
    } catch (e) {
      // A check that throws is a failed check, not a crashed probe.
      verdict = { ok: false, detail: `check threw: ${String(e?.message || e)}` };
    }
    return { id: c.id, what: c.what, ...verdict };
  };
  const results = [];
  for (const c of CHECKS.filter((x) => !x.parallel)) results.push(await judge(c));
  // The token files are static and independent, so they are asked together: a host
  // that stalls costs the run two request ceilings, not two per file.
  results.push(...await Promise.all(CHECKS.filter((x) => x.parallel).map(judge)));

  const down = results.filter((r) => !r.ok);

  if (FAILS_ONLY) {
    // One line per failure, in the shape the calling workflow already uses for
    // its own probes, so both sets read as a single list in a single incident.
    // Silence means healthy — the caller tests for empty output.
    for (const r of down) console.log(`- ${r.what}: ${r.detail}`);
    process.exitCode = 0;
    return;
  }

  for (const r of results) {
    console.log(`${r.ok ? 'UP  ' : 'DOWN'}  ${r.what.padEnd(34)} ${r.detail}`);
  }
  console.log(
    down.length === 0
      ? `\nAll ${results.length} venue checks passing.`
      : `\n${down.length} of ${results.length} venue checks FAILING: ${down.map((d) => d.id).join(', ')}`,
  );
  process.exitCode = down.length === 0 ? 0 : 1;
}

main().catch((e) => {
  // A CRASH MUST SPEAK AS A FAILED CHECK, not as a silent non-zero exit. Under
  // --fails-only the caller reads stdout and treats empty as healthy, so a
  // probe that died without printing would be indistinguishable from a probe
  // that found nothing wrong — the built-but-invisible shape this whole
  // workstream exists to end, rebuilt inside the thing doing the watching.
  const msg = String(e?.message || e).slice(0, 200);
  if (FAILS_ONLY) {
    console.log(`- Venue probe: crashed before it could check anything — ${msg}`);
    process.exitCode = 0;
    return;
  }
  console.error(`ERROR — probe crashed: ${msg}`);
  process.exitCode = 2;
});
