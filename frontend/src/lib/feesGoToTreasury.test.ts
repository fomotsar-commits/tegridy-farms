// Owner ruling 2026-11-15: every EVM venue fee lands in that chain's treasury Safe. The owner's pack
// re-points all six SwapFeeRouters' payee there; this site goes live after its read-back shows it.
// From then no swap fee reaches a staker or a Gold Card holder, so no surface may say one does,
// and the registry's fee address on each chain is that chain's treasury Safe.

import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { join, sep } from 'node:path';
import { CHAINS, CONFIGURED_CHAIN_IDS } from './chains/registry';
import { TREASURY_ADDRESS } from './constants';

const SRC = join(process.cwd(), 'src');

function walk(dir: string, acc: string[] = []): string[] {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) walk(p, acc);
    else if (/\.(tsx?|jsx?)$/.test(e.name) && !/\.test\./.test(e.name)) acc.push(p);
  }
  return acc;
}

// Comments explain old wording and no visitor reads them; a sentence JSX wraps over lines is rejoined.
const rendered = (file: string) =>
  readFileSync(file, 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/^\s*\/\/.*$/gm, '')
    .replace(/\{\/\*[\s\S]*?\*\/\}/g, '')
    .replace(/\s*\n\s*/g, ' ');

// The launch rail's LockerClaimer is immutable and still pays the stakers' contract; the changelog
// is a record; an event title renders only for a payout the chain actually made.
const EXEMPT = ['/lib/launcher/', '/pages/ChangelogPage.tsx', '/lib/protocolEvents/onchainDeltas.ts'];

// A gap that crosses ordinary words but never a negator, so "not to stakers" stays legal.
const G = String.raw`(?:(?!\b(?:not|never|no|none)\b)[^.;:?!])`;

