// @vitest-environment node
//
// Pins `diagnoseFork`, which names why anvil could not fork, and the startup wait. A branch
// runs for real only while an upstream fails in exactly that way, so these pins are what
// exercises them. They shipped dead once: `\b` saved as raw 0x08 bytes, hidden behind a
// green archive-branch test.
import { afterEach, describe, it, expect } from 'vitest';
import { spawn } from 'node:child_process';
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer as createHttpServer } from 'node:http';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { BIND_WAIT_MS, diagnoseFork } from './run-e2e-with-anvil.mjs';
import { DEADLINE_MS } from './fork-relay.mjs';

// Verbatim from anvil 1.5.1. The blank line and the `Context:` header are part
// of the real output; keep them, so a future parser change is tested against
// what anvil actually prints rather than a tidied paraphrase.
const HANDSHAKE = 'Error: failed to get fork block number\n\nContext:\n';

// The exact body publicnode returned on the day, reproduced locally against
// anvil 1.5.1 and byte-identical to CI run 34431729183.
const PUBLICNODE_403 =
  HANDSHAKE +
  '- HTTP error 403 with body: {"jsonrpc":"2.0","error":{"code":-32602,' +
  '"message":"Archive requests require a personal token. Get one at: ' +
  'https://www.allnodes.com/publicnode"},"id":1}';

describe('diagnoseFork', () => {
  it('names the archive-token gate that took trunk red, ahead of the bare 403', () => {
    const verdict = diagnoseFork(PUBLICNODE_403);
    expect(verdict).toMatch(/ARCHIVE/);
    // Ordering is load-bearing: this body carries a 403 too, and the generic
    // auth branch would swallow it and lose the one detail that says "a fork IS
    // an archive request, so waiting will not clear this".
    expect(verdict).not.toMatch(/AUTH reasons/);
  });

  it.each([
    ['403 with no archive wording', '- HTTP error 403 with body: {"message":"forbidden"}', /AUTH reasons/],
    ['401 api-key gate', '- HTTP error 401 with body: {"message":"api key required"}', /AUTH reasons/],
    ['429 rate limit', '- HTTP error 429 with body: {"message":"too many requests"}', /RATE-LIMITED/],
    ['410 gone, as 1rpc.io returns', '- HTTP error 410 with body: gone', /GONE/],
  ])('classifies %s', (_label, detail, want) => {
    expect(diagnoseFork(HANDSHAKE + detail)).toMatch(want);
  });

  it('separates a retryable 429 from an auth gate that waiting cannot clear', () => {
    // The whole point of splitting these: one says "try again", the other says
    // "go change the endpoint". Collapsing them sends the next reader to wait.
    expect(diagnoseFork(HANDSHAKE + '- HTTP error 429')).toMatch(/may clear on a retry/);
    expect(diagnoseFork(HANDSHAKE + '- HTTP error 403')).toMatch(/waiting does not clear/);
  });

  it('admits it does not recognise a handshake failure rather than guessing', () => {
    const verdict = diagnoseFork(HANDSHAKE + '- error sending request for url (https://eth.example/)');
    expect(verdict).toMatch(/could not complete the fork handshake/);
    expect(verdict).not.toMatch(/AUTH|RATE-LIMITED|GONE|ARCHIVE/);
  });

  it('returns null when anvil died of something that is not a fork problem', () => {
    // A port clash must NOT be dressed up as a refused endpoint — that would
    // send the reader to replace a working RPC.
    expect(diagnoseFork('Address already in use (os error 98)')).toBeNull();
    expect(diagnoseFork('')).toBeNull();
  });

  it('does not classify a status code that is only in the URL, not the failure', () => {
    // A status-code substring can appear in an endpoint name. Without a real
    // word boundary `403` matches inside `40399`, which is how the 0x08 bug
    // above would have been caught the first time.
    expect(diagnoseFork(HANDSHAKE + '- HTTP error 500 with body: node-40399 unavailable'))
      .toMatch(/could not complete the fork handshake/);
  });

  it('names a rate limit that killed anvil at genesis, not "unknown"', () => {
    // Verbatim from anvil 1.7.1 in CI job 143930920396 (2026-12-03): the fork block was
    // read, then the dev accounts' reads were refused. The box said "cause unknown".
    const GENESIS_429 =
      'Error: failed to create genesis\n\nContext:\n' +
      '- failed to get account for 0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266: Max retries exceeded ' +
      'HTTP error 429 with body: {"id":40,"jsonrpc":"2.0","error":{"message":"You reached Public endpoint ' +
      'rate limit, please upgrade to paid plan","code":15}}\n\nHTTP diagnostics:\ncf-ray: a63ecc2a68280640-MSP\nserver: cloudflare\n';
    expect(diagnoseFork(GENESIS_429)).toMatch(/RATE-LIMITED/);
  });
});

