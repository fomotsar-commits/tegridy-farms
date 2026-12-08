// The EVM own curve: create a launch on the zero-toll Memetics curve and trade any live
// curve token. Distinct from /curve-launch (Solana) and /launch (the Doppler rail). Only
// the create form sits behind the heat door; the list and trade are open to anyone. A
// chain whose launcher is not deployed (curveLauncherOn answers 'not-deployed') shows
// the coming-soon state and how-it-works, never a dead button.

import { useEffect, useMemo, useState } from 'react';
import { m } from 'framer-motion';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { useReadContracts } from 'wagmi';
import { isAddress, type Address } from 'viem';
import { usePageTitle } from '../hooks/usePageTitle';
import { useCurveChainId } from '../hooks/useCurveChainId';
import { trackPageView } from '../lib/analytics';
import { PageArtBackdrop } from '../components/PageArtBackdrop';
import { FxLight } from '../components/fx';
import { CardArt } from '../components/ui/CardArt';
import { FinePrint } from '../components/ui/FinePrint';
import { FeatureNotDeployed } from '../components/ui/FeatureNotDeployed';
import { WrongChainBanner } from '../components/ui/WrongChainGuard';
import { getChainConfig } from '../lib/chains/registry';
import { curveLauncherOn, CURVE_LAUNCHER_ABI } from '../lib/launcher/curve';
import { deployedCurveChains, curveChainNames, isCurveLaunchOpen } from '../lib/launcher/curveChains';
import { LaunchGate } from '../components/LaunchGate';
import { VenueLaunchLines } from '../components/launcher/VenueLaunchLines';
import { CurveCreatePanel } from '../components/launcher/CurveCreatePanel';
import { CurveTradePanel } from '../components/launcher/CurveTradePanel';
import { CurveLaunchesGrid } from '../components/launcher/CurveLaunchesGrid';

const PAGE_ID = 'eth-curve';
// eth-curve art idx: 0 backdrop, 1-3 cards here, 4-14 in components/launcher and CurveTokenPage.
const cardStyle = { border: '1px solid rgba(255,255,255,0.12)', background: 'rgba(6,12,26,0.6)' } as const;

