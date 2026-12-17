import { useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { Modal } from '../ui/Modal';
import type { Bungalow, BungalowIdentity } from '../../lib/bungalows';
import { stakePoolMembersOnly } from '../../lib/bungalows';
import { pageArt } from '../../lib/artConfig';
import { fxMorph } from '../../lib/fx';
import { FinePrint } from '../ui/FinePrint';

/**
 * First-visit welcome for a token-first bungalow (Bayla). Replaces the
 * TOWELI-scripted OnboardingModal in bungalow mode — same friendly-intro
 * contract (dismiss any way you like, never a gate, never re-shown), its own
 * storage key per bungalow, and the same shared Modal primitive underneath.
 *
 * Copy rule inherited from every first-touch surface here: no yield claims,
 * nothing "coming soon" with a date. Three steps: who she is, what is live
 * today, what the lighthouse pool will be when it exists.
 * A members-only pool (stakePoolMembersOnly) is not introduced: a welcome cannot
 * tell who its members are, so the last step introduces the lock ladder instead.
 */
export function BungalowOnboarding({
  bungalow,
  invitedOpen = false,
  onInvitedClose,
}: {
  bungalow: Bungalow & { identity: BungalowIdentity };
  /**
   * WAVE SEVEN, element E: this welcome no longer opens itself.
   *
   * It used to greet every first visit to every room, which is precisely the
   * "nothing opens over the page unasked" the wave removes — and the lore card
   * already says most of what it says. The copy is NOT deleted: the room's
   * "About this bungalow" link raises OPEN_BUNGALOW_ABOUT_EVENT, AppLayout
   * holds the flag, and it arrives here. Same shape as the venue welcome's
   * invited mode, so there is one mechanism for "a modal exists only behind a
   * tap" rather than two.
   */
  invitedOpen?: boolean;
  onInvitedClose?: () => void;
}) {
  const storageKey = `tegridy-onboarding-${bungalow.id}-seen`;
  const [step, setStep] = useState(0);
  // Next morphs into the following step a frame later (fxMorph). Each close starts a new visit, so a
  // step change still pending from the last one cannot land after it.
  const visit = useRef(0);

  const open = invitedOpen;

  const close = () => {
    // Still recorded, so nothing about the old first-visit bookkeeping changes
    // for anyone who reads that key; it simply no longer decides whether the
    // modal appears.
    try { localStorage.setItem(storageKey, '1'); } catch { /* private mode */ }
    visit.current += 1;
    setStep(0);
    onInvitedClose?.();
  };

  const membersOnly = stakePoolMembersOnly(bungalow);
  // `short`: the step in a line, in view; its full body one press away (owner, 2026-12-15).
  const steps: { title: string; body: string; short?: string }[] = [
    {
      title: `Welcome to the ${bungalow.name} bungalow`,
      body: `${bungalow.identity.heroCopy}`,
    },
    {
      title: 'Live today',
      short: `Trade ${bungalow.symbol}, scan it, and check any wallet's heat.`,
      body: `Trade ${bungalow.symbol}, scan it on the two-chain scanner, and check any wallet's heat — the island's held-time oracle. Time held is what counts.`,
    },
    membersOnly ? {
      title: 'The lock ladder',
      short: `${bungalow.symbol} stakes on the venue's lock ladder. Rewards shown only if on-chain.`,
      body: `${bungalow.symbol} staking runs on the venue's own lock ladder, and the farm page reads it directly. A dry vault reads as a real zero, so nothing here will ever advertise rewards that are not already on-chain.`,
    } : {
      title: 'The lighthouse pool',
      // Branch on the same registry fact that flips the farm page live —
      // "being built" was still showing in prod after the pool shipped
      // (2026-08-27 audit).
      short: bungalow.stakePool
        ? `${bungalow.symbol} staking is live in the lighthouse pool.`
        : `${bungalow.symbol} staking ships once its pool is funded.`,
      body: bungalow.stakePool
        ? `${bungalow.symbol} staking is live — the lighthouse pool is on-chain and the farm page reads it directly. A dry vault reads as a real zero, so nothing here will ever advertise rewards that are not already on-chain.`
        : `${bungalow.symbol} staking is being built. It ships only when its pool is deployed, verified and funded — a dry pool must read as a real zero, so nothing here will ever advertise rewards that are not already on-chain.`,
    },
  ];
  const isLast = step === steps.length - 1;
  const current = steps[step]!;

  return (
    <Modal open={open} onClose={close} title={current.title} art={pageArt('bungalow-lore', 0).src}>
      {current.short ? (
        <div className="mb-5">
          <p className="text-white/90 text-[13px] leading-relaxed m-0">{current.short}</p>
          <FinePrint summary="More">
            <p className="whitespace-pre-line">{current.body}</p>
          </FinePrint>
        </div>
      ) : (
        <p className="text-white/90 text-[13px] leading-relaxed whitespace-pre-line mb-5">{current.body}</p>
      )}
      <div className="flex items-center justify-between gap-3">
        <div className="flex items-center gap-1.5" aria-label={`Step ${step + 1} of ${steps.length}`}>
          {/* The step you are on breathes (styles/fx-rooms.css). */}
          {steps.map((_, i) => (
            <span key={i} className="fx-rooms-step inline-block w-1.5 h-1.5 rounded-full" data-on={i === step ? '' : undefined}
              style={{ background: i === step ? 'var(--color-kyle, #2D8B4E)' : 'rgba(255,255,255,0.25)' }} />
          ))}
        </div>
        <div className="flex items-center gap-2">
          <button type="button" onClick={close} className="text-white/60 hover:text-white text-[12px] px-3 py-2 min-h-[44px]">
            Skip
          </button>
          {isLast ? (
            <Link to={`/earn/${bungalow.id}`} onClick={close} className="btn-primary px-5 py-2 text-[13px] inline-block text-center">
              {membersOnly ? 'See the ladder' : 'See the lighthouse'}
            </Link>
          ) : (
            // One step melts into the next (lib/fx fxMorph; at once where the browser or the tier has none).
            // Two quick presses land on the last step, never past it.
            <button
              type="button"
              onClick={() => {
                const at = visit.current;
                fxMorph(() => {
                  if (visit.current === at) setStep((s) => Math.min(s + 1, steps.length - 1));
                });
              }}
              className="btn-primary px-5 py-2 text-[13px]"
            >
              Next
            </button>
          )}
        </div>
      </div>
    </Modal>
  );
}
