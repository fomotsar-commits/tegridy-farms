// The price robot's alarm rules (roadmap item 13). Pure: the heartbeat route's answer in, the
// problems out. scripts/monitoring/keeperWatch.mjs fetches, decides who to tell with these, and
// tells them; .github/workflows/synthetic-monitor.yml runs it every 30 minutes.
//
// The robot (frontend/src/lib/solana/keeper/heartbeat.ts) posts a signed heartbeat once a minute
// to /api/keeper-heartbeat (frontend/api/_lib/keeperHeartbeat.js); a GET hands back the last one.
// What raises the alarm:
//
//   silent     no heartbeat for KEEPER_ALERT_SILENT_MIN minutes (default 10), or none ever
//   route      the route is not set up, did not answer, or answered nonsense: the robot cannot be
//              heard, which is never the same as "the robot is fine"
//   low-sol    plain + wrapped SOL under KEEPER_ALERT_MIN_SOL (default 0.1)
//   failing    KEEPER_ALERT_FAILURES_PER_HOUR (default 3) passes failed in the last hour
//   reverted   as many of its trips refused by the chain in the last hour
//   paused / capped / held   the stop file, the day's fee cap, another hold: nothing is sent
//   drift:<pool>  a gap open KEEPER_ALERT_BAND_MIN minutes (default 30) that the robot has not
//              closed, where at most half its passes found it priced out at real quotes. A gap
//              shows only past the pool's band (its fees and the robot's profit floor, at
//              Jupiter's listed price); one the robot priced out is the listed price lying on a
//              thin coin, which it rightly leaves (2026-11-01: BAYLA/SOL "+$0.82" lost at real quotes).
//
// When it is silent, the last heartbeat's other figures are old and raise nothing.

export const DEFAULT_LIMITS = Object.freeze({ silentMin: 10, minSol: 0.1, failuresPerHour: 3, bandMin: 30 });
export const REMIND_MS = 6 * 3600 * 1000;
export const TELEGRAM_MAX_CHARS = 4000;

const LIMIT_VARS = [
  ['silentMin', 'KEEPER_ALERT_SILENT_MIN'],
  ['minSol', 'KEEPER_ALERT_MIN_SOL'],
  ['failuresPerHour', 'KEEPER_ALERT_FAILURES_PER_HOUR'],
  ['bandMin', 'KEEPER_ALERT_BAND_MIN'],
];

/** The limits from the repository variables. A bad value keeps its default, with a note. */
export function limitsFrom(env = {}) {
  const limits = { ...DEFAULT_LIMITS };
  const notes = [];
  for (const [key, name] of LIMIT_VARS) {
    const raw = String(env[name] ?? '').trim();
    if (!raw) continue;
    const n = Number(raw);
    if (Number.isFinite(n) && n > 0) limits[key] = n;
    else notes.push(`${name} is "${raw.slice(0, 20)}", not a positive number: the default ${DEFAULT_LIMITS[key]} is used`);
  }
  return { limits, notes };
}

const sol = (n) => String(Number(n.toFixed(6)));
const finite = (n) => typeof n === 'number' && Number.isFinite(n);

function isHeartbeat(h) {
  return !!h && typeof h === 'object' && h.v === 1 && finite(h.sentAt) && !!h.hour && typeof h.hour === 'object' && Array.isArray(h.pools);
}

/**
 * The problems the route's answer shows, and the facts to say beside them.
 * `status` is the HTTP status (null when nothing answered), `body` the parsed JSON (or null).
 */