/** Pure, prop-free explainer of the curve's economics — safe to render anywhere. */
export function CurveHowItWorks() {
  const points: { k: string; v: string }[] = [
    { k: 'Zero third-party tolls', v: 'No Airlock, no migrator, no petition. 100% of the 1% trade fee stays in-house.' },
    { k: 'Fee split 40 / 25 / 35', v: 'Every trade funds the creator (40%), the Jungle Bay treasury (25%) and the protocol (35%).' },
    { k: 'Graduate to us', v: 'Hitting the raise target seeds our own pool with all raised ETH + unsold tokens — LP burned to 0x…dEaD, nobody can pull it.' },
    { k: '3.69% ecosystem reserve', v: "Carved from each launch's supply and sent to protocol custody at graduation, then used at the protocol's discretion toward that token's ecosystem — liquidity incentives, campaigns and bounties. Discretionary, not enforced on-chain." },
    { k: 'Creators keep 0.40% of volume', v: 'On-chain, claimable any time from the token page — multiples of the going launchpad creator share.' },
  ];
  return (
    <div className="relative isolate rounded-2xl p-5 space-y-3 fx-rise" style={cardStyle} data-fx-launch-hub-under="">
      <CardArt pageId="eth-curve" idx={3} />
      {/* FX, all over the art and under the words (aria-hidden, no pointer, out of flow), gone when
          motion is off: the page's second and last live light (PageArtBackdrop holds the first),
          and the curve itself in light: drawn as the card scrolls in, a spark riding it up to a
          gold flare at the graduation (styles/fx-launch-hub.css). Never the last child: the card's
          space-y would move its margin onto the text. */}
      <FxLight variant="fill" strength={0.45} />
      <span aria-hidden="true" className="fx-launch-hub-curve pointer-events-none absolute inset-0 m-0 overflow-hidden supports-[overflow:clip]:overflow-clip rounded-[inherit]">
        <span className="fx-launch-hub-curve-track" data-fx-reveal="">
          <span className="fx-launch-hub-curve-x">
            <span className="fx-launch-hub-curve-y" />
          </span>
        </span>
      </span>
      <h2 className="text-white font-semibold text-sm">How the Memetics curve works</h2>
      {/* What a trader pays and where it goes, in one visible line; the rest folds. */}
      <p className="text-white/70 text-[12px] leading-relaxed">
        1% trade fee: 40% to the creator, 25% to the Jungle Bay treasury, 35% to the protocol.
      </p>
      <FinePrint>
      <ul className="space-y-2">
        {points.map((p) => (
          <li key={p.k} className="text-[12px] leading-relaxed">
            <span className="text-white/90 font-medium">{p.k}. </span>
            <span className="text-white/60">{p.v}</span>
          </li>
        ))}
      </ul>
      {/* The aftermarket, packaged: what a launch (from HERE or anywhere)
          gets from the venue after the launch moment. Every link is a live
          surface; nothing listed is aspirational. Vocabulary is pinned:
          "ecosystem reserve … not enforced on-chain", "internally reviewed" —
          never the retired stronger words. */}
      <div className="pt-2" style={{ borderTop: '1px solid rgba(255,255,255,0.08)' }}>
        <p className="text-white/90 text-[12px] font-medium mb-1.5">Where tokens go to LIVE</p>
        <p className="text-white/55 text-[12px] leading-relaxed mb-2">
          Launchpads optimize the launch moment; almost everything they emit dies at the floor.
          This venue is built for the part AFTER: burned-LP graduation, the discretionary
          ecosystem reserve, and a trust suite anyone can point at any token —{' '}
          <Link data-fx-sheen="" to="/scan" className="text-sky-300/80 hover:text-sky-200 underline">holder scanner</Link>,{' '}
          <Link data-fx-sheen="" to="/deployer" className="text-sky-300/80 hover:text-sky-200 underline">deployer graph</Link>,{' '}
          <Link data-fx-sheen="" to="/exposure" className="text-sky-300/80 hover:text-sky-200 underline">wallet exposure</Link>{' '}
          — plus <Link data-fx-sheen="" to="/trust" className="text-sky-300/80 hover:text-sky-200 underline">the whole trust hub</Link>.
          Community tokens get full homes on{' '}
          <Link data-fx-sheen="" to="/bayla" className="text-sky-300/80 hover:text-sky-200 underline">Jungle Bay Island</Link>.
        </p>
      </div>
      </FinePrint>
    </div>
  );
}

/** Trade any curve token by pasting its address (until a launch explorer exists).
 *  `prefill` lets the create flow hand its fresh token straight to the trade
 *  panel — the "Trade it now" jump on the success card. */
function TradeByAddress({ launcher, chainId, prefill }: { launcher: Address; chainId: number; prefill?: Address | null }) {
  const [input, setInput] = useState('');
  useEffect(() => {
    if (prefill) setInput(prefill);
  }, [prefill]);
  const token = useMemo<Address | null>(() => (isAddress(input) ? (input as Address) : null), [input]);
  return (
    <div className="space-y-3">
      <div className="relative isolate rounded-2xl p-5" style={cardStyle}>
        <CardArt pageId="eth-curve" idx={2} />
        <label className="block text-[11px] text-white/55 mb-1">Trade a curve token — paste its address</label>
        <input
          className="w-full px-3 py-2 rounded-lg bg-black/55 text-white text-[13px] font-mono outline-none"
          style={{ border: '1px solid rgba(255,255,255,0.18)' }}
          aria-label="Curve token address to trade"
          placeholder="0x…"
          value={input}
          onChange={(e) => setInput(e.target.value.trim())}
        />
        {input.length > 0 && !token && <p className="text-amber-300/80 text-[11px] mt-1">Not a valid address.</p>}
      </div>
      {token && <CurveTradePanel launcher={launcher} token={token} chainId={chainId} />}
    </div>
  );
}

