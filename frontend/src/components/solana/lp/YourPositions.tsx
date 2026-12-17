import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode, type Ref } from 'react';
import { m } from 'framer-motion';
import type { PublicKey } from '@solana/web3.js';
import { displaySafe } from '../../../lib/launchMetadata/validate';
import { MAX_POSITIONS, type PositionsRead, type Position } from '../../../lib/solana/lp/positions';
import { LAUNCH_TIER_POOL, type PoolView } from '../../../lib/solana/lp/poolFinder';
import type { TokenSafety } from '../../../lib/solana/lp/tokenSafety';
import { feeNow } from '../../../lib/solana/lp/transferFee';
import { formatWhen, vaultFreezer, withdrawalsState } from '../../../lib/solana/lp/poolHealth';
import { swapEnabled } from '../../../lib/solana/cpswap/program';
import { tokenText } from '../../../lib/solana/lp/format';
import { pairLabel } from '../../../lib/solana/lp/identity';
import { LEDGER_COPY, LEDGER_LABELS, ledgerFigures, ledgerText, ledgerUnits, type LedgerEntry, type LedgerLine, type LedgerRead } from '../../../lib/solana/lp/ledger';
import { feeClaimOf } from '../../../lib/solana/lp/feeClaim';
import { DEFAULT_SLIPPAGE_BPS } from '../curve/uiFormat';
import { poolDays } from '../../../lib/solana/lp/poolDays';
import { TRENCHER_WORDS } from '../../../lib/arrival';
import { bungalowByAddress } from '../../../lib/bungalows';
import { hueOf } from '../../../lib/floorMoment';
import { tradesExplain } from '../../../lib/solana/lp/poolGrowth';
import { lastTrade } from '../../../lib/solana/lp/poolPast';
import { WITHDRAW_ONLY_LINE, isWithdrawOnly, withdrawOnlyWhy } from '../../../lib/solana/lp/quotes';
import { HISTORY_PAGES_MAX } from '../../../lib/solana/lp/txHistory';
import { SolanaConnectButton } from '../SolanaConnectButton';
import { WalletAppHint } from '../curve/WalletNeeded';
import { Card, Notice, Row } from '../curve/ui';
import { CardArt } from '../../ui/CardArt';
import { Tell } from '../../ui/Tell';
import { FinePrint } from '../../ui/FinePrint';
import { AddressRow } from './AddressRow';
import { LeaveWithoutThisSite, LpSummary } from './LpDisclosures';
import { lpHeld, withdrawOffer, type WithdrawOffer } from './offers';
import { explorerOf } from './panelKit';
import { RemoveLiquidityPanel } from './RemoveLiquidityPanel';
import { useLpWrites, type LpWrites } from './useLpWrites';
import type { LpClaimBasis } from '../curve/ports';
import { WholeDates } from './WholeDates';
import type { LpReaders } from './readers';

import { PositionMark, positionHost } from '../../ui/PositionMark';
type State =
  | { status: 'loading' }
  /** `refreshing`: this is the last answer for the same wallet, shown while it is read again. */
  | { status: 'done'; read: PositionsRead; safety: Map<string, TokenSafety>; refreshing?: boolean };

type Done = Extract<State, { status: 'done' }>;

/**
 * Positions for `owner`, keyed like usePoolSearch: an answer is shown only for its own
 * question. A re-read of the SAME wallet (Read again, Look up more, or a finished
 * liquidity flow) keeps showing the last answer until the new one arrives, so rows and
 * an open panel, with its outcome on screen, never unmount. Only another wallet shows
 * "loading".
 */
