// @vitest-environment node
import { describe, it, expect } from 'vitest';
import { createHash, createHmac } from 'node:crypto';
import { Keypair } from '@solana/web3.js';
import {
  HEARTBEAT_MAX_POOLS,
  HeartbeatTally,
  heartbeatBody,
  heartbeatFromEnv,
  heartbeatSecretProblem,
  heartbeatSender,
  heartbeatSigningString,
  heartbeatUrlProblem,
  holdKind,
  signHeartbeat,
  type BeatInput,
} from './heartbeat';
import type { GapRun, GapSeen } from './gaps';

// A made-up heartbeat key, 64 hex characters like a real one. It is worked out here, not
// written out, so the secret scanner has no key-shaped text to read in this file.
const SECRET = createHash('sha256').update('made-up heartbeat test key').digest('hex');
const WALLET = '9WAugU3g3YECwuEuoPy3NEH5Co475fHATGdjr2dy2Fcz';
const POOL = 'ErvzV1NMZmcfAqZtGH4AQhYAjn77nJEworKK1mYPz5w4';
const OTHER = 'J35mQ6UF9PpB6bQMes2TRVUMbJVPwMYjcfapbkdm8mYm';
const TOKEN = '7hmVkPXmVagxoptAEpx4jBzZVHwGLdFj6c1y42qxpump';
const T0 = Date.UTC(2026, 11, 7, 20, 0, 0);
const URL_OK = 'https://memetics.finance/api/keeper-heartbeat';

const run = (over: Partial<GapRun> = {}): GapRun => ({
  pool: POOL,
  tokenMint: TOKEN,
  coin: 'SOL',
  opened: T0 - 40 * 60_000,
  passes: 12,
  bestListedUsd: 0.4,
  wantUsd: 25,
  firstTrip: null,
  outcomes: { 'not-sent': 12 },
  ...over,
});
const row = (over: Partial<GapSeen> = {}): GapSeen => ({ pool: POOL, tokenMint: TOKEN, coin: 'SOL', at: T0, listedUsd: 0.4, wantUsd: 25, outcome: 'not-sent', ...over });
const input = (over: Partial<BeatInput> = {}): BeatInput => ({
  held: null,
  pass: { at: new Date(T0 - 5_000).toISOString() },
  spentTodaySol: 0.0123456789,
  maxDailySol: 0.05,
  openGaps: new Map(),
  ...over,
});
const hex = (b: Uint8Array) => Buffer.from(b).toString('hex');

describe('signHeartbeat', () => {
  it('is HMAC-SHA256 over `${timestamp}.${rawBody}`, as the route recomputes it with node:crypto', async () => {
    const raw = '{"v":1,"sentAt":1765137600000}';
    expect(heartbeatSigningString('1765137600000', raw)).toBe(`1765137600000.${raw}`);
    const want = createHmac('sha256', SECRET).update(`1765137600000.${raw}`, 'utf8').digest('hex');
    expect(await signHeartbeat(SECRET, '1765137600000', raw)).toBe(want);
    // A different secret, time or body is a different signature.
    expect(await signHeartbeat(`${SECRET}0`, '1765137600000', raw)).not.toBe(want);
    expect(await signHeartbeat(SECRET, '1765137600001', raw)).not.toBe(want);
    expect(await signHeartbeat(SECRET, '1765137600000', `${raw} `)).not.toBe(want);
  });
});

