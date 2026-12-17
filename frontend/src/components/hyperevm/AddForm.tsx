import { useId, useMemo, useRef, useState, type CSSProperties } from 'react';
import { encodeFunctionData, erc20Abi, formatUnits } from 'viem';
import { hyperEvmAddressUrl, type HyperEvmToken, type HyperEvmVenue } from '../../lib/chains/hyperEvm';
import { amountText, bpsText, parseAmount } from '../../lib/hyperevm/format';
import { feeTierText, pairName, poolSplitText, type V3Pool } from '../../lib/hyperevm/pools';
import { PRESET_PCT, addTx, isWhype, pairedAmount, rangeTicks, type RangePreset, type V3PositionView } from '../../lib/hyperevm/positions';
import { rangePour, rangeTakes } from '../../lib/hyperevm/pour';
import { pourHues, pourLevels, type PourSide } from '../../lib/pour/pourMath';
import { bringIntoView } from '../../lib/bringIntoView';
import { decimalCommaToPoint } from '../../lib/formatting';
import { HoldButton } from '../HoldButton';
import { coinArt } from '../../lib/coinArt';
import { CoinDisc } from '../pour/CoinDisc';
import { Pour } from '../pour/Pour';
import type { PourGate } from '../pour/PourTank';
import { inputCls, inputStyle } from '../solana/curve/uiFormat';
import { SheetField, SheetRow } from '../ui/SheetCard';
import { Stat, StatGrid, Tell } from '../ui/Tell';
import { ConnectHyperEvm } from './ConnectHyperEvm';
import { RangeStrip } from './RangeStrip';
import { sending, type FormSend } from './formSend';
import { CoinLine, SendStatus } from './parts';
import { SLIPPAGE_BPS } from './positionStep';
import { CTA, deadlineIn } from './styles';
import { useAllowances } from './useAllowances';
import { useBalance, useHyperEvmClient, type SendStep } from './useHyperEvm';

type RangeChoice = RangePreset | 'custom';
const RANGES: readonly { id: RangeChoice; label: string }[] = [
  { id: 'full', label: 'Every price' },
  { id: 'wide', label: `±${PRESET_PCT.wide}%` },
  { id: 'narrow', label: `±${PRESET_PCT.narrow}%` },
  { id: 'custom', label: 'Custom' },
];

/** What Max and a full pour leave of the HYPE for the network fee. A typed amount is held to the whole balance, as before. */
const GAS_KEPT = 10n ** 16n;
/** The pools offered as chips; the rest are one press away in All pools. */
const CHIPS = 6;

/**
 * Add to one of our HyperEVM pools: a range, then two coins poured into it. A V3 range fixes how much of one coin goes
 * with the other, so one amount is typed or poured and Uniswap's SDK works out its pair (`pairedAmount`): the tank's
 * `match` is that same call. The transactions are what they were when the amounts were typed: an approval for each coin
 * the manager may not take yet, then the add, each built when its turn comes.
 */