describe('BIND_WAIT_MS', () => {
  it("outlasts the relay's whole retry budget for one read, so a rate limit at genesis is ridden out", () => {
    // anvil binds only after genesis, and genesis waits on the relay. A wait shorter than
    // DEADLINE_MS reports "did not bind" while the relay is still recovering the read.
    expect(BIND_WAIT_MS).toBeGreaterThan(DEADLINE_MS);
  });
});

const alive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

const freePort = () => new Promise((resolve) => {
  const s = createServer().listen(0, '127.0.0.1', () => {
    const { port } = s.address();
    s.close(() => resolve(port));
  });
});

/**
 * Run the real runner with a fake `anvil` that never binds (so the run sits in the startup
 * wait) and a fake `npx` that only records that Playwright was launched. Resolves once the
 * fake anvil is up, with its pid. POSIX only: the fakes are shebang scripts on PATH.
 */
async function startRun(cleanup) {
  const dir = mkdtempSync(join(tmpdir(), 'fake-anvil-'));
  const bin = (name, body) => {
    writeFileSync(join(dir, name), `#!/usr/bin/env node\n${body}\n`);
    chmodSync(join(dir, name), 0o755);
  };
  bin('anvil', `require('node:fs').writeFileSync(${JSON.stringify(join(dir, 'pid'))}, String(process.pid));\nsetInterval(() => {}, 1e6);`);
  bin('npx', `require('node:fs').writeFileSync(${JSON.stringify(join(dir, 'npx-ran'))}, '');`);
  const port = await freePort();
  const runner = spawn(process.execPath, [join(dirname(fileURLToPath(import.meta.url)), 'run-e2e-with-anvil.mjs')], {
    env: { ...process.env, PATH: `${dir}:${process.env.PATH}`, ANVIL_PORT: String(port), ANVIL_FORK_URL: 'http://127.0.0.1:9', E2E_REQUIRE_ANVIL: '1' },
    stdio: 'ignore',
  });
  const exited = new Promise((resolve) => runner.once('exit', (code) => resolve(code)));
  const run = { dir, port, runner, exited, pid: 0 };
  cleanup.push(() => {
    runner.kill('SIGKILL');
    if (run.pid > 0 && alive(run.pid)) process.kill(run.pid, 'SIGKILL');
    rmSync(dir, { recursive: true, force: true });
  });
  await expect.poll(() => {
    try {
      run.pid = Number(readFileSync(join(dir, 'pid'), 'utf8'));
    } catch { /* not started yet */ }
    return run.pid > 0;
  }, { timeout: 10_000 }).toBe(true);
  return run;
}

// On Windows a SIGTERM ends a process outright (no handler runs), and the fakes need a shebang.
describe.skipIf(process.platform === 'win32')('the runner, inside the startup wait', () => {
  const cleanup = [];
  afterEach(() => {
    while (cleanup.length) cleanup.pop()();
  });

  it('stops anvil when a signal lands there', async () => {
    // A runner that exits alone leaves anvil alive, and a later bind blocks the next run's port.
    const run = await startRun(cleanup);
    run.runner.kill('SIGTERM');
    await run.exited;
    await expect.poll(() => alive(run.pid), { timeout: 5_000 }).toBe(false);
  }, 20_000);

  it('refuses a listener that took the port, and never launches Playwright at it', async () => {
    // Another node can bind the port while this run's anvil waits on genesis. It passes the
    // block-height probe, so without an identity check Playwright's writes would land on it.
    const run = await startRun(cleanup);
    const intruder = createHttpServer(async (req, res) => {
      let body = '';
      for await (const chunk of req) body += chunk;
      const { id, method } = JSON.parse(body);
      const result = method === 'anvil_nodeInfo'
        ? { forkConfig: { forkUrl: 'http://127.0.0.1:1', forkBlockNumber: 26_550_072 } }
        : '0x1950000';
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ jsonrpc: '2.0', id, result }));
    });
    await new Promise((resolve) => intruder.listen(run.port, '127.0.0.1', resolve));
    cleanup.push(() => {
      intruder.closeAllConnections();
      intruder.close();
    });
    expect(await run.exited).toBe(1);
    expect(existsSync(join(run.dir, 'npx-ran'))).toBe(false);
  }, 20_000);
});
