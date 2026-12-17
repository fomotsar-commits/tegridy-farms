import { CoinDisc } from './CoinDisc';
import { PourTank } from './PourTank';

/** Your part of the pool, full: a little air at the top, so the water reads as water. */
const FULL = 0.86;

/**
 * Taking out, drawn (the other way round from Pour.tsx): your part of the pool stands full, and the water falls to what
 * stays in as you pick how much to take. A picture only: the percent and every amount are the form's own. Each side wears
 * its coin, as the taps do on the way in (a sealed tank draws no taps).
 */
export function DrainTank({ a, b, out, testId }: {
  a: { symbol: string; logo?: string | null };
  b: { symbol: string; logo?: string | null };
  /** The part picked to take out, 0 to 1. */
  out: number;
  testId?: string;
}) {
  const level = FULL * (1 - Math.max(0, Math.min(1, out)));
  const side = (c: { symbol: string; logo?: string | null }) => ({ ...c, level, max: 1, canPour: false, amount: '' });
  return (
    <div className="drain">
      <PourTank a={side(a)} b={side(b)} gate="open" sealed testId={testId} />
      <CoinDisc symbol={a.symbol} logo={a.logo} />
      <CoinDisc symbol={b.symbol} logo={b.logo} />
    </div>
  );
}
