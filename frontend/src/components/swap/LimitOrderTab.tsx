import { useState, useEffect } from 'react';
import { useAccount } from 'wagmi';
import { parseUnits, formatUnits } from 'viem';
import { ConnectButton } from '@rainbow-me/rainbowkit';
import { CONNECT_ETHEREUM_WALLET } from '../../lib/copy';
import { toast } from 'sonner';
import { useLimitOrders, type LimitOrder } from '../../hooks/useLimitOrders';
import { useCowLimitOrder, type CowLimitRecord } from '../../hooks/useCowLimitOrder';
import { DEFAULT_TOKENS } from '../../lib/tokenList';
import { WETH_ADDRESS, CHAIN_ID } from '../../lib/constants';
import { getTxUrl } from '../../lib/explorer';
import { formatTokenAmountNearest, localeCut, localeUp } from '../../lib/formatting';
import { FinePrint } from '../ui/FinePrint';
import { PendingSwapNotice } from './PendingSwapNotice';

const EXPIRY_OPTIONS = [
  { label: '1 Hour', ms: 3600000 },
  { label: '24 Hours', ms: 86400000 },
  { label: '7 Days', ms: 604800000 },
  { label: '30 Days', ms: 2592000000 },
];

const MAX_AMOUNT_ETH = 100;

/** Block minus/negative sign in number inputs */
const blockNegativeKey = (e: React.KeyboardEvent<HTMLInputElement>) => {
  if (e.key === '-' || e.key === 'e') e.preventDefault();
};

