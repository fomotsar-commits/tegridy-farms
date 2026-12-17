import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { Csl } from '../../lib/cardano/csl';
import type { Read } from '../../lib/cardano/chain';
import { shortCardanoAddress } from '../../lib/cardano/address';
import type { CardanoAsset } from '../../lib/cardano/minswapV2';
import { parseWalletUtxos } from '../../lib/cardano/orderTx';
import { pollDelayMs } from '../../lib/cardano/orderWatch';
import { restoreCardanoWallet, subscribeCardanoWalletList, takeCardanoWalletListRequest, useCardanoWallet } from '../../lib/cardano/walletStore';
import { OWN_POOLS } from '../../lib/cardano/ownPools/deployment';
import { prepareLpCancel, signAndSendLpCancel } from '../../lib/cardano/ownPools/lpFlow';
import { dropLpNote, lastSentAt, markLpSettled, readLpEntries, readLpNotes, readLpOrderStatus, settledLpStatus, type LpOrderNote, type LpOrderStatus } from '../../lib/cardano/ownPools/lpWatch';
import { lpHoldings, poolOfLp, positionView, type PositionView } from '../../lib/cardano/ownPools/positions';
import { isAdaPool, walletTotals, type WalletTotals } from '../../lib/cardano/ownPools/pour';
import { bringIntoView } from '../../lib/bringIntoView';
import { CardArt } from '../ui/CardArt';
import { SheetCard } from '../ui/SheetCard';
import { Tell } from '../ui/Tell';
import { CardanoWalletModal } from './CardanoWalletModal';
import { LpForm, type LpTask } from './LpForm';
import { Orders, type CancelFlow } from './Orders';
import { PoolList } from './PoolList';
import { Positions } from './Positions';
import { EXPIRED_POLLS } from './lpText';
import { usePoolList } from './useOwnPools';

const TASKS: readonly { id: LpTask; label: string }[] = [
  { id: 'open', label: 'Open a pool' },
  { id: 'add', label: 'Add liquidity' },
  { id: 'remove', label: 'Remove liquidity' },
];

/**
 * The venue's OWN Cardano pools (owner, 2026-10-24: "LP: our own pools", never Minswap's), laid out as every network's
 * are (components/pools/PoolsSheet.tsx): what you can do, your orders, your positions, then every pool. Behind
 * CARDANO_OWN_POOLS_OPEN (lib/cardano/flags.ts); every chain address comes from the one deployment record
 * (api/_lib/cardano-own-pools.js), and while it is null this page says the pools are not open and builds nothing.
 * How each step works and is checked: lib/cardano/ownPools/.
 */
