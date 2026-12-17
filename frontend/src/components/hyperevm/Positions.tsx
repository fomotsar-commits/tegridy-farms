import { useState } from 'react';
import type { HyperEvmToken, HyperEvmVenue } from '../../lib/chains/hyperEvm';
import { amountText } from '../../lib/hyperevm/format';
import { feeTierText, pairName } from '../../lib/hyperevm/pools';
import { isWhype, type PositionsRead, type V3PositionView } from '../../lib/hyperevm/positions';
import { CardArt } from '../ui/CardArt';
import { SheetCard, SheetRow } from '../ui/SheetCard';
import { Stat, StatGrid, Tell } from '../ui/Tell';
import { ConnectHyperEvm } from './ConnectHyperEvm';
import { RangeStrip } from './RangeStrip';
import { sending, type FormSend } from './formSend';
import { SendStatus } from './parts';
import { positionStep } from './positionStep';

const PRESS = 'min-h-[44px] px-4 text-[13px]';

/** The wallet's positions in our pools: what each holds, what it has earned, Add more, Take out and Collect. */
export function Positions({ venue, read, send, onAdd, onOut, onDone }: {
  venue: HyperEvmVenue;
  read: PositionsRead | null;
  /** The sender, as the row of one position sees it. */
  send: (id: string) => FormSend;
  onAdd: (position: V3PositionView) => void;
  onOut: (position: V3PositionView) => void;
  onDone: () => void;
}) {
  const connected = send('').isConnected;
  return (
    <SheetCard title="Your positions" testId="lp-positions" art={<CardArt pageId="liquidity" idx={2} />}>
      {!connected && <ConnectHyperEvm className={`btn-secondary ${PRESS}`} />}
      {connected && read === null && <p role="status">Reading your positions…</p>}
      {connected && read && !read.ok && (
        <div role="status">
          <Tell tone="warn" short="Your positions were not read">
            <p>Your positions could not be read just now. They are still yours, in your wallet. This page keeps trying.</p>
          </Tell>
        </div>
      )}
      {connected && read?.ok && read.positions.length === 0 && <p role="status" data-testid="lp-positions-none">None on HyperEVM yet.</p>}
      {connected && read?.ok && read.positions.length > 0 && (
        <ul className="space-y-4">
          {read.positions.map((p) => (
            <PositionRow key={p.tokenId.toString()} venue={venue} position={p} send={send(`position:${p.tokenId}`)} onAdd={() => onAdd(p)} onOut={() => onOut(p)} onDone={onDone} />
          ))}
        </ul>
      )}
      {connected && read?.ok && (
        <>
          {read.closed > 0 && <Tell short={`${read.closed} emptied, not shown`}><p>The NFT stays in your wallet, with nothing in it.</p></Tell>}
          {read.unlisted > 0 && <Tell tone="warn" short={`${read.unlisted} more in pools of coins this site does not list`}><p>They are still yours, in your wallet. This page only reads pools whose coins it knows.</p></Tell>}
          {read.more > 0 && <Tell tone="warn" short={`${read.more} more not shown`}><p>This list holds a wallet&apos;s first positions only. The rest are still in your wallet.</p></Tell>}
        </>
      )}
    </SheetCard>
  );
}

function PositionRow({ venue, position: pos, send, onAdd, onOut, onDone }: { venue: HyperEvmVenue; position: V3PositionView; send: FormSend; onAdd: () => void; onOut: () => void; onDone: () => void }) {
  const [collecting, setCollecting] = useState(false);
  const [hype, setHype] = useState(true);
  const { token0: t0, token1: t1 } = pos.pool;
  const hasWhype = isWhype(t0) || isWhype(t1);
  const owedKnown = pos.owed0 !== null && pos.owed1 !== null;
  const hasFees = owedKnown && (pos.owed0! > 0n || pos.owed1! > 0n);
  const busy = sending(send.state);
  const working = busy || !!send.elsewhere;
  const out = (t: HyperEvmToken) => (hype && isWhype(t) ? 'HYPE' : t.symbol);
  const name = `${pairName(pos.pool)} ${feeTierText(pos.pool.fee)}`;
  const owed = (v: bigint | null, t: HyperEvmToken) => (v === null ? 'not read' : amountText(v, t.decimals));

  const collect = async () => {
    if (!send.address) return;
    const ok = await send.run([positionStep({ venue, position: pos, action: { kind: 'collect' }, recipient: send.address, hype: hype && hasWhype })]);
    if (ok) {
      setCollecting(false);
      onDone();
    }
  };

  return (
    <li data-testid="lp-position" className="space-y-2">
      <p className="text-white font-semibold text-[15px]">{name} <span className="text-white/70 font-normal">#{pos.tokenId.toString()}</span></p>
      {pos.liquidity === 0n ? (
        <Tell tone="warn" short="Emptied: fees left to collect" />
      ) : pos.inRange ? (
        <Tell tone="good" short="In range: earning" />
      ) : (
        <Tell tone="warn" short="Out of range: not earning"><p>It holds one coin only, and earns nothing until the price comes back into its range.</p></Tell>
      )}
      <RangeStrip pool={pos.pool} ticks={pos} />
      <StatGrid>
        <Stat label={t0.symbol} value={amountText(pos.amount0, t0.decimals)} />
        <Stat label={t1.symbol} value={amountText(pos.amount1, t1.decimals)} />
        <Stat label={`${t0.symbol} fees`} value={owed(pos.owed0, t0)} tone={hasFees ? 'good' : undefined} />
        <Stat label={`${t1.symbol} fees`} value={owed(pos.owed1, t1)} tone={hasFees ? 'good' : undefined} />
      </StatGrid>
      {send.onChain ? (
        <div className="flex flex-wrap gap-2">
          <button type="button" className={`btn-primary ${PRESS}`} disabled={working} onClick={onAdd} aria-label={`Add more to #${pos.tokenId}`}>Add more</button>
          {pos.liquidity > 0n && <button type="button" className={`btn-secondary ${PRESS}`} disabled={working} onClick={onOut} aria-label={`Take out of #${pos.tokenId}`}>Take out</button>}
          <button type="button" className={`btn-secondary ${PRESS} disabled:opacity-40`} disabled={!hasFees || working} onClick={() => setCollecting(true)}>Collect fees</button>
        </div>
      ) : (
        <button type="button" className={`btn-secondary ${PRESS}`} onClick={() => void send.switchToHyperEvm()}>Switch wallet to HyperEVM</button>
      )}
      {collecting && (
        <div className="space-y-1" data-testid="hyperevm-collect">
          <SheetRow label="You collect" value={`${amountText(pos.owed0 ?? 0n, t0.decimals)} ${out(t0)} + ${amountText(pos.owed1 ?? 0n, t1.decimals)} ${out(t1)}`} />
          {hasWhype && (
            <label className="flex items-center gap-3 text-white/85 text-[13px] min-h-[44px]">
              <input type="checkbox" className="w-5 h-5" checked={hype} disabled={busy} onChange={(e) => setHype(e.target.checked)} /> Receive HYPE, not WHYPE
            </label>
          )}
          <Tell short="Signed to our position manager"><p className="font-mono break-all">{venue.positionManager}</p></Tell>
          <div className="flex gap-2">
            <button type="button" className={`btn-secondary ${PRESS}`} onClick={() => setCollecting(false)} disabled={busy}>Back</button>
            <button type="button" className={`btn-primary ${PRESS}`} onClick={() => void collect()} disabled={working || !send.onChain || !hasFees}>Collect</button>
          </div>
        </div>
      )}
      <SendStatus state={send.state} />
    </li>
  );
}
