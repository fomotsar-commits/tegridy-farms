import { useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { Link } from 'react-router-dom';
import { useAccount, useBalance, useChainId, useWalletClient } from 'wagmi';
import { ConnectButton } from '@rainbow-me/rainbowkit';
import { CONNECT_ETHEREUM_WALLET } from '../../lib/copy';
import { formatEther, formatUnits } from 'viem';
import { toast } from 'sonner';
import { useAddLiquidity } from '../../hooks/useAddLiquidity';
import { useUniswapV2MarketPrice, matchAtMarket, gapFromMarketBps } from '../../hooks/useUniswapV2MarketPrice';
import { DEFAULT_TOKENS, defaultTokensFor, headlineTokenFor, swapTokensFor, type TokenInfo, tokenArt } from '../../lib/tokenList';
import { TokenSelectModal } from './TokenSelectModal';
import { getTxUrl } from '../../lib/explorer';
import { CHAIN_ID } from '../../lib/constants';
import { liquidityVenueOn } from '../../lib/chains/liquidityVenue';
import { CONFIGURED_CHAIN_IDS, getChainConfig } from '../../lib/chains/registry';
import { decimalCommaToPoint, formatTokenAmount, shortenAddress } from '../../lib/formatting';
import { plainNumber } from '../../lib/evm/pairView';
import { bringIntoView } from '../../lib/bringIntoView';
import { otherSide, pourHues, pourLevels, tidyDown, type PourSide, type PourState } from '../../lib/pour/pourMath';
import { ArtImg } from '../ArtImg';
import { HoldButton } from '../HoldButton';
import { CoinDisc } from '../pour/CoinDisc';
import { DrainTank } from '../pour/DrainTank';
import { Pour } from '../pour/Pour';
import type { PourGate } from '../pour/PourTank';
import { PriceNeedle } from '../pour/PriceNeedle';
import { inputCls, inputStyle } from '../solana/curve/uiFormat';
import { PercentPicker } from '../solana/lp/PercentPicker';
import { SheetField, SheetRow } from '../ui/SheetCard';
import { Stat, StatGrid, Tell } from '../ui/Tell';

export type LiquidityMode = 'add' | 'remove';

/** A pool picked from the page's pool list: the form opens on it, on that chain only. */
export interface LiquidityPick {
  readonly chainId: number;
  readonly a: TokenInfo;
  readonly b: TokenInfo;
  readonly mode: LiquidityMode;
}

/** "Ethereum, Base or Robinhood Chain": every chain the form runs on, read from the registry. */
const VENUE_CHAIN_NAMES = (() => {
  const names = CONFIGURED_CHAIN_IDS
    .filter((id) => liquidityVenueOn(id) !== null)
    .map((id) => (id === CHAIN_ID ? 'Ethereum' : getChainConfig(id)!.name));
  return names.length > 1 ? `${names.slice(0, -1).join(', ')} or ${names[names.length - 1]}` : (names[0] ?? 'Ethereum');
})();

// Aligned with TradePage swap presets (0.1, 0.5, 1.0, 2.0%) so the surfaces
// don't surprise users who toggle between Swap and Liquidity tabs.
const SLIPPAGE_BPS = [10, 50, 100, 200] as const;

/**
 * A typed amount in base units, or null when it is empty, zero or not a plain number this coin can hold
 * (a comma, a letter, more decimals than it has): never a figure the person did not type.
 */
const toUnits = (v: string, decimals: number): bigint | null => {
  const t = v.trim();
  if (!/^(?:\d+\.?\d*|\.\d+)$/.test(t)) return null;
  const [w = '', f = ''] = t.split('.');
  if (f.length > decimals) return null;
  const n = BigInt((w || '0') + f.padEnd(decimals, '0'));
  return n > 0n ? n : null;
};
/** Base units as a box holds them; '' for none. */
const boxText = (v: bigint, decimals: number) => (v > 0n ? formatUnits(v, decimals) : '');

/** What Max and a full pour leave of the ETH for the network fee. An opening also creates the pool's contract. */
const gasKept = (chainId: number, opens: boolean) => (chainId === CHAIN_ID ? (opens ? 8n : 3n) * 10n ** 15n : (opens ? 6n : 2n) * 10n ** 14n);

/** A gap under this many basis points reads as "matches the market". */
const MATCHES_BPS = 10;
/** From this gap up, the form says what opening off the market costs: the edge of the needle's safe band. */
const WARN_BPS = 300;

// MULTICHAIN (2026-08-20): chain-scoped key, matching useSwap's
// `tegridy_custom_tokens_v2_${CHAIN_ID}` pattern. The unscoped predecessor key
// ('tegridy_liquidity_custom_tokens') would have surfaced a Base-imported token
// in the mainnet picker the day per-chain trading opens. Liquidity is
// mainnet-pinned today, so scoping by the build-time constant loses nothing and
// pre-existing entries under the old key are simply ignored (re-import is cheap
// and re-validates against the chain — see H-33 below).
const customTokensKeyFor = (chainId: number) => `tegridy_liquidity_custom_tokens_${chainId}`;

// AUDIT FIX 2026-05-26 [H-33]: validate rehydrated custom tokens before
// trusting them. Pre-fix, a malicious browser extension that wrote a
// spoofed entry (`{symbol:"USDC", address:"0xATTACKER", decimals:6}`) to
// localStorage would silently surface in the picker and the user would
// approve LP additions against the attacker contract. Mirrors the
// equivalent rehydrate validation in `useSwap.ts` (D-FE-L1/L2 hardening).
const ETH_ADDR_RE = /^0x[a-fA-F0-9]{40}$/;
// SELF-AUDIT FIX 2026-05-26 [H-33]: relaxed from /^[A-Z0-9]{1,12}$/ which
// rejected legitimate mixed-case LSDs (stETH, wstETH, rETH, cbETH); even
// DEFAULT_TOKENS includes `stETH` so the strict-uppercase form would have
// dropped the canonical Lido token symbol on rehydrate. Allow ASCII alphanum
// (case-insensitive) — Unicode lookalikes remain rejected by the explicit
// regex bounds, and the default-symbol collision check below uses
// `.toUpperCase()` so case-permutation spoofs are still caught.
const SAFE_SYMBOL_RE = /^[A-Za-z0-9]{1,12}$/;

function isValidCustomToken(t: unknown): t is TokenInfo {
  if (!t || typeof t !== 'object') return false;
  const o = t as Record<string, unknown>;
  if (typeof o.address !== 'string' || !ETH_ADDR_RE.test(o.address)) return false;
  if (typeof o.symbol !== 'string' || !SAFE_SYMBOL_RE.test(o.symbol)) return false;
  if (typeof o.name !== 'string' || o.name.length === 0 || o.name.length > 64) return false;
  if (typeof o.decimals !== 'number' || o.decimals < 0 || o.decimals > 36 || !Number.isInteger(o.decimals)) return false;
  if (typeof o.logoURI !== 'string') return false;
  if (o.isNative !== undefined && typeof o.isNative !== 'boolean') return false;
  // Reject the native-ETH pseudo-address from being spoofed by a non-native entry.
  if (o.address.toLowerCase() === '0xeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee' && !o.isNative) return false;
  return true;
}

function loadCustomTokens(chainId: number): TokenInfo[] {
  try {
    const raw = localStorage.getItem(customTokensKeyFor(chainId));
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    // Validate per-entry AND filter out any symbol that collides with the
    // canonical DEFAULT_TOKENS list (anti-spoof; a custom "USDC" must be
    // rejected because the default-list USDC at 0xA0b8... is authoritative).
    const defaultSymbols = new Set(DEFAULT_TOKENS.map((t) => t.symbol.toUpperCase()));
    const seenAddrs = new Set<string>();
    const filtered = parsed.filter((entry: unknown) => {
      if (!isValidCustomToken(entry)) return false;
      if (defaultSymbols.has(entry.symbol.toUpperCase())) return false;
      const addrLower = entry.address.toLowerCase();
      if (seenAddrs.has(addrLower)) return false;
      seenAddrs.add(addrLower);
      return true;
    });
    return filtered as TokenInfo[];
  } catch { return []; }
}

/** What the visitor came to do, as Solana's three tabs (components/solana/lp/PoolFinder.tsx). Open and Add are one form. */
type Task = 'open' | LiquidityMode;
const TASKS: readonly { id: Task; label: string; n: string }[] = [
  { id: 'open', label: 'Open a pool', n: 'A' },
  { id: 'add', label: 'Add liquidity', n: 'B' },
  { id: 'remove', label: 'Remove liquidity', n: 'C' },
];

/** Who keeps what of each trade, by what the pool's own kLast said (lib/evm/venueCut.ts). Not read: the least and the most it can be. */
const EARN = { on: '0.25%', off: '0.3%', unread: '0.25%+' } as const;
const VENUE = { on: '0.05%', off: '0% for now', unread: 'up to 0.05%' } as const;

/** "12.5%", "<0.01%": the wallet's part of the pool, cut down, never up. */
function toShare(lp: bigint, supply: bigint): string {
  if (supply <= 0n) return '0%';
  const hundredths = Number((lp * 10_000n) / supply);
  return hundredths === 0 ? '<0.01%' : `${hundredths / 100}%`;
}

/**
 * Open a pool, add to one, take out of one, on the venue's EVM networks: the same tank, needle and hold as Solana's
 * forms (components/pour, components/HoldButton.tsx). The tank only fills the two boxes; every transaction is the
 * hook's (hooks/useAddLiquidity.ts), as it was when the amounts were typed.
 *
 * `chainId`: the page's chain (useLiquidityChainId); without it, wagmi's chain as before.
 * The page keys this on the chain and on each pick, so a network change starts a fresh pair
 * and reloads that chain's pasted tokens, and `pick` (a pool from the page's list) opens it
 * on that pair and mode. `onSheet`: the page draws the card round it. `onDone`: an add or a
 * removal landed, so what the page read of the wallet is old.
 */
export function LiquidityTab({
  chainId: chainIdProp,
  pick,
  onSheet = false,
  onDone,
}: { chainId?: number; pick?: LiquidityPick | null; onSheet?: boolean; onDone?: () => void } = {}) {
  const { address, isConnected } = useAccount();
  const walletChainId = useChainId();
  const chainId = chainIdProp ?? walletChainId;
  const venue = useMemo(() => liquidityVenueOn(chainId), [chainId]);
  /**
   * Each chain's own list, the one its swap offers (lib/tokenList.ts defaultTokensFor):
   * Ethereum's curated list on Ethereum; ETH, WETH and USDC on Base; ETH and WETH on
   * Robinhood Chain. Never Ethereum's list off Ethereum: those are mainnet ERC20
   * addresses, the same symbol sits at a different address on Base, and this repo has
   * seven addresses that are a different live contract on another chain. A pasted
   * address still works on every chain.
   */
  const curatedTokens = useMemo(() => defaultTokensFor(chainId), [chainId]);

  const ethToken = DEFAULT_TOKENS.find((t) => t.symbol === 'ETH')!;

  // A pick made on another chain is ignored: its addresses mean another contract here.
  const picked = pick && pick.chainId === chainId ? pick : null;
  const [task, setTask] = useState<Task>(picked?.mode ?? 'add');
  const removing = task === 'remove';
  const [tokenA, setTokenA] = useState<TokenInfo>(picked?.a ?? ethToken);
  // Token B opens on the chain's headline token, the one the swap opens on (USDC on Base,
  // USDG on Robinhood Chain). Never Ethereum's TOWELI off Ethereum: that address holds no
  // token there, and the form opened on a balance it could not read. Null on a chain with
  // nothing listed but ETH and WETH: the visitor picks or pastes one.
  const [tokenB, setTokenB] = useState<TokenInfo | null>(() => picked?.b ?? headlineTokenFor(chainId));
  const symA = tokenA.symbol;
  const symB = tokenB?.symbol ?? 'the other coin';
  const decimalsB = tokenB?.decimals ?? 18;
  const [showPicker, setShowPicker] = useState<PourSide | null>(null);
  const [customTokens, setCustomTokens] = useState<TokenInfo[]>(() => loadCustomTokens(chainId));

  const [boxes, setBoxes] = useState({ a: '', b: '' });
  const [driving, setDriving] = useState<PourSide>('a');
  /** The box the form filled to follow the other one: it keeps following until a person types in it. */
  const [auto, setAuto] = useState<PourSide | null>(null);
  const [removeBps, setRemoveBps] = useState<{ bps: bigint | null; bad: boolean }>({ bps: null, bad: false });
  const [slippageBps, setSlippageBps] = useState<number>(50);

  const liq = useAddLiquidity(tokenA, tokenB, chainId);
  const { data: walletClient } = useWalletClient();

  // The #1 source of "my LP disappeared" confusion: the LP receipt is a plain ERC-20
  // (symbol "TGLP") at the pair address, and wallets hide tokens they don't recognize.
  // This one-tap import (EIP-747 watchAsset) makes the position visible in-wallet.
  const addLpToWallet = async () => {
    if (!liq.pairAddress) return;
    if (!walletClient) {
      toast.error('Connect a wallet that supports adding tokens');
      return;
    }
    try {
      await walletClient.watchAsset({
        type: 'ERC20',
        options: { address: liq.pairAddress as `0x${string}`, symbol: 'TGLP', decimals: 18 },
      });
    } catch {
      // User declined the wallet prompt, or the wallet doesn't support watchAsset — no-op.
    }
  };

  // ── what the wallet has ──
  // Native ETH is read on its own (useAddLiquidity reads the WETH balance for a native side,
  // which is wrong — user might hold ETH but no WETH). Every figure is null until it was READ:
  // a balance that did not answer is never 0, which would be a claim about a wallet nobody read.
  const { data: nativeBalanceA, isError: nativeBalanceAError } = useBalance({
    address, chainId: venue?.chainId ?? 0, query: { enabled: !!address && !!venue && tokenA.isNative },
  });
  const { data: nativeBalanceB, isError: nativeBalanceBError } = useBalance({
    address, chainId: venue?.chainId ?? 0, query: { enabled: !!address && !!venue && !!tokenB?.isNative },
  });
  const balanceA = tokenA.isNative ? (nativeBalanceA?.value ?? null) : liq.tokenABalanceReadOk ? liq.tokenABalance : null;
  const balanceB = !tokenB ? null : tokenB.isNative ? (nativeBalanceB?.value ?? null) : liq.tokenBBalanceReadOk ? liq.tokenBBalance : null;
  const balanceAUnread = tokenA.isNative ? nativeBalanceAError : liq.tokenABalanceUnread;
  const balanceBUnread = !tokenB ? false : tokenB.isNative ? nativeBalanceBError : liq.tokenBBalanceUnread;

  // Opening a pool costs ETH on top of the deposit (owner ruling 2026-10-25). On an ETH pair
  // it rides on the ETH side; on a token/token pair the wallet still pays it in ETH, so that
  // balance is read here too. 0 whenever this add does not open a pool.
  const openingFee = liq.openingFeeWei ?? 0n;
  const feeNeedsOwnBalance = liq.opensPoolWithFee && !tokenA.isNative && !tokenB?.isNative;
  const { data: nativeBalanceFee } = useBalance({
    address, chainId: venue?.chainId ?? 0, query: { enabled: !!address && !!venue && feeNeedsOwnBalance },
  });
  // The fee is read from the factory; an add that opens a pool waits for it.
  const openingFeePending = liq.opensPoolWithFee && liq.openingFeeWei === undefined;
  /** The most a side can put in: ETH keeps the network fee and the opening fee back. */
  const spendable = (balance: bigint | null, native: boolean | undefined) => {
    if (balance === null || !native) return balance;
    const held = gasKept(chainId, liq.knownNewPool) + openingFee;
    return balance > held ? balance - held : 0n;
  };
  const availableA = spendable(balanceA, tokenA.isNative);
  const availableB = spendable(balanceB, tokenB?.isNative);

  // ── the price ──
  // A NEW pool opens at whatever price its two amounts set. Offer the market's: the
  // Uniswap V2 pool for the same pair on this chain (hooks/useUniswapV2MarketPrice.ts).
  // Only once the pool is KNOWN to be new: on a pool with reserves the amounts already
  // follow the pool's own price, and while that read is out nothing is known yet.
  const market = useUniswapV2MarketPrice(tokenA, tokenB, chainId, !removing && liq.knownNewPool);
  const marketChain = chainId === CHAIN_ID ? 'Ethereum' : (venue?.name ?? '');
  const hasReserves = liq.reserveA > 0n && liq.reserveB > 0n;
  const ratio = hasReserves
    ? { a: liq.reserveA, b: liq.reserveB }
    : market.price.kind === 'ok'
      ? { a: market.price.reserveA, b: market.price.reserveB }
      : null;
  // Cut to ten figures, down: 18 decimals of a matched amount are not read by anyone, and the router takes the other side to match.
  const match = (side: PourSide, amount: bigint): bigint | null => {
    if (!ratio) return null;
    return tidyDown(side === 'a' ? matchAtMarket(amount, ratio.a, ratio.b) : matchAtMarket(amount, ratio.b, ratio.a), 10);
  };
  const unitsA = toUnits(boxes.a, tokenA.decimals);
  const unitsB = tokenB ? toUnits(boxes.b, decimalsB) : null;
  const unitsOf = (side: PourSide) => (side === 'a' ? unitsA : unitsB);
  const decimalsOf = (side: PourSide) => (side === 'a' ? tokenA.decimals : decimalsB);

  /**
   * One box takes an amount. A pool with money in it sets the other box at its own ratio, always; a new pool's
   * other box follows the market price until it holds an amount a person typed.
   */
  const fill = (side: PourSide, text: string, follow = hasReserves || auto === otherSide(side) || boxes[otherSide(side)].trim() === '') => {
    const to = otherSide(side);
    const amount = toUnits(text, decimalsOf(side));
    const matched = follow && ratio ? (amount === null ? 0n : match(side, amount)) : null;
    setDriving(side);
    setAuto(matched !== null ? to : null);
    setBoxes((was) => ({ ...was, [side]: text, ...(matched !== null ? { [to]: boxText(matched, decimalsOf(to)) } : {}) }));
  };
  // The side typed last drives, as on Solana's Open a pool: Match fills the OTHER box.
  const matchFrom: PourSide | null = unitsOf(driving) !== null ? driving : unitsOf(otherSide(driving)) !== null ? otherSide(driving) : null;
  const marketGapBps =
    market.price.kind === 'ok' && unitsA !== null && unitsB !== null
      ? gapFromMarketBps(unitsA, unitsB, market.price.reserveA, market.price.reserveB)
      : null;
  const priceOf = (a: bigint, b: bigint) => Number(formatUnits(b, decimalsB)) / Number(formatUnits(a, tokenA.decimals));
  const marketPrice = market.price.kind === 'ok' ? priceOf(market.price.reserveA, market.price.reserveB) : 0;

  // Reset amounts when token pair changes
  useEffect(() => {
    setBoxes({ a: '', b: '' });
    setAuto(null);
    setRemoveBps({ bps: null, bad: false });
  }, [tokenA.address, tokenB?.address]);

  // ── taking out ──
  // Worked out from the EXACT on-chain LP bigint, not a lossy float of the formatted balance: "All" burns exactly
  // liq.lpBalance, and tiny balances never round-trip through exponential strings that parseUnits rejects.
  const lpOut = removeBps.bps === null ? 0n : (liq.lpBalance * removeBps.bps) / 10_000n;
  const lpOutText = lpOut > 0n ? formatUnits(lpOut, 18) : '';
  const ofPool = (lp: bigint, reserve: bigint) => (liq.lpTotalSupply > 0n ? (lp * reserve) / liq.lpTotalSupply : 0n);
  const coins = (raw: bigint, side: PourSide) => plainNumber(Number(formatUnits(raw, decimalsOf(side))));
  const hasLP = liq.lpBalance > 0n;

  // ── the send ──
  const busy = liq.isPending || liq.isConfirming;
  const [act, setAct] = useState<'approve' | 'add' | 'remove' | null>(null);
  const holding = busy && (act === 'add' || act === 'remove');
  const [rising, setRising] = useState(false);
  /** The tank as it stood when the send began: its boxes are emptied once it lands. */
  const [kept, setKept] = useState<{ a: number; b: number } | null>(null);
  /** A transaction that reached the router and landed (never an approval: see useAddLiquidity's isLiquidityReceipt). */
  const doneHash = liq.isSuccess && liq.hash && liq.isLiquidityReceipt ? liq.hash : null;
  const [landed, setLanded] = useState<{ hash: string; removed: boolean } | null>(null);
  /** The landing already shown: the hook holds its hash for a few seconds after "Add more" puts this one away. */
  const [seenHash, setSeenHash] = useState<string | null>(null);
  if (doneHash && seenHash !== doneHash) {
    // The amounts go with it: a form still holding them is one hold away from the same add again.
    setSeenHash(doneHash);
    setLanded({ hash: doneHash, removed: act === 'remove' });
    setBoxes({ a: '', b: '' });
    setAuto(null);
    setRemoveBps({ bps: null, bad: false });
  }
  const tellPage = useRef(onDone);
  useEffect(() => {
    tellPage.current = onDone;
  }, [onDone]);
  useEffect(() => {
    if (seenHash) tellPage.current?.();
  }, [seenHash]);
  const again = () => {
    setLanded(null);
    setKept(null);
    setAct(null);
  };
  const choose = (next: Task) => {
    if (busy) return;
    setTask(next);
    again();
    // "Open a pool" starts on no second coin; the other two go back to one if none was picked.
    if (next === 'open') {
      if (liq.pairExists) setTokenB(null);
    } else if (!tokenB) {
      const headline = headlineTokenFor(chainId);
      setTokenB(headline && headline.address.toLowerCase() !== tokenA.address.toLowerCase() ? headline : tokenA.isNative ? null : ethToken);
    }
  };

  const handleTokenPick = (tok: TokenInfo) => {
    again();
    if (showPicker === 'a') {
      if (tok.address.toLowerCase() === tokenB?.address.toLowerCase()) setTokenB(tokenA);
      setTokenA(tok);
    } else if (showPicker === 'b') {
      if (tokenB && tok.address.toLowerCase() === tokenA.address.toLowerCase()) setTokenA(tokenB);
      setTokenB(tok);
    }
    setShowPicker(null);
  };

  const handleAddCustom = (tok: TokenInfo) => {
    setCustomTokens((prev) => {
      if (prev.some((t) => t.address.toLowerCase() === tok.address.toLowerCase())) return prev;
      const next = [...prev, tok];
      try { localStorage.setItem(customTokensKeyFor(chainId), JSON.stringify(next)); } catch { /* ignore */ }
      return next;
    });
  };

  // ── why the last button is off, in its own words ──
  const feeWords = `${formatEther(openingFee)} ETH`;
  const over = (units: bigint, balance: bigint, native: boolean | undefined) => units + (native ? openingFee : 0n) > balance;
  const notEnough = (symbol: string, native: boolean | undefined) =>
    native && openingFee > 0n ? `Not enough ETH (+${formatEther(openingFee)} to open)` : `Not enough ${symbol}`;
  const addOff = (): string | null => {
    if (!tokenB) return null;
    if (liq.pairPending) return liq.pairUnread ? 'Pool not read: reload' : 'Finding the pool…';
    if (unitsA === null || unitsB === null) return 'Enter both amounts';
    if (liq.reservesUnread) return 'Pool not read: reload';
    if (balanceA === null) return balanceAUnread ? `${symA} balance not read: reload` : `Reading ${symA} balance…`;
    if (balanceB === null) return balanceBUnread ? `${symB} balance not read: reload` : `Reading ${symB} balance…`;
    if (feeNeedsOwnBalance && !nativeBalanceFee) return 'Reading ETH balance…';
    if (openingFeePending) return liq.openingFeeUnread ? 'Opening fee not read: reload' : 'Reading the opening fee…';
    if (over(unitsA, balanceA, tokenA.isNative)) return notEnough(symA, tokenA.isNative);
    if (over(unitsB, balanceB, tokenB.isNative)) return notEnough(symB, tokenB.isNative);
    if (feeNeedsOwnBalance && nativeBalanceFee && nativeBalanceFee.value < openingFee) return `Not enough ETH for the ${feeWords} opening fee`;
    return null;
  };
  const removeOff = (): string | null => {
    if (liq.pairPending) return liq.pairUnread ? 'Pool not read: reload' : 'Finding the pool…';
    if (!liq.pairExists) return 'No pool to take out of';
    // The least it may pay back comes from the pool's amounts: with those unread there would be no price protection.
    if (liq.reservesUnread) return 'Pool not read: reload';
    if (liq.lpUnread) return 'Your shares not read: reload';
    if (!hasLP) return 'You hold none of this pool';
    if (removeBps.bad) return '0.01 to 100 only';
    return lpOut === 0n ? 'Pick how much' : null;
  };
  const off = removing ? removeOff() : addOff();

  // ── approvals: each is a tap of its own before the hold ──
  // An allowance that did not answer reads 0, "not approved": at worst a second approval (useAddLiquidity's note).
  const steps: { symbol: string; amount: string; run: () => void }[] = [];
  if (off === null && removing && liq.lpAllowance < lpOut) {
    steps.push({ symbol: 'pool shares', amount: `${formatTokenAmount(lpOutText)} pool shares`, run: () => liq.approveLP(lpOutText) });
  }
  if (off === null && !removing && tokenB && unitsA !== null && unitsB !== null) {
    if (!tokenA.isNative && liq.tokenAAllowance < unitsA) steps.push({ symbol: symA, amount: `${boxes.a} ${symA}`, run: () => liq.approveTokenA(boxes.a) });
    if (!tokenB.isNative && liq.tokenBAllowance < unitsB) steps.push({ symbol: symB, amount: `${boxes.b} ${symB}`, run: () => liq.approveTokenB(boxes.b) });
  }
  const step = steps[0];
  const justApproved = liq.isSuccess && !!liq.hash && !liq.isLiquidityReceipt && act === 'approve';

  // ── the tank ──
  // No wallet yet: the taps still run, on amounts to play with. They only fill the boxes, as typing does; nothing can
  // be sent without a wallet, and a connected one is held to what it has.
  const toyA = isConnected || !tokenB ? null : 10n ** BigInt(tokenA.decimals);
  const toyB = toyA === null ? null : (match('a', toyA) ?? 1_000n * 10n ** BigInt(decimalsB));
  const toy = toyA !== null && toyB !== null && toyB > 0n ? { a: toyA, b: toyB } : null;
  const inA = toy ? toy.a : availableA;
  const inB = toy ? toy.b : availableB;
  const mostBoth = (() => {
    if (!ratio || inA === null || inB === null) return null;
    const bForA = match('a', inA)!;
    return bForA <= inB ? { a: inA, b: bForA } : { a: match('b', inB)!, b: inB };
  })();
  const pourState: PourState = {
    a: unitsA,
    b: unitsB,
    aDecimals: tokenA.decimals,
    bDecimals: decimalsB,
    availableA: inA,
    availableB: inB,
    price: ratio ? 1 / priceOf(ratio.a, ratio.b) : null,
    linked: ratio !== null && (hasReserves || auto !== null || (boxes.a.trim() === '' && boxes.b.trim() === '')),
    mostBoth,
    match,
  };
  const onPour = (side: PourSide, next: { a?: bigint; b?: bigint }) => {
    setDriving(side);
    setAuto(next.a !== undefined && next.b !== undefined ? otherSide(side) : null);
    setBoxes((was) => ({
      a: next.a === undefined ? was.a : boxText(next.a, tokenA.decimals),
      b: next.b === undefined ? was.b : boxText(next.b, decimalsB),
    }));
  };
  const gate: PourGate = landed ? 'open' : holding ? 'mixing' : rising ? 'rising' : 'shut';
  const needs = useRef<HTMLDivElement | null>(null);
  const lines = useRef<HTMLDivElement | null>(null);

  const opening = liq.isEmptyPool && liq.knownNewPool;
  const poolShare = unitsA !== null && !liq.pairPending && !liq.reservesUnread ? liq.getPoolShare(boxes.a) : 0;
  const shareText = opening ? '100%' : poolShare > 0 ? (poolShare < 0.01 ? '<0.01%' : `${poolShare.toFixed(2)}%`) : unitsA !== null && hasReserves ? '<0.01%' : '–';
  const getLink = (t: TokenInfo | null): ReactNode =>
    t && !t.isNative && swapTokensFor(chainId).some((x) => x.address.toLowerCase() === t.address.toLowerCase()) ? (
      <Link to={`/swap?c=${chainId}&buy=${t.address}`} className="inline-flex items-center min-h-[44px] underline underline-offset-4 font-bold">
        Get {t.symbol}
      </Link>
    ) : null;

  const coinChip = (side: PourSide) => {
    const t = side === 'a' ? tokenA : tokenB;
    return (
      <button
        type="button"
        className="coin-chip"
        style={{ '--hue': t ? pourHues(t.symbol, t.symbol).a : 44 } as CSSProperties}
        onClick={() => setShowPicker(side)}
        disabled={busy}
        aria-label={t ? `${t.symbol}: change this coin` : 'Pick the other coin'}
        data-testid={`liquidity-coin-${side}`}
      >
        {t && <CoinDisc symbol={t.symbol} logo={tokenArt(t, chainId) || null} />}
        <span>{t ? t.symbol : 'Pick a coin'}</span>
        <span aria-hidden="true" className="opacity-60">
          ▾
        </span>
      </button>
    );
  };

  const amountBox = (side: PourSide) => {
    const t = side === 'a' ? tokenA : tokenB;
    const text = boxes[side];
    const balance = side === 'a' ? balanceA : balanceB;
    const can = side === 'a' ? availableA : availableB;
    const symbol = t?.symbol ?? 'Coin';
    const allForGas = !!t?.isNative && balance !== null && balance > 0n && can === 0n;
    const bad = t !== null && text.trim() !== '' && toUnits(text, t.decimals) === null && Number(text) !== 0;
    return (
      <div className="min-w-0">
        <SheetField
          label={`${symbol} to put in`}
          hint={isConnected && t ? `You have ${balance === null ? '–' : coins(balance, side)}${allForGas ? ': the network fee needs it' : ''}` : undefined}
          error={bad ? `Digits only, up to ${t.decimals} decimals` : null}
        >
          {(a11y) => (
            <div className="flex flex-col">
              <input
                {...a11y}
                className={`${inputCls} flex-1 min-w-0 disabled:opacity-50`}
                style={inputStyle}
                value={text}
                onChange={(e) => fill(side, decimalCommaToPoint(e.target.value.trim(), text))}
                placeholder="0.0"
                inputMode="decimal"
                spellCheck={false}
                autoComplete="off"
                disabled={!t || busy}
              />
              {can !== null && can > 0n && (
                <button
                  type="button"
                  className="self-start min-h-[44px] -mb-3 pr-3 text-[12px] font-bold text-white/85 underline underline-offset-4 disabled:opacity-50"
                  aria-label={`Max ${symbol}`}
                  disabled={busy}
                  onClick={() => fill(side, boxText(can, decimalsOf(side)))}
                >
                  Max
                </button>
              )}
            </div>
          )}
        </SheetField>
        {balance === 0n && getLink(t)}
      </div>
    );
  };

  const slippage = (
    <Stat label="Price slip" value={`${slippageBps / 100}%`}>
      <p>If the price moves more than this before it lands, it is refused: nothing moves but the network fee.</p>
      <div className="flex gap-1.5">
        {SLIPPAGE_BPS.map((bps) => (
          <button
            key={bps}
            type="button"
            onClick={() => setSlippageBps(bps)}
            aria-pressed={slippageBps === bps}
            disabled={busy}
            className="flex-1 min-h-[44px] rounded-lg text-[12px] text-white font-semibold"
            style={{
              background: slippageBps === bps ? 'var(--color-stan)' : 'rgba(0,0,0,0.45)',
              border: `1px solid ${slippageBps === bps ? 'var(--color-stan)' : 'rgba(255,255,255,0.12)'}`,
            }}
          >
            {bps / 100}%
          </button>
        ))}
      </div>
    </Stat>
  );

  // The wallet's own part of this pool, in every task: "where did my LP go?" is the commonest question.
  const position = (
    <>
      {isConnected && liq.lpUnread && (
        <Tell tone="warn" short="Your shares were not read">
          <p>Any pool shares (TGLP) you hold are still in your wallet and can still be taken out. Reload to read them again.</p>
        </Tell>
      )}
      {isConnected && hasLP && (
        <Tell tone="good" testId="liquidity-position" short={`You hold ${toShare(liq.lpBalance, liq.lpTotalSupply)} of this pool`}>
          <p>
            Worth {coins(ofPool(liq.lpBalance, liq.reserveA), 'a')} {symA} and {coins(ofPool(liq.lpBalance, liq.reserveB), 'b')} {symB} now. It is{' '}
            {formatTokenAmount(liq.lpBalanceFormatted)} TGLP in your own wallet. Wallets hide coins they do not know.
          </p>
          <div className="flex flex-wrap gap-2">
            <button type="button" onClick={addLpToWallet} className="btn-secondary min-h-[44px] px-4 text-[13px]">
              Show TGLP in my wallet
            </button>
            {!removing && (
              <button type="button" onClick={() => choose('remove')} className="btn-secondary min-h-[44px] px-4 text-[13px]">
                Take it out
              </button>
            )}
          </div>
        </Tell>
      )}
    </>
  );

  /*
   * The one last button. `data-testid="liquidity-submit"` is on every form it takes with a wallet (off with its reason,
   * an approval, the hold) because they share one position and swap in and out by state: e2e/liquidity.spec.ts finds it
   * by that. Keep the attribute on every branch; a branch without it makes the spec skip that state.
   */
  const cta = 'w-full btn-primary min-h-[52px] text-[15px] font-extrabold rounded-xl disabled:opacity-40';
  const submit = !isConnected ? (
    // The form's own green button (as the swap's): RainbowKit still opens its list.
    <ConnectButton.Custom>
      {({ openConnectModal, mounted }) => (
        <button type="button" onClick={openConnectModal} disabled={!mounted} className={cta}>
          {CONNECT_ETHEREUM_WALLET}
        </button>
      )}
    </ConnectButton.Custom>
  ) : !tokenB ? (
    <button type="button" data-testid="liquidity-submit" onClick={() => setShowPicker('b')} className={cta}>
      Pick the other coin
    </button>
  ) : off !== null && !holding ? (
    <button type="button" data-testid="liquidity-submit" disabled className={cta}>
      {off}
    </button>
  ) : step && !holding ? (
    <div className="space-y-1">
      <button
        type="button"
        data-testid="liquidity-submit"
        className={cta}
        disabled={busy || justApproved}
        onClick={() => {
          setAct('approve');
          step.run();
        }}
      >
        {liq.isPending ? 'Confirm in wallet…' : liq.isConfirming ? 'Approving…' : justApproved ? 'Approved. One moment…' : `Approve ${step.symbol}`}
      </button>
      <p className="text-white/70 text-[12px]" data-testid="liquidity-step">
        {steps.length > 1 ? `${steps.length} approvals, then the hold.` : 'One approval, then the hold.'} Allows exactly {step.amount}; nothing moves yet.
      </p>
    </div>
  ) : (
    <HoldButton
      key={task}
      testId="liquidity-submit"
      label={removing ? 'Hold to take it out' : opening ? 'Hold to open the pool' : 'Hold to add liquidity'}
      busyLabel={holding ? (liq.isPending ? 'Confirm in wallet…' : removing ? 'Taking it out…' : opening ? 'Opening…' : 'Adding…') : null}
      className={cta}
      lines={lines}
      armedFor={[address, chainId, tokenA.address, tokenB?.address, removing ? lpOut : `${unitsA}:${unitsB}:${openingFee}`, slippageBps].join('|')}
      onPress={(what) => setRising(what === 'begin')}
      onHeld={() => {
        setKept(removing ? null : pourLevels(pourState));
        setAct(removing ? 'remove' : 'add');
        if (removing) liq.removeLiquidity(lpOutText, slippageBps);
        else liq.addLiquidity(boxes.a, boxes.b, slippageBps);
      }}
    />
  );

  const landedLine = landed && (
    <div className="space-y-2" data-testid="liquidity-landed">
      <p role="status" className="text-emerald-300 text-[15px] font-bold">
        {landed.removed ? 'Out, and in your wallet.' : 'You’re in.'}{' '}
        <span className="text-[13px] font-medium">
          Confirmed!{' '}
          <a href={getTxUrl(chainId, landed.hash)} target="_blank" rel="noopener noreferrer" className="underline underline-offset-2">
            View on Explorer
          </a>
        </span>
      </p>
      <button type="button" className="btn-secondary min-h-[44px] px-4 text-[13px]" onClick={again}>
        {landed.removed ? 'Take out more' : 'Add more'}
      </button>
    </div>
  );

  const offList = [tokenA, tokenB].filter(
    (t): t is TokenInfo => t !== null && !t.isNative && !curatedTokens.some((x) => x.address.toLowerCase() === t.address.toLowerCase()),
  );

  const removeForm = (
    <>
      {position}
      {!liq.pairExists && !liq.pairPending && liq.pairAddress === null && tokenB && <Tell tone="warn" short={`No ${symA} / ${symB} pool here`} />}
      {!landed && (
        <>
          {hasLP && (
            <DrainTank
              a={{ symbol: symA, logo: tokenArt(tokenA, chainId) || null }}
              b={{ symbol: tokenB?.symbol ?? '?', logo: tokenB ? tokenArt(tokenB, chainId) || null : null }}
              out={removeBps.bps === null ? 0 : Number(removeBps.bps) / 10_000}
              testId="liquidity-drain"
            />
          )}
          <PercentPicker valueBps={removeBps.bps} onChange={setRemoveBps} disabled={!hasLP || busy} />
          <div ref={lines} className="space-y-1" data-testid="liquidity-back">
            {lpOut > 0n && !liq.reservesUnread && (
              <>
                <SheetRow label={`${symA} back`} value={`about ${coins(ofPool(lpOut, liq.reserveA), 'a')}`} />
                <SheetRow label={`${symB} back`} value={`about ${coins(ofPool(lpOut, liq.reserveB), 'b')}`} />
              </>
            )}
          </div>
          <StatGrid>{slippage}</StatGrid>
        </>
      )}
    </>
  );

  const addForm = (
    <>
      <Pour
        tall
        state={pourState}
        a={{ symbol: symA, logo: tokenArt(tokenA, chainId) || null, amount: boxes.a === '' ? `No ${symA}` : `${boxes.a} ${symA}` }}
        b={{ symbol: tokenB?.symbol ?? '?', logo: tokenB ? tokenArt(tokenB, chainId) || null : null, amount: boxes.b === '' ? `No ${symB}` : `${boxes.b} ${symB}` }}
        gate={gate}
        kept={landed || busy ? ((landed || act === 'add' ? kept : null) ?? pourLevels(pourState)) : null}
        onAmounts={onPour}
        onBlocked={() => {
          // A tap with nothing behind it: the coin that is missing, or the boxes that say what the wallet has.
          if (!tokenB) setShowPicker('b');
          else bringIntoView(needs.current, { block: 'center' });
        }}
        testId="liquidity-pour"
      />
      {landed ? (
        position
      ) : (
        <>
          <div ref={needs} className="pour-boxes">
            {amountBox('a')}
            {amountBox('b')}
          </div>

          {(balanceAUnread || balanceBUnread) && (
            <Tell
              testId="liquidity-balance-unread"
              tone="warn"
              short={`${[balanceAUnread && symA, balanceBUnread && symB].filter(Boolean).join(' and ')} balance not read`}
            >
              <p>It could not be read just now. This does not mean you hold none. Reload before adding.</p>
            </Tell>
          )}
          {liq.reservesUnread && (
            <Tell tone="warn" short="This pool was not read">
              <p>Its price and your share are unknown until it is. It is not an empty pool. Reload before adding.</p>
            </Tell>
          )}

          {/* The market price a new pool can open at. Drawn only once the pool is known to
              be new (market.price is 'off' otherwise). */}
          {market.price.kind !== 'off' && (
            <PriceNeedle
              testId="liquidity-market"
              gap={marketGapBps === null ? null : marketGapBps / 10_000}
              band={WARN_BPS / 10_000}
              price={unitsA !== null && unitsB !== null ? `1 ${symA} = ${plainNumber(priceOf(unitsA, unitsB))} ${symB}` : 'Pour both coins to set the price'}
              onSnap={market.price.kind === 'ok' ? () => matchFrom && fill(matchFrom, boxes[matchFrom], true) : undefined}
              snapOff={matchFrom === null || busy}
              snapTestId="liquidity-match"
            >
              {market.price.kind === 'reading' && <Tell short="Reading the market price…" />}
              {market.price.kind === 'ok' && (
                <Tell short={`Market: 1 ${symA} = ${plainNumber(marketPrice)} ${symB}`}>
                  <p>
                    From the Uniswap V2 pool {shortenAddress(market.price.pair)} on {marketChain}, which holds{' '}
                    {formatTokenAmount(formatUnits(market.price.reserveA, tokenA.decimals))} {symA} and {formatTokenAmount(formatUnits(market.price.reserveB, decimalsB))}{' '}
                    {symB}. A small pool&apos;s price can be far off: check it before you open.
                  </p>
                </Tell>
              )}
              {market.price.kind === 'none' && (
                <Tell tone="warn" short="No market price: you set the first price">
                  <p>
                    There is no Uniswap V2 pool for {symA}/{symB} on {marketChain} to compare with. Your two amounts set the price.
                  </p>
                </Tell>
              )}
              {market.price.kind === 'unread' && (
                <Tell tone="warn" short="Market price not read: yours is not checked">
                  <p>Uniswap V2 on {marketChain} did not answer.</p>
                  <button type="button" className="min-h-[44px] font-bold underline underline-offset-4" onClick={market.readAgain}>
                    Read the market price again
                  </button>
                </Tell>
              )}
              {marketGapBps !== null && (
                <Tell
                  testId="liquidity-market-gap"
                  tone={Math.abs(marketGapBps) >= WARN_BPS ? 'warn' : 'good'}
                  short={
                    Math.abs(marketGapBps) < MATCHES_BPS
                      ? 'Your price matches the market'
                      : `Your price is ${(Math.abs(marketGapBps) / 100).toFixed(1)}% ${marketGapBps > 0 ? 'above' : 'below'} the market`
                  }
                >
                  {Math.abs(marketGapBps) >= WARN_BPS && <p>Traders will trade your pool back to the market price, and you lose the difference.</p>}
                </Tell>
              )}
            </PriceNeedle>
          )}
          {hasReserves && (
            <p className="text-white text-[14px] font-bold tabular-nums text-center pt-2" data-testid="liquidity-pool-price">
              1 {symA} = {plainNumber(priceOf(liq.reserveA, liq.reserveB))} {symB}
            </p>
          )}

          {/* The numbers, each with its own words one press away. How a provider earns and what the venue keeps stay in view. */}
          {tokenB && <StatGrid>
            {liq.opensPoolWithFee && (
              <Stat
                testId="liquidity-opening-fee"
                label="To open"
                value={liq.openingFeeWei !== undefined ? `${formatEther(liq.openingFeeWei)} ETH` : liq.openingFeeUnread ? 'not read' : 'reading…'}
                unit={liq.openingFeeWei !== undefined ? 'to the venue' : undefined}
              >
                <p>
                  Paid once to the venue&apos;s treasury by whoever opens the pool, on top of the deposit and not part of it. It does not come back when you take your money
                  out. Adding to a pool that is already open costs nothing extra.
                </p>
              </Stat>
            )}
            <Stat label="Your share" value={shareText} unit="of the pool">
              <p>Your part after this add. It falls as others add, and you earn that part of every trade&apos;s fee.</p>
            </Stat>
            <Stat label="Providers earn" value={EARN[liq.venueCut]} unit="of each trade">
              <p>
                The pool takes 0.3% of each trade.{' '}
                {liq.venueCut === 'off'
                  ? 'The venue has not switched its part on here yet, so providers keep all of it for now. Once it does, they keep 0.25%.'
                  : 'Providers split 0.25% by their share, and all 0.3% until the venue switches its part on.'}{' '}
                It stays in the pool and comes out with your money.
              </p>
            </Stat>
            <Stat label="Venue keeps" value={VENUE[liq.venueCut]} unit="of each trade">
              <p>One sixth of the pool&apos;s fee, once the venue has switched this pool on. It also earns its own fee on swaps made through this site.</p>
            </Stat>
            {hasReserves && slippage}
          </StatGrid>}

          {liq.pairExists && liq.venueCut === 'off' && (
            <Tell tone="warn" short="New pool: this site sends it no swaps yet">
              <p>The venue switches each new pool on itself. Until then trades reach it only from elsewhere, so it may earn little.</p>
            </Tell>
          )}
          {/* AUDIT LP-UX: the impermanent-loss disclosure, in view on every add. */}
          <div role="note">
            <Tell tone="warn" short="If the price moves, you can end with less than holding both">
              <p>
                The pool sells the coin that rises for the one that falls. Price doubled or halved: about 5.7% less than holding. Four times or a quarter: 20% less. Fees
                may make up for it, or not. Only add what you can afford to lose.
              </p>
            </Tell>
          </div>
          {position}

          <div ref={lines} className="space-y-1" data-testid="liquidity-lines">
            {unitsA !== null && unitsB !== null && tokenB && (
              <>
                <SheetRow label={`${symA} in`} value={boxes.a} />
                <SheetRow label={`${symB} in`} value={boxes.b} />
                {openingFee > 0n && <SheetRow label="To open, on top" value={feeWords} />}
              </>
            )}
          </div>
        </>
      )}
    </>
  );

  const form = (
    <div className="space-y-3">
      <div data-testid="lp-tasks">
        <div className="flex gap-2" role="group" aria-label="What do you want to do?">
          {TASKS.map((t) => (
            <button
              key={t.id}
              type="button"
              data-n={t.n}
              className={`${task === t.id ? 'btn-primary' : 'btn-secondary'} flex-1 min-w-0 min-h-[48px] px-2 text-[13px] leading-tight`}
              aria-pressed={task === t.id}
              onClick={() => choose(t.id)}
            >
              {t.label}
            </button>
          ))}
        </div>
      </div>

      {/* F201: the form runs only where our venue is deployed, so on any other chain its reads are empty by design.
          Said, rather than letting "no pool" read as the pair's truth. */}
      {isConnected && !liq.onRightChain && (
        <div role="alert">
          <Tell tone="warn" short="Wrong network">
            <p>Switch to {VENUE_CHAIN_NAMES} to see pools and add or remove.</p>
          </Tell>
        </div>
      )}

      <div className="coin-chips" role="group" aria-label="The two coins">
        {coinChip('a')}
        {coinChip('b')}
      </div>
      {/* A coin off our list: its ticker is its own claim, so its whole address is said with it. */}
      {offList.map((t) => (
        <p key={t.address} className="text-white/70 text-[11px] [overflow-wrap:anywhere]">
          {t.symbol} <span className="font-mono">{t.address}</span>
        </p>
      ))}

      {removing ? removeForm : addForm}
      {landedLine || submit}
    </div>
  );

  return (
    <div className="relative" data-testid="liquidity-form" data-task={task}>
      {onSheet ? (
        form
      ) : (
        <>
          <div className="absolute inset-0 rounded-2xl overflow-hidden pointer-events-none" aria-hidden="true">
            <ArtImg pageId="liquidity-tab" idx={0} alt="" className="w-full h-full object-cover opacity-100" loading="lazy" />
          </div>
          <div className="relative p-5">{form}</div>
        </>
      )}

      {/* On the body: the sheet's card is its own stacking context, which would hold the picker under the tab strip. */}
      {showPicker &&
        createPortal(
          <TokenSelectModal
            open={true}
            onClose={() => setShowPicker(null)}
            onSelect={handleTokenPick}
            disabledAddress={showPicker === 'a' ? tokenB?.address : tokenA.address}
            customTokens={customTokens}
            tokens={curatedTokens}
            chainId={chainId}
            onAddCustomToken={handleAddCustom}
          />,
          document.body,
        )}
    </div>
  );
}
