import type { CSSProperties } from 'react';
import type { V3Pool } from '../../lib/hyperevm/pools';
import { poolPriceText, tickPriceText } from '../../lib/hyperevm/positions';
import type { Ticks } from '../../lib/hyperevm/pour';

/** Ticks from the price now to either end of the strip: four times the price, or a quarter of it (1.0001^13863 = 4). */
const HALF = 13_863;

/**
 * A range against the price now, on the needle's own scale (components/pour/PriceNeedle.tsx, styles/play.css): the green
 * part is the range, the hand is the price, and a range the price has left turns the scale amber. A tick is the price's
 * logarithm, so equal steps either side are equal percents.
 */
export function RangeStrip({ pool, ticks, testId }: { pool: V3Pool; ticks: Ticks | null; testId?: string }) {
  const at = (tick: number) => Math.max(0, Math.min(1, 0.5 + (tick - pool.tick) / (2 * HALF)));
  const inside = ticks !== null && pool.tick >= ticks.tickLower && pool.tick < ticks.tickUpper;
  const lower = ticks && tickPriceText(pool, ticks.tickLower);
  const upper = ticks && tickPriceText(pool, ticks.tickUpper);
  return (
    <div className="needle" data-testid={testId} data-off={ticks && !inside ? '' : undefined} data-blank={ticks ? undefined : ''}>
      <div className="needle-top">
        <span className="needle-price">1 {pool.token0.symbol} = {poolPriceText(pool)} {pool.token1.symbol}</span>
        {ticks && (
          <span className="text-white/75 text-[12.5px] text-right [overflow-wrap:anywhere]" data-testid={testId && `${testId}-range`}>
            {lower === '0' && upper === '∞' ? 'Range: every price' : `Range: ${lower} to ${upper}`}
          </span>
        )}
      </div>
      <div className="needle-scale" aria-hidden="true" style={{ '--lo': ticks ? at(ticks.tickLower) : 0, '--hi': ticks ? at(ticks.tickUpper) : 0, '--at': 0.5 } as CSSProperties}>
        <i className="needle-band" />
        <i className="needle-hand" />
      </div>
    </div>
  );
}
