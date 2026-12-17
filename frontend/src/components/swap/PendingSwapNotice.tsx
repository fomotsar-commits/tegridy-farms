import { getTxUrl } from '../../lib/explorer';
import { formatTimeAgo } from '../../lib/formatting';
import type { SwapHold } from '../../hooks/useSwapHold';
import { Tell } from '../ui/Tell';

/** The surface's own words: a swap form swaps, an order or a quick buy buys. */
const WORDS = {
  swap: { risk: 'Swapping again now could trade twice.', off: 'Swap', back: 'Swap', verb: 'swap' },
  // A buying surface can hold on a sale sent from the form, so it never says "again" here.
  buy: { risk: 'Buying now could trade twice.', off: 'Buying', back: 'buying', verb: 'buy' },
} as const;
/** Newest first; more than these are counted, and the button answers for them all. */
const ROWS = 3;

/**
 * Above a button that is held: the swaps this wallet sent that are not confirmed, where to
 * read each, and the way out. Draws nothing when none is shown.
 */
export function PendingSwapNotice({ hold, chainId, act = 'swap', className = '' }: { hold: SwapHold; chainId: number; act?: keyof typeof WORDS; className?: string }) {
  if (hold.shown.length === 0 && hold.asked.length === 0) return null;
  const words = WORDS[act];
  const rows = hold.shown.slice(0, ROWS);
  const more = hold.shown.length - rows.length;
  const asked = hold.asked.slice(0, ROWS);
  // Every one of them answered, and none of the answers says whether it went.
  const answered = asked.length > 0 && asked.every((a) => a.unclear);
  const askedShort = answered ? 'Wallet answered unclearly: it may still go through' : 'No answer seen from your wallet';
  const askedWhy = answered
    ? 'Your wallet answered with an error that does not say whether the swap was sent, so it may still go through.'
    : 'We asked your wallet to confirm a swap and have not seen the answer, so we cannot tell whether it was sent.';
  const askedRows = (
    <ul>
      {asked.map((a) => (
        <li key={a.id} className="text-[12px] text-white/90 [overflow-wrap:anywhere] py-1">{`${a.what}, asked ${formatTimeAgo(Math.floor(a.at / 1000))}`}</li>
      ))}
    </ul>
  );
  return (
    <div
      data-testid="swap-pending"
      className={`relative rounded-2xl px-3.5 py-3 text-left space-y-2 ${className}`}
      style={{ background: 'rgba(8,13,28,0.94)', border: '1px solid rgba(255,178,55,0.55)' }}
    >
      <p role="status" className="text-[13px] font-semibold text-amber-200">{rows.length ? 'Your earlier swap is not confirmed yet' : 'Your wallet may have an earlier swap waiting'}</p>
      {rows.length > 0 ? (
        <p className="text-[12px] leading-snug text-white/85">{`${words.risk} ${words.off} stays off until that swap confirms or fails.`}</p>
      ) : (
        <>
          <Tell tone="warn" short={askedShort}>{askedWhy}</Tell>
          <p className="text-[12px] leading-snug text-white/85">{`${words.risk} ${words.off} stays off until you have checked your wallet.`}</p>
        </>
      )}
      {hold.look === 'mined' && (
        <Tell tone="warn" short={`On chain, result not read: check before you ${words.verb} again`}>
          {`It is on chain, but we could not read yet whether it went through. Check it on the explorer before you ${words.verb} again.`}
        </Tell>
      )}
      {hold.look === 'unread' && <p className="text-[12px] leading-snug text-white/75">We could not reach the network just now. We will keep trying.</p>}
      {rows.length > 0 && (
        <ul>
          {rows.map((n) => (
            <li key={n.hash} className="flex flex-wrap items-center justify-between gap-x-3">
              <span className="min-w-0 text-[12px] text-white/90 [overflow-wrap:anywhere]">{`${n.what}, sent ${formatTimeAgo(Math.floor(n.sentAt / 1000))}`}</span>
              <a
                href={getTxUrl(chainId, n.hash)}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center min-h-[44px] text-[12px] text-white underline underline-offset-2"
              >
                View on Explorer
              </a>
            </li>
          ))}
        </ul>
      )}
      {more > 0 && <p className="text-[12px] text-white/75">{`and ${more} more, not listed here`}</p>}
      {rows.length > 0 && asked.length > 0 && (
        <p className="text-[12px] leading-snug text-white/85">{answered ? 'Your wallet also answered a swap with an error that does not say whether it was sent:' : 'We also asked your wallet to confirm a swap and have not seen the answer:'}</p>
      )}
      {asked.length > 0 && askedRows}
      <button
        type="button"
        onClick={hold.release}
        className="w-full min-h-[44px] rounded-xl px-3 text-[12px] font-semibold text-white"
        style={{ border: '1px solid rgba(255,255,255,0.30)', background: 'rgba(255,255,255,0.08)' }}
      >
        {`I checked my wallet, let me ${words.verb} again`}
      </button>
      <div className="text-[11px] leading-snug text-white/65">
        <Tell short={rows.length > 0 ? `Only turns ${words.back} back on: it cancels nothing` : `Only turns ${words.back} back on: answer your wallet first`}>
          {rows.length > 0
            ? `This button only turns ${words.back} back on. It does not cancel that swap. If your wallet still shows it as pending, speed it up or cancel it there first.`
            : `This button only turns ${words.back} back on. If your wallet is still asking about that swap, answer it there first. If you confirmed it, wait until your wallet shows it confirmed before you ${words.verb} again.`}
        </Tell>
      </div>
    </div>
  );
}
