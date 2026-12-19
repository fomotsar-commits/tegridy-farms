// Polyfill MUST load before any @solana/* import, same rule as SolanaProviders.
import '../lib/solanaPolyfill';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useParams } from 'react-router-dom';
import { toast } from 'sonner';
import { PublicKey, VersionedTransaction } from '@solana/web3.js';
import { useConnection, useWallet } from '@solana/wallet-adapter-react';
import { usePageTitle } from '../hooks/usePageTitle';
import { useScreenMove } from '../lib/screenMove';
import { FlameCatch } from '../components/FlameCatch';
import { HoldButton } from '../components/HoldButton';
import { CoinName } from '../components/ui/CoinName';
import { SolanaConnectButton } from '../components/solana/SolanaConnectButton';
import { SolanaProviders } from '../components/solana/SolanaProviders';
import { useVenueSwap } from '../components/swap/useVenueSwap';
import { noteKey, readPendingTrades, swapPendingScope } from '../components/solana/curve/pendingTrade';
import { sendCalledBuy } from '../components/call/calledBuy';
import { CALL_WORDS } from '../lib/arrival';
import { callKey } from '../lib/call/callKey';
import { callableCoin } from '../lib/call/callCoins';
import { callCard, callCoinName, callHoldWait, callToken, callerName } from '../lib/call/callCard';
import { readAnswers, readBalance, readCallBuy, readSoldAt, type CallAnswers, type CallBuyRead } from '../lib/call/callRead';
import { fetchHeat } from '../lib/heat/heatClient';
import { lastReading } from '../lib/heat/heatStore';
import type { HeatReading } from '../lib/heat/heatOracle';
import { buildSwapTransaction, fromBaseUnits, getQuote, simulateSwap, swapCarriesPlatformFee, type JupiterQuote } from '../lib/jupiter';
import { whileJupiterBusy } from '../lib/solana/swap/jupiterBusy';
import { LOST_ANSWER_TITLE } from '../lib/solana/swap/walletCopy';
import { SOLANA_FEE_ACCOUNT, SOL_MINT } from '../lib/solana';
import { resolveMint, type SolToken } from '../lib/solanaTokenList';
import { ownTickerOf } from '../lib/solana/lp/identity';
import { bungalowByAddress } from '../lib/bungalows';
import { clockFor, holdersFor, raiseReceipt, useReceipt } from '../lib/receipt';
import { settleSwapReceipt } from '../lib/solana/receiptRead';
import { recordActivity } from '../lib/solanaActivity';
import { setLastBuy } from '../lib/heat/lastBuy';
import { surfaceUnconfirmedTx } from '../lib/txErrors';
import { DEFAULT_SLIPPAGE_BPS } from '../components/solana/curve/uiFormat';

/**
 * THE CALL (the island's answer forty §2, its page redrawn in SOL in answer forty-one; the owner's yes 11-28):
 * a buy shared from the venue is a call, and its link opens this card. Read from the chain by the buy's own
 * signature (who, which coin, when), the caller's heat from memetics.wtf, their balance now, and the buys
 * through the call under its key. No database. One press: THE HOLD, to buy with them; the caller is paid a
 * cut of the venue's own fee only while they hold (components/call/calledBuy.ts).
 */

/** The amounts a buy through a call is made with: the sheet's two SOL presses (SHEET_WORDS.chips), the smaller first. */
const AMOUNTS = [
  { label: '0.05 SOL', lamports: 50_000_000n },
  { label: '0.5 SOL', lamports: 500_000_000n },
] as const;
/** The call's fire: above the page (AppLayout's content, 10), under the bars (50) and every card raised over the page. */
const CALL_FIRE_LAYER = 20;
/** Jupiter's price for the card is asked again this often while it is open. */
const REQUOTE_MS = 30_000;
const SLIPPAGE_BPS = Number(DEFAULT_SLIPPAGE_BPS);
const quoteFor = whileJupiterBusy((p: Parameters<typeof getQuote>[0]) => getQuote(p));
const buildFor = whileJupiterBusy((p: Parameters<typeof buildSwapTransaction>[0]) => buildSwapTransaction(p));

/** A read, kept with the key it was read for. */
type Keyed<T> = { key: string; value: T } | null;
const valueFor = <T,>(k: Keyed<T>, key: string): T | undefined => (k !== null && k.key === key ? k.value : undefined);

/** The page brings its own Solana connection and wallet list, as every Solana surface here does (one per page). */
export default function CallPage() {
  return (
    <SolanaProviders>
      <CallBody />
    </SolanaProviders>
  );
}

