// Buffer polyfill in the ENTRY chunk, before everything else. Every Solana
// surface imports lib/solanaPolyfill first in its own module, which is enough
// in dev — but the production chunk graph may evaluate vendor-solana via an
// importer that never pulled the polyfill (nakamigos did exactly that:
// "Buffer is not defined" at vendor-solana top-level, prod-only, 2026-08-27).
// The entry chunk is the one thing guaranteed to run before every lazy chunk.
//
// ⚠️ THE OTHER HALF OF THIS FIX LIVES IN vite.config.ts and is LOAD-BEARING:
// `buffer` (+ base64-js/ieee754) is PINNED into vendor-shared-wallet-plumbing
// there. An earlier version of this comment claimed "buffer matches no
// manualChunks rule" — backwards: UNassigned buffer is exactly what let Rollup
// weld it (and therefore vendor-solana) into first paint on 2026-08-27. Do not
// delete the pin as "redundant", and do not move this import off line one.
// Both halves are enforced by scripts/check-dist-graph.mjs on every build.
import './lib/solanaPolyfill';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter } from 'react-router-dom';
// The Solana wallet list's stylesheet rides the entry's own, ahead of index.css, where it sat in
// the document before. It used to arrive with the lazy Solana chunk, and WebKit (the engine under
// Safari and under every browser on an iPhone, a wallet app's own included) does not draw what a
// page adds while such a stylesheet is still loading: the home and every room's door mounted and
// went blank for about a second, the bar and the footer with nothing between (recorded in
// Playwright's WebKit, 0.76 to 2.0 s; the owner met the flash on his iPhone, 2026-11-06 and
// 2026-11-11). Chromium never does it. scripts/check-dist-graph.mjs G keeps every stylesheet in
// the first HTML.
import './styles/wallet-adapter-ui.css';
import './index.css';
// The drawing set's sheets (styles/dwg.css): after index.css, so a sheet's rule wins a tie.
import './styles/dwg.css';
import './styles/dwg-pools.css';
import './styles/dwg-staking.css';
import './styles/dwg-loans.css';
import './styles/dwg-city.css';
import App from './App';
import { ErrorBoundary } from './components/ui/ErrorBoundary';
import { installGlobalHandlers } from './lib/errorReporting';
import { captureStaticFirstFrameDraft } from './lib/firstFrameDraft';
import { installStaleBuildReload } from './lib/staleBuild';
import { installFx } from './lib/fx';

installGlobalHandlers();
// Before the first render: a tab open across a deploy fails its next lazy load.
installStaleBuildReload();
// Before the first render: html[data-fx] says how much light and motion this device gets (lib/fx.ts).
installFx();

// Import Nakamigos CSS eagerly to prevent Vite CSS preload errors.
// When CSS is imported inside a lazy() chunk, Vite's __vitePreload tries to
// <link rel="modulepreload"> the CSS which fails on some CDNs (Vercel edge).
// Moving it here ensures it's in the main bundle and always available.
import './nakamigos/App.css';
// Last, so the FX layer's light lands over every card's own background.
import './styles/fx.css';

const el = document.getElementById('root');
if (!el) throw new Error('Missing #root element');

// Answer ten, ruling 2: index.html's static first frame has a working field, and
// createRoot is about to replace it. Whatever the visitor already typed is handed
// to the hero (lib/firstFrameDraft.ts) instead of being wiped with the markup.
captureStaticFirstFrameDraft();

createRoot(el).render(
  <StrictMode>
    <ErrorBoundary>
      <BrowserRouter>
        <App />
      </BrowserRouter>
    </ErrorBoundary>
  </StrictMode>,
);
