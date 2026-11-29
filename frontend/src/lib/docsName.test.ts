// The venue is memetics.finance (owner, 2026-11-28). The docs that describe it now call it that,
// and point at its domain, not the old alias. Dated plans, runbooks of the alias, audits, archives
// and history keep their words; the lines that explain the first name are allowed by name.

import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const ROOT = join(process.cwd(), '..');
const LIVING = [
  'SECURITY.md', 'docs/API.md', 'docs/ARCHITECTURE.md', 'docs/AUDITS.md', 'docs/CONTRACTS.md',
  'docs/DEPLOYMENT.md', 'docs/DEPRECATED_CONTRACTS.md', 'docs/DEVELOPING.md', 'docs/FAQ.md',
  'docs/GOVERNANCE.md', 'docs/HALL_OF_FAME.md', 'docs/INCIDENT_RESPONSE.md', 'docs/LAUNCHPAD_GUIDE.md',
  'docs/SECURITY_TOOLING.md', 'docs/TOKEN_DEPLOY.md', 'docs/COMMUNITY_LAUNCH.md',
];
const OLD = /Tegridy Farms|Tegriddy Farms|@tegridyfarms|tegridyfarms\.vercel\.app|discord\.gg\/tegridyfarms/i;
// The one sentence that says what the first name was, because the repo and contracts keep it.
const EXPLAINS_THE_FIRST_NAME = /Tegridy Farms was the project's first name/;

describe('the docs call the venue memetics.finance', () => {
  it('no living doc names it Tegridy Farms or sends a reader to the old alias', () => {
    const hits: string[] = [];
    for (const f of LIVING) {
      readFileSync(join(ROOT, f), 'utf8').split('\n').forEach((line, i) => {
        if (OLD.test(line) && !EXPLAINS_THE_FIRST_NAME.test(line)) hits.push(`${f}:${i + 1}: ${line.trim().slice(0, 120)}`);
      });
    }
    expect(hits, hits.join('\n')).toEqual([]);
  });
});
