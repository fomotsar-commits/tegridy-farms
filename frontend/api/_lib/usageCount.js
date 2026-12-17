// Totals per day, nothing about anyone: `usage_counts` (migration 039) holds a day, a name, a
// key and a number. The visit total and the swap proxy's failures are counted here. A name or
// key is lowercase and at most 31 characters, so no wallet address (32 and up) can ever be
// one; the table's CHECK says the same. Never throws: a count must not change an answer.
// Before 039 is applied the call is refused (PGRST202): logged once per instance, ignored.

const NAME = /^[a-z0-9][a-z0-9:_-]{0,30}$/;
const KEY = /^[a-z0-9:_.-]{0,31}$/;

/** True for a name and key the table accepts. */
export function usageCountShapeOk(name, key) {
  return typeof name === "string" && NAME.test(name) && typeof key === "string" && KEY.test(key);
}

function timeoutSignal(ms) {
  return typeof AbortSignal !== "undefined" && typeof AbortSignal.timeout === "function" ? AbortSignal.timeout(ms) : undefined;
}

const warned = new Set();
function warnOnce(reason, detail) {
  if (warned.has(reason)) return;
  warned.add(reason);
  console.error(`[usage-count] not counted (${reason}${detail ? ` ${detail}` : ""}); PGRST202 means migration 039 has not been applied.`);
}

/**
 * Add one to today's (UTC) total for `name` and `key`.
 * @param {string} name
 * @param {string} [key]
 * @param {{ supabaseUrl?: string, serviceKey?: string, fetchImpl?: typeof fetch, timeoutMs?: number }} [opts]
 * @returns {Promise<{ ok: true } | { ok: false, reason: string }>}
 */
export async function bumpUsageCount(name, key = "", opts = {}) {
  const supabaseUrl = opts.supabaseUrl ?? (process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL);
  const serviceKey = opts.serviceKey ?? process.env.SUPABASE_SERVICE_KEY;
  const fetchImpl = opts.fetchImpl ?? fetch;
  if (!usageCountShapeOk(name, key)) return { ok: false, reason: "bad-shape" };
  if (!supabaseUrl || !serviceKey) return { ok: false, reason: "not-configured" };
  try {
    const res = await fetchImpl(`${supabaseUrl}/rest/v1/rpc/bump_usage_count`, {
      method: "POST",
      headers: {
        apikey: serviceKey,
        Authorization: `Bearer ${serviceKey}`,
        "Content-Type": "application/json",
        Prefer: "return=minimal",
      },
      body: JSON.stringify({ p_name: name, p_key: key }),
      signal: timeoutSignal(opts.timeoutMs ?? 1500),
    });
    if (res.ok) return { ok: true };
    let code = "";
    try {
      code = String((await res.json())?.code ?? "");
    } catch {
      /* no body */
    }
    warnOnce(`http-${res.status}`, code);
    return { ok: false, reason: `http-${res.status}` };
  } catch (err) {
    const reason = err?.name === "TimeoutError" || err?.name === "AbortError" ? "timeout" : "network";
    warnOnce(reason);
    return { ok: false, reason };
  }
}
