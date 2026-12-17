// @vitest-environment node
// The price robot's heartbeat route (api/keeper-heartbeat.js): a forged or stale report is refused,
// a replayed one too, the secret it checks with is never shaped like a wallet key, and what the
// robot's own sender (src/lib/solana/keeper/heartbeat.ts) sends is what this route accepts.
import { describe, it, expect, beforeEach } from "vitest";
import { createHash, createHmac } from "node:crypto";
import {
  HEARTBEAT_KEY,
  HEARTBEAT_MAX_BYTES,
  HEARTBEAT_SKEW_MS,
  createKeeperHeartbeatHandler,
  readHeartbeat,
  secretProblem,
  verifyHeartbeat,
} from "../_lib/keeperHeartbeat.js";
import { heartbeatSender } from "../../src/lib/solana/keeper/heartbeat";

// A made-up heartbeat key, 64 hex characters like a real one. It is worked out here, not
// written out, so the secret scanner has no key-shaped text to read in this file.
const SECRET = createHash("sha256").update("made-up heartbeat test key").digest("hex");
const WALLET = "9WAugU3g3YECwuEuoPy3NEH5Co475fHATGdjr2dy2Fcz";
const POOL = "ErvzV1NMZmcfAqZtGH4AQhYAjn77nJEworKK1mYPz5w4";
const TOKEN = "7hmVkPXmVagxoptAEpx4jBzZVHwGLdFj6c1y42qxpump";
const T0 = Date.UTC(2026, 11, 7, 20, 0, 0);

const beat = (over = {}) => ({
  v: 1,
  sentAt: T0,
  seq: 3,
  upSec: 600,
  wallet: WALLET,
  hold: null,
  sol: 0.021,
  wsol: 0.95,
  spentTodaySol: 0.004,
  maxDailySol: 0.05,
  lastPass: { agoSec: 4, ok: true },
  hour: { passes: 60, failedPasses: 0, trips: 3, reverted: 0 },
  pools: [{ pool: POOL, token: TOKEN, coin: "SOL", gapPct: 3.4, openSec: 1200, passes: 20, pricedOut: 2 }],
  ...over,
});

/** A Redis stand-in with the two calls the route makes. `@upstash/redis` hands back parsed JSON. */
function memoryStore() {
  const m = new Map();
  return {
    m,
    async get(k) {
      return m.has(k) ? JSON.parse(m.get(k)) : null;
    },
    async set(k, v, opts) {
      m.set(k, typeof v === "string" ? v : JSON.stringify(v));
      this.lastOpts = opts;
      return "OK";
    },
  };
}

function mockRes() {
  return {
    statusCode: 0,
    headers: {},
    body: undefined,
    setHeader(k, v) {
      this.headers[k.toLowerCase()] = v;
    },
    status(c) {
      this.statusCode = c;
      return this;
    },
    json(b) {
      this.body = b;
      return this;
    },
    end() {
      return this;
    },
  };
}

const sign = (secret, ts, raw) => createHmac("sha256", secret).update(`${ts}.${raw}`, "utf8").digest("hex");

function post(body, { secret = SECRET, ts = String(body.sentAt ?? T0), raw = JSON.stringify(body), type = "text/plain;charset=utf-8", sig } = {}) {
  return {
    method: "POST",
    headers: { "content-type": type, "x-keeper-timestamp": ts, "x-keeper-signature": sig ?? sign(secret, ts, raw) },
    body: raw,
  };
}

let store;
let now;
const handler = (over = {}) =>
  createKeeperHeartbeatHandler({ store, env: { KEEPER_HEARTBEAT_SECRET: SECRET }, now: () => now, ...over });
async function call(req, h = handler()) {
  const res = mockRes();
  await h(req, res);
  return res;
}

beforeEach(() => {
  store = memoryStore();
  now = T0 + 2_000;
});