export function judge({ status, body, now, limits = DEFAULT_LIMITS }) {
  const problems = [];
  const facts = [];
  const add = (key, text) => problems.push({ key, text });

  if (status === 404 && body?.code === 'never') {
    add('silent', 'The price robot has never sent a heartbeat: KEEPER_HEARTBEAT_URL and KEEPER_HEARTBEAT_SECRET are not set on the server, or it has not been restarted since they were.');
    return { problems, facts };
  }
  if (status !== 200) {
    const why =
      status === null
        ? 'did not answer'
        : status === 503
          ? 'is not set up on the site (KEEPER_HEARTBEAT_SECRET or the Upstash store on Vercel)'
          : status === 502
            ? 'could not read its store'
            : `answered HTTP ${status}`;
    add('route', `The heartbeat route ${why}, so the robot cannot be heard. This is not a reading of the robot.`);
    return { problems, facts };
  }
  const h = body?.heartbeat;
  if (!isHeartbeat(h)) {
    add('route', 'The heartbeat route answered with something that is not a heartbeat, so the robot cannot be heard.');
    return { problems, facts };
  }

  const ageMs = now - h.sentAt;
  const hour = h.hour;
  facts.push(`last heartbeat ${Math.max(0, Math.round(ageMs / 1000))} s ago (robot up ${Math.round((h.upSec ?? 0) / 360) / 10} h)`);
  facts.push(finite(h.sol) && finite(h.wsol) ? `${sol(h.sol)} SOL plain + ${sol(h.wsol)} wrapped` : 'SOL not read in that heartbeat');
  facts.push(`last hour: ${hour.passes} passes (${hour.failedPasses} failed), ${hour.trips} trips (${hour.reverted} refused by the chain)`);
  facts.push(`${h.pools.length} gap${h.pools.length === 1 ? '' : 's'} open`);

  if (ageMs > limits.silentMin * 60_000) {
    add('silent', `No heartbeat for ${Math.floor(ageMs / 60_000)} min (the last came at ${new Date(h.sentAt).toISOString().slice(0, 16).replace('T', ' ')} UTC). The robot may have stopped, lost its network, or be unable to reach the site.`);
    return { problems, facts };
  }

  if (h.hold === 'stop-file') add('paused', 'The robot is paused by its stop file: it sends nothing until the file is removed.');
  else if (h.hold === 'daily-cap') add('capped', `The robot reached its daily fee cap (${sol(h.spentTodaySol)} of ${sol(h.maxDailySol)} SOL): it sends nothing until 00:00 UTC.`);
  else if (h.hold) add('held', 'The robot is holding its sends, for a reason this check does not know.');

  if (finite(h.sol) && finite(h.wsol) && h.sol + h.wsol < limits.minSol) {
    add('low-sol', `SOL is low: ${sol(h.sol)} plain + ${sol(h.wsol)} wrapped = ${sol(h.sol + h.wsol)} SOL, under ${limits.minSol}. Fees, tips and the float come from it: top up the robot's wallet ${h.wallet}.`);
  }
  if (hour.failedPasses >= limits.failuresPerHour) add('failing', `${hour.failedPasses} of ${hour.passes} passes failed in the last hour (the server's log says why).`);
  if (hour.reverted >= limits.failuresPerHour) add('reverted', `${hour.reverted} of ${hour.trips} trips were refused by the chain in the last hour.`);

  for (const p of h.pools) {
    if (!(finite(p.openSec) && p.openSec >= limits.bandMin * 60 && finite(p.passes) && finite(p.pricedOut) && p.pricedOut * 2 <= p.passes)) continue;
    const off = finite(p.gapPct) ? `${Math.abs(p.gapPct)}% off the market` : 'off the market';
    const side = finite(p.gapPct) && p.gapPct !== 0 ? ` (the pool's price ${p.gapPct > 0 ? 'above' : 'below'} the market's)` : '';
    add(`drift:${p.pool}`, `The ${p.coin} pool ${p.pool} (token ${p.token}) has been ${off} for ${Math.floor(p.openSec / 60)} min${side}, and the robot has not closed it: ${p.passes - p.pricedOut} of ${p.passes} passes found a trip worth making.`);
  }
  return { problems, facts };
}

/**
 * Whether to tell anyone this run: when the alarm starts, when what it says changes, every
 * REMIND_MS while it lasts, and once when it clears. `previous` is { keys, at } from the open
 * alert issue (parseState), or null.
 */
