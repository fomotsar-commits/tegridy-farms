// @vitest-environment node
// The range cards' amounts: what you put in is rounded up at the sixth decimal, what a
// position holds or a cut-off figure says is cut. SOL is always to the lamport.
import { describe, expect, it } from 'vitest';
import { SOL_QUOTE, USDC_QUOTE } from '../../../lib/solana/lp/quotes';
import { bothAmounts, coinAmount, rewardRoundLines, tokenAmount, type NamedPair } from './rangeText';
import type { RewardInfoView } from '../../../lib/solana/clmm/program';

const pair = (over: Partial<NamedPair> = {}): NamedPair => ({
  quote: SOL_QUOTE, tokenMint: 'Tok1111111111111111111111111111111111111111', tokenIsToken0: true,
  tokenDecimals: 9, quoteDecimals: 9, tickSpacing: 10, tokenLabel: null, ...over,
});

describe('rangeText amounts', () => {
  it('a 9-decimal token at six places: 1.234567891 is 1.234567 cut and 1.234568 rounded up', () => {
    expect(tokenAmount(pair(), 1_234_567_891n)).toBe('1.234567 tokens');
    expect(tokenAmount(pair(), 1_234_567_891n, true)).toBe('1.234568 tokens');
    expect(tokenAmount(pair(), 1_234_567_000n, true)).toBe('1.234567 tokens');
  });

  it('both amounts take the same direction: the token rounds up, SOL stays to the lamport', () => {
    expect(bothAmounts(pair(), 1_234_567_891n, 2_000_000_001n)).toBe('1.234567 tokens and 2.000000001 SOL');
    expect(bothAmounts(pair(), 1_234_567_891n, 2_000_000_001n, true)).toBe('1.234568 tokens and 2.000000001 SOL');
    // The token is token 1 here: the order follows the pair, not the arguments.
    expect(bothAmounts(pair({ tokenIsToken0: false }), 2_000_000_001n, 1_234_567_891n, true)).toBe('1.234568 tokens and 2.000000001 SOL');
  });

  it('a six-decimal pairing coin is exact either way', () => {
    const usdc = pair({ quote: USDC_QUOTE, quoteDecimals: 6 });
    expect(coinAmount(usdc, 250_123_456n)).toBe('250.123456 USDC');
    expect(coinAmount(usdc, 250_123_456n, true)).toBe('250.123456 USDC');
  });

  it('a pairing coin kept to more decimals than shown: what you put in rounds up, what is held is cut', () => {
    // No listed pairing coin has more than six decimals, so this one is made up: the one shape where up and cut differ.
    const nine = pair({ quote: { ...USDC_QUOTE, decimals: 9 }, quoteDecimals: 9 });
    expect(coinAmount(nine, 250_123_456_001n)).toBe('250.123456 USDC');
    expect(coinAmount(nine, 250_123_456_001n, true)).toBe('250.123457 USDC');
    expect(bothAmounts(nine, 1_234_567_891n, 250_123_456_001n, true)).toBe('1.234568 tokens and 250.123457 USDC');
  });
});

// LP rewards drip every second (owner, 2026-12-10): a pool says what it is dripping, from the chain.
describe('a pool’s reward rounds', () => {
  const BAYLA = '7hmVkPXmVagxoptAEpx4jBzZVHwGLdFj6c1y42qxpump';
  const WSOL = 'So11111111111111111111111111111111111111112';
  const OTHER = 'DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263';
  const Q64 = 1n << 64n;
  const OPEN = 1_797_000_000n;
  const END = OPEN + 90n * 86_400n;
  const reward = (over: Partial<RewardInfoView>): RewardInfoView => ({
    rewardState: 1, openTime: OPEN, endTime: END, lastUpdateTime: OPEN, emissionsPerSecondX64: (2_000_000_000_000n * Q64) / (END - OPEN),
    rewardTotalEmitted: 0n, rewardClaimed: 0n, tokenMint: BAYLA, tokenVault: OTHER, authority: OTHER, rewardGrowthGlobalX64: 0n, initialized: true, ...over,
  });
  const none = reward({ initialized: false, tokenMint: '11111111111111111111111111111111', emissionsPerSecondX64: 0n });
  const pool = (...r: RewardInfoView[]) => ({ rewardInfos: [...r, none, none, none].slice(0, 3), tokenMint0: WSOL, tokenMint1: BAYLA, mintDecimals0: 9, mintDecimals1: 6 });

  it('says a running round: the whole amount, its dates, its speed, and who shares it', () => {
    const [line] = rewardRoundLines(pool(reward({})), OPEN + 100n);
    expect(line).toMatch(/^This pool is dripping 2,000,000 BAYLA, /);
    expect(line).toContain('to positions in range, every second, shared by their liquidity. Collect pays it.');
    expect(line).toMatch(/\(about 22,222\.2222\d* BAYLA a day\)/);
    expect(line).toMatch(/\d{2}:\d{2} UTC to .+ UTC/);
    expect(line).not.toMatch(/%|APR|APY/);
  });

  it('says a round set to start as "From …", and nothing for an ended round or an empty place', () => {
    expect(rewardRoundLines(pool(reward({})), OPEN - 10n)[0]).toMatch(/^From .+ UTC to .+ UTC, this pool drips /);
    expect(rewardRoundLines(pool(reward({})), END)).toEqual([]);
    expect(rewardRoundLines(pool(), OPEN)).toEqual([]);
  });

  it('names a coin it cannot size in its smallest units, with its whole address', () => {
    const [line] = rewardRoundLines(pool(reward({ tokenMint: OTHER })), OPEN + 1n);
    expect(line).toContain(`smallest units of Unknown token · ${OTHER}`);
  });
});
