import { useState } from 'react';
import { fetchHeat, isSupportedHeatAddress } from '../../lib/heat/heatClient';
import { printedTier, type HeatReading } from '../../lib/heat/heatOracle';
import { CardArt } from '../ui/CardArt';
import { FinePrint } from '../ui/FinePrint';
import { Tell } from '../ui/Tell';
import { HEAT_WORDS } from '../../lib/arrival';

/**
 * "Check your heat" on a room's farm: one address in, the island oracle's reading out,
 * read-only, through heatClient's proxy like every heat surface. An unreachable oracle is
 * an error ("the island is quiet"), never cold or zero: "we could not ask" is not "you are cold".
 */
export function HeatCard({ defaultAddress }: { defaultAddress?: string }) {
  const [address, setAddress] = useState(defaultAddress ?? '');
  // R007 Pattern A (store the previous prop, adjust during render): when a
  // wallet connects after mount, its address becomes the input's new default
  // without an effect and without clobbering an address the user typed over
  // an EMPTY default.
  const [lastDefault, setLastDefault] = useState(defaultAddress);
  if (defaultAddress !== lastDefault) {
    setLastDefault(defaultAddress);
    if (defaultAddress) setAddress(defaultAddress);
  }
  const [reading, setReading] = useState<HeatReading | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  const supported = isSupportedHeatAddress(address);

  const check = async () => {
    if (!supported || loading) return;
    setLoading(true);
    setError(null);
    setReading(null);
    try {
      setReading(await fetchHeat(address.trim()));
    } catch {
      setError('The Island is quiet: the oracle could not be read. An outage, not a zero.');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="fx-rise relative isolate mt-6 rounded-2xl p-6" data-heat-card="" style={{ background: 'rgba(4,9,18,0.72)', border: '1px solid var(--color-purple-25)' }}>
      <CardArt pageId="bungalow-heat-card" idx={0} />
      {/* The kicker is the card's one heading now; one line under it, the rest folded below. */}
      <h2 className="heading-luxury text-xl text-white mb-1">Check your heat</h2>
      <p className="text-white/70 text-[12px] mb-3">
        Give the Island an address: it answers with what you held.
      </p>
      <div className="flex flex-wrap items-center gap-2">
        <input
          id="bungalow-heat-address"
          aria-label="Wallet address"
          type="text"
          value={address}
          onChange={(e) => setAddress(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Enter') void check(); }}
          placeholder="Solana or 0x… wallet address"
          spellCheck={false}
          autoComplete="off"
          className="flex-1 min-w-[260px] rounded-lg px-3 py-2.5 text-[13px] font-mono text-white placeholder:text-white/60 focus:outline-none focus-visible:ring-2 focus-visible:ring-[#4CAF50]"
          style={{ background: 'rgba(0,0,0,0.6)', border: '1px solid var(--color-purple-25)' }}
        />
        <button
          type="button"
          onClick={() => void check()}
          disabled={!supported || loading}
          className="btn-secondary px-5 py-2.5 text-[13px] disabled:opacity-50 disabled:cursor-not-allowed"
        >
          {loading ? 'Asking the Island…' : 'Check heat'}
        </button>
      </div>
      {address.trim() !== '' && !supported && (
        <p className="text-white/50 text-[11px] mt-2">Enter a full Solana address or a 0x… Ethereum/Base address.</p>
      )}
      {error && (
        <Tell tone="warn" className="mt-3" short="Island not read: an outage, not a zero">{error}</Tell>
      )}
      <FinePrint className="mt-1">
        <p>Time held is what counts. Give the Island an address and it answers with what you held.</p>
      </FinePrint>
      {reading && (
        <div className="mt-3 flex flex-wrap items-center gap-x-5 gap-y-1 text-[13px]">
          <span className="text-white">
            <span className="text-white/60">Heat:</span>{' '}
            <strong className="fx-rooms-live">{reading.degrees.toLocaleString(undefined, { maximumFractionDigits: 1 })}°</strong>
          </span>
          {/* Never the word Drifter (island answer twenty-six): under Observer, where the clock starts. */}
          <span className="text-white">
            {printedTier(reading.tier) ? (
              <>
                <span className="text-white/60">Standing:</span> <strong>{printedTier(reading.tier)}</strong>
              </>
            ) : (
              HEAT_WORDS.noTier
            )}
          </span>
          <span className="text-white/80">
            {reading.isCold
              ? 'Cold. The Island has no held-time rows for this wallet yet.'
              : `${reading.tokenCount} held token${reading.tokenCount === 1 ? '' : 's'}${reading.heldSinceUnix ? ` · holding since ${new Date(reading.heldSinceUnix * 1000).toLocaleDateString()}` : ''}`}
          </span>
        </div>
      )}
    </div>
  );
}