export function LimitOrderTab() {
  const { isConnected } = useAccount();
  const { activeOrders, pastOrders, createOrder, cancelOrder, hold } = useLimitOrders();
  const cow = useCowLimitOrder();

  const [amount, setAmount] = useState('');
  const [targetPrice, setTargetPrice] = useState('');
  const [expiryIdx, setExpiryIdx] = useState(2); // default 7 days
  const [showAllPast, setShowAllPast] = useState(false);

  const fromToken = DEFAULT_TOKENS.find(t => t.symbol === 'ETH')!;
  const toToken = DEFAULT_TOKENS.find(t => t.symbol === 'TOWELI')!;

  // F231: the HTML max=100 only constrains spinner arrows; a typed "200" was
  // accepted. Surface an inline error and disable submit when over the cap
  // (createOrder / handleCreateCow already reject as a backstop).
  const amountExceedsCap = !!amount && Number.isFinite(parseFloat(amount)) && parseFloat(amount) > MAX_AMOUNT_ETH;

  const handleAmountChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const val = e.target.value;
    const num = parseFloat(val);
    if (val !== '' && num < 0) return;
    setAmount(val);
  };

  const handlePriceChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const val = e.target.value;
    const num = parseFloat(val);
    if (val !== '' && num < 0) return;
    setTargetPrice(val);
  };

  const handleCreate = () => {
    if (!amount || !targetPrice || parseFloat(amount) <= 0 || parseFloat(targetPrice) <= 0) return;
    if (parseFloat(amount) > MAX_AMOUNT_ETH) return; // F231: UI cap guard
    createOrder({
      fromToken: { symbol: fromToken.symbol, address: fromToken.address, decimals: fromToken.decimals, ...(fromToken.isNative && { isNative: true }) },
      toToken: { symbol: toToken.symbol, address: toToken.address, decimals: toToken.decimals, ...(toToken.isNative && { isNative: true }) },
      amount,
      targetPrice,
      expiresAt: Date.now() + EXPIRY_OPTIONS[expiryIdx]!.ms,
    });
    setAmount('');
    setTargetPrice('');
    toast.success('Limit order created');
  };

  // CoW path: a real, decentralized limit order that settles on-chain when the
  // price is met and survives closing the tab. CoW sells ERC-20s, so this sells
  // WETH (the user wraps ETH first); the limit `buyAmount` = amount × targetPrice.
  const handleCreateCow = async () => {
    if (!amount || !targetPrice || parseFloat(amount) <= 0 || parseFloat(targetPrice) <= 0) return;
    if (parseFloat(amount) > MAX_AMOUNT_ETH) {
      toast.error(`Max ${MAX_AMOUNT_ETH} ETH per order`);
      return;
    }
    let sellAmount: bigint;
    let buyAmount: bigint;
    try {
      // Integer fixed-point so the SIGNED limit floor can't drift below intent —
      // no parseFloat/toFixed on a value that becomes a signed on-chain amount.
      // targetPrice is TOWELI per 1 ETH → buyAmount = sellAmount × priceBase / 1e18.
      sellAmount = parseUnits(amount, 18); // WETH (18 dp)
      const priceBase = parseUnits(targetPrice, toToken.decimals); // TOWELI base units / ETH
      buyAmount = (sellAmount * priceBase) / 10n ** 18n;
    } catch {
      toast.error('Invalid amount or price');
      return;
    }
    if (sellAmount <= 0n || buyAmount <= 0n) {
      toast.error('Amount or limit too small');
      return;
    }
    const uid = await cow.placeOrder({
      sellToken: { symbol: 'WETH', address: WETH_ADDRESS, decimals: 18 },
      buyToken: { symbol: toToken.symbol, address: toToken.address, decimals: toToken.decimals },
      sellAmount,
      buyAmount,
      expirySeconds: Math.floor(EXPIRY_OPTIONS[expiryIdx]!.ms / 1000),
    });
    if (uid) {
      setAmount('');
      setTargetPrice('');
    }
  };

  const visiblePastOrders = showAllPast ? pastOrders : pastOrders.slice(0, 3);

  return (
    <div className="p-5">
      <PendingSwapNotice hold={hold} chainId={CHAIN_ID} act="order" className="mb-4" />
      <p className="text-white text-[12px] mb-4" style={{ textShadow: '0 1px 6px rgba(0,0,0,0.95)' }}>Buy {toToken.symbol} when it reaches your target price.</p>

      {/* Amount */}
      <div className="mb-3">
        <div className="flex items-center justify-between mb-1.5">
          <label htmlFor="limit-amount" className="text-white text-[11px]" style={{ textShadow: '0 1px 6px rgba(0,0,0,0.95)' }}>Amount (ETH)</label>
          <span className="text-white/90 text-[10px] font-mono" style={{ textShadow: '0 1px 6px rgba(0,0,0,0.95)' }}>Max: {MAX_AMOUNT_ETH} ETH</span>
        </div>
        <input id="limit-amount" type="number" inputMode="decimal" value={amount} onChange={handleAmountChange}
          onKeyDown={blockNegativeKey}
          placeholder="0.1" min="0" max={MAX_AMOUNT_ETH} step="0.01"
          aria-invalid={amountExceedsCap}
          className="w-full font-mono text-[16px] text-white outline-none px-3 py-2.5 min-h-[44px] rounded-lg token-input"
          style={{ background: 'rgba(0,0,0,0.55)', border: amountExceedsCap ? '1px solid rgba(239,68,68,0.65)' : '1px solid rgba(255,255,255,0.18)' }} />
        {amountExceedsCap && (
          <p role="alert" className="mt-1 text-[10px] text-red-300" style={{ textShadow: '0 1px 3px rgba(0,0,0,0.8)' }}>
            Max {MAX_AMOUNT_ETH} ETH per order.
          </p>
        )}
      </div>

      {/* Target Price */}
      <div className="mb-3">
        <label htmlFor="limit-target-price" className="text-white text-[11px] mb-1.5 block" style={{ textShadow: '0 1px 6px rgba(0,0,0,0.95)' }}>Target Price (TOWELI per ETH)</label>
        <input id="limit-target-price" type="number" inputMode="decimal" value={targetPrice} onChange={handlePriceChange}
          onKeyDown={blockNegativeKey}
          placeholder="25000000" min="0"
          className="w-full font-mono text-[16px] text-white outline-none px-3 py-2.5 min-h-[44px] rounded-lg token-input"
          style={{ background: 'rgba(0,0,0,0.55)', border: '1px solid rgba(255,255,255,0.18)' }} />
      </div>

      {/* Expiry */}
      <div className="mb-4">
        <span id="limit-expiry-label" className="text-white text-[11px] mb-1.5 block" style={{ textShadow: '0 1px 6px rgba(0,0,0,0.95)' }}>Expires In</span>
        <div className="flex gap-1.5" role="group" aria-labelledby="limit-expiry-label">
          {EXPIRY_OPTIONS.map((opt, i) => (
            <button key={opt.label} onClick={() => setExpiryIdx(i)}
              aria-pressed={expiryIdx === i}
              className="flex-1 py-2 min-h-[44px] rounded-lg text-[11px] font-medium cursor-pointer transition-all text-white"
              style={{
                background: expiryIdx === i ? 'var(--color-stan)' : 'rgba(0,0,0,0.55)',
                border: expiryIdx === i ? '1px solid var(--color-stan)' : '1px solid rgba(255,255,255,0.18)',
                boxShadow: expiryIdx === i ? '0 4px 12px var(--color-stan-40)' : undefined,
              }}>
              {opt.label}
            </button>
          ))}
        </div>
      </div>

      {/* PRIMARY — real on-chain limit order via CoW Protocol. Settles when the
          price is met, survives closing the tab, gasless to place, MEV-protected.
          CoW sells ERC-20s, so it sells WETH (the user wraps ETH first). This is
          the strictly-better path, so it gets the primary button; the browser-only
          watcher below keeps only its one real edge (native ETH, no wrap). */}
      <p className="text-emerald-300 text-[10px] mb-2 rounded px-2 py-1.5 border border-emerald-500/40" style={{ background: 'rgba(0,0,0,0.70)', textShadow: '0 1px 6px rgba(0,0,0,0.95)' }}>
        &#10003; Sells <strong>WETH</strong>, so wrap your ETH first.
      </p>
      {isConnected ? (
        <button type="button" onClick={handleCreateCow}
          disabled={cow.isPlacing || hold.held || !amount || !targetPrice || parseFloat(amount) <= 0 || amountExceedsCap || parseFloat(targetPrice) <= 0}
          aria-disabled={cow.isPlacing || hold.held || !amount || !targetPrice || parseFloat(amount) <= 0 || amountExceedsCap || parseFloat(targetPrice) <= 0}
          className="btn-primary w-full py-3 min-h-[44px] text-[13px] disabled:opacity-70 disabled:cursor-not-allowed">
          {cow.isPlacing ? 'Placing on CoW…' : hold.held ? `Waiting for your earlier ${hold.noun}` : `Place Limit Order (WETH → ${toToken.symbol})`}
        </button>
      ) : (
        <ConnectButton.Custom>
          {({ openConnectModal, mounted }) => (
            <div {...(!mounted && { style: { opacity: 0, pointerEvents: 'none' } })}>
              <button onClick={openConnectModal} className="btn-primary w-full py-3 text-[13px]">{CONNECT_ETHEREUM_WALLET}</button>
            </div>
          )}
        </ConnectButton.Custom>
      )}

      {/* SECONDARY — quick browser-only watcher. Native ETH, no wrap, but only
          runs while this tab is open (no keeper) and each fill needs a signature.
          Demoted behind a disclosure so it stops competing with the real order. */}
      {isConnected && (
        <details className="mt-3 group">
          <summary className="text-white/70 text-[11px] cursor-pointer select-none hover:text-white transition-colors list-none [&::-webkit-details-marker]:hidden flex items-center gap-1.5 min-h-[44px]" style={{ textShadow: '0 1px 6px rgba(0,0,0,0.95)' }}>
            <span className="text-white/50 group-open:rotate-90 transition-transform" aria-hidden="true">&#9656;</span>
            Or use a quick browser watch (native ETH, no wrap)
          </summary>
          <div className="mt-2">
            <p className="text-amber-300 text-[10px] mb-2 rounded px-2 py-1.5 border border-amber-500/50" style={{ background: 'rgba(0,0,0,0.70)', textShadow: '0 1px 6px rgba(0,0,0,0.95)' }}>
              &#9888; Runs only while this tab is open &mdash; <strong>not an on-chain order</strong>. Closing the tab cancels it, and each fill needs a wallet signature. Use for convenience, not reliability.
            </p>
            <button type="button" onClick={handleCreate}
              disabled={!amount || !targetPrice || parseFloat(amount) <= 0 || amountExceedsCap || parseFloat(targetPrice) <= 0}
              aria-disabled={!amount || !targetPrice || parseFloat(amount) <= 0 || amountExceedsCap || parseFloat(targetPrice) <= 0}
              className="w-full py-3 min-h-[44px] text-[13px] rounded-lg font-medium text-white transition-all disabled:opacity-60 disabled:cursor-not-allowed"
              style={{ background: 'rgba(0,0,0,0.55)', border: '1px solid rgba(255,255,255,0.18)' }}>
              Create browser watch (tab-only)
            </button>
          </div>
        </details>
      )}

      <FinePrint summary="How it works" className="mt-2">
        <p>
          <strong>On-chain order via CoW Protocol</strong> &mdash; settles when your price is met,{' '}
          <strong>survives closing the tab</strong>, gasless to place, and MEV-protected.
        </p>
      </FinePrint>

      {/* CoW Orders */}
      {cow.records.length > 0 && (
        <div className="mt-4 pt-3" style={{ borderTop: '1px solid var(--color-purple-75)' }}>
          <p className="text-white text-[10px] uppercase tracking-wider label-pill mb-2">CoW Orders</p>
          {cow.records.slice(0, 6).map((r) => (
            <CowOrderRow key={r.uid} rec={r} />
          ))}
        </div>
      )}

      {/* Active Orders */}
      {activeOrders.length > 0 && (
        <div className="mt-4 pt-3" style={{ borderTop: '1px solid var(--color-purple-75)' }}>
          <p className="text-white text-[10px] uppercase tracking-wider label-pill mb-2">Active Orders</p>
          {activeOrders.map(order => (
            <OrderRow key={order.id} order={order} onCancel={() => cancelOrder(order.id)} />
          ))}
        </div>
      )}

      {pastOrders.length > 0 && (
        <div className="mt-3">
          <p className="text-white text-[10px] uppercase tracking-wider label-pill mb-2">Past Orders</p>
          {visiblePastOrders.map(order => (
            <OrderRow key={order.id} order={order} />
          ))}
          {pastOrders.length > 3 && (
            <button
              onClick={() => setShowAllPast(prev => !prev)}
              className="text-purple-400 hover:text-purple-300 text-[11px] mt-2 cursor-pointer transition-colors w-full text-center min-h-[44px] flex items-center justify-center">
              {showAllPast ? 'Show less' : `Show all (${pastOrders.length})`}
            </button>
          )}
        </div>
      )}
    </div>
  );
}

