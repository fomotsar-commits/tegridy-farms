import { useCallback, useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';
import { hyperEvmTxUrl, hyperEvmVenue, type HyperEvmVenue } from '../../lib/chains/hyperEvm';
import { bringIntoView } from '../../lib/bringIntoView';
import { withDeadline } from '../../lib/hyperevm/format';
import type { V3Pool } from '../../lib/hyperevm/pools';
import { readPositions, type PositionsRead, type V3PositionView } from '../../lib/hyperevm/positions';
import { readReceiptOutcome } from '../../lib/txErrors';
import { CardArt } from '../ui/CardArt';
import { SheetCard } from '../ui/SheetCard';
import { Tell } from '../ui/Tell';
import { AddForm } from './AddForm';
import { OpenPoolCard } from './OpenPoolCard';
import { PoolList } from './PoolList';
import { Positions } from './Positions';
import { TakeOutForm } from './TakeOutForm';
import { sending, type FormSend } from './formSend';
import { asReader, useHyperEvmClient, useHyperEvmSend, usePools, type SendState } from './useHyperEvm';

type Task = 'open' | 'add' | 'remove';
const TASKS: readonly { id: Task; label: string }[] = [
  { id: 'open', label: 'Open a pool' },
  { id: 'add', label: 'Add liquidity' },
  { id: 'remove', label: 'Remove liquidity' },
];
const IDLE: SendState = { kind: 'idle' };
/** A send that was never answered is looked up again this often. */
export const UNSURE_RECHECK_MS = 8_000;

/**
 * Our HyperEVM pools, laid out as every network's are (components/pools/PoolsSheet.tsx): what you can do, your positions
 * (collect fees, take out), then every pool. Once our opener is deployed, anyone opens a pool for its fee (OpenPoolCard);
 * until then only the venue does, from an account on big blocks, and there is no "Open a pool" to press.
 * `onSheet`: /hyperevm-pools draws the sheet round it. In the home's module the same cards stand on their own.
 */
export default function HyperEvmPoolsSection({ onSheet = false }: { onSheet?: boolean } = {}) {
  const venue = hyperEvmVenue();
  if (!venue) return null;
  return <Pools venue={venue} onSheet={onSheet} />;
}

/** What the venue keeps of the pool fee, when every pool says the same; each pool's own row says it otherwise. */
function venueLine(pools: readonly V3Pool[] | null): string {
  const shares = new Set((pools ?? []).flatMap((p) => [p.venueShare0, p.venueShare1]));
  const [only] = shares;
  if (only === undefined) return '';
  if (shares.size === 1) return only === 0 ? 'Venue: nothing yet.' : `Venue: 1/${only} of them.`;
  const on = [...shares].filter((n) => n > 0).sort((a, b) => b - a);
  return shares.has(0) ? `Venue: up to 1/${on.at(-1)} of them.` : `Venue: 1/${on[0]} to 1/${on.at(-1)} of them.`;
}

function Pools({ venue, onSheet }: { venue: HyperEvmVenue; onSheet: boolean }) {
  const client = useHyperEvmClient();
  const { state, reload } = usePools(venue);
  const send = useHyperEvmSend();
  const [positions, setPositions] = useState<PositionsRead | null>(null);
  const [refresh, setRefresh] = useState(0);
  const pools = state.status === 'ready' ? state.pools : null;

  useEffect(() => {
    if (!client || !pools || !send.address) {
      setPositions(null);
      return;
    }
    let live = true;
    void withDeadline(readPositions(asReader(client), venue, send.address, pools), { ok: false as const }).then((r) => live && setPositions(r));
    return () => {
      live = false;
    };
  }, [client, pools, venue, send.address, refresh]);

  const after = () => {
    reload();
    setRefresh((n) => n + 1);
  };

  // A send that was never answered may still land, and the same one again would put the money in twice. So nothing more is
  // sent until the chain answers for it, or the person says they looked. Only this visit to the page knows of it.
  const unsure = send.state.kind === 'failed' && send.state.unsure ? send.state : null;
  const unsureHash = unsure?.hash;
  const settle = useRef<(landed: boolean) => void>(() => {});
  useEffect(() => {
    if (!client || !unsureHash) return;
    let live = true;
    const look = async () => {
      const found = await readReceiptOutcome(client, unsureHash);
      if (live && found.kind !== 'unreadable') settle.current(found.kind === 'success');
    };
    const t = setInterval(() => void look(), UNSURE_RECHECK_MS);
    return () => {
      live = false;
      clearInterval(t);
    };
  }, [client, unsureHash]);

  // One wallet, one sender, several forms: each is told of its own send, and only that another one is under way.
  const [asked, setAsked] = useState('');
  const sendFor = (id: string): FormSend => ({
    ...send,
    state: asked === id ? send.state : IDLE,
    elsewhere: unsure ? 'Check your last one first' : asked !== id && sending(send.state) ? 'Finish the other step first' : null,
    run: (steps) => {
      if (sending(send.state) || unsure) return Promise.resolve(false);
      setAsked(id);
      return send.run(steps);
    },
    switchToHyperEvm: () => {
      if (!sending(send.state)) setAsked(id);
      return send.switchToHyperEvm();
    },
  });

  // What the form is on. `n` counts the picks made from a list, each of which starts the form afresh and brings it into view.
  const [start, setStart] = useState<{ task: Task; pool?: V3Pool; position?: V3PositionView; n: number }>({ task: 'add', n: 0 });
  const form = useRef<HTMLElement>(null);
  const key = `${start.task}:${start.n}`;
  const formSend = sendFor(`form:${key}`);
  const busy = sending(formSend.state);
  const formBusy = useRef(false);
  useEffect(() => {
    formBusy.current = busy;
  }, [busy]);
  const pick = useCallback((next: { task: Task; pool?: V3Pool; position?: V3PositionView }) => {
    // Never from under a send: the form that asked for it is the one that says how it ended.
    if (formBusy.current) bringIntoView(form.current, { block: 'start' });
    else setStart((was) => ({ ...next, n: was.n + 1 }));
  }, []);
  useEffect(() => {
    settle.current = (landed) => {
      send.reset();
      after();
      if (landed) {
        toast.success('Your last one went through', { description: 'It only took longer than usual to confirm.' });
        // Its amounts are spent: the form starts empty, not one hold away from the same again.
        setStart((was) => ({ task: was.task, pool: was.pool, n: was.n + 1 }));
      } else toast.error('Your last one was refused on chain', { description: 'Nothing moved but the network fee.' });
    };
  });
  const addTo = useCallback((pool: V3Pool) => pick({ task: 'add', pool }), [pick]);
  useEffect(() => {
    if (start.n > 0) bringIntoView(form.current, { block: 'start' });
  }, [start.n]);
  const read = state.status === 'unread' ? { ok: false as const } : positions;
  // A position as it was last read, so its amounts and fees are the ones on screen below.
  const onPosition = start.position && ((read?.ok && read.positions.find((p) => p.tokenId === start.position!.tokenId)) || start.position);
  const tasks = TASKS.filter((t) => t.id !== 'open' || venue.poolOpener);

  const body =
    start.task === 'open' && venue.poolOpener ? (
      <OpenPoolCard key={key} venue={venue} opener={venue.poolOpener} pools={pools} send={formSend} onAdd={addTo} onDone={after} />
    ) : start.task === 'remove' ? (
      <TakeOutForm key={key} venue={venue} read={read} pick={start.position} send={formSend} onDone={after} />
    ) : state.status === 'loading' ? (
      <p role="status">Reading our pools…</p>
    ) : !pools ? (
      <Tell tone="warn" short="Pools not read: nothing to add to yet"><p>Our pools could not be read just now. This page asks again every 30 seconds.</p></Tell>
    ) : pools.length === 0 && !start.pool ? (
      <p role="status">{venue.poolOpener ? 'No pools are open yet. Open the first one.' : 'No pools are open yet.'}</p>
    ) : (
      <AddForm
        key={key} venue={venue} pools={pools} pick={start.pool} position={onPosition || undefined} send={formSend} onDone={after}
        onNewPosition={start.position ? () => setStart((was) => ({ task: 'add', pool: was.position?.pool, n: was.n + 1 })) : undefined}
      />
    );

  return (
    <div className="flex flex-col gap-4" data-testid="lp-section">
      {/* How a provider earns and what the venue takes, in view. */}
      <p data-testid="lp-earn-line" className="px-1 text-white/85 text-[13px] leading-snug">
        You earn fees while the price is in your range. {venueLine(pools)}
      </p>
      <SheetCard title="Start here" id={onSheet ? 'provide' : undefined} sectionRef={form} art={<CardArt pageId="liquidity-tab" idx={0} />}>
        <div className="space-y-3">
          <div data-testid="lp-tasks">
            <div className="flex gap-2" role="group" aria-label="What do you want to do?">
              {tasks.map((t, i) => (
                <button
                  key={t.id} type="button" data-n={'ABC'[i]} aria-pressed={start.task === t.id}
                  className={`${start.task === t.id ? 'btn-primary' : 'btn-secondary'} flex-1 min-w-0 min-h-[48px] px-2 text-[13px] leading-tight`}
                  onClick={() => !busy && start.task !== t.id && setStart((was) => ({ task: t.id, n: was.n }))}
                >
                  {t.label}
                </button>
              ))}
            </div>
          </div>
          {unsure && (
            <div role="alert" className="space-y-2" data-testid="hyperevm-unsure">
              <Tell tone="warn" short="Not confirmed yet: it may still land">
                <p>Sending it again could do it twice, so the buttons stay off until the chain answers. This page keeps looking.</p>
                {unsure.hash && (
                  <p>
                    <a className="underline underline-offset-2" href={hyperEvmTxUrl(unsure.hash)} target="_blank" rel="noopener noreferrer">See it on HyperEVMScan</a>
                  </p>
                )}
              </Tell>
              <button type="button" className="btn-secondary min-h-[44px] px-4 text-[13px]" onClick={() => { send.reset(); after(); }}>
                I checked: it did not go through
              </button>
            </div>
          )}
          {body}
        </div>
      </SheetCard>
      <Positions
        venue={venue} read={read} send={sendFor} onDone={after}
        onAdd={(position) => pick({ task: 'add', position })}
        onOut={(position) => pick({ task: 'remove', position })}
      />
      <PoolList venue={venue} state={state} onSheet={onSheet} onAdd={addTo} />
    </div>
  );
}
