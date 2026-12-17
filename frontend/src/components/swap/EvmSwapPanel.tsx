import { useState, useEffect, useMemo, type ReactNode } from 'react';
import { m } from 'framer-motion';
import { Link } from 'react-router-dom';
import { useAccount } from 'wagmi';
import { ConnectButton } from '@rainbow-me/rainbowkit';
import { CONNECT_ETHEREUM_WALLET } from '../../lib/copy';
import { ClockLine } from '../ClockLine';
import { getTxUrl } from '../../lib/explorer';
import { useSwap } from '../../hooks/useSwap';
import { CHAIN_ID } from '../../lib/constants';
import { getChainConfig } from '../../lib/chains/registry';
import { swapTokensFor, tokenArt } from '../../lib/tokenList';
import { CoinFace } from '../pour/CoinFace';
import { useTOWELIPriceOptional } from '../../contexts/PriceContext';
import { formatTokenAmountGrouped, formatBalance } from '../../lib/formatting';
import { computeRouteSavings, aggOutUnits } from '../../lib/routeSavings';
import { CowSwapPanel } from './CowSwapPanel';
import { PendingSwapNotice } from './PendingSwapNotice';
import { MevProtectionPanel } from './MevProtectionPanel';
import { TokenSelectModal } from './TokenSelectModal';
import { IslandBasketEvm } from './IslandBasketEvm';
import { evmBasketFor } from '../../lib/islandBasket';
import { universalRouterOn } from '../../lib/evm/universalRouter';
import { ArtImg } from '../ArtImg';
import { CardArt } from '../ui/CardArt';
import { FinePrint } from '../ui/FinePrint';
import { Tell } from '../ui/Tell';
import { useTowelie } from '../../hooks/useTowelie';
import { heldLabel } from '../../hooks/useSwapHold';

/**
 * Truncate to 6dp, never round up. The 50%/MAX quick-fills previously used
 * `Number(x.toFixed(6))`, which rounds HALF-UP — so for any balance whose 7th
 * decimal rounds up (common with 18-decimal tokens) MAX produced an amount
 * ABOVE the wallet balance, which fails the balance check and disables the
 * Swap button. Flooring can only ever under-fill, which is safe.
 */
const floor6 = (n: number): number => Math.floor(n * 1e6) / 1e6;

// The form's looks (owner, 2026-11-11: the EVM swap was "poorly done" beside Solana's): one box per side with its
// label inside and its figure large, the coin a pill with its picture, quick shares as a row of chips.
const BOX = 'flex items-center gap-3 min-h-[76px] pl-4 pr-2.5 rounded-2xl transition-colors focus-within:border-[rgba(139,92,246,0.70)]';
const BOX_STYLE = { background: 'rgba(8,13,28,0.88)', border: '1px solid rgba(255,255,255,0.16)' } as const;
const LABEL = 'text-[11px] font-semibold uppercase tracking-wider text-white/60';
const FIGURE = { fontFamily: 'var(--font-family-heading)', fontWeight: 800, fontSize: 28, lineHeight: '34px' } as const;
const PILL = 'shrink-0 flex items-center gap-2 pl-1.5 pr-2.5 min-h-[44px] rounded-full text-[15px] font-semibold text-white hover:bg-white/10 transition-colors';
const PILL_STYLE = { border: '1px solid rgba(255,255,255,0.18)', background: 'rgba(255,255,255,0.05)' } as const;
const CHIP = 'h-11 rounded-xl text-[13px] font-semibold text-white/75 hover:text-white disabled:opacity-40 transition-colors';
const CHIP_STYLE = { background: 'rgba(8,13,28,0.80)', border: '1px solid rgba(255,255,255,0.14)' } as const;
const PANEL = 'px-3.5 rounded-2xl';
const PANEL_STYLE = { background: 'rgba(8,13,28,0.80)', border: '1px solid rgba(255,255,255,0.12)' } as const;

/** A coin's picture, or its first letter on a disc when it has none. */
function CoinDisc({ token, chainId }: { token: { address: string; symbol: string; logoURI?: string } | null | undefined; chainId: number }) {
  return (
    <span aria-hidden="true" className="w-7 h-7 rounded-full overflow-hidden shrink-0 flex items-center justify-center text-[12px] font-bold text-white [&>img]:w-full [&>img]:h-full [&>img]:object-cover" style={{ background: 'var(--color-purple-75)' }}>
      {token ? <CoinFace symbol={token.symbol} logo={tokenArt(token, chainId) || null} /> : '?'}
    </span>
  );
}

/**
 * The light on a /swap panel's art (styles/fx-swap-evm.css): the pointer's light and a touch's
 * ring, a comet that orbits the panel's edge (computers), and one sweep of light down the art as
 * the panel arrives. Placed in a panel's art layer AFTER the art, so the form above it is
 * untouched; every part is aria-hidden and takes no pointer. It settles while the form is in use.
 * CSS only: a live light (WebGL) per panel was built again on every tab change, a long task each
 * time; the page's own live light (TradePage) lights the art around the panel.
 */