describe('heartbeatSecretProblem: the heartbeat key is never a funds key', () => {
  const wallet = Keypair.generate();
  it('takes a long random secret', () => {
    expect(heartbeatSecretProblem(SECRET, wallet.secretKey)).toBeNull();
    expect(heartbeatSecretProblem(SECRET)).toBeNull();
  });
  it('refuses a missing or short one', () => {
    expect(heartbeatSecretProblem('')).toMatch(/at least 32/);
    expect(heartbeatSecretProblem('a'.repeat(31))).toMatch(/at least 32/);
  });
  it('refuses a key file: a JSON list of numbers', () => {
    expect(heartbeatSecretProblem(JSON.stringify(Array.from(wallet.secretKey)))).toMatch(/wallet key/);
  });
  it('refuses anything shaped like a Solana key or address (base58 of 32 or 64 bytes)', () => {
    expect(heartbeatSecretProblem(WALLET)).toMatch(/Solana/);
    // 64 bytes in base58, the way wallets export a key, is 86 to 88 characters.
    expect(heartbeatSecretProblem('4'.repeat(87))).toMatch(/Solana/);
  });
  it("refuses one that holds the robot's own wallet key or address, in hex or base64", () => {
    const seed = wallet.secretKey.subarray(0, 32);
    expect(heartbeatSecretProblem(hex(seed), wallet.secretKey)).toMatch(/robot's wallet/);
    expect(heartbeatSecretProblem(hex(wallet.secretKey), wallet.secretKey)).toMatch(/robot's wallet/);
    expect(heartbeatSecretProblem(`ff${hex(seed).toUpperCase()}`, wallet.secretKey)).toMatch(/robot's wallet/);
    expect(heartbeatSecretProblem(Buffer.from(seed).toString('base64'), wallet.secretKey)).toMatch(/robot's wallet/);
    expect(heartbeatSecretProblem(Buffer.from(seed).toString('base64url'), wallet.secretKey)).toMatch(/robot's wallet/);
    expect(heartbeatSecretProblem(hex(wallet.publicKey.toBytes()), wallet.secretKey)).toMatch(/robot's wallet/);
  });
  it('refuses characters that are not hex, base64 or base64url (a pasted quote, a space)', () => {
    expect(heartbeatSecretProblem(`"${SECRET}"`)).toMatch(/letters/);
    expect(heartbeatSecretProblem(`${SECRET} x`)).toMatch(/letters/);
  });
});

describe('heartbeatUrlProblem', () => {
  it('takes https only, with no name or password in it', () => {
    expect(heartbeatUrlProblem(URL_OK)).toBeNull();
    expect(heartbeatUrlProblem('http://memetics.finance/api/keeper-heartbeat')).toMatch(/https/);
    expect(heartbeatUrlProblem('https://u:p@memetics.finance/api/keeper-heartbeat')).toMatch(/name or password/);
    expect(heartbeatUrlProblem('memetics.finance')).toMatch(/not a web address/);
  });
});

describe('holdKind', () => {
  it("names the robot's own hold reasons without the server's paths", () => {
    expect(holdKind(null)).toBeNull();
    expect(holdKind('paused: /var/lib/keeper/data/price-keeper-STOP exists')).toBe('stop-file');
    expect(holdKind('paused until tomorrow (UTC): 0.05 SOL spent today')).toBe('daily-cap');
    expect(holdKind('something new')).toBe('other');
  });
});

describe('HeartbeatTally', () => {
  it('counts the last hour of passes and trips, and forgets older ones', () => {
    const t = new HeartbeatTally();
    t.pass(T0 - 61 * 60_000, false);
    t.pass(T0 - 30 * 60_000, false);
    t.pass(T0 - 20 * 60_000, true);
    t.pass(T0 - 10 * 60_000, false);
    t.trip(T0 - 70 * 60_000, 'reverted');
    t.trip(T0 - 5 * 60_000, 'reverted');
    t.trip(T0 - 4 * 60_000, 'confirmed');
    t.trip(T0 - 3 * 60_000, 'unknown');
    expect(t.hour(T0)).toEqual({ passes: 3, failedPasses: 2, trips: 3, reverted: 1 });
    expect(t.hour(T0 + 60 * 60_000)).toEqual({ passes: 0, failedPasses: 0, trips: 0, reverted: 0 });
  });
});

describe('heartbeatBody', () => {
  const base = { now: T0, startedAt: T0 - 3_600_000, seq: 7, wallet: WALLET, hour: { passes: 50, failedPasses: 1, trips: 2, reverted: 0 } };

  it('says the time, the wallet, its SOL, the hold, the last pass and the hour, rounded', () => {
    const b = heartbeatBody({ ...base, ...input({ held: 'paused until tomorrow (UTC): 0.05 SOL spent today' }), balance: { sol: 0.0212345678912, wsol: 0.95 } });
    expect(b).toEqual({
      v: 1,
      sentAt: T0,
      seq: 7,
      upSec: 3600,
      wallet: WALLET,
      hold: 'daily-cap',
      sol: 0.021234568,
      wsol: 0.95,
      spentTodaySol: 0.012345679,
      maxDailySol: 0.05,
      lastPass: { agoSec: 5, ok: true },
      hour: { passes: 50, failedPasses: 1, trips: 2, reverted: 0 },
      pools: [],
    });
  });

  it('says an unread balance as null, never as zero, and a failed pass as ok: false without its error text', () => {
    const b = heartbeatBody({ ...base, ...input({ pass: { at: new Date(T0 - 2_000).toISOString(), error: 'getMultipleAccounts: the RPC answered 429 at https://secret-rpc.example/?api-key=abc' } }), balance: null });
    expect(b.sol).toBeNull();
    expect(b.wsol).toBeNull();
    expect(b.lastPass).toEqual({ agoSec: 2, ok: false });
    expect(JSON.stringify(b)).not.toMatch(/api-key|429|secret-rpc/);
  });

  it('says no pass yet as null', () => {
    expect(heartbeatBody({ ...base, ...input({ pass: null }), balance: null }).lastPass).toBeNull();
  });

  it("lists each open gap: how long it has been open, its drift from the latest pass, and how many passes found it priced out", () => {
    const openGaps = new Map<string, GapRun>([
      [POOL, run({ outcomes: { 'quote-short': 9, 'not-sent': 3 } })],
      [OTHER, run({ pool: OTHER, opened: T0 - 90 * 60_000, passes: 4, outcomes: { 'test-checks': 1, 'no-route': 1, 'no-plan': 1, error: 1 } })],
    ]);
    const b = heartbeatBody({ ...base, ...input({ openGaps, lastRows: [row({ gap: 0.034567 }), row({ pool: OTHER, gap: undefined })] }), balance: null });
    expect(b.pools).toEqual([
      // Longest open first.
      { pool: OTHER, token: TOKEN, coin: 'SOL', gapPct: null, openSec: 5400, passes: 4, pricedOut: 3 },
      { pool: POOL, token: TOKEN, coin: 'SOL', gapPct: 3.46, openSec: 2400, passes: 12, pricedOut: 9 },
    ]);
  });

  it(`sends at most ${HEARTBEAT_MAX_POOLS} gaps, and only addresses, the robot's own coin names and numbers`, () => {
    const openGaps = new Map<string, GapRun>();
    for (let i = 0; i < HEARTBEAT_MAX_POOLS + 5; i++) openGaps.set(`P${i}`, run({ pool: `P${i}`, opened: T0 - i * 1000 }));
    const b = heartbeatBody({ ...base, ...input({ openGaps }), balance: null });
    expect(b.pools).toHaveLength(HEARTBEAT_MAX_POOLS);
    expect(b.pools[0].pool).toBe(`P${HEARTBEAT_MAX_POOLS + 4}`);
    const named = heartbeatBody({ ...base, ...input({ openGaps: new Map([[POOL, run({ coin: 'SOL<script>' })]]) }), balance: null });
    expect(named.pools[0].coin).toBe('SOLscript');
  });
});

/** A stand-in for the site: records each delivery and answers what it is told. */
function site(answer: () => Promise<Response> = async () => new Response('{"ok":true}', { status: 200 })) {
  const got: { url: string; headers: Record<string, string>; body: string }[] = [];
  const fetchImpl = async (url: string | URL | Request, init?: RequestInit) => {
    got.push({ url: String(url), headers: Object.fromEntries(new Headers(init?.headers).entries()), body: String(init?.body) });
    return answer();
  };
  return { got, fetchImpl };
}

describe('heartbeatSender', () => {
  const clock = (start = T0) => {
    let t = start;
    return { now: () => t, move: (ms: number) => (t += ms) };
  };

  it('signs each heartbeat so the route can check it, sends text exactly as signed, and sends at most once a minute', async () => {
    const c = clock();
    const s = site();
    const lines: string[] = [];
    const sender = heartbeatSender({ url: URL_OK, secret: SECRET, wallet: WALLET, balance: async () => ({ sol: 0.02, wsol: 0.9 }), fetchImpl: s.fetchImpl, now: c.now, log: (l) => lines.push(l) });
    sender.beat(input());
    await sender.flush();
    sender.beat(input());
    c.move(59_000);
    sender.beat(input());
    await sender.flush();
    expect(s.got).toHaveLength(1);
    c.move(1_000);
    sender.beat(input());
    await sender.flush();
    expect(s.got).toHaveLength(2);

    const [first, second] = s.got;
    expect(first.url).toBe(URL_OK);
    expect(first.headers['content-type']).toBe('text/plain;charset=utf-8');
    const body = JSON.parse(first.body);
    expect(first.headers['x-keeper-timestamp']).toBe(String(body.sentAt));
    const want = createHmac('sha256', SECRET).update(`${first.headers['x-keeper-timestamp']}.${first.body}`, 'utf8').digest('hex');
    expect(first.headers['x-keeper-signature']).toBe(want);
    expect(body).toMatchObject({ v: 1, wallet: WALLET, sol: 0.02, wsol: 0.9, seq: 1 });
    expect(JSON.parse(second.body).seq).toBe(2);
    // The secret is never sent or said.
    expect(JSON.stringify(s.got)).not.toContain(SECRET);
    expect(lines.join('\n')).not.toContain(SECRET);
  });

  it('never throws into the robot: a site that is down is said once, and its return once', async () => {
    const c = clock();
    let up = false;
    const s = site(async () => {
      if (!up) throw new Error('ECONNREFUSED');
      return new Response('{"ok":true}', { status: 200 });
    });
    const lines: string[] = [];
    const sender = heartbeatSender({ url: URL_OK, secret: SECRET, wallet: WALLET, balance: async () => ({ sol: 1, wsol: 0 }), fetchImpl: s.fetchImpl, now: c.now, log: (l) => lines.push(l) });
    for (let i = 0; i < 3; i++) {
      expect(() => sender.beat(input())).not.toThrow();
      await sender.flush();
      c.move(60_000);
    }
    up = true;
    sender.beat(input());
    await sender.flush();
    expect(s.got).toHaveLength(4);
    expect(lines.filter((l) => /not delivered/.test(l))).toHaveLength(1);
    expect(lines.filter((l) => /delivered again/.test(l))).toHaveLength(1);
  });

  it('says a refusal by the site with its status, once', async () => {
    const c = clock();
    const s = site(async () => new Response('{"ok":false,"code":"forged"}', { status: 401 }));
    const lines: string[] = [];
    const sender = heartbeatSender({ url: URL_OK, secret: SECRET, wallet: WALLET, balance: async () => ({ sol: 1, wsol: 0 }), fetchImpl: s.fetchImpl, now: c.now, log: (l) => lines.push(l) });
    for (let i = 0; i < 2; i++) {
      sender.beat(input());
      await sender.flush();
      c.move(60_000);
    }
    expect(lines.filter((l) => /HTTP 401/.test(l))).toHaveLength(1);
  });

  it('still sends when the balance cannot be read, saying it unread', async () => {
    const s = site();
    const sender = heartbeatSender({ url: URL_OK, secret: SECRET, wallet: WALLET, balance: async () => { throw new Error('429'); }, fetchImpl: s.fetchImpl, now: () => T0, log: () => {} });
    sender.beat(input());
    await sender.flush();
    expect(JSON.parse(s.got[0].body)).toMatchObject({ sol: null, wsol: null });
  });

  it('keeps one heartbeat in flight at a time', async () => {
    const c = clock();
    let release: () => void = () => {};
    const s = site(() => new Promise((r) => { release = () => r(new Response('{}', { status: 200 })); }));
    const sender = heartbeatSender({ url: URL_OK, secret: SECRET, wallet: WALLET, balance: async () => ({ sol: 1, wsol: 0 }), fetchImpl: s.fetchImpl, now: c.now, log: () => {} });
    sender.beat(input());
    await new Promise((r) => setTimeout(r, 10));
    c.move(120_000);
    sender.beat(input());
    expect(s.got).toHaveLength(1);
    release();
    await sender.flush();
  });

  it("counts each new pass once, and each trip the robot records, in the hour's figures", async () => {
    const c = clock();
    const s = site();
    const sender = heartbeatSender({ url: URL_OK, secret: SECRET, wallet: WALLET, balance: async () => ({ sol: 1, wsol: 0 }), fetchImpl: s.fetchImpl, now: c.now, log: () => {} });
    const ok = { at: new Date(T0 - 3_000).toISOString() };
    const bad = { at: new Date(T0 - 1_000).toISOString(), error: 'x' };
    sender.beat(input({ pass: ok }));
    await sender.flush();
    sender.beat(input({ pass: ok }));
    sender.beat(input({ pass: bad }));
    sender.trip('reverted');
    sender.trip('confirmed');
    c.move(60_000);
    sender.beat(input({ pass: bad }));
    await sender.flush();
    expect(JSON.parse(s.got[1].body).hour).toEqual({ passes: 2, failedPasses: 1, trips: 2, reverted: 1 });
  });
});

describe('heartbeatFromEnv', () => {
  const wallet = Keypair.generate();
  const opts = (lines: string[]) => ({ wallet: wallet.publicKey.toBase58(), walletSecretKey: wallet.secretKey, balance: async () => ({ sol: 1, wsol: 0 }), log: (l: string) => lines.push(l) });

  it('is off, and says how to switch it on, when neither setting is there', () => {
    const lines: string[] = [];
    expect(heartbeatFromEnv({}, opts(lines)).sender).toBeNull();
    expect(lines.join('\n')).toMatch(/heartbeat: off.*KEEPER_HEARTBEAT_URL.*KEEPER_HEARTBEAT_SECRET/);
  });

  it('stays off, and says why, when only one is set, the address is not https, or the secret is a wallet key', () => {
    for (const env of [
      { KEEPER_HEARTBEAT_URL: URL_OK },
      { KEEPER_HEARTBEAT_SECRET: SECRET },
      { KEEPER_HEARTBEAT_URL: 'http://memetics.finance/api/keeper-heartbeat', KEEPER_HEARTBEAT_SECRET: SECRET },
      { KEEPER_HEARTBEAT_URL: URL_OK, KEEPER_HEARTBEAT_SECRET: hex(wallet.secretKey.subarray(0, 32)) },
      { KEEPER_HEARTBEAT_URL: URL_OK, KEEPER_HEARTBEAT_SECRET: JSON.stringify(Array.from(wallet.secretKey)) },
      { KEEPER_HEARTBEAT_URL: URL_OK, KEEPER_HEARTBEAT_SECRET: SECRET, KEEPER_HEARTBEAT_SEC: '5' },
    ]) {
      const lines: string[] = [];
      expect(heartbeatFromEnv(env, opts(lines)).sender, JSON.stringify(Object.keys(env))).toBeNull();
      expect(lines.join('\n')).toMatch(/heartbeat: OFF/);
      expect(lines.join('\n')).not.toContain(hex(wallet.secretKey.subarray(0, 32)));
    }
  });

  it('is on with both, and its line names the address but never the secret', () => {
    const lines: string[] = [];
    const { sender } = heartbeatFromEnv({ KEEPER_HEARTBEAT_URL: ` ${URL_OK} `, KEEPER_HEARTBEAT_SECRET: ` ${SECRET} ` }, opts(lines));
    expect(sender).not.toBeNull();
    expect(lines.join('\n')).toMatch(/heartbeat: every 60 s to https:\/\/memetics\.finance\/api\/keeper-heartbeat/);
    expect(lines.join('\n')).not.toContain(SECRET);
  });
});
