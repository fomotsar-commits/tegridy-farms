// The day's totals (_lib/usageCount.js, migration 039): a name and a key that can never hold
// an address, one bare call with the service key, and never a throw, whatever the database
// says. The shape is pinned against the migration's CHECK, so the two cannot drift apart.
import { describe, it, expect, afterEach, vi } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { bumpUsageCount, usageCountShapeOk } from "../_lib/usageCount.js";

const FRONTEND = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const read = (...p) => readFileSync(join(FRONTEND, ...p), "utf8");
/** Every role a GRANT in this SQL names, comment lines skipped. */
const grantees = (sql) =>
  [...sql.split("\n").filter((l) => !l.trim().startsWith("--")).join("\n").matchAll(/\bGRANT\b[^;]*?\bTO\b([^;]*);/gi)].map((m) => m[1]).join(",");
const CONF = { supabaseUrl: "https://example.supabase.co", serviceKey: "service-key" };
const SOLANA_WALLET = "8SxYtKrtPZoEwtgpkXmn7TrS7VGa1qSiGPHnYjfFWQuv";
const EVM_WALLET = `0x${"ab".repeat(20)}`;

afterEach(() => vi.restoreAllMocks());

describe("what a total may be named", () => {
  it("the names and keys the venue counts", () => {
    for (const [name, key] of [["visit", ""], ["proxy-fail", "jupiter:build:http-5xx"], ["proxy-build", "jupiter:build:no-fee"], ["proxy-fail", "openocean:quote:no-route"]]) {
      expect(usageCountShapeOk(name, key), `${name} ${key}`).toBe(true);
    }
  });

  it("never an address, whole or lowercased, as a name or a key", () => {
    for (const v of [SOLANA_WALLET, SOLANA_WALLET.toLowerCase(), EVM_WALLET, `jupiter:${EVM_WALLET}`]) {
      expect(usageCountShapeOk("visit", v), v).toBe(false);
      expect(usageCountShapeOk(v, ""), v).toBe(false);
    }
    expect(usageCountShapeOk("Visit", "")).toBe(false);
    expect(usageCountShapeOk("visit", undefined)).toBe(false);
  });

  it("is the same shape the table's CHECK holds (migration 039)", () => {
    const sql = read("supabase", "migrations", "039_usage_counts.sql");
    const src = read("api", "_lib", "usageCount.js");
    const checkName = sql.match(/name ~ '([^']+)'/)[1];
    const checkKey = sql.match(/key ~ '([^']+)'/)[1];
    expect(src).toContain(`const NAME = /${checkName}/;`);
    expect(src).toContain(`const KEY = /${checkKey}/;`);
    expect(sql).toMatch(/REVOKE ALL ON usage_counts FROM anon, authenticated;/);
    expect(sql).toMatch(/REVOKE ALL ON FUNCTION public\.bump_usage_count\(text, text\) FROM PUBLIC, anon, authenticated;/);
    expect(grantees(sql)).toMatch(/service_role/);
    expect(grantees(sql)).not.toMatch(/\b(anon|authenticated|public)\b/i);
  });
});

describe("adding one", () => {
  it("one POST to the function, with the service key and nothing but the name and key", async () => {
    const send = vi.fn(async () => new Response(null, { status: 204 }));
    expect(await bumpUsageCount("proxy-fail", "jupiter:quote:timeout", { ...CONF, fetchImpl: send })).toEqual({ ok: true });
    expect(send).toHaveBeenCalledTimes(1);
    const [url, init] = send.mock.calls[0];
    expect(url).toBe("https://example.supabase.co/rest/v1/rpc/bump_usage_count");
    expect(init.method).toBe("POST");
    expect(init.headers).toMatchObject({ apikey: "service-key", Authorization: "Bearer service-key" });
    expect(JSON.parse(init.body)).toEqual({ p_name: "proxy-fail", p_key: "jupiter:quote:timeout" });
    expect(init.signal).toBeDefined();
  });

  it("a name or key out of shape is never sent", async () => {
    const send = vi.fn();
    expect(await bumpUsageCount("visit", SOLANA_WALLET, { ...CONF, fetchImpl: send })).toEqual({ ok: false, reason: "bad-shape" });
    expect(send).not.toHaveBeenCalled();
  });

  it("not configured: nothing sent", async () => {
    const send = vi.fn();
    expect(await bumpUsageCount("visit", "", { supabaseUrl: "", serviceKey: "", fetchImpl: send })).toEqual({ ok: false, reason: "not-configured" });
    expect(send).not.toHaveBeenCalled();
  });

  it("refused (039 not applied), timed out or offline: an answer, never a throw, logged once each", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const refused = vi.fn(async () => new Response(JSON.stringify({ code: "PGRST202" }), { status: 404 }));
    expect(await bumpUsageCount("visit", "", { ...CONF, fetchImpl: refused })).toEqual({ ok: false, reason: "http-404" });
    expect(await bumpUsageCount("visit", "", { ...CONF, fetchImpl: refused })).toEqual({ ok: false, reason: "http-404" });
    const slow = vi.fn(async () => { throw Object.assign(new Error("t"), { name: "TimeoutError" }); });
    expect(await bumpUsageCount("visit", "", { ...CONF, fetchImpl: slow })).toEqual({ ok: false, reason: "timeout" });
    const off = vi.fn(async () => { throw new TypeError("fetch failed"); });
    expect(await bumpUsageCount("visit", "", { ...CONF, fetchImpl: off })).toEqual({ ok: false, reason: "network" });
    const lines = log.mock.calls.map((c) => String(c[0]));
    expect(lines.filter((l) => l.includes("http-404"))).toHaveLength(1);
    expect(lines.some((l) => l.includes("PGRST202"))).toBe(true);
    expect(lines.join("\n")).not.toContain("service-key");
  });
});

describe("migration 038: one row per event id, the server's time", () => {
  const sql = read("supabase", "migrations", "038_analytics_events_event_id.sql");

  it("a plain unique index on client_event_id, so the endpoint's on_conflict can name it", () => {
    const idx = sql.match(/CREATE UNIQUE INDEX IF NOT EXISTS analytics_events_client_event_id_key\s+ON analytics_events\(client_event_id\);/);
    expect(idx).not.toBeNull();
  });

  it("moves earlier rows once, and deletes nothing", () => {
    expect(sql).toMatch(/SET client_occurred_at = occurred_at,\s+occurred_at = received_at\s+WHERE client_occurred_at IS NULL;/);
    expect(sql).not.toMatch(/^\s*DELETE\b/im);
    expect(grantees(sql)).not.toMatch(/\b(anon|authenticated|public)\b/i);
  });
});
