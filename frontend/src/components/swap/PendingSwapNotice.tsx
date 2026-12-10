import { getTxUrl } from '../../lib/explorer';
import { formatTimeAgo } from '../../lib/formatting';
import type { SwapHold } from '../../hooks/useSwapHold';

/** The surface's own words: a swap form swaps, an order or a quick buy buys, a stake form stakes. */
const WORDS = {
  swap: { risk: 'Swapping again now could trade twice.', off: 'Swap', back: 'Swap', verb: 'swap' },
  // A buying surface can hold on a sale sent from the form, so it never says "again" here.
  buy: { risk: 'Buying now could trade twice.', off: 'Buying', back: 'buying', verb: 'buy' },
  stake: { risk: 'Staking again now could stake twice.', off: 'Staking', back: 'staking', verb: 'stake' },
  zap: { risk: 'Zapping again now could send the money twice.', off: 'Zapping', back: 'zapping', verb: 'zap' },
  trade: { risk: 'Trading now could trade twice.', off: 'Trading', back: 'trading', verb: 'trade' },
  order: { risk: 'Sending an order now could trade twice.', off: 'Sending orders', back: 'sending orders', verb: 'send my orders' },
  pay: { risk: 'Paying now could pay twice.', off: 'Paying', back: 'paying', verb: 'pay' },
  deposit: { risk: 'Depositing now could deposit twice.', off: 'Depositing', back: 'depositing', verb: 'deposit' },
} as const;
/** Newest first; more than these are counted, and the button answers for them all. */
const ROWS = 3;

/**
 * Above a button that is held: the swaps this wallet sent that are not confirmed, where to
 * read each, and the way out. Draws nothing when none is shown.
 */
export function PendingSwapNotice({ hold, chainId, act = 'swap', className = '' }: { hold: SwapHold; chainId: number; act?: keyof typeof WORDS; className?: string }) {
  if (hold.shown.length === 0) return null;
  const words = WORDS[act];
  const rows = hold.shown.slice(0, ROWS);
  const more = hold.shown.length - rows.length;
  return (
    <div
      data-testid="swap-pending"
      className={`relative rounded-2xl px-3.5 py-3 text-left space-y-2 ${className}`}
      style={{ background: 'rgba(8,13,28,0.94)', border: '1px solid rgba(255,178,55,0.55)' }}
    >
      <p role="status" className="text-[13px] font-semibold text-amber-200">{`Your earlier ${hold.noun} is not confirmed yet`}</p>
      <p className="text-[12px] leading-snug text-white/85">{`${words.risk} ${words.off} stays off until that ${hold.noun} confirms or fails.`}</p>
      {hold.look === 'mined' && <p className="text-[12px] leading-snug text-white/75">{`It is on chain, but we could not read yet whether it went through. Check it on the explorer before you ${words.verb} again.`}</p>}
      {hold.look === 'unread' && <p className="text-[12px] leading-snug text-white/75">We could not reach the network just now. We will keep trying.</p>}
      <ul>
        {rows.map((n) => (
          <li key={n.hash} className="flex flex-wrap items-center justify-between gap-x-3">
            <span className="min-w-0 text-[12px] text-white/90 [overflow-wrap:anywhere]">{`${n.what}, sent ${formatTimeAgo(Math.floor(n.sentAt / 1000))}`}</span>
            {n.batch ? (
              // A batch has no hash on any explorer: only the connected wallet knows it.
              <span className="text-[12px] text-white/75">Check your wallet for it</span>
            ) : (
              <a
                href={getTxUrl(chainId, n.hash)}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center min-h-[44px] text-[12px] text-white underline underline-offset-2"
              >
                View on Explorer
              </a>
            )}
          </li>
        ))}
      </ul>
      {more > 0 && <p className="text-[12px] text-white/75">{`and ${more} more, not listed here`}</p>}
      <button
        type="button"
        onClick={hold.release}
        className="w-full min-h-[44px] rounded-xl px-3 text-[12px] font-semibold text-white"
        style={{ border: '1px solid rgba(255,255,255,0.30)', background: 'rgba(255,255,255,0.08)' }}
      >
        {`I checked my wallet, let me ${words.verb} again`}
      </button>
      <p className="text-[11px] leading-snug text-white/65">{`This button only turns ${words.back} back on. It does not cancel that ${hold.noun}. If your wallet still shows it as pending, speed it up or cancel it there first.`}</p>
    </div>
  );
}
