// The launch door: it reads held time live from the island before anything is signed.
// Exactly three verdict states, WARM / COLD / STALE; no wallet and a read in flight are
// the absence of a question, not a fourth answer. The COLD state renders the HeatCard, so
// a cold builder sees what the door measured in the same words as everywhere else.

import { useCallback, useEffect, useRef, useState } from 'react';
import { m, AnimatePresence } from 'framer-motion';
import { useAccount, useSignMessage } from 'wagmi';
import { meetsHeatFloor } from '../lib/heat/launchGate';
import { heatGateMaxAgeDays, heatLaunchFloor, isHeatGateEnabled } from '../lib/heat/heatGateConfig';
import { gateDecision, printedTier, type GateDecision, type HeatReading } from '../lib/heat/heatOracle';
import type { GateAuditRow } from '../lib/heat/gateAudit';
import { useLastReading } from '../lib/heat/heatStore';
import { HeatCard } from './HeatCard';
import { GateAuditPanel } from './heat/GateAuditPanel';
import { DoorCountdown } from './heat/Countdown';
import { CardArt } from './ui/CardArt';
import { Tell } from './ui/Tell';
import { FinePrint } from './ui/FinePrint';
import { shortenAddress } from '../lib/formatting';

/**
 * The message the wallet signs to prove it is theirs. Signing proves, never spends, and
 * the message says so in the signer's own wallet. No nonce and no server: it only binds
 * the reading on screen to the wallet at the door. Never send it anywhere, and never
 * treat it as authorisation.
 */
export function ownershipMessage(address: string, nowIso: string): string {
  return [
    'Prove this wallet is yours.',
    '',
    'This signature reads your Heat from Jungle Bay Island so the launch door can',
    'answer you. It moves no funds, approves no tokens, and grants no permissions.',
    '',
    `Wallet: ${address}`,
    `Time:   ${nowIso}`,
  ].join('\n');
}

type Phase =
  | { kind: 'no-wallet' }
  | { kind: 'reading' }
  | { kind: 'decided'; decision: GateDecision; audit: GateAuditRow | null; reading: HeatReading | null };

export type LaunchGateProps =
  | {
      rail?: 'ethereum';
      /** Called with the audit row once the wagmi wallet cleared the door AND signed the
       *  ownership proof. `row.id` is the `gate_decision_id` a birth notify carries. */
      onOpen?: (row: GateAuditRow | null) => void;
      /** Shown directly under the door in every state, before anything the door lets through. */
      below?: React.ReactNode;
      children?: React.ReactNode;
    }
  | {
      rail: 'solana';
      /** The connected Solana wallet (base58) or null, read by the page's own wallet hook:
       *  this file never imports @solana/*, so EVM pages never load vendor-solana. */
      wallet: string | null;
      /** The page's connect control, shown while no Solana wallet is connected. */
      connect?: React.ReactNode;
      /** Shown directly under the door in every state, before anything the door lets through. */
      below?: React.ReactNode;
      /** For a page where no launch can be made: the sentence that says so. The door then
       *  shows the reading and that sentence, gives no verdict, and lets nothing through. */
      launchingOff?: string;
      children?: React.ReactNode;
    };

/** The same rule on both rails; only the wallet it reads and the proof step differ. */
export function LaunchGate(props: LaunchGateProps) {
  if (props.rail === 'solana') {
    return (
      <Door
        rail="solana"
        address={props.wallet ?? undefined}
        connect={props.connect}
        below={props.below}
        launchingOff={props.launchingOff}
      >
        {props.children}
      </Door>
    );
  }
  return (
    <EthereumDoor onOpen={props.onOpen} below={props.below}>
      {props.children}
    </EthereumDoor>
  );
}

function EthereumDoor({
  onOpen,
  below,
  children,
}: {
  onOpen?: (row: GateAuditRow | null) => void;
  below?: React.ReactNode;
  children?: React.ReactNode;
}) {
  const { address } = useAccount();
  const { signMessageAsync } = useSignMessage();
  const signProof = useCallback((message: string) => signMessageAsync({ message }), [signMessageAsync]);
  return (
    <Door rail="ethereum" address={address} signProof={signProof} onOpen={onOpen} below={below}>
      {children}
    </Door>
  );
}

interface DoorProps {
  rail: 'ethereum' | 'solana';
  address: string | undefined;
  /** Ethereum only: the ownership proof. The Solana door asks for no sign-message: the
   *  launch transaction is signed by this same wallet, and that signature proves it. */
  signProof?: (message: string) => Promise<unknown>;
  onOpen?: (row: GateAuditRow | null) => void;
  connect?: React.ReactNode;
  below?: React.ReactNode;
  launchingOff?: string;
  children?: React.ReactNode;
}

