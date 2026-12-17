import type { ReactNode } from 'react';
import { ArtImg } from '../ArtImg';
import { PoolField } from '../dwg/PoolField';
import { SheetRuler } from '../dwg/SheetRuler';
import { FxLight } from '../fx';
import type { FieldPool } from '../../lib/solana/lp/fieldStore';
import { venueChain, type VenueChain } from '../../lib/sectionChains';
import { PoolNetworks } from './PoolNetworks';

/** No tank is drawn from a registry off Solana: a network's farm is its own list, once it is read. */
const NO_TANKS: readonly FieldPool[] = [];

/**
 * The pools page of a network, drawn as Solana's (pages/PoolsPage.tsx, sheet P-01; its look is
 * styles/dwg-pools.css): the picture behind, the word over the tank farm, the networks, then the
 * page's own cards in `children`, and the title block (owner, 2026-12-15: "homogenous ui across
 * chains … use solana side as reference").
 */
export function PoolsSheet({ chain, sheetNo, children }: { chain: VenueChain; sheetNo: string; children: ReactNode }) {
  return (
    <div className="relative min-h-screen">
      <div className="fixed inset-0 z-0" style={{ background: '#060c1a' }}>
        <ArtImg pageId="swap" idx={0} alt="" loading="lazy" className="w-full h-full object-cover" />
        <div className="absolute inset-0" style={{ background: 'rgba(6,12,26,0.72)' }} />
        {/* Live light over the page's own art and its film, as on sheet P-01 (pages/PoolsPage.tsx): it only
            adds light, and shows most through the lens cut in the hero's film (components/fx/FxLight.tsx). */}
        <FxLight variant="fill" strength={0.55} />
      </div>
      {/* No z-index: it paints over the picture by coming after it, without becoming a stacking context that
          would hold the token picker (z-[100]) under the tab strip (z-30). */}
      <div className="relative max-w-[1120px] mx-auto px-4 md:px-6 pt-8 pb-16">
        <div className="dwg dwg-sheet" data-sheet="P" data-chain={chain}>
          <SheetRuler />
          <PoolField registry={NO_TANKS} />
          <div data-dwg="hero">
            <span className="p01-film" aria-hidden="true" />
            <span className="p01-ring" data-t="FIG. 01" aria-hidden="true" data-fx-pools-aperture="" />
            {/* The lens turns and sends out ripples, from 48rem where it is drawn (styles/fx-pools.css). */}
            <span className="fx-pools-ripple pointer-events-none absolute" aria-hidden="true" />
            <h1 className="dwg-word" data-break="" data-echo="Liquidity pools.">
              Liquidity pools.
            </h1>
            <p className="text-white/85 text-[15px] max-w-xl leading-relaxed min-h-[1lh]">Add two coins. Earn from every trade.</p>
          </div>
          <PoolNetworks active={chain} />
          {children}
          <div className="dwg-title" aria-hidden="true" data-fx-stagger="">
            <div>
              <div className="dwg-tcap" data-cap="Sheet" />
              <div className="dwg-sheetno" data-no={sheetNo} />
            </div>
            <div>
              <div className="dwg-tcap" data-cap="Project" />
              <div className="dwg-tval" data-val="MEMETICS.FINANCE" />
            </div>
            <div>
              <div className="dwg-tcap" data-cap="Network" />
              <div className="dwg-tval" data-val={venueChain(chain).name.toUpperCase()} />
            </div>
            <div>
              <div className="dwg-tcap" data-cap="Drawing" />
              <div className="dwg-tval" data-val="ADD / REMOVE" />
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
