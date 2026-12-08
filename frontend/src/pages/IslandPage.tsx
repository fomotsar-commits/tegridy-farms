import { lazy, Suspense, useState } from 'react';
import { Link } from 'react-router-dom';
import { usePageTitle } from '../hooks/usePageTitle';
import { ISLAND_SECTION } from '../lib/navConfig';
import { VENUE } from '../lib/arrival';
import { FlamesBoard } from '../components/FlamesBoard';
import { PageArtBackdrop } from '../components/PageArtBackdrop';
import { CardArt } from '../components/ui/CardArt';
import { IslandSoundLinks } from '../components/IslandSound';
import { VenueCards } from '../components/VenueCards';

/**
 * The four-piece arrival film, on demand.
 *
 * Lazy on purpose: AppLoader and its eight phase modules and three fx modules are
 * ~93 KB, and PERF-16 went to real trouble to keep them out of the entry chunk.
 * Importing it eagerly here would put the whole intro into the Island lobby's
 * chunk instead, which is the same mistake wearing a different hat.
 */
const ArrivalFilm = lazy(() =>
  import('../components/loader/AppLoader').then((m) => ({ default: m.AppLoader })),
);

/**
 * IslandPage — the lobby behind the "Island" word.
 *
 * ⚠️ THE ONE SECTION THAT IS NOT A SectionHost, and the reason is structural
 * rather than aesthetic. Every other section's items are pages with no tab bar
 * of their own, so a strip above them is free. Island's are not: /community
 * and /tokenomics (StatsPage) EACH already own a tab strip, and a route renders exactly one — the same constraint the old Stats
 * section's comment was written about. A strip here would either nest two bars
 * or force three hosts to give theirs up.
 *
 * /nakamigos settles it independently: App.tsx mounts `nakamigos/*` OUTSIDE
 * AppLayout, as its own route tree, so it could never render inside a host's
 * panel at all.
 *
 * So: cards, one per door. A tab strip is for switching between sibling views of
 * ONE subject; this is five different subjects that share a place. The cards say
 * that, and every destination keeps the strip it already had.
 *
 * THE LIST IS NOT RE-TYPED HERE. It is `ISLAND_SECTION.items` minus this page
 * itself, so a destination cannot be added to the nav and forgotten on the
 * lobby, and the gating is honoured once. The
 * blurbs are keyed by route — an entry with no blurb still renders, with its
 * label alone, rather than vanishing.
 */

/** One line per door: what is actually behind it. Keyed by route. */
const BLURB: Record<string, string> = {
  '/city': 'The whole island at night, every building wearing its art.',
  '/gallery': 'Every piece, and the artists behind them.',
  '/community': 'Grants, bounties and the votes that direct them.',
  '/tokenomics': 'Supply, the treasury, lifetime fees, and your own tax reports.',
};

/**
 * Each door's own art surface, keyed by route so a door leaving the lobby cannot hand
 * its picture to the next one. island idx 4 was the Venue Score door, deleted
 * 2026-10-15 (island item 4); keyed by position, Treasury & numbers would have
 * inherited its art. idx 2 was the Marketplace door, which left the nav with the
 * home and the metadata on 2026-10-24. A door with no entry reuses a registered surface.
 */
const DOOR_ART: Record<string, number> = { '/city': 6, '/gallery': 1, '/community': 3, '/tokenomics': 5 };
const DOOR_ART_SLOTS = Object.values(DOOR_ART);

