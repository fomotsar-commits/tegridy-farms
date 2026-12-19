// @vitest-environment node
//
// NODE, not the project's jsdom default: this drives a build-time CLI as a
// child process, exactly as `npm run build` runs it.
//
// PINS FOR INVARIANT D OF check-dist-graph.mjs — WalletConnect's SignClient
// stays lazy in the BUILT graph (2026-09-25).
//
// WHY THIS FILE EXISTS. The Solana connect modal's WalletConnect row
// (src/lib/solanaWalletConnect.ts) loads @walletconnect/sign-client with a
// dynamic import(), so the Solana pages pay nothing for it until someone
// connects. Source tests can prove the import is written as import(); only
// the built graph can prove it STAYED lazy — the bundler is free to weld a
// module into a static chunk edge, and this repo has shipped exactly that
// class twice while dev, vitest and tsc were all green (the gate's own header
// has both). A gate that runs only against the real dist can only ever be
// seen passing, so its failing branches are proven here, on fixture dists the
// gate cannot tell from a real one: a static import, a missing marker, an
// eager edge from the entry, a modulepreload.
//
// D DEPENDS ON THE BUILD'S PROJECT ID (added 2026-09-26). The adapter's
// import() of sign-client sits behind the literal
// import.meta.env.VITE_WALLETCONNECT_PROJECT_ID, so a build without the id
// (CI, fork PRs, fresh clones) compiles it out, and must carry NO sign-client
// at all. Before that, a no-id build did carry it, and the bundler hoisted its
// @noble/@scure deps into the eager vendor-crypto chunk (+93 KB on every page)
// while D, which looked only at sign-client's own chunk, still passed. The
// gate reads the id the way Vite does; every run here passes it explicitly,
// so a developer's own .env cannot change what these tests see.
//
// THE MARKERS ARE READ FROM THE GATE, then pinned to what they stand for: the
// sign-client string must be in the installed sign-client's dist, and the
// adapter's must be in the adapter's own notice. A marker that drifted from
// either would make the gate fail every real build with "marker missing" —
// loudly, but only at build time. These fail first.
import { describe, it, expect, afterAll } from 'vitest';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PAIRING_REASONS } from '../src/lib/solanaWalletConnect.ts';

const GATE = fileURLToPath(new URL('./check-dist-graph.mjs', import.meta.url));
const GATE_SRC = readFileSync(GATE, 'utf8');

function markerFromGate(name) {
  const found = new RegExp(`const ${name} = '([^']+)';`).exec(GATE_SRC);
  if (!found) throw new Error(`check-dist-graph.mjs declares no ${name}`);
  return found[1];
}

const made = [];
afterAll(() => {
  for (const dir of made) rmSync(dir, { recursive: true, force: true });
});

/**
 * A dist the gate cannot tell from a real one: an entry carrying the polyfill
 * markers and one static dependency (invariants A and B), a lazy Solana page
 * holding the adapter's marker, and a chunk holding sign-client's.
 */