const SHAPES: { id: string; re: RegExp }[] = [
  // "swap fees route on-chain, after a referral share, to stakers", "the fee is earmarked for stakers"
  { id: 'FEE_ROUTED_TO_STAKERS', re: new RegExp(String.raw`\bfees?\b${G}{0,70}?\b(?:routes?|routed|flows?|earmarked|distributed|goes|go)\b${G}{0,45}?\b(?:to|toward|towards|for)\s+(?:the\s+)?(?:TOWELI\s+)?stakers\b`, 'i') },
  // "fees → referral share, then stakers", "Fees route to stakers"
  { id: 'FEE_ARROW_TO_STAKERS', re: /\bfees?\s*(?:→|->|route to)[^.;]{0,40}\bstakers\b/i },
  // "a referral share, the rest toward stakers"
  { id: 'REST_TO_STAKERS', re: /\bthe rest\b[^.;]{0,20}\b(?:to|toward|towards)\s+(?:TOWELI\s+)?stakers\b/i },
  // the farm's fee-share chip, "80% to stakers"
  { id: 'PERCENT_TO_STAKERS', re: /%\s*to stakers\b/i },
  // "earn ETH from protocol swap fees", "ETH from protocol fees, distributed to stakers"
  { id: 'ETH_FROM_FEES', re: /\bETH from (?:protocol |the )?(?:swap )?fees\b/i },
  // "in line for ETH", "a share of swap fees", "the ETH swap-fee share / revenue / rail"
  { id: 'IN_LINE_FOR_ETH', re: /\bin line for ETH\b/i },
  { id: 'SHARE_OF_SWAP_FEES', re: /\b(?:for a|an ETH) share of (?:the )?(?:protocol(?:'s|’s)? )?(?:ETH )?swap[- ]fees?\b/i },
  { id: 'ETH_SWAP_FEE_YIELD', re: /\bETH swap[- ]fee (?:share|revenue|rail|rewards?)\b/i },
  // "Real ETH yield", "ETH yield, not yet paid", "The farm (real ETH yield)"
  { id: 'ETH_YIELD', re: /\b(?:real )?ETH yield\b/i },
  // "With real yield.": the term means yield paid from revenue, and stakers earn emissions only
  { id: 'REAL_YIELD', re: /\breal yield\b/i },
  // "a bigger slice of the ETH" for a longer lock
  { id: 'SLICE_OF_THE_ETH', re: /\bslice of the ETH\b/i },
  // "The ETH fee-share is wired on-chain", "An ETH payout round needs 1 ETH of fees first"
  { id: 'ETH_FEE_SHARE', re: /\bETH fee[- ]share\b/i },
  { id: 'PAYOUT_ROUND_PROMISE', re: /\b(?:ETH payout round|payout round needs|a round needs 1 ETH)\b/i },
  // The TOWELI room's prewritten tweet, "Fee-routed staking, on-chain and in ETH"
  { id: 'STAKING_IN_ETH', re: /\b(?:fee[- ]routed staking|staking\b[^.;]{0,25}\bin ETH)\b/i },
  // The Gold Card: "Bonus rewards for the loyal", "claim revenue", "revenue-share perks", "buys access"
  { id: 'GOLD_CARD_PAYS', re: /\b(?:bonus rewards for|claim revenue|revenue[- ]share perks?|buys access)\b/i },
  // "Referrers still earn their share": only a referrer who stakes enough earns it
  { id: 'REFERRERS_ALWAYS_EARN', re: /\breferrers still earn\b/i },
  // "Pulls all pending TOWELI/ETH": staking claims pay TOWELI
  { id: 'CLAIM_PAYS_ETH', re: /\bpending TOWELI\s*\/\s*ETH\b/i },
  // "a stake in a protocol funded by real fees", "rewards accrue off a revenue base"
  { id: 'STAKE_IN_FEE_INCOME', re: /\b(?:a stake in a protocol funded by|revenue base)\b/i },
  // ProtocolPulse's "fee distributions": no fee is distributed to anyone
  { id: 'FEE_DISTRIBUTIONS', re: /\bfee distributions\b/i },
];

// TOWELI staking v1 is closing (lib/stakingBetaOver.ts): no new stakes, reward rate 0. No surface
// may promise that staking pays today or invite a new stake.
const STAKING_SHAPES: { id: string; re: RegExp }[] = [
  // "you earn TOWELI today", "Emissions pay you in TOWELI today", "Rewards today are TOWELI emissions"
  { id: 'PAYS_TODAY', re: /\b(?:earn|pay|pays|paid)\b[^.;:]{0,25}\bTOWELI\b[^.;:]{0,15}\btoday\b|\brewards today\b/i },
  // "Stake TOWELI on Ethereum", "Stake TOWELI & LP tokens to earn rewards", "Head to Farm to stake TOWELI"
  { id: 'STAKE_INVITE', re: /\b(?:Stake TOWELI (?:on|&|&amp;|and)|to stake TOWELI|hit Stake|Stake longer, earn more)\b/i },
  // The TOWELI room's estimate and its lock pitch: a projection for a pool that takes no stakes
  { id: 'EARNINGS_PROJECTION', re: /\b(?:See what you(?:'|&apos;|&rsquo;|’)d earn|Start farming|From The Taste Test \(7d\)|Lock from 7 days to 4 years)/i },
  // Present-tense staking: "Stake TOWELI to earn now", "Farm TOWELI.", "Lock longer, earn more",
  // "Claim, then re-stake", "add to your stake", "Rewards accrue continuously", "farm and stake TOWELI"
  { id: 'STAKING_STILL_OPEN', re: /\b(?:Stake TOWELI to earn|Farm TOWELI\b|Lock longer, earn more|re-stake|add to your stake|accrue continuously|farm and stake TOWELI|Connect to farm with held time|falls as staking grows)/i },
];

describe('no surface sends the swap fee to stakers', () => {
  it('walks every source file and finds none of the shapes', () => {
    const offenders: string[] = [];
    for (const file of walk(SRC)) {
      const rel = file.split(sep).join('/');
      if (EXEMPT.some((x) => rel.includes(x))) continue;
      const text = rendered(file);
      for (const s of SHAPES) {
        const hit = s.re.exec(text);
        if (hit) offenders.push(`${rel.slice(rel.indexOf('/src/') + 1)} [${s.id}] ...${text.slice(Math.max(0, hit.index - 30), hit.index + hit[0].length + 20)}...`);
      }
    }
    expect(offenders, `the swap fee goes to the treasury Safe, not to stakers:\n${offenders.join('\n')}`).toEqual([]);
  });

  it('the walker reaches the files that made the claim', () => {
    const files = walk(SRC).map((f) => f.split(sep).join('/'));
    expect(files.length).toBeGreaterThan(100);
    for (const must of [
      'components/RealYieldProof.tsx',
      'components/swap/EvmSwapPanel.tsx',
      'components/farm/IncentivesStrip.tsx',
      'components/layout/Footer.tsx',
      'components/ui/OnboardingModal.tsx',
      'lib/premiumBenefits.ts',
      'lib/towelieKnowledge.ts',
      'lib/faqData.ts',
      'pages/HomePage.tsx',
      'pages/TreasuryPage.tsx',
    ]) {
      expect(files.some((f) => f.endsWith(must)), `${must} is not being scanned`).toBe(true);
    }
  });

  it('every shape fires on the wording it was written for, and lets the true wording through', () => {
    const samples: Record<string, string> = {
      FEE_ROUTED_TO_STAKERS: 'protocol swap fees route on-chain, after a referral share, to stakers in ETH',
      FEE_ARROW_TO_STAKERS: 'fees → referral share, then stakers, in ETH',
      REST_TO_STAKERS: 'a referral share, the rest toward stakers',
      PERCENT_TO_STAKERS: '80% to stakers',
      ETH_FROM_FEES: 'Holders earn ETH from protocol swap fees',
      IN_LINE_FOR_ETH: 'holders are in line for ETH',
      SHARE_OF_SWAP_FEES: 'Lock TOWELI up to 4 years for a share of swap fees.',
      ETH_SWAP_FEE_YIELD: 'The ETH swap-fee share is wired on-chain',
      ETH_YIELD: 'The farm (real ETH yield)',
      REAL_YIELD: 'This is a real farm. With real yield. Earned with held time.',
      SLICE_OF_THE_ETH: 'Longer lock, bigger slice of the ETH',
      ETH_FEE_SHARE: 'The ETH fee-share is wired on-chain',
      PAYOUT_ROUND_PROMISE: 'fee rail live · a round needs 1 ETH of fees',
      STAKING_IN_ETH: 'Fee-routed staking, on-chain and in ETH, on @JungleBayAC',
      GOLD_CARD_PAYS: "Randy's Gold Card. Bonus rewards for the loyal.",
      REFERRERS_ALWAYS_EARN: 'Referrers still earn their share.',
      CLAIM_PAYS_ETH: 'Pulls all pending TOWELI/ETH to your wallet.',
      STAKE_IN_FEE_INCOME: 'a stake in a protocol funded by real fees, not inflation',
      FEE_DISTRIBUTIONS: 'TOWELI trades, fee distributions & liquidity',
    };
    for (const s of SHAPES) {
      expect(samples[s.id], `no sample written for ${s.id}`).toBeTruthy();
      expect(s.re.test(samples[s.id]!), `${s.id} no longer fires on its own shape`).toBe(true);
    }
    const legal = [
      "After a referral share, the venue's swap fee goes to its treasury.",
      'A swap through our pools pays the venue its fee, which goes to the venue’s treasury on Base.',
      'Stake TOWELI and earn TOWELI rewards.',
      'Daily Emissions 1,000/day to stakers',
      'Stakers were never paid any ETH from the stakers’ payout contract.',
      'Swap fees go to the treasury, not to stakers.',
    ];
    for (const line of legal) {
      const hit = SHAPES.find((s) => s.re.test(line));
      expect(hit?.id, `true wording rejected by ${hit?.id}: ${line}`).toBeUndefined();
    }
  });
});

describe('no surface says TOWELI staking pays today or takes a new stake', () => {
  it('walks every source file and finds none of the shapes', () => {
    const offenders: string[] = [];
    for (const file of walk(SRC)) {
      const rel = file.split(sep).join('/');
      if (EXEMPT.some((x) => rel.includes(x))) continue;
      const text = rendered(file);
      for (const s of STAKING_SHAPES) {
        const hit = s.re.exec(text);
        if (hit) offenders.push(`${rel.slice(rel.indexOf('/src/') + 1)} [${s.id}] ...${text.slice(Math.max(0, hit.index - 30), hit.index + hit[0].length + 20)}...`);
      }
    }
    expect(offenders, `TOWELI staking v1 is closing:\n${offenders.join('\n')}`).toEqual([]);
  });

  it('every shape fires on its own wording, and lets the true wording through', () => {
    const samples: Record<string, string> = {
      PAYS_TODAY: 'Stake it and you earn TOWELI today.',
      STAKE_INVITE: 'Stake TOWELI on Ethereum. Protocol swap fees go on-chain.',
      EARNINGS_PROJECTION: "See what you'd earn. Reference estimate. Start farming",
      STAKING_STILL_OPEN: 'Stake TOWELI to earn now; the LP pool rejoins when its next round is funded.',
    };
    for (const s of STAKING_SHAPES) {
      expect(s.re.test(samples[s.id]!), `${s.id} no longer fires on its own shape`).toBe(true);
    }
    for (const line of [
      'TOWELI staking is closing: it takes no new stakes, and its rewards have stopped.',
      'Staked already? Claim your TOWELI on the Farm page.',
      'Rewards are paid in TOWELI, never ETH.',
    ]) {
      const hit = STAKING_SHAPES.find((s) => s.re.test(line));
      expect(hit?.id, `true wording rejected by ${hit?.id}: ${line}`).toBeUndefined();
    }
  });
});

describe('every chain names its treasury Safe as the place the venue fee lands', () => {
  // The pack's two Safes: Ethereum's, and the one address Base and Robinhood share.
  const TREASURY_SAFE: Record<number, string> = {
    1: '0x7D2620243EdAd69Ec81A53c4A063B07995A4Bd7d',
    8453: '0x796c22ff58F24e4a5d07683d8A5c03Ec54dB38C0',
    4663: '0x796c22ff58F24e4a5d07683d8A5c03Ec54dB38C0',
  };

  it('covers every configured chain', () => {
    expect([...CONFIGURED_CHAIN_IDS].sort()).toEqual(Object.keys(TREASURY_SAFE).map(Number).sort());
  });

  for (const [id, safe] of Object.entries(TREASURY_SAFE)) {
    it(`chain ${id}: the fee address is the treasury Safe`, () => {
      const config = CHAINS[Number(id)]!;
      expect(config.contracts.feeSink.toLowerCase()).toBe(safe.toLowerCase());
      expect(config.contracts.treasury.toLowerCase()).toBe(safe.toLowerCase());
    });
  }

  it("Ethereum's treasury Safe is the constant the rest of the site reads", () => {
    expect(TREASURY_ADDRESS.toLowerCase()).toBe(TREASURY_SAFE[1]!.toLowerCase());
  });

  it('no chain still claims staker yield', () => {
    for (const id of CONFIGURED_CHAIN_IDS) {
      const config = CHAINS[id]! as unknown as Record<string, unknown> & { capabilities: Record<string, unknown> };
      expect(config.feeSink, `chain ${id} still carries a fee-sink kind`).toBeUndefined();
      expect(config.capabilities.stakerYield, `chain ${id} still carries stakerYield`).toBeUndefined();
    }
  });
});
