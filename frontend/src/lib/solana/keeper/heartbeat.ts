/**
 * The price robot's heartbeat (roadmap item 13, first step). Until now the robot reported only on
 * two pages bound to the server's own 127.0.0.1 and a status file beside it, so a robot that
 * stopped, ran out of SOL, kept failing or left a pool off the market did so silently.
 *
 * Once a minute a LIVE robot posts one small signed report to the venue's
 * /api/keeper-heartbeat (frontend/api/keeper-heartbeat.js): that it is alive, its SOL, whether it
 * is held, how its last hour of passes and trips went, and every gap it has left open. The
 * scheduled monitor (scripts/monitoring/keeperWatch.mjs, run by synthetic-monitor.yml) reads it
 * back and sends a Telegram alert when the reports stop or say something is wrong.
 *
 * The report is signed with HMAC-SHA256 under KEEPER_HEARTBEAT_SECRET: a random secret made for
 * this alone. It is never a wallet key, and heartbeatSecretProblem refuses one that looks like a
 * Solana key or holds the robot's own. The worst a stolen heartbeat secret can do is post a false
 * "all well"; it can move nothing.
 *
 * Nothing here may stop or slow the robot: a beat that fails is said once in the log, trading
 * goes on, and the monitor reports the silence. Off until both settings are set. A dry run never
 * sends one (price-keeper.mjs creates the sender for `run --live` only).
 *
 * What a heartbeat carries: numbers, addresses, and the robot's own coin names and hold kinds.
 * Never an error text (it can hold the RPC's address and key), a file path or a token's own name.
 */
import type { GapRun, GapSeen } from './gaps';

export const HEARTBEAT_VERSION = 1;
export const HEARTBEAT_EVERY_SEC = 60;
/** Not faster than this, not slower than the monitor's default silence alarm (10 minutes). */
export const HEARTBEAT_EVERY_MIN_SEC = 15;
export const HEARTBEAT_EVERY_MAX_SEC = 300;
export const HEARTBEAT_TIMEOUT_MS = 8_000;
/** The open gaps a heartbeat lists, longest open first. */
export const HEARTBEAT_MAX_POOLS = 40;
export const HEARTBEAT_SECRET_MIN_CHARS = 32;
/**
 * The ends of a pass that say the gap is not really there at real prices: the robot judged it,
 * and the pool is inside its band. A gap whose passes mostly end in anything else (nothing may be
 * sent, no coin, the test run failed, banned, an error, a pool unread) is one the robot meant to
 * close and did not.
 */
export const PRICED_OUT: ReadonlySet<string> = new Set(['quote-short', 'test-checks', 'no-route', 'no-plan']);

export type HoldKind = 'stop-file' | 'daily-cap' | 'other' | null;

export interface HeartbeatPool {
  pool: string;
  token: string;
  /** The pool's coin, a name the robot sets itself (SOL, USDC, ...). */
  coin: string;
  /** The latest pass's drift, pool over market less one, in percent; null when that pass did not price it. */
  gapPct: number | null;
  /** Since the first pass that saw the gap. */
  openSec: number;
  passes: number;
  /** Passes that found it priced out at real quotes (PRICED_OUT). */
  pricedOut: number;
}

export interface HeartbeatHour {
  passes: number;
  failedPasses: number;
  trips: number;
  /** Trips the chain refused. */
  reverted: number;
}

export interface Heartbeat {
  v: typeof HEARTBEAT_VERSION;
  /** ms since 1970; also the X-Keeper-Timestamp header, so a replayed report is refused. */
  sentAt: number;
  /** Counts up from 1 each time the robot starts. */
  seq: number;
  upSec: number;
  wallet: string;
  hold: HoldKind;
  /** Plain SOL (fees, tips, rent) and wrapped SOL (the float), in SOL; null when unread, never 0 for unread. */
  sol: number | null;
  wsol: number | null;
  spentTodaySol: number;
  maxDailySol: number;
  lastPass: { agoSec: number; ok: boolean } | null;
  hour: HeartbeatHour;
  pools: HeartbeatPool[];
}

/** What the robot's loop hands each beat: the same things its status file holds, and its open gaps. */
export interface BeatInput {
  held: string | null;
  pass: { at: string; error?: string } | null;
  spentTodaySol: number;
  maxDailySol: number;
  openGaps: ReadonlyMap<string, GapRun>;
  /** The latest pass's gaps (the gap screen's rows), for each gap's drift. */
  lastRows?: readonly GapSeen[] | null;
}

