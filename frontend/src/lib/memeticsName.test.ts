// The venue is memetics.finance (owner, 2026-11-28: "it should all be memetics finance"). No word
// a visitor reads, signs or posts says Tegridy. Contract names (TegridyStaking, TegridyRouter, ...),
// protocol identifiers and history are not words a visitor is told the venue is called.

import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { join, sep } from 'node:path';

const SRC = join(process.cwd(), 'src');
// Shipped outside src/: the share cards the edge writes, and the doors prerendered at build.
const ALSO = ['middleware.js', 'scripts/render-bungalow-doors.mjs'].map((f) => join(process.cwd(), f));

function walk(dir: string, acc: string[] = []): string[] {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) walk(p, acc);
    else if (/\.(tsx?|jsx?)$/.test(e.name) && !/\.test\./.test(e.name) && !/\.d\.ts$/.test(e.name)) acc.push(p);
  }
  return acc;
}

// Risks names the retired brand once, to say why it was retired: that sentence, and only it, is
// kept. Applied to that one file: on a long file with few full stops the pattern is quadratic.
const RETIRED_NAME_NOTE = /[^.]{0,400}name was retired from the app[^.]{0,400}\./g;

// The launch validator's impersonation blocklists keep the old name as a list entry, so a copycat
// launch named after it is refused. A bare quoted "TEGRIDY" in a list is that, not a word anyone reads.
const BLOCKLIST_ENTRY = /(["'])TEGRIDY\1(?=\s*[,\]])/g;

const rendered = (file: string) =>
  (file.endsWith('RisksPage.tsx') ? readFileSync(file, 'utf8').replace(RETIRED_NAME_NOTE, '') : readFileSync(file, 'utf8'))
    .replace(BLOCKLIST_ENTRY, '')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/^\s*\/\/.*$/gm, '')
    .replace(/\{\/\*[\s\S]*?\*\/\}/g, '');

// The changelog is a record; CoW's appCode is hashed into every CoW order's appData, so renaming
// it is an order migration.
const EXEMPT = ['/pages/ChangelogPage.tsx', '/lib/cowProtocol.ts'];

// The brand as a name: "Tegridy Farms", "Tegriddy", "@TegridyFarms", "TEGRIDY PRO", and "Tegridy"
// naming a thing the venue owns ("the Tegridy treasury", "'Tegridy Router'").
const BRAND = /\bTegridy Farms\b|\bTegriddy\b|@TegridyFarms|\bTEGRIDY PRO\b|\bTegridy (?:treasury|order book|router|stakers|art|launch upload|revenue)\b|\bsaint of Tegridy\b|\bTEGRIDY\b|\bTegridy (?:art|contract|through|Pro Pass|voice)\b|['"`]Tegridy (?:Staking|Factory|Router|LP|TWAP|Fee Hook|Launchpad)\b/;

describe('the venue is called memetics.finance', () => {
  it('no shipped word names it Tegridy', () => {
    const offenders: string[] = [];
    for (const file of [...walk(SRC), ...ALSO]) {
      const rel = file.split(sep).join('/');
      if (EXEMPT.some((x) => rel.includes(x))) continue;
      const text = rendered(file);
      const hit = BRAND.exec(text);
      if (hit) offenders.push(`${rel.slice(rel.indexOf('/src/') + 1)}: ...${text.slice(Math.max(0, hit.index - 30), hit.index + hit[0].length + 20).replace(/\s+/g, ' ')}...`);
    }
    expect(offenders, `the venue is memetics.finance:\n${offenders.join('\n')}`).toEqual([]);
  });

  it('the shape fires on the old words and lets contract names through', () => {
    for (const old of ["I'm farming on @TegridyFarms", 'paid to the Tegridy treasury', "{ label: 'Tegridy Router' }", 'Sign in to Tegriddy Farms', 'TEGRIDY PRO', 'any Tegridy revenue distribution', 'the patron saint of Tegridy', 'pure, unadulterated TEGRIDY', 'not a Tegridy contract', 'a "Tegridy Pro Pass"']) {
      expect(BRAND.test(old), old).toBe(true);
    }
    for (const kept of ['contracts/src/TegridyRouter.sol', 'TegridyStaking.paused() returned true', "headers['Tegridy-Token']"]) {
      expect(BRAND.test(kept), kept).toBe(false);
    }
  });
});
