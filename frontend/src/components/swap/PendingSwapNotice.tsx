import { getTxUrl } from '../../lib/explorer';
import { formatTimeAgo } from '../../lib/formatting';
import type { SwapHold } from '../../hooks/useSwapHold';

/** The surface's own words: a swap form swaps, an order or a quick buy buys, a stake form stakes. */
// One hold serves every surface, so the earlier thing may be another kind: no risk line says "again".
const WORDS = {
  swap: { risk: 'Swapping now could trade twice.', stays: 'Swap stays off', back: 'Swap', verb: 'swap', release: 'let me swap again' },
  buy: { risk: 'Buying now could trade twice.', stays: 'Buying stays off', back: 'buying', verb: 'buy', release: 'let me buy again' },
  stake: { risk: 'Staking now could stake twice.', stays: 'Staking stays off', back: 'staking', verb: 'stake', release: 'let me stake again' },
  zap: { risk: 'Zapping now could send the money twice.', stays: 'Zapping stays off', back: 'zapping', verb: 'zap', release: 'let me zap again' },
  trade: { risk: 'Trading now could trade twice.', stays: 'Trading stays off', back: 'trading', verb: 'trade', release: 'let me trade again' },
  order: { risk: 'Sending an order now could trade twice.', stays: 'Your orders wait', back: 'sending orders', verb: 'send an order', release: 'let my orders send' },
  pay: { risk: 'Paying now could pay twice.', stays: 'Paying stays off', back: 'paying', verb: 'pay', release: 'let me pay again' },
  deposit: { risk: 'Depositing now could deposit twice.', stays: 'Depositing stays off', back: 'depositing', verb: 'deposit', release: 'let me deposit again' },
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
  // A contract wallet's hash the chain has never shown may be a Safe's queue hash: no link leads to it.
  const queued = (n: (typeof hold.shown)[number]) => !!n.queue && n.nonce === null;
  const unanswered = hold.shown.every((n) => n.batch)
    ? 'Your wallet did not answer for it. Check your wallet.'
    : 'We could not reach the network just now. We will keep trying.';
  const allQueued = hold.shown.every(queued);
  const until = allQueued ? "you press the button below: this page cannot see a Safe's queue" : `that ${hold.noun} confirms or fails`;
  const stillThere = allQueued
    ? "If it is still waiting in your Safe's queue, sign it or reject it there first."
    : 'If your wallet still shows it as pending, speed it up or cancel it there first.';
  return (
    <div
      data-testid="swap-pending"
      className={`relative rounded-2xl px-3.5 py-3 text-left space-y-2 ${className}`}
      style={{ background: 'rgba(8,13,28,0.94)', border: '1px solid rgba(255,178,55,0.55)' }}
    >
      <p role="status" className="text-[13px] font-semibold text-amber-200">{`Your earlier ${hold.noun} is not confirmed yet`}</p>
      <p className="text-[12px] leading-snug text-white/85">{`${words.risk} ${words.stays} until ${until}.`}</p>
      {hold.look === 'mined' && <p className="text-[12px] leading-snug text-white/75">{`It is on chain, but we could not read yet whether it went through. Check it on the explorer before you ${words.verb} again.`}</p>}
      {hold.look === 'unread' && <p className="text-[12px] leading-snug text-white/75">{unanswered}</p>}
      <ul>
        {rows.map((n) => (
          <li key={n.hash} className="flex flex-wrap items-center justify-between gap-x-3">
            <span className="min-w-0 text-[12px] text-white/90 [overflow-wrap:anywhere]">{`${n.what}, sent ${formatTimeAgo(Math.floor(n.sentAt / 1000))}`}</span>
            {n.batch || queued(n) ? (
              // A batch has no hash on any explorer: only the connected wallet knows it.
              <span className="text-[12px] text-white/75">{n.batch ? 'Check your wallet for it' : "Check your Safe's queue for it"}</span>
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
        {`I checked my wallet, ${words.release}`}
      </button>
      <p className="text-[11px] leading-snug text-white/65">{`This button only turns ${words.back} back on. It does not cancel that ${hold.noun}. ${stillThere}`}</p>
    </div>
  );
}