function CallBody() {
  const { signature = '' } = useParams<{ signature: string }>();
  usePageTitle('A call', 'A buy shared from the venue: who called it, whether they still hold, and a hold to buy with them.', { noIndex: true });
  const { connection } = useConnection();
  const { publicKey, signTransaction, sendTransaction } = useWallet();
  const viewer = publicKey?.toBase58() ?? null;
  const { open: receiptOpen } = useReceipt();
  const venueSwap = useVenueSwap({ wanted: false, programId: null });
  const { hold: holdNote, release: releaseNote, holdsNow } = venueSwap.pending;

  const [attempt, setAttempt] = useState(0);
  const [now] = useState(() => Math.floor(Date.now() / 1000));
  const [amount, setAmount] = useState(0);
  const [answersAt, setAnswersAt] = useState(0);
  const [busy, setBusy] = useState(false);
  const uncheckedRun = useRef(0);
  const lines = useRef<HTMLDivElement>(null);
  const reference = useMemo(() => callKey(signature), [signature]);

  // Every read is kept with what it was read for: one kept for anything else is still on its way.
  const buyKey = `${signature}|${attempt}`;
  const [buyState, setBuyState] = useState<Keyed<CallBuyRead>>(null);
  useEffect(() => {
    let live = true;
    void readCallBuy(connection, signature).then((r) => live && setBuyState({ key: buyKey, value: r }));
    return () => {
      live = false;
    };
  }, [connection, signature, buyKey]);
  const buyRead: CallBuyRead | { kind: 'reading' } = valueFor(buyState, buyKey) ?? { kind: 'reading' };
  // A buy of a major coin has no cut to share (its smaller fee): it is no call, and no card is drawn.
  const buy = buyRead.kind === 'buy' && callableCoin(buyRead.buy.mint) ? buyRead.buy : null;

  // The caller: their heat, their balance now (and the day they sold), the coin's name.
  const callerKey = buy ? `${buyKey}|${buy.caller}|${buy.mint}` : '';
  const [heatState, setHeatState] = useState<Keyed<HeatReading | 'unread'>>(null);
  const [balanceState, setBalanceState] = useState<Keyed<bigint | null>>(null);
  const [soldState, setSoldState] = useState<Keyed<number | null>>(null);
  const [tokenState, setTokenState] = useState<Keyed<SolToken | null>>(null);
  useEffect(() => {
    if (!buy) return;
    let live = true;
    void fetchHeat(buy.caller).then(
      (r) => live && setHeatState({ key: callerKey, value: r }),
      () => live && setHeatState({ key: callerKey, value: 'unread' }),
    );
    void resolveMint(buy.mint).then(
      (t) => live && setTokenState({ key: callerKey, value: t }),
      () => live && setTokenState({ key: callerKey, value: null }),
    );
    void readBalance(connection, buy.caller, buy.mint).then(async (b) => {
      if (!live) return;
      setBalanceState({ key: callerKey, value: b });
      if (b === 0n && buy.account) {
        const at = await readSoldAt(connection, buy.account);
        if (live) setSoldState({ key: callerKey, value: at });
      }
    });
    return () => {
      live = false;
    };
  }, [buy, callerKey, connection]);
  const heat = valueFor(heatState, callerKey) ?? null;
  const balance = valueFor(balanceState, callerKey);
  const soldAt = valueFor(soldState, callerKey) ?? null;
  const token = valueFor(tokenState, callerKey) ?? null;

  // The buys through the call, under its key: read again after a buy through it lands.
  const answersKey = `${callerKey}|${answersAt}`;
  const [answersState, setAnswersState] = useState<Keyed<CallAnswers | null>>(null);
  useEffect(() => {
    if (!buy || !reference) return;
    let live = true;
    void (async () => {
      let program = buy.tokenProgram;
      if (!program) {
        try {
          program = (await connection.getAccountInfo(new PublicKey(buy.mint)))?.owner.toBase58() ?? null;
        } catch {
          program = null;
        }
      }
      const r = await readAnswers(connection, { reference, caller: buy.caller, mint: buy.mint, tokenProgram: program });
      if (live) setAnswersState({ key: answersKey, value: r });
    })();
    return () => {
      live = false;
    };
  }, [buy, reference, connection, answersKey]);
  const answers = valueFor(answersState, answersKey);

  const own = viewer !== null && buy !== null && viewer === buy.caller;
  // One green button a screen: the card's own (the hold, connect, or Share it again) quiets Bayla's.
  useScreenMove('call', buy !== null);
  const total = AMOUNTS[amount]!.lamports;

  // Jupiter's price for the amount on the card: the figure a press holds the buy to.
  // A route Jupiter's own program refused the venue's fee on (6014), learned on a press: priced, and bought, with none.
  const [noFeeMints, setNoFeeMints] = useState<ReadonlySet<string>>(() => new Set());
  const noFee = buy !== null && noFeeMints.has(buy.mint);
  const shownKey = buy && !own ? `${buy.mint}|${total}|${noFee ? 'no-fee' : 'fee'}` : '';
  const [shownState, setShownState] = useState<Keyed<JupiterQuote | null>>(null);
  useEffect(() => {
    if (!buy || own) return;
    let live = true;
    const ask = () =>
      quoteFor({ inputMint: SOL_MINT, outputMint: buy.mint, amount: total.toString(), slippageBps: SLIPPAGE_BPS, ...(noFee ? { noPlatformFee: true } : {}) }).then(
        (q) => live && setShownState({ key: shownKey, value: q }),
        () => live && setShownState({ key: shownKey, value: null }),
      );
    void ask();
    const t = window.setInterval(() => void ask(), REQUOTE_MS);
    return () => {
      live = false;
      window.clearInterval(t);
    };
  }, [buy, own, total, noFee, shownKey]);
  const shownRead = valueFor(shownState, shownKey);
  const shown = shownRead ?? null;
  // Jupiter's row for the coin, else the buy's own decimals and the address: the hold never waits on the search.
  const coinToken = buy ? callToken(buy.mint, token, buy.decimals) : null;

  const reading = heat !== null && heat !== 'unread' ? heat : null;
  const who = buy ? callerName(buy.caller, reading) : '';
  const coin = buy ? callCoinName(buy.mint, token?.symbol ?? null) : '';
  const card = buy
    ? callCard({
        buy,
        coin,
        who,
        viewer,
        now,
        heat,
        balance,
        soldAt,
        answers,
        priceNow: shown ? { total, out: BigInt(shown.outAmount) } : null,
        noFee,
      })
    : null;

  const send = useCallback(async () => {
    const token = coinToken;
    if (!buy || !reference || !publicKey || !shown || !token) return;
    const user = publicKey.toBase58();
    const scope = swapPendingScope(user);
    const words = `≈${fromBaseUnits(shown.outAmount, token.decimals)} ${token.symbol} with ${AMOUNTS[amount]!.label}`;
    setBusy(true);
    try {
      const r = await sendCalledBuy(
        {
          readCaller: async () => {
            const [tier, held] = await Promise.all([
              fetchHeat(buy.caller, { fresh: true }).then((h) => h.tier, () => null),
              readBalance(connection, buy.caller, buy.mint),
            ]);
            return { tier, holds: held === null ? null : held > 0n };
          },
          getQuote: (p) => quoteFor(p),
          buildSwapTransaction: (p) => buildFor(p),
          simulateSwap: (b64) => simulateSwap(b64),
          swapCarriesPlatformFee,
          holdsNow: () => holdsNow(scope),
          hold: (n) => holdNote({ kind: 'jupiter-swap', ...n }, scope),
          stillHeld: (n) => readPendingTrades(scope).some((x) => noteKey(x) === noteKey(n)),
          release: (s) => releaseNote(s, scope),
          sign: signTransaction ? (t: VersionedTransaction) => signTransaction(t) : undefined,
          send: (t) => sendTransaction(t, connection),
          rpc: connection,
        },
        { call: { caller: buy.caller, reference }, shown, outputMint: buy.mint, total, slippageBps: SLIPPAGE_BPS, user, priority: 'high', uncheckedBefore: uncheckedRun.current, words, noFee,
          onNoFee: (waived) => setNoFeeMints((was) => { const next = new Set(was); if (waived) next.add(buy.mint); else next.delete(buy.mint); return next; }) },
      );
      const end = r.end;
      if (end.kind === 'not-sent') {
        uncheckedRun.current = end.unchecked ? uncheckedRun.current + 1 : 0;
        toast.error(end.title, { description: end.message });
        return;
      }
      uncheckedRun.current = 0;
      if (end.kind === 'lost') {
        toast.warning(LOST_ANSWER_TITLE, { description: end.message });
        return;
      }
      const sig = end.signature;
      if (end.outcome === 'reverted') {
        toast.error('Swap refused on chain', { description: 'Only the network fee was spent.' });
        return;
      }
      if (end.outcome === 'unknown') {
        surfaceUnconfirmedTx(toast, { hash: sig, explorerUrl: `https://solscan.io/tx/${sig}`, repeatCost: 'buying again buys a second time.' });
        recordActivity(user, { sig, ts: Date.now(), kind: 'swap', summary: `Sent, not confirmed: ${words}` });
        return;
      }
      const island = bungalowByAddress('solana', buy.mint) !== null;
      raiseReceipt({
        signature: sig,
        explorerUrl: `https://solscan.io/tx/${sig}`,
        wallet: user,
        action: 'bought',
        coin: { symbol: token.symbol, mint: buy.mint },
        island,
        unnamed: ownTickerOf(buy.mint, token.symbol) === null,
        title: null,
        under: null,
        fee: { kind: 'reading' },
        clock: clockFor('bought', buy.mint, user, lastReading(), island),
        holders: holdersFor(buy.mint, user, lastReading()) ?? Math.max(1, (answers?.holding ?? 0) + 2),
        lps: null,
        call: { who, why: r.why, paid: null },
      });
      void settleSwapReceipt(connection, sig, {
        wallet: user,
        action: 'bought',
        paid: { mint: SOL_MINT, symbol: 'SOL', decimals: 9 },
        got: { mint: buy.mint, symbol: token.symbol, decimals: token.decimals, native: false },
        sent: total,
        route: { kind: 'site', feeOwner: SOLANA_FEE_ACCOUNT || null },
        coin: token.symbol,
        call: { caller: buy.caller, who, why: r.why },
      });
      const room = bungalowByAddress('solana', buy.mint);
      if (room) setLastBuy({ hash: sig, symbol: room.symbol, tokenAddress: buy.mint, chain: room.chain, buyer: user, atUnix: Math.floor(Date.now() / 1000) });
      recordActivity(user, { sig, ts: Date.now(), kind: 'swap', summary: `Bought ${words}, through a call` });
      setAnswersAt((n) => n + 1);
    } finally {
      setBusy(false);
    }
  }, [buy, reference, publicKey, shown, coinToken, amount, total, noFee, connection, signTransaction, sendTransaction, holdsNow, holdNote, releaseNote, answers, who]);

  if (!buy) {
    const said = buyRead.kind === 'reading' ? CALL_WORDS.reading : buyRead.kind === 'not-found' ? CALL_WORDS.notFound : buyRead.kind === 'not-a-buy' ? CALL_WORDS.notABuy : buyRead.kind === 'buy' ? CALL_WORDS.notACall : CALL_WORDS.unread;
    return (
      <div className="mx-auto w-full max-w-[430px] px-4 pt-6 pb-24" data-testid="call-page">
        <h1 className="sr-only">A call</h1>
        <p role="status" className="text-center text-[15px]" style={{ color: 'var(--color-text-secondary)' }} data-testid="call-state">
          {said}
        </p>
        {buyRead.kind === 'unread' && (
          <button type="button" onClick={() => setAttempt((n) => n + 1)} className="mt-4 mx-auto block min-h-[44px] px-5 rounded-full text-[13px] font-semibold" style={{ color: '#c4b5fd', border: '1px solid rgba(150,132,255,0.3)' }}>
            {CALL_WORDS.readAgain}
          </button>
        )}
      </div>
    );
  }

  const c = card!;
  const holders = Math.max(1, (answers?.holding ?? 0) + (c.cold ? 0 : 1));
  const armed = `${viewer ?? ''}|${signature}|${total}|${shown?.outAmount ?? ''}`;
  return (
    <div className="mx-auto w-full max-w-[430px] px-4 pt-3 pb-24" data-testid="call-page">
      <section
        className="call-card relative w-full"
        data-testid="call-card"
        data-cold={c.cold ? '' : undefined}
        style={{
          background: 'var(--color-bg-surface)',
          borderRadius: 20,
          padding: '24px 20px 14px',
          border: `1px solid ${c.cold ? 'rgba(212,160,23,0.4)' : 'rgba(139,92,246,0.45)'}`,
          boxShadow: '0 24px 64px rgba(0,0,0,0.55)',
        }}
      >
        {/* The call's shore: each light a buyer who still holds; a caller who sold is an ember. Still while a receipt plays its own. */}
        {receiptOpen ? <div aria-hidden="true" className="receipt-head" /> : <FlameCatch state={c.cold ? 'ember' : 'lit'} up wallet={buy.caller} holders={holders} layer={CALL_FIRE_LAYER} />}
        <h1 className="mt-9 text-center text-white text-[22px] leading-[27px]" style={{ fontFamily: 'var(--font-family-heading)', fontWeight: 800, textWrap: 'balance' }} data-testid="call-title">
          {c.title}
        </h1>
        {c.under && (
          <p className="mt-1 flex items-center justify-center gap-2 text-[14px]" style={{ color: 'var(--color-text-secondary)' }} data-testid="call-under">
            <span aria-hidden="true" className="inline-block rounded-full" style={{ width: 7, height: 7, background: c.cold ? '#d4a017' : 'var(--color-kyle)', boxShadow: c.cold ? '0 0 8px rgba(212,160,23,0.7)' : '0 0 8px rgba(76,175,80,0.9)' }} />
            {c.under}
          </p>
        )}
        <div ref={lines} className="mt-3 py-1" style={{ borderTop: '1px solid rgba(139,92,246,0.25)', borderBottom: '1px solid rgba(139,92,246,0.25)' }} data-testid="call-rows">
          {c.rows.map((row) => (
            <div key={row.label} data-hold-line="" className="flex items-start justify-between gap-3 min-h-[26px] py-[3px] text-[13px] leading-[18px]">
              <span className="shrink-0" style={{ color: 'var(--color-text-secondary)' }}>{row.label}</span>
              <span className="text-right font-semibold" style={{ color: 'var(--color-text-primary)' }}>
                {row.value ?? (
                  <span role="group" aria-label="How much SOL" className="inline-flex gap-1.5">
                    {AMOUNTS.map((a, i) => (
                      <button
                        key={a.label}
                        type="button"
                        aria-pressed={i === amount}
                        disabled={busy}
                        onClick={() => setAmount(i)}
                        className="min-h-[32px] px-2.5 rounded-lg text-[13px] font-semibold"
                        style={i === amount ? { background: 'rgba(139,92,246,0.9)', color: '#fff' } : { color: '#c4b5fd', border: '1px solid rgba(150,132,255,0.3)' }}
                      >
                        {a.label}
                      </button>
                    ))}
                  </span>
                )}
                {row.small && <small className="block font-mono font-normal text-[10.5px] leading-[15px] mt-0.5" style={{ color: '#8f97bb' }}>{row.small}</small>}
              </span>
            </div>
          ))}
        </div>

        {c.own ? (
          <>
            {!c.cold && (
              <a
                href={CALL_WORDS.againIntent(token?.symbol ?? coin, buy.at === null ? 0 : Math.floor((now - buy.at) / 86_400), signature)}
                target="_blank"
                rel="noopener noreferrer"
                className="btn-primary mt-4 w-full inline-flex items-center justify-center"
                style={{ height: 52, fontSize: 15, fontWeight: 700 }}
                data-testid="call-again"
              >
                {CALL_WORDS.again}
              </a>
            )}
            <p className="mt-3 text-center font-mono text-[12px] leading-[18px]" style={{ color: 'var(--color-text-secondary)' }} data-testid="call-own-hint">
              {c.ownHint!.lead}
              <b className="font-semibold text-white">{c.ownHint!.strong}</b>
              {c.ownHint!.tail}
            </p>
          </>
        ) : publicKey ? (
          <HoldButton
            testId="call-go"
            label={c.hold}
            busyLabel={busy ? 'Buying…' : callHoldWait(shownRead)}
            disabled={!shown || !reference || busy || venueSwap.pending.notes.length > 0}
            lines={lines}
            hintTail={c.hintTail}
            onHeld={() => send()}
            armedFor={armed}
            wrapClassName="mt-4"
            className="btn-primary w-full disabled:opacity-50"
            style={{ height: 60, fontSize: 18, fontWeight: 900, borderRadius: 18 }}
          />
        ) : (
          <div className="mt-4">
            <SolanaConnectButton label={c.cold ? CALL_WORDS.connectBuySold : CALL_WORDS.connectBuy} className="btn-primary w-full h-[60px] rounded-[18px] text-[18px] font-black" />
          </div>
        )}
      </section>
      {/* Every coin shows its ticker and its whole address (a copy reads "fake X"). */}
      <div className="mt-3 flex justify-center">
        <CoinName name={coin} address={buy.mint} className="text-[12px]" />
      </div>
    </div>
  );
}
