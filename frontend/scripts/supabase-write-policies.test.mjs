// No migration may leave a table writable by anybody, whoever the row belongs to.
//
// On 2026-12-16 the live `messages` table was found carrying a legacy PERMISSIVE
// "Anyone can insert" policy beside the SIWE one; PostgreSQL ORs them, so anyone with the
// site's publishable key could post in the chat as any wallet, and a phishing run did
// (036's header). That policy was never in a migration, which is why the hourly live
// check, public.audit_open_writes() (037), is the half that catches drift. This file is
// the other half: the same rule over what the migrations would build.

import { describe, it, expect } from "vitest";
import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

import { statements, parseCreatePolicy, openWritePolicies } from "./supabase-write-policies.mjs";

const FRONTEND = join(dirname(fileURLToPath(import.meta.url)), "..");
const MIGRATIONS = join(FRONTEND, "supabase", "migrations");
const tree = () =>
  readdirSync(MIGRATIONS)
    .filter((f) => f.endsWith(".sql"))
    .map((name) => ({ name, sql: readFileSync(join(MIGRATIONS, name), "utf-8") }));

const open = (...sqls) => openWritePolicies(sqls.map((sql, i) => ({ name: `${String(i).padStart(3, "0")}_t.sql`, sql })));

describe("the rule", () => {
  it("reports the policy that let anybody post as anybody (the live chat hole's exact shape)", () => {
    const found = open(
      `CREATE POLICY "Anyone can insert" ON messages FOR INSERT WITH CHECK (char_length(text) <= 280 AND char_length(author) <= 42);`,
    );
    expect(found).toEqual([{ file: "000_t.sql", table: "messages", name: "anyone can insert", command: "INSERT", roles: ["public"] }]);
  });

  it("reports open UPDATE, DELETE and ALL too, and authenticated counts as anybody", () => {
    expect(open(`CREATE POLICY u ON t FOR UPDATE USING (true);`)).toHaveLength(1);
    expect(open(`CREATE POLICY d ON public.t FOR DELETE TO anon USING (true);`)).toHaveLength(1);
    expect(open(`CREATE POLICY a ON t USING (true) WITH CHECK (true);`)).toHaveLength(1);
    expect(open(`CREATE POLICY w ON t FOR INSERT TO authenticated WITH CHECK (true);`)).toHaveLength(1);
  });

  it("reports a rule that checks only that the caller is signed in: an email sign-up has no wallet", () => {
    expect(
      open(`CREATE POLICY s ON t FOR INSERT WITH CHECK ((current_setting('request.jwt.claims', true)::json->>'role') = 'authenticated');`),
    ).toHaveLength(1);
    expect(open(`CREATE POLICY s2 ON t FOR INSERT TO authenticated WITH CHECK (auth.jwt() ->> 'role' = 'authenticated');`)).toHaveLength(1);
  });

  it("passes a write tied to the signed-in wallet", () => {
    expect(
      open(`CREATE POLICY "Verified can insert" ON public.messages FOR INSERT WITH CHECK (
        lower(author) = lower(current_setting('request.jwt.claims', true)::json->>'wallet'));`),
    ).toEqual([]);
    expect(open(`CREATE POLICY o ON t FOR UPDATE USING (owner = auth.uid());`)).toEqual([]);
  });

  it("passes the server's own key, reads, restrictive policies and outright refusals", () => {
    expect(open(`CREATE POLICY s ON t FOR ALL TO service_role USING (true) WITH CHECK (true);`)).toEqual([]);
    expect(open(`CREATE POLICY r ON t FOR SELECT USING (true);`)).toEqual([]);
    expect(open(`CREATE POLICY x ON t AS RESTRICTIVE FOR INSERT WITH CHECK (true);`)).toEqual([]);
    expect(open(`CREATE POLICY "No direct updates" ON public.messages FOR UPDATE USING (false) WITH CHECK (false);`)).toEqual([]);
  });

  it("follows drops across files in order: a later drop closes it, a later re-create reopens it", () => {
    const create = `CREATE POLICY "Anyone can insert" ON messages FOR INSERT WITH CHECK (true);`;
    const drop = `DROP POLICY IF EXISTS "Anyone can insert" ON public.messages;`;
    expect(open(create, drop)).toEqual([]);
    expect(open(drop, create)).toHaveLength(1);
  });

  it("is not fooled by a `--` or `;` inside a string, or by a function body", () => {
    const sql = `INSERT INTO schema_migrations (filename, note) VALUES ('x', 'a -- b; c');
      CREATE OR REPLACE FUNCTION f() RETURNS void LANGUAGE sql AS $$ CREATE POLICY z ON t FOR INSERT WITH CHECK (true) $$;
      CREATE POLICY open_one ON t FOR INSERT WITH CHECK (true);`;
    expect(open(sql).map((p) => p.name)).toEqual(["open_one"]);
    expect(statements(sql)).toHaveLength(3);
  });
});

describe("the migrations in this repo", () => {
  it("parse: every CREATE POLICY statement is understood", () => {
    const unparsed = tree().flatMap((f) =>
      statements(f.sql)
        .filter((s) => /^CREATE POLICY/i.test(s) && !parseCreatePolicy(s))
        .map((s) => `${f.name}: ${s.slice(0, 80)}`),
    );
    expect(unparsed).toEqual([]);
  });

  it("leave no table writable by anybody", () => {
    expect(
      openWritePolicies(tree()),
      "a migration leaves a PERMISSIVE write policy for public/anon/authenticated that never reads the caller's " +
        "wallet claim: tie it to the wallet, or give it to service_role",
    ).toEqual([]);
  });

  it("keep the chat closed: 036 drops the open policy and takes INSERT away from anon", () => {
    const sql = readFileSync(join(MIGRATIONS, "036_messages_close_open_insert.sql"), "utf-8");
    const stmts = statements(sql);
    expect(stmts).toContain(`DROP POLICY IF EXISTS "Anyone can insert" ON public.messages`);
    expect(stmts).toContain(`REVOKE INSERT ON public.messages FROM anon`);
  });

  it("give the live check to the service key only", () => {
    const stmts = statements(readFileSync(join(MIGRATIONS, "037_audit_open_writes.sql"), "utf-8"));
    expect(stmts).toContain(`REVOKE ALL ON FUNCTION public.audit_open_writes() FROM PUBLIC, anon, authenticated`);
    expect(stmts).toContain(`GRANT EXECUTE ON FUNCTION public.audit_open_writes() TO service_role`);
  });
});
