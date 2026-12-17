// A retrying relay between anvil and its fork upstream: `anvil --fork-url` points here.
// anvil never retries a 408 and retries a 429 only ~5 times, ~1s apart; either one, unridden,
// fails a cheatcode, kills genesis or panics a block (NOTES.md, 2026-09-11 and 2026-12-03).
// Everything crossing is a read, so asking again is safe. 401/403/404/410, 503 (anvil's own
// retry), a refused connection and an unknown host pass through on the first answer: a dead
// upstream still fails at once, in its own words.
import { createServer } from 'node:http';
import { setTimeout as delay } from 'node:timers/promises';

// 408/502/504: no answer in time. 429: a rate limit, which on CI's shared runner IPs can
// outlast anvil's own retries by tens of seconds.
const RETRY_STATUSES = new Set([408, 429, 502, 504]);
const RETRY_SOCKET_CODES = new Set(['ECONNRESET', 'EPIPE', 'UND_ERR_SOCKET']);
// Connection- and framing-scoped headers. They describe ONE hop and must not be copied onto
// the next. accept-encoding goes too, so fetch negotiates (and decodes) its own.
const HOP_BY_HOP = new Set([
  'host', 'connection', 'keep-alive', 'proxy-connection', 'content-length',
  'transfer-encoding', 'te', 'trailer', 'upgrade', 'expect', 'accept-encoding',
]);
// Response headers NOT passed back: framing and encoding belong to this hop (fetch decoded
// the body), and a cookie has no place in a JSON-RPC answer. The rest go back, because anvil
// prints its "HTTP diagnostics" (cf-ray, server) from them: the ids the provider asks for.
const SKIP_RESPONSE_HEADERS = new Set([
  'content-encoding', 'content-length', 'transfer-encoding', 'connection', 'keep-alive', 'set-cookie',
]);

/** Inside anvil's default `--timeout` (45_000 ms), so anvil hears the upstream, not its own clock. */
export const DEADLINE_MS = 40_000;
const BACKOFF_MS = [250, 500, 1_000, 2_000, 4_000, 8_000];

const rpcError = (message) =>
  Buffer.from(JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32603, message } }));

/** `Retry-After` in ms (delay-seconds or an HTTP-date), or 0 when absent or unreadable. */
function retryAfterMs(value) {
  if (!value) return 0;
  const seconds = Number(value);
  if (Number.isFinite(seconds)) return Math.max(0, seconds * 1_000);
  const at = Date.parse(value);
  return Number.isNaN(at) ? 0 : Math.max(0, at - Date.now());
}

/**
 * Start the relay. Returns `{ url, stats, report, close }`: point `anvil --fork-url` at
 * `url`, which is unique to this relay. A non-HTTP upstream (ws://, ipc) is refused: it could
 * not be retried, and the runner proves its anvil by this per-run address.
 */