function fixture({ adapterEdge = 'dynamic', adapterMarker = true, signClient = true, fromEntry = false, preload = false, cardano = 'lazy', wagmi = 'lean', css = 'linked', privy = 'none', privyHost = false } = {}) {
  const SIGN = markerFromGate('SIGN_CLIENT_MARKER');
  const SOLANA = markerFromGate('SOLANA_WALLETCONNECT_MARKER');
  const dir = mkdtempSync(join(tmpdir(), 'dist-graph-'));
  made.push(dir);
  mkdirSync(join(dir, 'assets'));
  const chunk = (file, src) => writeFileSync(join(dir, 'assets', file), src);
  chunk(
    'index-e.js',
    'import"./vendor-react-r.js";globalThis.Buffer=1;globalThis.global=globalThis;' +
      (fromEntry ? 'import{S as c}from"./sign-client-c.js";' : '') +
      (cardano === 'eager' ? 'import"./vendor-cardano-k.js";' : 'const csl=()=>import(`./vendor-cardano-k.js`);') +
      (privy === 'eager' ? 'import"./XWalletPrivy-p.js";' : '') +
      (privyHost ? 'const PRIVY_ORIGIN="https://auth.privy.io";' : '') +
      'const page=()=>import(`./SolanaPage-s.js`);export{page};',
  );
  chunk('vendor-react-r.js', 'export const r=1;');
  chunk(
    'SolanaPage-s.js',
    (adapterEdge === 'static'
      ? 'import{S as t}from"./sign-client-c.js";'
      : 'const load=()=>import(`./sign-client-c.js`);') +
      (adapterMarker ? `const reasons={startFailed:"WalletConnect didn't start. ${SOLANA}."};` : '') +
      'export{};',
  );
  if (signClient) chunk('sign-client-c.js', `console.info("${SIGN}");export const S=1;`);
  // Privy's SDK (invariant H): /x-wallet's lazy page, and the SDK chunk it loads.
  if (privy !== 'none') {
    chunk('XWalletPage-x.js', 'const privy=()=>import(`./XWalletPrivy-p.js`);export{privy};');
    chunk('XWalletPrivy-p.js', `const send=(h,id)=>h.set("${markerFromGate('PRIVY_MARKER')}",id);export{send};`);
  }
  if (cardano !== 'missing') chunk('vendor-cardano-k.js', 'export const C=1;');
  // The EVM wallet chunk (invariant F): lean as the real one is, or with RainbowKit's
  // on-demand modules welded in, which is about 1.9 MB of language files and icons.
  if (wagmi !== 'missing') chunk('vendor-wagmi-w.js', `export const W=1;${wagmi === 'welded' ? `/*${'x'.repeat(701 * 1024)}*/` : ''}`);
  // The stylesheets (invariant G): the entry's, which the HTML links as the real build's does, and,
  // for 'lazy', one that came with the lazy Solana page and that no HTML links.
  if (css !== 'missing') chunk('index-e.css', 'body{margin:0}');
  if (css === 'lazy') chunk('SolanaPage-s.css', '.wallet-adapter-button{display:flex}');
  writeFileSync(
    join(dir, 'index.html'),
    '<!doctype html><html><head>' +
      '<script type="module" crossorigin src="/assets/index-e.js"></script>' +
      (preload ? '<link rel="modulepreload" crossorigin href="/assets/sign-client-c.js">' : '') +
      (cardano === 'preload' ? '<link rel="modulepreload" crossorigin href="/assets/vendor-cardano-k.js">' : '') +
      (cardano === 'preload-wasm' ? '<link rel="preload" as="fetch" crossorigin href="/assets/csl-w.wasm">' : '') +
      (privy === 'preload' ? '<link rel="modulepreload" crossorigin href="/assets/XWalletPrivy-p.js">' : '') +
      '<link rel="stylesheet" href="/fonts/fonts.css">' +
      // After #root, where vite.config.ts firstFrameStylesheetsPlugin moves the built links.
      `</head><body><div id="root"></div>${css !== 'missing' ? '<link rel="stylesheet" crossorigin href="/assets/index-e.css">' : ''}</body></html>`,
  );
  return dir;
}

const WITH_ID = '00000000000000000000000000000000';
/** The gate, run as the build runs it, for a build made with `projectId` and `privyAppId` ('' = none). */
const gate = (dir, projectId = WITH_ID, privyAppId = '') =>
  spawnSync(process.execPath, [GATE, dir], {
    encoding: 'utf8',
    env: { ...process.env, VITE_WALLETCONNECT_PROJECT_ID: projectId, VITE_PRIVY_APP_ID: privyAppId },
  });
const PRIVY_ID = 'clprivyappid0000';

describe('check-dist-graph invariant D: sign-client stays lazy', () => {
  it('a dynamic import() of sign-client passes, and the pass names the chunk it checked', () => {
    const run = gate(fixture());
    expect(run.stderr).toBe('');
    expect(run.status).toBe(0);
    // Exit 0 alone could be a gate that looked at nothing.
    expect(run.stdout).toContain('sign-client-c.js');
  });

  it("a STATIC import of sign-client from the adapter's chunk fails", () => {
    const run = gate(fixture({ adapterEdge: 'static' }));
    expect(run.status).toBe(1);
    expect(run.stderr).toContain('sign-client-c.js');
    expect(run.stderr).toContain('SolanaPage-s.js');
  });

  it("the adapter's marker missing fails — the gate checked nothing", () => {
    const run = gate(fixture({ adapterMarker: false }));
    expect(run.status).toBe(1);
    expect(run.stderr).toContain(markerFromGate('SOLANA_WALLETCONNECT_MARKER'));
  });

  it("sign-client's marker missing fails — the gate checked nothing", () => {
    const run = gate(fixture({ signClient: false }));
    expect(run.status).toBe(1);
    expect(run.stderr).toContain(markerFromGate('SIGN_CLIENT_MARKER'));
  });

  it("sign-client in the ENTRY's static closure fails", () => {
    const run = gate(fixture({ fromEntry: true }));
    expect(run.status).toBe(1);
    expect(run.stderr).toContain('sign-client-c.js');
  });

  it('index.html modulepreloading sign-client fails', () => {
    const run = gate(fixture({ preload: true }));
    expect(run.status).toBe(1);
    expect(run.stderr).toContain('sign-client-c.js');
  });
});

