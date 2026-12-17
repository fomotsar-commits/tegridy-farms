import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { useAccount, useChainId, useReadContracts, useSwitchChain, useWriteContract, useWaitForTransactionReceipt } from 'wagmi';
import { parseUnits } from 'viem';
import { toast } from 'sonner';
import { ConnectButton } from '@rainbow-me/rainbowkit';
import type { Bungalow } from '../../lib/bungalows';
import { LIGHTHOUSE_STAKING_ABI, ERC20_ABI } from '../../lib/contracts';
import { deriveEvmLighthouse, fmtRaw, fmtRunway } from '../../lib/evmLighthouse';
import { noteReplacement, RECEIPT_WAIT_TIMEOUT_MS, receiptOutcome, STILL_PENDING_ADVICE, surfaceTxError } from '../../lib/txErrors';
import { getTxUrl, getAddressUrl } from '../../lib/explorer';
import { CopyButton } from '../ui/CopyButton';
import { shortenAddress } from '../../lib/formatting';
import { CardArt } from '../ui/CardArt';
import { useOnStakesChanged } from '../../lib/harvest/stakesChanged';
import { FinePrint } from '../ui/FinePrint';
import { Tell } from '../ui/Tell';
import { rewardsEndedLine, rewardsHaveEnded, rewardsZeroLine } from '../../lib/rewardsEnded';
import { publishRewardLevel, windowRewardLevel } from '../../lib/rewardLevel';

import { PositionMark, positionHost } from '../ui/PositionMark';
/**
 * The EVM lighthouse — live staking card for a bungalow whose pool is the
 * VENDORED Synthetix StakingRewards (contracts/src/vendor/, provenance D8).
 *
 * Same honesty contract as the Solana card, re-derived for this program
 * (the math lives in lib/evmLighthouse.ts so it is unit-pinned):
 *  - the VAULT headline is balance − principal (same-token law), never the
 *    raw pool balance;
 *  - paying-now vs configured are shown separately and never conflated;
 *    paying-now is a real labeled 0 the second the period ends;
 *  - a failed read is an OUTAGE card, never a rendered zero;
 *  - NO LOCKS: stake and withdraw are free at any time and withdraw moves
 *    principal only — an empty vault can never hold an exit hostage. (The
 *    Solana lighthouse HAS locks and its 6012 class; do not copy that copy
 *    here, and say the difference out loud.)
 *  - staking while the vault is empty and a rate runs is allowed (exits are
 *    free) and the card says it earns nothing until funding lands; a rate of 0
 *    or an ended period takes no new stake (owner, 2026-10-14).
 */

const CHAIN_IDS: Record<string, number> = { ethereum: 1, base: 8453 };
const CHAIN_LABEL: Record<number, string> = { 1: 'Ethereum', 8453: 'Base' };
// Static-shape read batch (wagmi types collapse on conditional spreads): user
// reads always run, against a placeholder when disconnected — same pattern as
// useAddLiquidity. Placeholder results are simply never shown.
const PLACEHOLDER_ADDR = '0x0000000000000000000000000000000000000001' as const;

