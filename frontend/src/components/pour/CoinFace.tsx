import { useState } from 'react';

/**
 * What fills a coin's disc: its picture, or its first letter when it has none or the picture does not load. A copy of
 * a known coin is named "fake SOY" (identity.ts, pairView.ts, hyperevm/coins.ts) and always keeps its letter: whoever
 * made the copy gave it the real coin's picture too.
 */
export function CoinFace({ symbol, logo }: { symbol: string; logo?: string | null }) {
  const [failed, setFailed] = useState<string | null>(null);
  if (logo && failed !== logo && !symbol.startsWith('fake ')) {
    return <img src={logo} alt="" draggable={false} referrerPolicy="no-referrer" onError={() => setFailed(logo)} />;
  }
  return <>{symbol.replace(/^\$/, '').charAt(0).toUpperCase()}</>;
}