function OrderRow({ order, onCancel }: { order: LimitOrder; onCancel?: () => void }) {
  // Capture Date.now() in a state cell that ticks every minute, so the remaining
  // time stays fresh without an impure read during render.
  const [nowMs, setNowMs] = useState(() => Date.now());

  useEffect(() => {
    if (order.status !== 'active' && order.status !== 'executing') return;
    const timer = setInterval(() => setNowMs(Date.now()), 60_000);
    return () => clearInterval(timer);
  }, [order.status]);

  const timeLeft = order.expiresAt - nowMs;
  const hoursLeft = Math.max(0, Math.floor(timeLeft / 3600000));
  const daysLeft = Math.floor(hoursLeft / 24);
  const expiryStr = order.status === 'expired' ? 'Expired' :
    order.status === 'filled' ? 'Filled' :
    daysLeft > 0 ? `${daysLeft}d ${hoursLeft % 24}h` : `${hoursLeft}h`;

  const statusLabel = order.status === 'expired' ? 'Order expired' :
    order.status === 'filled' ? 'Order filled' :
    order.status === 'executing' ? 'Order executing' :
    `Order active, ${expiryStr} remaining`;

  return (
    <div className="flex items-center justify-between py-2 px-2 rounded-lg hover:bg-black/60"
      style={{ borderBottom: '1px solid var(--color-purple-75)' }}>
      <div>
        <span className="text-white text-[12px] font-medium">{order.amount} {order.fromToken.symbol}</span>
        <span className="text-white text-[11px] mx-1.5">→</span>
        <span className="text-white text-[11px]">@ {formatTokenAmountNearest(order.targetPrice, 0)}</span>
      </div>
      <div className="flex items-center gap-2">
        <span
          aria-label={statusLabel}
          className={`text-[10px] ${order.status === 'active' ? 'text-success' : order.status === 'expired' ? 'text-danger' : 'text-white'}`}>
          {expiryStr}
        </span>
        {order.status === 'executing' && order.txHash && (
          <a href={getTxUrl(CHAIN_ID, order.txHash)} target="_blank" rel="noopener noreferrer"
            className="text-white underline text-[10px] min-h-[44px] flex items-center">
            View tx
          </a>
        )}
        {onCancel && order.status === 'active' && (
          <button onClick={onCancel}
            className="text-white hover:text-danger text-[10px] min-h-[44px] min-w-[44px] flex items-center justify-center cursor-pointer transition-colors">
            Cancel
          </button>
        )}
        {/* An executing order is never fired again, so one whose transaction was
            dropped or replaced (or whose tab closed before the wallet returned a
            hash) would wait forever. Removing it only stops tracking it; it
            cannot send anything. */}
        {onCancel && order.status === 'executing' && (
          <button onClick={onCancel}
            title="Stops tracking this order. The transaction already sent is not affected."
            className="text-white hover:text-danger text-[10px] min-h-[44px] min-w-[44px] flex items-center justify-center cursor-pointer transition-colors">
            Remove
          </button>
        )}
      </div>
    </div>
  );
}