export interface Balance {
  sol: number;
  wsol: number;
}

const round = (n: number, places: number) => Number(n.toFixed(places));
const finite = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n);
const BASE58_ONLY = /[^1-9A-HJ-NP-Za-km-z]/g;

/** The robot's hold line, as a kind: the line itself names the server's stop-file path. */
export function holdKind(held: string | null): HoldKind {
  if (held === null) return null;
  if (held.startsWith('paused until tomorrow')) return 'daily-cap';
  if (held.startsWith('paused:')) return 'stop-file';
  return 'other';
}

/**
 * The last hour of passes and trips. Plain fields only: price-keeper.mjs loads this file with
 * Node's type stripping, which cannot turn TypeScript's parameter properties into code.
 */
export class HeartbeatTally {
  passes: { at: number; ok: boolean }[] = [];
  trips: { at: number; reverted: boolean }[] = [];
  windowMs: number;
  constructor(windowMs = 3_600_000) {
    this.windowMs = windowMs;
  }

  pass(at: number, ok: boolean): void {
    this.passes.push({ at, ok });
  }

  trip(at: number, outcome: string): void {
    this.trips.push({ at, reverted: outcome === 'reverted' });
  }

  hour(now: number): HeartbeatHour {
    const from = now - this.windowMs;
    this.passes = this.passes.filter((p) => p.at > from);
    this.trips = this.trips.filter((t) => t.at > from);
    return {
      passes: this.passes.length,
      failedPasses: this.passes.filter((p) => !p.ok).length,
      trips: this.trips.length,
      reverted: this.trips.filter((t) => t.reverted).length,
    };
  }
}

export function heartbeatBody(o: BeatInput & { now: number; startedAt: number; seq: number; wallet: string; balance: Balance | null; hour: HeartbeatHour }): Heartbeat {
  const drift = new Map<string, number>();
  for (const r of o.lastRows ?? []) if (finite(r.gap)) drift.set(r.pool, r.gap);
  const pools = [...o.openGaps.values()]
    .map((g): HeartbeatPool => {
      const pricedOut = Object.entries(g.outcomes).reduce((sum, [kind, n]) => sum + (PRICED_OUT.has(kind) && finite(n) ? n : 0), 0);
      const d = drift.get(g.pool);
      return {
        pool: g.pool.replace(BASE58_ONLY, ''),
        token: g.tokenMint.replace(BASE58_ONLY, ''),
        coin: g.coin.replace(/[^A-Za-z]/g, ''),
        gapPct: d === undefined ? null : round(d * 100, 2),
        openSec: Math.max(0, Math.round((o.now - g.opened) / 1000)),
        passes: g.passes,
        pricedOut,
      };
    })
    .sort((a, b) => b.openSec - a.openSec)
    .slice(0, HEARTBEAT_MAX_POOLS);
  const passAt = o.pass ? Date.parse(o.pass.at) : NaN;
  return {
    v: HEARTBEAT_VERSION,
    sentAt: o.now,
    seq: o.seq,
    upSec: Math.max(0, Math.round((o.now - o.startedAt) / 1000)),
    wallet: o.wallet,
    hold: holdKind(o.held),
    sol: o.balance && finite(o.balance.sol) ? round(o.balance.sol, 9) : null,
    wsol: o.balance && finite(o.balance.wsol) ? round(o.balance.wsol, 9) : null,
    spentTodaySol: round(o.spentTodaySol, 9),
    maxDailySol: o.maxDailySol,
    lastPass: o.pass && Number.isFinite(passAt) ? { agoSec: Math.max(0, Math.round((o.now - passAt) / 1000)), ok: o.pass.error === undefined } : null,
    hour: o.hour,
    pools,
  };
}

/** Must stay byte-identical to `heartbeatSigningString` in frontend/api/_lib/keeperHeartbeat.js. */
export function heartbeatSigningString(timestamp: string, rawBody: string): string {
  return `${timestamp}.${rawBody}`;
}

/** HMAC-SHA256, hex. Web Crypto, so this file needs no Node module (it is typed with the site). */
export async function signHeartbeat(secret: string, timestamp: string, rawBody: string): Promise<string> {
  const enc = new TextEncoder();
  const key = await globalThis.crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const mac = await globalThis.crypto.subtle.sign('HMAC', key, enc.encode(heartbeatSigningString(timestamp, rawBody)));
  return Array.from(new Uint8Array(mac), (b) => b.toString(16).padStart(2, '0')).join('');
}

