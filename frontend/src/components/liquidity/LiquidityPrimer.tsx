import { CardArt } from '../ui/CardArt';

/**
 * "What is a liquidity pool, and why does this venue need one?"
 *
 * The operator asked for a surface "teaching people what they are, why they are
 * needed". This is that, and its shape is the argument:
 *
 *  · COLLAPSED BY DEFAULT. A primer that pushes the form below the fold taxes
 *    every returning LP to serve a first-timer once. `<details>` costs a
 *    first-timer one click and everyone else nothing, needs no JavaScript, and
 *    is keyboard- and screen-reader-native without a single ARIA attribute.
 *
 *  · FOUR QUESTIONS, IN THE ORDER THEY OCCUR. What is it / why does it exist /
 *    how do I get paid / what do I risk. The fourth deliberately hands off to
 *    the IL calculator further down the page rather than restating it: a number
 *    you can move beats a paragraph about a number.
 *
 *  · NO NUMBERS THAT CAN ROT. Every figure here is a protocol constant (the
 *    0.3% fee) or a formula, never a rate, an APR or a TVL. Teaching copy is the
 *    easiest place in an app for a stale number to hide, because nobody
 *    re-reads it — so it carries none. The live figures are in the table above,
 *    where they are read on chain and have an unreadable state.
 */
export function LiquidityPrimer() {
  return (
    // fx-pools-rise: it rises by its top edge only, so opening it never sends it back into its entrance;
    // fx-pools-unfold: its four answers arrive one after another as it opens (styles/fx-pools.css).
    <details
      className="group relative isolate rounded-2xl overflow-hidden fx-pools-rise"
      style={{ background: 'rgba(4,9,18,0.6)', border: '1px solid var(--color-purple-25)' }}
    >
      <summary
        className="cursor-pointer list-none px-4 py-3.5 min-h-[48px] flex items-center justify-between gap-3 text-white text-[14px] font-semibold"
      >
        {/* Inside the summary on purpose: a closed <details> renders nothing
            else. It still fills the whole card, which is the positioned box. */}
        <CardArt pageId="liquidity" idx={2} />
        <span>New to pools? Four answers</span>
        <svg
          width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4"
          strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"
          className="opacity-60 flex-shrink-0 transition-transform group-open:rotate-180"
        >
          <polyline points="6 9 12 15 18 9" />
        </svg>
      </summary>

      <div className="px-4 pb-5 pt-1 space-y-4 text-[13px] leading-relaxed text-white/75 fx-pools-unfold">
        <div>
          <h3 className="text-white text-[13px] font-semibold mb-1">What is a liquidity pool?</h3>
          <p>
            Two tokens, held together in a contract, that anyone can trade against. There is no
            order book and nobody on the other side of your trade — the pool quotes a price from
            the ratio of what it holds, and that ratio moves as people trade. Put both tokens in
            and you own a share of the pool; take your share out and you get whatever the pool
            holds at that moment, in that proportion.
          </p>
        </div>

        <div>
          <h3 className="text-white text-[13px] font-semibold mb-1">Why does a venue need them?</h3>
          <p>
            A token with no pool has nowhere to be bought. Every swap on this venue is executed against a
            pool, so liquidity is not a feature sitting beside trading — it is the thing trading
            runs on. A deeper pool moves its price less for the same size of trade, which is what
            people mean by slippage. Providing liquidity is how a community makes its own token
            tradeable without asking anyone&apos;s permission.
          </p>
        </div>

        <div>
          <h3 className="text-white text-[13px] font-semibold mb-1">How do I get paid?</h3>
          {/* The pair can mint the venue one sixth of the fee as LP (`_mintFee`), but only
              after `harvest()` from the factory's feeToSetter first writes `kLast`, pool by
              pool. TOWELI/WETH: switched on 2026-10-16 04:48Z by the owner (kLast set, feeTo =
              the treasury Safe; re-read 2026-10-17). This page has no kLast read, so the copy
              dates what it saw and names who can change it.
              src/lib/moneyWordsMatchTheChain.test.tsx pins the shape. */}
          <p data-testid="primer-how-paid">
            Every swap through the pool pays a 0.3% fee, and the fee stays in the pool. It is not
            claimed and not paid out. It sits in the reserves, so the share you hold becomes
            redeemable for more than you put in. The pair contract lets the venue take one sixth
            of that fee (about 0.05% of a trade) as newly minted pool shares. Only the venue&apos;s
            owner wallet (on Base, its multisig) can switch that cut on, pool by pool, in one
            transaction with no waiting period.
            On TOWELI/ETH it has been on since 16 October 2026, so providers there keep about 0.25%
            of each trade. A pool where it is not on keeps the whole 0.3% for its providers. To
            check a pool today, read kLast on its pair contract: 0 means its cut is not on. The
            venue earns another way: swaps sent through this site&apos;s own router pay a separate
            venue fee, shown on the swap screen before you sign. You earn in proportion to your
            share, for as long as you hold it. Nothing is locked; you can withdraw at any block.
          </p>
        </div>

        <div>
          <h3 className="text-white text-[13px] font-semibold mb-1">What do I risk?</h3>
          <p>
            Two things, and they are different. The first is the tokens themselves: a pool does
            not protect you from either of them falling. The second is specific to pooling — if
            the two prices drift apart, the pool sells you out of the winner and into the loser as
            it rebalances, so you can end up worth less than if you had simply held both. That is
            impermanent loss, and the calculator at the bottom of this page will size it for any
            price move you want to test.
          </p>
        </div>
      </div>
    </details>
  );
}
