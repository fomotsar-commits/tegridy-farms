import { useEffect, useId, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { HYPEREVM_TOKENS, V3_FEE_TIERS, hyperEvmAddressUrl, poolSide, type HyperEvmToken, type HyperEvmVenue } from '../../lib/chains/hyperEvm';
import { readCoins } from '../../lib/hyperevm/coins';
import { amountText, withDeadline } from '../../lib/hyperevm/format';
import { listTx, openTx, openerTerms, parsePrice, poolAt, sortedPair, startSqrtPrice, usingBigBlocks, type PoolAt } from '../../lib/hyperevm/opener';
import { feeTierText, readOpenedStates, type V3Pool } from '../../lib/hyperevm/pools';
import { poolPriceText } from '../../lib/hyperevm/positions';
import { pourHues, type PourState } from '../../lib/pour/pourMath';
import { HoldButton } from '../HoldButton';
import { coinArt } from '../../lib/coinArt';
import { CoinDisc } from '../pour/CoinDisc';
import { Pour } from '../pour/Pour';
import { PriceNeedle } from '../pour/PriceNeedle';
import { inputCls, inputStyle } from '../solana/curve/uiFormat';
import { FinePrint } from '../ui/FinePrint';
import { SheetField, SheetRow } from '../ui/SheetCard';
import { Stat, StatGrid, Tell, type TellTone } from '../ui/Tell';
import { ConnectHyperEvm } from './ConnectHyperEvm';
import { asReader, useBalance, useHyperEvmClient } from './useHyperEvm';
import { sending, type FormSend } from './formSend';
import { CoinLine, SendStatus } from './parts';
import { CTA } from './styles';

const ADDRESS = /^0x[0-9a-fA-F]{40}$/;
/** What a pool can be paired with: HYPE and the two dollar coins (WHYPE is HYPE's pool side). */
const PARTNERS = HYPEREVM_TOKENS.filter((t) => t.isNative || t.symbol !== 'WHYPE');
const HYPE = HYPEREVM_TOKENS.find((t) => t.isNative)!;
const DUAL_BLOCK_DOCS = 'https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/hyperevm/dual-block-architecture';

type CoinRead = { kind: 'none' } | { kind: 'reading' } | { kind: 'bad' } | { kind: 'unread' } | { kind: 'read'; coin: HyperEvmToken };
type Terms = { fee: bigint; treasury: `0x${string}` };
/** Why nothing can be sent: a few words on the button, and the whole of it in a drop-down when there is more to say. */
interface Block { short: string; full?: ReactNode; tone?: TellTone }

/** The opening puts no coin in (the pool opens empty), so its tank stands dry: only the gate moves, under the hold. */
const DRY: PourState = { a: null, b: null, aDecimals: 18, bDecimals: 18, availableA: null, availableB: null, price: null, linked: false, mostBoth: null, match: () => null };
const NO_WATER = { a: 0, b: 0 };

/**
 * Open a pool: paste a coin, pair it with HYPE, USDC or USD₮0, pick the fee and the starting
 * price, and pay the opener's fee (0.23 HYPE, read from the contract with the treasury it pays).
 * The pool opens empty; liquidity is added after, from the pool list. Owner, 2026-11-26: from
 * the wallet's own account, so the wallet needs Hyperliquid's big-block setting on, which the
 * site reads and explains but never switches. A pool someone already opened straight on the
 * factory (off the list) can be listed for the same fee, at its own price, with no big blocks.
 */
export function OpenPoolCard({ venue, opener, pools, send, onAdd, onDone }: {
  venue: HyperEvmVenue; opener: `0x${string}`; pools: readonly V3Pool[] | null; send: FormSend;
  onAdd: (pool: V3Pool) => void; onDone: () => void;
}) {
  const client = useHyperEvmClient();
  const group = useId();
  const [pasted, setPasted] = useState('');
  const [read, setRead] = useState<CoinRead>({ kind: 'none' });
  const [partner, setPartner] = useState<HyperEvmToken>(HYPE);
  const [fee, setFee] = useState(3000);
  const [priceText, setPriceText] = useState('');
  const [terms, setTerms] = useState<Terms | null | 'reading'>('reading');
  const [at, setAt] = useState<PoolAt | 'unread' | 'reading'>('reading');
  const [existing, setExisting] = useState<V3Pool | null | 'reading'>(null);
  const [bigBlocks, setBigBlocks] = useState<boolean | null | 'reading'>(null);
  const [rising, setRising] = useState(false);
  const [landed, setLanded] = useState<{ listed: boolean; hash: string | null } | null>(null);
  const lines = useRef<HTMLDivElement | null>(null);
  const [refresh, setRefresh] = useState(0);
  // Bumped by "Check again": the setting is switched outside the site, so nothing here changes when it is.
  const [bigBlocksAsk, setBigBlocksAsk] = useState(0);
  const hype = useBalance(HYPE, send.address, refresh);
  const coin = read.kind === 'read' ? read.coin : null;
  const sameSide = coin !== null && poolSide(coin).toLowerCase() === poolSide(partner).toLowerCase();

  // The coin, from its own contract.
  useEffect(() => {
    const a = pasted.trim();
    if (!client || !ADDRESS.test(a)) {
      setRead({ kind: 'none' });
      return;
    }
    let live = true;
    setRead({ kind: 'reading' });
    const addr = a as `0x${string}`;
    const unread: CoinRead = { kind: 'unread' };
    // Left out of the map = could not be read (reads.ts), which is not "not a coin".
    void withDeadline(readCoins(asReader(client), [addr]).then((m): CoinRead => {
      const k = addr.toLowerCase();
      if (!m.has(k)) return unread;
      const c = m.get(k);
      return c ? { kind: 'read', coin: c } : { kind: 'bad' };
    }), unread).then((r) => {
      if (live) setRead(r);
    });
    return () => {
      live = false;
    };
  }, [client, pasted]);

  // The opener's own fee, and the treasury it pays.
  useEffect(() => {
    if (!client) return;
    let live = true;
    void withDeadline(openerTerms(asReader(client), opener), null).then((t) => live && setTerms(t));
    return () => {
      live = false;
    };
  }, [client, opener, refresh]);

  // Whether the pool is open already, and if it is, its state so it can be added to or listed.
  useEffect(() => {
    setExisting(null);
    if (!client || !coin || sameSide) {
      setAt('reading');
      return;
    }
    let live = true;
    setAt('reading');
    void withDeadline(poolAt(asReader(client), venue, coin, partner, fee), null).then(async (r) => {
      if (!live) return;
      setAt(r ?? 'unread');
      if (r?.kind !== 'open') return;
      const shown = pools?.find((p) => p.address.toLowerCase() === r.address.toLowerCase());
      if (shown) return setExisting(shown);
      setExisting('reading');
      const [t0, t1] = sortedPair(coin, partner);
      const tier = V3_FEE_TIERS.find((t) => t.fee === fee)!;
      const s = await withDeadline(readOpenedStates(asReader(client), [{ address: r.address, token0: t0, token1: t1, fee, tickSpacing: tier.tickSpacing }]), []);
      if (live) setExisting(s[0] ?? null);
    });
    return () => {
      live = false;
    };
  }, [client, venue, coin, partner, fee, sameSide, pools, refresh]);

  // The wallet's big-block setting.
  useEffect(() => {
    if (!client || !send.address) {
      setBigBlocks(null);
      return;
    }
    let live = true;
    setBigBlocks('reading');
    const request = client.request as unknown as (a: { method: string; params: unknown[] }) => Promise<unknown>;
    void withDeadline(usingBigBlocks(request, send.address), null).then((b) => live && setBigBlocks(b));
    return () => {
      live = false;
    };
  }, [client, send.address, refresh, bigBlocksAsk]);

  const price = useMemo(() => parsePrice(priceText), [priceText]);
  const sqrt = useMemo(() => (coin && !sameSide ? startSqrtPrice(priceText, coin, partner) : null), [coin, sameSide, priceText, partner]);
  const busy = sending(send.state);
  const doneHash = send.state.kind === 'done' ? send.state.hash : null;
  if (landed && doneHash && landed.hash !== doneHash) setLanded({ ...landed, hash: doneHash });
  const t = terms !== 'reading' ? terms : null;
  const short = t !== null && hype !== null && hype < t.fee;
  const pair = coin ? `${coin.symbol} / ${partner.symbol} ${feeTierText(fee)}` : '';
  const isOpen = typeof at === 'object' && at.kind === 'open';
  const onList = isOpen && existing !== null && existing !== 'reading' && !!pools?.some((p) => p.address.toLowerCase() === existing.address.toLowerCase());
  const mode: 'open' | 'list' | 'shown' = !isOpen ? 'open' : onList ? 'shown' : 'list';

  let block: Block | null = null;
  if (!coin) {
    block = read.kind === 'reading' ? { short: 'Reading the coin…' }
      : read.kind === 'bad' ? { short: 'No coin at this address', full: 'This address does not answer as a coin.', tone: 'warn' }
      : read.kind === 'unread' ? { short: 'Coin not read', full: 'Could not read this coin just now. Paste its address again to try once more.', tone: 'warn' }
      : { short: 'Paste a coin’s address' };
  } else if (sameSide) block = { short: 'Pick two different coins' };
  else if (at === 'reading') block = { short: 'Looking for this pool…' };
  else if (at === 'unread') block = { short: 'Pool not read', full: 'Could not read whether this pool is open.', tone: 'warn' };
  else if (mode === 'shown') block = { short: 'This pool is already open' };
  else if (mode === 'list' && existing === 'reading') block = { short: 'Reading the pool…' };
  else if (mode === 'list' && existing === null) block = { short: 'Coins of this pool not read', full: 'This pool is open, but its coins could not be read.', tone: 'warn' };
  else if (mode === 'open' && !price.ok) block = price.why === 'empty' ? { short: 'Set the starting price' } : price.why === 'grouped' ? { short: 'No thousands marks: 1000, not 1,000' } : { short: 'Price: a plain number' };
  else if (mode === 'open' && sqrt === null) block = { short: 'Price out of range', full: 'That price is outside what a pool can hold.', tone: 'warn' };
  else if (terms === 'reading') block = { short: 'Reading the opening fee…' };
  else if (t === null) block = { short: 'Opening fee not read', full: 'Could not read the opening fee just now.', tone: 'warn' };
  else if (t.treasury.toLowerCase() !== venue.treasury.toLowerCase()) block = { short: 'Unknown treasury: nothing can be sent', full: 'This opener pays a treasury the site does not know. Nothing can be sent.', tone: 'bad' };
  else if (mode === 'open' && send.isConnected && send.address && bigBlocks === 'reading') block = { short: 'Reading your big-block setting…' };
  else if (mode === 'open' && send.isConnected && bigBlocks === null) block = { short: 'Big-block setting not read', full: 'Could not read your wallet’s big-block setting just now.', tone: 'warn' };
  else if (mode === 'open' && send.isConnected && bigBlocks === false) {
    block = {
      short: 'Turn on big blocks first',
      tone: 'warn',
      full: (
        <>
          Your wallet needs Hyperliquid’s big-block setting on to open a pool. It is set from the wallet, never through this site: <a className="underline" href={DUAL_BLOCK_DOCS} target="_blank" rel="noopener noreferrer">Hyperliquid’s docs</a>.
        </>
      ),
    };
  } else if (short) block = { short: 'Not enough HYPE', full: `It pays ${amountText(t.fee, 18)} HYPE. This wallet holds ${amountText(hype!, 18)}.`, tone: 'warn' };
  const recheckBigBlocks = mode === 'open' && send.isConnected && !!send.address && (bigBlocks === false || bigBlocks === null);

  const go = async () => {
    // The same blocks as the button's: a wallet switched under a press (say, to one without big blocks) sends nothing.
    if (!coin || !t || block) return;
    let ok = false;
    if (mode === 'open' && sqrt !== null) {
      ok = await send.run([{ label: 'Open the pool', tx: async () => openTx(opener, coin, partner, fee, sqrt, t.fee) }]);
    } else if (mode === 'list' && existing && existing !== 'reading') {
      ok = await send.run([{ label: 'List the pool', tx: async () => listTx(opener, existing.address, t.fee) }]);
    }
    if (ok) {
      setLanded({ listed: mode === 'list', hash: null });
      setRefresh((n) => n + 1);
      onDone();
    }
  };

  const shownPool = existing && existing !== 'reading' ? existing : null;
  const feeText = t === null ? (terms === 'reading' ? 'reading…' : 'not read') : `${amountText(t.fee, 18)} HYPE`;
  const chip = (key: string, on: boolean, label: ReactNode, hue: number, pick: () => void, kind: string) => (
    <label key={key} className="coin-chip" style={{ '--hue': hue } as CSSProperties}>
      <input type="radio" name={`${group}-${kind}`} checked={on} disabled={busy || landed !== null} onChange={pick} />
      {label}
    </label>
  );

  return (
    <div className="space-y-3" data-testid="hyperevm-open">
      {!landed && (
        <>
          <SheetField label="Coin’s contract address">
            {(a11y) => (
              <input
                {...a11y} placeholder="0x…" value={pasted} spellCheck={false} autoComplete="off" disabled={busy}
                onChange={(e) => setPasted(e.target.value)} className={`${inputCls} font-mono disabled:opacity-50`} style={inputStyle} data-testid="hyperevm-open-coin"
              />
            )}
          </SheetField>
          {coin && <CoinLine token={coin} />}
          <div className="coin-chips" role="radiogroup" aria-label="Coin it is paired with">
            {PARTNERS.map((x) => chip(x.address, partner.address === x.address, <><CoinDisc symbol={x.symbol} logo={coinArt('hyperevm', poolSide(x))} /><span>{x.symbol}</span></>, pourHues(x.symbol, x.symbol).a, () => setPartner(x), 'partner'))}
          </div>
          <div className="coin-chips" role="radiogroup" aria-label="Pool fee, of each trade">
            {V3_FEE_TIERS.map((x) => chip(String(x.fee), fee === x.fee, <span className="pl-1">{feeTierText(x.fee)} fee</span>, 44, () => setFee(x.fee), 'fee'))}
          </div>
          {coin && !sameSide && mode === 'open' && (
            <>
              <SheetField label={`Starting price: ${partner.symbol} for 1 ${coin.symbol}`}>
                {(a11y) => (
                  <input
                    {...a11y} inputMode="decimal" placeholder="0.0" value={priceText} spellCheck={false} autoComplete="off" disabled={busy}
                    onChange={(e) => setPriceText(e.target.value)} className={`${inputCls} disabled:opacity-50`} style={inputStyle} data-testid="hyperevm-open-price"
                  />
                )}
              </SheetField>
              <PriceNeedle gap={null} band={0.03} testId="hyperevm-open-needle" price={price.ok ? `1 ${coin.symbol} = ${price.shown} ${partner.symbol}` : 'Type a price to see it here'}>
                <Tell tone="warn" short="Not checked against a market: you set the first price">
                  <p>This page reads no market price for a new coin here. Off the market, traders will trade the pool back to it, and whoever adds to it loses the difference.</p>
                </Tell>
              </PriceNeedle>
            </>
          )}
        </>
      )}

      {isOpen && typeof at === 'object' && at.kind === 'open' && !landed && (
        <div className="space-y-2" data-testid="hyperevm-open-exists">
          {mode === 'shown' && (
            <Tell tone="good" short="Already open, and on the list below">
              <p>This pool is already open, and on the list below. Nothing to pay: add to it.</p>
            </Tell>
          )}
          {mode === 'list' && (
            <Tell tone="warn" short="Open, but not on our list: list it for the same fee">
              <p>Opened straight on the factory, so it is not on the list. Listing it puts it there at this price, for the same fee. Once it is listed, you can add to it.</p>
            </Tell>
          )}
          <StatGrid>
            <Stat label="Price now" value={shownPool ? `1 ${shownPool.token0.symbol} = ${poolPriceText(shownPool)} ${shownPool.token1.symbol}` : existing === 'reading' ? 'reading…' : 'not read'}>
              <p>
                Pool:{' '}
                <a className="font-mono break-all underline underline-offset-2" href={hyperEvmAddressUrl(at.address)} target="_blank" rel="noopener noreferrer">{at.address}</a>
              </p>
            </Stat>
          </StatGrid>
          {/* Only a pool on the list: a position in one off it would not show on the site. List it first. */}
          {shownPool && mode === 'shown' && <button type="button" className={CTA} onClick={() => onAdd(shownPool)}>Add to it</button>}
        </div>
      )}

      {(landed || mode !== 'shown') && (
        <Pour
          state={DRY}
          kept={NO_WATER}
          a={{ symbol: coin?.symbol ?? '?', logo: coinArt('hyperevm', coin?.address), amount: 'Empty' }}
          b={{ symbol: partner.symbol, logo: coinArt('hyperevm', poolSide(partner)), amount: 'Empty' }}
          gate={landed ? 'open' : busy ? 'mixing' : rising ? 'rising' : 'shut'}
          onAmounts={() => {}}
          testId="hyperevm-open-tank"
        />
      )}

      {landed ? (
        <div className="space-y-2" data-testid="hyperevm-open-landed">
          <p role="status" className="text-emerald-300 text-[15px] font-bold">{landed.listed ? 'Your pool is on the list.' : 'Your pool is open.'}</p>
          {landed.hash && <SendStatus state={{ kind: 'done', hash: landed.hash as `0x${string}` }} />}
          {shownPool && mode === 'shown' ? (
            <button type="button" className={CTA} onClick={() => onAdd(shownPool)}>Add the coins</button>
          ) : (
            <p role="status">Reading it from the chain…</p>
          )}
          <button type="button" className="btn-secondary min-h-[44px] px-4 text-[13px]" onClick={() => { setLanded(null); setPasted(''); setPriceText(''); }}>Open another</button>
        </div>
      ) : mode !== 'shown' && (
        <>
          <StatGrid>
            <Stat label={mode === 'list' ? 'To list' : 'To open'} value={feeText} unit={t === null ? undefined : 'to the venue'}>
              <p>Paid once to the venue’s treasury Safe by whoever {mode === 'list' ? 'lists' : 'opens'} the pool. It does not come back.</p>
              {t && <p>Treasury Safe (read from the opener): <span className="font-mono [overflow-wrap:anywhere]">{t.treasury}</span></p>}
              <p>Opener: <span className="font-mono [overflow-wrap:anywhere]">{opener}</span></p>
            </Stat>
            {mode === 'open' && (
              <Stat label="It holds" value="nothing yet">
                <p>It opens empty. You add the two coins after that, as a second step.</p>
              </Stat>
            )}
          </StatGrid>
          {mode === 'open' && (
            <Tell tone="warn" short="Until you add, anyone can move its price for free">
              <p>An empty pool’s price can be moved by anyone for free, so check “Price now” before you add.</p>
            </Tell>
          )}

          {block?.full && (
            <Tell tone={block.tone} short={block.short} testId="hyperevm-open-block">
              <p>{block.full}</p>
            </Tell>
          )}
          {recheckBigBlocks && <button type="button" className="btn-secondary min-h-[44px] px-4 text-[13px]" onClick={() => setBigBlocksAsk((n) => n + 1)} data-testid="hyperevm-open-bigblocks-recheck" data-fx-sheen="">Check again</button>}

          <div ref={lines} className="space-y-1" data-testid="hyperevm-open-lines">
            {coin && t && !block && (
              <>
                <SheetRow label={mode === 'list' ? 'List the pool' : 'Pool'} value={pair} />
                {mode === 'open' && price.ok && <SheetRow label="Starting price" value={`1 ${coin.symbol} = ${price.shown} ${partner.symbol}`} />}
                {mode === 'list' && shownPool && <SheetRow label="It keeps its price" value={`1 ${shownPool.token0.symbol} = ${poolPriceText(shownPool)} ${shownPool.token1.symbol}`} />}
                <SheetRow label="You pay the venue" value={`${amountText(t.fee, 18)} HYPE, to the treasury Safe`} />
              </>
            )}
          </div>

          {!send.isConnected ? (
            <ConnectHyperEvm className={CTA} />
          ) : !send.onChain ? (
            <button type="button" className={CTA} onClick={() => void send.switchToHyperEvm()}>Switch wallet to HyperEVM</button>
          ) : (block || send.elsewhere) && !busy ? (
            <button type="button" className={CTA} disabled data-testid="hyperevm-open-off">{block ? block.short : send.elsewhere}</button>
          ) : (
            <HoldButton
              testId="hyperevm-open-send"
              label={mode === 'list' ? 'Hold to list the pool' : 'Hold to open the pool'}
              busyLabel={busy ? (send.state.kind === 'wallet' ? 'Confirm in wallet…' : mode === 'list' ? 'Listing…' : 'Opening…') : null}
              className={CTA}
              lines={lines}
              armedFor={[send.address, mode, coin?.address, partner.address, fee, sqrt, t?.fee].join('|')}
              onPress={(what) => setRising(what === 'begin')}
              onHeld={() => void go()}
            />
          )}
          <SendStatus state={send.state} />
        </>
      )}
      <FinePrint summary="How opening works">
        <p>One transaction to our opener contract: it opens the pool on our Uniswap V3 factory at your starting price, switches the venue’s cut of the pool fee on, and passes the opening fee to the treasury Safe. It has no owner and keeps nothing. A pool someone opened straight on the factory can be listed instead, at the price it has, for the same fee.</p>
        <p>An opening takes about 4.6 million gas. A HyperEVM wallet’s transactions go in fast blocks of 3 million until it switches Hyperliquid’s big-block setting on. That needs an account on Hyperliquid itself, and is set from the wallet, never through this site: <a className="underline" href={DUAL_BLOCK_DOCS} target="_blank" rel="noopener noreferrer">Hyperliquid’s docs</a>. A listing is small and needs nothing.</p>
        <p>A coin off the site’s list shows the ticker it gives itself and its whole address. A ticker copying HYPE, USDC or USD₮0 reads “fake USDC”.</p>
      </FinePrint>
    </div>
  );
}