function Door({ rail, address, signProof, onOpen, connect, below, launchingOff, children }: DoorProps) {
  const [phase, setPhase] = useState<Phase>({ kind: 'no-wallet' });
  // The wallet this tab read last (connected or pasted; a stranger's shared read stays on its
  // card, HeatCard.tsx), which Bayla's line speaks from too: with no wallet at the door, the
  // countdown counts from it. Its freshness is judged at the moment the door opened: a render
  // may not read the clock, and a seven-day window does not move within one visit.
  const last = useLastReading();
  const [openedAt] = useState(() => Math.floor(Date.now() / 1000));
  const [proving, setProving] = useState(false);
  const [proveError, setProveError] = useState<string | null>(null);
  const reqRef = useRef(0);

  const read = useCallback(async () => {
    if (!address) {
      setPhase({ kind: 'no-wallet' });
      return;
    }
    const seq = ++reqRef.current;
    setPhase({ kind: 'reading' });
    // `meetsHeatFloor` never throws for an unreachable oracle — it returns STALE with a
    // reason. So there is no try/catch here by design, and no path where a thrown error
    // could leave the door in an undefined state.
    const { decision, audit, reading } = await meetsHeatFloor(address);
    if (seq === reqRef.current) setPhase({ kind: 'decided', decision, audit, reading });
  }, [address]);

  // Re-read whenever the connected wallet changes.
  //
  // The ownership proof is keyed on the ADDRESS rather than reset by an effect: a verdict
  // and a signature belong to one account, and clearing them in an effect body would mean
  // one render in which the previous account's `proved` is still true against the new
  // account's reading. Deriving it makes that window impossible.
  const [provedFor, setProvedFor] = useState<string | null>(null);
  const proved = !!address && provedFor === address;

  useEffect(() => {
    void read();
  }, [read]);

  const prove = useCallback(async () => {
    if (!address || !signProof) return;
    setProving(true);
    setProveError(null);
    try {
      await signProof(ownershipMessage(address, new Date().toISOString()));
      setProvedFor(address);
      if (phase.kind === 'decided') onOpen?.(phase.audit);
    } catch {
      // Rejecting the signature is a normal thing to do, not an error state to shout at.
      setProveError('Not signed, so the lane stays shut. Nothing was sent and nothing was spent.');
    } finally {
      setProving(false);
    }
  }, [address, signProof, phase, onOpen]);

  if (phase.kind === 'no-wallet' && !address) {
    // The countdown's words at a door with no wallet (island answer twenty-five, screen 2), for
    // the wallet this tab read last when it reads under the floor. With nothing read there is no
    // clock to show yet: Bayla's line asks for a read, and the field below takes one. A page
    // where no launch can be made gives no verdict, so it draws no countdown either.
    const counts =
      !launchingOff &&
      last !== null &&
      gateDecision(last.address, last, openedAt, heatLaunchFloor(), heatGateMaxAgeDays()).state === 'COLD';
    return (
      <>
        {counts && last && <DoorCountdown reading={last} />}
        <Frame>
          <Title>Who may plant</Title>
          <div className="text-[13px] text-white/60 leading-relaxed">
            <p className="m-0">
              The lane reads your <strong className="text-white/85">held time</strong>, live.{' '}
              {rail === 'solana'
                ? launchingOff
                  ? 'Connect a Solana wallet, or read any address.'
                  : 'Connect the Solana wallet that will sign, or read any address.'
                : 'Connect the Ethereum wallet that carries it, or read any address.'}
            </p>
            {rail === 'solana' && (
              <FinePrint summary="One person, every wallet">
                <p className="m-0">
                  One person, every wallet. Link Ethereum and Base, link Solana, and the
                  island reads you whole.
                </p>
              </FinePrint>
            )}
          </div>
          {connect && <div className="mt-3">{connect}</div>}

          {/* The card reads a pasted address, as VenueHero mounts it. It reads; it does not
              open: the lane opens for the connected wallet, and the launch call re-reads
              that wallet at submit. The wallet fill asks the door's own network only. The
              Solana door never reads the Ethereum wallet, so an empty draft also keeps the
              connected one out of the field. With launching off there is no "can launch" line. */}
          <div className="mt-4 pt-4" style={{ borderTop: '1px solid rgba(255,255,255,0.08)' }}>
            <HeatCard
              variant="embedded"
              showEligibility={!launchingOff}
              countdown={false}
              initialDraft={rail === 'solana' ? '' : null}
              fillFrom={rail}
            />
            {!launchingOff && rail === 'solana' ? (
              <Tell className="mt-3" short="A reading is not a key.">
                A reading is not a key. The lane opens for the connected wallet, and the launch reads it again before anything is signed.
              </Tell>
            ) : (
              <p className="text-[12px] text-white/45 mt-3">
                {launchingOff
                  ? `A reading is not a key. ${launchingOff}`
                  : 'A reading is not a key. The lane opens for a wallet that signs.'}
              </p>
            )}
          </div>
        </Frame>
        {below}
      </>
    );
  }

  // A wallet whose read has not started yet is being read: its effect starts the read after
  // this render, and the door never shows a connected wallet the no-wallet door, even for a frame.
  if (phase.kind === 'reading' || phase.kind === 'no-wallet') {
    return (
      <>
        <Frame>
          <Title>Who may plant</Title>
          <p className="text-[13px] text-white/55 animate-pulse">Reading {shortenAddress(address ?? '', 6)} against the island&apos;s instrument…</p>
          {/* While the door reads, a band of light crosses its art, under the words (styles/fx-launch-hub.css). */}
          <span aria-hidden="true" className="fx-launch-hub-scan pointer-events-none absolute inset-0 overflow-hidden rounded-[inherit]" />
        </Frame>
        {below}
      </>
    );
  }

  const { decision } = phase;
  // A verdict opens the lane only for the wallet it was read for, never for the one
  // that replaced it before the re-read lands. Solana has no proof step (see DoorProps).
  // Dialled off, the door only informs on both rails: the lane stays open whatever the
  // reading, as the note below says, and the call at submit reads the wallet again.
  // With launching off there is no lane, so nothing opens it.
  const forThisWallet = decision.address === address;
  const verdictOpens = rail === 'solana' ? decision.state === 'WARM' : decision.state === 'WARM' && proved;
  const open = !launchingOff && forThisWallet && (verdictOpens || !isHeatGateEnabled());

  const door = (
    <Frame state={decision.state}>
      <div className="flex flex-wrap items-baseline justify-between gap-2 mb-2">
        <Title>Who may plant</Title>
        <StateChip key={decision.state} state={decision.state} />
      </div>

      <AnimatePresence mode="wait">
        {/* ── WARM ───────────────────────────────────────────────────────────── */}
        {decision.state === 'WARM' && (
          <m.div key="warm" initial={{ opacity: 0, y: 4 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0 }}>
            {/* `detail` ends "The launch lane is open."; with launching off only the reading is said. */}
            <p className="text-[13px] text-white/75 leading-relaxed mb-3">
              {launchingOff ? `This wallet reads ${decision.degrees?.toFixed(2)}°${printedTier(decision.tier) ? ` (${printedTier(decision.tier)})` : ''}.` : decision.detail}
            </p>
            {!signProof ? null : !proved ? (
              <>
                <button onClick={() => void prove()} disabled={proving} className="btn-primary px-5 py-2 text-[13px] disabled:opacity-40">
                  {proving ? 'Waiting for your wallet…' : 'Prove this wallet is yours'}
                </button>
                <p className="text-[11px] text-white/40 mt-2 leading-relaxed">
                  A signature, not a transaction: moves nothing, costs nothing.
                </p>
                {proveError && <p className="text-[11.5px] mt-2" style={{ color: '#fca5a5' }}>{proveError}</p>}
              </>
            ) : (
              <p className="text-[12.5px] fx-launch-hub-lane" style={{ color: 'var(--color-kyle)' }}>
                ✓ The launch lane is open.
              </p>
            )}
          </m.div>
        )}

        {/* ── COLD ───────────────────────────────────────────────────────────── */}
        {decision.state === 'COLD' && (
          <m.div key="cold" initial={{ opacity: 0, y: 4 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0 }}>
            <p className="text-[13px] text-white/75 leading-relaxed mb-3">{decision.detail}</p>
            {/* The wallet sees ITS OWN reading, in the same card as everywhere else.
                Pinned to the connected address: the door is not a lookup tool. */}
            <div className="rounded-xl p-4" style={{ background: 'rgba(0,0,0,0.35)', border: '1px solid var(--color-purple-25)' }}>
              <HeatCard address={decision.address} variant="embedded" showEligibility={false} />
            </div>
            {/* What size does to a day is the island's to say (How heat is earned); the door
                says the countdown's line above, "Nobody can buy last year." */}
            <Tell className="mt-3" short="Only time held counts. Nobody decides by hand.">
              Warmth is held time. It accrues by holding tokens the island measures and holding them
              across time. Nobody approves this by hand and there is nobody to ask: the door reads the
              instrument, and so can you.
            </Tell>
            {/* The denied wallet is standing HERE, so the record of what it was denied on
                lives here too — collapsed, because the reading above is the answer and
                the ledger is the working. */}
            <GateAuditPanel address={decision.address} onReRead={() => void read()} />
          </m.div>
        )}

        {/* ── STALE ──────────────────────────────────────────────────────────── */}
        {decision.state === 'STALE' && (
          <m.div key="stale" initial={{ opacity: 0, y: 4 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0 }}>
            <p className="text-[13px] text-white/75 leading-relaxed mb-3">{decision.detail}</p>
            <button onClick={() => void read()} className="btn-secondary px-4 py-1.5 text-[12.5px]">
              Read again
            </button>
            <Tell className="mt-2" short="Nothing to judge on. No verdict recorded against you.">
              The door is shut because it has nothing it is allowed to judge on, not because of
              anything about this wallet. No verdict has been recorded against you.
            </Tell>
            {/* No `onReRead` here: "Read again" is already the primary control above, and a
                second button doing the identical thing invites the reader to think one of
                them does something else. */}
            <GateAuditPanel address={decision.address} />
          </m.div>
        )}
      </AnimatePresence>

      {/* The gate is ADVISORY: both rails sign client-side. Say so where a launcher reads it.
          With launching off there is no launcher: the door ends on the page's sentence. */}
      {launchingOff ? (
        <p className="text-[13px] text-white/75 leading-relaxed mt-3">{launchingOff}</p>
      ) : (
        !isHeatGateEnabled() && (
          <Tell className="mt-3" short="Denial is off: the lane stays open">
            Denial is currently dialled off, so the reading above is shown for information and the lane
            stays open either way.
          </Tell>
        )
      )}
    </Frame>
  );
  // Both rails: the lane sits below the door and its lines as its own card, full width
  // on a phone, so the order there is door, lines, form. A COLD verdict for this wallet also
  // draws the countdown on its own reading, which the launch hub lifts to the page's top.
  const counts = decision.state === 'COLD' && forThisWallet && !launchingOff;
  return (
    <>
      {counts && phase.reading && <DoorCountdown reading={phase.reading} />}
      {door}
      {below}
      {open && children}
    </>
  );
}

