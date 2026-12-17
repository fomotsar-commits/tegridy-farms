// The page's send: land() from scripts/lib/land.mjs, without a chain. It sends once with the
// network's own check, then re-sends the very same bytes until the transaction is confirmed, fails,
// or its blockhash runs out; and it sends nothing when the blockhash ran out during signing.
//   node --test "solana/clmm-deploy/test/*.test.mjs"
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { land } from '../scripts/lib/land.mjs';

const RAW = Uint8Array.from([1, 2, 3]);
/** A fake chain: `answers` are the status reads in order (then the last one again); the block
 *  height climbs by `step` at each height read. */
function chain({ answers = [null], startHeight = 100, step = 1, lastValid = 110, againFails = false } = {}) {
  const seen = { first: [], again: [], status: 0, sleeps: [] };
  let h = startHeight - step;
  const opts = {
    raw: RAW,
    first: async (raw) => { seen.first.push(raw); return 'SIG'; },
    again: [
      againFails ? () => { throw new Error('429 sync'); } : async (raw) => { seen.again.push(['a', raw]); },
      againFails ? async () => { throw new Error('429 async'); } : async (raw) => { seen.again.push(['b', raw]); },
    ],
    status: async (sig) => { assert.equal(sig, 'SIG'); return answers[Math.min(seen.status++, answers.length - 1)]; },
    height: async () => (h += step),
    lastValidBlockHeight: lastValid,
    sleep: async (ms) => { seen.sleeps.push(ms); },
  };
  return { opts, seen };
}

test('confirmed on the third read: the same bytes re-sent through both paths between reads, then it stops', async () => {
  const { opts, seen } = chain({ answers: [null, null, { confirmationStatus: 'confirmed' }] });
  const r = await land(opts);
  assert.deepEqual(r, { outcome: 'confirmed', sig: 'SIG', resends: 2 });
  assert.equal(seen.first.length, 1);
  assert.deepEqual(seen.again.map(([p]) => p), ['a', 'b', 'a', 'b']);
  assert.ok(seen.again.every(([, raw]) => raw === RAW), 'every re-send is the very same bytes');
  assert.deepEqual(seen.sleeps, [2000, 2000]);
});

test('finalized counts as landed; processed does not', async () => {
  const { opts } = chain({ answers: [{ confirmationStatus: 'processed' }, { confirmationStatus: 'finalized' }] });
  assert.equal((await land(opts)).outcome, 'confirmed');
  const p = chain({ answers: [{ confirmationStatus: 'processed' }], lastValid: 103 });
  assert.equal((await land(p.opts)).outcome, 'unknown');
});

test('a failure stops at once, with the network\'s words, and nothing more is sent', async () => {
  const { opts, seen } = chain({ answers: [null, { err: { InstructionError: [2, { Custom: 1 }] }, confirmationStatus: 'confirmed' }] });
  const r = await land(opts);
  assert.equal(r.outcome, 'failed');
  assert.deepEqual(r.err, { InstructionError: [2, { Custom: 1 }] });
  assert.equal(seen.again.length, 2, 'one round of re-sends, before the read that failed');
});

test('blockhash ran out during signing: nothing is sent at all', async () => {
  const { opts, seen } = chain({ startHeight: 111, lastValid: 110 });
  assert.deepEqual(await land(opts), { outcome: 'late', resends: 0 });
  assert.equal(seen.first.length, 0);
  assert.equal(seen.again.length, 0);
});

test('no answer by the end: unknown, after re-sending at every height up to the last valid one', async () => {
  const { opts, seen } = chain({ answers: [null], startHeight: 100, lastValid: 105 });
  const r = await land(opts);
  assert.equal(r.outcome, 'unknown');
  assert.equal(r.resends, 5, 'heights 101..105 each get a round');
  assert.equal(seen.again.length, 10);
  assert.equal(seen.status, 7, 'one read a round, one at expiry and one last read');
});

test('a landing first seen by the last read, after the height passed: confirmed, not unknown', async () => {
  // Reads: round 1 (height 101), round 2 (height 102, past the end), then the last read.
  const { opts, seen } = chain({ answers: [null, null, { confirmationStatus: 'confirmed' }], startHeight: 100, lastValid: 101 });
  assert.equal((await land(opts)).outcome, 'confirmed');
  assert.equal(seen.status, 3);
});

test('a re-send that throws (at once, or later) never stops the loop', async () => {
  const { opts } = chain({ answers: [null, null, { confirmationStatus: 'confirmed' }], againFails: true });
  assert.deepEqual(await land(opts), { outcome: 'confirmed', sig: 'SIG', resends: 2 });
});

test('the first send throwing (the network\'s check refused it) is the caller\'s to say: no re-send', async () => {
  const { opts, seen } = chain();
  opts.first = async () => { throw new Error('Transaction simulation failed: insufficient lamports'); };
  await assert.rejects(land(opts), /insufficient lamports/);
  assert.equal(seen.again.length, 0);
});
