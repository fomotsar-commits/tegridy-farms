import { describe, it, expect } from 'vitest';
import { GOLD_CARD_SUBHEAD, REVENUE_SHARING_SUBHEAD } from './premiumBenefits';

// The Gold Card is no longer sold (2026-11-28): every swap fee goes to the treasury Safe (owner
// ruling 2026-11-15), so it had no share of fees to offer, and nothing on the site needs it.
// No line may promise a holder or staker ETH, or sell the card.
const ALL = [GOLD_CARD_SUBHEAD, REVENUE_SHARING_SUBHEAD];

describe('Gold Card copy', () => {
  it('the hero says this site no longer sells the card, it paid nothing and nothing needs it', () => {
    // "This site": PremiumAccess itself is not paused, so subscribe() still answers on Etherscan.
    expect(GOLD_CARD_SUBHEAD).toMatch(/this site no longer sells the Gold Card/i);
    expect(GOLD_CARD_SUBHEAD).toMatch(/paid no ETH/i);
    expect(GOLD_CARD_SUBHEAD).toMatch(/nothing here needs it/i);
  });

  it('the Revenue Sharing line sends swap fees to the treasury, not to stakers', () => {
    expect(REVENUE_SHARING_SUBHEAD).toMatch(/treasury, not to stakers/i);
    // A referrer earns the 20% only above ReferralSplitter's MIN_REFERRAL_STAKE_POWER (1000e18),
    // and staking v1 takes no new stakes, so only power already held counts.
    expect(REVENUE_SHARING_SUBHEAD).toMatch(/already has 1,000 TOWELI of staking power, and to the treasury if not/i);
    expect(REVENUE_SHARING_SUBHEAD).toMatch(/TOWELI staking takes no new stakes/i);
  });

  it('no line promises ETH income, a share of swap fees, or a purchase', () => {
    for (const line of ALL) {
      expect(line).not.toMatch(/earns? (?:real )?ETH|real ETH yield|in line for ETH|earmarked for stakers|distributed to stakers/i);
      expect(line).not.toMatch(/\b(?:subscribe|buy|prepay|lifetime access)\b/i);
    }
  });
});
