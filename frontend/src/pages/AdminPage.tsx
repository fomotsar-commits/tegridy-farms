import { useEffect, useMemo, useRef } from 'react';
import { useAccount, useChainId, useChains, useReadContract, useReadContracts, useWriteContract, useWaitForTransactionReceipt } from 'wagmi';
import { ConnectButton } from '@rainbow-me/rainbowkit';
import { formatEther } from 'viem';
import { toast } from 'sonner';
import { usePageTitle } from '../hooks/usePageTitle';
import { useReceiptOutcome } from '../hooks/useReceiptOutcome';
import { formatTokenAmount, formatNumber } from '../lib/formatting';
import {
  TEGRIDY_STAKING_ADDRESS, SWAP_FEE_ROUTER_ADDRESS, SWAP_FEE_ROUTER_ADMIN_ADDRESS, PREMIUM_ACCESS_ADDRESS,
  LP_FARMING_ADDRESS, CHAIN_ID, isDeployed,
} from '../lib/constants';
import {
  TEGRIDY_STAKING_ABI, SWAP_FEE_ROUTER_ABI, PREMIUM_ACCESS_ABI, LP_FARMING_ABI,
} from '../lib/contracts';
import { ArtImg } from '../components/ArtImg';
import { FxLight } from '../components/fx';
import { WrongChainScreen } from '../components/ui/WrongChainGuard';
// R069: shared TypedConfirmation primitive replaces the inlined typed-input
// flow on destructive writes (pause / unpause). Keeps the gate uniform across
// every admin-write call site.
import { TypedConfirmation } from '../components/ui/TypedConfirmation';
// Launcher revenue. Gated separately from the owner sections below: the Airlock debits
// `msg.sender`, so only LAUNCHER_INTEGRATOR_ADDRESS can withdraw — and that is a
// different wallet from the protocol owner.
import { IntegratorFeesPanel } from '../components/launcher/IntegratorFeesPanel';
import { BirthQueuePanel } from '../components/BirthQueuePanel';
import { LAUNCHER_INTEGRATOR_ADDRESS } from '../lib/launcher/config';
import { lpEmissionsPhase } from '../lib/lpEmissions';
import { noteReplacement, RECEIPT_WAIT_TIMEOUT_MS } from '../lib/txErrors';

// Minimal ABI fragments for owner/admin reads not in the shared ABIs
const OWNER_ABI = [
  { type: 'function', name: 'owner', inputs: [], outputs: [{ name: '', type: 'address' }], stateMutability: 'view' },
] as const;

const PENDING_FEE_ABI = [
  { type: 'function', name: 'pendingFeeBps', inputs: [], outputs: [{ name: '', type: 'uint256' }], stateMutability: 'view' },
  { type: 'function', name: 'pendingTreasury', inputs: [], outputs: [{ name: '', type: 'address' }], stateMutability: 'view' },
] as const;

const PAUSE_ABI = [
  { type: 'function', name: 'pause', inputs: [], outputs: [], stateMutability: 'nonpayable' },
  { type: 'function', name: 'unpause', inputs: [], outputs: [], stateMutability: 'nonpayable' },
] as const;

function shortenAddress(addr: string) {
  return `${addr.slice(0, 6)}...${addr.slice(-4)}`;
}

interface ContractCardProps {
  name: string;
  address: string;
  explorerBaseUrl: string;
  items: { label: string; value: string }[];
}

function ContractCard({ name, address, explorerBaseUrl, items }: ContractCardProps) {
  return (
    <div className="glass-card p-6 rounded-2xl space-y-4">
      <div>
        <h2 className="heading-luxury text-white text-[20px] tracking-tight">{name}</h2>
        <a
          href={`${explorerBaseUrl}/address/${address}`}
          target="_blank"
          rel="noopener noreferrer"
          className="text-xs text-white/70 hover:text-white transition-colors font-mono"
        >
          {shortenAddress(address)}
        </a>
      </div>
      <div className="space-y-3">
        {items.map((item) => (
          <div key={item.label} className="flex justify-between items-center">
            <span className="text-sm text-white">{item.label}</span>
            <span className="stat-value text-sm text-white font-mono">{item.value}</span>
          </div>
        ))}
      </div>
      <p className="text-xs text-white italic">
        Pending timelock operations are managed via direct contract interaction.
      </p>
    </div>
  );
}