const hexOf = (b: Uint8Array) => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
function base64Of(b: Uint8Array): string {
  let s = '';
  for (const x of b) s += String.fromCharCode(x);
  return btoa(s);
}

/**
 * Why `secret` must not sign heartbeats, or null. The heartbeat key is never a funds key: not a
 * key file, nothing shaped like a Solana key or address, nothing holding the robot's own wallet
 * key or address. Also refused: short ones, and ones with characters a random secret does not have
 * (a pasted quote or space). Make one with `openssl rand -hex 32`.
 */
export function heartbeatSecretProblem(secret: string, walletSecretKey?: Uint8Array | null): string | null {
  const s = secret.trim();
  if (s.startsWith('[')) return 'it is a wallet key file (a list of numbers): the heartbeat key is never a wallet key';
  if (s.length < HEARTBEAT_SECRET_MIN_CHARS) return `it must be at least ${HEARTBEAT_SECRET_MIN_CHARS} characters (make one with: openssl rand -hex 32)`;
  if (!/^[A-Za-z0-9+/=_-]+$/.test(s)) return 'it has characters other than letters, digits and + / = _ - (a pasted quote or space?)';
  if (walletSecretKey && walletSecretKey.length >= 32) {
    // The key's first half (the seed) and its second (the address), in hex and in base64 or base64url.
    const parts = [walletSecretKey.subarray(0, 32), ...(walletSecretKey.length >= 64 ? [walletSecretKey.subarray(32, 64)] : [])];
    const lower = s.toLowerCase();
    const b64 = parts.map((p) => base64Of(p).replace(/=+$/, ''));
    const held = parts.some((p) => lower.includes(hexOf(p))) || b64.some((f) => s.includes(f) || s.includes(f.replace(/\+/g, '-').replace(/\//g, '_')));
    if (held) return "it holds the robot's wallet key or address: the heartbeat key is never a wallet key";
  }
  if (/^[1-9A-HJ-NP-Za-km-z]+$/.test(s) && [43, 44, 86, 87, 88].includes(s.length)) {
    return 'it is shaped like a Solana key or address: the heartbeat key is never a wallet key (make one with: openssl rand -hex 32)';
  }
  return null;
}

export function heartbeatUrlProblem(url: string): string | null {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return 'it is not a web address';
  }
  if (u.protocol !== 'https:') return 'it must be https';
  if (u.username || u.password) return 'it must not carry a name or password';
  return null;
}

export interface HeartbeatSender {
  /** Called every round of the robot's loop; sends when a minute has passed. Never throws, never waits. */
  beat(input: BeatInput): void;
  /** Each trip the robot records (its outcome: confirmed, reverted, ...). */
  trip(outcome: string): void;
  /** The beat in flight, for tests. */
  flush(): Promise<void>;
}

export interface SenderOptions {
  url: string;
  secret: string;
  wallet: string;
  balance: () => Promise<Balance>;
  log: (line: string) => void;
  fetchImpl?: typeof fetch;
  now?: () => number;
  everyMs?: number;
}

function within<T>(p: Promise<T>, ms: number): Promise<T> {
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error('timed out')), ms);
    p.then(
      (v) => {
        clearTimeout(t);
        resolve(v);
      },
      (e) => {
        clearTimeout(t);
        reject(e);
      },
    );
  });
}

