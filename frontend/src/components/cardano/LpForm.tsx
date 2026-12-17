import { useCallback, useEffect, useId, useMemo, useRef, useState, type CSSProperties } from 'react';
import type { Csl } from '../../lib/cardano/csl';
import type { Read } from '../../lib/cardano/chain';
import { ADA, lpAsset, type CardanoAsset, type PoolState } from '../../lib/cardano/minswapV2';
import { decimalCommaToPoint } from '../../lib/formatting';
import { formatAda, formatAmount, LOVELACE_DECIMALS, parseAmount } from '../../lib/cardano/format';
import type { CardanoWalletState } from '../../lib/cardano/walletStore';
import type { OwnPools } from '../../lib/cardano/ownPools/deployment';
import { balancedB, MIN_POOL_ADA, quoteDeposit, quoteOpen, quoteWithdraw, type DepositQuote, type WithdrawQuote } from '../../lib/cardano/ownPools/lpMath';
import { prepareDeposit, prepareOpen, prepareWithdraw, signAndSendLp, type LpPrepared } from '../../lib/cardano/ownPools/lpFlow';
import type { LpOrderNote } from '../../lib/cardano/ownPools/lpWatch';
import { MAX_OPEN_NETWORK_FEE } from '../../lib/cardano/ownPools/openPoolTx';
import type { PoolListRead } from '../../lib/cardano/ownPools/poolList';
import type { PositionView } from '../../lib/cardano/ownPools/positions';
import { adaForCoin, adaKeptBack, boxText, depositPour, openPour, type WalletTotals } from '../../lib/cardano/ownPools/pour';
import { pourHues, pourLevels, type PourSide } from '../../lib/pour/pourMath';
import { bringIntoView } from '../../lib/bringIntoView';
import { CTA } from '../hyperevm/styles';
import { ADA_ART, coinArt } from '../../lib/coinArt';
import { CoinDisc } from '../pour/CoinDisc';
import { Pour } from '../pour/Pour';
import { PriceNeedle } from '../pour/PriceNeedle';
import type { PourGate } from '../pour/PourTank';
import { inputCls, inputStyle, TOGGLE_CLS } from '../solana/curve/uiFormat';
import { SheetField, SheetRow } from '../ui/SheetCard';
import { Tell } from '../ui/Tell';
import { CoinField } from './CoinField';
import { MoneyStats } from './MoneyStats';
import { LpId, PoolRates, Stopped } from './parts';
import { ReviewCard, type Review } from './Reviews';
import { adaPrice, coinText, grouped, lpText, pct } from './lpText';
import { useCoin } from './useCoin';
import { usePool } from './useOwnPools';

export type LpTask = 'add' | 'remove' | 'open';

type Flow =
  | { kind: 'form' }
  | { kind: 'preparing' }
  | { kind: 'review'; review: Review }
  | { kind: 'signing'; review: Review }
  | { kind: 'moved' }
  | { kind: 'stopped'; message: string; problems?: string[] }
  | { kind: 'done'; message: string; tone: 'ok' | 'warn' };

type QuoteRead<T> = { kind: 'idle' } | { kind: 'loading' } | { kind: 'no-pool' } | { kind: 'unread'; reason: string } | { kind: 'refused'; reason: string } | { kind: 'quote'; pool: PoolState; quote: T };

const SLIPPAGES = [50, 100, 300] as const;
const PARTS = [25n, 50n, 75n, 100n] as const;
/** The pools offered as chips; the rest are one press away in All pools. */
const CHIPS = 6;
/** With no wallet: 100 ADA to play with. It only fills the boxes; nothing can be signed without a wallet. */
const TOY_ADA = 100_000_000n;

const pressed = (on: boolean) => ({ background: on ? 'var(--color-stan)' : 'rgba(0,0,0,0.45)', border: `1px solid ${on ? 'var(--color-stan)' : 'rgba(255,255,255,0.12)'}` });

/**
 * Add, remove or open, on the venue's own Cardano pools. The boxes are typed in or poured (components/pour); what is
 * quoted, built, checked and signed is as it was when they were only typed: "Review" reads the pool afresh, builds the
 * transaction and reads it back out of its bytes (lib/cardano/ownPools/lpFlow.ts), and the hold in that review is the
 * one press that opens the wallet.
 */