// F376: card for a contract that isn't part of the current deployment — mirrors
// the ContractsPage "pending deploy" treatment instead of surfacing a 0x0
// Etherscan link and perpetual "..." reads.
function PendingDeployCard({ name }: { name: string }) {
  return (
    <div className="glass-card p-6 rounded-2xl space-y-4 opacity-80">
      <div className="flex items-center gap-2 flex-wrap">
        <h2 className="heading-luxury text-white text-[20px] tracking-tight">{name}</h2>
        <span className="text-[10px] font-mono uppercase tracking-wider px-1.5 py-0.5 rounded-md border border-amber-500/40 bg-amber-500/10 text-amber-300">
          pending deploy
        </span>
      </div>
      <p className="text-sm text-white/70">
        Not part of the relaunch deployment. This card activates once the contract is deployed and its
        address is restored in the app.
      </p>
    </div>
  );
}

function PauseControls({
  isPaused,
  refetchOwner,
  refetchReads,
}: {
  isPaused: boolean;
  refetchOwner: () => Promise<unknown>;
  refetchReads: () => Promise<unknown>;
}) {
  const { writeContract, data: txHash, isPending: isSigning, error: writeError } = useWriteContract();
  const receiptQuery = useWaitForTransactionReceipt({ hash: txHash, onReplaced: noteReplacement, timeout: RECEIPT_WAIT_TIMEOUT_MS });
  const { isLoading: isConfirming } = receiptQuery;
  // AUDIT (receipt-status, 2026-08-24): wagmi's isSuccess only means the receipt
  // was FETCHED. 2026-09-17: and a revert never reaches it — wagmi THROWS on a
  // reverted receipt, so the revert toast below was dead and a reverted pause was
  // silent. useReceiptOutcome splits `isError` into revert vs unreadable.
  const { isSuccess, isReverted, isReceiptUnreadable, isReplaced } = useReceiptOutcome(receiptQuery, {
    hash: txHash,
    chainId: CHAIN_ID,
    repeatCost: 'the contract is already in the state you asked for.',
  });

  // R007 Pattern B — fire the toast exactly once per `txHash` going confirmed,
  // no matter how many re-renders see `isSuccess: true`. Reads the dedup ref
  // inside the effect (not render) so React Compiler stays happy.
  // F384: also refetch the read batch so the ACTIVE/PAUSED pill + Status row
  // re-read immediately after a pause tx confirms (instead of waiting on a
  // window-focus refetch).
  const lastSuccessHash = useRef<typeof txHash | null>(null);
  useEffect(() => {
    if (isSuccess && txHash && lastSuccessHash.current !== txHash) {
      lastSuccessHash.current = txHash;
      toast.success(isPaused ? 'Contract unpaused' : 'Contract paused');
      void refetchReads();
    }
  }, [isSuccess, txHash, isPaused, refetchReads]);

  // Reverted on-chain — same Pattern B dedup so a remount can't re-toast.
  const lastRevertHash = useRef<typeof txHash | null>(null);
  useEffect(() => {
    if (isReverted && txHash && lastRevertHash.current !== txHash) {
      lastRevertHash.current = txHash;
      toast.error(isPaused
        ? 'Unpause transaction reverted on-chain — the contract is still paused.'
        : 'Pause transaction reverted on-chain — the contract is still active.');
    }
  }, [isReverted, txHash, isPaused]);

  // Unreadable: nothing is known, so re-read the pill rather than leave it
  // asserting the pre-transaction state beside a "can't tell" warning. The same
  // for a pause the wallet cancelled or replaced.
  useEffect(() => {
    if (isReceiptUnreadable || isReplaced) void refetchReads();
  }, [isReceiptUnreadable, isReplaced, refetchReads]);

  // F384: surface a wallet rejection / gas-estimate failure instead of failing
  // silently (mirrors usePremiumAccess error toasting). Deduped per error.
  const lastErrorRef = useRef<unknown>(null);
  useEffect(() => {
    if (writeError && lastErrorRef.current !== writeError) {
      lastErrorRef.current = writeError;
      const msg = (writeError as { shortMessage?: string; message?: string }).shortMessage
        || (writeError as { message?: string }).message
        || 'Transaction failed.';
      toast.error(msg.split('\n')[0]);
    }
  }, [writeError]);

  // R069: force a fresh owner() read before firing the write so a mid-session
  // ownership transfer can't slip through the UI. The contract reverts on
  // not-owner anyway, but bouncing it before signing avoids a wasted prompt.
  const handleConfirm = async () => {
    await refetchOwner();
    // AUDIT ADMIN-SEC: pin chainId on every write so a mid-session chain
    // switch cannot silently send the tx to the wrong network.
    writeContract({
      address: TEGRIDY_STAKING_ADDRESS,
      abi: PAUSE_ABI,
      functionName: isPaused ? 'unpause' : 'pause',
      chainId: CHAIN_ID,
    });
  };

  const expected = isPaused ? 'UNPAUSE' : 'PAUSE';

  return (
    <div className="glass-card p-6 rounded-2xl">
      <h2 className="heading-luxury text-white text-[20px] tracking-tight mb-2" style={{ textShadow: '0 1px 6px rgba(0,0,0,0.95)' }}>Emergency Controls</h2>
      <p className="text-white/85 text-sm mb-4" style={{ textShadow: '0 1px 6px rgba(0,0,0,0.95)' }}>
        Pause or unpause the TegridyStaking contract. When paused, staking, withdrawals, and claims are disabled.
      </p>
      <div className="flex items-center justify-between gap-3 flex-wrap">
        <div className="flex items-center gap-3">
          <div className={`w-3 h-3 rounded-full ${isPaused ? 'bg-red-500 animate-pulse' : 'bg-emerald-500'}`} />
          <span className={`text-sm font-semibold ${isPaused ? 'text-red-400' : 'text-emerald-400'}`}>
            {isPaused ? 'PAUSED' : 'ACTIVE'}
          </span>
        </div>
        <TypedConfirmation
          phrase={expected}
          ctaLabel={isPaused ? 'Unpause Contract' : 'Pause Contract'}
          executeLabel={isSigning ? 'Confirm in Wallet...' : isConfirming ? 'Confirming...' : 'Execute'}
          description={
            isPaused
              ? 'Resuming the contract will immediately allow staking, withdrawals, and claims again.'
              : 'Pausing will immediately halt staking, withdrawals, and claims for every user. Do not do this without coordinating with the team.'
          }
          pending={isSigning || isConfirming}
          onConfirm={handleConfirm}
          variant={isPaused ? 'warning' : 'danger'}
          triggerAriaLabel={isPaused
            ? 'Unpause the TegridyStaking contract'
            : 'Pause the TegridyStaking contract (halts staking, withdrawals, and claims)'}
        />
      </div>
    </div>
  );
}

