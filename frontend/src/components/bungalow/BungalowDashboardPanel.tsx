// Polyfill MUST load before any @solana/* import — same rule as SolanaProviders.
import '../../lib/solanaPolyfill';
import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { PublicKey } from '@solana/web3.js';
import { useConnection, useWallet } from '@solana/wallet-adapter-react';
import { useSolanaConnect } from '../solana/useSolanaConnect';
import { SolanaProviders } from '../solana/SolanaProviders';
import type { Bungalow, BungalowIdentity } from '../../lib/bungalows';
import { bungalowTradeRoute, bungalowExplorerUrl, bungalowScanRoute, stakePoolMembersOnly } from '../../lib/bungalows';
import { isSolanaSwapLive } from '../../lib/solana';
import { fromBaseUnits, getUsdPrices } from '../../lib/jupiter';
import {
  readPool,
  readEntries,
  unlockTs,
  configuredAnnualRate,
  vaultIsMateriallyEmpty,
  rateIsPercent,
  splitAccruedByRisk,
  type PoolView,
  type StakeEntryView,
} from '../../lib/bungalowStaking';
import { usePageTitle } from '../../hooks/usePageTitle';
import { CopyButton } from '../ui/CopyButton';
import { localeCut, shortenAddress } from '../../lib/formatting';
import { ArtImg } from '../ArtImg';
import { CardArt } from '../ui/CardArt';
import { FinePrint } from '../ui/FinePrint';
import { FxLight } from '../fx';
import { Tell } from '../ui/Tell';
import { HeatCard } from './HeatCard';
import { BungalowMarket } from './BungalowMarket';
import { BungalowHolders } from './BungalowHolders';
import { BungalowBurn } from './BungalowBurn';
import { HarvestCard } from '../farm/HarvestCard';
import { useOnStakesChanged } from '../../lib/harvest/stakesChanged';
import { readSolanaLadder, readSolanaPoolShares } from '../../lib/wallet/readSolanaWallet';
import { fmtUsd, holdingsTotal, type Leg, type PositionRow } from '../../lib/wallet/walletRows';

/**
 * The bungalow dashboard (Bayla) — "your standing on the island".
 *
 * The classic dashboard is EVM/TOWELI head to toe (wagmi reads, staking
 * position, ETH revenue), none of which describes a Solana bungalow token.
 *
 * EVM residents (WO-2 seam, deliberate): this panel is Solana-built to the
 * bone (SolanaProviders, wallet-adapter). When the FIRST EVM bungalow goes
 * live (its identity lands with the art drop), build an
 * EvmBungalowDashboardPanel SIBLING and branch by chain at the mount site —
 * exactly how BungalowFarmPanel branches to EvmLighthousePoolLive. Do NOT
 * thread wagmi through SolanaProviders. Until then there is no consumer:
 * every EVM resident is identity-less and this panel never mounts for them.
 * This panel is the token-first replacement: what you hold, what you have
 * staked, what it has accrued, what the market says, who else holds her, and
 * how long you have held.
 *
 * WHAT CHANGED 2026-08-28: this page was written while the lighthouse pool
 * did not exist, and it still SAID so — "there is no pool to deposit into
 * yet, so nothing here will ever ask" — months after the pool went live on
 * mainnet. That is the same stale-claim class the farm hero was fixed for on
 * 2026-08-27. The copy now branches on the same registry fact (`stakePool`)
 * that the farm panel does, and the position card below reads the pool
 * directly, so a dashboard can never again describe a pool that isn't there
 * (or deny one that is).
 *
 * A members-only pool (stakePoolMembersOnly) is shown only to a wallet with an open
 * position in it, as on its pool page (/earn/<id>); everyone else gets a card pointing at the lock ladder.
 * A failed stakes or pool read is an outage line with Try again on every pool, never
 * "not a member", "Reading…" forever, or a silently missing rate.
 *
 * Honesty rules, unchanged: balances are direct RPC reads; the USD figure
 * renders ONLY when the price endpoint actually answered (no cached or
 * invented prices); an unreadable number is "—", never 0; heat failures read
 * as an outage, never as cold. Nothing here projects a yield — the pool page
 * owns that conversation, and it prints the empty vault beside every rate.
 */
export function BungalowDashboardPanel({ bungalow }: { bungalow: Bungalow & { identity: BungalowIdentity } }) {
  usePageTitle(`Dashboard: ${bungalow.symbol}`, `Your ${bungalow.symbol} standing on Jungle Bay Island.`);
  return (
    <SolanaProviders>
      <Inner bungalow={bungalow} />
    </SolanaProviders>
  );
}