export default function IslandPage() {
  usePageTitle('The island', `${VENUE.tagline}. The gallery, the community and the numbers.`);

  // Drop the lobby's own entry — a card linking to the page you are standing on
  // is a dead click. Keyed on the section's OWN hub rather than the literal
  // '/island': navConfig.test.ts pins `hub === items[0].to`, so this is exactly
  // "the lobby itself" for any future value of that route, and it makes the
  // "not re-typed here" claim above literally true.
  const doors = ISLAND_SECTION.items.filter((i) => i.to !== ISLAND_SECTION.hub);

  // The arrival film, mounted only when somebody asks for it. It clears itself
  // through onComplete, which the loader fires on its own exit or on Escape.
  const [watching, setWatching] = useState(false);

  return (
    <>
    <PageArtBackdrop pageId="island" />
    {/* The home's column (page-column), not 900px: the three cards below sit side by side as
        they do on the home, and a third of 900px is narrower than a phone. */}
    <div className="relative z-10 mx-auto w-full page-column px-4 md:px-6 py-8 sm:py-10">
      <header className="mb-7">
        <p className="text-[11px] uppercase tracking-wider label-pill mb-2" style={{ color: 'var(--color-kyle)' }}>
          Jungle Bay Island
        </p>
        <h1 className="heading-luxury text-3xl md:text-4xl text-white leading-tight mb-3">
          The island
        </h1>
        <p className="text-white/75 text-[14px] md:text-[15px] leading-relaxed max-w-[62ch]">
          The place itself: its art, its people and its money.
        </p>
      </header>

      {/* The home's three cards, swap, lock BAYLA and add SOL + BAYLA (owner, 2026-10-19: "we had
          put the three modules on the homepage ... lets put them there again"). The same row
          as the home's, with its one Solana connection (lib/routeVoice.ts hasMixedSolanaSection). */}
      <div className="mb-6">
        <VenueCards />
      </div>

      {/* WAVE SEVEN, element G: the lobby OPENS with the board. Twenty-five rows here
          rather than the home's five, because someone who walked to /island came
          looking for the island itself, not for a taste of it. It unmounts itself when
          the island's board is off, so the five door cards below are never left
          hanging under an empty heading. */}
      <FlamesBoard limit={25} />

      {/* WAVE SEVEN, elements G and A, and answer ten, ruling 1: THE FILM'S HOME,
          AND NOW ITS ONLY ONE. Element A shortened the arrival to a one-piece
          curtain; answer ten took that curtain off every route, so the venue
          opens straight to the page. The full four-piece film — the void, the
          gallery, the shatter, the vortex, the wordmark forming and the crack on
          the way out — is not cut; it lives here and nowhere else, for somebody
          who came to the island to look at it. The art is re-homed, never removed.

          Lazy, so the ~93 KB of choreography is fetched only by a visitor who
          actually asks for it. Nothing on this page pays for it otherwise. */}
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2 mb-5 text-[13px]">
        <Link
          to="/#hall"
          data-fx-magnet=""
          data-fx-sheen=""
          className="underline underline-offset-4 text-white/70 hover:text-white transition-colors"
        >
          The bungalows
        </Link>
        <button
          type="button"
          onClick={() => setWatching(true)}
          data-fx-magnet=""
          data-fx-sheen=""
          className="underline underline-offset-4 transition-colors hover:brightness-125"
          style={{ color: 'var(--color-kyle)' }}
        >
          Watch the arrival
        </button>
      </div>

      {watching && (
        <Suspense fallback={null}>
          <ArrivalFilm onComplete={() => setWatching(false)} />
        </Suspense>
      )}

      {/* One art surface per door (island idx 1 up), registered in
          lib/artSurfaces.ts so a studio can place each. These were bare glass
          on purpose until 2026-10-03, to save the lobby a registration; the
          owner then asked for art on every card of every tab. Keyed by route
          (DOOR_ART); a door added to the nav reuses a registered surface rather
          than rendering one no studio lists. */}
      {/* FX (styles/fx-island.css): the doors arrive one after another as they scroll in, each keeping
          its glass card's glow; a door leans toward the pointer, and a ring of light runs round its
          edge while it is under the pointer or the keyboard. */}
      <div className="fx-stagger fx-island-doors grid grid-cols-1 sm:grid-cols-2 gap-3">
        {doors.map((door, i) => (
          <Link
            key={door.to}
            to={door.to}
            data-fx-magnet=""
            className="glass-card relative isolate rounded-2xl min-h-[112px] flex flex-col justify-center p-4 transition-all hover:brightness-125"
          >
            <CardArt pageId="island" idx={DOOR_ART[door.to] ?? DOOR_ART_SLOTS[i % DOOR_ART_SLOTS.length]!} />
            <span className="flex items-center gap-2">
              <span className="text-white text-[15px] font-semibold">{door.label}</span>
              {door.soon && (
                <span className="rounded-full bg-amber-500/20 text-amber-300 border border-amber-500/30 text-[9px] font-semibold leading-none px-1.5 py-0.5 uppercase tracking-wide">
                  Soon
                </span>
              )}
            </span>
            {BLURB[door.to] && (
              <span className="mt-1 text-white/65 text-[12.5px] leading-relaxed">{BLURB[door.to]}</span>
            )}
            <span aria-hidden="true" className="fx-island-ring" />
          </Link>
        ))}
      </div>

      <p className="mt-6 text-white/60 text-[12px]">
        sound of the island · <IslandSoundLinks />
      </p>
    </div>
    </>
  );
}
