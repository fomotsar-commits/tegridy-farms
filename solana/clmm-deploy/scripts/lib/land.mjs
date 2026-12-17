// Sends one signed transaction and keeps sending the very same bytes until the network confirms
// it, says it failed, or its blockhash runs out. Used by the page (bundled for the browser) and
// tested on its own.
//
// Why: a blockhash lives about 150 blocks, ~32 s at mainnet's ~215 ms blocks (2026-12-16), and a
// public RPC forwards a transaction a few times at most. Sent once, proposal #40 was dropped five
// times in a row on 2026-12-16. The same bytes can land only once: re-sending them can never make a
// second proposal or a second approval.
//
//   land({ raw, first, again, status, height, lastValidBlockHeight, sleep, everyMs, log })
//     first(raw)  -> signature   the first send, with the network's own check first (preflight)
//     again       -> [fn(raw)]   each re-sends the same bytes, no preflight; an error is ignored
//     status(sig) -> { err, confirmationStatus } | null
//     height()    -> the chain's block height now
//   returns { outcome: 'confirmed' | 'failed' | 'unknown' | 'late', sig?, err?, resends }
//     'late': the blockhash ran out while the wallet was signing: nothing was sent.
//     'unknown': sent, and its blockhash ran out with no answer yet: read the chain again before
//                anything else.
export async function land({ raw, first, again = [], status, height, lastValidBlockHeight, sleep, everyMs = 2000, log = () => {} }) {
  if ((await height()) > lastValidBlockHeight) return { outcome: 'late', resends: 0 };
  const sig = await first(raw);
  log(`sent ${sig}`);
  let resends = 0;
  const read = async () => {
    const st = await status(sig);
    if (st?.err) return { outcome: 'failed', sig, err: st.err, resends };
    if (st?.confirmationStatus === 'confirmed' || st?.confirmationStatus === 'finalized') return { outcome: 'confirmed', sig, resends };
    return null;
  };
  for (;;) {
    const done = await read();
    if (done) return done;
    if ((await height()) > lastValidBlockHeight) return (await read()) ?? { outcome: 'unknown', sig, resends };
    await Promise.allSettled(again.map(async (f) => f(raw)));
    resends += 1;
    await sleep(everyMs);
  }
}