const CARD = { background: 'rgba(4,9,18,0.72)', border: '1px solid var(--color-purple-25)' } as const;

/** PoolFacts' empty-vault sentence in full, folded into the card's small print beside its one line. */
const EMPTY_VAULT_NOTE =
  'Empty vault, so it is paying 0 today. The rate is what the program is set to pay, not what it is paying.';

function fmtRaw(raw: bigint | null, decimals: number): string {
  if (raw === null) return '–';
  const s = raw.toString().padStart(decimals + 1, '0');
  const whole = Number(s.slice(0, -decimals) || '0');
  const frac = s.slice(-decimals).replace(/0+$/, '');
  const w = Number.isSafeInteger(whole) ? whole.toLocaleString() : s.slice(0, -decimals);
  return frac ? `${w}.${frac.slice(0, 2)}` : w;
}

function Inner({ bungalow }: { bungalow: Bungalow & { identity: BungalowIdentity } }) {
  const { connection } = useConnection();
  const { publicKey, disconnect } = useWallet();
  const openConnect = useSolanaConnect();

  // Balance read, keyed by wallet: `loading` is DERIVED (result key ≠ current
  // wallet key), so the effect never sets state synchronously
  // (react-hooks/set-state-in-effect) — only the async completion writes.
  const [read, setRead] = useState<{ key: string; raw: bigint | null }>({ key: '', raw: null });
  const [usdPrice, setUsdPrice] = useState<number | null>(null);
  // `{ ok: false }` is a FAILED pool read, drawn as PoolFacts' outage line.
  const [poolResult, setPoolResult] = useState<{ ok: true; pool: PoolView } | { ok: false } | null>(null);
  // `list: null` is a FAILED read, drawn as an outage line on both cards.
  const [stakeRead, setStakeRead] = useState<{ key: string; list: StakeEntryView[] | null } | null>(null);
  // Bumped by the outage lines' "Try again"; the read effect re-runs on it.
  const [readGen, setReadGen] = useState(0);
  // Failed results are dropped first, so a retry reads as "Reading…" until it
  // lands instead of leaving the outage line up as if the click did nothing.
  const retryReads = () => {
    setStakeRead((s) => (s?.list === null ? null : s));
    setPoolResult((p) => (p?.ok ? p : null));
    setReadGen((n) => n + 1);
  };
  // A harvest above changes the staked figures below (lib/harvest/stakesChanged.ts).
  const [me] = useState(() => ({}));
  useOnStakesChanged(me, () => setReadGen((n) => n + 1));

  const mint = bungalow.address!;
  const poolRead = poolResult?.ok ? poolResult.pool : null;
  const poolReadFailed = poolResult?.ok === false;
  // Pool read wins (it reads the mint on-chain); the registry field covers
  // the pre-read window so a 9-decimal bungalow is never shown 1000x off.
  const decimals = poolRead?.decimals ?? bungalow.decimals ?? 6;
  const walletKey = publicKey?.toBase58() ?? '';
  const stakePool = bungalow.stakePool;
  // ⚠️ THESE CARDS READ THE LIGHTHOUSE (Streamflow) POOL ONLY. When a bayla-ladder
  // pool is also configured, every "nothing staked" sentence below becomes a claim
  // about a program they never looked at — and telling someone with a live
  // ladder position that they have nothing staked is the worst answer this surface
  // can give. They do not read the ladder; they stop speaking for it. The wallet's
  // ladder locks (and its pool shares) are RoomPositions' card, under these.
  const ladderPool = bungalow.ladderPool;
  const membersOnly = stakePoolMembersOnly(bungalow);

  // Balance — same parsed-token-accounts read the swap page uses.
  useEffect(() => {
    if (!publicKey) return; // disconnected state is fully derived below
    const key = publicKey.toBase58();
    let cancelled = false;
    (async () => {
      try {
        const resp = await connection.getParsedTokenAccountsByOwner(publicKey, { mint: new PublicKey(mint) });
        const amount = resp.value.reduce((sum, a) => {
          const v = (a.account.data.parsed as { info?: { tokenAmount?: { amount?: string } } } | undefined)?.info?.tokenAmount?.amount;
          return sum + (v ? BigInt(v) : 0n);
        }, 0n);
        if (!cancelled) setRead({ key, raw: amount });
      } catch {
        if (!cancelled) setRead({ key, raw: null }); // read failed → render "–", never 0
      }
    })();
    return () => { cancelled = true; };
  }, [connection, publicKey, mint]);

  // USD read — optional, fail-closed: no answer, no number.
  useEffect(() => {
    let cancelled = false;
    getUsdPrices([mint])
      .then((prices) => {
        const p = prices?.[mint];
        if (!cancelled && typeof p === 'number' && p > 0) setUsdPrice(p);
      })
      .catch(() => { /* price surface stays absent */ });
    return () => { cancelled = true; };
  }, [mint]);

  // The lighthouse position. Self-skips entirely for a bungalow with no pool,
  // so the SDK chunk is never fetched for one.
  const loadStake = useCallback(() => {
    if (!stakePool) return () => {};
    // Members-only: nothing it returns is shown without a wallet, so none is read.
    if (membersOnly && !walletKey) return () => {};
    let cancelled = false;
    readPool(stakePool).then((r) => {
      if (!cancelled) setPoolResult(r.ok ? { ok: true, pool: r.pool } : { ok: false });
    });
    if (walletKey) {
      readEntries(stakePool, walletKey).then((r) => {
        if (cancelled) return;
        // A failure is stored too: dropped, it left "Reading your position…" up forever.
        setStakeRead({ key: walletKey, list: r.ok ? r.entries : null });
      });
    }
    return () => { cancelled = true; };
  }, [stakePool, walletKey, membersOnly]);
  useEffect(() => loadStake(), [loadStake, readGen]);

  const balanceLoading = walletKey !== '' && read.key !== walletKey;
  const raw = walletKey !== '' && read.key === walletKey ? read.raw : null;

  const human = raw === null ? null : fromBaseUnits(raw.toString(), decimals);
  const humanNum = human === null ? null : Number(human);
  const usdValue = humanNum !== null && usdPrice !== null ? humanNum * usdPrice : null;
  const trade = bungalowTradeRoute(bungalow, isSolanaSwapLive());
  const explorer = bungalowExplorerUrl(bungalow);

  const mine = walletKey && stakeRead?.key === walletKey ? stakeRead : null;
  const openEntries = mine?.list ? mine.list.filter((e) => e.closedTs === 0) : [];
  // This wallet could not be checked. An outage, not "no position", on either card.
  const stakeReadFailed = mine !== null && mine.list === null;
  const stakedRaw = openEntries.reduce((a, e) => a + e.amountRaw, 0n);
  const stakedUsd = usdPrice !== null ? Number(fromBaseUnits(stakedRaw.toString(), decimals)) * usdPrice : null;
  // A position deep into the u64 accounting band MAY not be payable, so its
  // pending figure is reported separately rather than folded into one confident
  // "Accrued rewards" line — see splitAccruedByRisk. It is separated as a RISK,
  // not written off as a loss: the band contains positions that pay in full.
  const {
    claimableRaw: accruedRaw,
    atRiskRaw,
    atRiskCount,
  } = splitAccruedByRisk(openEntries, poolRead?.rewardPools ?? []);
  const nextUnlock = openEntries.length
    ? Math.min(...openEntries.map((e) => unlockTs(e)))
    : null;
  const stakeLoading = Boolean(stakePool) && walletKey !== '' && !mine;
  // The vault decides whether a stake is currently EARNING anything, and the
  // dashboard says the same thing the pool page does rather than implying a
  // yield by silence.
  const vaultRaw = poolRead
    ? poolRead.rewardPools.reduce<bigint | null>((acc, rp) => (acc === null || rp.fundedRaw === null ? null : acc + rp.fundedRaw), 0n)
    : null;

  /**
   * The pool's two rate facts, stated here exactly as the pool page states
   * them — the CONFIGURED rate and what it is actually paying. Rendered
   * together or not at all: a configured rate without the vault beside it is
   * the half-truth STAKING_LOOK §2.2 exists to stop.
   */
  const poolFacts = (() => {
    const rp = poolRead?.rewardPools[0];
    if (!poolRead || !rp || vaultRaw === null) return null;
    const rate = configuredAnnualRate(poolRead, rp, poolRead.minDurationSecs);
    if (!rateIsPercent(poolRead, rp)) return null;
    return { vaultRaw, ratePct: rate * 100, decimals: rp.decimals, dry: vaultIsMateriallyEmpty(poolRead, rp) };
  })();

  // The wallet's OWN position, shared by the open pool's card and the members-only card.
  const position = (
    <>
      <p className="text-[10px] uppercase tracking-wider mb-1 text-white/60">Staked</p>
      <p className="stat-value text-3xl text-white mb-2 leading-tight">
        {fmtRaw(stakedRaw, decimals)}
        <span className="text-[14px] text-white/60 ml-2">{bungalow.symbol}</span>
      </p>
      {stakedUsd !== null && (
        <p className="text-white/70 text-[13px] -mt-1 mb-2">
          ≈ ${stakedUsd.toLocaleString(undefined, { maximumFractionDigits: 2 })}
          <span className="text-white/40"> · live Jupiter read</span>
        </p>
      )}
      <dl className="text-[12px] space-y-1 mb-3">
        <div className="flex justify-between gap-3">
          <dt className="text-white/60">Accrued rewards</dt>
          <dd className="text-white font-mono">{fmtRaw(accruedRaw, decimals)} {bungalow.symbol}</dd>
        </div>
        {atRiskCount > 0 && (
          <div className="flex justify-between gap-3">
            <dt style={{ color: '#e3b341' }}>At risk (claim may revert)</dt>
            <dd className="font-mono" style={{ color: '#e3b341' }}>
              {fmtRaw(atRiskRaw, decimals)} {bungalow.symbol}
            </dd>
          </div>
        )}
        <div className="flex justify-between gap-3">
          <dt className="text-white/60">Open positions</dt>
          <dd className="text-white font-mono">{openEntries.length}</dd>
        </div>
        {nextUnlock !== null && (
          <div className="flex justify-between gap-3">
            <dt className="text-white/60">Next unlock</dt>
            <dd className="text-white font-mono">{new Date(nextUnlock * 1000).toLocaleDateString()}</dd>
          </div>
        )}
      </dl>
      {/* Without the pool's reward pools, splitAccruedByRisk sees none: at-risk
          accrual would read as ordinary and an empty vault could not show. */}
      {poolReadFailed && (
        <div role="status" className="mb-3">
          <Tell tone="warn" short="Pool not read: vault unchecked">
            The pool could not be read: rewards at risk could not be separated and the vault
            could not be checked. An outage.
          </Tell>
          <button type="button" onClick={retryReads} className="min-h-[44px] underline underline-offset-2">Try again</button>
        </div>
      )}
      {atRiskCount > 0 && (
        <p className="text-[11px] mb-3" style={{ color: '#e3b341' }}>
          {atRiskCount === 1 ? 'One position' : `${atRiskCount} positions`} may not claim. Your principal is safe.
        </p>
      )}
      {vaultRaw === 0n && (
        <p className="text-[11px] mb-3" style={{ color: '#e3b341' }}>
          Empty vault: nothing is paid today. Your principal comes back at unlock.
        </p>
      )}
      <Link to={`/earn/${bungalow.id}`} className="btn-secondary px-4 py-2 text-[12px] inline-block">Manage position</Link>
      {(atRiskCount > 0 || vaultRaw === 0n) && (
        <FinePrint className="mt-2">
          {atRiskCount > 0 && (
            <p>Try anyway: a revert costs the network fee only.</p>
          )}
          {atRiskCount > 0 && (
            <p>
              {atRiskCount === 1 ? 'One position is' : `${atRiskCount} positions are`}{' '}
              older than the last change to this pool&rsquo;s reward rate, and positions
              opened before that change have not been able to claim since. Try the claim
              anyway: a revert costs the network fee and nothing more, and the chain is the
              only thing that knows for certain. Your principal is safe either way.
            </p>
          )}
          {vaultRaw === 0n && (
            <p>
              The reward vault is empty, so nothing is being paid out today. Your
              principal is untouched and comes back at unlock.
            </p>
          )}
        </FinePrint>
      )}
    </>
  );

  return (
    <div className="relative min-h-screen">
      <div className="fixed inset-0 z-0" style={{ background: '#060c1a' }}>
        <ArtImg pageId="bungalow-dashboard" idx={0} alt="" loading="lazy" className="w-full h-full object-cover" />
        <div className="absolute inset-0" style={{ background: 'rgba(6,12,26,0.6)' }} />
        {/* Live light over the page's art and its scrim: it only adds light (components/fx/FxLight.tsx). */}
        <FxLight variant="fill" strength={0.5} />
      </div>
      <div className="relative z-10 page-column mx-auto px-4 md:px-6 pt-8 pb-16">
        <div className="mb-6">
          <h1 className="heading-luxury text-3xl md:text-5xl text-white tracking-tight mb-3">
            {bungalow.symbol} Dashboard.
          </h1>
          <p className="text-white/85 text-[15px] max-w-lg leading-relaxed">
            Your {bungalow.symbol}: held, staked, and for how long.
          </p>
        </div>

        {/* Every pool's rewards in one press (owner, 2026-10-30); drawn only while there is
            something to claim. It signs with this page's Solana connection. */}
        <HarvestCard quiet />

        {/* ── Your standing: three cards, one row ───────────────────────── */}
        {/* fx-stagger: on a phone the cards below the first rise in one after another (styles/fx.css). */}
        <div className="fx-stagger grid grid-cols-1 md:grid-cols-3 gap-4">
          {/* Wallet / balance. data-fx-surface: it paints its own art and veil, so the pointer's light lands over them. */}
          <div className="relative overflow-hidden rounded-2xl glass-card-animated" data-fx-surface="" style={{ border: '1px solid var(--color-purple-75)' }}>
            <div className="absolute inset-0">
              <ArtImg pageId="bungalow-dashboard" idx={1} alt="" loading="lazy" className="w-full h-full object-cover" />
            </div>
            <div className="absolute inset-0" style={{ background: 'rgba(4,9,18,0.82)' }} />
            <div className="relative z-10 p-5 h-full flex flex-col">
              {!publicKey ? (
                <>
                  <h2 className="heading-luxury text-lg text-white mb-4">Connect to see your {bungalow.symbol}</h2>
                  <button type="button" onClick={openConnect} className="btn-primary px-5 py-2.5 text-[13px] mt-auto self-start">
                    Connect Solana Wallet
                  </button>
                  <FinePrint className="mt-2">
                    <p>
                      {membersOnly ? 'Your balance and your heat' : 'Your balance, your lighthouse position and your heat'}, read
                      straight off the chain. Connecting signs nothing and moves nothing: every deposit is a separate signature
                      you make on the{' '}
                      <Link to={`/earn/${bungalow.id}`} className="underline underline-offset-2 hover:text-white">pool page</Link>.
                    </p>
                  </FinePrint>
                </>
              ) : (
                <>
                  <div className="flex items-center justify-between gap-3 flex-wrap mb-3">
                    <p className="text-[10px] uppercase tracking-wider font-mono" style={{ color: 'var(--color-kyle)' }}>
                      {publicKey.toBase58().slice(0, 4)}…{publicKey.toBase58().slice(-4)}
                    </p>
                    <button type="button" onClick={() => { void disconnect(); }} className="text-white/50 hover:text-white text-[11px] underline underline-offset-2">
                      Disconnect
                    </button>
                  </div>
                  <p className="text-[10px] uppercase tracking-wider mb-1 text-white/60">In your wallet</p>
                  <p className="stat-value text-3xl text-white mb-1 leading-tight">
                    {balanceLoading ? '…' : human !== null ? localeCut(human, 2) : '\u2013'}
                    <span className="text-[14px] text-white/60 ml-2">{bungalow.symbol}</span>
                  </p>
                  {usdValue !== null && (
                    <p className="text-white/70 text-[13px]">
                      ≈ ${usdValue.toLocaleString(undefined, { maximumFractionDigits: 2 })}
                      <span className="text-white/40"> · live Jupiter read</span>
                    </p>
                  )}
                  {!balanceLoading && raw === null && (
                    <p className="text-[12px]" style={{ color: '#f0b26b' }}>Balance could not be read. That is an outage, not a zero.</p>
                  )}
                </>
              )}
            </div>
          </div>

          {/* Lighthouse position */}
          {stakePool && !membersOnly && (
            <div className="relative isolate rounded-2xl p-5" style={CARD}>
              <CardArt pageId="bungalow-dashboard" idx={2} />
              <p className="text-[10px] uppercase tracking-wider mb-2" style={{ color: 'var(--color-kyle)' }}>At the lighthouse</p>
              {!publicKey ? (
                <>
                  <h2 className="heading-luxury text-lg text-white mb-3">The pool is live</h2>
                  <PoolFacts facts={poolFacts} failed={poolReadFailed} onRetry={retryReads} symbol={bungalow.symbol} />
                  <Link to={`/earn/${bungalow.id}`} className="btn-secondary px-4 py-2 text-[12px] inline-block">See the pool</Link>
                  <FinePrint className="mt-2">
                    <p>
                      Connect above and your position appears here.{' '}
                      {bungalow.symbol} staking runs on an audited Streamflow pool, non-custodial
                      and readable by anyone.
                      {ladderPool ? ' There is a lock-ladder pool too; the pool page covers both.' : ''}
                    </p>
                    {poolFacts?.vaultRaw === 0n && <p>{EMPTY_VAULT_NOTE}</p>}
                  </FinePrint>
                </>
              ) : stakeLoading ? (
                <p className="text-white/70 text-[13px]">Reading your position…</p>
              ) : stakeReadFailed ? (
                // Before the "nothing staked" branch, which a failed read (no
                // entries) would otherwise fall straight into.
                <div role="status">
                  <Tell tone="warn" short="Position not read: not an empty result">
                    This wallet could not be checked for a position in the lighthouse pool.
                    That is an outage, not an empty result.
                  </Tell>
                  <button type="button" onClick={retryReads} className="min-h-[44px] underline underline-offset-2">Try again</button>
                </div>
              ) : openEntries.length === 0 ? (
                <>
                  <h2 className="heading-luxury text-lg text-white mb-2">
                    {ladderPool ? 'Nothing in the lighthouse pool' : 'Nothing staked yet'}
                  </h2>
                  <p className="text-white/80 text-[12px] leading-relaxed mb-3">
                    {ladderPool
                      ? 'You have no open stake in the lighthouse pool.'
                      : `You hold ${bungalow.symbol} but have no open stake.`}
                  </p>
                  <PoolFacts facts={poolFacts} failed={poolReadFailed} onRetry={retryReads} symbol={bungalow.symbol} />
                  <Link to={`/earn/${bungalow.id}`} className="btn-primary px-4 py-2 text-[12px] inline-block">Stake {bungalow.symbol}</Link>
                  <FinePrint className="mt-2">
                    {poolFacts?.vaultRaw === 0n && <p>{EMPTY_VAULT_NOTE}</p>}
                    <p>
                      {ladderPool ? (
                        <>
                          This card reads that pool only. {bungalow.symbol} also has a lock-ladder
                          pool; your locks there are listed under Your positions.
                        </>
                      ) : (
                        <>
                          The pool page shows every lock length, what each one is configured to pay,
                          and what the reward vault actually holds today.
                        </>
                      )}
                    </p>
                  </FinePrint>
                </>
              ) : (
                position
              )}
            </div>
          )}

          {/* A MEMBERS-ONLY POOL: a wallet with an open position keeps its own view;
              everyone else, loading and disconnected included, gets the ladder card,
              so a non-member never sees the old pool flash up. */}
          {membersOnly && (openEntries.length > 0 ? (
            <div className="relative isolate rounded-2xl p-5" style={CARD}>
              <CardArt pageId="bungalow-dashboard" idx={3} />
              <p className="text-[10px] uppercase tracking-wider mb-2" style={{ color: 'var(--color-kyle)' }}>The lighthouse pool · retired</p>
              <p className="text-white/60 text-[11px] leading-relaxed mb-3">
                It takes no new stakes. Claim and withdraw under the lock ladder.
              </p>
              {position}
            </div>
          ) : (
            <div className="relative isolate rounded-2xl p-5" style={CARD}>
              <CardArt pageId="bungalow-dashboard" idx={4} />
              <p className="text-[10px] uppercase tracking-wider mb-2" style={{ color: 'var(--color-kyle)' }}>Staking</p>
              <h2 className="heading-luxury text-lg text-white mb-2">The lock ladder</h2>
              <p className="text-white/80 text-[12px] leading-relaxed mb-3">
                {bungalow.symbol} stakes on the venue&rsquo;s own lock ladder.
              </p>
              <Link to={`/earn/${bungalow.id}`} className="btn-primary px-4 py-2 text-[12px] inline-block">Stake {bungalow.symbol}</Link>
              <FinePrint className="mt-2">
                <p>
                  {bungalow.symbol} staking runs on the venue&rsquo;s own lock ladder. Its terms are
                  read live on the pool page; your locks there are listed under Your positions.
                </p>
              </FinePrint>
              {stakeReadFailed && (
                <div role="status" className="mt-3">
                  <Tell tone="warn" short="Positions not read: not an empty result">
                    Your {bungalow.symbol} positions could not be checked right now. That is an
                    outage, not an empty result.
                  </Tell>
                  <button type="button" onClick={retryReads} className="min-h-[44px] underline underline-offset-2">Try again</button>
                </div>
              )}
            </div>
          ))}

          {/* Where to go next + the contract, which this page never showed. */}
          <div className="relative isolate rounded-2xl p-5" style={CARD}>
            <CardArt pageId="bungalow-dashboard" idx={5} />
            <p className="text-[10px] uppercase tracking-wider mb-3" style={{ color: 'var(--color-kyle)' }}>Live surfaces</p>
            <div className="flex flex-wrap gap-2 mb-4">
              {trade && ('to' in trade ? (
                <Link to={trade.to} className="btn-primary px-4 py-2 text-[12px] inline-block text-center">Trade {bungalow.symbol}</Link>
              ) : (
                <a href={trade.href} target="_blank" rel="noopener noreferrer"
                  aria-label={`${trade.kind === 'chart' ? `${bungalow.symbol} chart` : `Trade ${bungalow.symbol}`} (opens in new tab)`}
                  className="btn-primary px-4 py-2 text-[12px] inline-block text-center">{trade.kind === 'chart' ? `${bungalow.symbol} chart` : `Trade ${bungalow.symbol}`} ↗</a>
              ))}
              <Link to={`/earn/${bungalow.id}`} className="btn-secondary px-4 py-2 text-[12px]">{membersOnly ? 'The lock ladder' : 'The lighthouse pool'}</Link>
              {/* The doors that lead away from money lean and catch the light (styles/fx.css); Trade and the pool stay still. */}
              {bungalow.address && (
                <Link to={bungalowScanRoute(bungalow)!} data-fx-magnet="" data-fx-sheen="" className="btn-secondary px-4 py-2 text-[12px]">Scan {bungalow.symbol}</Link>
              )}
              <Link to="/nakamigos" data-fx-magnet="" data-fx-sheen="" className="btn-secondary px-4 py-2 text-[12px]">Marketplace</Link>
              <Link to="/nft-finance" data-fx-magnet="" data-fx-sheen="" className="btn-secondary px-4 py-2 text-[12px]">NFT loans</Link>
              {(bungalow.pools ?? []).map((p) => (
                <a key={p.url} href={p.url} target="_blank" rel="noopener noreferrer"
                  aria-label={`${p.label} (opens in new tab)`}
                  data-fx-magnet="" data-fx-sheen=""
                  className="btn-secondary px-4 py-2 text-[12px]">
                  {p.label} ↗
                </a>
              ))}
            </div>
            {bungalow.address && (
              <div className="inline-flex items-center gap-3 flex-wrap rounded-lg p-2.5" style={{ background: 'rgba(0,0,0,0.6)', border: '1px solid var(--color-kyle-40)' }}>
                <span className="text-[10px] uppercase tracking-wider" style={{ color: 'var(--color-kyle)' }}>Contract</span>
                <CopyButton text={bungalow.address} display={shortenAddress(bungalow.address, 6)} className="font-mono text-[12px]" style={{ color: 'var(--color-kyle)' }} />
                {explorer && (
                  <a href={explorer} target="_blank" rel="noopener noreferrer" aria-label="View token on block explorer (opens in new tab)" className="text-[11px] underline underline-offset-2 text-white/70 hover:text-white">
                    explorer ↗
                  </a>
                )}
              </div>
            )}
          </div>
        </div>

        {publicKey && <RoomPositions bungalow={bungalow} wallet={walletKey} readGen={readGen} />}

        {/* The market — chart + numbers for her own pool. The classic dashboard
            leads with a TOWELI chart; this is the same answer for this token,
            and it self-hides for a bungalow with no declared market pool. */}
        {bungalow.market && (
          <div className="mt-6">
            <BungalowMarket bungalow={bungalow} />
          </div>
        )}

        {/* The burn follows the market wherever a live bungalow shows its market. */}
        {bungalow.address && (
          <div className="mt-6">
            <BungalowBurn bungalow={bungalow} />
          </div>
        )}

        {bungalow.address && (
          <div className="mt-6">
            <BungalowHolders bungalow={bungalow} />
          </div>
        )}

        {/* Heat — prefilled with the connected wallet. */}
        <HeatCard defaultAddress={publicKey?.toBase58()} />
      </div>
    </div>
  );
}