/**
 * The chain picker, with each chain's launch count. It sits above the create form
 * because it decides which launcher the form writes to, and it names every deployed
 * chain so none is hidden from a disconnected visitor. Each chain reads on its own,
 * and a count that did not return says so: it is never shown as zero.
 */
function ChainLaunchCounts({
  chains,
  selected,
  onSelect,
}: {
  chains: { chainId: number; name: string; launcher: Address }[];
  selected: number;
  onSelect: (chainId: number) => void;
}) {
  const { data } = useReadContracts({
    contracts: chains.map((c) => ({
      address: c.launcher,
      abi: CURVE_LAUNCHER_ABI,
      functionName: 'launchCount' as const,
      args: [] as const,
      chainId: c.chainId,
    })),
    query: { refetchInterval: 60_000 },
  });

  return (
    <div className="relative isolate rounded-2xl p-3" style={cardStyle}>
      <CardArt pageId="eth-curve" idx={1} />
      <p className="text-white/50 text-[11px] uppercase tracking-wider mb-1">Launch on</p>
      <p className="text-white/60 text-[12px] mb-2 leading-relaxed">
        The same curve, deployed on each of these.
      </p>
      <div className="flex flex-wrap gap-2">
        {chains.map((c, i) => {
          const res = data?.[i];
          const count = res?.status === 'success' && typeof res.result === 'bigint' ? res.result : null;
          const active = c.chainId === selected;
          return (
            <button
              key={c.chainId}
              type="button"
              onClick={() => onSelect(c.chainId)}
              aria-pressed={active}
              className="min-h-11 px-3 py-2 rounded-xl text-left transition-colors"
              style={{
                border: active ? '1px solid rgba(52,211,153,0.5)' : '1px solid rgba(255,255,255,0.12)',
                background: active ? 'rgba(16,185,129,0.10)' : 'rgba(255,255,255,0.03)',
              }}
            >
              <span className="block text-white/90 text-[12px] font-medium leading-tight">{c.name}</span>
              <span className={`block text-[11px] leading-tight ${count === null ? 'text-amber-300/80' : 'text-white/55'}`}>
                {count === null
                  ? 'count unread'
                  : `${count.toString()} launch${count === 1n ? '' : 'es'}`}
              </span>
            </button>
          );
        })}
      </div>
      <FinePrint className="mt-1">
        <p>
          Pick one and the form below — and every launch it lists — follows it. Your choice is in
          the URL, so a chain is linkable.
        </p>
        <p>
          Counts are read from each chain&rsquo;s launcher. A chain whose read did not return says
          so — it is never shown as zero.
        </p>
      </FinePrint>
    </div>
  );
}