export async function startForkRelay({ upstream, deadlineMs = DEADLINE_MS, backoffMs = BACKOFF_MS }) {
  if (!/^https?:\/\//i.test(upstream)) {
    throw new Error('fork relay: the fork upstream must be http(s); use the https form of the provider URL');
  }
  const stats = { requests: 0, retried: 0, recovered: 0, exhausted: 0, retrying: 0, answers: {} };
  const host = new URL(upstream).host; // never the path or query: that is where keys live

  async function attempt(body, headers, deadline, gone) {
    try {
      const res = await fetch(upstream, {
        method: 'POST',
        headers,
        body,
        signal: AbortSignal.any([AbortSignal.timeout(Math.max(1, deadline - Date.now())), gone]),
      });
      const buf = Buffer.from(await res.arrayBuffer());
      const answerHeaders = {};
      for (const [name, value] of res.headers) if (!SKIP_RESPONSE_HEADERS.has(name)) answerHeaders[name] = value;
      answerHeaders['content-type'] ??= 'application/json';
      return {
        status: res.status,
        headers: answerHeaders,
        body: buf,
        retry: RETRY_STATUSES.has(res.status),
        why: `HTTP ${res.status}`,
      };
    } catch (err) {
      if (err?.name === 'TimeoutError') {
        return {
          status: 504,
          headers: { 'content-type': 'application/json' },
          body: rpcError(`fork relay: ${host} did not answer within ${deadlineMs / 1000}s`),
          retry: false,
          why: 'deadline',
        };
      }
      const code = err?.cause?.code ?? err?.code ?? 'fetch failed';
      return {
        status: 502,
        headers: { 'content-type': 'application/json' },
        body: rpcError(`fork relay: could not reach ${host} (${code}): ${err?.cause?.message ?? err?.message}`),
        retry: RETRY_SOCKET_CODES.has(code),
        why: code,
      };
    }
  }

  async function handle(req, res) {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = Buffer.concat(chunks);
    const headers = {};
    for (const [name, value] of Object.entries(req.headers)) {
      if (!HOP_BY_HOP.has(name) && value !== undefined) headers[name] = Array.isArray(value) ? value.join(', ') : value;
    }

    // anvil hanging up (its own timeout, or its exit) ends the read: a retry nobody waits for
    // still spends the shared rate limit.
    const gone = new AbortController();
    res.on('close', () => {
      if (!res.writableFinished) gone.abort();
    });

    const deadline = Date.now() + deadlineMs;
    stats.requests++;
    let answer;
    let attempts = 0;
    let retrying = false;
    for (;;) {
      const next = await attempt(body, headers, deadline, gone.signal);
      attempts++;
      if (gone.signal.aborted) break;
      // The deadline cutting a RETRY short says nothing new about the upstream. Hand anvil
      // the last answer the upstream actually gave, in its own words, not a relay-made 504.
      if (next.why === 'deadline' && answer) break;
      answer = next;
      if (!answer.retry) break;
      stats.answers[answer.why] = (stats.answers[answer.why] ?? 0) + 1;
      // Counted while it lasts: the run can end mid-retry, and the report must still see it.
      if (!retrying) { retrying = true; stats.retrying++; }
      // Jittered, so reads refused together do not all ask again together. A 429's Retry-After
      // is a floor, never a ceiling: a "0" must not become a hot loop. On 408/502/504 it is not
      // ours to obey: a long one would end a read the next attempt would have recovered.
      const step = backoffMs[Math.min(attempts - 1, backoffMs.length - 1)];
      const hint = answer.status === 429 ? retryAfterMs(answer.headers['retry-after']) : 0;
      const wait = Math.max(hint, step * (0.5 + Math.random() / 2));
      if (Date.now() + wait >= deadline) break;
      await delay(wait, undefined, { signal: gone.signal }).catch(() => {});
      if (gone.signal.aborted) break;
    }
    if (retrying) stats.retrying--;
    if (gone.signal.aborted) return; // nobody left to answer
    if (attempts > 1) stats.retried++;
    if (answer.retry) stats.exhausted++;
    else if (attempts > 1) stats.recovered++;

    res.writeHead(answer.status, answer.headers);
    res.end(answer.body);
  }

  const server = createServer((req, res) => {
    handle(req, res).catch((err) => {
      if (!res.headersSent) res.writeHead(502, { 'content-type': 'application/json' });
      res.end(rpcError(`fork relay: ${err?.message ?? err}`));
    });
  });
  // Never hang up an idle anvil connection from this side. reqwest pools them for 90s, and a
  // server that closes first races the client's next request on that socket: the classic
  // "connection closed before message completed", which anvil would not retry either.
  server.keepAliveTimeout = 0;
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });

  function report(log = console.log) {
    const seen = Object.entries(stats.answers).map(([why, n]) => `${why} x${n}`).join(', ');
    const pending = stats.retrying ? `, ${stats.retrying} still retrying at exit` : '';
    log(
      `[e2e] fork relay: ${stats.requests} upstream read(s) to ${host}; ${stats.retried} retried, ` +
        `${stats.recovered} recovered, ${stats.exhausted} gave up${pending}${seen ? ` (${seen})` : ''}.`,
    );
    if (stats.exhausted + stats.retrying > 0) {
      const how = [
        stats.exhausted && `${stats.exhausted} still failed after retrying for up to ${deadlineMs / 1000}s`,
        stats.retrying && `${stats.retrying} still being retried when the run ended`,
      ].filter(Boolean).join(', ');
      log(
        `::error title=Fork upstream gave up::${stats.exhausted + stats.retrying} fork read(s) to ${host} kept ` +
          `failing (${seen}): ${how}. A red in this run can be the upstream, not the product: read the anvil ` +
          'tail and the FIRST attempt before debugging a spec.',
      );
    } else if (stats.retried > 0) {
      log(
        `::warning title=Fork upstream flaked (recovered)::${stats.retried} fork read(s) to ${host} were answered ` +
          `${seen} and succeeded on retry. No test saw a failure, so this run's results stand; the durable fix ` +
          'is a funded endpoint in ANVIL_FORK_URL (see the note at FORK_URL in run-e2e-with-anvil.mjs).',
      );
    }
  }

  return {
    url: `http://127.0.0.1:${server.address().port}`,
    stats,
    report,
    close: () => new Promise((resolve) => {
      server.closeAllConnections();
      server.close(() => resolve());
    }),
  };
}
