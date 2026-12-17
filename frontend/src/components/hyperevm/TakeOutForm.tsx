import { useId, useRef, useState, type CSSProperties } from 'react';
import { hyperEvmAddressUrl, type HyperEvmToken, type HyperEvmVenue } from '../../lib/chains/hyperEvm';
import { amountText, bpsText } from '../../lib/hyperevm/format';
import { feeTierText, pairName } from '../../lib/hyperevm/pools';
import { isWhype, type PositionsRead, type V3PositionView } from '../../lib/hyperevm/positions';
import { pourHues } from '../../lib/pour/pourMath';
import { HoldButton } from '../HoldButton';
import { TOGGLE_CLS } from '../solana/curve/uiFormat';
import { SheetRow } from '../ui/SheetCard';
import { Stat, StatGrid, Tell } from '../ui/Tell';
import { ConnectHyperEvm } from './ConnectHyperEvm';
import { RangeStrip } from './RangeStrip';
import { sending, type FormSend } from './formSend';
import { SendStatus } from './parts';
import { SLIPPAGE_BPS, positionStep } from './positionStep';
import { CTA } from './styles';

const PARTS = [25, 50, 100] as const;

/** Take a part of a position out, with its fees, back to the wallet: which position, how much, then the hold. */
export function TakeOutForm({ venue, read, pick, send, onDone }: {
  venue: HyperEvmVenue;
  read: PositionsRead | null;
  /** The position this form opens on, from the list. */
  pick?: V3PositionView;
  send: FormSend;
  onDone: () => void;
}) {
  const group = useId();
  const [chosen, setChosen] = useState<bigint | null>(pick?.tokenId ?? null);
  const [pct, setPct] = useState<number | null>(null);
  const [hype, setHype] = useState(true);
  const [out, setOut] = useState<{ hash: string | null } | null>(null);
  const lines = useRef<HTMLDivElement | null>(null);
  const busy = sending(send.state);
  const doneHash = send.state.kind === 'done' ? send.state.hash : null;
  if (out && doneHash && out.hash !== doneHash) setOut({ hash: doneHash });

  // An emptied position has only its fees left, and Collect in "Your positions" takes those.
  const held = read?.ok ? read.positions.filter((p) => p.liquidity > 0n) : [];
  const pos = held.find((p) => p.tokenId === chosen) ?? (chosen === null ? held[0] : undefined);

  if (!send.isConnected) return <ConnectHyperEvm className={CTA} />;
  if (out) {
    return (
      <div className="space-y-2" data-testid="hyperevm-out-landed">
        <p role="status" className="text-emerald-300 text-[15px] font-bold">Out, and in your wallet.</p>
        {out.hash && <SendStatus state={{ kind: 'done', hash: out.hash as `0x${string}` }} />}
        <button type="button" className="btn-secondary min-h-[44px] px-4 text-[13px]" onClick={() => { setOut(null); setChosen(null); }}>Take out more</button>
      </div>
    );
  }
  if (read === null) return <p role="status">Reading your positions…</p>;
  if (!read.ok) return <Tell tone="warn" short="Your positions were not read"><p>They are still yours, in your wallet. This page keeps trying.</p></Tell>;
  if (!pos) return <p role="status">{held.length === 0 ? 'You have nothing to take out here.' : 'That position is empty now.'}</p>;

  const { token0: t0, token1: t1 } = pos.pool;
  const hasWhype = isWhype(t0) || isWhype(t1);
  const name = (t: HyperEvmToken) => (hype && isWhype(t) ? 'HYPE' : t.symbol);
  const part = (amount: bigint) => (pct === null ? 0n : (amount * BigInt(pct)) / 100n);

  const go = async () => {
    if (pct === null || !send.address) return;
    const ok = await send.run([positionStep({ venue, position: pos, action: { kind: 'remove', pct }, recipient: send.address, hype: hype && hasWhype })]);
    if (ok) {
      setPct(null);
      setOut({ hash: null });
      onDone();
    }
  };

  return (
    <div className="space-y-3" data-testid="hyperevm-out">
      <div className="coin-chips" role="radiogroup" aria-label="Position">
        {held.map((p) => (
          <label key={p.tokenId.toString()} className="coin-chip" style={{ '--hue': pourHues(p.pool.token0.symbol, p.pool.token1.symbol).a } as CSSProperties}>
            <input type="radio" name={`${group}-position`} checked={p.tokenId === pos.tokenId} disabled={busy} onChange={() => { setChosen(p.tokenId); setPct(null); }} />
            <span className="pl-1">{pairName(p.pool)}</span>
            <span className="opacity-70">{feeTierText(p.pool.fee)} · #{p.tokenId.toString()}</span>
          </label>
        ))}
      </div>
      <RangeStrip pool={pos.pool} ticks={pos} />
      <div className="grid grid-cols-3 gap-1.5" role="group" aria-label="How much to take out">
        {PARTS.map((p) => (
          <button
            key={p} type="button" aria-pressed={pct === p} disabled={busy} onClick={() => setPct(p)} className={`${TOGGLE_CLS} disabled:opacity-50`}
            style={{ background: pct === p ? 'var(--color-stan)' : 'rgba(0,0,0,0.45)', border: `1px solid ${pct === p ? 'var(--color-stan)' : 'rgba(255,255,255,0.12)'}` }}
          >
            {p === 100 ? 'All' : `${p}%`}
          </button>
        ))}
      </div>
      {hasWhype && (
        <label className="flex items-center gap-3 text-white/85 text-[13px] min-h-[44px]">
          <input type="checkbox" className="w-5 h-5" checked={hype} disabled={busy} onChange={(e) => setHype(e.target.checked)} /> Receive HYPE, not WHYPE
        </label>
      )}
      <div ref={lines} className="space-y-1" data-testid="hyperevm-out-lines">
        {pct !== null && (
          <>
            <SheetRow label={`${name(t0)} back`} value={`about ${amountText(part(pos.amount0), t0.decimals)}`} />
            <SheetRow label={`${name(t1)} back`} value={`about ${amountText(part(pos.amount1), t1.decimals)}`} />
            <SheetRow
              label="And its fees"
              value={pos.owed0 !== null && pos.owed1 !== null ? `${amountText(pos.owed0, t0.decimals)} ${name(t0)} + ${amountText(pos.owed1, t1.decimals)} ${name(t1)}` : 'not read; all that is owed comes too'}
            />
          </>
        )}
      </div>
      <StatGrid>
        <Stat label="Price slip" value={bpsText(SLIPPAGE_BPS)}>
          <p>If the price moves more than this before it lands, it is refused: nothing moves but the network fee.</p>
        </Stat>
        <Stat label="Lock" value="none">
          <p>Your position can be taken out at any time, in part or whole. All of its fees come with any part. Once empty, its NFT stays in your wallet with nothing in it.</p>
          <p>
            Signed to our position manager:{' '}
            <a className="font-mono break-all underline underline-offset-2" href={hyperEvmAddressUrl(venue.positionManager)} target="_blank" rel="noopener noreferrer">{venue.positionManager}</a>
          </p>
        </Stat>
      </StatGrid>
      {!send.onChain ? (
        <button type="button" className={CTA} onClick={() => void send.switchToHyperEvm()}>Switch wallet to HyperEVM</button>
      ) : pct === null || send.elsewhere ? (
        <button type="button" className={CTA} disabled>{send.elsewhere ?? 'Pick how much'}</button>
      ) : (
        <HoldButton
          testId="hyperevm-out-send"
          label="Hold to take it out"
          busyLabel={busy ? (send.state.kind === 'wallet' ? 'Confirm in wallet…' : 'Taking it out…') : null}
          className={CTA}
          lines={lines}
          armedFor={[send.address, pos.tokenId, pct, hype].join('|')}
          onHeld={() => void go()}
        />
      )}
      <SendStatus state={send.state} />
    </div>
  );
}