describe('check-dist-graph invariant D, for a build WITHOUT a project id', () => {
  it('no sign-client anywhere passes, and says which kind of build it checked', () => {
    const run = gate(fixture({ signClient: false }), '');
    expect(run.stderr).toBe('');
    expect(run.status).toBe(0);
    expect(run.stdout).toMatch(/no project id/i);
  });

  it('sign-client in ANY chunk fails, even behind a dynamic import', () => {
    // The bytes are the point: a lazy sign-client chunk still drags its
    // hoisted deps into eager chunks.
    const run = gate(fixture(), '');
    expect(run.status).toBe(1);
    expect(run.stderr).toContain('sign-client-c.js');
  });

  it("the adapter's marker is still required", () => {
    const run = gate(fixture({ signClient: false, adapterMarker: false }), '');
    expect(run.status).toBe(1);
    expect(run.stderr).toContain(markerFromGate('SOLANA_WALLETCONNECT_MARKER'));
  });

  it('WITH an id, a build carrying no sign-client still fails: the row would be dead', () => {
    const run = gate(fixture({ signClient: false }), WITH_ID);
    expect(run.status).toBe(1);
    expect(run.stderr).toContain(markerFromGate('SIGN_CLIENT_MARKER'));
  });
});

describe('check-dist-graph invariant E: the Cardano library stays lazy', () => {
  it('a lazy vendor-cardano chunk passes, and the pass names it', () => {
    const run = gate(fixture());
    expect(run.status).toBe(0);
    expect(run.stdout).toContain('Cardano library lazy (vendor-cardano-k.js)');
  });

  it("vendor-cardano in the entry's static closure fails", () => {
    const run = gate(fixture({ cardano: 'eager' }));
    expect(run.status).toBe(1);
    expect(run.stderr).toContain('vendor-cardano-k.js');
  });

  it('index.html preloading the chunk or a .wasm fails', () => {
    for (const cardano of ['preload', 'preload-wasm']) {
      const run = gate(fixture({ cardano }));
      expect(run.status).toBe(1);
      expect(run.stderr).toMatch(/Cardano library must stay lazy/);
    }
  });

  it('no vendor-cardano chunk at all fails: E checked nothing', () => {
    const run = gate(fixture({ cardano: 'missing' }));
    expect(run.status).toBe(1);
    expect(run.stderr).toContain('invariant E checked nothing');
  });
});

describe('check-dist-graph invariant F: the EVM wallet chunk stays lean', () => {
  it('a lean vendor-wagmi passes, and the pass says how big it was', () => {
    const run = gate(fixture());
    expect(run.stderr).toBe('');
    expect(run.status).toBe(0);
    expect(run.stdout).toMatch(/vendor-wagmi \d+ KB\./);
  });

  it("RainbowKit's on-demand modules welded in (over 700 KB) fails, and names the rule to look at", () => {
    const run = gate(fixture({ wagmi: 'welded' }));
    expect(run.status).toBe(1);
    expect(run.stderr).toContain('vendor-wagmi-w.js');
    expect(run.stderr).toContain('over the 700 KB ceiling');
    expect(run.stderr).toContain('manualChunks');
  });

  it('no vendor-wagmi chunk at all fails: F checked nothing', () => {
    const run = gate(fixture({ wagmi: 'missing' }));
    expect(run.status).toBe(1);
    expect(run.stderr).toContain('invariant F checked nothing');
  });
});

describe('check-dist-graph invariant G: no stylesheet arrives with a lazy chunk', () => {
  it('a build whose every stylesheet is in the first HTML passes, and the pass names them', () => {
    const run = gate(fixture());
    expect(run.stderr).toBe('');
    expect(run.status).toBe(0);
    expect(run.stdout).toContain('Every stylesheet is in the first HTML (index-e.css).');
  });

  it('a stylesheet that came with a lazy chunk fails, names the file, and says where its CSS goes', () => {
    const run = gate(fixture({ css: 'lazy' }));
    expect(run.status).toBe(1);
    expect(run.stderr).toContain('SolanaPage-s.css');
    expect(run.stderr).not.toContain('index-e.css');
    expect(run.stderr).toContain('src/main.tsx');
    expect(run.stderr).toMatch(/Safari/);
  });

  it('no stylesheet at all fails: G checked nothing', () => {
    const run = gate(fixture({ css: 'missing' }));
    expect(run.status).toBe(1);
    expect(run.stderr).toContain('invariant G checked nothing');
  });
});