describe("POST /api/keeper-heartbeat", () => {
  it("keeps a signed, fresh heartbeat, and GET hands it back with when it came", async () => {
    const res = await call(post(beat()));
    expect(res.statusCode).toBe(200);
    expect(res.body).toEqual({ ok: true });
    expect(res.headers["cache-control"]).toBe("no-store");
    expect(store.lastOpts?.ex).toBeGreaterThan(0);
    const got = await call({ method: "GET", headers: {} });
    expect(got.statusCode).toBe(200);
    expect(got.body).toEqual({ ok: true, receivedAt: T0 + 2_000, heartbeat: beat() });
    expect(got.headers["cache-control"]).toMatch(/s-maxage=\d+/);
  });

  it("refuses a heartbeat signed with another secret, and keeps nothing", async () => {
    const res = await call(post(beat(), { secret: `${SECRET}ff` }));
    expect([res.statusCode, res.body.code]).toEqual([401, "forged"]);
    expect(store.m.size).toBe(0);
  });

  it("refuses a body changed after signing (a false 'all well', say)", async () => {
    const signed = JSON.stringify(beat({ sol: 0.001 }));
    const req = post(beat(), { sig: sign(SECRET, String(T0), signed) });
    const res = await call(req);
    expect([res.statusCode, res.body.code]).toEqual([401, "forged"]);
    expect(store.m.size).toBe(0);
  });

  it("refuses a missing or malformed signature without comparing it", async () => {
    for (const sig of ["", "zz", "ab".repeat(31)]) {
      const res = await call(post(beat(), { sig }));
      expect([res.statusCode, res.body.code], sig).toEqual([401, "forged"]);
    }
  });

  it(`refuses a stale heartbeat, or one from the future, past ${HEARTBEAT_SKEW_MS / 1000} s either way`, async () => {
    now = T0 + HEARTBEAT_SKEW_MS + 1;
    expect((await call(post(beat()))).body.code).toBe("stale");
    now = T0 - HEARTBEAT_SKEW_MS - 1;
    expect((await call(post(beat()))).body.code).toBe("stale");
    now = T0 + HEARTBEAT_SKEW_MS;
    expect((await call(post(beat()))).statusCode).toBe(200);
  });

  it("refuses the same heartbeat twice, and one older than the last kept", async () => {
    const req = post(beat());
    expect((await call(req)).statusCode).toBe(200);
    const again = await call(req);
    expect([again.statusCode, again.body.code]).toEqual([409, "replayed"]);
    const older = await call(post(beat({ sentAt: T0 - 1_000, seq: 2 })));
    expect([older.statusCode, older.body.code]).toEqual([409, "replayed"]);
    const newer = await call(post(beat({ sentAt: T0 + 1_000, seq: 4 })));
    expect(newer.statusCode).toBe(200);
  });

  it("refuses a body whose own time is not the signed time", async () => {
    const res = await call(post(beat({ sentAt: T0 + 60_000 }), { ts: String(T0) }));
    expect([res.statusCode, res.body.code]).toEqual([400, "malformed"]);
  });

  it("takes text only, exactly as signed: a JSON content type is parsed by the platform and refused", async () => {
    const res = await call({ ...post(beat()), headers: { ...post(beat()).headers, "content-type": "application/json" }, body: beat() });
    expect(res.statusCode).toBe(415);
    // No content type: the platform hands over no body at all.
    expect((await call({ ...post(beat()), headers: { ...post(beat()).headers, "content-type": undefined }, body: undefined })).statusCode).toBe(415);
    // The same bytes as an octet stream (a Buffer) are taken.
    const bytes = post(beat());
    const res2 = await call({ ...bytes, headers: { ...bytes.headers, "content-type": "application/octet-stream" }, body: Buffer.from(bytes.body, "utf8") });
    expect(res2.statusCode).toBe(200);
  });

  it(`refuses a body over ${HEARTBEAT_MAX_BYTES} bytes before reading it`, async () => {
    const raw = " ".repeat(HEARTBEAT_MAX_BYTES + 1);
    const res = await call(post(beat(), { raw }));
    expect(res.statusCode).toBe(413);
  });

  it("refuses a signed body that is not a heartbeat, and keeps only the fields it knows", async () => {
    for (const bad of [beat({ v: 2 }), beat({ sol: "lots" }), beat({ wallet: "not-an-address" }), beat({ hold: "asleep" }), beat({ pools: Array.from({ length: 41 }, () => beat().pools[0]) }), beat({ lastPass: { agoSec: -1, ok: true } })]) {
      const res = await call(post(bad));
      expect([res.statusCode, res.body.code], JSON.stringify(bad).slice(0, 80)).toEqual([400, "malformed"]);
    }
    const res = await call(post({ ...beat(), note: "<script>", pools: [{ ...beat().pools[0], name: "x" }] }));
    expect(res.statusCode).toBe(200);
    const kept = JSON.parse(store.m.get(HEARTBEAT_KEY));
    expect(kept.heartbeat).toEqual(beat());
  });

  it("is off, and says so, while the site holds no secret, or one shaped like a wallet key", async () => {
    for (const secret of [undefined, "", "short", WALLET, JSON.stringify(Array.from({ length: 64 }, (_, i) => i)), "4".repeat(88)]) {
      const res = await call(post(beat()), handler({ env: { KEEPER_HEARTBEAT_SECRET: secret } }));
      expect([res.statusCode, res.body.code], String(secret)).toEqual([503, "not-configured"]);
    }
    expect(store.m.size).toBe(0);
  });

  it("is off with no store, and a store that fails is not a refusal", async () => {
    expect((await call(post(beat()), handler({ store: null }))).statusCode).toBe(503);
    const broken = { get: async () => { throw new Error("upstash down"); }, set: async () => { throw new Error("upstash down"); } };
    const res = await call(post(beat()), handler({ store: broken }));
    expect([res.statusCode, res.body.code]).toEqual([502, "store"]);
  });

  it("answers nothing but GET, HEAD and POST", async () => {
    expect((await call({ method: "PUT", headers: {} })).statusCode).toBe(405);
    expect((await call({ method: "DELETE", headers: {} })).statusCode).toBe(405);
  });
});

