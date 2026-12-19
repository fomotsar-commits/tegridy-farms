import { useId, type ReactNode } from 'react';
import { Link, useInRouterContext } from 'react-router-dom';
import { FUNDS, LADDER_POOLS } from '../../lib/rewardFunds/constants.js';
import { CopyButton } from '../ui/CopyButton';
import { FinePrint } from '../ui/FinePrint';
import { FundQr } from './FundQr';

/** The staker fund: vault 1 of the team's Squads multisig (lib/rewardFunds/constants.js). */
export const STAKER_FUND = FUNDS.stakers.address;

/** /rewards, where both funds and the wallet's claims are: a router link on the site, a plain one
 *  where a card is drawn without a router (its tests). */
export function RewardsLink({ className, children, ...rest }: { className?: string; children: ReactNode; 'data-staker-fund-link'?: string }) {
  const routed = useInRouterContext();
  return routed ? <Link to="/rewards" className={className} {...rest}>{children}</Link> : <a href="/rewards" className={className} {...rest}>{children}</a>;
}

/**
 * The box's one line for a pool of `mint`: that coin goes into this pool's rewards, where the
 * rest go, and that the venue takes nothing (lib/rewardFunds/allocate.js; owner, 2026-12-18:
 * "send the respective coins to the respective reward pools"). "Most" because a coin none of our
 * pools trade, or a Token-2022 coin with no pool of its own, waits in the fund (Details says so).
 */
export function stakerFundLine(mint: string): string {
  const own = LADDER_POOLS.find((l) => l.mint === mint);
  const bayla = LADDER_POOLS[0]!;
  if (own === bayla) return `${bayla.symbol} sent here is added to this pool’s rewards each month, and most other coins go to ${bayla.symbol} stakers too. The venue takes no cut.`;
  if (own) return `${own.symbol} sent here is added to this pool’s rewards each month. Most other coins go to ${bayla.symbol} stakers. The venue takes no cut.`;
  return `Coins sent here go to stakers, most to ${bayla.symbol} stakers. The venue takes no cut.`;
}

/**
 * "Send rewards to BOBO stakers" (owner, 2026-12-17: the reward pool visible on every staking
 * module, so people can send to it and it gets attention; 2026-12-18: each pool's own coin goes
 * into that pool). The public staker fund's WHOLE address, a copy button and a QR code, near the
 * top of every Solana ladder card, with the card's own coin by ticker and whole mint address, so
 * a copy of the coin is told apart. Never a pool's own reward or stake account: those are token
 * accounts, a wallet sending to one parks the coin where nobody can ever move it, and a wrong
 * coin is lost for good. Solana only: an EVM pool never shows it.
 */
export function StakerFundBox({ mint, headingLevel = 3 }: { mint: string; headingLevel?: 2 | 3 }) {
  const id = useId();
  const H = headingLevel === 2 ? 'h2' : 'h3';
  const own = LADDER_POOLS.find((l) => l.mint === mint);
  return (
    <section
      aria-labelledby={`${id}-h`}
      data-staker-fund=""
      className="rounded-[14px] p-4 sm:p-5"
      style={{ background: 'rgba(5,9,18,0.92)', border: '1px solid var(--color-kyle-40)' }}
    >
      <div className="flex flex-col gap-4 sm:flex-row sm:items-start">
        <div className="min-w-0 flex-1">
          <H id={`${id}-h`} className="heading-luxury text-lg text-white m-0 mb-1">
            {own ? `Send rewards to ${own.symbol} stakers` : 'Send rewards to stakers'}
          </H>
          <p className="text-white/85 text-[13px] leading-relaxed m-0 mb-3">{stakerFundLine(mint)}</p>
          {own && (
            // The coin by its whole address: a coin of the same name at any other address is a copy.
            <p className="text-white/75 text-[12px] leading-relaxed m-0 mb-3" data-testid="staker-fund-coin">
              {own.symbol} is <span className="font-mono text-white break-all select-all">{own.mint}</span>. Any other coin
              called {own.symbol} is a copy and pays no one.
            </p>
          )}
          <p className="text-[10px] uppercase tracking-wider m-0 mb-1" style={{ color: 'var(--color-kyle)' }}>
            Staker fund · any Solana coin
          </p>
          <p className="font-mono text-[13px] text-white break-all select-all m-0" data-testid="staker-fund-address">
            {STAKER_FUND}
          </p>
          <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1">
            <CopyButton
              text={STAKER_FUND}
              copiedWord="Copied"
              className="btn-secondary inline-flex min-h-[44px] items-center gap-2 px-4 text-[12px]"
              aria-label="Copy the staker fund's address"
            >
              Copy address
            </CopyButton>
            <RewardsLink className="inline-flex min-h-[44px] items-center text-[12px] underline underline-offset-2 text-white/75 hover:text-white">
              How it&rsquo;s paid out →
            </RewardsLink>
          </div>
          {/* The one risk line where money goes in: stays in view. */}
          <p className="text-[12px] m-0 mt-1" style={{ color: '#f0b26b' }}>
            Copy it from this page only, and check every character before you send.
          </p>
          <FinePrint summary="Details" className="mt-2">
            <p className="m-0">
              A pool&rsquo;s own coin is added to that pool&rsquo;s rewards once a month, then paid out by the second, split by
              boosted stake. A small amount waits until there is enough: inside a reward window, each addition must be at
              least what the pool has paid since the last one. So does an amount that would pay a 4.00&times; lock more
              than 28% a year: it waits until more is staked.
            </p>
            <p className="m-0">
              SOL, USDC, USDT and coins our pools trade go to {LADDER_POOLS[0]!.symbol} stakers once a month, in the coin that
              was sent: each share is boosted stake &times; the hours it was staked. Any other coin waits in the fund, and so
              does a coin of the newer Token-2022 standard with no pool of its own.
            </p>
            <p className="m-0">
              The fund is a vault of the team&rsquo;s Squads multisig: two signers must approve every payout, and it
              waits 48 hours. No single person can move it.
            </p>
            <p className="m-0">Send only to this address. A coin sent to a pool&rsquo;s own accounts can be lost for good.</p>
          </FinePrint>
        </div>
        <FundQr address={STAKER_FUND} label="QR code of the staker fund's address" />
      </div>
    </section>
  );
}