export function AddForm({ venue, pools, pick, position: picked, send, onDone, onNewPosition }: {
  venue: HyperEvmVenue;
  pools: readonly V3Pool[];
  /** The pool this form opens on, from the list. */
  pick?: V3Pool;
  /** More into a position the wallet holds: its range is fixed. */
  position?: V3PositionView;
  send: FormSend;
  onDone: () => void;
  /** Away from the position picked, to a new one in the same pool. */
  onNewPosition?: () => void;
}) {
  const client = useHyperEvmClient();
  const group = useId();
  const position = picked;
  const [chosen, setChosen] = useState<string | null>((position?.pool ?? pick)?.address ?? null);
  const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
  // The pool as it was last read: its price moves, and the amounts are worked out from it.
  const pool = (chosen !== null ? (pools.find((p) => same(p.address, chosen)) ?? position?.pool ?? pick) : pools[0])!;
  const [choice, setChoice] = useState<RangeChoice>('wide');
  const [lower, setLower] = useState('');
  const [upper, setUpper] = useState('');
  const [side, setSide] = useState<0 | 1>(0);
  const [text, setText] = useState('');
  const [useHype, setUseHype] = useState(true);
  const [refresh, setRefresh] = useState(0);
  const { token0: t0, token1: t1 } = pool;
  const hasWhype = isWhype(t0) || isWhype(t1);
  const hypeNative = useHype && hasWhype;
  // The WHYPE side paid in HYPE is held to the wallet's HYPE.
  const pay0 = useMemo<HyperEvmToken>(() => (hypeNative && isWhype(t0) ? { ...t0, isNative: true } : t0), [hypeNative, t0]);
  const pay1 = useMemo<HyperEvmToken>(() => (hypeNative && isWhype(t1) ? { ...t1, isNative: true } : t1), [hypeNative, t1]);
  const bal0 = useBalance(pay0, send.address, refresh);
  const bal1 = useBalance(pay1, send.address, refresh);

  const ticks = useMemo(() => {
    if (position) return { tickLower: position.tickLower, tickUpper: position.tickUpper };
    return choice === 'custom' ? rangeTicks(pool, { lower, upper }) : rangeTicks(pool, choice);
  }, [position, choice, lower, upper, pool]);
  const typed = parseAmount(text, side === 0 ? t0.decimals : t1.decimals);
  const amounts = useMemo(() => (ticks && typed !== null ? pairedAmount(pool, ticks, side, typed) : null), [ticks, typed, pool, side]);
  const over0 = amounts !== null && bal0 !== null && amounts.amount0 > bal0;
  const over1 = amounts !== null && bal1 !== null && amounts.amount1 > bal1;
  const symbolOf = (t: HyperEvmToken) => (hypeNative && isWhype(t) ? 'HYPE' : t.symbol);
  const s0 = symbolOf(t0);
  const s1 = symbolOf(t1);
  const takes = ticks ? rangeTakes(pool, ticks) : { a: true, b: true };
  const typedTaken = side === 0 ? takes.a : takes.b;

  // ── the send ──
  const busy = sending(send.state);
  const [act, setAct] = useState<'approve' | 'add' | null>(null);
  const [rising, setRising] = useState(false);
  const [kept, setKept] = useState<{ a: number; b: number } | null>(null);
  const [landed, setLanded] = useState<{ hash: string | null } | null>(null);
  const doneHash = send.state.kind === 'done' ? send.state.hash : null;
  if (landed && act === 'add' && doneHash && landed.hash !== doneHash) setLanded({ hash: doneHash });
  // An approval this form saw land: a read that lags behind it must not ask for it twice. The add reads it again itself.
  const [granted, setGranted] = useState<Readonly<Record<string, bigint>>>({});
  const tokens = useMemo(() => [t0.address, t1.address], [t0.address, t1.address]);
  const allowed = useAllowances(tokens, send.address, venue.positionManager, refresh);

  const approve = (t: HyperEvmToken, amount: bigint): SendStep => ({
    label: `Allow the position manager to take ${t.symbol}`,
    tx: async () => {
      if (amount === 0n || (hypeNative && isWhype(t))) return null;
      const now = await client!.readContract({ address: t.address, abi: erc20Abi, functionName: 'allowance', args: [send.address!, venue.positionManager] });
      if (now >= amount) return null;
      return { to: t.address, value: 0n, data: encodeFunctionData({ abi: erc20Abi, functionName: 'approve', args: [venue.positionManager, amount] }) };
    },
  });
  const grantKey = (t: HyperEvmToken) => `${send.address}:${t.address}`;
  const needs = (amounts ? [{ t: t0, amount: amounts.amount0, can: allowed[0] }, { t: t1, amount: amounts.amount1, can: allowed[1] }] : []).filter(
    // One that was not read is left to the send, which reads it again and asks for it there.
    ({ t, amount, can }) => amount > 0n && !(hypeNative && isWhype(t)) && typeof can === 'bigint' && can < amount && (granted[grantKey(t)] ?? 0n) < amount,
  );
  const step = needs[0];

  const runApprove = async () => {
    if (!step || !send.address || !client) return;
    setAct('approve');
    const { t, amount } = step;
    if (await send.run([approve(t, amount)])) {
      setGranted((was) => ({ ...was, [grantKey(t)]: amount }));
      setRefresh((n) => n + 1);
    }
  };

  const go = async () => {
    if (!ticks || !amounts || !send.address || !client) return;
    const owner = send.address;
    const ok = await send.run([
      approve(t0, amounts.amount0),
      approve(t1, amounts.amount1),
      {
        label: position ? 'Add to the position' : 'Open the position',
        tx: async () => addTx({ venue, pool, ...ticks, amount0: amounts.amount0, amount1: amounts.amount1, recipient: owner, slippageBps: SLIPPAGE_BPS, deadline: deadlineIn(20), tokenId: position?.tokenId, useHype: hypeNative }),
      },
    ]);
    if (ok) {
      setText('');
      setGranted({});
      setLanded({ hash: null });
      setRefresh((n) => n + 1);
      onDone();
    }
  };
  const again = () => {
    setLanded(null);
    setKept(null);
    setAct(null);
  };

  // ── the tank ──
  const spendable = (t: HyperEvmToken, balance: bigint | null) => (balance === null || !t.isNative ? balance : balance > GAS_KEPT ? balance - GAS_KEPT : 0n);
  // No wallet yet: amounts to play with. They only fill the boxes; nothing can be sent without a wallet.
  const toy0 = 10n ** BigInt(t0.decimals);
  const toy1 = (ticks && pairedAmount(pool, ticks, 0, toy0)?.amount1) || 10n ** BigInt(t1.decimals);
  const in0 = send.isConnected ? spendable(pay0, bal0) : toy0;
  const in1 = send.isConnected ? spendable(pay1, bal1) : toy1;
  const { state: pour, binding } = rangePour({ pool, ticks, amounts, available0: in0, available1: in1 });
  const fill = (next: 0 | 1, value: string) => {
    setSide(next);
    setText(value);
  };
  const onPour = (from: PourSide, next: { a?: bigint; b?: bigint }) => {
    const full = pour.mostBoth !== null && next.a === pour.mostBoth.a && next.b === pour.mostBoth.b;
    const by = full ? binding : from;
    const units = by === 'a' ? next.a : next.b;
    if (units !== undefined) fill(by === 'a' ? 0 : 1, units > 0n ? formatUnits(units, by === 'a' ? t0.decimals : t1.decimals) : '');
  };
  const gate: PourGate = landed ? 'open' : busy && act === 'add' ? 'mixing' : rising ? 'rising' : 'shut';
  const boxes = useRef<HTMLDivElement | null>(null);
  const lines = useRef<HTMLDivElement | null>(null);

  const boxText = (s: 0 | 1) => {
    if (!(s === 0 ? takes.a : takes.b)) return '';
    if (s === side) return text;
    const units = amounts ? (s === 0 ? amounts.amount0 : amounts.amount1) : 0n;
    return units > 0n ? formatUnits(units, s === 0 ? t0.decimals : t1.decimals) : '';
  };
  const faceText = (s: 0 | 1) => (boxText(s) === '' ? `No ${s === 0 ? s0 : s1}` : `${boxText(s)} ${s === 0 ? s0 : s1}`);

  const amountBox = (s: 0 | 1) => {
    const t = s === 0 ? t0 : t1;
    const symbol = s === 0 ? s0 : s1;
    const balance = s === 0 ? bal0 : bal1;
    const can = s === 0 ? in0 : in1;
    const taken = s === 0 ? takes.a : takes.b;
    const bad = s === side && text.trim() !== '' && typed === null && !/^[0.,]*$/.test(text.trim());
    const forGas = send.isConnected && !!(s === 0 ? pay0 : pay1).isNative && balance !== null && balance > 0n && can === 0n;
    return (
      <div className="min-w-0">
        <SheetField
          label={`${symbol} to put in`}
          hint={!taken ? 'None at this price' : send.isConnected ? `You have ${balance === null ? '–' : amountText(balance, t.decimals)}${forGas ? ': the network fee needs it' : ''}` : undefined}
          error={bad ? `Digits only, up to ${t.decimals} decimals` : null}
        >
          {(a11y) => (
            <div className="flex flex-col">
              <input
                {...a11y}
                className={`${inputCls} flex-1 min-w-0 disabled:opacity-50`}
                style={inputStyle}
                value={boxText(s)}
                onChange={(e) => fill(s, decimalCommaToPoint(e.target.value, boxText(s)))}
                placeholder="0.0"
                inputMode="decimal"
                spellCheck={false}
                autoComplete="off"
                disabled={busy || !taken}
                data-testid={`hyperevm-add-amount-${s}`}
              />
              {send.isConnected && taken && can !== null && can > 0n && (
                <button
                  type="button"
                  className="self-start min-h-[44px] -mb-3 pr-3 text-[12px] font-bold text-white/85 underline underline-offset-4 disabled:opacity-50"
                  aria-label={`Max ${symbol}`}
                  disabled={busy}
                  onClick={() => fill(s, formatUnits(can, t.decimals))}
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

  // ── why the last button is off, in its own words ──
  const off = ((): string | null => {
    if (!ticks) return 'Set a low and a high price';
    if (typed === null) return 'Enter an amount';
    if (!typedTaken) return `Enter an amount of ${side === 0 ? s1 : s0}`;
    if (!amounts) return 'Too small for this range';
    if (over0 || over1) return `Not enough ${over0 ? s0 : s1}`;
    if (amounts.amount0 > 0n && bal0 === null) return `${s0} balance not read yet`;
    if (amounts.amount1 > 0n && bal1 === null) return `${s1} balance not read yet`;
    return send.elsewhere ?? null;
  })();

  const adding = busy && act === 'add';
  const submit = !send.isConnected ? (
    <ConnectHyperEvm className={CTA} />
  ) : !send.onChain ? (
    <button type="button" className={CTA} onClick={() => void send.switchToHyperEvm()}>Switch wallet to HyperEVM</button>
  ) : off !== null && !busy ? (
    <button type="button" className={CTA} disabled data-testid="hyperevm-add-off">{off}</button>
  ) : (step || (busy && act === 'approve')) && !adding ? (
    <div className="space-y-1">
      <button type="button" className={CTA} disabled={busy} onClick={() => void runApprove()} data-testid="hyperevm-add-approve">
        {send.state.kind === 'wallet' ? 'Confirm in wallet…' : send.state.kind === 'mining' ? 'Approving…' : `Approve ${step!.t.symbol}`}
      </button>
      {step && (
        <p className="text-white/70 text-[12px]" data-testid="hyperevm-add-step">
          {needs.length > 1 ? `${needs.length} approvals, then the hold.` : 'One approval, then the hold.'} Allows exactly {amountText(step.amount, step.t.decimals)} {step.t.symbol}; nothing moves yet.
        </p>
      )}
    </div>
  ) : (
    <HoldButton
      testId="hyperevm-add-send"
      label={position ? 'Hold to add' : 'Hold to add liquidity'}
      busyLabel={busy ? (send.state.kind === 'wallet' ? 'Confirm in wallet…' : 'Adding…') : null}
      className={CTA}
      lines={lines}
      armedFor={[send.address, pool.address, position?.tokenId, amounts?.amount0, amounts?.amount1, ticks?.tickLower, ticks?.tickUpper, hypeNative].join('|')}
      onPress={(what) => setRising(what === 'begin')}
      onHeld={() => {
        setKept(pourLevels(pour));
        setAct('add');
        void go();
      }}
    />
  );

  const split = poolSplitText(pool);
  const offered = pools.slice(0, CHIPS);
  const chips = offered.some((p) => same(p.address, pool.address)) ? offered : [pool, ...offered];
  const unlisted = [t0, t1].filter((t) => t.unlisted || t.lookalike);
  const outOfRange = ticks !== null && !(takes.a && takes.b);

  return (
    <div className="chip-room space-y-3" data-testid="hyperevm-add">
      {position ? (
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="text-white font-semibold text-[15px]">Into your #{position.tokenId.toString()}: {pairName(pool)} {feeTierText(pool.fee)}</p>
          {onNewPosition && !busy && <button type="button" className="btn-secondary min-h-[44px] px-4 text-[13px]" onClick={onNewPosition}>New position instead</button>}
        </div>
      ) : (
        <div className="coin-chips" data-slide="" role="radiogroup" aria-label="Pool">
          {chips.map((p) => (
            <label key={p.address} className="coin-chip" style={{ '--hue': pourHues(p.token0.symbol, p.token1.symbol).a } as CSSProperties}>
              <input
                type="radio" name={`${group}-pool`} checked={same(p.address, pool.address)} disabled={busy}
                onChange={() => { setChosen(p.address); setText(''); again(); }}
              />
              <CoinDisc symbol={p.token0.symbol} logo={coinArt('hyperevm', p.token0.address)} />
              <CoinDisc symbol={p.token1.symbol} logo={coinArt('hyperevm', p.token1.address)} />
              <span>{pairName(p)}</span>
              <span className="opacity-70">{feeTierText(p.fee)}</span>
            </label>
          ))}
        </div>
      )}
      {unlisted.map((t) => <CoinLine key={t.address} token={t} />)}

      {!landed && !position && (
        <div className="coin-chips" data-slide="" role="radiogroup" aria-label="Your range">
          {RANGES.map((r) => (
            <label key={r.id} className="coin-chip" style={{ '--hue': 132 } as CSSProperties}>
              <input type="radio" name={`${group}-range`} checked={choice === r.id} disabled={busy} onChange={() => setChoice(r.id)} />
              <span className="pl-1">{r.label}</span>
            </label>
          ))}
        </div>
      )}
      {!landed && !position && choice === 'custom' && (
        <div className="pour-boxes">
          {([['Low', lower, setLower], ['High', upper, setUpper]] as const).map(([name, value, set]) => (
            <SheetField key={name} label={`${name} price, ${t1.symbol} per ${t0.symbol}`}>
              {(a11y) => (
                <input {...a11y} className={`${inputCls} min-w-0 disabled:opacity-50`} style={inputStyle} value={value} onChange={(e) => set(decimalCommaToPoint(e.target.value, value))} placeholder="0.0" inputMode="decimal" spellCheck={false} autoComplete="off" disabled={busy} />
              )}
            </SheetField>
          ))}
        </div>
      )}
      <RangeStrip pool={pool} ticks={ticks} testId="hyperevm-add-range" />

      <Pour
        tall
        state={pour}
        a={{ symbol: s0, logo: coinArt('hyperevm', pool.token0.address), amount: faceText(0) }}
        b={{ symbol: s1, logo: coinArt('hyperevm', pool.token1.address), amount: faceText(1) }}
        gate={gate}
        kept={landed || busy ? (act === 'add' ? kept : null) ?? pourLevels(pour) : null}
        onAmounts={onPour}
        onBlocked={() => bringIntoView(boxes.current, { block: 'center' })}
        testId="hyperevm-pour"
      />

      {!landed && (
        <>
          <div ref={boxes} className="pour-boxes">
            {amountBox(0)}
            {amountBox(1)}
          </div>
          {outOfRange && (
            <Tell tone="warn" testId="hyperevm-add-one-coin" short={`Out of your range now: takes only ${takes.a ? s0 : s1}`}>
              <p>The price is past this edge of your range, so it takes only the other coin: type an amount of {takes.a ? s0 : s1}. It earns nothing until the price comes back into the range.</p>
            </Tell>
          )}
          {hasWhype && (
            <label className="flex items-center gap-3 text-white/85 text-[13px] min-h-[44px]">
              <input type="checkbox" className="w-5 h-5" checked={useHype} disabled={busy} onChange={(e) => setUseHype(e.target.checked)} /> Pay the WHYPE side in HYPE
            </label>
          )}

          <StatGrid>
            <Stat label="Providers earn" value={split.lps} unit="of each trade">
              <p>
                The pool takes {feeTierText(pool.fee)} of each trade. You earn your part of it while the price is in your range, shared with the pool&apos;s other providers, less the
                venue&apos;s share. It waits in your position until you collect it.
              </p>
            </Stat>
            <Stat label="Venue keeps" value={split.venue ?? '0% for now'} unit={split.venue ? 'of each trade' : undefined}>
              <p>{split.venue ? "A fixed share of the pool's fee, read from the pool itself." : "The venue's cut is not on yet for this pool, so its providers keep the whole fee."}</p>
            </Stat>
            <Stat label="Price slip" value={bpsText(SLIPPAGE_BPS)}>
              <p>If the price moves more than this before it lands, the add is refused: nothing moves but the network fee.</p>
            </Stat>
          </StatGrid>

          {pool.liquidity === 0n && (
            <Tell tone="warn" short="Empty pool: anyone can move its price for free">
              <p>Nothing trades here yet, so this price is only where the last person left it. Check it against the market before you add.</p>
            </Tell>
          )}
          <div role="note">
            <Tell tone="warn" short="Price moves can cost you, and stop your fees">
              <p>
                A position earns only while the price is inside its range. Outside it, it holds one coin only, and earns nothing until the price comes back. A narrow range earns more per
                trade and leaves the range sooner.
              </p>
              <p>
                If the price moves, you can end with less than holding both.{' '}
                The pool sells the coin that rises for the one that falls. The narrower the range, the bigger the difference. Fees may make up for it, or not. Only add what you can afford to
                lose.
              </p>
            </Tell>
          </div>
          <Tell short="No lock: your position is an NFT in your wallet">
            <p>
              It comes from our position manager (Uniswap&apos;s NonfungiblePositionManager, unchanged), and Uniswap&apos;s own SDK works out the amounts. Each coin you put in from your
              wallet is first approved for exactly that amount. Any HYPE not used is sent back in the same transaction.
            </p>
            <p>
              Position manager:{' '}
              <a className="font-mono break-all underline underline-offset-2" href={hyperEvmAddressUrl(venue.positionManager)} target="_blank" rel="noopener noreferrer">{venue.positionManager}</a>
            </p>
          </Tell>

          <div ref={lines} className="space-y-1" data-testid="hyperevm-add-lines">
            {amounts && (
              <>
                {amounts.amount0 > 0n && <SheetRow label={`${s0} in, at most`} value={amountText(amounts.amount0, t0.decimals)} />}
                {amounts.amount1 > 0n && <SheetRow label={`${s1} in, at most`} value={amountText(amounts.amount1, t1.decimals)} />}
              </>
            )}
          </div>
        </>
      )}

      {landed ? (
        <div className="space-y-2" data-testid="hyperevm-add-landed">
          <p role="status" className="text-emerald-300 text-[15px] font-bold">
            You&apos;re in.
          </p>
          {landed.hash && <SendStatus state={{ kind: 'done', hash: landed.hash as `0x${string}` }} />}
          <button type="button" className="btn-secondary min-h-[44px] px-4 text-[13px]" onClick={again}>Add more</button>
        </div>
      ) : (
        <>
          {submit}
          <SendStatus state={send.state} />
        </>
      )}
    </div>
  );
}
