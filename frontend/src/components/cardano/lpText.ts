import type { TellTone } from '../ui/Tell';
import { parseCoinInput } from '../../lib/cardano/coinInput';
import { formatAda, formatAmount, LOVELACE_DECIMALS } from '../../lib/cardano/format';
import { feePercentText, type PoolState } from '../../lib/cardano/minswapV2';
import type { CoinLabel } from '../../lib/cardano/orderWatch';
import { lpCancelInFlight, type LpOrderNote, type LpOrderStatus } from '../../lib/cardano/ownPools/lpWatch';

// The words of the Cardano pools page: pure, so its component files export only components.

/** The owner's ruling (2026-10-25), shown before the record exists; once it does, the record's (held to the chain's at build). */
export const PLANNED_OPENING_FEE = 73_000_000n;
export const EXPIRED_POLLS = 2;
export const NETWORK_FEE_NOTE = 'Set by the transaction’s size. It goes to Cardano’s fee pot, paid out to stake pools, stakers and the treasury.';

export function pct(ppm: bigint): string {
  return `${(Number(ppm) / 10_000).toFixed(4).replace(/\.?0+$/, '')}%`;
}

export function coinText(n: bigint, label: CoinLabel): string {
  return `${formatAmount(n, label.decimals)} ${label.ticker ?? 'units'}`;
}

/** LP tokens are whole units, in the hundreds of millions: grouped, so they can be read. */
export const grouped = (n: bigint) => n.toLocaleString('en-US');
export const lpText = (n: bigint) => `${grouped(n)} LP tokens`;

/** The first price two amounts make, in ADA for one coin. */
export function adaPrice(ada: bigint, coin: bigint, decimals: number): string {
  const v = Number(ada) / 10 ** LOVELACE_DECIMALS / (Number(coin) / 10 ** decimals);
  if (!Number.isFinite(v) || v <= 0) return '–';
  return v >= 1000 ? v.toLocaleString('en-US', { maximumFractionDigits: 0 }) : v.toLocaleString('en-US', { maximumSignificantDigits: 4, maximumFractionDigits: 20 });
}

/** The coin as its whole id (coinInput.ts); a bare policy id is that policy's coin with no name. */
export function parseCoinId(text: string): { policyId: string; assetName: string } | null {
  const c = parseCoinInput(text);
  if (c?.kind === 'coin') return { policyId: c.policyId, assetName: c.assetName };
  return c?.kind === 'policy' && c.name === undefined ? { policyId: c.policyId, assetName: '' } : null;
}

/** THIS pool's rates, read from its datum: its trade fee each way, and the venue's share of it. */
export function poolRates(pool: PoolState): { short: string; full: string } {
  const same = pool.feeANumerator === pool.feeBNumerator;
  const fee = same ? feePercentText(pool.feeANumerator) : `${feePercentText(pool.feeANumerator)} selling ADA, ${feePercentText(pool.feeBNumerator)} buying it`;
  const share = pool.feeSharingNumerator;
  return share === null
    ? { short: `${fee} fee, all of it to the LPs`, full: 'Of each trade, split by share of the pool. The venue’s share is not switched on for this pool.' }
    : { short: `${fee} fee, the venue keeps ${Number(share) / 100}% of it`, full: 'Of each trade. The LPs get the rest, split by share of the pool.' };
}

export interface StatusWords {
  short: string;
  full?: string;
  tone: TellTone;
  /** Nothing more can happen to it: it is followed no longer, and can be cleared. */
  final: boolean;
}

/** Where an order or an opening stands. */
export function statusWords(s: LpOrderStatus | undefined, note: LpOrderNote, expiredPolls: number, now: number): StatusWords {
  if (!s) return { short: 'Reading…', tone: 'info', final: false };
  if (s.kind === 'placed' && lpCancelInFlight(note, now)) return { short: 'Cancel sent', full: 'Your coins come back to your wallet when it lands.', tone: 'info', final: false };
  if (s.kind === 'returned' && note.cancel?.txHash === s.fillTx) return { short: 'Returned: you cancelled it', full: 'All of it came back to your wallet, less the network fee.', tone: 'good', final: true };
  switch (s.kind) {
    case 'not-seen':
      return note.submitted
        ? { short: 'Sent. The chain has not shown it yet', tone: 'info', final: false }
        : { short: 'Not seen on the chain yet; it may not have been sent', tone: 'warn', final: false };
    case 'expired':
      return expiredPolls >= EXPIRED_POLLS
        ? { short: 'Never placed. Nothing left your wallet', full: 'It is well past its expiry, so it can no longer land. Safe to try again.', tone: 'warn', final: true }
        : { short: 'Not seen on the chain, and past its expiry', full: 'Checking once more before calling it.', tone: 'warn', final: false };
    case 'placed':
      return { short: `Order placed${s.depth > 0 ? `, ${s.depth} block${s.depth === 1 ? '' : 's'} deep` : ''}`, full: 'Waiting for the venue’s batcher to fill it.', tone: 'info', final: false };
    case 'filled':
      return {
        short: note.kind === 'deposit' ? `Filled: ${lpText(s.lp)}` : `Filled: ${formatAda(s.ada)} and ${coinText(s.token, note.tokenLabel)}`,
        full: 'They came back to your wallet, with your 2 ADA deposit.',
        tone: 'good',
        final: true,
      };
    case 'returned':
      return { short: 'Returned: your coins came back', full: 'If the batcher returned it (the price moved past your minimum), it kept its fee.', tone: 'warn', final: true };
    case 'opened':
      return { short: 'The pool is open', full: 'Your LP tokens are in your wallet.', tone: 'good', final: true };
    case 'spent':
      return { short: 'The order was spent; how is not known here', full: 'This page could not tell how. Your wallet shows what arrived.', tone: 'warn', final: true };
    case 'unknown':
      return { short: 'Not read just now. It may well have gone through', full: `The chain could not be read (${s.reason}). This page keeps checking.`, tone: 'warn', final: false };
  }
}