describe("GET /api/keeper-heartbeat", () => {
  it("says 'never' when the robot has sent none, not an empty heartbeat", async () => {
    const res = await call({ method: "GET", headers: {} });
    expect([res.statusCode, res.body]).toEqual([404, { ok: false, code: "never" }]);
  });

  it("says the store could not be read, never 'never', when it fails", async () => {
    const res = await call({ method: "GET", headers: {} }, handler({ store: { get: async () => { throw new Error("x"); } } }));
    expect([res.statusCode, res.body.code]).toEqual([502, "store"]);
  });

  it("needs no secret to read (the monitor holds none), and never shows it", async () => {
    await call(post(beat()));
    const res = await call({ method: "GET", headers: {} }, handler({ env: {} }));
    expect(res.statusCode).toBe(200);
    expect(JSON.stringify(res.body)).not.toContain(SECRET);
  });
});

describe("the route's rules", () => {
  it("verifyHeartbeat: ok, stale or forged", () => {
    const raw = JSON.stringify(beat());
    const ts = String(T0);
    expect(verifyHeartbeat({ secret: SECRET, timestamp: ts, signature: sign(SECRET, ts, raw), rawBody: raw, now: T0 })).toBe("ok");
    expect(verifyHeartbeat({ secret: SECRET, timestamp: ts, signature: sign(SECRET, ts, raw), rawBody: raw, now: T0 + 10 * 60_000 })).toBe("stale");
    expect(verifyHeartbeat({ secret: SECRET, timestamp: "soon", signature: sign(SECRET, "soon", raw), rawBody: raw, now: T0 })).toBe("stale");
    expect(verifyHeartbeat({ secret: SECRET, timestamp: ts, signature: sign("other-secret-other-secret-other-secret", ts, raw), rawBody: raw, now: T0 })).toBe("forged");
  });

  it("secretProblem: the same shapes the robot refuses", () => {
    expect(secretProblem(SECRET)).toBeNull();
    expect(secretProblem("x".repeat(31))).not.toBeNull();
    expect(secretProblem(WALLET)).not.toBeNull();
    expect(secretProblem("[1,2,3]".padEnd(40, " "))).not.toBeNull();
  });

  it("readHeartbeat drops what it does not know", () => {
    const r = readHeartbeat({ ...beat(), extra: 1 });
    expect(r).toEqual({ ok: true, value: beat() });
  });
});

describe("the robot's sender and this route agree", () => {
  it("what heartbeatSender posts, this route keeps, and a GET returns it", async () => {
    const h = handler();
    const toRoute = async (url, init) => {
      const headers = Object.fromEntries(new Headers(init.headers).entries());
      const res = mockRes();
      await h({ method: init.method, headers, body: init.body }, res);
      return new Response(JSON.stringify(res.body), { status: res.statusCode });
    };
    const lines = [];
    const sender = heartbeatSender({
      url: "https://memetics.finance/api/keeper-heartbeat",
      secret: SECRET,
      wallet: WALLET,
      balance: async () => ({ sol: 0.02, wsol: 0.9 }),
      fetchImpl: toRoute,
      now: () => now,
      log: (l) => lines.push(l),
    });
    sender.beat({ held: null, pass: { at: new Date(now - 3_000).toISOString() }, spentTodaySol: 0.001, maxDailySol: 0.05, openGaps: new Map() });
    await sender.flush();
    expect(lines).toEqual(["Heartbeat delivered to memetics.finance"]);
    const got = await call({ method: "GET", headers: {} }, h);
    expect(got.body.heartbeat).toMatchObject({ v: 1, wallet: WALLET, sol: 0.02, wsol: 0.9, seq: 1, sentAt: now });
  });
});
