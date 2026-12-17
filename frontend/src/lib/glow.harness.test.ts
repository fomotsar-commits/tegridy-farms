// The glow card is a dialog the first time a wallet reads past a heat line. e2e-solana drives the
// launch rail with a connected test wallet, so its fixture marks that wallet as having seen the top
// line, under the same localStorage key this module reads. Without it every launch spec stops on
// the card (run 46283674549, 13 specs, 2026-11-29).
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { GLOW_SEEN_KEY, glowSeen } from './glow';

describe("e2e-solana's test wallet has seen every glow line", () => {
  it('the fixture seeds this module\'s own key with the top line, 800', () => {
    const fixture = readFileSync(join(process.cwd(), 'e2e-solana', 'fixtures', 'testWallet.ts'), 'utf8');
    expect(fixture).toContain(`\`${GLOW_SEEN_KEY}\${keypair.publicKey.toBase58()}\``);
    expect(fixture).toMatch(/localStorage\.setItem\(key, '800'\)/);
    // One seed, and it gives way to { glow: true }, so a spec can still watch the card rise.
    expect(fixture.match(/localStorage\.setItem\(/g)).toHaveLength(1);
    expect(fixture).toMatch(/if \(!o\.glow\) \{\s*\/\/[^\n]*\n[^\n]*\n\s*await context\.addInitScript\(\(\{ key \}\)/);
  });

  it('a wallet seeded so reads 800 as seen', () => {
    const wallet = 'So11111111111111111111111111111111111111112';
    localStorage.setItem(`${GLOW_SEEN_KEY}${wallet}`, '800');
    expect(glowSeen(wallet)).toBe(800);
    localStorage.removeItem(`${GLOW_SEEN_KEY}${wallet}`);
  });
});