export default function AdminPage() {
  usePageTitle('Admin', 'memetics.finance protocol administration.');
  const { address, isConnected } = useAccount();
  const walletChainId = useChainId();
  const onCorrectChain = walletChainId === CHAIN_ID;

  // AUDIT ADMIN-SEC: read owner() from the canonical chain and refetch on an
  // interval so mid-session ownership transfers are picked up. Previously a
  // user who had been OWNER when the page mounted would keep seeing admin
  // controls even after a transferOwnership + acceptOwnership to a new
  // wallet — writes would revert in-wallet, but the UI stayed authorized.
  // R069: tightened owner() refetch from 30s → 10s. A mid-session
  // transferOwnership + acceptOwnership round-trip should be picked up well
  // inside the average admin-action latency so a stale owner doesn't render
  // controls to the previous owner for half a minute. PauseControls also
  // fires `refetchOwner()` synchronously before each pause/unpause write.
  const { data: owner, isLoading: ownerLoading, refetch: refetchOwner } = useReadContract({
    address: TEGRIDY_STAKING_ADDRESS,
    abi: OWNER_ABI,
    functionName: 'owner',
    chainId: CHAIN_ID,
    query: {
      enabled: isConnected && onCorrectChain,
      refetchInterval: 10_000,
      refetchOnWindowFocus: true,
    },
  });

  const isOwner = useMemo(() => {
    if (!address || !owner || typeof owner !== 'string') return false;
    return address.toLowerCase() === owner.toLowerCase();
  }, [address, owner]);

  // Second authorized role. The launcher's integrator is a dedicated hot wallet, NOT the
  // protocol owner (verified on-chain: TegridyStaking.owner() is 0x1489…456E while the
  // integrator is 0xD355…1051). Gating this page on `isOwner` alone would show
  // "Not Authorized" to the only wallet that can actually withdraw launcher fees.
  // Unlike `owner`, this is a compile-time constant, so there is no stale-role window.
  const isIntegrator = useMemo(() => {
    if (!address) return false;
    return address.toLowerCase() === LAUNCHER_INTEGRATOR_ADDRESS.toLowerCase();
  }, [address]);

  // Chain-aware block explorer URL — pinned to the canonical chain, not the
  // wallet's current chain (which could be anything post-switch).
  const chains = useChains();
  const canonicalChain = chains.find((c) => c.id === CHAIN_ID);
  const explorerBaseUrl = canonicalChain?.blockExplorers?.default?.url ?? 'https://etherscan.io';

  // Read contract data (only when owner AND on the correct chain)
  const { data: contractReads, error: contractReadsError, refetch: refetchReads } = useReadContracts({
    contracts: [
      // SwapFeeRouter — no totalSwaps read: the deployed router dropped that
      // counter (gas fix G-23), so the call can only revert.
      { address: SWAP_FEE_ROUTER_ADDRESS, abi: SWAP_FEE_ROUTER_ABI, functionName: 'feeBps', chainId: CHAIN_ID },
      { address: SWAP_FEE_ROUTER_ADDRESS, abi: SWAP_FEE_ROUTER_ABI, functionName: 'totalETHFees', chainId: CHAIN_ID },
      // M2 fix: pending fee/treasury timelock state lives on SwapFeeRouterAdmin, not the main router.
      { address: SWAP_FEE_ROUTER_ADMIN_ADDRESS, abi: PENDING_FEE_ABI, functionName: 'pendingFeeBps', chainId: CHAIN_ID },
      { address: SWAP_FEE_ROUTER_ADMIN_ADDRESS, abi: PENDING_FEE_ABI, functionName: 'pendingTreasury', chainId: CHAIN_ID },
      // PremiumAccess
      { address: PREMIUM_ACCESS_ADDRESS, abi: PREMIUM_ACCESS_ABI, functionName: 'monthlyFeeToweli', chainId: CHAIN_ID },
      { address: PREMIUM_ACCESS_ADDRESS, abi: PREMIUM_ACCESS_ABI, functionName: 'totalSubscribers', chainId: CHAIN_ID },
      { address: PREMIUM_ACCESS_ADDRESS, abi: PREMIUM_ACCESS_ABI, functionName: 'totalRevenue', chainId: CHAIN_ID },
      // TegridyStaking
      { address: TEGRIDY_STAKING_ADDRESS, abi: TEGRIDY_STAKING_ABI, functionName: 'rewardRate', chainId: CHAIN_ID },
      { address: TEGRIDY_STAKING_ADDRESS, abi: TEGRIDY_STAKING_ABI, functionName: 'totalStaked', chainId: CHAIN_ID },
      { address: TEGRIDY_STAKING_ADDRESS, abi: TEGRIDY_STAKING_ABI, functionName: 'paused', chainId: CHAIN_ID },
      // LP Farming
      { address: LP_FARMING_ADDRESS, abi: LP_FARMING_ABI, functionName: 'rewardRate', chainId: CHAIN_ID },
      { address: LP_FARMING_ADDRESS, abi: LP_FARMING_ABI, functionName: 'totalRawSupply', chainId: CHAIN_ID },
      // Appended, never inserted: every entry above is read back by index.
      { address: LP_FARMING_ADDRESS, abi: LP_FARMING_ABI, functionName: 'periodFinish', chainId: CHAIN_ID },
    ],
    query: { enabled: isOwner && onCorrectChain },
  });

  const safe = (index: number) => contractReads?.[index]?.result;
  const safeBigInt = (index: number): bigint | undefined => {
    const v = safe(index);
    return typeof v === 'bigint' ? v : undefined;
  };
  const safeString = (index: number): string | undefined => {
    const v = safe(index);
    return typeof v === 'string' ? v : undefined;
  };

  // React Compiler memoizes these derived arrays automatically; the manual
  // useMemo wrappers couldn't preserve memoization because `safe` / `safeBigInt`
  // / `safeString` are recreated every render (compiler-inferred deps include
  // those helpers, while the manual deps only listed `contractReads`).
  const feeBps = safe(0);
  const totalETHFees = safeBigInt(1);
  const pendingFee = safe(2);
  const pendingTreasury = safeString(3);
  const feeRouterItems = [
    { label: 'Current Fee', value: feeBps != null ? `${Number(feeBps)} bps (${(Number(feeBps) / 100).toFixed(2)}%)` : '...' },
    { label: 'Pending Fee', value: pendingFee != null && Number(pendingFee) > 0 ? `${Number(pendingFee)} bps` : 'None' },
    { label: 'Pending Treasury', value: pendingTreasury ? shortenAddress(pendingTreasury) : 'None' },
    { label: 'Total ETH Fees', value: totalETHFees != null ? `${Number(formatEther(totalETHFees)).toFixed(4)} ETH` : '...' },
  ];

  // F376: PremiumAccess isn't part of the relaunch deployment (address zeroed).
  // Gate the card on isDeployed() so it renders a clean "pending deploy" state
  // instead of three perpetual "..." rows and an Etherscan link to 0x0.
  const premiumDeployed = isDeployed(PREMIUM_ACCESS_ADDRESS);
  const monthlyFee = safeBigInt(4);
  const totalSubs = safe(5);
  const totalRev = safeBigInt(6);
  const premiumItems = [
    { label: 'Monthly Fee', value: monthlyFee != null ? `${formatTokenAmount(Number(formatEther(monthlyFee)))} TOWELI` : '...' },
    { label: 'Total Subscribers', value: totalSubs != null ? formatNumber(Number(totalSubs), 0) : '...' },
    { label: 'Total Revenue', value: totalRev != null ? `${formatTokenAmount(Number(formatEther(totalRev)))} TOWELI` : '...' },
  ];

  const stakingRewardRate = safeBigInt(7);
  const totalStaked = safeBigInt(8);
  const paused = safe(9);
  const stakingItems = [
    { label: 'Reward Rate', value: stakingRewardRate != null ? `${Number(formatEther(stakingRewardRate)).toFixed(6)}/sec` : '...' },
    { label: 'Total Staked', value: totalStaked != null ? `${formatTokenAmount(Number(formatEther(totalStaked)))} TOWELI` : '...' },
    { label: 'Status', value: paused != null ? (paused ? 'PAUSED' : 'Active') : '...' },
  ];

  const lpRewardRate = safeBigInt(10);
  const totalSupply = safeBigInt(11);
  const lpPeriodFinish = safeBigInt(12);
  // `rewardRate` is Synthetix storage: it keeps its last value after `periodFinish`
  // until the next notifyRewardAmount overwrites it, while earned() stops accruing.
  // Printed raw, this card reported mainnet's leftover 0.003307/sec as the live rate
  // on a farm whose period ended 2026-06-15. Gate on periodFinish, as useLPFarming
  // (F100) and lib/lpEmissions do. An unread period gets no verdict and no rate; a
  // period that READ as 0 was never funded, which lpEmissionsPhase calls 'unknown'.
  const lpPhase = lpPeriodFinish != null ? lpEmissionsPhase(Number(lpPeriodFinish)) : undefined;
  const lpPeriodDate = lpPeriodFinish != null ? new Date(Number(lpPeriodFinish) * 1000).toLocaleDateString() : '';
  const lpFarmItems = [
    {
      label: 'Reward Rate',
      value: lpPhase === 'running'
        ? (lpRewardRate != null ? `${Number(formatEther(lpRewardRate)).toFixed(6)}/sec` : '...')
        : lpPhase === 'ended' ? '0/sec (period ended)'
        : lpPhase === 'unknown' ? '0/sec (never funded)'
        : '...',
    },
    { label: 'Total Staked LP', value: totalSupply != null ? `${formatTokenAmount(Number(formatEther(totalSupply)))}` : '...' },
    {
      label: 'Reward Period',
      value: lpPhase === 'running' ? `Ends ${lpPeriodDate}`
        : lpPhase === 'ended' ? `Ended ${lpPeriodDate}`
        : lpPhase === 'unknown' ? 'Never funded'
        : '...',
    },
  ];

  // Not connected
  if (!isConnected) {
    return (
      <div className="-mt-14 relative min-h-screen">
        <div className="fixed inset-0 z-0" style={{ background: '#060c1a' }}>
          <ArtImg pageId="admin" idx={0} alt="" loading="lazy" className="w-full h-full object-cover" />
          <FxLight strength={0.4} />
        </div>
        <div className="relative z-10 min-h-screen flex items-center justify-center px-6">
          <div className="glass-card p-8 rounded-2xl text-center max-w-md">
            <h1 className="heading-luxury text-2xl text-white mb-3">Admin Panel</h1>
            <p className="text-white text-sm mb-5">Connect your wallet to access this page.</p>
            <ConnectButton.Custom>
              {({ openConnectModal, mounted }) => (
                <div {...(!mounted && { style: { opacity: 0, pointerEvents: 'none' } })}>
                  <button onClick={openConnectModal} className="btn-primary px-7 py-2.5 text-[14px]">Connect Wallet</button>
                </div>
              )}
            </ConnectButton.Custom>
          </div>
        </div>
      </div>
    );
  }

  // AUDIT ADMIN-SEC: fail-closed on chain mismatch via the shared
  // WrongChainScreen primitive. Replaces the inlined screen added in
  // the AdminPage chain-guard PR — behavior identical; ~30 lines removed.
  if (!onCorrectChain) {
    return (
      <WrongChainScreen
        pageId="admin"
        message="Admin controls are only available on the canonical chain. Your wallet is on a different network."
      />
    );
  }

  // Loading
  if (ownerLoading) {
    return (
      <div className="-mt-14 relative min-h-screen">
        <div className="fixed inset-0 z-0" style={{ background: '#060c1a' }}>
          <ArtImg pageId="admin" idx={0} alt="" loading="lazy" className="w-full h-full object-cover" />
          <FxLight strength={0.4} />
        </div>
        <div className="relative z-10 min-h-screen flex items-center justify-center px-6">
          <div className="glass-card p-8 rounded-2xl text-center max-w-md">
            <h1 className="heading-luxury text-2xl text-white mb-3">Admin Panel</h1>
            <p className="text-white text-sm">Checking authorization...</p>
          </div>
        </div>
      </div>
    );
  }

  // Not an authorized role. Either role gets in; each sees only its own sections.
  if (!isOwner && !isIntegrator) {
    return (
      <div className="-mt-14 relative min-h-screen">
        <div className="fixed inset-0 z-0" style={{ background: '#060c1a' }}>
          <ArtImg pageId="admin" idx={0} alt="" loading="lazy" className="w-full h-full object-cover" />
          <FxLight strength={0.4} />
        </div>
        <div className="relative z-10 min-h-screen flex items-center justify-center px-6">
          <div className="glass-card p-8 rounded-2xl text-center max-w-md">
            <h1 className="heading-luxury text-2xl text-white mb-3">Not Authorized</h1>
            <p className="text-white text-sm">
              This page is restricted to the contract owner and the launcher integrator.
            </p>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="-mt-14 relative min-h-screen">
      <div className="fixed inset-0 z-0" style={{ background: '#060c1a' }}>
        <ArtImg pageId="admin-dashboard" idx={0} alt="" loading="lazy" className="w-full h-full object-cover" />
        {/* Live light over the page's art (the only one on this page; each gate above has its
            own, one at a time): screen-blended, it only adds light (components/fx). */}
        <FxLight strength={0.4} />
      </div>

      <div className="relative z-10 max-w-5xl mx-auto px-4 md:px-6 pt-20 pb-28 md:pb-12 space-y-8">
        <div>
          <h1 className="heading-luxury text-2xl md:text-3xl lg:text-4xl text-white tracking-tight mb-1">
            Admin Dashboard
          </h1>
          <p className="text-white text-sm">
            {isOwner
              ? 'Timelock overview for all memetics.finance contracts.'
              : 'Launcher integrator revenue. Contract administration requires the owner wallet.'}
          </p>
          {/* AUDIT ADMIN-SEC: surface current role + chain + wallet so the operator
              always sees exactly which identity is authorized. Stale owner state
              (e.g. after a mid-session transferOwnership) is detected by the
              10s refetch; Refresh forces it immediately. */}
          <div className="mt-3 flex flex-wrap items-center gap-2 text-[11px] font-mono">
            {/* Both roles can hold simultaneously; show exactly what the connected
                wallet is authorized for rather than a single hardcoded label. */}
            {isOwner && (
              <span className="px-2 py-1 rounded-md bg-emerald-500/15 text-emerald-300 border border-emerald-500/30">
                OWNER
              </span>
            )}
            {isIntegrator && (
              <span className="px-2 py-1 rounded-md bg-sky-500/15 text-sky-300 border border-sky-500/30">
                INTEGRATOR
              </span>
            )}
            <span className="px-2 py-1 rounded-md bg-white/5 text-white/80 border border-white/10">
              {canonicalChain?.name ?? `chain ${CHAIN_ID}`}
            </span>
            <span className="px-2 py-1 rounded-md bg-white/5 text-white/80 border border-white/10">
              {address ? shortenAddress(address) : '—'}
            </span>
            <button
              onClick={() => refetchOwner()}
              data-fx-sheen=""
              className="px-2 py-1 rounded-md bg-white/5 text-white/70 border border-white/10 hover:text-white hover:bg-white/10 transition-colors"
              title="Re-read owner() to detect mid-session ownership transfers"
            >
              Refresh role
            </button>
          </div>
        </div>

        {/* Launcher revenue. Rendered for BOTH roles — the balance is public on-chain
            state, and the panel disables its own withdraw button for non-integrators
            rather than hiding the money. */}
        <IntegratorFeesPanel />

        {/* Birth-notify queue. Rendered for BOTH roles and gated on nothing: it holds no
            secret (the signing secret is server-side) and its whole purpose is that a
            stuck enrollment is VISIBLE rather than buried in storage nobody reads. */}
        <BirthQueuePanel />

        {isOwner && (
        <>
        {contractReadsError && (
          <div className="glass-card p-4 rounded-xl border border-red-500/40 bg-red-500/10">
            <p className="text-sm text-red-300">
              Failed to load contract data. {contractReadsError.message || 'Please try again later.'}
            </p>
          </div>
        )}

        <div className="fx-stagger grid grid-cols-1 md:grid-cols-2 gap-6">
          <ContractCard
            name="Swap Fee Router"
            address={SWAP_FEE_ROUTER_ADDRESS}
            explorerBaseUrl={explorerBaseUrl}
            items={feeRouterItems}
          />
          {premiumDeployed ? (
            <ContractCard
              name="Premium Access"
              address={PREMIUM_ACCESS_ADDRESS}
              explorerBaseUrl={explorerBaseUrl}
              items={premiumItems}
            />
          ) : (
            <PendingDeployCard name="Premium Access" />
          )}
          <ContractCard
            name="Venue Staking"
            address={TEGRIDY_STAKING_ADDRESS}
            explorerBaseUrl={explorerBaseUrl}
            items={stakingItems}
          />
          <ContractCard
            name="LP Farming"
            address={LP_FARMING_ADDRESS}
            explorerBaseUrl={explorerBaseUrl}
            items={lpFarmItems}
          />
        </div>

        {/* Pause Controls — R069: refetchOwner threaded through so the write
            forces a fresh owner() read before signing. */}
        <PauseControls isPaused={safe(9) === true} refetchOwner={refetchOwner} refetchReads={refetchReads} />

        <div className="glass-card p-4 rounded-xl">
          <p className="text-xs text-white text-center">
            Admin panel for contract owner. Manage timelocks via direct contract interaction.
          </p>
        </div>
        </>
        )}
      </div>
    </div>
  );
}
