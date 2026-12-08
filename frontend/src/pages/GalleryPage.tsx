import { useState, useCallback, useMemo } from 'react';
import { m } from 'framer-motion';
import { useAccount } from 'wagmi';
import { GALLERY_ORDER, UNIQUE_GALLERY_COUNT } from '../lib/artConfig';
import { getBungalowIdentity } from '../lib/bungalows';
import { ArtLightbox } from '../components/ui/ArtLightbox';
import { CardArt } from '../components/ui/CardArt';
import { FinePrint } from '../components/ui/FinePrint';
import { PageArtBackdrop } from '../components/PageArtBackdrop';
import { safeSetItem } from '../lib/storage';
import { usePageTitle } from '../hooks/usePageTitle';
// R041 + R072: every gallery <img> renders piece.src (from our first-party
// artConfig — trusted local /art and /splash paths, not attacker-controlled
// on-chain metadata) and falls back to PLACEHOLDER_NFT via onError if the
// file is missing. Width/height + decoding="async" reserve layout and keep
// the main thread free. The safeUrl() allowlist (https/ipfs/ar/data:image)
// is for untrusted URIs from on-chain calls and would reject same-origin
// root-relative paths like "/art/sword-of-love.jpg".
import { PLACEHOLDER_NFT } from '../lib/imageSafety';
import { artImgProps } from '../lib/artSrcSet';

function loadUserVotes(address: string | undefined): Record<string, boolean> {
  if (!address) return {};
  try {
    const parsed = JSON.parse(localStorage.getItem(`tegridy_gallery_uv_${address}`) || '{}');
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed as Record<string, boolean>;
  } catch (e) {
    if (import.meta.env.DEV) console.error('Failed to parse user votes', e);
  }
  return {};
}

function useVotes() {
  const { address } = useAccount();
  const [votes, setVotes] = useState<Record<string, number>>(() => {
    try {
      const parsed = JSON.parse(localStorage.getItem('tegridy_gallery_votes') || '{}');
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed;
      return {};
    } catch (e) { if (import.meta.env.DEV) console.error('Failed to parse gallery votes', e); return {}; }
  });
  // R007 Pattern A — store the previous address and reload userVotes during
  // render when it changes. React docs "store info from previous renders".
  const [lastAddress, setLastAddress] = useState<string | undefined>(address);
  const [userVotes, setUserVotes] = useState<Record<string, boolean>>(() => loadUserVotes(address));
  const [voteCooldown, setVoteCooldown] = useState(false);
  if (address !== lastAddress) {
    setLastAddress(address);
    setUserVotes(loadUserVotes(address));
  }

  const vote = useCallback((id: string) => {
    // Require connected wallet — 1 vote per address per piece
    // (#79) Debounce rapid clicks: 800ms cooldown between votes
    if (!address || voteCooldown) return;
    setVoteCooldown(true);
    setTimeout(() => setVoteCooldown(false), 800);
    const alreadyVoted = userVotes[id];
    const newVotes = { ...votes, [id]: Math.max(0, (votes[id] || 0) + (alreadyVoted ? -1 : 1)) };
    const newUserVotes = { ...userVotes, [id]: !alreadyVoted };
    setVotes(newVotes);
    setUserVotes(newUserVotes);
    try {
      safeSetItem('tegridy_gallery_votes', JSON.stringify(newVotes));
      safeSetItem(`tegridy_gallery_uv_${address}`, JSON.stringify(newUserVotes));
    } catch (e) { if (import.meta.env.DEV) console.error('Failed to persist vote', e); }
  }, [address, votes, userVotes, voteCooldown]);

  return { votes, userVotes, vote, voteCooldown };
}

