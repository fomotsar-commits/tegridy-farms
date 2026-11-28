// The venue is memetics.finance (owner, 2026-11-28: "it should all be memetics finance"). No word
// a visitor reads, signs or posts says Tegridy. Contract names (TegridyStaking, TegridyRouter, ...),
// protocol identifiers and history are not words a visitor is told the venue is called.

import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { join, sep } from 'node:path';

const SRC = join(process.cwd(), 'src');

function walk(dir: string, acc: string[] = []): string[] {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) walk(p, acc);
    else if (/\.(tsx?|jsx?)$/.test(e.name) && !/\.test\./.test(e.name) && !/\.d\.ts$/.test(e.name)) acc.push(p);
  }
  return acc;
}

const rendered = (file: string) =>
  readFileSync(file, 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/^\s*\/\/.*$/gm, '')
    .replace(/\{\/\*[\s\S]*?\*\/\}/g, '');

// The changelog is a record; Risks names the retired brand to explain why it was retired; CoW's
// appCode is hashed into every CoW order's appData, so renaming it is an order migration.
const EXEMPT = ['/pages/ChangelogPage.tsx', '/pages/RisksPage.tsx', '/lib/cowProtocol.ts'];

// The brand as a name: "Tegridy Farms", "Tegriddy", "@TegridyFarms", "TEGRIDY PRO", and "Tegridy"
// naming a thing the venue owns ("the Tegridy treasury", "'Tegridy Router'").
const BRAND = /\bTegridy Farms\b|\bTegriddy\b|@TegridyFarms|\bTEGRIDY PRO\b|\bTegridy (?:treasury|order book|router|stakers|art|launch upload|revenue)\b|\bsaint of Tegridy\b|['"`]Tegridy (?:Staking|Factory|Router|LP|TWAP|Fee Hook|Launchpad)\b/;

describe('the venue is called memetics.finance', () => {
  it('no shipped word names it Tegridy', () => {
    const offenders: string[] = [];
    for (const file of walk(SRC)) {
      const rel = file.split(sep).join('/');
      if (EXEMPT.some((x) => rel.includes(x))) continue;
      const text = rendered(file);
      const hit = BRAND.exec(text);
      if (hit) offenders.push(`${rel.slice(rel.indexOf('/src/') + 1)}: ...${text.slice(Math.max(0, hit.index - 30), hit.index + hit[0].length + 20).replace(/\s+/g, ' ')}...`);
    }
    expect(offenders, `the venue is memetics.finance:\n${offenders.join('\n')}`).toEqual([]);
  });

  it('the shape fires on the old words and lets contract names through', () => {
    for (const old of ["I'm farming on @TegridyFarms", 'paid to the Tegridy treasury', "{ label: 'Tegridy Router' }", 'Sign in to Tegriddy Farms', 'TEGRIDY PRO', 'any Tegridy revenue distribution', 'the patron saint of Tegridy']) {
      expect(BRAND.test(old), old).toBe(true);
    }
    for (const kept of ['contracts/src/TegridyRouter.sol', 'TegridyStaking.paused() returned true', "headers['Tegridy-Token']"]) {
      expect(BRAND.test(kept), kept).toBe(false);
    }
  });
});