/**
 * The pool's rate, never without the vault that has to back it; a failed read says so.
 * Over an empty vault the rate is not printed at all (island, answer seventeen item 3).
 */
function PoolFacts({ facts, failed, onRetry, symbol }: {
  facts: { vaultRaw: bigint; ratePct: number; decimals: number; dry: boolean } | null;
  failed: boolean;
  onRetry: () => void;
  symbol: string;
}) {
  if (failed) {
    return (
      <div role="status" className="mb-3">
        <Tell tone="warn" short="Rate and vault: not read">
          The pool&rsquo;s rate and reward vault could not be read. An outage, not an empty vault.
        </Tell>
        <button type="button" onClick={onRetry} className="min-h-[44px] underline underline-offset-2">Try again</button>
      </div>
    );
  }
  if (!facts) return null;
  const empty = facts.vaultRaw === 0n;
  return (
    <dl className="text-[12px] space-y-1 mb-3">
      {!facts.dry && (
        <div className="flex justify-between gap-3">
          <dt className="text-white/60">Configured rate</dt>
          <dd className="text-white font-mono">
            {facts.ratePct.toLocaleString(undefined, { maximumFractionDigits: 1 })}% APR
          </dd>
        </div>
      )}
      <div className="flex justify-between gap-3">
        <dt className="text-white/60">Reward vault</dt>
        <dd className="font-mono" style={{ color: facts.dry ? '#e3b341' : '#ffffff' }}>
          {fmtRaw(facts.vaultRaw, facts.decimals)} {symbol}
        </dd>
      </div>
      {facts.dry && (
        <p className="text-[11px] pt-1" style={{ color: '#e3b341' }}>
          {empty ? 'Empty vault' : 'Vault effectively empty'}: it pays nothing until someone funds it.
        </p>
      )}
    </dl>
  );
}