function usePositions(readers: LpReaders, owner: PublicKey | null, nonce: number, limit: number, reloadKey: number): State | null {
  const ownerKey = owner?.toBase58() ?? null;
  const key = ownerKey ? `${ownerKey}#${nonce}#${limit}#${reloadKey}` : null;
  const [answer, setAnswer] = useState<{ key: string; owner: string; value: Done } | null>(null);
  useEffect(() => {
    if (!owner || !key || !ownerKey) return;
    let live = true;
    const finish = (value: Done) => {
      if (live) setAnswer({ key, owner: ownerKey, value });
    };
    (async () => {
      const read = await readers.positions(owner, limit);
      const tokens = read.kind === 'ok'
        ? read.positions.flatMap((p) => (p.pool?.kind === 'pool' ? [p.pool.view.tokenMint] : []))
        : [];
      const safety = tokens.length ? await readers.safety(tokens) : new Map<string, TokenSafety>();
      finish({ status: 'done', read, safety });
    })().catch((e: unknown) => {
      finish({ status: 'done', read: { kind: 'unread', detail: e instanceof Error ? e.message : String(e) }, safety: new Map() });
    });
    return () => {
      live = false;
    };
    // key, not owner: a new PublicKey object for the same wallet is not a new wallet.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [readers, key]);
  if (!key) return null;
  if (answer?.key === key) return answer.value;
  return answer && answer.owner === ownerKey ? { ...answer.value, refreshing: true } : { status: 'loading' };
}

// After "Token check:". The first says what this site does not do, never that the token is "blocked" (owner ruling 2026-10-07).
const VERDICT_WORD = { blocked: 'this site does not open or add to pools for it', warn: 'allowed, with warnings', ok: 'no problems found' } as const;
const withdrawalsWord = (view: PoolView): string => {
  const state = withdrawalsState(view);
  return state === 'open' ? 'open' : state === 'switched-off' ? 'switched off' : `blocked: the pool’s own account for a coin is frozen by ${vaultFreezer(view.quote)}`;
};

/**
 * Shares that are set aside, below the rest and without the names their tokens give
 * themselves: anyone can send pool shares of a junk pool to any wallet, and a junk
 * token's name is whatever its maker typed.
 */
function setAsideReason(p: Position, safety: TokenSafety | null): string | null {
  if (p.pool?.kind === 'pool' && safety?.kind === 'read' && safety.verdict === 'blocked') return 'this site does not open or add to pools for its token';
  if (p.pool?.kind === 'other-pair') return 'its pool is priced in a coin this site never prices a pool in';
  if (p.pool?.kind === 'absent' || p.pool?.kind === 'not-a-pool') return 'its pool could not be confirmed on chain';
  return null;
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

function statusText(owner: PublicKey | null, state: State | null): string {
  if (!owner) return '';
  if (!state || state.status === 'loading') return 'Reading your wallet’s pool shares.';
  if (state.read.kind === 'unread') return 'Your wallet could not be read. That does not mean it holds no pool shares.';
  const { positions, totalShares } = state.read;
  if (totalShares === 0) return 'This wallet holds no pool shares.';
  const more = totalShares - positions.length;
  return `This wallet holds ${plural(totalShares, 'pool share', 'pool shares')}.${more > 0 ? ` ${positions.length} are shown; ${more} more are not looked up yet.` : ''}`;
}

/**
 * "Add more liquidity" on a position: the token to look up and the pool the share is in.
 * The section hands it to the finder, which owns the lookup, the checks and the form.
 */
export type AddMore = (tokenMint: string, pool: string) => void;

/** Can this section add at all right now? `depositOffer`'s first three stops, without a pool. */
function addingOpen(writes: LpWrites | null): boolean {
  return writes !== null && writes.mode === 'on' && writes.gate?.kind === 'open' && writes.gate.mode === 'on';
}

/**
 * Every share in the main list whose pool was read works out what it earned by itself, so
 * a holder sees it, and Claim fees, with no press. The list runs SOL pools first, then
 * USDC, then the island's coins, so a cap of two rows (as it was until 2026-11-18) left
 * every pool of two island coins without Claim fees in any wallet with two SOL shares.
 *
 * ONE AT A TIME, top row first: each read is at most 21 calls, and starts only once the one
 * before it has answered, so the budget gate (rpcBudget.ts) judges each start by the proxy's
 * latest count, and a wallet with many shares never spends the page's calls in one burst.
 * A read the gate refuses says so on its row, with its button. A set-aside or unplaced
 * share has no earnings block at all. Each list keeps its own queue (`useTurns`); every
 * history call ends within READ_TIMEOUT_MS (readFetch.ts), so no turn holds the rest for good.
 */
type InTurn = (job: () => Promise<void>) => void;
function useTurns(): InTurn {
  const last = useRef<Promise<void>>(Promise.resolve());
  return useCallback((job) => {
    last.current = last.current.then(job).catch(() => undefined);
  }, []);
}

const HEAD = 'text-white font-semibold text-[12px]';
const HINT = 'text-white/70';

/** The hue a share's brick is lit in: an island coin's own (Bayla's green on hers), any other coin's from its mint, so a copy never wears a real coin's colour. */
const brickSeed = (view: PoolView) => bungalowByAddress('solana', view.tokenMint)?.symbol ?? view.tokenMint;

/** The wallet's brick in a pool's floor, lit: the island's drawing of a share (answer forty), 17 by 9, in the coin's hue. */
function Brick({ seed }: { seed: string }) {
  const rgb = hueOf(seed).rgb.join(',');
  return (
    <i
      aria-hidden="true"
      data-testid="lp-brick"
      data-lit="true"
      className="inline-block shrink-0 fx-solana-lp-b-brick"
      style={{
        width: 17,
        height: 9,
        borderRadius: 2,
        border: '1px solid rgba(255,255,255,0.85)',
        background: `linear-gradient(90deg, rgb(20,241,149), #fff 50%, rgb(${rgb}))`,
        boxShadow: `0 0 10px rgba(${rgb},0.7)`,
      }}
    />
  );
}

export function YourPositions({
  readers,
  owner,
  reloadKey = 0,
  sectionRef,
  onAddMore,
  onAllPools,
}: {
  readers: LpReaders;
  owner: PublicKey | null;
  reloadKey?: number;
  /** Set by the section: "Remove liquidity" scrolls here and sends focus here. */
  sectionRef?: Ref<HTMLElement>;
  /** Set by the section: without it no position offers "Add more liquidity". */
  onAddMore?: AddMore;
  /** Set by the section: a confirmed withdrawal's "Add to another pool" goes to the All pools list. */
  onAllPools?: () => void;
}) {
  const [nonce, setNonce] = useState(0);
  const [limit, setLimit] = useState(MAX_POSITIONS);
  // A different wallet starts from the first page again (adjusted during render).
  const ownerKey = owner?.toBase58() ?? null;
  const [shownOwner, setShownOwner] = useState(ownerKey);
  if (ownerKey !== shownOwner) {
    setShownOwner(ownerKey);
    setLimit(MAX_POSITIONS);
  }
  const state = usePositions(readers, owner, nonce, limit, reloadKey);
  // The Add panels say the share before and after from this answer.
  const writes = useLpWrites();
  const report = writes?.reportPositions;
  const read = state?.status === 'done' && !state.refreshing ? state.read : null;
  useEffect(() => {
    if (report && read) report(read);
  }, [report, read]);
  useEffect(() => {
    if (report && !owner) report(null);
  }, [report, owner]);
  const readAgain = useCallback(() => setNonce((n) => n + 1), []);
  // A complete read that found a share: never while loading or unread.
  const inPosition = Boolean(owner) && state?.status === 'done' && state.read.kind !== 'unread' && state.read.positions.length > 0;
  return (
    <section ref={sectionRef} tabIndex={sectionRef ? -1 : undefined} className="outline-none" data-testid="lp-positions" aria-label="Your positions">
      <Card title="Your positions" art={<CardArt pageId="solana-lp" idx={3} />} className={positionHost('fx-solana-lp-b-band', inPosition).trim() || undefined}>
        <PositionMark inPosition={inPosition} />
        {/* One live region for the whole section, always mounted: only its text changes. */}
        <p role="status" aria-live="polite" className="sr-only" data-testid="lp-positions-status">
          {statusText(owner, state)}
        </p>
        {!owner ? (
          <>
            <p>Connect a wallet to see your pool shares.</p>
            <SolanaConnectButton />
            {/* A phone's own browser has no wallet in it: the same way on the forms give, one press
                away, under a door named for that visitor (owner, 2026-10-14: fewer words). */}
            <FinePrint summary="No wallet here?">
              <WalletAppHint />
              <p>Reading them sends nothing and signs nothing.</p>
              {writes && <p>Removing liquidity starts here: each share that can be taken out gets a Remove liquidity button.</p>}
            </FinePrint>
          </>
        ) : !state || state.status === 'loading' ? (
          <p>Reading your wallet’s pool shares…</p>
        ) : state.read.kind === 'unread' ? (
          <>
            <Notice tone="warn" short="Wallet not read">
              We could not read your wallet ({state.read.detail}). That does not mean it holds none.
            </Notice>
            <ReadAgain onClick={() => setNonce((n) => n + 1)} />
          </>
        ) : (
          <PositionsList
            read={state.read}
            safety={state.safety}
            owner={owner}
            onMore={() => setLimit((l) => l + MAX_POSITIONS)}
            onReadAgain={readAgain}
            readers={readers}
            onAddMore={onAddMore}
            onAllPools={onAllPools}
          />
        )}
      </Card>
    </section>
  );
}

function PositionsList({
  read,
  safety,
  owner,
  onMore,
  onReadAgain,
  readers,
  onAddMore,
  onAllPools,
}: {
  read: Extract<PositionsRead, { kind: 'ok' }>;
  safety: Map<string, TokenSafety>;
  owner: PublicKey;
  onMore: () => void;
  onReadAgain: () => void;
  readers: LpReaders;
  onAddMore?: AddMore;
  onAllPools?: () => void;
}) {
  const safetyOf = (p: Position) => (p.pool?.kind === 'pool' ? safety.get(p.pool.view.tokenMint) ?? null : null);
  const main = read.positions.filter((p) => setAsideReason(p, safetyOf(p)) === null);
  const aside = read.positions.filter((p) => setAsideReason(p, safetyOf(p)) !== null);
  // Every placed share in the main list; the rows' effects run top first, so they queue in that order (`useTurns`).
  const autoLedger = new Set(main.filter((p) => p.pool?.kind === 'pool').map((p) => p.lpAccount));
  const inTurn = useTurns();
  const more = read.totalShares - read.positions.length;
  // THE LANDING (island, answer twenty): a share that is new, or larger than on the read before,
  // rises into place once. Only a read after an earlier one can land anything, so opening the page
  // moves nothing; MotionConfig reducedMotion="user" (App.tsx) stills it for anyone who asked.
  const [last, setLast] = useState<{ read: typeof read; landed: Set<string>; held: Map<string, bigint> } | null>(null);
  if (last?.read !== read) {
    const landed = new Set<string>();
    if (last) for (const p of read.positions) if (!last.held.has(p.lpAccount) || p.lpAmount > last.held.get(p.lpAccount)!) landed.add(p.lpAccount);
    setLast({ read, landed, held: new Map(read.positions.map((p) => [p.lpAccount, p.lpAmount])) });
  }
  const landedNow = last?.read === read ? last.landed : null;
  if (read.totalShares === 0) {
    return (
      <>
        <p data-testid="lp-no-positions">This wallet holds no shares in our pools.</p>
        <ReadAgain onClick={onReadAgain} />
        <FinePrint summary="Details">
          <p>So there is nothing to remove yet. A share appears here once this wallet adds liquidity or opens a pool.</p>
        </FinePrint>
      </>
    );
  }
  return (
    <>
      {main.length > 0 && (
        <ul className="space-y-3" aria-label="Your pool shares, most valuable first">
          {main.map((p) => (
            <PositionRow
              key={p.lpAccount}
              p={p}
              owner={owner}
              safety={safetyOf(p)}
              chainNow={read.chainNow}
              autoLedger={autoLedger.has(p.lpAccount) ? inTurn : null}
              readers={readers}
              onReadAgain={onReadAgain}
              onAddMore={onAddMore}
              landed={landedNow?.has(p.lpAccount) ?? false}
              onAllPools={onAllPools}
            />
          ))}
        </ul>
      )}
      {aside.length > 0 && (
        <details data-testid="lp-positions-set-aside" className="rounded-lg" style={{ border: '1px solid rgba(255,255,255,0.08)' }}>
          <LpSummary>{plural(aside.length, 'other pool share', 'other pool shares')}, set aside</LpSummary>
          <p className="px-3 text-white/70">
            Set aside without their names: tokens this site does not open or add to pools for, pools priced in a coin this site never
            prices a pool in, or pools we could not confirm.
          </p>
          <ul className="space-y-3 p-3">
            {aside.map((p) => (
              <PositionRow
                key={p.lpAccount}
                p={p}
                owner={owner}
                safety={safetyOf(p)}
                chainNow={read.chainNow}
                setAside={setAsideReason(p, safetyOf(p))}
                readers={readers}
                onReadAgain={onReadAgain}
                onAddMore={onAddMore}
                onAllPools={onAllPools}
              />
            ))}
          </ul>
        </details>
      )}
      {more > 0 && (
        <div data-testid="lp-positions-more" className="space-y-2">
          <Notice tone="warn" short={`${plural(more, 'share', 'shares')} not looked up yet`}>
            This wallet holds {plural(more, 'more pool share', 'more pool shares')} that {more === 1 ? 'is' : 'are'} not looked up yet. Anyone
            can send pool shares to any wallet, so some of them may be junk.
          </Notice>
          <button type="button" className="btn-secondary min-h-[44px] px-4 text-[13px]" onClick={onMore} data-fx-sheen="">
            Look up {Math.min(more, MAX_POSITIONS)} more
          </button>
        </div>
      )}
      <ReadAgain onClick={onReadAgain} />
    </>
  );
}

function ReadAgain({ onClick }: { onClick: () => void }) {
  return (
    <button type="button" className="btn-secondary min-h-[44px] px-4 text-[13px]" onClick={onClick} data-fx-sheen="">
      Read my positions again
    </button>
  );
}

/**
 * One share. With its pool read: headed by the pair and tier, the pool's address short,
 * the sentence that fees are already in the shares, what it is worth and what it earned,
 * the pool's two switches, the buttons; the rest behind one fold. Without a pool: the
 * share's own token, what it holds and why it could not be placed.
 */
function PositionRow({
  p,
  owner,
  safety,
  chainNow,
  setAside = null,
  autoLedger = null,
  readers,
  onReadAgain,
  onAddMore,
  landed = false,
  onAllPools,
}: {
  p: Position;
  owner: PublicKey;
  safety: TokenSafety | null;
  chainNow: bigint | null;
  setAside?: string | null;
  /** Set by the list on every placed main row: the queue the earnings block reads by itself in. Null: on a press only. */
  autoLedger?: InTurn | null;
  readers: LpReaders;
  onReadAgain: () => void;
  onAddMore?: AddMore;
  /** New, or grown since the read before (THE LANDING): rises into place once. */
  landed?: boolean;
  onAllPools?: () => void;
}) {
  const view = p.pool?.kind === 'pool' ? p.pool.view : null;
  const decimals = safety?.kind === 'read' ? safety.facts?.decimals ?? null : null;
  const pool = p.pool;
  const writes = useLpWrites();
  const explorer = explorerOf(writes);
  // The pool a pending withdrawal would name: the read pool, or the address the share was placed at.
  const poolAddress = view?.address ?? (pool && pool.kind !== 'pool' ? pool.address : null);
  const offer = withdrawOffer({
    mode: writes?.mode ?? 'off',
    gate: writes?.gate ?? null,
    position: p,
    held: writes !== null && poolAddress !== null && lpHeld(writes.pending.notes, poolAddress, 'remove'),
    // A share the token's transfer fee would leave nothing of is too small to take out.
    tokenFee: feeNow(safety?.kind === 'read' ? safety.facts?.transferFee : null, null),
  });
  const units = view ? ledgerUnits(view, safety) : null;
  // Claim fees, offered by the ledger block: the figures from the press are kept here, so an open panel
  // and its outcome stay whatever the ledger's answer turns into meanwhile (a row that moves between the
  // main and set-aside lists is drawn afresh, as Remove's panel is).
  const claimKey = `claim:${p.lpAccount}`;
  const claimOpen = writes?.active?.key === claimKey;
  const [claimFor, setClaimFor] = useState<ClaimPress | null>(null);
  const onClaim = (c: ClaimPress, from: HTMLButtonElement, fallback: HTMLElement | null) => {
    if (writes?.open('remove', claimKey, from, fallback)) setClaimFor(c);
  };
  // What the opener's 100 locked share units are worth, once the ledger has read the opening: shown in the fold.
  const [locked, setLocked] = useState<string | null>(null);
  // DOUBLE DAYS (island answer twenty-four, build 7): the share's age, once its history proves it. Said only
  // for an island room's coin: warm days are the island's count, and it counts none for a coin it does not measure.
  const [days, setDays] = useState<number | null>(null);
  const warmed = view !== null && bungalowByAddress('solana', view.tokenMint) !== null;
  // Needs no history: the share of the pool's two reserves, to the unit, under the token's registry name.
  const worth: ReactNode =
    view && units && p.value ? (
      <Row
        label={LEDGER_LABELS.worthNow}
        value={view.quoteIsToken0 ? `${units.coin(p.value.token0)} and ${units.token(p.value.token1)}` : `${units.coin(p.value.token1)} and ${units.token(p.value.token0)}`}
        mono={false}
      />
    ) : p.tooSmall ? (
      <Notice tone="warn" short="Too small to take out now">
        Too small to take out at the pool&apos;s current size: one side would round to zero.
      </Notice>
    ) : (
      <Notice tone="warn">Its value could not be worked out.</Notice>
    );
  const tokenCheck = (
    <Row
      label="Token check"
      value={!safety ? 'not read' : safety.kind === 'read' ? VERDICT_WORD[safety.verdict] : safety.kind === 'absent' ? 'not a token' : 'not read'}
      mono={false}
    />
  );
  const swapsWord = !view
    ? null
    : !swapEnabled(view.snapshot.pool)
      ? 'switched off'
      : chainNow === null
        ? 'not checked'
        : chainNow < view.snapshot.pool.openTime
          ? `blocked until ${formatWhen(view.snapshot.pool.openTime)}`
          : 'open';
  // A token with nothing against it keeps its check in the fold; anything else is said on the row.
  const checkedClean = safety?.kind === 'read' && safety.verdict === 'ok';
  const shareRows = (
    <>
      <AddressRow label="Pool share token" value={p.lpMint} explorer={explorer(p.lpMint, 'token')} />
      <Row label="You hold" value={tokenText(p.lpAmount, view ? view.snapshot.pool.lpMintDecimals : null, 'shares')} mono={false} />
    </>
  );
  // The long card: everything about the share below its row (island answer forty, one tap in).
  const card = (
    <>
      {/* Day 0 is the deposit's own day: the doubling starts tomorrow, so there is nothing to say yet. */}
      {warmed && days !== null && days >= 1 && (
        <p className="text-[12.5px] font-semibold" style={{ color: '#31d0aa' }} data-testid="lp-double-days">
          {TRENCHER_WORDS.doubleDays(days)}
        </p>
      )}
      {setAside && <Notice tone="warn">Set aside: {setAside}.</Notice>}
      {p.placement === 'index-unread' && (
        <Notice tone="warn" short="Pool index not read">
          Our pool index could not be read{p.placementDetail ? ` (${p.placementDetail})` : ''}, so we cannot say which pool this share belongs to yet.
        </Notice>
      )}
      {p.placement === 'not-found' && (
        <Notice tone="warn" short="Pool not in our index yet">
          Our pool index has no pool for this share. It may be very new; read again in a minute.
        </Notice>
      )}
      {pool?.kind === 'unread' && <Notice tone="warn">The pool could not be read ({pool.detail}).</Notice>}
      {pool?.kind === 'other-pair' && (
        <>
          <Row label="Pool" value={pool.address} />
          <Row label="Its two tokens" value={`${pool.token0Mint} and ${pool.token1Mint}`} />
          <Notice short="Priced in a coin we do not list">
            This pool is priced in a coin this site never prices a pool in (one that keeps back part of every transfer, say). This site does not show those pools, so nothing about it is checked here.
          </Notice>
        </>
      )}
      {pool?.kind === 'absent' && (
        <>
          <Row label="Pool" value={pool.address} />
          <Notice tone="warn" short="Its pool is not on chain">
            There is no account at the pool address for this share. The pool for this share could not be confirmed on chain.
          </Notice>
        </>
      )}
      {pool?.kind === 'not-a-pool' && (
        <>
          <Row label="Pool" value={pool.address} />
          <Notice tone="warn">The pool for this share could not be confirmed on chain ({pool.detail}).</Notice>
        </>
      )}
      {view && (
        <>
          {!checkedClean && tokenCheck}
          {!setAside && readers.ledger ? (
            <LedgerBlock
              p={p}
              owner={owner}
              view={view}
              safety={safety}
              readers={readers}
              auto={autoLedger}
              chainNow={chainNow}
              worth={worth}
              canClaim={offer === 'offer'}
              claimOpen={claimOpen}
              onClaim={onClaim}
              onLocked={setLocked}
              onDays={setDays}
            />
          ) : (
            worth
          )}
          <Tell testId="lp-fees-in-shares" short="Fees grow your shares">
            <p>{LEDGER_COPY.feesInShares}</p>
          </Tell>
          {claimOpen && claimFor && writes && (
            <RemoveLiquidityPanel
              position={p}
              view={view}
              safety={safety}
              tokenDecimals={decimals}
              chainNow={chainNow}
              setAside={setAside !== null}
              onClose={writes.close}
              claim={claimFor.basis}
              claimAfterWithdrawal={claimFor.afterWithdrawal}
            />
          )}
          {/* Open is the ordinary state: said in the fold. Anything else is said on the row. */}
          {swapsWord !== 'open' && <Row label="Pool swaps" value={swapsWord} mono={false} />}
          {withdrawalsState(view) !== 'open' && <Row label="Withdrawals" value={withdrawalsWord(view)} mono={false} />}
        </>
      )}
      <RemoveBlock
        offer={offer}
        writes={writes}
        p={p}
        view={view}
        safety={safety}
        decimals={decimals}
        chainNow={chainNow}
        setAside={setAside !== null}
        readers={readers}
        onReadAgain={onReadAgain}
        onAddMore={onAddMore}
        onAllPools={onAllPools}
      />
      <details className="rounded-lg" style={{ border: '1px solid rgba(255,255,255,0.08)' }}>
        <LpSummary>More about this share</LpSummary>
        <div className="space-y-1.5 px-3 pb-3">
          {view && <AddressRow label="Pool" value={view.address} explorer={explorer(view.address, 'activity')} />}
          {view && swapsWord === 'open' && <Row label="Pool swaps" value={swapsWord} mono={false} />}
          {view && withdrawalsState(view) === 'open' && <Row label="Withdrawals" value={withdrawalsWord(view)} mono={false} />}
          {view && shareRows}
          {locked && <Row label={LEDGER_LABELS.locked} value={locked} mono={false} />}
          <AddressRow label="Share account" value={p.lpAccount} explorer={explorer(p.lpAccount, 'balance')} />
          {view && (
            <>
              <AddressRow label="Token" value={view.tokenMint} explorer={explorer(view.tokenMint, 'token')} />
              {!setAside && safety?.kind === 'read' && (safety.name || safety.symbol) && (
                <Row label="Calls itself" value={`${displaySafe(safety.name ?? '', 32)} (${displaySafe(safety.symbol ?? '', 12)})`} mono={false} />
              )}
              {checkedClean && tokenCheck}
            </>
          )}
        </div>
      </details>
    </>
  );
  return (
    <m.li
      initial={landed ? { opacity: 0, y: 24, scale: 0.97 } : false}
      animate={{ opacity: 1, y: 0, scale: 1 }}
      transition={{ type: 'spring', stiffness: 260, damping: 22 }}
      className={view ? 'rounded-lg px-0.5 py-0.5' : 'rounded-lg p-3 space-y-1.5'}
      style={{
        background: 'rgba(0,0,0,0.35)',
        border: landed ? '1px solid rgba(49,208,170,0.65)' : '1px solid rgba(255,255,255,0.08)',
        boxShadow: landed ? '0 0 24px rgba(49,208,170,0.25)' : undefined,
      }}
      data-testid="lp-position"
      data-landed={landed ? 'true' : undefined}
      data-pool={view?.address ?? ''}
      data-lp-mint={p.lpMint}
      data-placement={p.placement}
      data-pool-kind={pool?.kind ?? 'none'}
      data-remove={offer}
    >
      {view ? (
        // One short row: the brick, lit (the share is the wallet's own), the pair and the share. The rest is one tap in.
        <details data-testid="lp-position-fold">
          <LpSummary testId="lp-position-row" className="gap-2 text-white">
            <Brick seed={brickSeed(view)} />
            <h3 className={`${HEAD} min-w-0 truncate`}>{pairLabel(view, safety)}</h3>
            {p.value && <span className="ml-auto shrink-0 text-[12px] text-white/70 tabular-nums">{p.value.sharePct.toFixed(4)}%</span>}
          </LpSummary>
          <div className="space-y-1.5 px-2.5 pb-2.5">{card}</div>
        </details>
      ) : (
        <>
          {shareRows}
          {card}
        </>
      )}
    </m.li>
  );
}

interface Earning {
  label: string;
  line: LedgerLine;
  pace?: string | null;
}

/** What each earnings figure means, one line each, behind one press under the figures (owner, 2026-12-15: numbers with a drop-down explaining). */
function LedgerMeaning({ lines, children }: { lines: readonly Earning[]; children?: ReactNode }) {
  return (
    <FinePrint summary="What these numbers mean" testId="lp-ledger-meaning">
      {lines.map(({ label, line, pace }) =>
        line.note || pace ? (
          <div key={label}>
            <p>
              <b>{label}:</b> {line.note && <WholeDates text={line.note} />}
            </p>
            {pace && <p data-testid="lp-pace">{pace}</p>}
          </div>
        ) : null,
      )}
      {children}
    </FinePrint>
  );
}
const LedgerRow = ({ label, line }: Earning) => <Row label={label} value={line.figure} mono={false} />;

/** What Claim fees was pressed with: the ledger's basis, and whether Fees earned also counts fees a withdrawal already took out. */
interface ClaimPress {
  basis: LpClaimBasis;
  afterWithdrawal: boolean;
}

interface LedgerAnswer {
  read: LedgerRead;
  /** Every entry read so far, newest first (`unread` and `paused` carry none). */
  entries: LedgerEntry[];
  pages: number;
  /** The shares held and the pool as read when it was worked out. */
  forAmount: bigint;
  forView: PoolView;
}

const LEDGER_BUTTON = 'btn-secondary w-full sm:w-auto min-h-[44px] px-4 text-[13px] aria-disabled:opacity-60';

/**
 * What a share earned, from its share account's own transactions (ledger.ts): by itself,
 * in its turn, when `auto` is a queue; on a press otherwise. The answer belongs to the shares it was worked out
 * for; while they are unchanged a re-read of the wallet asks for no history again and the
 * kept transactions are valued at the pool as just read. Read 20 more joins older pages,
 * up to HISTORY_PAGES_MAX. `worth` needs no history: always printed. The button and the
 * status line stay mounted, so a press keeps focus and each answer is read out.
 *
 * CLAIM FEES. Under Fees earned, once the figures balance for every share held (`ok`,
 * case A), the pool has a trade on its record (so the growth is fees), and the shares that
 * are growth alone (`claimShares`) pay out on both sides at the pool as read: the pool
 * program's own withdraw of just those shares (RemoveLiquidityPanel's `claim`, opened by the
 * row). Offered only where Remove would be (`canClaim`: withdrawOffer's 'offer'), and never
 * again on a balance a claim was already sent on (claimed.ts). Case B is left out: a claim
 * there leaves a withdrawal the books cannot balance, and its figures would be gone.
 */
function LedgerBlock({
  p,
  owner,
  view,
  safety,
  readers,
  auto,
  chainNow,
  worth,
  canClaim,
  claimOpen,
  onClaim,
  onLocked,
  onDays,
}: {
  p: Position;
  owner: PublicKey;
  view: PoolView;
  /** The token's check, for its ticker in the amounts. */
  safety: TokenSafety | null;
  readers: LpReaders;
  /** The list's queue for reads with no press (`useTurns`), or null: this row reads only on a press. */
  auto: InTurn | null;
  chainNow: bigint | null;
  worth: ReactNode;
  /** Remove is offered on this share (withdrawOffer 'offer'): Claim fees may be too. */
  canClaim: boolean;
  /** This row's claim panel is open. */
  claimOpen: boolean;
  /** Opens the row's claim panel with these figures; `fallback` takes focus back if the button is gone by then. */
  onClaim: (c: ClaimPress, from: HTMLButtonElement, fallback: HTMLElement | null) => void;
  /** Told what the opener's locked share units are worth, or null: the row prints it in its fold. */
  onLocked: (text: string | null) => void;
  /** Told the shares' age in whole days, or null when the history read does not prove it: the row says it under its heading. */
  onDays: (days: number | null) => void;
}) {
  const [answer, setAnswer] = useState<LedgerAnswer | null>(null);
  const [busy, setBusy] = useState(false);
  const [moreProblem, setMoreProblem] = useState<string | null>(null);
  const shown = answer && answer.forAmount === p.lpAmount ? answer : null;
  const share = { lpAccount: p.lpAccount, lpMint: p.lpMint, owner, lpAmount: p.lpAmount };
  const ask = async (opts?: { before: string }): Promise<LedgerRead> => {
    try {
      return opts ? await readers.ledger!(share, view, opts) : await readers.ledger!(share, view);
    } catch (e) {
      return { kind: 'unread', detail: e instanceof Error ? e.message : String(e) };
    }
  };
  const entriesOf = (r: LedgerRead): LedgerEntry[] => (r.kind === 'ok' || r.kind === 'worth-only' ? r.entries : []);
  // Only the newest question's answer is kept: one for shares that have since changed is dropped.
  const asked = useRef(0);
  const readFirstPage = async () => {
    const mine = ++asked.current;
    const r = await ask();
    if (asked.current !== mine) return;
    setAnswer({ read: r, entries: entriesOf(r), pages: 1, forAmount: share.lpAmount, forView: view });
    setBusy(false);
  };
  const read = () => {
    setBusy(true);
    setMoreProblem(null);
    void readFirstPage();
  };
  const againButton = useRef<HTMLButtonElement | null>(null);
  const moreButton = useRef<HTMLButtonElement | null>(null);
  const more = async () => {
    const oldest = shown?.entries[shown.entries.length - 1];
    if (!shown || !oldest) return;
    setBusy(true);
    setMoreProblem(null);
    const mine = ++asked.current;
    const older = await ask({ before: oldest.signature });
    if (asked.current !== mine) return;
    if (older.kind === 'unread') setMoreProblem(ledgerText.unread(older.detail));
    else if (older.kind === 'paused') setMoreProblem(ledgerText.paused());
    else {
      const entries = [...shown.entries, ...older.entries];
      // Read 20 more leaves the page when nothing older is offered: focus goes to the button that stays.
      const offeredAgain = older.window.more && shown.pages + 1 < HISTORY_PAGES_MAX;
      if (!offeredAgain && document.activeElement === moreButton.current) againButton.current?.focus();
      setAnswer({ read: ledgerFigures(entries, view, share.lpAmount, older.window.more), entries, pages: shown.pages + 1, forAmount: share.lpAmount, forView: view });
    }
    setBusy(false);
  };
  // The automatic read: once for the shares held, never again while an answer for them is
  // kept, and again when they change. A row the list did not mark never reads by itself.
  // It waits its turn in the list's queue. When the turn comes it reads with this render's
  // reader and pool, or ends at once if the row has gone, its shares changed (the new shares
  // have their own turn) or a read started meanwhile. A row whose shares change, or that
  // leaves the page, gives its turn up, so a read for shares no longer held holds no one.
  const startedFor = useRef<bigint | null>(null);
  const live = useRef(true);
  const release = useRef<(() => void) | null>(null);
  const latest = useRef({ readFirstPage, lpAmount: p.lpAmount });
  // Kept current after every render, before the effect below queues anything with it.
  useEffect(() => {
    latest.current = { readFirstPage, lpAmount: p.lpAmount };
  });
  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
      release.current?.();
    };
  }, []);
  useEffect(() => {
    if (!auto || startedFor.current === p.lpAmount || answer?.forAmount === p.lpAmount) return;
    startedFor.current = p.lpAmount;
    release.current?.();
    const amount = p.lpAmount;
    const at = asked.current;
    auto(
      () =>
        new Promise<void>((done) => {
          release.current = done;
          if (!live.current || latest.current.lpAmount !== amount || asked.current !== at) return done();
          void latest.current.readFirstPage().finally(done);
        }),
    );
    // The shares and the mark decide; the reader and the pool are read when its turn comes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [auto, p.lpAmount]);
  // The figures follow the pool as last read: the kept transactions at the new reserves, no history call.
  const r = useMemo((): LedgerRead | null => {
    if (!shown) return null;
    const kept = shown.read;
    if (shown.forView === view || (kept.kind !== 'ok' && kept.kind !== 'worth-only')) return kept;
    return ledgerFigures(shown.entries, view, p.lpAmount, kept.window.more);
  }, [shown, view, p.lpAmount]);
  const u = ledgerUnits(view, safety);
  const locked = r?.kind === 'ok' ? ledgerText.locked(r.figures, u) : null;
  useEffect(() => {
    onLocked(locked);
    return () => onLocked(null);
  }, [onLocked, locked]);
  // Every entry read so far, so Read 20 more can reach a start the first page did not.
  const days = shown ? poolDays(shown.entries, p.lpAmount, chainNow) : null;
  useEffect(() => {
    onDays(days);
    return () => onDays(null);
  }, [onDays, days]);

  const working = busy || (auto !== null && !shown);
  const trade = lastTrade(view);
  const writes = useLpWrites();
  // Fees to claim: figures that balance for every share, a trade on the pool's record, shares that are
  // growth alone and pay out on both sides, and no claim already sent on this balance.
  // The one rule Harvest asks too (feeClaim.ts).
  const claimable = !writes
    ? null
    : feeClaimOf({
        read: r, trade, canClaim, lpAccount: p.lpAccount, lpAmount: p.lpAmount, snapshot: view.snapshot, quoteIsToken0: view.quoteIsToken0,
        tokenFee: feeNow(safety?.kind === 'read' ? safety.facts?.transferFee : null, null), slippageBps: DEFAULT_SLIPPAGE_BPS,
      })?.figures ?? null;
  // A deposit or withdrawal the chain has not finalized yet is said so on its own line.
  const notFinal = (line: LedgerLine, kinds: LedgerEntry['kind'][]): LedgerLine =>
    shown?.entries.some((e) => kinds.includes(e.kind) && 'final' in e && !e.final) ? { ...line, figure: `${line.figure} ${LEDGER_COPY.notFinal}` } : line;
  const takenOut = r?.kind === 'ok' ? ledgerText.takenOut(r.figures, u) : null;
  const lines =
    r?.kind !== 'ok'
      ? null
      : {
          putIn: { label: LEDGER_LABELS.putIn, line: notFinal(ledgerText.putIn(r.figures, u), ['deposit', 'opening']) },
          takenOut: takenOut && { label: LEDGER_LABELS.takenOut, line: notFinal(takenOut, ['withdrawal']) },
          growth: { label: LEDGER_LABELS.growth, line: ledgerText.growth(r.figures, u, trade), pace: ledgerText.pace(r.figures, trade, chainNow, tradesExplain(view)) },
          versus: { label: LEDGER_LABELS.versusHolding, line: ledgerText.versusHolding(r.figures, u) },
          price: { label: LEDGER_LABELS.priceEffect, line: ledgerText.priceEffect(r.figures, u) },
        };
  const windowLine = r && (r.kind === 'ok' || r.kind === 'worth-only') && r.window.count > 0 ? <WholeDates text={ledgerText.window(r)} /> : null;
  const canPage = r !== null && (r.kind === 'ok' || r.kind === 'worth-only') && r.window.more;
  // What a screen reader hears when the read ends: that it is worked out, or why it is not.
  const said = !r ? '' : moreProblem ?? (r.kind === 'ok' ? LEDGER_COPY.workedOut : r.kind === 'worth-only' ? ledgerText.worthOnly(r) : r.kind === 'unread' ? ledgerText.unread(r.detail) : ledgerText.paused());
  return (
    <div className="relative space-y-1.5" data-testid="lp-ledger" data-ledger={r ? r.kind : working ? 'reading' : 'idle'}>
      {r?.kind === 'ok' && lines ? (
        <>
          <LedgerRow {...lines.putIn} />
          {lines.takenOut && <LedgerRow {...lines.takenOut} />}
          {worth}
          <LedgerRow {...lines.growth} />
          {(claimable || claimOpen) && writes && (
            <button
              type="button"
              className={LEDGER_BUTTON}
              data-testid="lp-claim-fees"
              disabled={!claimable || writes.busy}
              aria-expanded={claimOpen}
              onClick={(e) => {
                if (!claimable) return;
                const basis = { basis: claimable.basis, provenShares: claimable.provenShares, heldAtRead: p.lpAmount };
                onClaim({ basis, afterWithdrawal: claimable.takenOut !== null }, e.currentTarget, againButton.current);
              }}
            >
              {LEDGER_COPY.claim}
            </button>
          )}
          <LedgerRow {...lines.versus} />
          <LedgerRow {...lines.price} />
          {r.figures.otherShares && <Notice short="Some shares arrived another way">{ledgerText.otherShares(r.figures, u)}</Notice>}
          <LedgerMeaning lines={[lines.putIn, ...(lines.takenOut ? [lines.takenOut] : []), lines.growth, lines.versus, lines.price]}>{windowLine && <p>{windowLine}</p>}</LedgerMeaning>
        </>
      ) : (
        <>
          {worth}
          {/* No figure for a read that returned none: the reason, never a zero. */}
          {r?.kind === 'worth-only' && (
            <Notice tone="warn" short="What you earned could not be worked out">
              <p>{ledgerText.worthOnly(r)}</p>
              {windowLine && <p>{windowLine}</p>}
            </Notice>
          )}
          {r?.kind === 'unread' && (
            <Notice tone="warn" short="Your history was not read">
              {ledgerText.unread(r.detail)}
            </Notice>
          )}
          {r?.kind === 'paused' && <Notice>{ledgerText.paused()}</Notice>}
        </>
      )}
      {canPage && shown && shown.pages < HISTORY_PAGES_MAX && (
        <button
          ref={moreButton}
          type="button"
          className={LEDGER_BUTTON}
          aria-disabled={busy}
          onClick={() => {
            if (!busy) void more();
          }}
        >
          {LEDGER_COPY.readMore}
        </button>
      )}
      {canPage && shown && shown.pages >= HISTORY_PAGES_MAX && <p className={HINT}>{LEDGER_COPY.olderNotRead}</p>}
      {moreProblem && <Notice tone="warn">{moreProblem}</Notice>}
      {/* One button, always here: pressing it never takes it off the page, so focus stays on it. */}
      <button
        ref={againButton}
        type="button"
        className={LEDGER_BUTTON}
        aria-disabled={working}
        onClick={() => {
          if (!working) read();
        }}
      >
        {shown ? LEDGER_COPY.again : LEDGER_COPY.button}
      </button>
      {/* Always there, so the reading line and each answer are read out when they arrive. */}
      <p role="status" className={working ? HINT : 'sr-only'}>
        {working ? LEDGER_COPY.reading : said}
      </p>
    </div>
  );
}

/**
 * What a position row offers for taking liquidity out (spec 4.3), from `withdrawOffer`:
 * the Remove button and its panel, the "find this share's pool on the chain" search
 * when our index could not place it, or one line saying why not. A placed share that
 * this site cannot take out right now also shows how to leave without it.
 *
 * And, beside Remove, **Add more liquidity** (owner, 2026-10-03): a holder who wanted to
 * add to the pool they were already in had to know to look the token up in the finder and
 * pick the right card. The button does that for them and nothing more. It opens no form
 * of its own: the finder runs its whole lookup and opens the Add form on this pool's own
 * card, or shows that card's reason. So a deposit is checked in one place, however it
 * was asked for.
 */
function RemoveBlock({
  offer,
  writes,
  p,
  view,
  safety,
  decimals,
  chainNow,
  setAside,
  readers,
  onReadAgain,
  onAddMore,
  onAllPools,
}: {
  offer: WithdrawOffer;
  writes: LpWrites | null;
  p: Position;
  view: PoolView | null;
  safety: TokenSafety | null;
  decimals: number | null;
  chainNow: bigint | null;
  setAside: boolean;
  readers: LpReaders;
  onReadAgain: () => void;
  onAddMore?: AddMore;
  onAllPools?: () => void;
}) {
  const key = `remove:${p.lpAccount}`;
  const open = writes?.active?.key === key;
  const blockedByOther = !!writes?.busy && !open;
  // Any form mid-flow, this row's own Remove included: a lookup started now would pull
  // the page away from it, and could not open a form over it anyway.
  const flowRunning = !!writes?.busy;
  // Add more liquidity: on a share that is not set aside, whose pool this site read as one
  // of its own and which names this share, while the section can add at all. Whether THIS
  // pool takes a deposit right now is not decided here: the finder says so, on the pool's
  // card, after its checks. Nor does it wait on Remove: a share too small to take out is
  // one a holder may well want to add to. The one thing the row does know: a pool whose
  // withdrawals are off or whose vault is frozen takes no deposit from this site (nobody
  // is let in who cannot be let out), so the row that says so does not offer to add. Nor
  // does a pool on the launch tier that is not the launch pool: the row says that instead.
  const launchTier = view?.launchTierWithoutLaunch === true;
  // Nor does a pool priced in a delisted coin: withdraw-only (quotes.ts), and the row says that instead.
  const withdrawOnly = view ? isWithdrawOnly(view.quote) : false;
  const addMore =
    onAddMore && !setAside && view && !launchTier && !withdrawOnly && view.snapshot.pool.lpMint === p.lpMint && withdrawalsState(view) === 'open' && addingOpen(writes) ? (
      <button
        type="button"
        className="btn-secondary w-full sm:w-auto min-h-[44px] px-4 text-[13px] disabled:opacity-60"
        disabled={flowRunning}
        onClick={() => onAddMore(view.tokenMint, view.address)}
      >
        Add more liquidity
      </button>
    ) : null;
  const pool = p.pool;
  // A share whose pool is known: the accounts the pool program's own withdraw takes.
  const placedAt = view?.address ?? (pool?.kind === 'other-pair' ? pool.address : null);
  const leaving =
    placedAt !== null && (offer === 'off' || offer === 'gate' || offer === 'other-pair') ? (
      <LeaveWithoutThisSite
        programId={readers.programId}
        pool={placedAt}
        lpMint={p.lpMint}
        lpAccount={p.lpAccount}
        shares={tokenText(p.lpAmount, view ? view.snapshot.pool.lpMintDecimals : null, 'pool shares')}
      />
    ) : null;
  // An open panel stays mounted whatever the offer turns into while its flow runs: its
  // own sent withdrawal makes this pool `held`, and the outcome must stay on screen.
  const panel =
    open && writes && view ? (
      <RemoveLiquidityPanel
        position={p}
        view={view}
        safety={safety}
        tokenDecimals={decimals}
        chainNow={chainNow}
        setAside={setAside}
        onClose={writes.close}
        onAllPools={onAllPools}
      />
    ) : null;

  const removeButton =
    offer === 'offer' ? (
      <button
        type="button"
        className="btn-primary w-full sm:w-auto min-h-[44px] px-4 text-[13px] disabled:opacity-60"
        disabled={blockedByOther}
        aria-expanded={open}
        onClick={(e) => writes?.open('remove', key, e.currentTarget)}
      >
        Remove liquidity
      </button>
    ) : null;
  // One row for both: stacked and full width on a phone, side by side from `sm:` up.
  const buttons =
    removeButton || addMore ? (
      <div className="flex flex-col sm:flex-row gap-2">
        {removeButton}
        {addMore}
      </div>
    ) : null;
  // Said once under the row, for whichever button a running flow has switched off.
  const wait = (removeButton && blockedByOther) || (addMore && flowRunning) ? <Notice>Finish or close the open liquidity panel first.</Notice> : null;

  // Why the share cannot be taken out here, or the other thing to press. Above the buttons.
  let line: ReactNode = null;
  switch (offer) {
    case 'offer':
      break;
    case 'switched-off':
      line = (
        <Notice tone="warn" short="Withdrawals switched off by the team's vault">
          Withdrawals are switched off on this pool by the pool program&apos;s admin (the team&apos;s vault). Only the vault can switch them
          back on. Your pool shares stay in your wallet and keep their claim on the pool.
        </Notice>
      );
      break;
    case 'vault-frozen': {
      // Who can have frozen it is the Withdrawals row's own answer (`vaultFreezer`): the
      // read does not say which vault is frozen, and on a pool paired with USDC it may be
      // USDC's. This notice blamed the token's issuer on every pool, one line under a row
      // that said otherwise. Written with the sentence's own apostrophes, so on a pool
      // whose coin nobody can freeze it reads to the letter as it always did.
      const who = view ? vaultFreezer(view.quote).replace(/’/g, "'") : 'an issuer';
      line = (
        <Notice tone="warn" short="Pool account frozen by an issuer">
          {who.charAt(0).toUpperCase() + who.slice(1)} has frozen this pool&apos;s own account for one of its coins, so nothing can move in or out, for anyone. That is the
          issuer&apos;s doing, not the pool program&apos;s. Your pool shares stay in your wallet.
        </Notice>
      );
      break;
    }
    case 'dust':
      line = (
        <Notice tone="warn" short="Too small to take out now">
          This share is too small to take out at the pool&apos;s current size: one side would round to zero (the pool program&apos;s rule).
          Nothing is lost by waiting; if the pool grows, it may become possible.
        </Notice>
      );
      break;
    case 'other-pair':
      line = (
        <Notice short="Withdraw it outside this site">
          This pool is priced in a coin this site never prices a pool in, so it cannot build a withdrawal for it. The pool program still lets you withdraw.
        </Notice>
      );
      break;
    case 'unplaced':
      line = <FindOnChain readers={readers} p={p} disabled={blockedByOther} onPlaced={onReadAgain} />;
      break;
    case 'pool-unread':
      line = (
        <button type="button" className="btn-secondary min-h-[44px] px-4 text-[13px]" onClick={onReadAgain}>
          Read my positions again
        </button>
      );
      break;
    case 'held':
      line = (
        <Notice tone="warn" short="Your withdrawal is not confirmed yet">
          A withdrawal you sent from this pool is not confirmed yet (see the top of this section).
        </Notice>
      );
      break;
    case 'gate':
      line = (
        <Notice short="Pool program not reached">
          Removing liquidity needs this page to reach the pool program, and it cannot right now (see the note at the top of this section).
        </Notice>
      );
      break;
    case 'off':
      // Said only where there is a share to leave with: an unplaced row has its own lines.
      line =
        placedAt !== null ? (
          <Notice short="Removing is off on this site">
            Removing liquidity from this site is switched off right now. The pool program still lets you withdraw, and your shares are safe
            in your wallet.
          </Notice>
        ) : null;
      break;
  }
  const tierLine = launchTier ? (
    <p className="text-amber-300/90 [overflow-wrap:anywhere]">
      <strong>{LAUNCH_TIER_POOL}</strong>
    </p>
  ) : withdrawOnly && view ? (
    <div data-testid="lp-position-withdraw-only" className="space-y-1">
      <p className="text-amber-300/90 [overflow-wrap:anywhere]">{WITHDRAW_ONLY_LINE}</p>
      <FinePrint summary="Why">
        <p className="[overflow-wrap:anywhere]">{withdrawOnlyWhy(view.quote)}</p>
      </FinePrint>
    </div>
  ) : null;
  if (!tierLine && !line && !buttons && !leaving && !panel) return null;
  return (
    <div className="space-y-2 pt-1">
      {tierLine}
      {line}
      {buttons}
      {wait}
      {leaving}
      {panel}
    </div>
  );
}

type FindState = { status: 'idle' } | { status: 'searching' } | { status: 'not-found' } | { status: 'unread'; detail: string };

/**
 * Leaving does not depend on our index (D12): a share the index could not place can be
 * placed from its own chain history. A match is proven twice (the program derives this
 * share's mint from the pool, and the pool names that mint) and kept for the session, so
 * reading the positions again shows the row placed `chain`, with Remove offered.
 */
function FindOnChain({ readers, p, disabled, onPlaced }: { readers: LpReaders; p: Position; disabled: boolean; onPlaced: () => void }) {
  const [state, setState] = useState<FindState>({ status: 'idle' });
  const find = async () => {
    setState({ status: 'searching' });
    try {
      const r = await readers.placeShareOnChain({ lpMint: p.lpMint, lpAccount: p.lpAccount });
      if (r.kind === 'placed') {
        setState({ status: 'idle' });
        onPlaced();
      } else if (r.kind === 'not-found') setState({ status: 'not-found' });
      else setState({ status: 'unread', detail: r.detail });
    } catch (e) {
      setState({ status: 'unread', detail: e instanceof Error ? e.message : String(e) });
    }
  };
  return (
    <div className="space-y-2">
      <button
        type="button"
        className="btn-secondary w-full sm:w-auto min-h-[44px] px-4 text-[13px] disabled:opacity-60"
        disabled={disabled || state.status === 'searching'}
        onClick={() => void find()}
      >
        Find this share&apos;s pool on the chain
      </button>
      {/* Always there, so each answer is read out when it arrives. */}
      <div role="status" className="text-white/70">
        {state.status === 'searching' ? (
          'Looking for this share’s pool on the chain…'
        ) : state.status === 'not-found' ? (
          <Tell short="Pool not found; shares are safe">
            We could not find this share’s pool from its recent history. Your shares are safe in your wallet. Read again later.
          </Tell>
        ) : state.status === 'unread' ? (
          <Tell tone="warn" short="Chain not read; shares are safe">
            {`We could not read the chain just now (${state.detail}). Your shares are safe in your wallet. Try again.`}
          </Tell>
        ) : (
          ''
        )}
      </div>
    </div>
  );
}