export function SwapPanelLight() {
  return (
    <>
      <span aria-hidden="true" className="fx-swap-evm-glint absolute inset-0 pointer-events-none" />
      <span aria-hidden="true" className="fx-swap-evm-halo absolute inset-0 pointer-events-none" />
      <span aria-hidden="true" className="fx-swap-evm-scan absolute inset-0 pointer-events-none" />
    </>
  );
}

/**
 * The EVM swap form (Ethereum, Base, Robinhood Chain): /swap's Swap tab, moved out of its page
 * unchanged so the same form, with every check before a signature, is also the Swap sheet's and
 * the home card's on those networks (owner, 2026-11-11: a network pick switches the module in
 * place). `chainId` is the network it quotes and signs on. `page` draws what belongs to /swap
 * alone: the tab panel's ids and the venue story under the form.
 */
export function EvmSwapPanel({ chainId: swapChainId, page = false, buy, lead }: {
  chainId: number;
  page?: boolean;
  /** Drawn at the left of the form's first row (the sheet's network drop-down), the island basket at its right. */
  lead?: ReactNode;
  /** The coin the form opens on, bought with the network's coin: a room's, when it is on this network's list. */
  buy?: string;
}) {
  const { isConnected } = useAccount();
  const [showTokenSelect, setShowTokenSelect] = useState<'from' | 'to' | null>(null);
  const [showRouteDetails, setShowRouteDetails] = useState(false);
  // F190: the custom-slippage field keeps its OWN string state while focused so
  // a fractional value (0.3, 3.5) can be typed without each keystroke being
  // round-tripped through swap.slippage.toFixed(2) (which collapsed "0.3" back
  // to "0.00"). Committed/clamped on change-when-valid; re-synced from
  // swap.slippage only while the field is NOT focused. Mirrors DCATab's pattern.
  const [slippageFieldFocused, setSlippageFieldFocused] = useState(false);
  const [slippageFieldStr, setSlippageFieldStr] = useState('');

  const swap = useSwap({ chainId: swapChainId });
  const onEthereum = swap.swapChainId === CHAIN_ID;
  // Once, when the form opens: a later pick is the visitor's.
  const { setToToken } = swap;
  useEffect(() => {
    if (!buy) return;
    const token = swapTokensFor(swapChainId).find((t) => t.address.toLowerCase() === buy.toLowerCase());
    if (token) setToToken(token);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Best-effort USD estimate under the pay/receive amounts. ETH/WETH via ethUsd, TOWELI via
  // priceInUsd; returns null (line hidden, never "$0.00") for unpriced tokens or missing data.
  const priceCtx = useTOWELIPriceOptional();
  const usdFor = (token: { isNative?: boolean; symbol?: string } | null | undefined, amountStr: string | undefined) => {
    const amt = Number(amountStr);
    if (!priceCtx || !token || !Number.isFinite(amt) || amt <= 0) return null;
    // TOWELI lives on Ethereum only; a token of that name on another chain is not it.
    const unit = token.isNative ? priceCtx.ethUsd : (token.symbol === 'TOWELI' && onEthereum ? priceCtx.priceInUsd : null);
    if (!unit || !Number.isFinite(unit) || unit <= 0) return null;
    return amt * unit;
  };
  const payUsd = usdFor(swap.fromToken, swap.inputAmount);
  const receiveUsd = usdFor(swap.toToken, swap.outputFormatted);

  // F226/F227/F235/F196: aggregator `amountOut` is WEI while the on-chain
  // outputs are human token amounts — normalize before comparing/displaying.
  // The pure math lives in `computeRouteSavings` (unit-tested): it also excludes
  // degenerate-low (near-empty native pool) venues from the savings denominator
  // and clamps the result so it can never render scientific notation.
  const toDecimals = swap.toToken?.decimals ?? 18;
  const tegridyOutputNum = swap.hasTegridyPair && swap.tegridyOutputFormatted
    ? parseFloat(swap.tegridyOutputFormatted)
    : null;

  const { savingsPct: routeSavingsPct, tegridyIsLowLiquidity } = useMemo(
    () =>
      computeRouteSavings({
        tegridyOutput: tegridyOutputNum,
        uniOutput: swap.uniOutputFormatted ? parseFloat(swap.uniOutputFormatted) : null,
        aggQuotes: swap.allAggQuotes ?? [],
        toDecimals,
      }),
    [tegridyOutputNum, swap.uniOutputFormatted, swap.allAggQuotes, toDecimals],
  );

  // F196: the "Compare all N routes" count must reflect the rows that actually
  // render (the Tegridy + Uniswap rows are conditional), not a hardcoded +2.
  const routeRowCount = useMemo(
    () =>
      (swap.allAggQuotes?.length ?? 0) +
      (swap.hasTegridyPair && swap.tegridyOutputFormatted ? 1 : 0) +
      (swap.uniOutputFormatted ? 1 : 0),
    [swap.allAggQuotes, swap.hasTegridyPair, swap.tegridyOutputFormatted, swap.uniOutputFormatted],
  );

  // Towelie nudge: warn before user fires a swap with high price impact.
  // Urgent so it jumps the queue. Dedup `key` so we don't spam every tick;
  // when impact drops back under 5% the dedup naturally clears once consumed.
  const { say } = useTowelie();
  useEffect(() => {
    // OUTAGE-AS-ZERO. `> 5` was armed by a figure that collapsed to 0 whenever the
    // pair reserves did not land, so the loudest warning on the page fell silent on
    // precisely the quotes nobody could vet. Unread is its own nudge, not silence.
    if (swap.priceImpactUnread) {
      say(`Price impact couldn't be read. Refresh the quote before you sign.`, { priority: 'urgent', key: 'price-impact-unread' });
      return;
    }
    if (swap.priceImpact !== null && swap.priceImpact > 5) {
      say(`Price impact is ${swap.priceImpact.toFixed(1)}%. You sure?`, { priority: 'urgent', key: 'high-price-impact' });
    }
  }, [swap.priceImpact, swap.priceImpactUnread, say]);

  const handleTokenSelect = (token: typeof swap.fromToken) => {
    if (!token) return;
    if (showTokenSelect === 'from') swap.setFromToken(token);
    else if (showTokenSelect === 'to') swap.setToToken(token);
    setShowTokenSelect(null);
  };

  return (
    <>
          <m.div {...(page ? { role: 'tabpanel', id: 'trade-panel-swap', 'aria-labelledby': 'trade-tab-swap', tabIndex: 0 } : {})} data-fx-swap-evm-panel={page ? '' : undefined} data-testid="evm-swap-panel" initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }} className={page ? 'relative glass-card rounded-2xl overflow-hidden outline-none' : 'relative outline-none'} style={page ? { border: '1px solid var(--color-purple-12)' } : undefined}>
            {page && (
            <div className="absolute inset-0 pointer-events-none" aria-hidden="true">
              <ArtImg pageId="trade" idx={1} fallbackPosition="center 15%" alt="" className="w-full h-full object-cover opacity-100" loading="lazy" />
              {/* Light over the card's art, under the form (SwapPanelLight above). */}
              <SwapPanelLight />
            </div>
            )}
            <div className={page ? 'relative p-5 flex flex-col min-h-[640px]' : 'relative flex flex-col'}>
            {/* T7: the swap form (incl. live quotes) renders for everyone — every
                quote read is public RPC, no wallet needed. Only the action button
                gates on connect, so a visitor can price a swap before connecting. */}
            <>
                {/* One amount split across every island coin on this chain (owner, 2026-10-18).
                    Only where the island has coins: Ethereum and Base. */}
                {(lead || evmBasketFor(swapChainId)) && (
                  <div className="flex flex-wrap items-center justify-between gap-2 mb-3" data-testid="evm-swap-lead">
                    {lead ?? <span />}
                    {evmBasketFor(swapChainId) && <IslandBasketEvm chainId={swapChainId} slippagePct={swap.slippage} />}
                  </div>
                )}
                {/* AUDIT FIX FE-HIGH-6: permanent unverified-token banner.
                    Custom tokens (anything not in DEFAULT_TOKENS) get a
                    sticky reminder above the swap form so the user is
                    re-warned every session, not just at import time. */}
                {(swap.isFromTokenCustom || swap.isToTokenCustom) && (
                  <div className="mb-3 px-3 py-2 rounded-lg flex items-start gap-2"
                    style={{ background: 'rgba(255,178,55,0.10)', border: '1px solid rgba(255,178,55,0.35)' }}
                    role="alert">
                    <span className="text-warning text-[14px] leading-none mt-0.5" aria-hidden="true">&#9888;</span>
                    <div className="text-warning text-[11px] leading-snug">
                      <strong className="font-semibold">Unverified token</strong>
                      {' — '}
                      {[
                        swap.isFromTokenCustom ? swap.fromToken?.symbol : null,
                        swap.isToTokenCustom ? swap.toToken?.symbol : null,
                      ].filter(Boolean).join(' / ')}
                      {' '}
                      is not on the default token list. Approvals are restricted to exact-amount; double-check the contract on {onEthereum ? 'Etherscan' : 'the block explorer'} before swapping.
                    </div>
                  </div>
                )}

                {/* You pay: the amount large at the left, the coin a pill at the right; under it the balance and its shares. */}
                <div>
                  <div className={BOX} style={BOX_STYLE}>
                    <label className="flex-1 min-w-0 flex flex-col justify-center">
                      <span className={LABEL}>You Pay</span>
                      <input
                        type="number" inputMode="decimal" placeholder="0"
                        aria-label={`Amount of ${swap.fromToken?.symbol ?? 'selected token'} to pay`}
                        value={swap.inputAmount} onChange={(e) => swap.setInputAmount(e.target.value)}
                        className="w-full min-w-0 bg-transparent text-white placeholder:text-white/30 outline-none [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none"
                        style={FIGURE}
                      />
                    </label>
                    <button
                      type="button"
                      onClick={() => setShowTokenSelect('from')}
                      aria-label={`Change token to pay with (currently ${swap.fromToken?.symbol ?? 'none selected'})`}
                      aria-haspopup="dialog"
                      className={PILL}
                      style={PILL_STYLE}
                    >
                      <CoinDisc token={swap.fromToken} chainId={swapChainId} />
                      <span>{swap.fromToken?.symbol ?? 'Select'}</span>
                      <span className="text-white/70" aria-hidden="true">▾</span>
                    </button>
                  </div>
                  <div className="flex items-center justify-between gap-3 mt-1.5 px-1 text-[11px] font-mono text-white/65">
                    <span>Balance: {formatBalance(swap.fromBalance)}</span>
                    {payUsd != null && <span>≈ ${payUsd.toLocaleString(undefined, { maximumFractionDigits: 2 })}</span>}
                  </div>
                  {Number(swap.fromBalance) > 0 && (
                    <div role="group" aria-label={`How much ${swap.fromToken?.symbol ?? 'of it'}`} className="grid grid-cols-4 gap-2 mt-2">
                      {([25, 50, 75] as const).map((pct) => (
                        <button
                          key={pct}
                          type="button"
                          /* floor6, not toFixed: toFixed rounds HALF-UP, which for
                             many balances produces an amount ABOVE the wallet
                             balance and disables the Swap button. */
                          onClick={() => { const b = Number(swap.fromBalance) || 0; if (b > 0) swap.setInputAmount(String(floor6((b * pct) / 100))); }}
                          className={CHIP}
                          style={CHIP_STYLE}
                        >{pct}%</button>
                      ))}
                      <button
                        type="button"
                        /* Reserve a little native ETH for gas so a MAX swap never leaves the user unable to pay for it. */
                        onClick={() => { const b = Number(swap.fromBalance) || 0; const amt = swap.fromToken?.isNative ? Math.max(0, b - 0.002) : b; if (amt > 0) swap.setInputAmount(String(floor6(amt))); }}
                        className={CHIP}
                        style={CHIP_STYLE}
                      >MAX</button>
                    </div>
                  )}
                </div>

                {/* Flip: the two coins change places. */}
                <div className="flex justify-center -my-1.5 relative z-10">
                  <button onClick={swap.flipDirection}
                    type="button"
                    disabled={swap.turnLocked}
                    aria-label="Swap From/To tokens"
                    className="w-11 h-11 rounded-full flex items-center justify-center transition-transform hover:rotate-180 disabled:opacity-40 disabled:hover:rotate-0"
                    style={{ background: 'rgba(13,21,48,0.98)', border: '1px solid rgba(139,92,246,0.70)', boxShadow: '0 4px 14px rgba(0,0,0,0.55)' }}
                  >
                    <span className="text-white text-[16px] font-bold leading-none" aria-hidden="true">&#8645;</span>
                  </button>
                </div>

                {/* You receive: the quote large, its coin a pill. */}
                <div className="mb-3">
                  <div className={BOX} style={BOX_STYLE}>
                    <div className="flex-1 min-w-0 flex flex-col justify-center">
                      <span className={LABEL}>You Receive</span>
                      <div
                        className="text-white [overflow-wrap:anywhere]"
                        style={FIGURE}
                        // F205: announce quote updates to assistive tech as they settle.
                        aria-live="polite"
                        aria-atomic="true"
                        aria-label={`You receive ${swap.outputFormatted || '0'} ${swap.toToken?.symbol ?? ''}`}
                      >
                        {swap.isQuoteLoading ? (
                          // F207: skeleton shimmer instead of a bare "..." while the quote loads.
                          <span className="inline-block w-24 h-5 rounded align-middle animate-pulse" style={{ background: 'rgba(255,255,255,0.18)' }} aria-label="Loading quote" />
                        ) : swap.outputFormatted ? formatTokenAmountGrouped(swap.outputFormatted) : <span className="text-white/30">0</span>}
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => setShowTokenSelect('to')}
                      aria-label={`Change token to receive (currently ${swap.toToken?.symbol ?? 'none selected'})`}
                      aria-haspopup="dialog"
                      className={PILL}
                      style={PILL_STYLE}
                    >
                      <CoinDisc token={swap.toToken} chainId={swapChainId} />
                      <span>{swap.toToken?.symbol ?? 'Select'}</span>
                      <span className="text-white/70" aria-hidden="true">▾</span>
                    </button>
                  </div>
                  <div className="flex items-center justify-between gap-3 mt-1.5 px-1 text-[11px] font-mono text-white/65">
                    <span>Balance: {formatBalance(swap.toBalance)}</span>
                    {receiveUsd != null && <span>≈ ${receiveUsd.toLocaleString(undefined, { maximumFractionDigits: 2 })}</span>}
                  </div>
                </div>

                {/* Slippage tolerance — always visible so users can see + adjust
                    before a quote loads. Fills the empty mid-card space.
                    swap.slippage is a percent (0-20), not bps.
                    AUDIT TRADE-UX: added a Custom input so users who need 0.3%
                    or 3.5% aren't forced to pick one of 4 presets. The input
                    is highlighted whenever the current value doesn't match a
                    preset, so "custom" isn't a separate mode — it's just a
                    free-form override. Clamped to 0-20% to match useSwap. */}
                <details className={`group mb-2 ${PANEL}`} style={PANEL_STYLE} data-testid="evm-swap-settings">
                  <summary className="flex items-center justify-between min-h-[44px] cursor-pointer list-none text-white/85 text-[12px] [&::-webkit-details-marker]:hidden">
                    <span>Slippage {swap.slippage.toFixed(swap.slippage % 1 === 0 ? 0 : 2)}%{swap.supportsFeeOnTransfer ? ' · Fee-on-transfer on' : ''}</span>
                    <span aria-hidden="true" className="text-white/50 transition-transform group-open:rotate-180">▾</span>
                  </summary>
                <div className="pb-2.5">
                  <div className="flex items-center justify-between mb-1.5">
                    <label htmlFor="slippage-custom" className="text-white text-[11px] cursor-pointer" style={{ textShadow: '0 1px 6px rgba(0,0,0,0.95)' }}>Slippage tolerance</label>
                    <span className="text-white/80 text-[10px] font-mono">{swap.slippage.toFixed(2)}%</span>
                  </div>
                  <div className="flex items-center gap-1.5">
                    {[0.1, 0.5, 1.0, 2.0].map(pct => {
                      const active = Math.abs(swap.slippage - pct) < 0.001;
                      return (
                        <button key={pct} onClick={() => swap.setSlippage(pct)} aria-pressed={active}
                          className="flex-1 py-1.5 min-h-[44px] md:min-h-[34px] rounded-lg text-[11px] font-medium transition-all text-white"
                          style={{
                            background: active ? 'var(--color-stan)' : 'rgba(0,0,0,0.45)',
                            border: active ? '1px solid var(--color-stan)' : '1px solid rgba(255,255,255,0.12)',
                          }}>
                          {pct.toFixed(1)}%
                        </button>
                      );
                    })}
                    {(() => {
                      const isPreset = [0.1, 0.5, 1.0, 2.0].some(p => Math.abs(swap.slippage - p) < 0.001);
                      return (
                        <div className="flex items-center gap-1 py-1.5 px-2 min-h-[34px] rounded-lg"
                          style={{
                            background: isPreset ? 'rgba(0,0,0,0.45)' : 'var(--color-stan)',
                            border: isPreset ? '1px solid rgba(255,255,255,0.12)' : '1px solid var(--color-stan)',
                          }}
                        >
                          <input
                            id="slippage-custom"
                            type="number"
                            inputMode="decimal"
                            step="0.1"
                            min={0}
                            max={20}
                            // F190: while focused, render the user's raw keystrokes so
                            // partial fractions (0., 0.3) survive; while blurred, mirror
                            // swap.slippage (blank when a preset is active).
                            value={slippageFieldFocused ? slippageFieldStr : (isPreset ? '' : swap.slippage.toFixed(2))}
                            placeholder="Custom"
                            aria-label="Custom slippage tolerance percent"
                            onFocus={() => {
                              setSlippageFieldFocused(true);
                              setSlippageFieldStr(isPreset ? '' : swap.slippage.toFixed(2));
                            }}
                            onChange={(e) => {
                              const raw = e.target.value;
                              setSlippageFieldStr(raw);
                              if (raw === '') return;
                              const n = parseFloat(raw);
                              if (Number.isFinite(n)) {
                                // Clamp to useSwap's own 0-20% envelope. The string
                                // state still holds the raw text so the decimal can
                                // be completed.
                                swap.setSlippage(Math.max(0, Math.min(20, n)));
                              }
                            }}
                            onBlur={() => {
                              setSlippageFieldFocused(false);
                              const n = parseFloat(slippageFieldStr);
                              if (Number.isFinite(n)) {
                                swap.setSlippage(Math.max(0, Math.min(20, n)));
                              }
                            }}
                            className="w-14 bg-transparent text-center text-[11px] text-white font-mono outline-none"
                          />
                          <span className="text-[11px] text-white/80">%</span>
                        </div>
                      );
                    })()}
                  </div>
                  {swap.slippage >= 5 && (
                    <p className="mt-1.5 text-[10px] text-amber-300" style={{ textShadow: '0 1px 3px rgba(0,0,0,0.8)' }}>
                      High slippage tolerance — you may receive significantly less than quoted.
                    </p>
                  )}
                </div>

                {/* AUDIT M-6: Fee-on-Transfer opt-in toggle. Off by default; auto-enabled on
                    InsufficientOutput reverts via the useSwap error handler. Users can also
                    flip it manually for known FoT/reflection/deflationary tokens. */}
                <div className="pb-3 pt-2.5 border-t border-white/10">
                  <label className="flex items-center justify-between cursor-pointer">
                    <span className="text-white text-[11px]" style={{ textShadow: '0 1px 6px rgba(0,0,0,0.95)' }}>
                      Fee-on-transfer support
                    </span>
                    <button
                      type="button"
                      role="switch"
                      aria-checked={swap.supportsFeeOnTransfer}
                      onClick={() => swap.setSupportsFeeOnTransfer(!swap.supportsFeeOnTransfer)}
                      className="relative inline-flex items-center h-5 rounded-full w-10 transition-colors"
                      style={{
                        background: swap.supportsFeeOnTransfer ? 'var(--color-stan)' : 'rgba(255,255,255,0.2)',
                      }}
                    >
                      <span
                        className="inline-block w-3.5 h-3.5 rounded-full bg-white transition-transform"
                        style={{
                          transform: swap.supportsFeeOnTransfer ? 'translateX(22px)' : 'translateX(4px)',
                        }}
                      />
                    </button>
                  </label>
                  <FinePrint summary="Details">
                    <p>
                      Enable for tokens with an internal transfer fee (reflection / deflationary). Auto-enabled on retry after insufficient-output reverts.
                    </p>
                  </FinePrint>
                </div>
                </details>

                {/* MEV protection — one-time, user-confirmed opt-in to MEV Blocker's
                    protected RPC. Additive; does not touch the audited swap path.
                    MEV Blocker is an Ethereum RPC, so it is offered on Ethereum only. */}
                {onEthereum && <MevProtectionPanel />}

                {/* Swap via CoW — opt-in alternative route through CoW's batch auction
                    (gasless signature, no sandwich surface). Self-gates: renders only
                    when eligible (connected, right chain, ERC-20 sell, positive amount),
                    and shows the live CoW quote beside the on-chain one — never fabricated.
                    CoW is wired for Ethereum here, so it is offered only when the form is on
                    Ethereum: its own gate reads the wallet, and a visitor with no wallet on
                    /swap?c=8453 would otherwise be shown Ethereum's CoW under a Base form. */}
                {onEthereum && (
                  <CowSwapPanel
                    fromToken={swap.fromToken}
                    toToken={swap.toToken}
                    inputAmount={swap.inputAmount}
                    slippage={swap.slippage}
                    onChainOutputFormatted={swap.outputFormatted}
                    held={swap.pendingSwap.held}
                    heldLabel={heldLabel(swap.pendingSwap)}
                    holdsNow={swap.pendingSwap.holdsNow}
                  />
                )}

                {/* Route Info — dark panel with Stan blue edge for trading-trust signal.
                    Always renders; shows placeholder text when no amount entered so the
                    card never feels empty mid-swap. */}
                {swap.routeLabel && swap.inputAmount ? (
                  <div className={`mt-1 py-3 text-[12px] ${PANEL}`} style={{ ...PANEL_STYLE, border: '1px solid var(--color-stan-40)' }}>
                    <div className="flex justify-between">
                      <span className="text-white">Route</span>
                      <span className="font-medium" style={{ color: 'var(--color-stan)' }}>{swap.routeLabel}</span>
                    </div>
                    {routeSavingsPct >= 0.05 && (
                      <div className="flex justify-between mt-1">
                        <span className="text-white">Route Savings</span>
                        <span className="font-mono text-emerald-300">+{routeSavingsPct >= 999 ? '>999' : routeSavingsPct.toFixed(2)}% vs worst venue</span>
                      </div>
                    )}
                    {/* OUTAGE-AS-ZERO. Three branches, never two: still quoting, then
                        unpriceable, then the figure. An impact we could not compute
                        renders the en-dash; a MEASURED 0 (favorable fill, or too small
                        to round up) keeps its old behaviour and stays hidden. */}
                    {!swap.isQuoteLoading && (
                      swap.priceImpact === null ? (
                        <div className="flex justify-between mt-1">
                          <span className="text-white">Price Impact</span>
                          <span className="font-mono text-amber-300" title="Not read — this is not a claim that impact is low.">–</span>
                        </div>
                      ) : swap.priceImpact > 0 ? (
                        <div className="flex justify-between mt-1">
                          <span className="text-white">Price Impact</span>
                          <span className={`font-mono ${swap.priceImpact > 3 ? 'text-red-300 font-semibold' : 'text-white'}`}>{swap.priceImpact.toFixed(2)}%</span>
                        </div>
                      ) : null
                    )}
                    {swap.minimumReceived && (
                      <div className="flex justify-between mt-1">
                        <span className="text-white">Min. Received</span>
                        <span className="text-white font-mono">{formatTokenAmountGrouped(swap.minimumReceived)} {swap.toToken?.symbol}</span>
                      </div>
                    )}
                    {swap.priceImpactUnread ? (
                      <div
                        className="mt-2 px-2 py-1.5 rounded text-[10px] text-amber-200 font-semibold"
                        style={{ background: 'rgba(255,178,55,0.15)', border: '1px solid rgba(255,178,55,0.40)' }}
                        data-testid="swap-price-impact-unread"
                      >
                        Price impact could not be read. This is not a statement that impact
                        is low. Refresh the quote before you sign.
                      </div>
                    ) : swap.impactBlocked ? (
                      <div className="mt-2 px-2 py-1.5 rounded text-[10px] text-red-200 font-semibold" style={{ background: 'rgba(239,68,68,0.25)', border: '1px solid rgba(239,68,68,0.45)' }} data-testid="swap-impact-blocked">
                        Blocked: this pool is too thin. You would get far less than {swap.fromToken?.symbol ?? 'this coin'} is worth.
                      </div>
                    ) : swap.priceImpact !== null && swap.priceImpact > 5 ? (
                      <div className="mt-2 px-2 py-1.5 rounded text-[10px] text-red-200 font-semibold" style={{ background: 'rgba(239,68,68,0.25)', border: '1px solid rgba(239,68,68,0.45)' }}>
                        High price impact! Consider reducing your trade size.
                      </div>
                    ) : null}
                    {swap.allAggQuotes && swap.allAggQuotes.length > 0 && (
                      <div className="mt-2">
                        <button onClick={() => setShowRouteDetails(!showRouteDetails)}
                          className="text-[10px] text-white/90 hover:text-white underline underline-offset-2 transition-colors">
                          {showRouteDetails ? 'Hide route details' : `Compare all ${routeRowCount} routes`}
                        </button>
                        {showRouteDetails && (
                          <div className="mt-2 space-y-1">
                            {swap.hasTegridyPair && swap.tegridyOutputFormatted && (
                              <div className="flex justify-between text-[10px] px-2 py-1 rounded" style={{ background: swap.selectedRoute === 'tegridy' ? 'rgba(16,185,129,0.20)' : 'rgba(255,255,255,0.04)' }}>
                                <span className="text-white/85">
                                  Venue DEX {swap.selectedRoute === 'tegridy' && <span className="text-emerald-300 ml-1">Best</span>}
                                  {tegridyIsLowLiquidity && <span className="text-amber-300 ml-1" title="The native pool is thin pre-seed — its quote isn't representative yet.">low liquidity</span>}
                                </span>
                                <span className="text-white font-mono">{formatTokenAmountGrouped(swap.tegridyOutputFormatted)}</span>
                              </div>
                            )}
                            {swap.uniOutputFormatted && (
                              <div className="flex justify-between text-[10px] px-2 py-1 rounded" style={{ background: swap.selectedRoute === 'uniswap' ? 'rgba(16,185,129,0.20)' : 'rgba(255,255,255,0.04)' }}>
                                <span className="text-white/85">Uniswap V2 {swap.selectedRoute === 'uniswap' && <span className="text-emerald-300 ml-1">Best</span>}</span>
                                <span className="text-white font-mono">{formatTokenAmountGrouped(swap.uniOutputFormatted)}</span>
                              </div>
                            )}
                            {/* F227: aggregator amountOut is WEI — normalize to token units before formatting. */}
                            {swap.allAggQuotes.map((q: { source: string; amountOut: string }) => (
                              <div key={q.source} className="flex justify-between text-[10px] px-2 py-1 rounded"
                                style={{ background: swap.selectedRoute === 'aggregator' && swap.bestAggregatorName === q.source ? 'rgba(16,185,129,0.20)' : 'rgba(255,255,255,0.04)' }}>
                                <span className="text-white/85">{q.source} {swap.selectedRoute === 'aggregator' && swap.bestAggregatorName === q.source && <span className="text-emerald-300 ml-1">Best</span>}</span>
                                <span className="text-white font-mono">{formatTokenAmountGrouped(aggOutUnits(q.amountOut, toDecimals))}</span>
                              </div>
                            ))}
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                ) : (
                  <div className={`mt-1 py-3 text-[12px] ${PANEL}`} style={PANEL_STYLE}>
                    <div className="flex justify-between text-white/70">
                      <span>Route</span>
                      <span>Enter an amount</span>
                    </div>
                    <div className="flex justify-between text-white/70 mt-1">
                      <span>Price Impact</span>
                      <span>&mdash;</span>
                    </div>
                    <div className="flex justify-between text-white/70 mt-1">
                      <span>Min. Received</span>
                      <span>&mdash;</span>
                    </div>
                  </div>
                )}

                {/* Spacer — pushes the action button to the bottom of the tall card. */}
                <div className="flex-1 min-h-[16px]" />

                <PendingSwapNotice hold={swap.pendingSwap} chainId={swap.swapChainId} className="mb-2" />

                {/* Action Button — sits directly on the art, matching the Liquidity tab's pattern.
                    T7: gated on connect — a disconnected visitor sees the live quote above
                    and a Connect CTA here instead of the Approve/Swap actions. */}
                {!isConnected ? (
                  <ConnectButton.Custom>
                    {({ openConnectModal, mounted }) => (
                      <button
                        type="button"
                        onClick={openConnectModal}
                        disabled={!mounted}
                        data-testid="evm-swap-connect"
                        className="w-full btn-primary min-h-[56px] text-[16px] font-extrabold rounded-2xl disabled:opacity-40"
                        style={{ boxShadow: '0 8px 24px rgba(76,175,80,0.28)' }}
                      >
                        {CONNECT_ETHEREUM_WALLET}
                      </button>
                    )}
                  </ConnectButton.Custom>
                ) : swap.needsApproval ? (
                  // Mirror the Swap button's state machine: stay busy through the
                  // approval's CONFIRMING phase too, not just the submit (isPending).
                  <button onClick={swap.approve} disabled={swap.isPending || swap.isConfirming}
                    className="w-full btn-primary min-h-[56px] text-[16px] font-extrabold rounded-2xl"
                    style={{ boxShadow: '0 8px 24px rgba(76,175,80,0.28)' }}
                  >
                    {swap.isPending ? 'Confirm in wallet...' : swap.isConfirming ? 'Approving...' : `Approve ${swap.fromToken?.symbol}`}
                  </button>
                ) : (
                  <button onClick={swap.executeSwap}
                    disabled={swap.isPending || swap.isConfirming || swap.pendingSwap.held || swap.insufficientBalance || swap.impactBlocked || !swap.inputAmount || swap.outputAmount === 0n}
                    className="w-full btn-primary min-h-[56px] text-[16px] font-extrabold rounded-2xl disabled:opacity-40"
                    style={{ boxShadow: '0 8px 24px rgba(76,175,80,0.28)' }}
                  >
                    {swap.isPending ? 'Confirm in wallet...' : swap.isConfirming ? 'Confirming...' : swap.pendingSwap.waiting ? heldLabel(swap.pendingSwap) : swap.insufficientBalance ? 'Insufficient balance' : swap.impactBlocked ? 'Price impact too high' : 'Swap'}
                  </button>
                )}

                {/* WAVE SEVEN, element O: the commitment line. Driven by the
                    latch, never by swap.isSuccess - that block below clears
                    itself after four seconds, and the island ruled no timer. */}
                <ClockLine />

                {swap.isSwapConfirmed && swap.txHash && (
                  <div className="mt-3 text-center text-emerald-400 text-[12px]">
                    Swap confirmed! <a href={getTxUrl(swap.swapChainId, swap.txHash)} target="_blank" rel="noopener noreferrer" className="underline">View on Explorer</a>
                  </div>
                )}
            </>
            </div>
          </m.div>
        {page && (
          <>
            {/* Where the venue's fee goes on this chain, then what the curve pays creators:
                both are on-chain numbers, not superlatives. */}
            <SwapFeeLine
              name={swap.venue?.name ?? 'this chain'}
              islandV3={universalRouterOn(swap.swapChainId) !== null}
              referral={getChainConfig(swap.swapChainId)?.contracts.referralSplitter != null}
            />
            <div className="relative isolate glass-card rounded-2xl p-4 mt-4 fx-rise" style={{ border: '1px solid var(--color-purple-12)' }}>
              <CardArt pageId="trade" idx={4} />
              <p className="text-[13px] text-text-secondary leading-relaxed">
                <span className="text-text-primary font-medium">Launching something?</span>{' '}
                The <Link to="/eth-curve" data-fx-sheen="" className="text-emerald-400/80 hover:text-emerald-300 underline">Memetics Curve</Link>{' '}
                pays creators <span className="text-text-primary font-medium">0.40% of every trade</span> (40% of the 1% fee).
              </p>
              <FinePrint summary="Details">
                <p>
                  The creator share is on-chain and claimable any time. The curve graduates into this venue with
                  the LP burned. Every token here is{' '}
                  <Link to="/scan" className="underline underline-offset-2 text-white hover:text-white/80">scannable</Link>.
                </p>
              </FinePrint>
            </div>
          </>
        )}
      {showTokenSelect && (
        <TokenSelectModal
          open={true}
          onSelect={handleTokenSelect}
          onClose={() => setShowTokenSelect(null)}
          disabledAddress={showTokenSelect === 'from' ? swap.toToken?.address : swap.fromToken?.address}
          customTokens={swap.customTokens}
          tokens={swapTokensFor(swap.swapChainId)}
          chainId={swap.swapChainId}
          onAddCustomToken={swap.addCustomToken}
        />
      )}
    </>
  );
}


/**
 * The Swap tab's money line, every chain: the venue fee lands in that chain's treasury Safe
 * (registry `feeSink`, owner ruling 2026-11-15), after the referral share where the chain has a
 * ReferralSplitter. An island coin's own V3 pool via Uniswap's Universal Router (Base) pays the
 * same fee to the same Safe; a swap routed to Uniswap V2 pays the venue nothing (useSwap.ts).
 */
export function SwapFeeLine({ name, islandV3, referral }: { name: string; islandV3: boolean; referral: boolean }) {
  return (
    <div className="relative isolate glass-card rounded-2xl p-4 mt-4 fx-rise" style={{ border: '1px solid var(--color-purple-12)' }}>
      <CardArt pageId="trade" idx={6} />
      <div className="text-[13px] text-text-secondary leading-relaxed" data-testid="swap-fee-line">
        <Tell short={`Our pools${islandV3 ? ' and island V3 pools' : ''} pay the venue its fee; Uniswap${islandV3 ? ' V2' : ''} pays none`}>
          <span className="text-text-primary font-medium">Where the fee goes on {name}.</span>{' '}
          A swap through our pools{islandV3 ? <>, or through an island coin&apos;s own Uniswap V3 pool,</> : null} pays the venue its fee (the quote shows it before you sign){referral ? <>. After a referral share, it goes</> : <>, which goes</>} to the venue&apos;s treasury on {name}. A swap routed to Uniswap{islandV3 ? ' V2' : ''} pays the venue nothing.
        </Tell>
      </div>
    </div>
  );
}

