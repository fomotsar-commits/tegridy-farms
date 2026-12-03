// Lightweight, dependency-free analytics for memetics.finance
// Batches events and flushes every 10 seconds to VITE_ANALYTICS_ENDPOINT
//
// AUDIT R046 H-1: every track/* helper is gated behind hasConsent() so no
// telemetry leaves the browser before the user opts in via the footer's ConsentRow.
// AUDIT R046 M-1: trackError now routes both message and context through the
// shared sanitize() from errorReporting.ts (closes wallet-PII / secret-leak
// asymmetry between the analytics and error channels).

import { hasConsent } from './consent';
import { sanitize } from './errorReporting';
import { randomUuidV4 } from './randomId';

const FLUSH_INTERVAL_MS = 10_000;
const ENDPOINT = import.meta.env.VITE_ANALYTICS_ENDPOINT as string | undefined;
const IS_DEV = import.meta.env.DEV;
// Cap the re-queue so a down endpoint can't grow memory for the life of the tab.
// Keeps the newest events, drops the oldest beyond the cap.
const MAX_QUEUE = 200;

// ---------------------------------------------------------------------------
// Session ID (persisted per browser tab session)
// ---------------------------------------------------------------------------
// A session id without requiring a secure context (where crypto.randomUUID is
// unavailable). The old fallback was `Date.now()` + `Math.random()`, which CodeQL
// flags as js/insecure-randomness: this id is what joins a visitor's events
// together, so a collision merges two people's sessions into one. Now the shared
// CSPRNG helper — see lib/randomId.ts for why the fallback branch is reachable.
function randomId(): string {
  // Bare UUID, no prefix. The old code returned a bare uuid from randomUUID and a
  // `sess-…` string only from the Math.random fallback, so the id SHAPE silently
  // told you whether the page was on a secure context. One shape either way.
  return randomUuidV4();
}

function getSessionId(): string {
  const KEY = 'tegridy_session_id';
  // sessionStorage.getItem/setItem throw SecurityError in storage-blocked
  // iframes/webviews; crypto.randomUUID needs a secure context. Wrap the whole
  // body so a failure here never kills the bundle at import time.
  try {
    const existing = sessionStorage.getItem(KEY);
    if (existing) return existing;
    const id = randomId();
    sessionStorage.setItem(KEY, id);
    return id;
  } catch {
    return randomId();
  }
}

const sessionId = getSessionId();

// ---------------------------------------------------------------------------
// Event queue
// ---------------------------------------------------------------------------
interface AnalyticsEvent {
  event: string;
  properties: Record<string, unknown>;
  sessionId: string;
  timestamp: string;
}

let queue: AnalyticsEvent[] = [];
let flushTimer: ReturnType<typeof setInterval> | null = null;

function startFlushTimer() {
  if (flushTimer) return;
  flushTimer = setInterval(flush, FLUSH_INTERVAL_MS);
}

async function flush(useBeacon = false) {
  if (queue.length === 0) return;
  const batch = queue;
  queue = [];

  // PERF-09 (2026-09-03): these two conditions used to share one branch, so a
  // PRODUCTION build with no VITE_ANALYTICS_ENDPOINT configured — the likely
  // state — printed every batched event to the visitor's console every ten
  // seconds: swap token pairs and amounts, stake amounts, NFT purchase prices,
  // wallet-connect events. "Nowhere to send this" and "show me what would be
  // sent" are different decisions and must not collapse into one.
  if (IS_DEV) {
    for (const evt of batch) {
      console.log('[analytics]', evt.event, evt.properties);
    }
  }
  // Dev never posts, and with no endpoint there is nowhere to post to. Either
  // way the batch is DROPPED rather than re-queued: re-queuing would grow a list
  // nothing will ever drain.
  if (IS_DEV || !ENDPOINT) return;

  const body = JSON.stringify({ events: batch });

  // Use sendBeacon when the page is unloading — regular fetch gets cancelled
  if (useBeacon && navigator.sendBeacon) {
    const sent = navigator.sendBeacon(ENDPOINT, new Blob([body], { type: 'application/json' }));
    if (!sent) queue = batch.concat(queue).slice(-MAX_QUEUE); // re-queue if beacon failed (capped)
    return;
  }

  try {
    await fetch(ENDPOINT, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body,
      keepalive: true,
    });
  } catch {
    // Re-queue on failure so events aren't lost (batch first, then pending
    // queue), capped to the newest MAX_QUEUE so a down endpoint can't leak.
    queue = [...batch, ...queue].slice(-MAX_QUEUE);
  }
}

// Flush remaining events when the tab is closing
if (typeof window !== 'undefined') {
  window.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') flush(true);
  });
}

// ---------------------------------------------------------------------------
// Core track function
// ---------------------------------------------------------------------------
export function track(eventName: string, properties?: Record<string, unknown>): void {
  // AUDIT R046 H-1: deny-by-default. No event is enqueued until consent is
  // granted, so trackPageView/trackWalletConnect/etc. all stay silent on
  // pages mounted before the user says "Yes" in the footer's ConsentRow.
  if (!hasConsent()) return;

  queue.push({
    event: eventName,
    properties: properties ?? {},
    sessionId,
    timestamp: new Date().toISOString(),
  });
  startFlushTimer();
}

// ---------------------------------------------------------------------------
// Typed event helpers
// ---------------------------------------------------------------------------
export function trackSwap(
  fromToken: string,
  toToken: string,
  amount: string,
  route: string,
): void {
  track('swap', { fromToken, toToken, amount, route });
}

export function trackStake(amount: string, lockDuration: number): void {
  track('stake', { amount, lockDuration });
}

export function trackUnstake(amount: string): void {
  track('unstake', { amount });
}

export function trackNFTPurchase(
  collection: string,
  tokenId: string,
  price: string,
): void {
  track('nft_purchase', { collection, tokenId, price });
}

export function trackPageView(pageName: string): void {
  track('page_view', { pageName });
}

/**
 * A Jupiter swap handed to the wallet with NO site fee: the one retry after Jupiter's 6014
 * (lib/solana/swap/jupiterFeeRetry.ts), counted so the owner can see whether it still fires.
 * The name only: no coin, amount, route or wallet. Consent-gated like every event here.
 */
export const SITE_FEE_WAIVED_EVENT = 'solana_site_fee_waived';
export function trackSiteFeeWaived(): void {
  track(SITE_FEE_WAIVED_EVENT, {});
}

export function trackWalletConnect(walletName: string): void {
  track('wallet_connect', { walletName });
}

export function trackError(error: unknown, context: string): void {
  // AUDIT R046 M-1: route both message and context through the shared
  // sanitize() from errorReporting.ts so wallet hex / private keys /
  // mnemonics / JWTs / bearer tokens / secret KVs are scrubbed identically
  // across the analytics and error channels.
  const rawMessage = error instanceof Error ? error.message : String(error);
  const message = sanitize(rawMessage) ?? 'Unknown error';
  const cleanContext = sanitize(context) ?? '';
  track('error', { message, context: cleanContext });
}