function Frame({ children, state }: { children: React.ReactNode; state?: GateDecision['state'] }) {
  const border =
    state === 'WARM' ? 'var(--color-kyle-40)' : state === 'STALE' ? 'rgba(234,179,8,0.35)' : 'var(--color-purple-40)';
  return (
    // A named region, not a bare div: the door is a distinct landmark on a page whose
    // main content is the wizard, and screen-reader users need to be able to reach the
    // thing that decides whether the wizard leads anywhere.
    <section
      aria-label="Who may plant"
      className="relative isolate rounded-2xl p-5 md:p-6 fx-launch-hub-gate"
      data-fx-launch-hub-state={state}
      style={{ background: 'rgba(6,12,26,0.78)', border: `1px solid ${border}`, backdropFilter: 'blur(10px)', WebkitBackdropFilter: 'blur(10px)' }}
    >
      {/* One surface for the door on every rail and route that mounts it (/launch, /eth-curve, /curve-launch). */}
      <CardArt pageId="launch-gate" idx={0} />
      {/* The verdict's light (styles/fx-launch-hub.css): its edge ignites once in the verdict's
          colour, keyed so a new verdict ignites it again; a warm door's edge carries a slow comet
          of green light on computers, still while the door is in use. Over the art, under the words. */}
      {state && <span key={state} aria-hidden="true" className="fx-launch-hub-edge pointer-events-none absolute inset-0 rounded-[inherit]" />}
      {children}
    </section>
  );
}

function Title({ children }: { children: React.ReactNode }) {
  return <h2 className="heading-luxury text-xl text-white tracking-tight">{children}</h2>;
}

function StateChip({ state }: { state: GateDecision['state'] }) {
  const color = state === 'WARM' ? 'var(--color-kyle)' : state === 'STALE' ? '#fbbf24' : 'rgba(255,255,255,0.55)';
  return (
    <span className="text-[10px] uppercase tracking-[0.16em] fx-launch-hub-verdict" style={{ color }}>
      {state}
    </span>
  );
}