export default function GalleryPage() {
  usePageTitle('Gallery', 'Explore the memetics.finance art collection.');
  const [selectedIndex, setSelectedIndex] = useState<number | null>(null);
  const { isConnected } = useAccount();
  const { votes, userVotes, vote, voteCooldown } = useVotes();

  // Jungle Bay bungalows: in a token-first bungalow (Bayla) her pool hangs as
  // a WING on top of the full classic collection — additive, nothing removed,
  // and the wing pieces get the same lightbox + local votes for free (their
  // ids are distinct in the shared vote store).
  const bungalowIdentity = getBungalowIdentity();
  const collection = useMemo(
    () => (bungalowIdentity?.artPool ? [...bungalowIdentity.artPool, ...GALLERY_ORDER] : GALLERY_ORDER),
    [bungalowIdentity],
  );

  // Fix #1: compute sorted array once, pass it to both the grid and the lightbox
  const sortedPieces = useMemo(
    () => [...collection].sort((a, b) => (votes[b.id] || 0) - (votes[a.id] || 0)),
    [collection, votes],
  );

  return (
    <div className="-mt-14 relative min-h-screen">
      {/* The solid layer is the base. This page was solid colour only until
          2026-10-03, because a backdrop here is always one of the pieces in the
          grid below it; the owner then asked for a placeable background on
          every tab, and a studio pick now decides which piece that is. */}
      <div className="fixed inset-0 z-0" style={{ background: '#060c1a' }} />
      <PageArtBackdrop pageId="gallery" />

      <div className="relative z-10 page-column mx-auto px-4 md:px-6 pt-20 pb-28 md:pb-12">
        <m.div className="mb-8 fx-community-head" initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }}>
          <h1 className="heading-luxury text-2xl md:text-3xl lg:text-4xl text-white tracking-tight mb-1">The Collection</h1>
          <p className="text-white text-[14px]">
            {/* F75: count DISTINCT works — GALLERY_ORDER double-counts the
                .avif+.jpg format pairs; UNIQUE_GALLERY_COUNT exists for this. */}
            {bungalowIdentity?.artPool
              ? `${bungalowIdentity.artPool.length + UNIQUE_GALLERY_COUNT} pieces: the ${bungalowIdentity.name} wing, original hand-drawn island art and the Nakamigos drop`
              : `${UNIQUE_GALLERY_COUNT} pieces: original hand-drawn island art and the Nakamigos drop`}
          </p>
        </m.div>

        <FinePrint summary="About votes" className="mb-2">
          <p>Votes are for fun only, stored locally in your browser and not on-chain.</p>
        </FinePrint>

        {sortedPieces.length === 0 ? (
          <div className="relative isolate rounded-xl p-8 text-center" style={{ background: 'rgba(13, 21, 48, 0.6)', border: '1px solid var(--color-purple-12)' }}>
            <CardArt pageId="gallery" idx={1} />
            <p className="text-white/70 text-[13px]">No gallery pieces available right now.</p>
            <p className="text-white/25 text-[11px] mt-1">Check back soon — new artwork is added regularly.</p>
          </div>
        ) : (
        <div className="columns-1 sm:columns-2 md:columns-3 gap-3 space-y-3">
          {sortedPieces.map((piece, i) => (
            // Fix #3: outer element is a div (not button) to avoid nested buttons
            <m.div key={piece.id} onClick={() => setSelectedIndex(i)}
              role="button" tabIndex={0} aria-label={`View artwork: ${piece.title}`}
              onKeyDown={(e) => {
                // Only act on keys aimed at the card itself. Without this guard,
                // Enter/Space bubbling up from the inner vote button opened the
                // lightbox instead of voting — keyboard users could never vote.
                if (e.target !== e.currentTarget) return;
                if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); setSelectedIndex(i); }
              }}
              className="w-full block relative group cursor-pointer break-inside-avoid rounded-xl overflow-hidden glass-card-animated card-hover fx-community-piece"
              style={{ border: '1px solid var(--color-purple-75)' }}
              data-fx-reveal=""
              initial={{ opacity: 0, y: 12 }} whileInView={{ opacity: 1, y: 0 }}
              viewport={{ once: true }} transition={{ duration: 0.35, delay: (i % 3) * 0.06 }}>
              {/* Fix #7: loading="lazy" on gallery images.
                  R041 + R072: piece.src is a trusted local path from
                  artConfig; onError swaps to PLACEHOLDER_NFT if the file
                  is missing. width/height reserve layout to prevent CLS.
                  decoding="async" keeps the main thread responsive during
                  a column of large images. */}
              <img
                src={piece.src}
                {...artImgProps(piece.src)}
                alt={piece.title}
                width={800}
                height={800}
                decoding="async"
                loading="lazy"
                onError={(e) => { (e.currentTarget as HTMLImageElement).src = PLACEHOLDER_NFT; }}
                className="w-full h-auto transition-transform duration-500 group-hover:scale-[1.03]"
              />
              {/* Light on the piece, under its caption: the pointer's pool and a foil that turns with it,
                  the tap's ring, and the blade that crosses the art as it develops into view
                  (styles/fx-community.css). Decoration only: no pointer, no words. */}
              <span aria-hidden="true" className="fx-community-glint pointer-events-none absolute inset-0" />
              {/* Fix #4: show overlay on focus-within + always visible on mobile */}
              <div className="absolute inset-0 bg-black/0 group-hover:bg-black/35 focus-within:bg-black/35 transition-all duration-300 flex items-end">
                <div className="w-full p-3 opacity-100 md:opacity-0 md:group-hover:opacity-100 focus-within:opacity-100 transition-opacity duration-300"
                  style={{ background: 'linear-gradient(to top, rgba(6,12,26,0.8) 0%, transparent 100%)' }}>
                  <div className="flex items-center justify-between">
                    <div>
                      <p className="text-[12px] font-medium text-white">{piece.title}</p>
                      {piece.description && (
                        <p className="text-white text-[11px] mt-0.5">{piece.description}</p>
                      )}
                    </div>
                    {/* F335 (T7): show the vote count always (social proof) — only
                        the click is gated. Disconnected → the button is disabled
                        with a "connect to vote" hint, so logged-out visitors still
                        see the tally instead of an empty corner. */}
                    <>
                      {/* Fix #5: vote keyed by stable id, Fix #2: voted state visually distinct */}
                      <button onClick={(e) => { e.stopPropagation(); if (isConnected) vote(piece.id); }}
                        disabled={voteCooldown || !isConnected}
                        aria-label={isConnected ? `Vote for ${piece.title}` : `${votes[piece.id] || 0} votes — connect your wallet to vote for ${piece.title}`}
                        title={isConnected ? undefined : 'Connect your wallet to vote'}
                        className={`flex items-center gap-1 px-3 py-2 min-h-[44px] rounded-md text-[11px] font-medium transition-all disabled:opacity-70 ${userVotes[piece.id] ? 'text-purple-400' : 'text-white'}`}
                        style={{ background: 'rgba(0,0,0,0.65)' }}>
                        ▲ {votes[piece.id] || 0}
                      </button>
                      <span className="sr-only">Votes are for fun only. Not verified on-chain.</span>
                    </>
                  </div>
                </div>
              </div>
              {/* The frame's edge: a ring of light runs round it while the piece is under the pointer
                  or has the keyboard's focus. Masked to the edge, so it never lies over the caption. */}
              <span aria-hidden="true" className="fx-community-frame pointer-events-none absolute inset-0" />
            </m.div>
          ))}
        </div>
        )}
      </div>

      {/* Fix #1: pass sortedPieces so lightbox index matches the grid */}
      <ArtLightbox pieces={sortedPieces} selectedIndex={selectedIndex}
        onClose={() => setSelectedIndex(null)} onNavigate={setSelectedIndex} />
    </div>
  );
}