export default function EthCurvePage() {
  usePageTitle('Memetics Curve', 'Launch and trade on the zero-toll Memetics bonding curve.');
  useEffect(() => {
    trackPageView('/eth-curve');
  }, []);

  // The create success card hands the fresh token here — the creator lands on
  // their coin's permanent, shareable page, not a dead-end toast.
  const navigate = useNavigate();

  // Chain-aware: the Memetics curve is LIVE on Ethereum, Base and Robinhood. Show the
  // launcher for the wallet's chain when it has one; otherwise default to mainnet
  // (a disconnected wallet resolves to mainnet too). A wallet already on a served
  // curve chain then reads + writes on that chain with no wrong-chain banner.
  // The wallet seeds the view (mainnet when disconnected); an explicit pick overrides it
  // and lives in the URL (`?c=<chainId>`), so each launcher is linkable. The rule is
  // useCurveChainId's, shared with the Launch section's network drop-down.
  const [searchParams, setSearchParams] = useSearchParams();
  const activeChainId = useCurveChainId();
  const setPickedChainId = (chainId: number) => {
    const next = new URLSearchParams(searchParams);
    next.set('c', String(chainId));
    setSearchParams(next);
  };
  const availability = curveLauncherOn(activeChainId);
  // A deployed launcher opens nothing by itself: the curve's own switch first (island answer twenty-six).
  const launchOpen = isCurveLaunchOpen() && availability.status === 'deployed';
  const curveChains = useMemo(() => deployedCurveChains(), []);
  const chainName = getChainConfig(activeChainId)?.name ?? 'Ethereum';

  return (
    <>
      <PageArtBackdrop pageId={PAGE_ID} />
      <div className="relative z-10 max-w-xl mx-auto px-4 py-8 space-y-4">
        <div>
          <div className="flex items-center gap-2.5 flex-wrap">
            <h1 className="heading-luxury text-2xl fx-launch-hub-title">Memetics Curve</h1>
            {launchOpen && (
              <span className="inline-flex items-center gap-1.5 rounded-full bg-emerald-500/15 text-emerald-300 border border-emerald-500/30 text-[10px] font-semibold leading-none px-2 py-1 uppercase tracking-wide">
                <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 animate-pulse" aria-hidden="true" />
                Live on {chainName}
              </span>
            )}
          </div>
          <p className="text-white/60 text-[13px] mt-1 leading-relaxed">
            Our own bonding curve. Launch, trade, then graduate into our own pool.
            {launchOpen && curveChains.length > 0 && (
              <>
                {' '}
                Live on <span className="text-white/85">{curveChainNames()}</span>.
              </>
            )}
          </p>
        </div>

        {availability.status === 'deployed' ? (
          <m.div initial={{ opacity: 0, y: 12 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.3 }} className="space-y-4">
            {launchOpen ? (
              <>
                {/* First: it decides which launcher the create form below writes to. */}
                {curveChains.length > 1 && (
                  <ChainLaunchCounts chains={curveChains} selected={activeChainId} onSelect={setPickedChainId} />
                )}
                <WrongChainBanner requiredChainId={activeChainId} />
                {/* Only the create form sits behind the door; the list and trade below stay
                    open to anyone. The panel reads the wallet again at submit. */}
                <LaunchGate rail="ethereum" below={<VenueLaunchLines rail="ethereum" />}>
                  <CurveCreatePanel
                    launcher={availability.address}
                    chainId={activeChainId}
                    onTrade={(token) => navigate(`/eth-curve/${token}?c=${activeChainId}`)}
                  />
                </LaunchGate>
              </>
            ) : (
              <>
                {/* Launching off (island answer twenty-six): what the page waits on, in the Solana
                    curve's words (law 23). Launched tokens and their trade stay below. */}
                <p data-testid="curve-launch-closed" className="text-white/75 text-[13px] leading-relaxed">
                  Launching here is not switched on yet.
                </p>
                <WrongChainBanner requiredChainId={activeChainId} />
              </>
            )}
            <CurveLaunchesGrid launcher={availability.address} chainId={activeChainId} chainName={chainName} launchOpen={launchOpen} />
            <TradeByAddress launcher={availability.address} chainId={activeChainId} />
            <CurveHowItWorks />
          </m.div>
        ) : (
          <div className="space-y-4">
            <FeatureNotDeployed
              title="The Memetics curve is coming to Ethereum."
              subtitle="The contract is internally reviewed and ready; it goes live the moment the launcher is broadcast. Here's what it does."
              pageId={PAGE_ID}
              idx={0}
            />
            {curveChains.length > 0 && (
              <ChainLaunchCounts chains={curveChains} selected={activeChainId} onSelect={setPickedChainId} />
            )}
            <CurveHowItWorks />
          </div>
        )}
      </div>
    </>
  );
}