const NO_ROWS: Leg<PositionRow> = { status: 'ok', rows: [] };

/**
 * The wallet's locks on this room's lock ladder and its shares in the venue's pools paired with
 * this room's coin, each with what it holds in USD, and their total (owner, 2026-10-30: "the
 * dashboard doesnt show the dollar value of lp or staking value"). Read by the island board's own
 * readers (lib/wallet/readSolanaWallet.ts), so the room and the board give the same figures.
 *
 * A read that failed is an outage line with Try again, never an empty card; a total is printed
 * only over a whole read with every position priced. With nothing in this room, it draws nothing:
 * the lock ladder card above says where to start.
 */
function RoomPositions({ bungalow, wallet, readGen }: { bungalow: Bungalow; wallet: string; readGen: number }) {
  // Kept with the wallet it was read for: a Refresh keeps the rows on screen until the new ones land.
  const [read, setRead] = useState<{ wallet: string; legs: Leg<PositionRow>[] } | null>(null);
  const [retries, setRetries] = useState(0);
  const ladderPool = bungalow.ladderPool;
  useEffect(() => {
    let cancelled = false;
    // This room's own ladder: BAYLA's is not the only one (owner, 2026-10-31).
    void Promise.all([ladderPool ? readSolanaLadder(wallet, { ...bungalow, ladderPool }) : Promise.resolve(NO_ROWS), readSolanaPoolShares(wallet)])
      .then((legs) => { if (!cancelled) setRead({ wallet, legs }); });
    return () => { cancelled = true; };
  }, [bungalow, ladderPool, wallet, readGen, retries]);

  if (!read || read.wallet !== wallet) {
    return <p className="mt-4 text-white/70 text-[13px]">Reading your locks and pool shares…</p>;
  }
  const legs = read.legs.map((l): Leg<PositionRow> => (l.status === 'ok' ? { status: 'ok', rows: l.rows.filter((r) => r.roomId === bungalow.id) } : l));
  const rows = legs.flatMap((l) => (l.status === 'ok' ? l.rows : []));
  const unread = legs.some((l) => l.status === 'unread');
  if (!rows.length && !unread) return null;
  const total = holdingsTotal(legs);

  return (
    <div className="fx-rise relative isolate rounded-2xl p-5 mt-4" style={CARD}>
      <CardArt pageId="bungalow-dashboard" idx={8} />
      <p className="text-[10px] uppercase tracking-wider mb-2" style={{ color: 'var(--color-kyle)' }}>Your positions</p>
      {rows.length > 0 && (
        <>
          <p className="stat-value text-3xl text-white leading-tight">{total.kind === 'total' ? `≈ ${fmtUsd(total.usd)}` : '—'}</p>
          <p className="text-white/50 text-[11px] mb-3">
            {total.kind === 'total' ? 'What your locks and pool shares hold, at the live Jupiter price.'
              : unread ? 'No total while a part could not be read.' : 'No total while a position has no price.'}
          </p>
          <ul className="divide-y divide-white/10">
            {rows.map((r) => (
              <li key={r.key} className="py-2.5 flex items-start justify-between gap-4">
                <div className="min-w-0">
                  {r.to ? (
                    <Link to={r.to} className="text-white text-[14px] font-semibold underline-offset-2 hover:underline">{r.title}</Link>
                  ) : (
                    <span className="text-white text-[14px] font-semibold">{r.title}</span>
                  )}
                  <p className="mt-0.5 flex flex-wrap gap-x-3 font-mono text-[12px] text-white/60">
                    {r.facts.map((f) => <span key={f}>{f}</span>)}
                  </p>
                </div>
                <p className="shrink-0 font-mono text-[14px] text-white tabular-nums">{r.usd !== null ? `≈ ${fmtUsd(r.usd)}` : 'no price read'}</p>
              </li>
            ))}
          </ul>
        </>
      )}
      {unread && (
        <div role="status" className="mt-2">
          <Tell tone="warn" short="Some positions not read: no total">
            Some of your {bungalow.symbol} locks or pool shares could not be read. That is an outage, not an empty result.
          </Tell>
          <button type="button" onClick={() => setRetries((n) => n + 1)} className="min-h-[44px] underline underline-offset-2">Try again</button>
        </div>
      )}
    </div>
  );
}
