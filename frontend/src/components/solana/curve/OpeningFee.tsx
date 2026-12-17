// The opening fee, said plainly: a heading, one line on who gets the money, and how it
// works one press away. The rate shown is the program's own arithmetic (curve/math.ts
// `openingFeeBps`), from the coin's creation time and the chain's clock.

import { FinePrint } from '../../ui/FinePrint';
import { OPENING_FEE_START_BPS, OPENING_FEE_WINDOW_SECS } from '../../../lib/launcher/solana/curve';

/** A fee rate as a short percentage: 50%, 25.5%, 1%, 49.17%. */
export function feePercent(bps: bigint): string {
  const whole = bps / 100n;
  const cents = bps % 100n;
  if (cents === 0n) return `${whole}%`;
  return `${whole}.${cents.toString().padStart(2, '0').replace(/0$/, '')}%`;
}

/** Who gets the fee, from the share of it the coin's creator is paid. */
export function feeGoesTo(creatorFeeShareBps: bigint): string {
  if (creatorFeeShareBps === 5_000n) return "Half goes to the coin's creator, half to the venue.";
  if (creatorFeeShareBps <= 0n) return 'All of it goes to the venue.';
  if (creatorFeeShareBps >= 10_000n) return "All of it goes to the coin's creator.";
  return `${feePercent(creatorFeeShareBps)} of it goes to the coin's creator, ${feePercent(10_000n - creatorFeeShareBps)} to the venue.`;
}

/** On a creator's own opening buy: how much of its fee comes back to them, from the creator share. */
export function creatorGetsBack(creatorFeeShareBps: bigint): string {
  if (creatorFeeShareBps === 5_000n) return "Half of it comes back to you, the coin's creator.";
  if (creatorFeeShareBps <= 0n) return 'None of it comes back to you: it all goes to the venue.';
  if (creatorFeeShareBps >= 10_000n) return "All of it comes back to you, the coin's creator.";
  return `${feePercent(creatorFeeShareBps)} of it comes back to you, the coin's creator.`;
}

function HowItWorks({ tradeFeeBps }: { tradeFeeBps: bigint }) {
  return (
    <FinePrint summary="How the opening fee works">
      <p>
        It starts at {feePercent(OPENING_FEE_START_BPS)} the second a coin is created and falls a little every second, to
        the plain {feePercent(tradeFeeBps)} at {OPENING_FEE_WINDOW_SECS.toString()} seconds. The program times it from the
        coin's creation by the chain's own clock, so no buyer picks their own start.
      </p>
      <p>
        A quote here uses the fee at the moment this page last read the chain. A buy that lands later pays a lower fee,
        never a higher one.
      </p>
      <p>Selling never pays it. A sell pays the plain {feePercent(tradeFeeBps)} at every moment.</p>
      <p>It is there to make buying in a coin's first seconds, before most people can see it, expensive.</p>
    </FinePrint>
  );
}

/**
 * On a live coin, while its first minute runs: what a buy pays now. Renders nothing
 * once the fee is the plain trade fee.
 */
export function OpeningFeeNow({
  nowBps,
  tradeFeeBps,
  creatorFeeShareBps,
}: {
  /** The buy fee at the last chain read (`buyFeeBps`). */
  nowBps: bigint;
  tradeFeeBps: bigint;
  creatorFeeShareBps: bigint;
}) {
  if (nowBps <= tradeFeeBps) return null;
  return (
    <div className="space-y-1" data-testid="opening-fee-now">
      <p className="text-amber-300/90 font-medium">Opening fee: {feePercent(nowBps)} right now</p>
      <p className="text-white/70">
        A buy in a coin's first minute pays a fee that falls from {feePercent(OPENING_FEE_START_BPS)} to{' '}
        {feePercent(tradeFeeBps)}. {feeGoesTo(creatorFeeShareBps)}
      </p>
      <HowItWorks tradeFeeBps={tradeFeeBps} />
    </div>
  );
}

/** For a coin about to be created: the terms every launch opens with. */
export function OpeningFeeTerms({ tradeFeeBps, creatorFeeShareBps }: { tradeFeeBps: bigint; creatorFeeShareBps: bigint }) {
  return (
    <div className="space-y-1" data-testid="opening-fee-terms">
      <p className="text-white font-medium">
        Opening fee: {feePercent(OPENING_FEE_START_BPS)}, falling to {feePercent(tradeFeeBps)} in a minute
      </p>
      <p className="text-white/70">
        Buys in a coin's first minute pay it, the creator's own opening buy included. {feeGoesTo(creatorFeeShareBps)}
      </p>
      <HowItWorks tradeFeeBps={tradeFeeBps} />
    </div>
  );
}
