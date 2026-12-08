// Judges the clean run where nobody reads its log (CI): suite.mjs exits 0 even when a check fails.
// Exits 1 unless results-clean.json ran to the end with every check passing, and its checks are
// exactly the targets of mutants.mjs: each check has a broken input, each broken input a check.
// usage: node verdict.mjs      (after run.mjs; reads CLMM_WORK)
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { MUTANTS } from './mutants.mjs';
import { WORK } from './lib/config.mjs';

const res = JSON.parse(readFileSync(join(WORK, 'results-clean.json'), 'utf-8'));
const ids = res.checks.map((c) => c.id);
const targets = Object.values(MUTANTS).map((m) => m.target);
const failed = res.checks.filter((c) => !c.pass);
const problems = [
  ...(res.reason === 'complete' ? [] : [`the run stopped before the end: ${res.reason}`]),
  ...failed.map((c) => `FAIL ${c.id} [${c.instruction}] ${c.what} (${c.counts})`),
  ...ids.filter((id) => !targets.includes(id)).map((id) => `check ${id} has no broken input in mutants.mjs`),
  ...targets.filter((t) => !ids.includes(t)).map((t) => `mutants.mjs breaks an input for ${t}, but the clean run has no check ${t}`),
];
console.log(`Clean run: ${ids.length} checks, ${failed.length} failed. mutants.mjs: ${targets.length} broken inputs.`);
for (const p of problems) console.log(`- ${p}`);
process.exit(problems.length ? 1 : 0);
