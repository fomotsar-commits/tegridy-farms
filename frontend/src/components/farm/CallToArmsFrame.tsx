import { useId, type CSSProperties, type ReactNode } from 'react';
import { EDITORIAL_BG, EDITORIAL_GRAIN, EDITORIAL_GREEN, EDITORIAL_INK, HEADING_FONT } from '../../lib/editorial';
import type { VenueBlock } from '../../lib/venuePools';

/**
 * The venue's own pools (VENUE_LADDERS: Call to Arms), drawn apart from the island's list on Earn
 * and on the front page (owner, 2026-12-18: "we need a distinct distinction between bungalows and
 * call to arms"). Never the island's next rows: a frame of its own in its first pool's colour, the
 * pools' shared name as its heading, the line that says they are no bungalows, and no number from the
 * island's schedule. The list inside it is the caller's (`children`), labelled by the heading's id.
 */
export function CallToArmsFrame({ block, heading: Heading = 'h2', className = '', children }: {
  block: VenueBlock;
  /** The heading's element: h2 on Earn; a `p` inside the front page's pool list, which has none. */
  heading?: 'h2' | 'h3' | 'p';
  className?: string;
  children: (headingId: string) => ReactNode;
}) {
  const id = useId();
  const accent = block.rows[0]?.accent ?? EDITORIAL_GREEN;
  return (
    <section
      aria-labelledby={id}
      data-venue-pool-block={block.rows.map((r) => r.id).join(' ')}
      className={`relative isolate border ${className}`}
      style={{ borderColor: accent, background: EDITORIAL_BG, color: EDITORIAL_INK, textShadow: 'none' } satisfies CSSProperties}
    >
      <div aria-hidden="true" className="absolute inset-0 -z-10 pointer-events-none opacity-[0.08] mix-blend-screen" style={{ backgroundImage: EDITORIAL_GRAIN }} />
      <span aria-hidden="true" className="absolute left-0 right-0 top-0 h-[3px]" style={{ background: accent }} />
      <Heading id={id} className="font-black leading-[0.95] tracking-[-0.045em] text-[30px] md:text-[38px] lg:text-[44px]" style={{ ...HEADING_FONT, color: accent }}>
        {block.name}
      </Heading>
      <p className="flex items-center gap-2 mt-2 pb-3 font-mono text-[11px] uppercase tracking-[0.16em] text-[#f5e4b8]/70">
        <span aria-hidden="true" className="w-1.5 h-1.5" style={{ background: accent }} />
        Not a bungalow
      </p>
      {children(id)}
    </section>
  );
}