function CowOrderRow({ rec }: { rec: CowLimitRecord }) {
  const sell = formatUnits(BigInt(rec.sellAmount), rec.sellToken.decimals);
  const buy = formatUnits(BigInt(rec.buyAmount), rec.buyToken.decimals);
  const filled = rec.status === 'fulfilled' || rec.status === 'traded';
  const dead = rec.status === 'cancelled' || rec.status === 'expired';
  const label = filled ? 'Filled' : rec.status === 'cancelled' ? 'Cancelled' : rec.status === 'expired' ? 'Expired' : 'Open';
  const color = filled ? 'text-success' : dead ? 'text-danger' : 'text-white';
  return (
    <div className="flex items-center justify-between py-2 px-2 rounded-lg hover:bg-black/60"
      style={{ borderBottom: '1px solid var(--color-purple-75)' }}>
      <div className="min-w-0">
        <span className="text-white text-[12px] font-medium">{localeUp(sell, 4)} {rec.sellToken.symbol}</span>
        <span className="text-white text-[11px] mx-1.5">&rarr;</span>
        <span className="text-white text-[11px]">&ge; {localeCut(buy, 2)} {rec.buyToken.symbol}</span>
      </div>
      <div className="flex items-center gap-2 shrink-0">
        <span className={`text-[10px] ${color}`}>{label}</span>
        <a href={`https://explorer.cow.fi/orders/${rec.uid}`} target="_blank" rel="noopener noreferrer"
          className="text-purple-400 hover:text-purple-300 text-[10px]">View &#8599;</a>
      </div>
    </div>
  );
}
