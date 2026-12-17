// Which write policies would the migrations leave open to anybody?
//
// Replays CREATE POLICY / DROP POLICY across the migration files in filename order and
// returns every surviving PERMISSIVE INSERT/UPDATE/DELETE/ALL policy for public, anon or
// authenticated whose expressions never read the caller's wallet claim (or auth.uid()). `authenticated` counts as anybody: anyone can sign in with a wallet.
//
// It is the repo half of the rule public.audit_open_writes() (037) applies to the live
// catalogue. The live half is the one that matters for drift (the chat hole closed by 036
// was never in a migration); this half stops a new migration from writing one in.
// Stricter than the live check on one point: it cannot see grants, so it reports an open
// policy even on a table no client role can write today.

const WRITE_COMMANDS = new Set(["INSERT", "UPDATE", "DELETE", "ALL"]);
const CLIENT_ROLES = new Set(["public", "anon", "authenticated"]);
// Tied to the caller = reads the token's WALLET claim (or Supabase's own per-user id). A rule that
// reads only the token's role passes anyone who signs up: Supabase email sign-up mints an
// `authenticated` token with no wallet in it.
const READS_CALLER = /(request\.jwt\.claims|auth\.jwt\(\))[\s\S]*'wallet'|auth\.uid\(\)/i;

/**
 * The statements of one SQL file, without comments or dollar-quoted bodies (function and
 * DO bodies are never policies). A scanner, not a regex, so a `--` or `;` inside a string
 * literal (a ledger note) cannot swallow the statement after it.
 */
export function statements(sql) {
  const out = [];
  let cur = "";
  let i = 0;
  while (i < sql.length) {
    const c = sql[i];
    const two = sql.slice(i, i + 2);
    if (two === "--") {
      const end = sql.indexOf("\n", i);
      i = end < 0 ? sql.length : end;
      cur += " ";
    } else if (two === "/*") {
      const end = sql.indexOf("*/", i + 2);
      i = end < 0 ? sql.length : end + 2;
      cur += " ";
    } else if (c === "'" || c === '"') {
      let j = i + 1;
      while (j < sql.length && !(sql[j] === c && sql[j + 1] !== c)) j += sql[j] === c ? 2 : 1;
      cur += sql.slice(i, j + 1);
      i = j + 1;
    } else if (c === "$" && /^\$[A-Za-z_]*\$/.test(sql.slice(i))) {
      const tag = sql.slice(i).match(/^\$[A-Za-z_]*\$/)[0];
      const end = sql.indexOf(tag, i + tag.length);
      i = end < 0 ? sql.length : end + tag.length;
      cur += "''";
    } else if (c === ";") {
      out.push(cur);
      cur = "";
      i += 1;
    } else {
      cur += c;
      i += 1;
    }
  }
  out.push(cur);
  return out.map((s) => s.replace(/\s+/g, " ").trim()).filter(Boolean);
}

const tableName = (t) => t.replace(/"/g, "").replace(/^public\./i, "").toLowerCase();
const policyName = (quoted, bare) => (quoted ?? bare).toLowerCase();

/** One CREATE POLICY statement, or null. */
export function parseCreatePolicy(stmt) {
  const m = stmt.match(/^CREATE POLICY (?:"([^"]+)"|(\w+)) ON ((?:"?\w+"?\.)?"?\w+"?)(.*)$/i);
  if (!m) return null;
  const rest = m[4];
  const permissive = !/\bAS RESTRICTIVE\b/i.test(rest);
  const command = (rest.match(/\bFOR (ALL|SELECT|INSERT|UPDATE|DELETE)\b/i)?.[1] ?? "ALL").toUpperCase();
  const to = rest.match(/\bTO (.+?)(?= USING\b| WITH CHECK\b|$)/i)?.[1];
  const roles = to ? to.split(",").map((r) => r.replace(/"/g, "").trim().toLowerCase()) : ["public"];
  const at = rest.search(/\b(USING|WITH CHECK)\b/i);
  const expression = at >= 0 ? rest.slice(at) : "";
  return { name: policyName(m[1], m[2]), table: tableName(m[3]), permissive, command, roles, expression };
}

/** One DROP POLICY statement as { name, table }, or null. */
export function parseDropPolicy(stmt) {
  const m = stmt.match(/^DROP POLICY (?:IF EXISTS )?(?:"([^"]+)"|(\w+)) ON ((?:"?\w+"?\.)?"?\w+"?)/i);
  return m ? { name: policyName(m[1], m[2]), table: tableName(m[3]) } : null;
}

/** True when every expression the policy has is a refusal: USING (false), WITH CHECK (false). */
const onlyRefuses = (expression) =>
  /^(USING \(\s*false\s*\))?\s*(WITH CHECK \(\s*false\s*\))?$/i.test(expression.trim()) && expression.trim() !== "";

/** Is this policy a write that anybody may make, whoever the row belongs to? */
export function isOpenWrite(p) {
  return (
    p.permissive &&
    WRITE_COMMANDS.has(p.command) &&
    p.roles.some((r) => CLIENT_ROLES.has(r)) &&
    !READS_CALLER.test(p.expression) &&
    !onlyRefuses(p.expression)
  );
}

/**
 * files: [{ name, sql }] in any order. Returns the open write policies the migrations
 * leave standing, as { file, table, name, command, roles }.
 */
export function openWritePolicies(files) {
  const live = new Map(); // `${table}\u0000${name}` -> { file, policy }
  for (const f of [...files].sort((a, b) => a.name.localeCompare(b.name))) {
    for (const stmt of statements(f.sql)) {
      const dropped = parseDropPolicy(stmt);
      if (dropped) {
        live.delete(`${dropped.table}\u0000${dropped.name}`);
        continue;
      }
      const created = parseCreatePolicy(stmt);
      if (created) live.set(`${created.table}\u0000${created.name}`, { file: f.name, policy: created });
    }
  }
  return [...live.values()]
    .filter(({ policy }) => isOpenWrite(policy))
    .map(({ file, policy }) => ({ file, table: policy.table, name: policy.name, command: policy.command, roles: policy.roles }));
}
