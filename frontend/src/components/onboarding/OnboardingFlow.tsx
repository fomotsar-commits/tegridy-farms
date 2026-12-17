// The guided first-run flow, at its own route.
//
// A ROUTE, NOT A SECOND MODAL. The existing first-visit modal
// (components/ui/OnboardingModal) is a dismissible hello over the hero; it is deliberately
// non-blocking and it always will be, because a four-step gate in front of the value prop
// leaks the funnel. This is the destination that hello can point at: a page a newcomer can
// come back to, link to, and read without a wallet — and the only place the funding wall is
// addressed at all.
//
// It renders no figure of its own. Every number a user acts on comes from the page that
// reads it on-chain, and every destination comes from onboardingSteps(), which is built
// from the same gates those pages read. Neither is a stylistic choice: this is the surface
// a first-time visitor takes literally.

import { useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { useAccount } from 'wagmi';
import { usePageTitle } from '../../hooks/usePageTitle';
import { VENUE } from '../../lib/arrival';
import { fxMorph, fxTier } from '../../lib/fx';
import { FxLight } from '../fx';
import { PageArtBackdrop } from '../PageArtBackdrop';
import { CardArt } from '../ui/CardArt';
import { Tell } from '../ui/Tell';
import { FiatOnrampPanel } from './FiatOnrampPanel';
import { onboardingSteps } from './onboardingSteps';

export default function OnboardingFlow() {
  usePageTitle(
    'Start here',
    `What ${VENUE.name} is, what can go wrong, how to get funds in, and the one thing to do first.`,
  );

  const steps = useMemo(() => onboardingSteps(), []);
  const [index, setIndex] = useState(0);
  const { address } = useAccount();

  // A step change turns the card like a page (lib/fx fxMorph): the title and the count roll, the
  // card is drawn across from the side it comes from (styles/fx-ui-kit.css §7). The change itself is
  // the same setIndex as before; this page moves no funds and signs nothing, so no money form reads
  // it back. The mark on the root scopes the transition names to this page's own morph, so another
  // surface's transition (a sheet, the menu) never lifts the card above it. Reduced motion: no
  // mark, and fxMorph is the plain update.
  const morphRef = useRef<HTMLDivElement>(null);
  const morphTimer = useRef(0);
  const morphStep = (dir: 'next' | 'back', update: (i: number) => number) => {
    const root = morphRef.current;
    if (root && fxTier() !== 'off') {
      root.setAttribute('data-fx-ui-kit-morph', dir);
      window.clearTimeout(morphTimer.current);
      morphTimer.current = window.setTimeout(() => root.removeAttribute('data-fx-ui-kit-morph'), 900);
    }
    fxMorph(() => setIndex(update));
  };

  // Clamped on read, never corrected in an effect: the step list is built from live gates,
  // so it can be shorter on a deployment where surfaces are re-gated, and a held index past
  // the end must render the last step rather than nothing.
  const current = Math.min(Math.max(index, 0), steps.length - 1);
  const step = steps[current];
  if (!step) return null;

  const isLast = current === steps.length - 1;

  return (
    <>
      <PageArtBackdrop pageId="onboarding" />
      <div ref={morphRef} className="relative z-10 max-w-3xl mx-auto px-4 py-10">
        <div className="mb-6">
          {/* A hairline in the reading line's colours draws in under the title (styles/fx-ui-kit.css §7). */}
          <h1 className="text-2xl font-bold text-white" data-fx-ui-kit-title="">Start here</h1>
          {/* WAVE SEVEN, element B: the venue's four-sentence self-description used
              to be the third paragraph of the arrival hero, where it sat between
              the hook and the instrument and pushed the number below the fold. The
              hero keeps three lines now; this is where the paragraph LANDS, so it
              is moved rather than deleted. It is still the only place the venue
              describes itself at length, and /start is the page a newcomer can
              come back to and read without a wallet. */}
          <p className="text-white/75 text-[13.5px] leading-relaxed mt-3 max-w-2xl">
            {VENUE.heroCopy}
          </p>
          <p className="text-white/50 text-xs mt-3" data-fx-ui-kit-count="">
            Step {current + 1} of {steps.length}
          </p>
        </div>

        <div className="relative isolate rounded-2xl border border-white/10 bg-black/25 p-6" data-fx-ui-kit-step="">
          <CardArt pageId="onboarding" idx={5} />
          {/* Live light over the card's art and its scrim, under its words, screen-blended
              (components/fx/FxLight.tsx): the page's second and last (PageArtBackdrop holds the first). */}
          <span aria-hidden="true" className="pointer-events-none absolute inset-0 -z-[5] overflow-hidden rounded-[inherit] mix-blend-screen">
            <FxLight variant="fill" strength={0.42} />
          </span>
          <h2 className="text-white font-semibold text-lg mb-3" data-fx-ui-kit-step-title="">{step.title}</h2>
          <div className="space-y-3">
            {step.body.map((paragraph) => (
              <p key={paragraph.slice(0, 40)} className="text-white/70 text-[13px] leading-relaxed">
                {paragraph}
              </p>
            ))}
          </div>

          {step.showOnramp && (
            <div className="mt-5">
              <FiatOnrampPanel walletAddress={address} />
            </div>
          )}

          {step.actions.length > 0 && (
            <div className="fx-stagger mt-5 grid gap-2 sm:grid-cols-2">
              {step.actions.map((surface) => (
                <Link
                  key={surface.id}
                  to={surface.route}
                  data-fx-magnet=""
                  data-fx-sheen=""
                  className="rounded-xl border border-white/12 bg-black/20 px-4 py-3 hover:border-emerald-400/40 transition-colors"
                >
                  <span className="block text-white/90 text-[13px] font-semibold">{surface.label}</span>
                  <span className="block text-white/50 text-[11px] mt-0.5 leading-relaxed">{surface.blurb}</span>
                </Link>
              ))}
            </div>
          )}
        </div>

        <div className="flex justify-between items-center mt-5">
          <button
            type="button"
            onClick={() => morphStep('back', (i) => Math.max(0, i - 1))}
            disabled={current === 0}
            className="btn-secondary px-4 py-2 text-[13px] disabled:opacity-30 disabled:cursor-not-allowed"
          >
            Back
          </button>
          {isLast ? (
            <Link to="/" data-fx-magnet="" data-fx-sheen="" className="btn-secondary px-4 py-2 text-[13px]">
              Done
            </Link>
          ) : (
            <button
              type="button"
              onClick={() => morphStep('next', (i) => Math.min(steps.length - 1, i + 1))}
              className="btn-primary px-5 py-2 text-[13px]"
            >
              Next
            </button>
          )}
        </div>

        <div className="text-white/60 text-[11px] mt-6 leading-relaxed">
          <Tell short="Nothing here moves funds or asks to sign">
            Nothing on this page moves funds or asks you to sign anything. It links to
            surfaces that are running right now; a surface that is switched off is not listed
            here at all, and no timeline is implied for one that is missing.
          </Tell>
        </div>
      </div>
    </>
  );
}
