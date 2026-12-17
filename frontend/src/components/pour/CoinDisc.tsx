import type { CSSProperties } from 'react';
import { pourHues } from '../../lib/pour/pourMath';

/** A coin as the tank draws it: its picture, or its first letter on the colour of its water. Decoration: the ticker is said beside it. */
export function CoinDisc({ symbol, logo }: { symbol: string; logo?: string | null }) {
  return (
    <span className="coin-disc" aria-hidden="true" style={{ '--hue': pourHues(symbol, symbol).a } as CSSProperties}>
      {logo ? <img src={logo} alt="" draggable={false} /> : symbol.replace(/^\$/, '').charAt(0).toUpperCase()}
    </span>
  );
}