export function CardanoPools({ csl, cslError }: { csl: Csl | null; cslError: string | null }) {
  const dep = OWN_POOLS.kind === 'deployed' ? OWN_POOLS.pools : null;
  const wallet = useCardanoWallet();
  const [walletOpen, setWalletOpen] = useState(() => takeCardanoWalletListRequest());
  const [notesVersion, notesChanged] = useReducer((n: number) => n + 1, 0);
  const [sessionNotes, setSessionNotes] = useState<LpOrderNote[]>([]);
  const [statuses, setStatuses] = useState<Record<string, LpOrderStatus>>({});
  const [expiredPolls, setExpiredPolls] = useState<Record<string, number>>({});
  const [positions, setPositions] = useState<{ key: string; value: Read<PositionView[]>; totals: WalletTotals | null } | null>(null);
  // Bumped when a press finds the pool moved or unread, or on "Read again": the form's and the wallet's reads re-run.
  const [readEpoch, readAgain] = useReducer((n: number) => n + 1, 0);
  // The list of every pool has its own: it takes many reads, and the form needs the few there are.
  const [listEpoch, readListAgain] = useReducer((n: number) => n + 1, 0);
  const list = usePoolList(csl, dep, listEpoch);
  const [cancelFlow, setCancelFlow] = useState<CancelFlow | null>(null);

  useEffect(() => {
    void restoreCardanoWallet();
    return subscribeCardanoWalletList(() => {
      if (takeCardanoWalletListRequest()) setWalletOpen(true);
    });
  }, []);

  const traderHex = wallet.status === 'connected' ? wallet.address.hex : null;
  const traderHexRef = useRef(traderHex);
  useEffect(() => {
    traderHexRef.current = traderHex;
  }, [traderHex]);

  // The wallet's positions, and what it holds for the tank, read from its own coins.
  const positionsKey = csl && dep && wallet.status === 'connected' ? `${wallet.address.hex}|${notesVersion}|${readEpoch}` : null;
  useEffect(() => {
    if (!csl || !dep || wallet.status !== 'connected' || !positionsKey) return;
    let live = true;
    void (async () => {
      let value: Read<PositionView[]>;
      let totals: WalletTotals | null = null;
      try {
        const utxos = parseWalletUtxos(csl, (await wallet.api.getUtxos()) ?? []);
        if (!utxos) value = { status: 'unread', reason: 'the wallet’s coins were not a list' };
        else {
          totals = walletTotals(csl, utxos);
          const out: PositionView[] = [];
          value = { status: 'ok', data: out };
          for (const h of lpHoldings(csl, dep, utxos)) {
            const p = await poolOfLp(csl, dep, h.lp.assetName);
            if (p.status !== 'ok') {
              value = { status: 'unread', reason: p.reason };
              break;
            }
            if (p.data) out.push(positionView(h, p.data, readLpEntries(), wallet.address.hex));
          }
        }
      } catch {
        value = { status: 'unread', reason: 'the wallet did not share its coins' };
      }
      if (live) setPositions({ key: positionsKey, value, totals });
    })();
    return () => {
      live = false;
    };
  }, [csl, dep, wallet, positionsKey]);
  const positionsRead = !positionsKey ? null : positions?.key === positionsKey ? positions.value : 'loading';
  // The form keeps this wallet's last read while the next is on its way: its tank and its parts do not blink out.
  const last = positions && traderHex && positions.key.startsWith(`${traderHex}|`) ? positions : null;
  const held = last?.value.status === 'ok' ? last.value.data.filter((p) => isAdaPool(p.pool)) : [];

  // This wallet's LP orders and openings, followed until each one ends.
  const notes = useMemo<LpOrderNote[]>(() => {
    if (!traderHex) return [];
    const noted = readLpNotes().filter((n) => n.traderHex === traderHex);
    return [...sessionNotes.filter((o) => o.traderHex === traderHex && !noted.some((n) => n.txHash === o.txHash)), ...noted];
    // notesVersion: a note was cleared or settled.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [traderHex, sessionNotes, notesVersion]);
  const finals = useRef(new Set<string>());
  // What "a cancel is still on its way" is read against: moved on each round of reads, so render stays pure.
  const [clock, setClock] = useState(() => Date.now());
  useEffect(() => {
    if (notes.length === 0) return;
    let stopped = false;
    const ac = new AbortController();
    const tick = async () => {
      for (const n of notes) {
        if (finals.current.has(n.txHash)) continue;
        const saved = settledLpStatus(n);
        if (saved) {
          finals.current.add(n.txHash);
          setStatuses((prev) => ({ ...prev, [n.txHash]: saved }));
          continue;
        }
        const s = await readLpOrderStatus(n, ac.signal);
        if (stopped) return;
        setStatuses((prev) => ({ ...prev, [n.txHash]: s }));
        setExpiredPolls((prev) => {
          const k = s.kind === 'expired' ? (prev[n.txHash] ?? 0) + 1 : 0;
          if (s.kind === 'expired' && k >= EXPIRED_POLLS) finals.current.add(n.txHash);
          return { ...prev, [n.txHash]: k };
        });
        if (s.kind === 'filled' || s.kind === 'returned' || s.kind === 'spent' || s.kind === 'opened') {
          finals.current.add(n.txHash);
          markLpSettled(n, s);
          notesChanged();
          if (s.kind === 'opened') readListAgain();
        }
      }
    };
    let timer: ReturnType<typeof setTimeout> | undefined;
    const loop = async () => {
      try {
        await tick();
        if (!stopped) setClock(Date.now());
      } catch {
        /* a round that threw is tried again next round */
      }
      // A cancel sent counts as fresh as an order placed: both are read every 10 s for a while.
      const sent = notes.map((n) => ({ txHash: n.txHash, placedAt: lastSentAt(n) }));
      if (!stopped) timer = setTimeout(() => void loop(), pollDelayMs(sent, (tx) => finals.current.has(tx), Date.now()));
    };
    void loop();
    return () => {
      stopped = true;
      ac.abort();
      clearTimeout(timer);
    };
  }, [notes]);

  const onSent = useCallback((note: LpOrderNote) => setSessionNotes((prev) => [note, ...prev.filter((n) => n.txHash !== note.txHash)]), []);

  const onCancel = useCallback(
    async (n: LpOrderNote) => {
      if (!csl || !dep || wallet.status !== 'connected') return;
      const pressedFor = wallet.address.hex;
      setCancelFlow({ orderTx: n.txHash, kind: 'preparing' });
      const p = await prepareLpCancel(csl, dep, wallet.api, wallet.address, n);
      // The wallet changed while this was built: it answers for an account no longer connected.
      if (traderHexRef.current !== pressedFor) return setCancelFlow(null);
      setCancelFlow(p.kind === 'review' ? { orderTx: n.txHash, kind: 'review', prepared: p } : { orderTx: n.txHash, kind: 'stopped', message: p.message, problems: p.problems });
    },
    [csl, dep, wallet],
  );

  const onSignCancel = useCallback(async () => {
    if (!csl || wallet.status !== 'connected' || cancelFlow?.kind !== 'review') return;
    const { orderTx, prepared } = cancelFlow;
    setCancelFlow({ orderTx, kind: 'signing', prepared });
    const r = await signAndSendLpCancel(csl, wallet.api, orderTx, prepared);
    if (r.kind === 'sent' || r.kind === 'unsure') {
      // Held in memory too, for a browser that keeps no notes; the stored note is read again.
      setSessionNotes((prev) => prev.map((x) => (x.txHash === orderTx ? { ...x, cancel: r.cancel } : x)));
      notesChanged();
    }
    // Sent: the order's own line says so from its note (statusWords), here and after a reload.
    if (r.kind === 'sent') setCancelFlow(null);
    else if (r.kind === 'unsure') setCancelFlow({ orderTx, kind: 'done', message: r.message });
    else if (r.kind === 'declined') setCancelFlow({ orderTx, kind: 'done', message: 'You declined in the wallet. Nothing was sent; the order is still open.' });
    else setCancelFlow({ orderTx, kind: 'done', message: r.message });
  }, [csl, wallet, cancelFlow]);

  // ── what the form is on. `n` counts the picks made from a list, each of which starts it afresh and brings it into view ──
  const [coinInput, setCoinInput] = useState('');
  const [start, setStart] = useState<{ task: LpTask; n: number }>({ task: 'add', n: 0 });
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const onBusy = useCallback((b: boolean) => {
    busyRef.current = b;
    setBusy(b);
  }, []);
  const form = useRef<HTMLElement>(null);
  const pick = useCallback((task: LpTask, c: CardanoAsset) => {
    // Never from under a build or a signature: the form that asked for it is the one that says how it ended.
    if (busyRef.current) {
      bringIntoView(form.current, { block: 'start' });
      return;
    }
    setCoinInput(c.policyId + c.assetName);
    setStart((was) => ({ task, n: was.n + 1 }));
  }, []);
  useEffect(() => {
    if (start.n > 0) bringIntoView(form.current, { block: 'start' });
  }, [start.n]);
  const addTo = useCallback((c: CardanoAsset) => pick('add', c), [pick]);
  const takeFrom = useCallback((c: CardanoAsset) => pick('remove', c), [pick]);
  const connect = useCallback(() => setWalletOpen(true), []);

  return (
    <div className="flex flex-col gap-4" data-testid="lp-section">
      {/* How a provider earns and what the venue takes, in view. */}
      <p data-testid="lp-earn-line" className="px-1 text-white/85 text-[13px] leading-snug">
        You earn about 0.26% of each trade. Venue: about 0.04%.
      </p>
      {cslError && (
        <div role="alert">
          <Tell tone="bad" short={cslError} />
        </div>
      )}
      <SheetCard title="Start here" id="provide" sectionRef={form} art={<CardArt pageId="cardano-pools" idx={1} />}>
        <div className="space-y-3">
          {!dep && (
            <div role="status" data-testid="cardano-pools-not-open">
              <Tell tone="warn" short="Not open yet: nothing here can be signed">
                <p>{OWN_POOLS.kind === 'refused' ? `The pools’ deployment record was refused (${OWN_POOLS.reason}).` : 'The venue’s Cardano pools are not on chain yet.'}</p>
              </Tell>
            </div>
          )}
          {wallet.status === 'connected' && (
            <button type="button" onClick={connect} className="min-h-[44px] px-2 text-[12px] font-mono text-white/80 underline underline-offset-4" title={wallet.address.bech32}>
              {shortCardanoAddress(wallet.address.bech32)}
            </button>
          )}
          <div data-testid="lp-tasks">
            <div className="flex gap-2" role="group" aria-label="What do you want to do?">
              {TASKS.map((t, i) => (
                <button
                  key={t.id}
                  type="button"
                  data-n={'ABC'[i]}
                  aria-pressed={start.task === t.id}
                  disabled={busy}
                  className={`${start.task === t.id ? 'btn-primary' : 'btn-secondary'} flex-1 min-w-0 min-h-[48px] px-2 text-[13px] leading-tight disabled:opacity-60`}
                  onClick={() => start.task !== t.id && setStart((was) => ({ ...was, task: t.id }))}
                >
                  {t.label}
                </button>
              ))}
            </div>
          </div>
          <LpForm
            key={`${start.task}:${start.n}`}
            task={start.task}
            csl={csl}
            cslError={cslError}
            dep={dep}
            wallet={wallet}
            coinInput={coinInput}
            onCoinInput={setCoinInput}
            epoch={`${readEpoch}|${notesVersion}`}
            readAgain={readAgain}
            held={held}
            list={list}
            totals={last?.totals ?? null}
            onSent={onSent}
            onConnect={connect}
            onBusy={onBusy}
          />
        </div>
      </SheetCard>

      {notes.length > 0 && (
        <Orders
          notes={notes}
          statuses={statuses}
          expiredPolls={expiredPolls}
          clock={clock}
          wallet={traderHex}
          canBuild={dep !== null && csl !== null}
          cancelFlow={cancelFlow}
          onCancel={(n) => void onCancel(n)}
          onSignCancel={onSignCancel}
          onKeep={() => setCancelFlow(null)}
          onClear={(n) => {
            dropLpNote(n.txHash);
            setSessionNotes((prev) => prev.filter((x) => x.txHash !== n.txHash));
            notesChanged();
          }}
        />
      )}
      <Positions open={dep !== null} connected={wallet.status === 'connected'} read={positionsRead} onConnect={connect} onReadAgain={readAgain} onAdd={addTo} onOut={takeFrom} />
      <PoolList open={dep !== null} read={list} onReadAgain={readListAgain} onAdd={addTo} />

      {/* Outside the cards: a card is its own stacking context, and the wallet list must cover the page. */}
      {createPortal(<CardanoWalletModal open={walletOpen} onClose={() => setWalletOpen(false)} />, document.body)}
    </div>
  );
}
