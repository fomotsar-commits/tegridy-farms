// Polyfill MUST load before any @solana/* import, the same rule as SolanaProviders.
import '../../../lib/solanaPolyfill';
import { Suspense, lazy, useCallback, useMemo, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { useConnection } from '@solana/wallet-adapter-react';
import { PublicKey } from '@solana/web3.js';
import { SolanaProviders } from '../SolanaProviders';
import { browserRpc, type SolanaRpc } from '../../../lib/launcher/solana/curve/rpc';
import { lpWriteMode, type LpWriteMode } from '../../../lib/launcher/solana/lpWriteFlag';
import { lpFetch } from '../../../lib/solana/lp/readFetch';
import { listedOutsidePrice, readOutsidePrice, type OutsidePrice } from '../../../lib/solana/lp/outsidePrice';
import { noteResponse } from '../../../lib/solana/lp/rpcBudget';
import { parseMintInput } from '../../../lib/solana/lp/mintInput';
import { siteTokens } from '../../../lib/solana/lp/siteTokens';
import { useActiveBungalowId } from '../../../hooks/useActiveBungalowId';
import { quoteCoin, quotesFor, type QuoteCoin } from '../../../lib/solana/lp/quotes';
import { choosePair, type PairChoice } from '../../../lib/solana/lp/outsideCoin';
import { WSOL_MINT } from '../../../lib/solana/lp/mints';
import { BAYLA_MINT } from '../../../lib/solana/lp/tokenSafety';
import { RANGE_PROGRAM_ID } from '../../../lib/solana/clmm/program';
import { ownPoolPrograms } from '../../../lib/solana/lp/ownPools';
import { readFeeTiers, readFreezeAuthority, readPairPools, readWalletPositions, type MintFreeze, type Read, type RangePool, type WalletPositionsRead } from '../../../lib/solana/clmm/read';
import { freezeWarning, readTokenSafety, type TokenSafety } from '../../../lib/solana/lp/tokenSafety';
import { siteNamed, tokenTicker } from '../../../lib/solana/lp/identity';
import type { AmmConfigView } from '../../../lib/solana/clmm/program';
import { feePaidIn, feeSplit, poolFeeCeiling } from '../../../lib/solana/clmm/feeText';
import { RANGE_OPENING_FEE_TEXT, rangeVenueEarns } from '../../../lib/solana/clmm/venueEarns';
import { browserRoomReaders, type RoomReaders } from '../../../lib/solana/clmm/roomRead';
import { pairOf, priceAtSqrt, type Pair } from '../../../lib/solana/clmm/rangeMath';
import { CardArt } from '../../ui/CardArt';
import { FinePrint } from '../../ui/FinePrint';
import { CoinRiskNotice } from '../lp/LpDisclosures';
import { withReadCommitment } from '../curve/confirmedRpc';
import { RANGE_PENDING_SCOPE } from '../curve/pendingTrade';
import { PendingTradeCard } from '../curve/PendingTradeCard';
import { Card, Field, Notice, Row } from '../curve/ui';
import { inputCls, inputStyle } from '../curve/uiFormat';
import { useCurveSigner } from '../curve/useCurveSigner';
import { usePendingTrades, type CheckSignature } from '../curve/usePendingTrades';
import type { RangeWriteApi, WriteRpc } from '../curve/ports';
import { RangeCreateCard } from './RangeCreateCard';
import { RangeOpenCard } from './RangeOpenCard';
import { RangePositionsCard } from './RangePositionsCard';
import { loadRangeWriteApi } from './rangeWriteApi';
import { priceText, tokenWord, withTokenLabel, type NamedPair } from './rangeText';
import { useChainRead, useRangeWrites } from './useRangeData';

// The Liquidity Room (a prototype): fetched, with three.js, only when `?room=1` asks for it.
const LiquidityRoom = lazy(() => import('../room/LiquidityRoom'));

/**
 * The Range tab's section: how a range position pays, the pools of one pair (one per fee
 * tier), the range picker and deposit, and the wallet's positions. Everything is read from
 * the range program at the address `clmm/programId.ts` names, over `/api/solrpc`. Writes
 * follow LP's own switch: 'on' opens positions and takes out, 'withdraw-only' only takes
 * out, 'off' fetches no write code at all. `?mint=` picks the token; nothing else is read
 * from the address. The token buttons and the address box write `?mint=`, so a press reads
 * exactly as a link to that token would.
 */
export default function RangeSection() {
  const readers = useMemo(() => browserRangeReaders(withReadCommitment(browserRpc(lpFetch({ what: 'the chain', onResponse: noteResponse })), 'confirmed'), RANGE_PROGRAM_ID), []);
  return (
    <SolanaProviders>
      <RangeInner readers={readers} load={loadRangeWriteApi} mode={lpWriteMode()} />
    </SolanaProviders>
  );
}

/** What the section reads, as one object so a test can answer in its place. */
export interface RangeReaders {
  programId: PublicKey;
  feeTiers(): Promise<Read<AmmConfigView[]>>;
  pairPools(mintA: string, mintB: string, tiers: AmmConfigView[]): Promise<Read<RangePool[]>>;
  walletPositions(owner: string): Promise<Read<WalletPositionsRead>>;
  /** The token's freeze authority, or that the address is not a mint: said where the token is picked. */
  freezeAuthority(mint: string): Promise<Read<MintFreeze>>;
  /** Jupiter's price, refused when it comes through a range pool: the opening's market check. */
  outsidePrice(mint: string, decimals: number, opts?: { fresh?: boolean }): Promise<OutsidePrice>;
  /** Each token's check (tokenSafety.ts), for the ticker every line names it by. */
  tokenSafety(mints: string[]): Promise<Map<string, TokenSafety>>;
  /** What the Liquidity Room reads (roomRead.ts); absent where nothing draws it. */
  room?: RoomReaders;
}

// eslint-disable-next-line react-refresh/only-export-components
export function browserRangeReaders(rpc: SolanaRpc, programId: PublicKey): RangeReaders {
  return {
    programId,
    feeTiers: () => readFeeTiers(rpc, programId),
    pairPools: (a, b, tiers) => readPairPools(rpc, programId, a, b, tiers),
    walletPositions: (owner) => readWalletPositions(rpc, programId, new PublicKey(owner)),
    freezeAuthority: (mint) => readFreezeAuthority(rpc, mint),
    // The shared list first (one read for everyone, api/outside-prices.js); the two quotes for a coin it does not carry and for a fresh read.
    outsidePrice: async (mint, decimals, o) => {
      const jupiter = lpFetch({ what: 'Jupiter' });
      return (o?.fresh ? null : await listedOutsidePrice(mint, jupiter)) ?? readOutsidePrice(mint, decimals, { rpc, programId: ownPoolPrograms([programId.toBase58()]) }, jupiter, undefined, o);
    },
    tokenSafety: (mints) => readTokenSafety(rpc, mints),
    room: browserRoomReaders(rpc, programId),
  };
}

/** The tickers of `mints`, read once each (a ticker does not change), as a Range read. */
const checksOf = (readers: RangeReaders, mints: string[]): Promise<Read<Map<string, TokenSafety>>> =>
  readers.tokenSafety(mints).then((value) => ({ kind: 'ok', value }));

export function RangeInner({ readers, load, mode }: { readers: RangeReaders; load: () => Promise<RangeWriteApi>; mode: LpWriteMode }) {
  const programId = readers.programId;
  const { connection } = useConnection();
  const writeRpc = connection as unknown as WriteRpc;
  const signerState = useCurveSigner();
  const writes = useRangeWrites(mode !== 'off', load);
  const readyApi = writes.status === 'ready' ? writes.api : null;
  const readyCfg = writes.status === 'ready' ? writes.cfg : null;
  const write = useMemo(() => (readyApi && readyCfg ? { api: readyApi, cfg: readyCfg } : null), [readyApi, readyCfg]);

  const [params, setParams] = useSearchParams();
  const raw = params.get('mint');
  // The room is a prototype behind a switch only its link sets: nobody meets it by accident.
  const roomOn = params.get('room') === '1';
  const parsed = raw ? parseMintInput(raw) : null;
  const tokenMint = parsed?.ok ? parsed.mint : BAYLA_MINT;
  // A coin pairs only with the coins ranked above it (quotesFor, as the Pools tab and the pool
  // index). Offered one ranked below it, the pair's token is that other coin and the opening card
  // called both coins by this page's ticker. Only SOL has none above it, and parseMintInput
  // already turns a SOL link away.
  const coins = quotesFor(tokenMint);
  // A link may name the pairing coin too (`&quote=`: the dashboard's range rows open their own
  // pair). While the address names one it wins, so Back to a linked pair opens that pair again; a
  // press takes it out of the address (pickCoin, pickToken), and then the coin picked here is the
  // one. A listed coin the token does not pair with, or none, is the first, SOL.
  const [coinMint, setCoinMint] = useState(coins[0]!.mint);
  const linkedQuote = params.get('quote');
  const chip = coins.find((q) => q.mint === (linkedQuote ?? coinMint));
  // ── Another coin (owner, 2026-12-15: any token with any token) ──
  // A coin off the list goes in the address too (`&quote=`), and is read with this token: where
  // their pool is read (outsideCoin.ts `choosePair`). It is never a chip of its own. `another`:
  // the box is open with no coin from it asked yet. `listedAsk`: a listed coin typed in the box
  // that prices no pool of this token, so its page is where their pool is.
  const linkedMint = linkedQuote !== null && !chip && quoteCoin(linkedQuote) === null ? parseMintInput(linkedQuote) : null;
  const offList = linkedMint?.ok && linkedMint.mint !== tokenMint ? linkedMint.mint : null;
  const [another, setAnother] = useState(false);
  const [listedAsk, setListedAsk] = useState<string | null>(null);
  const asked = offList ?? listedAsk;
  const anotherOn = another || asked !== null;
  // The other coin's box shows what the address asks for, until something else is typed into it.
  const boxFor = `${tokenMint}:${asked ?? ''}`;
  const [coinBox, setCoinBox] = useState<{ for: string; text: string } | null>(null);
  const coinText = coinBox?.for === boxFor ? coinBox.text : (asked ?? '');
  const [coinWhy, setCoinWhy] = useState<string | null>(null);

  const [nonce, setNonce] = useState(0);
  const pairRead = useChainRead(offList ? `pair:${tokenMint}:${offList}` : null, nonce, () => checksOf(readers, [tokenMint, offList!]));
  const pairNow = pairRead.read;
  const choice = useMemo<PairChoice | null>(
    () =>
      listedAsk
        ? { kind: 'there', mint: listedAsk, name: quoteCoin(listedAsk)?.symbol ?? listedAsk }
        : !offList || !pairNow
          ? null
          : pairNow.kind === 'unread'
            ? { kind: 'no', reason: `We could not read that coin just now (${pairNow.detail}). Try again in a moment.` }
            : choiceOf(pairNow.value, tokenMint, offList),
    [listedAsk, offList, pairNow, tokenMint],
  );
  // The coin in use: a chip, or the coin read from Another coin; none while that box waits.
  const coin = useMemo<QuoteCoin | null>(() => (asked ? (choice?.kind === 'here' ? choice.coin : null) : another ? null : (chip ?? coins[0]!)), [asked, choice, another, chip, coins]);
  // One range transaction at a time: each card says when its own is under way.
  const [busyBy, setBusyBy] = useState({ open: false, positions: false });
  const busy = busyBy.open || busyBy.positions;
  const openBusy = useCallback((b: boolean) => setBusyBy((m) => (m.open === b ? m : { ...m, open: b })), []);
  const positionsBusy = useCallback((b: boolean) => setBusyBy((m) => (m.positions === b ? m : { ...m, positions: b })), []);
  const finished = useCallback(() => setNonce((n) => n + 1), []);

  const tiers = useChainRead(`tiers:${programId.toBase58()}`, nonce, () => readers.feeTiers());
  const freeze = useChainRead(`freeze:${tokenMint}`, nonce, () => readers.freezeAuthority(tokenMint));
  const tierList = tiers.read?.kind === 'ok' ? tiers.read.value : null;
  const pools = useChainRead(tierList && coin ? `pools:${tokenMint}:${coin.mint}:${tierList.length}` : null, nonce, () => readers.pairPools(tokenMint, coin!.mint, tierList ?? []));
  const poolList = pools.read?.kind === 'ok' ? pools.read.value : null;
  const [chosen, setChosen] = useState<string | null>(null);
  const pool: RangePool | null = poolList?.find((x) => x.pool.address === chosen) ?? poolList?.[0] ?? null;
  // One object per pool read, so the opening card asks the market price once per pool, not per render.
  const pair: Pair | null = useMemo(() => (pool ? pairOf(pool.pool, coin) : null), [pool, coin]);
  // Every line names the token by its ticker ("fake SOY" for a copy), as the pool screens do.
  const tokenCheck = useChainRead(`check:${tokenMint}`, 0, () => checksOf(readers, [tokenMint]));
  const tokenLabel = tokenTicker(tokenMint, tokenCheck.read?.kind === 'ok' ? tokenCheck.read.value.get(tokenMint) : null);
  const named: NamedPair | null = useMemo(() => (pair ? withTokenLabel(pair, tokenLabel) : null), [pair, tokenLabel]);
  // No pool for the pair yet: it can be opened on fee tier 0, the 1% tier, and only there.
  const openTier = tierList && poolList?.length === 0 ? (tierList.find((t) => t.index === 0) ?? null) : null;
  const tokenDecimals =
    quoteCoin(tokenMint)?.decimals ?? (freeze.read?.kind === 'ok' ? (freeze.read.value.kind === 'mint' ? freeze.read.value.decimals : 'not-a-mint') : freeze.read ? 'unread' : null);
  // The "Open this pool" card shows, so the empty notice points to it (on a phone it is a screen below).
  const canCreate = openTier !== null && tokenDecimals !== 'not-a-mint';

  const owner = signerState.kind === 'disconnected' ? null : signerState.address;
  const positions = useChainRead(owner ? `positions:${owner}` : null, nonce, () => readers.walletPositions(owner!));
  // The positions' tokens and their pools' reward coins, named the same way, in one read.
  const positionMints =
    positions.read?.kind === 'ok'
      ? [...new Set(positions.read.value.positions.flatMap((w) => [...(pairOf(w.pool, w.coin) ? [pairOf(w.pool, w.coin)!.tokenMint] : []), ...w.pool.rewardInfos.filter((r) => r.initialized).map((r) => r.tokenMint)]))].sort()
      : [];
  const positionChecks = useChainRead(positionMints.length ? `checks:${positionMints.join(',')}` : null, 0, () => checksOf(readers, positionMints));
  const nameOf = useCallback(
    (mint: string) => tokenTicker(mint, positionChecks.read?.kind === 'ok' ? positionChecks.read.value.get(mint) : null),
    [positionChecks.read],
  );

  const check = useMemo<CheckSignature | null>(
    () => (write ? (sig, lvbh) => write.api.recheckOutcome(writeRpc, sig, { lastValidBlockHeight: lvbh ?? undefined }) : null),
    [write, writeRpc],
  );
  const pending = usePendingTrades(RANGE_PENDING_SCOPE, check, finished, { live: true });
  const held = pending.notes.length > 0;

  const canOpen = mode === 'on' && write !== null;
  const why =
    mode === 'off'
      ? null
      : writes.status === 'loading'
        ? null
        : writes.status === 'failed'
          ? 'The deposit code did not load. Check your connection and reload the page.'
          : writes.status === 'ready' && !writes.cfg
            ? 'This copy of the site does not send transactions.'
            : null;

  // A pick, of a token or of its pairing coin, is no longer the pair a link named: its `&quote=`
  // goes, or a reload would open the linked pair over the one picked here.
  const pickCoin = (mint: string) => {
    setCoinMint(mint);
    setChosen(null);
    setAnother(false);
    setListedAsk(null);
    setCoinWhy(null);
    if (params.has('quote')) {
      setParams((prev) => {
        const next = new URLSearchParams(prev);
        next.delete('quote');
        return next;
      }, { replace: true });
    }
  };
  // The token: one press for a coin with a room here (a phone has no address to paste), or any
  // coin by its mint address. Both write `?mint=` (BAYLA, the default, leaves the address bare),
  // and a new token starts on its first pairing coin, SOL.
  const roomId = useActiveBungalowId();
  const tokens = useMemo(() => siteTokens(roomId), [roomId]);
  const [typed, setTyped] = useState('');
  const [typedError, setTypedError] = useState<string | null>(null);
  const pickToken = (mint: string) => {
    setTypedError(null);
    setCoinMint(quotesFor(mint)[0]!.mint);
    setChosen(null);
    setAnother(false);
    setListedAsk(null);
    setCoinWhy(null);
    setCoinBox(null);
    setParams((prev) => {
      const next = new URLSearchParams(prev);
      if (mint === BAYLA_MINT) next.delete('mint');
      else next.set('mint', mint);
      next.delete('quote');
      return next;
    });
  };
  const submitTyped = () => {
    const p = parseMintInput(typed);
    if (!p.ok) setTypedError(p.reason);
    else pickToken(p.mint);
  };
  const pressAnother = () => {
    if (anotherOn) return;
    setAnother(true);
    setChosen(null);
  };
  const submitCoin = () => {
    const p = parseMintInput(coinText);
    const m = p.ok ? p.mint : coinText.trim() === WSOL_MINT ? WSOL_MINT : null;
    if (m === null) return setCoinWhy(p.ok ? null : p.reason);
    if (m === tokenMint) return setCoinWhy('That is this token itself. Paste the other coin.');
    // One of this token's own chips (SOL, USDC, …): that chip.
    if (coins.some((q) => q.mint === m)) return pickCoin(m);
    setCoinWhy(null);
    if (m === asked) return finished();
    if (quoteCoin(m)) {
      setListedAsk(m);
      // A coin off the list the address still names would win over this one (`asked`).
      if (params.has('quote')) {
        setParams((prev) => {
          const next = new URLSearchParams(prev);
          next.delete('quote');
          return next;
        }, { replace: true });
      }
      return;
    }
    setListedAsk(null);
    setChosen(null);
    setParams((prev) => {
      const next = new URLSearchParams(prev);
      next.set('quote', m);
      return next;
    });
  };

  return (
    <div className="space-y-4">
      <HowItPays pool={pool} pair={named} />

      {held && write && (
        <PendingTradeCard
          state={pending}
          explorerUrl={(sig) => write.api.explorerTxUrl(sig, write.cfg.cluster)}
          title="Your last range transaction may still be landing"
          testId="range-pending"
          lead={
            <>
              <p>Sent, not confirmed yet. Every range form stays off until it is checked.</p>
              <p className="text-white/70">It may still go through. Sending it again could make you pay twice. Another browser tab does not know about it.</p>
            </>
          }
          describe={(n) => <Row label="What" value={NOTE_WHAT[n.kind as keyof typeof NOTE_WHAT] ?? 'a range transaction'} mono={false} />}
        />
      )}

      <Card title="Pick a pool" testId="range-pools" art={<CardArt pageId="range-pools" idx={1} />}>
        <div className="flex flex-wrap gap-2" role="group" aria-label="Token">
          {tokens.map((t) => (
            <button key={t.mint} type="button" aria-pressed={t.mint === tokenMint} disabled={busy} className={chipCls(t.mint === tokenMint)} onClick={() => pickToken(t.mint)}>
              {t.symbol}
            </button>
          ))}
        </div>
        <form
          className="space-y-2"
          onSubmit={(e) => {
            e.preventDefault();
            submitTyped();
          }}
        >
          {/* The warning on names stays on screen at the field, as on the Pools tab: a copied name is how a fake token gets in. */}
          <Field label="Or any token’s mint address" hint="The token’s address, not its name: anyone can copy a name." error={typedError}>
            {(a11y) => (
              <input
                {...a11y}
                className={`${inputCls} font-mono`}
                style={inputStyle}
                value={typed}
                onChange={(e) => {
                  setTyped(e.target.value);
                  // The refusal was about the text that was there: it does not stay over a new one.
                  setTypedError(null);
                }}
                autoComplete="off"
                spellCheck={false}
                inputMode="text"
              />
            )}
          </Field>
          <button type="submit" disabled={busy} className="btn-secondary min-h-[44px] px-4 text-[12px]">
            Show its pools
          </button>
        </form>
        <Row label="Token" value={tokenLabel ?? tokenMint} mono={tokenLabel === null} />
        {/* A ticker off the site's own list is the coin's claim: its whole address goes with it. */}
        {tokenLabel !== null && !siteNamed(tokenMint) && <Row label="Token address" value={tokenMint} />}
        <TokenFreezeNotice mint={tokenMint} read={freeze.read} />
        {raw && parsed && !parsed.ok && <Notice tone="warn">{`The token in the link is not one this page can read (${parsed.reason}). Showing BAYLA.`}</Notice>}
        {/* This site's own coins, then Another coin: a coin from it is chosen under it, never a chip of its own. */}
        <div className="flex flex-wrap gap-2" role="group" aria-label="Paired with">
          {coins.map((q) => (
            <button
              key={q.mint}
              type="button"
              aria-pressed={!anotherOn && q.mint === coin?.mint}
              disabled={busy}
              className={chipCls(!anotherOn && q.mint === coin?.mint)}
              onClick={() => pickCoin(q.mint)}
            >
              With {q.symbol}
            </button>
          ))}
          <button type="button" aria-pressed={anotherOn} disabled={busy} className={chipCls(anotherOn)} onClick={pressAnother}>
            Another coin
          </button>
        </div>
        {anotherOn && (
          <form
            className="space-y-2"
            data-testid="range-another"
            onSubmit={(e) => {
              e.preventDefault();
              submitCoin();
            }}
          >
            <Field label="The other coin’s mint address" hint="Its address, not its name: anyone can copy a name." error={coinWhy}>
              {(a11y) => (
                <input
                  {...a11y}
                  className={`${inputCls} font-mono`}
                  style={inputStyle}
                  value={coinText}
                  placeholder="Paste its address"
                  onChange={(e) => {
                    setCoinBox({ for: boxFor, text: e.target.value });
                    setCoinWhy(null);
                  }}
                  autoComplete="off"
                  spellCheck={false}
                  inputMode="text"
                />
              )}
            </Field>
            <button type="submit" disabled={busy} className="btn-secondary min-h-[44px] px-4 text-[12px]">
              Use it
            </button>
            <div role="status" className="space-y-2 [overflow-wrap:anywhere]">
              {asked === null || coin ? null : choice === null ? (
                <p className="text-white/70">Reading that coin…</p>
              ) : choice.kind === 'no' ? (
                <Notice tone="warn">{choice.reason}</Notice>
              ) : choice.kind === 'there' ? (
                <div className="space-y-2" data-testid="range-there">
                  <Notice>{`A range pool of these two coins is priced in this token, so it is found and opened from ${choice.name}’s page (${choice.mint}), with this token as the coin it is paired with.`}</Notice>
                  <Link className="btn-primary inline-flex items-center justify-center min-h-[44px] px-4 text-[12px]" to={`/range-pools?mint=${choice.mint}&quote=${tokenMint}`}>
                    {`Go to ${choice.name}’s page`}
                  </Link>
                </div>
              ) : null}
            </div>
          </form>
        )}
        {/* A coin off the list goes by the ticker its own mint claims: its whole address goes with it. */}
        {coin?.outside && <Row label={`${coin.symbol} address`} value={coin.mint} />}
        {/* What the pairing coin adds to the risks (Circle can freeze a pool's USDC), where it is chosen; the review says it again. */}
        {coin && <CoinRiskNotice coin={coin} />}
        {coin === null ? null : tiers.read?.kind === 'unread' || pools.read?.kind === 'unread' ? (
          <div className="space-y-2">
            <Notice tone="warn">The range pools could not be read just now. This does not mean there are none.</Notice>
            <button type="button" className="btn-secondary min-h-[44px] px-4 text-[12px]" onClick={finished}>
              Read again
            </button>
          </div>
        ) : !tierList || !poolList ? (
          <p className="text-white/70">Reading the range pools…</p>
        ) : tierList.length === 0 ? (
          <Notice>The range program has no fee tiers on this network yet, so there is no pool to put liquidity in.</Notice>
        ) : poolList.length === 0 ? (
          <Notice>{`No range pool for ${tokenLabel ?? 'this token'} with ${coin.symbol} yet.${canCreate ? ' Open it below.' : ''}`}</Notice>
        ) : (
          <div className="space-y-2" role="group" aria-label="Pools by fee">
            {poolList.map((x) => {
              const s = feeSplit(x.config, poolFeeCeiling(x.pool, x.config.tradeFeeRate));
              const pr = pairOf(x.pool, coin);
              const on = x.pool.address === pool?.pool.address;
              return (
                <button
                  key={x.pool.address}
                  type="button"
                  aria-pressed={on}
                  disabled={busy}
                  className={`w-full text-left min-h-[44px] rounded-lg border px-3 py-2 ${on ? 'border-emerald-300/70 bg-emerald-400/10' : 'border-white/15 bg-white/5'}`}
                  onClick={() => setChosen(x.pool.address)}
                >
                  <span className="block text-white text-[12px]">{`${s.fee} fee per swap`}</span>
                  <span className="block text-white/60 text-[11px]">{pr ? `Pool price now ${priceText(withTokenLabel(pr, tokenLabel), priceAtSqrt(pr, x.pool.sqrtPriceX64))}` : 'A pair this site does not read'}</span>
                </button>
              );
            })}
          </div>
        )}
        {pools.reading && poolList && <p className="text-white/45 text-[10px]">Reading again…</p>}
        {pool && <Row label="Pool" value={pool.pool.address} />}
      </Card>

      {roomOn && pool && named && readers.room && (
        <Suspense fallback={null}>
          <LiquidityRoom key={pool.pool.address} readers={readers.room} pool={pool} pair={named} positions={positions.read?.kind === 'ok' ? positions.read.value.positions : null} />
        </Suspense>
      )}

      {pool && pair && (
        <RangeOpenCard
          key={pool.pool.address}
          pool={pool}
          pair={pair}
          tokenLabel={tokenLabel}
          canOpen={canOpen}
          why={why}
          write={write}
          rpc={writeRpc}
          programId={programId}
          reads={readers}
          signerState={signerState}
          pending={pending}
          held={held || busyBy.positions}
          onBusy={openBusy}
          onFinished={finished}
        />
      )}

      {canCreate && openTier && coin && (
        <RangeCreateCard
          key={`${tokenMint}:${coin.mint}`}
          tier={openTier}
          tokenMint={tokenMint}
          tokenLabel={tokenLabel}
          tokenDecimals={tokenDecimals === 'unread' ? null : tokenDecimals}
          tokenUnread={tokenDecimals === 'unread'}
          onReadAgain={finished}
          coin={coin}
          canOpen={canOpen}
          why={why}
          write={write}
          rpc={writeRpc}
          programId={programId}
          reads={readers}
          signerState={signerState}
          pending={pending}
          held={held || busyBy.positions}
          onBusy={openBusy}
          onFinished={finished}
        />
      )}

      <RangePositionsCard
        read={positions.read}
        nameOf={nameOf}
        reading={positions.reading}
        onReadAgain={finished}
        signerState={signerState}
        canTake={mode !== 'off' && write !== null}
        write={write}
        rpc={writeRpc}
        programId={programId}
        pending={pending}
        held={held}
        othersBusy={busyBy.open}
        onBusy={positionsBusy}
        onFinished={finished}
      />
    </div>
  );
}

/** `choosePair` from the two coins' checks, read together; a check missing from the read is a read that did not complete. */
function choiceOf(checks: Map<string, TokenSafety>, token: string, other: string): PairChoice {
  const t = checks.get(token);
  const o = checks.get(other);
  return t && o ? choosePair(t, o) : { kind: 'no', reason: 'We could not read that coin just now. Try again in a moment.' };
}

/** A token or pairing-coin button, lit while it is the one picked. */
const chipCls = (on: boolean) =>
  `min-h-[44px] px-3 rounded-lg border text-[12px] ${on ? 'border-emerald-300/70 bg-emerald-400/15 text-white' : 'border-white/15 bg-white/5 text-white/80'}`;

const NOTE_WHAT = {
  'range-open': 'opening a range position',
  'range-remove': 'taking liquidity, fees or rewards out of a range position',
  'range-close': 'closing a range position',
  'range-create': 'opening a range pool and its first position',
} as const;

/**
 * Whether the token's holder can freeze accounts, the pool's vault included, said where the
 * token is picked, as the LP deposit says it: a known coin's own line (USDC: Circle), or the
 * chain's freeze authority. A read that failed is said as that, never as "cannot be frozen".
 */
function TokenFreezeNotice({ mint, read }: { mint: string; read: Read<MintFreeze> | null }) {
  const known = quoteCoin(mint);
  if (known?.risk) return <CoinRiskNotice coin={known} />;
  if (read?.kind === 'ok' && read.value.kind === 'mint' && read.value.freezeAuthority) {
    return (
      <div data-testid="range-token-freeze">
        <Notice tone="warn">{freezeWarning(mint, read.value.freezeAuthority).text}</Notice>
      </div>
    );
  }
  if (read?.kind === 'ok' && read.value.kind === 'not-a-mint') {
    return (
      <div data-testid="range-token-freeze">
        <Notice tone="warn">{`This address is not a token mint (${read.value.detail}), so there is nothing here to put in a pool.`}</Notice>
      </div>
    );
  }
  if (read?.kind === 'unread') {
    return (
      <div data-testid="range-token-freeze">
        <Notice tone="warn">{`Whether this token’s creator can freeze accounts could not be read just now (${read.detail}). Review checks it again.`}</Notice>
      </div>
    );
  }
  return null;
}

/**
 * How a range position pays, said where the deposit is (never folded away): what LPs earn
 * and what the venue keeps, both read from the chosen pool's fee tier, and that a position
 * out of range earns nothing. Where the venue's cut goes is said as the /pools Rates
 * card says it: the agreed split in the fine print, any other wallet in bold in plain sight.
 */
function HowItPays({ pool, pair }: { pool: RangePool | null; pair: NamedPair | null }) {
  const ceiling = pool ? poolFeeCeiling(pool.pool, pool.config.tradeFeeRate) : null;
  const s = pool ? feeSplit(pool.config, ceiling) : null;
  const venue = pool ? rangeVenueEarns(pool.config, ceiling) : null;
  const wallets = venue && (
    <div className="space-y-1">
      {venue.wallets.map((w) => (
        <Row key={w.address} label={w.label} value={w.address} />
      ))}
    </div>
  );
  return (
    <Card title="How a range position earns" testId="range-earns" art={<CardArt pageId="range-pools" idx={0} />}>
      {s ? (
        <p className="text-white/85">
          {`Each swap through your range pays a ${s.fee} fee. Positions in range share ${s.lpOfFee} of it (${s.lpOfSwap} of the swap), split by how much liquidity each has at the current price. The venue keeps ${s.venueOfFee} (${s.venueOfSwap} of the swap). Both shares are read from this pool’s fee tier on the chain.`}
        </p>
      ) : (
        <p className="text-white/85">
          Each swap through your range pays the pool’s fee. Positions in range share most of it, and the venue keeps a part; pick a pool to see both, read from its fee tier on the chain.
        </p>
      )}
      <p className="text-white/85">{RANGE_OPENING_FEE_TEXT}</p>
      {/* Venue money going anywhere but the agreed split is said in plain sight, in bold (owner, 2026-10-10). */}
      {venue?.elsewhere && (
        <div data-testid="range-venue-elsewhere" className="space-y-1">
          <p className="text-amber-200 text-[12px]">
            <strong>{venue.where}</strong>
          </p>
          {wallets}
        </div>
      )}
      <Notice tone="warn">Out of range, a position earns nothing. Once the price leaves your range, the position is all one coin until the price comes back.</Notice>
      <FinePrint summary="How it works">
        <div className="space-y-2 text-white/70 text-[11px]">
          {venue && !venue.elsewhere && (
            <>
              <p>{venue.where}</p>
              {wallets}
            </>
          )}
          <p>You pick a lowest and a highest price. Your coins work only while the pool’s price is between them, so a narrow range earns more of each fee while it lasts and stops earning sooner.</p>
          <p>As the price moves through your range, the pool swaps your coins for you: rising, it sells the token for the other coin; falling, it buys the token. At either end you hold one coin only.</p>
          {pair && pool && (
            <p>{`Fees in this pool are paid ${feePaidIn(pool.pool.feeOn, pair.tokenIsToken0 ? tokenWord(pair) : pair.quote.symbol, pair.tokenIsToken0 ? pair.quote.symbol : tokenWord(pair))}, and stay with your position until you collect them.`}</p>
          )}
          <p>If a pool runs a reward, positions in range share it by their liquidity. Whoever starts a reward pays for all of it up front, and the venue takes no cut of it.</p>
          <p>Your position is an NFT in your wallet. Whoever holds the NFT can take the position out, so keep it as you would the coins.</p>
          <p>Opening a position pays deposits for its record and its NFT, which come back when you close it. A band of prices nobody has used yet also takes a deposit that never comes back, about 0.072 SOL each at today’s rent.</p>
          <p>Your coins sit in accounts the pool owns, which only the range program moves. The team’s vault can switch that program’s pools off or replace it: see Risks beside the deposit.</p>
        </div>
      </FinePrint>
    </Card>
  );
}
