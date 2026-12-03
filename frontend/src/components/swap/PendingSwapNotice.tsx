import { getTxUrl } from '../../lib/explorer';
import type { SwapHold } from '../../hooks/useSwapHold';

/**
 * Above a Swap button that is held: the swaps this wallet sent that are not confirmed,
 * where to read each, and the way out. Draws nothing when none is shown.
 */
export function PendingSwapNotice({ hold, chainId, className = '' }: { hold: SwapHold; chainId: number; className?: string }) {
  if (hold.shown.length === 0) return null;
  return (
    <div
      data-testid="swap-pending"
      className={`relative rounded-2xl px-3.5 py-3 text-left space-y-2 ${className}`}
      style={{ background: 'rgba(8,13,28,0.94)', border: '1px solid rgba(255,178,55,0.55)' }}
    >
      <p role="status" className="text-[13px] font-semibold text-amber-200">A swap you sent is not confirmed yet</p>
      <p className="text-[12px] leading-snug text-white/85">Swapping again now could trade twice. Swap stays off until the network answers.</p>
      {hold.look === 'mined' && <p className="text-[12px] leading-snug text-white/75">It is in a block, but its result could not be read yet.</p>}
      {hold.look === 'unread' && <p className="text-[12px] leading-snug text-white/75">The network could not be asked just now.</p>}
      <ul>
        {hold.shown.map((n) => (
          <li key={n.hash} className="flex flex-wrap items-center justify-between gap-x-3">
            <span className="min-w-0 text-[12px] text-white/90 [overflow-wrap:anywhere]">{n.what}</span>
            <a
              href={getTxUrl(chainId, n.hash)}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center min-h-[44px] text-[12px] text-white underline underline-offset-2"
            >
              Check on Explorer
            </a>
          </li>
        ))}
      </ul>
      <button
        type="button"
        onClick={hold.release}
        className="w-full min-h-[44px] rounded-xl px-3 text-[12px] font-semibold text-white"
        style={{ border: '1px solid rgba(255,255,255,0.30)', background: 'rgba(255,255,255,0.08)' }}
      >
        I checked my wallet, let me swap again
      </button>
      <p className="text-[11px] leading-snug text-white/65">That does not cancel it. If it still shows as pending, speed it up or cancel it in your wallet.</p>
    </div>
  );
}
