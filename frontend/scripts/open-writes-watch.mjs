#!/usr/bin/env node
// Open writes watch: can anybody write one of our tables without being the wallet the row
// belongs to? Run every hour by .github/workflows/open-writes-watch.yml.
//
// It asks the database itself, public.audit_open_writes() (migration 037), because the
// hole it exists for was never in the repo: the live `messages` table carried a legacy
// "Anyone can insert" policy until 2026-12-16, and a phishing run used it to post in the
// Jungle Bay chat as hundreds of made-up wallets (migration 036's header). The function
// only reads the catalogue; this script only reads the function.
//
// RED MEANS LOOK NOW: a table anybody can write, or a watch that cannot see (missing or
// refused key, 037 not applied, no answer). GitHub mails the owner on a red run. Green
// means the database answered and named nothing.
//
// Needs SUPABASE_URL and SUPABASE_SERVICE_KEY (the secrets supabase-backup.yml already
// holds). Imports nothing from node_modules, so no third-party code runs beside the key.

import { pathToFileURL } from "node:url";
import { supabaseAuthHeaders } from "./supabase-restore.mjs";

/**
 * What one answer from /rpc/audit_open_writes means.
 * Returns { level: "ok" | "open" | "blind", lines: string[] }.
 */
export function judge(status, bodyText) {
  let body = null;
  try {
    body = JSON.parse(bodyText);
  } catch {
    /* not JSON: judged below */
  }
  if (status === 200 && Array.isArray(body)) {
    if (body.length === 0) return { level: "ok", lines: ["No table is open to writes by anybody."] };
    return {
      level: "open",
      lines: body.map((r) => `${r?.table_name ?? "?"}: ${r?.problem ?? JSON.stringify(r)}`),
    };
  }
  const code = body && typeof body === "object" ? body.code : undefined;
  if (code === "PGRST202" || status === 404) {
    return { level: "blind", lines: ["audit_open_writes() is not there: apply frontend/supabase/migrations/037_audit_open_writes.sql."] };
  }
  if (status === 401 || status === 403) {
    return { level: "blind", lines: [`HTTP ${status}: the SUPABASE_SERVICE_KEY secret is wrong or rotated, or 037's grant to service_role is missing.`] };
  }
  return { level: "blind", lines: [`Unexpected answer, HTTP ${status}: ${String(bodyText).slice(0, 200)}`] };
}

export async function run(env = process.env, fetchImpl = fetch) {
  const url = (env.SUPABASE_URL || "").replace(/\/+$/, "");
  const key = env.SUPABASE_SERVICE_KEY || "";
  const missing = [!url && "SUPABASE_URL", !key && "SUPABASE_SERVICE_KEY"].filter(Boolean);
  if (missing.length) return { level: "blind", lines: [`Missing repo secrets: ${missing.join(" ")}.`] };
  let res;
  try {
    res = await fetchImpl(`${url}/rest/v1/rpc/audit_open_writes`, {
      method: "POST",
      headers: { ...supabaseAuthHeaders(key), "Content-Type": "application/json" },
      body: "{}",
      signal: AbortSignal.timeout(20_000),
    });
  } catch (e) {
    return { level: "blind", lines: [`No answer from Supabase: ${e?.message ?? e}`] };
  }
  return judge(res.status, await res.text());
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const result = await run();
  for (const line of result.lines) {
    if (result.level === "open") console.log(`::error title=A table anybody can write::${line}`);
    else if (result.level === "blind") console.log(`::error title=Open writes watch cannot see::${line}`);
    else console.log(line);
  }
  process.exit(result.level === "ok" ? 0 : 1);
}
