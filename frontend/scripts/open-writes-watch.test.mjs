// open-writes-watch.mjs: what .github/workflows/open-writes-watch.yml runs every hour.
// The rule that matters: only an answer that names nothing is green. A table named is red,
// and a watch that cannot see is red too, never "probably fine".

import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

import { judge, run } from "./open-writes-watch.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));

describe("judge", () => {
  it("is green only on an empty list", () => {
    expect(judge(200, "[]").level).toBe("ok");
  });

  it("names every open table, in the database's words", () => {
    const r = judge(
      200,
      JSON.stringify([
        { table_name: "messages", problem: `policy 'Anyone can insert' (INSERT, roles {public}) is not tied to the signed-in wallet` },
        { table_name: "votes", problem: "row-level security is OFF and anon can INSERT" },
      ]),
    );
    expect(r.level).toBe("open");
    expect(r.lines).toEqual([
      `messages: policy 'Anyone can insert' (INSERT, roles {public}) is not tied to the signed-in wallet`,
      "votes: row-level security is OFF and anon can INSERT",
    ]);
  });

  it("is red, not green, when it cannot see: 037 missing, key refused, server error, junk", () => {
    expect(judge(404, JSON.stringify({ code: "PGRST202" }))).toMatchObject({ level: "blind" });
    expect(judge(404, JSON.stringify({ code: "PGRST202" })).lines[0]).toContain("037_audit_open_writes.sql");
    expect(judge(401, "{}").level).toBe("blind");
    expect(judge(403, "{}").level).toBe("blind");
    expect(judge(500, "boom").level).toBe("blind");
    expect(judge(200, "not json").level).toBe("blind");
    expect(judge(200, JSON.stringify({ table_name: "x" })).level).toBe("blind");
  });
});

describe("run", () => {
  it("refuses to call anything without both secrets", async () => {
    let called = false;
    const r = await run({ SUPABASE_URL: "https://x.supabase.co" }, async () => {
      called = true;
      return new Response("[]");
    });
    expect(called).toBe(false);
    expect(r).toMatchObject({ level: "blind" });
    expect(r.lines[0]).toContain("SUPABASE_SERVICE_KEY");
  });

  it("asks /rpc/audit_open_writes with the service key and nothing else", async () => {
    const seen = [];
    const r = await run({ SUPABASE_URL: "https://x.supabase.co/", SUPABASE_SERVICE_KEY: "sb_secret_test" }, async (u, init) => {
      seen.push({ u, init });
      return new Response("[]", { status: 200 });
    });
    expect(r.level).toBe("ok");
    expect(seen).toHaveLength(1);
    expect(seen[0].u).toBe("https://x.supabase.co/rest/v1/rpc/audit_open_writes");
    expect(seen[0].init.method).toBe("POST");
    expect(seen[0].init.headers.apikey).toBe("sb_secret_test");
  });

  it("is red when the network fails", async () => {
    const r = await run({ SUPABASE_URL: "https://x", SUPABASE_SERVICE_KEY: "k" }, async () => {
      throw new Error("ECONNRESET");
    });
    expect(r.level).toBe("blind");
  });
});

describe("open-writes-watch.yml", () => {
  const wf = readFileSync(join(HERE, "..", "..", ".github", "workflows", "open-writes-watch.yml"), "utf8");

  it("runs this script every hour, with the two secrets and no install", () => {
    expect(wf).toMatch(/cron: "\d+ \* \* \* \*"/);
    expect(wf).toContain("run: node frontend/scripts/open-writes-watch.mjs");
    expect(wf).toContain("SUPABASE_SERVICE_KEY: ${{ secrets.SUPABASE_SERVICE_KEY }}");
    expect(wf).not.toMatch(/run:.*npm (ci|install)/);
  });
});