export function EvmLighthousePoolLive({ bungalow, harvest }: { bungalow: Bungalow & { stakePool: string }; harvest?: ReactNode }) {
  const pool = bungalow.stakePool as `0x${string}`;
  const token = (bungalow.address ?? '') as `0x${string}`;
  const poolChainId = CHAIN_IDS[bungalow.chain] ?? 1;
  const accent = bungalow.accent ?? 'var(--color-kyle)';

  const { address: user, isConnected } = useAccount();
  const walletChainId = useChainId();
  const { switchChain } = useSwitchChain();
  const onPoolChain = walletChainId === poolChainId;

  const [amount, setAmount] = useState('');
  const [busy, setBusy] = useState<null | 'approve' | 'stake' | 'withdraw' | 'claim' | 'exit'>(null);
  // Wall-clock for period/runway math, ticked outside render (hooks purity).
  const [nowSecs, setNowSecs] = useState<bigint>(0n);
  useEffect(() => {
    const tick = () => setNowSecs(BigInt(Math.floor(Date.now() / 1000)));
    tick();
    const id = window.setInterval(tick, 30_000);
    return () => window.clearInterval(id);
  }, []);
  const userAddr = user ?? PLACEHOLDER_ADDR;

  // One pinned batch — reads always target the POOL's chain (F201 pattern),
  // so a wrong-network wallet still sees true figures instead of empty reverts.
  const poolC = { address: pool, abi: LIGHTHOUSE_STAKING_ABI, chainId: poolChainId } as const;
  const tokenC = { address: token, abi: ERC20_ABI, chainId: poolChainId } as const;
  const { data: reads, isLoading, refetch } = useReadContracts({
    contracts: [
      { ...poolC, functionName: 'totalSupply' },
      { ...tokenC, functionName: 'balanceOf', args: [pool] },
      { ...poolC, functionName: 'rewardRate' },
      { ...poolC, functionName: 'periodFinish' },
      { ...poolC, functionName: 'rewardsDuration' },
      { ...tokenC, functionName: 'decimals' },
      { ...poolC, functionName: 'balanceOf', args: [userAddr] },
      { ...poolC, functionName: 'earned', args: [userAddr] },
      { ...tokenC, functionName: 'balanceOf', args: [userAddr] },
      { ...tokenC, functionName: 'allowance', args: [userAddr, pool] },
      // AUDIT FIX TF-035 (breadth): prove this pool really stakes THIS
      // bungalow's token before any figure is trusted. EvmLadderPoolLive has
      // carried this since its design review; the finding named the Solana
      // card, and checking the other direction showed THIS card was missing it
      // too. A mispasted `stakePool` in the registry would otherwise render a
      // stranger pool's numbers under our symbol.
      { ...poolC, functionName: 'stakingToken' },
    ],
    query: { refetchInterval: 30_000 },
  });
  // Harvest on this page claims the same rewards: read again when it runs (lib/harvest/stakesChanged.ts).
  const [me] = useState(() => ({}));
  useOnStakesChanged(me, () => void refetch());

  const big = (i: number): bigint | null => {
    const r = reads?.[i];
    return r && r.status === 'success' ? (r.result as bigint) : null;
  };
  const decimals = (() => {
    const r = reads?.[5];
    return r && r.status === 'success' ? Number(r.result) : bungalow.decimals ?? 18;
  })();
  // AUDIT FIX TF-035 (breadth) — index 10, the stakingToken read appended above.
  const poolToken = reads?.[10]?.status === 'success' ? String(reads[10].result) : null;
  const identityMismatch = poolToken !== null && poolToken.toLowerCase() !== token.toLowerCase();

  const view = useMemo(
    () =>
      deriveEvmLighthouse(
        {
          totalStakedRaw: big(0),
          poolTokenBalanceRaw: big(1),
          rewardRateRaw: big(2),
          periodFinishSecs: big(3),
          rewardsDurationSecs: big(4),
          userStakedRaw: user ? big(6) : null,
          userEarnedRaw: user ? big(7) : null,
        },
        nowSecs,
      ),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [reads, user, nowSecs],
  );
  const userStakedRaw = user ? big(6) : null;
  const userEarnedRaw = user ? big(7) : null;
  const userTokenRaw = user ? big(8) : null;
  const allowanceRaw = user ? big(9) : null;

  const { writeContractAsync } = useWriteContract();
  const [lastHash, setLastHash] = useState<`0x${string}` | undefined>(undefined);
  // wagmi's isSuccess only means FETCHED; only receipt.status is the truth
  // (receipt-status audit, 2026-08-24). 2026-09-17: and a revert never arrives
  // as a receipt — wagmi THROWS on one — so "REVERTED on-chain" below never
  // rendered: a revert, and a receipt nobody could read, both said "pending"
  // for good. receiptOutcome splits wagmi's `isError` into the two.
  // And a receipt is only proof of its OWN transaction: a deposit the wallet
  // cancelled resolves with the cancel's success receipt (see lib/txErrors.ts).
  const lastOutcome = receiptOutcome(
    useWaitForTransactionReceipt({ hash: lastHash, chainId: poolChainId, onReplaced: noteReplacement, timeout: RECEIPT_WAIT_TIMEOUT_MS }),
    lastHash,
  );

  const amountRaw = (() => {
    try {
      return amount.trim() ? parseUnits(amount.trim(), decimals) : 0n;
    } catch {
      return null; // unparseable input — buttons disable, no throw at render
    }
  })();
  const needsApproval =
    amountRaw !== null && amountRaw > 0n && allowanceRaw !== null && allowanceRaw < amountRaw;

  async function send(kind: 'approve' | 'stake' | 'withdraw' | 'claim' | 'exit') {
    if (!user) return;
    setBusy(kind);
    try {
      let hash: `0x${string}`;
      if (kind === 'approve') {
        hash = await writeContractAsync({ ...tokenC, functionName: 'approve', args: [pool, amountRaw ?? 0n] });
      } else if (kind === 'stake') {
        hash = await writeContractAsync({ ...poolC, functionName: 'stake', args: [amountRaw ?? 0n] });
      } else if (kind === 'withdraw') {
        hash = await writeContractAsync({ ...poolC, functionName: 'withdraw', args: [amountRaw ?? 0n] });
      } else if (kind === 'claim') {
        hash = await writeContractAsync({ ...poolC, functionName: 'getReward' });
      } else {
        hash = await writeContractAsync({ ...poolC, functionName: 'exit' });
      }
      setLastHash(hash);
      toast.success(
        <span>
          {kind === 'approve' ? 'Approval submitted — stake once it confirms.' : 'Submitted.'}{' '}
          <a href={getTxUrl(poolChainId, hash)} target="_blank" rel="noopener noreferrer" className="underline">tx ↗</a>
        </span>,
      );
      setTimeout(() => { void refetch(); }, 4_000);
    } catch (e) {
      surfaceTxError(e, toast);
    } finally {
      setBusy(null);
    }
  }

  const unfunded = view.vaultRaw !== null && view.vaultRaw === 0n;
  const notPaying = view.payingNowRawPerSec !== null && view.payingNowRawPerSec === 0n;
  // A landed periodFinish in the past, or a pool paying 0 now (never funded, or a
  // rate of 0): no new stake (owner, 2026-10-14), and that outranks the unfunded
  // note, which invites a stake. Withdraw, claim and exit stay. An unread end or
  // rate holds Stake.
  const periodFinishRaw = big(3);
  const rewardsEnded = rewardsHaveEnded(periodFinishRaw, nowSecs);
  const paysNothing = !rewardsEnded && notPaying;
  const stakeClosed = rewardsEnded || paysNothing || periodFinishRaw === null || big(2) === null;
  // What the page's big word is filled to: how much of the funded window is still ahead.
  const rewardLevel = identityMismatch ? null : windowRewardLevel({ rateRaw: big(2), finishSecs: big(3), durationSecs: big(4) }, Number(nowSecs));
  useEffect(() => publishRewardLevel(bungalow.id, rewardLevel));
  useEffect(() => () => publishRewardLevel(bungalow.id, null), [bungalow.id]);

  return (
    // data-fx-surface: the card paints its own veil over its art, so the pointer's light is drawn above
    // the veil and under the words (styles/fx.css), as on the swap card. Nothing on the card moves.
    <div className={positionHost('relative isolate overflow-hidden rounded-2xl glass-card-animated', userStakedRaw !== null && userStakedRaw > 0n)} data-fx-surface="" style={{ border: '1px solid var(--color-purple-75)' }}>
      <PositionMark inPosition={userStakedRaw !== null && userStakedRaw > 0n} />
      <CardArt pageId="evm-lighthouse-pool-live" idx={0} scrim="transparent" />
      {/* ART VISIBILITY 2026-08-31 (owner): this scrim was 0.85 and the
          resident's art underneath was barely readable — a dark page scrim
          plus a dark card scrim stacked into near-black. Lightened hard.
          Safe because the dense copy inside sits on its OWN panels
          (rgba(0,0,0,0.4-0.6) blocks), so contrast is carried there and
          not by drowning the whole card. */}
      <div className="absolute inset-0" style={{ background: 'rgba(4,9,18,0.52)' }} />
      <div className="relative z-10 p-6">
        <p className="text-[10px] uppercase tracking-wider mb-2" style={{ color: accent }}>
          The lighthouse · {CHAIN_LABEL[poolChainId]}
        </p>
        <h2 className="heading-luxury text-xl text-white mb-1">Stake {bungalow.symbol}</h2>
        <div className="flex items-center gap-2 mb-4">
          <CopyButton text={pool} display={shortenAddress(pool, 6)} className="font-mono text-[11px]" style={{ color: 'var(--color-kyle)' }} />
          <a href={getAddressUrl(poolChainId, pool)} target="_blank" rel="noopener noreferrer" aria-label="View pool on block explorer (opens in new tab)" className="text-[11px] underline underline-offset-2 text-white/60 hover:text-white">
            explorer ↗
          </a>
        </div>

        {identityMismatch ? (
          // AUDIT FIX TF-035 (breadth): a configuration error, not a network
          // problem — so no figures, and nothing below can send a transaction.
          // Same wording and styling as EvmLadderPoolLive.tsx:175-180.
          <Tell tone="bad" className="mb-4" short="Wrong staking token: nothing shown or sent">
            This pool does not stake {bungalow.symbol}. It reports {shortenAddress(poolToken ?? '', 6)} as its staking
            token. That is a configuration error, not a network problem, so no figures are shown and nothing here
            will send a transaction.
          </Tell>
        ) : !view.coreKnown && !isLoading ? (
          // OUTAGE, not zeros: some core read failed.
          <Tell tone="warn" className="mb-4" short="Pool not read: figures withheld">
            The pool could not be read just now. Figures are withheld rather than shown
            as zeros. Refresh, or check the explorer link above.
          </Tell>
        ) : (
          <>
            {/* The vault headline — balance MINUS principal, per the same-token law. */}
            <div className="grid grid-cols-2 gap-3 mb-4">
              <Stat label="Reward vault (funded)" value={`${fmtRaw(view.vaultRaw, decimals)} ${bungalow.symbol}`} title="token.balanceOf(pool) minus staked principal — the raw balance would count stakers' own tokens as funding." />
              <Stat label="Total staked" value={`${fmtRaw(big(0), decimals)} ${bungalow.symbol}`} />
              <Stat
                label="Paying now"
                value={
                  view.payingNowRawPerSec === null
                    ? '—'
                    : `${fmtRaw(view.payingNowRawPerSec * 86_400n, decimals)} ${bungalow.symbol}/day`
                }
                title="Pool-wide rate this second. Zero after the reward period ends — a real zero, not a display bug."
              />
              <Stat
                label="Runway"
                value={fmtRunway(view.runwaySecs)}
                title="periodFinish minus now — exact and on-chain, not an estimate."
              />
            </div>

            {rewardsEnded && periodFinishRaw !== null ? (
              <p className="text-[12px] mb-4" style={{ color: '#f0b26b' }} data-testid="lighthouse-rewards-ended">
                {rewardsEndedLine(periodFinishRaw)}
              </p>
            ) : paysNothing ? (
              <p className="text-[12px] mb-4" style={{ color: '#f0b26b' }} data-testid="lighthouse-rewards-zero">
                {rewardsZeroLine(periodFinishRaw === 0n)}
              </p>
            ) : unfunded && (
              <div className="text-[12px] mb-4 rounded-lg p-3" style={{ background: 'rgba(240,178,107,0.08)', border: '1px solid rgba(240,178,107,0.35)', color: '#f0b26b' }}>
                <p className="m-0">The reward vault is unfunded, so staking earns nothing yet.</p>
                <FinePrint summary="Why">
                  <p className="m-0">
                    The reward vault is unfunded, so staking works but earns nothing until funding
                    lands. Unlike the Solana lighthouse, your principal is NEVER at the vault&apos;s
                    mercy here: withdraw is free at any time and moves principal only.
                  </p>
                </FinePrint>
              </div>
            )}

            <p className="text-[11px] text-white/55 mb-1">
              No locks on this pool: stake and withdraw free, anytime.
            </p>
            <FinePrint summary="How it works" className="mb-3">
              <p className="m-0">
                Rewards accrue per second while a funded period runs, and claiming is separate
                from withdrawing.
              </p>
            </FinePrint>

            {/* Every pool's rewards in one press, in this card (owner, 2026-10-30), on any network:
                Harvest switches the wallet itself. Drawn only while there is something to claim. */}
            {harvest}
            {isConnected && user ? (
              !onPoolChain ? (
                <button
                  type="button"
                  onClick={() => switchChain({ chainId: poolChainId })}
                  className="btn-primary px-6 py-2.5 text-[13px]"
                >
                  Switch wallet to {CHAIN_LABEL[poolChainId]}
                </button>
              ) : (
                <>
                  <div className="grid grid-cols-2 gap-3 mb-3">
                    <Stat label="Your stake" value={`${fmtRaw(userStakedRaw, decimals)} ${bungalow.symbol}`} />
                    <Stat label="Claimable" value={`${fmtRaw(userEarnedRaw, decimals)} ${bungalow.symbol}`} />
                  </div>
                  <div className="flex items-center gap-2 mb-3">
                    <input
                      value={amount}
                      onChange={(e) => setAmount(e.target.value)}
                      inputMode="decimal"
                      placeholder={`Amount (${bungalow.symbol})`}
                      aria-label={`Amount of ${bungalow.symbol}`}
                      className="flex-1 min-w-0 rounded-lg px-3 py-2 text-[13px] bg-black/50 border border-white/15 text-white placeholder-white/35"
                    />
                    <button
                      type="button"
                      className="text-[11px] text-white/60 hover:text-white underline underline-offset-2"
                      onClick={() => userTokenRaw !== null && setAmount(fmtRaw(userTokenRaw, decimals, 6).replace(/,/g, ''))}
                    >
                      max
                    </button>
                  </div>
                  <div className="flex flex-wrap gap-2">
                    {stakeClosed ? null : needsApproval ? (
                      <button type="button" disabled={busy !== null || !amountRaw} onClick={() => send('approve')} className="btn-primary px-5 py-2 text-[13px] disabled:opacity-50">
                        {busy === 'approve' ? 'Approving…' : `Approve ${bungalow.symbol}`}
                      </button>
                    ) : (
                      <button type="button" disabled={busy !== null || !amountRaw || amountRaw === 0n} onClick={() => send('stake')} className="btn-primary px-5 py-2 text-[13px] disabled:opacity-50">
                        {busy === 'stake' ? 'Staking…' : 'Stake'}
                      </button>
                    )}
                    <button type="button" disabled={busy !== null || !amountRaw || amountRaw === 0n || userStakedRaw === null || userStakedRaw === 0n} onClick={() => send('withdraw')} className="btn-secondary px-5 py-2 text-[13px] disabled:opacity-50">
                      {busy === 'withdraw' ? 'Withdrawing…' : 'Withdraw'}
                    </button>
                    <button type="button" disabled={busy !== null || userEarnedRaw === null || userEarnedRaw === 0n} onClick={() => send('claim')} className="btn-secondary px-5 py-2 text-[13px] disabled:opacity-50">
                      {busy === 'claim' ? 'Claiming…' : 'Claim rewards'}
                    </button>
                    <button type="button" disabled={busy !== null || userStakedRaw === null || userStakedRaw === 0n} onClick={() => send('exit')} className="btn-secondary px-5 py-2 text-[13px] disabled:opacity-50" title="Withdraw everything and claim in one transaction.">
                      {busy === 'exit' ? 'Exiting…' : 'Exit (withdraw + claim)'}
                    </button>
                  </div>
                  {lastHash && (
                    <div className="text-[11px] text-white/55 mt-3">
                    <p className="m-0">
                      Last tx:{' '}
                      <a href={getTxUrl(poolChainId, lastHash)} target="_blank" rel="noopener noreferrer" className="underline underline-offset-2">
                        {shortenAddress(lastHash, 6)} ↗
                      </a>{' '}
                      {lastOutcome.isSuccess
                        ? '· confirmed'
                        : lastOutcome.isReverted
                          ? '· REVERTED on-chain'
                          : lastOutcome.isReceiptUnreadable
                            ? '· result not read'
                            : lastOutcome.isReplaced
                              ? lastOutcome.replacement?.reason === 'cancelled'
                                ? '· cancelled in your wallet, so it did not happen'
                                : lastOutcome.replacement?.reason === 'replaced'
                                  ? '· replaced in your wallet by another transaction, so it did not happen as sent'
                                  : '· another transaction from your wallet confirmed in its place. Check the link before sending it again'
                              : '· pending'}
                    </p>
                    {lastOutcome.isReceiptUnreadable && (
                      <Tell tone="warn" short="Sent. Check the link before sending again.">
                        {`Couldn't read the result, so we can't tell whether it went through. Check the link before sending it again. ${STILL_PENDING_ADVICE}`}
                      </Tell>
                    )}
                    </div>
                  )}
                </>
              )
            ) : (
              <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
                <ConnectButton.Custom>
                {({ openConnectModal, mounted }) => (
                  <button type="button" onClick={openConnectModal} disabled={!mounted} className="btn-primary px-6 py-2.5 text-[13px] disabled:opacity-50">
                    Connect wallet
                  </button>
                )}
              </ConnectButton.Custom>
                <p className="text-[12px] text-white/60 m-0">
                  Reading the pool needs no wallet: figures above are live.
                </p>
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );
}

function Stat({ label, value, title }: { label: string; value: string; title?: string }) {
  return (
    <div className="rounded-xl px-3 py-2.5" style={{ background: 'rgba(255,255,255,0.04)', border: '1px solid rgba(255,255,255,0.07)' }} title={title}>
      <p className="text-[10px] uppercase tracking-wider text-white/50 mb-1">{label}</p>
      <p className="text-white text-[14px] tabular-nums">{value}</p>
    </div>
  );
}