export function LpForm({ task, csl, cslError, dep, wallet, coinInput, onCoinInput, epoch, readAgain, held, list, totals, onSent, onConnect, onBusy }: {
  task: LpTask;
  csl: Csl | null;
  cslError: string | null;
  dep: OwnPools | null;
  wallet: CardanoWalletState;
  /** The coin's id, kept by the page so it stays from one task to the next. */
  coinInput: string;
  onCoinInput: (text: string) => void;
  /** Moves when every chain read should run again. */
  epoch: string;
  readAgain: () => void;
  /** The wallet's positions: what can be taken out. */
  held: readonly PositionView[];
  list: Read<PoolListRead> | null;
  /** What the wallet holds, for the tank and Max. Null: not read. */
  totals: WalletTotals | null;
  onSent: (note: LpOrderNote) => void;
  onConnect: () => void;
  onBusy: (busy: boolean) => void;
}) {
  const group = useId();
  const coin = useCoin(coinInput);
  const [adaInput, setAdaInput] = useState('');
  const [tokenInput, setTokenInput] = useState('');
  const [lpInput, setLpInput] = useState('');
  const [slippageBps, setSlippageBps] = useState<number>(100);
  const [flow, setFlow] = useState<Flow>({ kind: 'form' });
  const [rising, setRising] = useState(false);
  const boxes = useRef<HTMLDivElement | null>(null);
  const coinBox = useRef<HTMLInputElement | null>(null);

  const traderHex = wallet.status === 'connected' ? wallet.address.hex : null;
  const locked = flow.kind === 'preparing' || flow.kind === 'signing';
  useEffect(() => {
    onBusy(locked);
    return () => onBusy(false);
  }, [locked, onBusy]);
  const toForm = () => setFlow({ kind: 'form' });
  const token = coin.known ? coin.token : null;
  const ticker = coin.label.ticker ?? 'Coin';

  // The pool for the form's coin (add, remove; open checks it is NOT there).
  const pool = usePool(csl, dep, token, token && coin.key ? `${coin.key}|${epoch}` : null);
  const poolUnread = pool !== null && pool !== 'loading' && pool.status !== 'ok' ? pool.reason : null;
  const poolState = pool !== null && pool !== 'loading' && pool.status === 'ok' ? pool.data : null;

  const typedCoin = coin.known ? parseAmount(tokenInput, coin.label.decimals) : null;
  // Add: one box is typed or poured, and the other follows at the pool's own ratio, so the deposit swaps almost
  // nothing. The ADA is what the quote and the order are made from, whichever box was typed.
  const fromCoin = task === 'add' && tokenInput.trim() !== '';
  const adaAmount = !coin.known ? null : fromCoin ? (poolState && typedCoin !== null ? adaForCoin(poolState, typedCoin) : null) : parseAmount(adaInput, LOVELACE_DECIMALS);
  const addTokenAmount = poolState && adaAmount !== null && adaAmount > 0n ? balancedB(poolState, adaAmount) : null;
  const openTokenAmount = typedCoin;
  const lpAmount = parseAmount(lpInput, 0);

  const addQuote: QuoteRead<DepositQuote> = useMemo(() => {
    if (!dep || !token || adaAmount === null || adaAmount <= 0n) return { kind: 'idle' };
    if (pool === 'loading' || pool === null) return { kind: 'loading' };
    if (pool.status !== 'ok') return { kind: 'unread', reason: pool.reason };
    if (!pool.data) return { kind: 'no-pool' };
    const q = quoteDeposit(pool.data, adaAmount, addTokenAmount ?? 0n, slippageBps);
    return 'refused' in q ? { kind: 'refused', reason: q.refused } : { kind: 'quote', pool: pool.data, quote: q };
  }, [dep, token, adaAmount, addTokenAmount, pool, slippageBps]);

  const removeQuote: QuoteRead<WithdrawQuote> = useMemo(() => {
    if (!dep || !token || lpAmount === null || lpAmount <= 0n) return { kind: 'idle' };
    if (pool === 'loading' || pool === null) return { kind: 'loading' };
    if (pool.status !== 'ok') return { kind: 'unread', reason: pool.reason };
    if (!pool.data) return { kind: 'no-pool' };
    const q = quoteWithdraw(pool.data, lpAmount, slippageBps);
    return 'refused' in q ? { kind: 'refused', reason: q.refused } : { kind: 'quote', pool: pool.data, quote: q };
  }, [dep, token, lpAmount, pool, slippageBps]);

  const openQuote = useMemo(() => (adaAmount !== null && openTokenAmount !== null ? quoteOpen(adaAmount, openTokenAmount) : null), [adaAmount, openTokenAmount]);

  // The whole form and the wallet as one key: a review built for any other key is dropped.
  const formKey = [task, coin.key, adaInput, tokenInput, lpInput, slippageBps, traderHex].join('|');
  const formKeyRef = useRef(formKey);
  useEffect(() => {
    formKeyRef.current = formKey;
  }, [formKey]);

  const onReview = useCallback(async () => {
    if (!csl || !dep || wallet.status !== 'connected' || !token) return;
    const pressedFor = formKeyRef.current;
    setFlow({ kind: 'preparing' });
    let p: LpPrepared;
    if (task === 'add' && addQuote.kind === 'quote') p = await prepareDeposit(csl, dep, wallet.api, wallet.address, token, addQuote.quote.amountA, addQuote.quote.amountB, slippageBps, addQuote.quote);
    else if (task === 'remove' && removeQuote.kind === 'quote') p = await prepareWithdraw(csl, dep, wallet.api, wallet.address, token, removeQuote.quote.lp, slippageBps, removeQuote.quote);
    else if (task === 'open' && adaAmount !== null && openTokenAmount !== null) p = await prepareOpen(csl, dep, wallet.api, wallet.address, token, adaAmount, openTokenAmount);
    else return toForm();
    if (formKeyRef.current !== pressedFor) return toForm();
    if (p.kind === 'review') setFlow({ kind: 'review', review: { prepared: p, label: coin.label, coin: token, lp: p.action === 'open' ? lpAsset(ADA, token, dep) : p.plan.pool.lp } });
    else {
      // The figures on screen are what the press was measured against: read the pool again.
      readAgain();
      setFlow(p.kind === 'moved' ? { kind: 'moved' } : { kind: 'stopped', message: p.message, problems: p.problems });
    }
  }, [csl, dep, wallet, token, task, addQuote, removeQuote, adaAmount, openTokenAmount, slippageBps, coin.label, readAgain]);

  const onSign = useCallback(async () => {
    if (!csl || !dep || wallet.status !== 'connected' || flow.kind !== 'review') return;
    const { review } = flow;
    const { prepared, label } = review;
    setFlow({ kind: 'signing', review });
    const r = await signAndSendLp(csl, dep, wallet.api, prepared, label);
    const notKept = ' This browser will not keep a note of it, so after a reload it is not followed here: find it on Cardanoscan.';
    if (r.kind === 'sent' || r.kind === 'unsure') onSent(r.note);
    if (r.kind === 'sent') setFlow({ kind: 'done', tone: 'ok', message: `${prepared.action === 'open' ? 'Sent. The pool opens once it lands' : 'Order sent. The venue’s batcher fills it a few blocks after it lands'}; it is followed below.${r.kept ? '' : notKept}` });
    // It may have gone through: the boxes are emptied, so the same order is never one press away.
    if (r.kind === 'unsure') {
      setAdaInput('');
      setTokenInput('');
      setLpInput('');
    }
    if (r.kind === 'sent') return;
    if (r.kind === 'unsure') setFlow({ kind: 'done', tone: 'warn', message: `${r.message}${r.kept ? '' : notKept}` });
    else if (r.kind === 'declined') setFlow({ kind: 'done', tone: 'warn', message: 'You declined in the wallet. Nothing was sent.' });
    else setFlow({ kind: 'done', tone: 'warn', message: r.message });
  }, [csl, dep, wallet, flow, onSent]);

  const empty = () => {
    setAdaInput('');
    setTokenInput('');
    setLpInput('');
    toForm();
  };
  const pickCoin = (c: CardanoAsset) => {
    onCoinInput(c.policyId + c.assetName);
    empty();
  };
  const typeAda = (v: string) => {
    setAdaInput(v);
    if (task === 'add') setTokenInput('');
    toForm();
  };
  const typeCoin = (v: string) => {
    setTokenInput(v);
    if (task === 'add') setAdaInput('');
    toForm();
  };

  // ── the tank ──
  const connected = wallet.status === 'connected';
  const decimals = coin.label.decimals;
  const kept = dep && task !== 'remove' ? adaKeptBack(dep, task) : 0n;
  const haveAda = connected ? (totals?.ada ?? null) : null;
  const haveCoin = connected && totals && coin.key ? (totals.tokens.get(coin.key) ?? 0n) : null;
  const toyCoin = poolState ? balancedB(poolState, TOY_ADA) : 100n * 10n ** BigInt(decimals);
  // Until the coin is known there is nothing to pour: its tap brings the coin's box into view.
  const canAda = !coin.known ? null : !connected ? TOY_ADA : haveAda === null ? null : haveAda > kept ? haveAda - kept : 0n;
  const canCoin = !coin.known ? null : connected ? haveCoin : toyCoin;
  const pour =
    task === 'open'
      ? openPour({ ada: adaAmount, coin: openTokenAmount, coinDecimals: decimals, availableAda: canAda, availableCoin: canCoin })
      : depositPour({ pool: poolState, ada: adaAmount, coin: fromCoin ? typedCoin : addTokenAmount, coinDecimals: decimals, availableAda: canAda, availableCoin: canCoin });
  const onPour = (from: PourSide, next: { a?: bigint; b?: bigint }) => {
    // The side that was poured is the one typed: on Add the other follows it, as a typed amount's pair does.
    if (from === 'a' && next.a !== undefined) typeAda(boxText(next.a, LOVELACE_DECIMALS));
    if (from === 'b' && next.b !== undefined) typeCoin(boxText(next.b, decimals));
  };
  const onBlocked = () => {
    bringIntoView(coin.known ? boxes.current : coinBox.current, { block: 'center' });
    if (!coin.known) coinBox.current?.focus({ preventScroll: true });
  };
  const sent = flow.kind === 'done' && flow.tone === 'ok';
  const reviewing = flow.kind === 'review' || flow.kind === 'signing' ? flow.review : null;
  const gate: PourGate = sent ? 'open' : flow.kind === 'signing' ? 'mixing' : flow.kind === 'review' && rising ? 'rising' : 'shut';
  const adaText = fromCoin ? boxText(adaAmount ?? 0n, LOVELACE_DECIMALS) : adaInput;
  const tokenText = task === 'add' && !fromCoin ? boxText(addTokenAmount ?? 0n, decimals) : tokenInput;

  const amountBox = (side: PourSide) => {
    const ada = side === 'a';
    const symbol = ada ? 'ADA' : ticker;
    const units = ada ? LOVELACE_DECIMALS : decimals;
    const have = ada ? haveAda : haveCoin;
    const can = ada ? canAda : canCoin;
    const amount = ada ? adaAmount : task === 'add' && !fromCoin ? addTokenAmount : typedCoin;
    const bad = coin.known !== null && (ada ? adaInput.trim() !== '' && parseAmount(adaInput, units) === null : tokenInput.trim() !== '' && typedCoin === null);
    const off = !coin.known || locked || (!ada && task === 'add' && !poolState);
    const type = ada ? typeAda : typeCoin;
    return (
      <div className="min-w-0">
        <SheetField
          label={`${symbol} to ${task === 'open' ? 'put in' : 'add'}`}
          hint={connected && coin.known ? `You have ${have === null ? '–' : formatAmount(have, units)}` : undefined}
          error={bad ? `Digits only, up to ${units} decimals` : connected && have !== null && amount !== null && amount > have ? 'More than this wallet holds' : null}
        >
          {(a11y) => (
            <div className="flex flex-col">
              <input
                {...a11y}
                type="text"
                className={`${inputCls} flex-1 min-w-0 disabled:opacity-50`}
                style={inputStyle}
                inputMode="decimal"
                autoComplete="off"
                spellCheck={false}
                placeholder="0.0"
                value={ada ? adaText : tokenText}
                disabled={off}
                onChange={(e) => type(decimalCommaToPoint(e.target.value, ada ? adaText : tokenText))}
                data-testid={ada ? 'cardano-pools-ada' : 'cardano-pools-token'}
              />
              {connected && can !== null && can > 0n && (
                <button
                  type="button"
                  className="self-start min-h-[44px] -mb-3 pr-3 text-[12px] font-bold text-white/85 underline underline-offset-4 disabled:opacity-50"
                  aria-label={`Max ${symbol}`}
                  disabled={off}
                  onClick={() => type(boxText(can, units))}
                >
                  Max
                </button>
              )}
            </div>
          )}
        </SheetField>
      </div>
    );
  };

  // ── the one last button ──
  let cta: { label: string; disabled: boolean; action: 'connect' | 'reload' | 'review' | 'reread' | null };
  if (!dep) cta = { label: 'Pools are not open yet', disabled: true, action: null };
  else if (!connected) cta = { label: 'Connect a Cardano wallet', disabled: false, action: 'connect' };
  else if (!csl) cta = { label: cslError ? 'Reload the page to try again' : 'Loading…', disabled: !cslError, action: cslError ? 'reload' : null };
  else if (!token) cta = { label: 'Pick a coin', disabled: true, action: null };
  else if (pool === 'loading') cta = { label: 'Reading the pool…', disabled: true, action: null };
  else if (poolUnread) cta = { label: 'Read the pool again', disabled: locked, action: 'reread' };
  else if (task !== 'open' && !poolState) cta = { label: 'No venue pool for this coin yet', disabled: true, action: null };
  else if (task === 'open' && poolState) cta = { label: 'Already open: add to it instead', disabled: true, action: null };
  else {
    const ready = task === 'add' ? addQuote.kind === 'quote' : task === 'remove' ? removeQuote.kind === 'quote' : openQuote !== null && !('refused' in openQuote);
    const verb = task === 'add' ? 'Review deposit' : task === 'remove' ? 'Review withdrawal' : 'Review pool opening';
    cta = ready ? { label: flow.kind === 'preparing' ? 'Building and checking…' : verb, disabled: locked, action: 'review' } : { label: 'Enter an amount', disabled: true, action: null };
  }
  const ctaAction = cta.action;
  const onCta = () => {
    if (ctaAction === 'connect') onConnect();
    else if (ctaAction === 'reload') window.location.reload();
    else if (ctaAction === 'review') void onReview();
    else if (ctaAction === 'reread') readAgain();
  };

  // ── the pools a press picks: the ones held to take out of, the venue's to add to ──
  const same = (c: CardanoAsset) => token !== null && c.policyId === token.policyId && c.assetName === token.assetName;
  const listed = list?.status === 'ok' ? list.data.pools : [];
  const offered = (task === 'remove' ? held.map((p) => p.pool) : task === 'add' ? listed.flatMap((p) => (p.pool ? [p.pool] : [])) : []).slice(0, CHIPS).map((p) => {
    const info = listed.find((x) => x.lpName === p.lp.assetName)?.info;
    const name = info?.status === 'ok' ? (info.data?.ticker ?? info.data?.name) : same(p.assetB) ? coin.label.ticker : null;
    return { pool: p, name: name ?? null };
  });
  const position = held.find((p) => same(p.pool.assetB));
  const refusal =
    task === 'add' && addQuote.kind === 'refused' ? addQuote.reason
    : task === 'remove' && removeQuote.kind === 'refused' ? removeQuote.reason
    : task === 'open' && openQuote && 'refused' in openQuote ? openQuote.refused
    : null;

  return (
    <div className="space-y-3" data-testid={`cardano-pools-${task}`}>
      {offered.length > 0 && !sent && (
        <div className="coin-chips" role="radiogroup" aria-label={task === 'remove' ? 'Your pools' : 'Pool'}>
          {offered.map(({ pool: p, name }) => {
            // A ticker two pools share, or one that was not read, carries the start of its policy id; the whole id shows once picked.
            const twin = name === null || offered.some((o) => o.pool !== p && o.name === name);
            return (
              <label key={p.lp.assetName} className="coin-chip" style={{ '--hue': pourHues(name ?? 'Coin', name ?? 'Coin').a } as CSSProperties}>
                <input type="radio" name={`${group}-pool`} checked={same(p.assetB)} disabled={locked} onChange={() => pickCoin(p.assetB)} />
                <CoinDisc symbol={name ?? 'Coin'} logo={coinArt('cardano', p.assetB.policyId + p.assetB.assetName)} />
                <span>ADA/{name ?? 'Coin'}</span>
                {twin && <span className="opacity-70">{p.assetB.policyId.slice(0, 6)}…</span>}
              </label>
            );
          })}
        </div>
      )}
      {!sent && (
        <CoinField
          text={coinInput}
          onText={(t) => {
            onCoinInput(t);
            toForm();
          }}
          disabled={locked}
          coin={coin}
          boxRef={coinBox}
        />
      )}

      {task !== 'remove' && (
        <Pour
          tall
          state={pour}
          a={{ symbol: 'ADA', logo: ADA_ART, amount: adaText === '' ? 'No ADA' : `${adaText} ADA` }}
          b={{ symbol: ticker, logo: coinArt('cardano', coin.key), amount: tokenText === '' ? `No ${ticker}` : `${tokenText} ${ticker}` }}
          gate={gate}
          kept={locked || reviewing || sent ? pourLevels(pour) : null}
          onAmounts={onPour}
          onBlocked={onBlocked}
          testId="cardano-pour"
        />
      )}

      {!sent && (
        <>
          {task !== 'remove' ? (
            <div ref={boxes} className="pour-boxes">
              {amountBox('a')}
              {amountBox('b')}
            </div>
          ) : (
            <>
              {position && (
                <div className="grid grid-cols-4 gap-1.5" role="group" aria-label="How much to take out">
                  {PARTS.map((p) => {
                    const part = (position.holding.quantity * p) / 100n;
                    const on = part > 0n && lpAmount === part;
                    return (
                      <button
                        key={p.toString()}
                        type="button"
                        aria-pressed={on}
                        disabled={locked}
                        className={`${TOGGLE_CLS} disabled:opacity-50`}
                        style={pressed(on)}
                        onClick={() => {
                          setLpInput(part.toString());
                          toForm();
                        }}
                      >
                        {p === 100n ? 'All' : `${p}%`}
                      </button>
                    );
                  })}
                </div>
              )}
              <SheetField
                label="LP tokens to take out"
                hint={position ? `You have ${grouped(position.holding.quantity)}` : undefined}
                error={lpInput.trim() !== '' && lpAmount === null ? 'LP tokens are whole units' : null}
              >
                {(a11y) => (
                  <input
                    {...a11y}
                    type="text"
                    className={`${inputCls} disabled:opacity-50`}
                    style={inputStyle}
                    inputMode="numeric"
                    autoComplete="off"
                    spellCheck={false}
                    placeholder="0"
                    value={lpInput}
                    disabled={!coin.known || locked}
                    onChange={(e) => {
                      setLpInput(e.target.value);
                      toForm();
                    }}
                  />
                )}
              </SheetField>
            </>
          )}
          {task === 'open' && (
            <PriceNeedle
              gap={null}
              band={0.02}
              testId="cardano-pools-price"
              price={adaAmount && openTokenAmount ? `1 ${ticker} = ${adaPrice(adaAmount, openTokenAmount, decimals)} ADA` : 'Your two amounts set the first price'}
            >
              <Tell tone="warn" short="No market price is read here: check yours">
                <p>The two amounts are the pool’s first price: 1 {ticker} for their ratio in ADA. Off the market, the first trader takes the difference out of what you put in.</p>
              </Tell>
            </PriceNeedle>
          )}
          {task !== 'open' && (
            <div className="flex items-center gap-1.5" role="group" aria-label="Price slip">
              <span className="text-[12px] text-white/75 pr-1">Price slip</span>
              {SLIPPAGES.map((bps) => (
                <button
                  key={bps}
                  type="button"
                  aria-pressed={slippageBps === bps}
                  disabled={locked}
                  className={`${TOGGLE_CLS} disabled:opacity-60`}
                  style={pressed(slippageBps === bps)}
                  onClick={() => {
                    setSlippageBps(bps);
                    toForm();
                  }}
                >
                  {bps / 100}%
                </button>
              ))}
            </div>
          )}

          <MoneyStats dep={dep} />
          {task !== 'remove' && (
            <div role="note">
              <Tell tone="warn" short="If the price moves, you can end with less than holding both">
                <p>Impermanent loss is real: when the two coins’ prices move apart, the pool rebalances against you, and you can take out less value than holding both would have kept.</p>
              </Tell>
            </div>
          )}

          {dep && task !== 'open' && (addQuote.kind === 'no-pool' || removeQuote.kind === 'no-pool') && (
            <Tell short="No venue pool for this coin yet">
              <p>No venue pool holds ADA and this coin. Open one under Open a pool.</p>
            </Tell>
          )}
          {poolUnread && (
            <Tell tone="bad" short="The pool was not read">
              <p>It could not be read just now ({poolUnread}). That does not mean there is none.</p>
            </Tell>
          )}
          {refusal && <Tell tone="bad" short={refusal} />}
          {task === 'open' && dep && poolState && (
            <Tell short="This pool is already open">
              <p>A venue pool for ADA and this coin is already open. Add to it instead.</p>
            </Tell>
          )}

          {task === 'add' && addQuote.kind === 'quote' && token && (
            <div className="space-y-1" data-testid="cardano-pools-quote">
              <SheetRow label="You put in" value={`${formatAda(addQuote.quote.amountA)} and ${coinText(addQuote.quote.amountB, coin.label)}`} />
              <SheetRow label="You get about" value={lpText(addQuote.quote.expectedLp)} />
              <SheetRow label="At least" value={lpText(addQuote.quote.minimumLp)} />
              <SheetRow label="Your share after" value={pct(addQuote.quote.sharePpm)} />
              <Tell short="Below that minimum, your coins come back">
                <p>The two sides go in at the pool’s own price, so almost nothing is swapped.</p>
              </Tell>
              <PoolRates pool={addQuote.pool} />
              <LpId lp={addQuote.pool.lp} />
            </div>
          )}
          {task === 'remove' && removeQuote.kind === 'quote' && token && (
            <div className="space-y-1" data-testid="cardano-pools-quote">
              <SheetRow label="You get about" value={`${formatAda(removeQuote.quote.expectedA)} and ${coinText(removeQuote.quote.expectedB, coin.label)}`} />
              <SheetRow label="At least" value={`${formatAda(removeQuote.quote.minimumA)} and ${coinText(removeQuote.quote.minimumB, coin.label)}`} />
              <Tell short="Below that minimum, your LP tokens come back" />
              <LpId lp={removeQuote.pool.lp} />
            </div>
          )}
          {task === 'open' && openQuote && !('refused' in openQuote) && dep && !poolState && (
            <div className="space-y-1" data-testid="cardano-pools-quote">
              <SheetRow label="You get" value={lpText(openQuote.openerLp)} />
              <SheetRow label="Opening fee, to the venue’s treasury" value={formatAda(dep.openingFee)} />
              <SheetRow label="The pool keeps, for good" value={formatAda(MIN_POOL_ADA)} />
              <SheetRow label="Network fee" value={`up to ${formatAda(MAX_OPEN_NETWORK_FEE)}`} />
              <Tell short="All of the pool is yours to start">
                <p>10 more LP tokens stay in the pool for good, and so does the {formatAda(MIN_POOL_ADA)}: every pool holds it, beyond its coins. The exact network fee is on the next step.</p>
              </Tell>
              <Tell short="0.3% of each trade, all to the pool’s LPs for now">
                <p>All of it goes to the LPs until the venue’s share is switched on for this pool.</p>
              </Tell>
            </div>
          )}
        </>
      )}

      {flow.kind === 'moved' && (
        <div role="alert">
          <Tell tone="bad" short="The pool moved past the minimum you saw. Nothing was built">
            <p>The new figures are above.</p>
          </Tell>
        </div>
      )}
      {flow.kind === 'stopped' && <Stopped message={flow.message} problems={flow.problems} />}
      {flow.kind === 'done' && (
        <div role="status">
          <Tell tone={flow.tone === 'ok' ? 'good' : 'warn'} short={flow.message} testId="cardano-pools-done" />
        </div>
      )}

      {reviewing ? (
        <ReviewCard review={reviewing} wallet={traderHex} signing={flow.kind === 'signing'} onSign={onSign} onBack={toForm} onRising={setRising} />
      ) : sent ? (
        <button
          type="button"
          className="btn-secondary min-h-[44px] px-4 text-[13px]"
          onClick={() => {
            empty();
            readAgain();
          }}
        >
          {task === 'remove' ? 'Take out more' : task === 'add' ? 'Add more' : 'Open another'}
        </button>
      ) : (
        <button type="button" className={CTA} disabled={cta.disabled} onClick={onCta} data-testid="cardano-pools-cta">
          {cta.label}
        </button>
      )}
    </div>
  );
}