export function notifyPlan({ problems, previous, now, remindMs = REMIND_MS }) {
  const keys = [...new Set(problems.map((p) => p.key))].sort();
  const before = previous?.keys ?? [];
  if (!keys.length) return before.length ? { send: true, kind: 'recovered', keys } : { send: false, kind: 'none', keys };
  if (!before.length) return { send: true, kind: 'new', keys };
  if (keys.join('\n') !== [...before].sort().join('\n')) return { send: true, kind: 'changed', keys };
  if (finite(previous?.at) && now - previous.at >= remindMs) return { send: true, kind: 'reminder', keys };
  return { send: false, kind: 'none', keys };
}

/**
 * The alarm's state, as one line kept in the alert issue's body. `label` is the issue's label:
 * the swap alarm (swapBuild.mjs) keeps its own issue with the same rules.
 */
export function stateMarker(keys, at, label = 'keeper-alert') {
  return `<!-- ${label}-state ${JSON.stringify({ keys: [...keys].sort(), at })} -->`;
}

export function parseState(body, label = 'keeper-alert') {
  const m = typeof body === 'string' && /^[a-z-]+$/.test(label) ? body.match(new RegExp(`<!-- ${label}-state (\\{[^\\n]*?\\}) -->`)) : null;
  if (!m) return null;
  try {
    const s = JSON.parse(m[1]);
    if (!Array.isArray(s.keys) || !s.keys.every((k) => typeof k === 'string') || !finite(s.at)) return null;
    return { keys: [...s.keys].sort(), at: s.at };
  } catch {
    return null;
  }
}

/** What Telegram and the issue say. */
export function alertText({ kind, problems, facts, runUrl }) {
  if (kind === 'recovered') return [`Price robot: all clear again.`, facts.length ? `Now: ${facts.join('; ')}.` : '', runUrl ?? ''].filter(Boolean).join('\n');
  return [
    `Price robot needs attention${kind === 'reminder' ? ' (still)' : ''}:`,
    ...problems.map((p) => `- ${p.text}`),
    facts.length ? `Last heartbeat: ${facts.join('; ')}.` : '',
    runUrl ?? '',
  ]
    .filter(Boolean)
    .join('\n');
}

const TOKEN_RE = /^\d{5,}:[A-Za-z0-9_-]{30,}$/;
const CHAT_RE = /^(-?\d{1,20}|@[A-Za-z0-9_]{5,32})$/;

/**
 * One Telegram message: 'sent', 'refused', 'unsent' or 'not-configured'. The token is in the
 * URL, so nothing it could appear in (the URL, a fetch error's message) is ever printed.
 */
export async function sendTelegram({ token, chat, text, fetchImpl = fetch, log = console.log, label = 'keeper-alert' }) {
  const t = String(token ?? '').trim();
  const c = String(chat ?? '').trim();
  if (!TOKEN_RE.test(t) || !CHAT_RE.test(c)) {
    log(`::warning title=No Telegram::TELEGRAM_BOT_TOKEN / TELEGRAM_CHAT_ID are not set (or not a bot token and a chat id), so no Telegram was sent: the ${label} issue carries the alarm.`);
    return 'not-configured';
  }
  try {
    const res = await fetchImpl(`https://api.telegram.org/bot${t}/sendMessage`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ chat_id: c, text: text.slice(0, TELEGRAM_MAX_CHARS), disable_web_page_preview: true }),
      signal: AbortSignal.timeout(10_000),
    });
    await res.body?.cancel?.().catch?.(() => {});
    if (!res.ok) {
      log(`::warning title=Telegram refused::Telegram answered HTTP ${res.status}: check the bot token, the chat id, and that the bot is in the chat.`);
      return 'refused';
    }
    return 'sent';
  } catch {
    log(`::warning title=Telegram did not answer::The alert was not delivered to Telegram; the ${label} issue carries it.`);
    return 'unsent';
  }
}
