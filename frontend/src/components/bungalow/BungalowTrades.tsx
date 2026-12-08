import type { Bungalow } from '../../lib/bungalows';
import { useEffect, useState } from 'react';
import { usePoolTrades, type PoolTrade } from '../../hooks/usePoolTrades';
import { fetchTapeNames, isNamed, type TapeName, type TapeNames } from '../../lib/heat/tapeNames';
import { geckoAsOfLine } from '../../lib/geckoTerminal/edge';
import { printedTier } from '../../lib/heat/heatOracle';

/**
 * The bungalow's trade tape — the last fills on its own pool.
 *
 * The venue's LiveActivity pill is TOWELI-denominated and muted inside a
 * bungalow (AppLayout gates it on `!bungalowIdentity`), so a token-first page
 * showed no sign of life whatsoever. This is the honest replacement: real
 * fills, each linked to its own transaction so any row can be checked.
 *
 * An EMPTY tape after a successful read is a real fact ("no trades came back")
 * and is labelled as such — distinct from the outage line the hook returns when
 * the read itself failed.
 */
export function BungalowTrades({ bungalow }: { bungalow: Bungalow }) {
  const market = bungalow.market ?? null;
  const { trades, isLoading, error, freshness, refresh } = usePoolTrades(
    market?.network ?? null,
    market?.pool ?? null,
  );

  // WAVE SEVEN, element N: THE NAMED TAPE.
  //
  // One request for the whole tape, after the rows are already on screen. The
  // names are an ENRICHMENT, never a precondition: if this never resolves, the
  // rows render exactly as they always did. That is why it is a separate effect
  // and not part of the trades read.
  const [names, setNames] = useState<TapeNames>({});
  const wallets = trades.map((t) => t.wallet).join(',');
  useEffect(() => {
    if (!wallets) return;
    const ac = new AbortController();
    let live = true;
    fetchTapeNames(wallets.split(','), { signal: ac.signal }).then((n) => {
      if (live) setNames(n);
    });
    return () => {
      live = false;
      ac.abort();
    };
    // Keyed on the joined wallet list rather than the trades array: a refresh
    // that returns the same buyers must not re-spend the island's quota.
  }, [wallets]);

  if (!market) return null;
  const asOf = geckoAsOfLine(freshness);

  return (
    <div className="mt-5">
      <div className="flex items-center gap-3 mb-3">
        <p className="text-[10px] uppercase tracking-wider" style={{ color: 'var(--color-kyle)' }}>
          Recent trades
        </p>
        <div className="flex-1" />
        <button
          onClick={refresh}
          disabled={isLoading}
          className="text-[11px] px-3 py-1 rounded border border-white/10 bg-white/5 text-white/70 hover:text-white disabled:opacity-50"
        >
          {isLoading ? 'Reading…' : 'Refresh'}
        </button>
      </div>

      {/* The tape's age, when it is not fresh or is a kept copy (usePoolTrades asks for one). */}
      {!error && trades.length > 0 && asOf && (
        <p className="text-[10px] text-white/55 mb-2" data-testid="trades-as-of">{asOf}</p>
      )}

      {error ? (
        <p className="text-[12px]" style={{ color: '#f0b26b' }}>{error}</p>
      ) : trades.length === 0 ? (
        <p className="text-[12px] text-white/55">
          {isLoading ? 'Reading the tape…' : 'No trades came back for this pool.'}
        </p>
      ) : (
        <div className="overflow-x-auto">
          {/* fx-rooms-tape: the fill under the pointer lights up (styles/fx-rooms.css, computers only). */}
          <table className="fx-rooms-tape w-full text-[12px] min-w-[520px]">
            <thead>
              <tr className="text-white/45 text-[10px] uppercase tracking-wider">
                <th className="text-left font-medium pb-2">Side</th>
                <th className="text-right font-medium pb-2">{bungalow.symbol}</th>
                <th className="text-right font-medium pb-2">Value</th>
                <th className="text-right font-medium pb-2">When</th>
                <th className="text-right font-medium pb-2">Wallet</th>
              </tr>
            </thead>
            <tbody>
              {trades.map((t) => {
                // A row can arrive WITHOUT a handle since answer nine (it
                // carries the cold bit for element P). The tape's law is
                // unchanged: it never paints one. Bound to a const so the
                // narrowing is the compiler's job and not a habit.
                const row = t.wallet ? names[t.wallet] : undefined;
                return (
                  <Row
                    key={t.txHash + t.at}
                    trade={t}
                    network={market.network}
                    name={isNamed(row) ? row : undefined}
                  />
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

/**
 * Per-network tx explorer. The tape started life Solana-only (BAYLA) with
 * solscan hardcoded; the moment the settled EVM doors mounted it, that
 * hardcode became a wrong-chain link on 8 of 10 landings.
 */
type MarketNetwork = NonNullable<Bungalow['market']>['network'];

const TX_EXPLORER: Record<MarketNetwork, { base: string; name: string }> = {
  solana: { base: 'https://solscan.io/tx/', name: 'Solscan' },
  eth: { base: 'https://etherscan.io/tx/', name: 'Etherscan' },
  base: { base: 'https://basescan.org/tx/', name: 'Basescan' },
};

function Row({
  trade,
  network,
  name,
}: {
  trade: PoolTrade;
  network: MarketNetwork;
  name?: TapeName;
}) {
  // The row's own name, or the address it always had. NEVER a placeholder:
  // an un-named row and an un-READ row look identical from here, and only one
  // of those is a fact about the buyer.
  const short = trade.wallet ? `${trade.wallet.slice(0, 4)}…${trade.wallet.slice(-4)}` : 'tx';
  const label = name ? `@${name.xHandle}` : short;

  const isBuy = trade.kind === 'buy';
  const explorer = TX_EXPLORER[network];
  return (
    <tr className="border-t border-white/5">
      <td className="py-1.5">
        <span style={{ color: isBuy ? '#22c55e' : '#ef4444' }}>{isBuy ? 'Buy' : 'Sell'}</span>
      </td>
      <td className="py-1.5 text-right tabular-nums text-white/85">{fmtAmount(trade.tokenAmount)}</td>
      <td className="py-1.5 text-right tabular-nums text-white/85">
        {trade.usd === null ? '—' : `$${trade.usd < 1 ? trade.usd.toFixed(2) : Math.round(trade.usd).toLocaleString()}`}
      </td>
      <td className="py-1.5 text-right text-white/55">{ago(trade.at)}</td>
      <td className="py-1.5 text-right">
        <a
          href={`${explorer.base}${trade.txHash}`}
          target="_blank"
          rel="noopener noreferrer"
          aria-label={
            name
              ? `View transaction on ${explorer.name} (opens in new tab). Buyer @${name.xHandle}${printedTier(name.tier) ? `, ${printedTier(name.tier)}` : ''}${name.days !== null ? `, ${name.days} days held` : ''}.`
              : `View transaction on ${explorer.name} (opens in new tab)`
          }
          className="text-white/55 hover:text-white underline underline-offset-2"
        >
          {label} ↗
        </a>
        {/* TIER AND DAYS, the other two thirds of what a named row carries.
            Beneath the handle rather than beside it: the cell is one column of a
            five-column tape and a single line would either wrap or truncate the
            name, which is the part a reader recognises. Days are the island's
            reckoning, and `null` renders nothing at all rather than a zero. */}
        {name && (
          <span className="block text-white/40 text-[10px] leading-tight">
            {printedTier(name.tier)}
            {name.days !== null && (
              <>
                {printedTier(name.tier) && <> &middot; </>}
                {name.days.toLocaleString('en-US')}d
              </>
            )}
          </span>
        )}
      </td>
    </tr>
  );
}

function fmtAmount(v: number | null): string {
  if (v === null) return '—';
  if (v >= 1_000_000) return `${(v / 1_000_000).toFixed(2)}M`;
  if (v >= 1_000) return `${(v / 1_000).toFixed(1)}k`;
  return v.toFixed(2);
}

/** Relative time. An unparseable stamp renders "—" rather than "Invalid Date". */
function ago(iso: string): string {
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return '—';
  const secs = Math.max(0, Math.round((Date.now() - t) / 1000));
  if (secs < 60) return `${secs}s ago`;
  if (secs < 3600) return `${Math.round(secs / 60)}m ago`;
  if (secs < 86400) return `${Math.round(secs / 3600)}h ago`;
  return `${Math.round(secs / 86400)}d ago`;
}