export function heartbeatSender(o: SenderOptions): HeartbeatSender {
  const fetchImpl = o.fetchImpl ?? fetch;
  const now = o.now ?? Date.now;
  const everyMs = o.everyMs ?? HEARTBEAT_EVERY_SEC * 1000;
  const startedAt = now();
  const tally = new HeartbeatTally();
  let seq = 0;
  let lastTry = -Infinity;
  let inFlight: Promise<void> | null = null;
  let lastPassAt: string | null = null;
  // null = delivered; a string = why the last one was not; undefined = none tried yet.
  let state: string | null | undefined;
  const host = new URL(o.url).host;

  const said = (why: string | null) => {
    if (why === state) return;
    if (why !== null) o.log(`Heartbeat not delivered (${why}): trading goes on; the monitor says the robot is silent if this lasts`);
    else if (state === undefined) o.log(`Heartbeat delivered to ${host}`);
    else o.log(`Heartbeat delivered again to ${host}`);
    state = why;
  };

  const send = async (input: BeatInput) => {
    // An unread balance is sent as null, never as zero.
    const balance: Balance | null = await within(o.balance(), HEARTBEAT_TIMEOUT_MS).catch(() => null);
    const t = now();
    seq += 1;
    const raw = JSON.stringify(heartbeatBody({ ...input, now: t, startedAt, seq, wallet: o.wallet, balance, hour: tally.hour(t) }));
    const timestamp = String(t);
    let why: string | null = null;
    try {
      const signature = await signHeartbeat(o.secret, timestamp, raw);
      const res = await fetchImpl(o.url, {
        method: 'POST',
        headers: { 'content-type': 'text/plain;charset=utf-8', 'x-keeper-timestamp': timestamp, 'x-keeper-signature': signature },
        body: raw,
        redirect: 'error',
        signal: AbortSignal.timeout(HEARTBEAT_TIMEOUT_MS),
      });
      await res.body?.cancel().catch(() => {});
      if (!res.ok) why = `the site answered HTTP ${res.status}`;
    } catch {
      why = 'the site did not answer';
    }
    said(why);
  };

  return {
    beat(input) {
      try {
        if (input.pass && input.pass.at !== lastPassAt) {
          lastPassAt = input.pass.at;
          const at = Date.parse(input.pass.at);
          tally.pass(Number.isFinite(at) ? at : now(), input.pass.error === undefined);
        }
        const t = now();
        if (inFlight || t - lastTry < everyMs) return;
        lastTry = t;
        inFlight = send(input)
          .catch(() => {})
          .finally(() => {
            inFlight = null;
          });
      } catch {
        // never the robot's business
      }
    },
    trip(outcome) {
      tally.trip(now(), String(outcome));
    },
    flush() {
      return inFlight ?? Promise.resolve();
    },
  };
}

/**
 * The sender a live robot runs with, from its settings, or none. Says one line either way. Never
 * throws: a setting it refuses leaves the heartbeat off and the robot trading.
 *
 *   KEEPER_HEARTBEAT_URL     https://memetics.finance/api/keeper-heartbeat
 *   KEEPER_HEARTBEAT_SECRET  a random secret made for this alone (openssl rand -hex 32), the same
 *                            one the site holds as KEEPER_HEARTBEAT_SECRET. Never a wallet key.
 *   KEEPER_HEARTBEAT_SEC     how often, default 60
 */
export function heartbeatFromEnv(
  env: Record<string, string | undefined>,
  o: { wallet: string; walletSecretKey?: Uint8Array | null; balance: () => Promise<Balance>; log: (line: string) => void; fetchImpl?: typeof fetch; now?: () => number },
): { sender: HeartbeatSender | null } {
  const url = env.KEEPER_HEARTBEAT_URL?.trim() ?? '';
  const secret = env.KEEPER_HEARTBEAT_SECRET?.trim() ?? '';
  const off = (why: string) => {
    o.log(`  heartbeat: OFF, ${why}`);
    return { sender: null };
  };
  if (!url && !secret) {
    o.log('  heartbeat: off (set KEEPER_HEARTBEAT_URL and KEEPER_HEARTBEAT_SECRET to tell the monitor the robot is alive)');
    return { sender: null };
  }
  if (!url || !secret) return off('KEEPER_HEARTBEAT_URL and KEEPER_HEARTBEAT_SECRET must both be set');
  const urlProblem = heartbeatUrlProblem(url);
  if (urlProblem) return off(`KEEPER_HEARTBEAT_URL refused: ${urlProblem}`);
  const secretProblem = heartbeatSecretProblem(secret, o.walletSecretKey);
  if (secretProblem) return off(`KEEPER_HEARTBEAT_SECRET refused: ${secretProblem}`);
  const rawSec = env.KEEPER_HEARTBEAT_SEC?.trim();
  const everySec = rawSec ? Number(rawSec) : HEARTBEAT_EVERY_SEC;
  if (!(everySec >= HEARTBEAT_EVERY_MIN_SEC && everySec <= HEARTBEAT_EVERY_MAX_SEC)) {
    return off(`KEEPER_HEARTBEAT_SEC must be from ${HEARTBEAT_EVERY_MIN_SEC} to ${HEARTBEAT_EVERY_MAX_SEC}`);
  }
  const u = new URL(url);
  o.log(`  heartbeat: every ${everySec} s to ${u.origin}${u.pathname}, signed with its own secret (never a wallet key)`);
  return { sender: heartbeatSender({ url, secret, wallet: o.wallet, balance: o.balance, log: o.log, fetchImpl: o.fetchImpl, now: o.now, everyMs: everySec * 1000 }) };
}