describe('check-dist-graph invariant H: Privy only with an App ID, and only lazy', () => {
  it('no App ID and no Privy anywhere passes, and says which kind of build it checked', () => {
    const run = gate(fixture());
    expect(run.stderr).toBe('');
    expect(run.status).toBe(0);
    expect(run.stdout).toContain('no Privy App ID: Privy in no chunk');
  });

  it("no App ID, and only our own X sign-in naming Privy's host, passes: a host is not Privy's code", () => {
    const run = gate(fixture({ privyHost: true }));
    expect(run.stderr).toBe('');
    expect(run.status).toBe(0);
    expect(run.stdout).toContain('no Privy App ID: Privy in no chunk');
  });

  it('no App ID, yet a chunk carries Privy, fails even behind a dynamic import', () => {
    const run = gate(fixture({ privy: 'lazy' }));
    expect(run.status).toBe(1);
    expect(run.stderr).toContain('XWalletPrivy-p.js');
    expect(run.stderr).toContain('no VITE_PRIVY_APP_ID');
  });

  it('with an App ID, a lazy Privy chunk passes, and the pass names it', () => {
    const run = gate(fixture({ privy: 'lazy' }), WITH_ID, PRIVY_ID);
    expect(run.stderr).toBe('');
    expect(run.status).toBe(0);
    expect(run.stdout).toContain('Privy lazy (XWalletPrivy-p.js)');
  });

  it("with an App ID, Privy in the entry's static closure fails", () => {
    const run = gate(fixture({ privy: 'eager' }), WITH_ID, PRIVY_ID);
    expect(run.status).toBe(1);
    expect(run.stderr).toContain('STATICALLY reachable from the entry chunk');
    expect(run.stderr).toContain('XWalletPrivy-p.js');
  });

  it('with an App ID, index.html preloading Privy fails', () => {
    const run = gate(fixture({ privy: 'preload' }), WITH_ID, PRIVY_ID);
    expect(run.status).toBe(1);
    expect(run.stderr).toContain('Privy must stay lazy');
  });

  it('with an App ID, a build carrying no Privy fails: H checked nothing', () => {
    const run = gate(fixture(), WITH_ID, PRIVY_ID);
    expect(run.status).toBe(1);
    expect(run.stderr).toContain('invariant H checked');
  });
});

describe("the gate's markers stand for what they claim", () => {
  it("SIGN_CLIENT_MARKER is in the installed @walletconnect/sign-client's own dist", () => {
    const require = createRequire(import.meta.url);
    const dist = readFileSync(require.resolve('@walletconnect/sign-client').replace(/index\.cjs$/, 'index.js'), 'utf8');
    expect(dist).toContain(markerFromGate('SIGN_CLIENT_MARKER'));
  });

  it("PRIVY_MARKER is in the installed Privy React SDK's own build", () => {
    const require = createRequire(import.meta.url);
    const esm = join(dirname(require.resolve('@privy-io/react-auth')), '..', 'esm');
    const builds = readdirSync(esm).filter((f) => f.endsWith('.mjs')).map((f) => readFileSync(join(esm, f), 'utf8'));
    expect(builds.some((src) => src.includes(markerFromGate('PRIVY_MARKER')))).toBe(true);
  });

  it("PRIVY_MARKER is in the installed Privy core SDK's own build (X sign-in), and in none of our own code", () => {
    const require = createRequire(import.meta.url);
    const core = readFileSync(join(dirname(require.resolve('@privy-io/js-sdk-core')), '..', 'esm', 'index.mjs'), 'utf8');
    expect(core).toContain(markerFromGate('PRIVY_MARKER'));
    const src = fileURLToPath(new URL('../src', import.meta.url));
    const ours = readdirSync(src, { recursive: true })
      .map(String)
      .filter((f) => /\.(ts|tsx)$/.test(f) && !/\.test\.|__tests__/.test(f))
      .filter((f) => readFileSync(join(src, f), 'utf8').includes(markerFromGate('PRIVY_MARKER')));
    expect(ours, 'site code naming the marker would read as Privy in every build').toEqual([]);
  });

  it("SOLANA_WALLETCONNECT_MARKER is in the adapter's own start-failure notice", () => {
    expect(PAIRING_REASONS.startFailed).toContain(markerFromGate('SOLANA_WALLETCONNECT_MARKER'));
  });
});
