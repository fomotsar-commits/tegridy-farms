import { WaitForTransactionReceiptTimeoutError, type Client, type Hash, type WaitForTransactionReceiptParameters } from 'viem';
import { getTransaction, getTransactionReceipt, waitForTransactionReceipt } from 'viem/actions';
import type { Config } from 'wagmi';

// A TRANSACTION IN A BLOCK WHOSE RECEIPT NO NODE GIVES IS UNREAD, NOT PENDING. viem 2.58
// keeps polling there, where 2.56.8 threw within seconds, so a screen sat on "Confirming"
// for the wait's whole timeout. Every wait on a wagmi client is raced against this watch.

// Ten seconds lets a node a block behind index the receipt. The warning must follow within
// about twenty: a swap quote older than thirty only refreshes on the next press.
export const MINED_UNREAD_AFTER_MS = 10_000;
const LOOK_EVERY_MS = 5_000;

/**
 * Never resolves. Rejects once `hash` has been in a block for MINED_UNREAD_AFTER_MS and its
 * receipt still reads as nothing, with the error of the wait's own timeout: every surface
 * reads that as unread, and the app does not retry it. A pending transaction is not ended.
 */
function unreadOnceMined(client: Client, hash: Hash, ended: AbortSignal): Promise<never> {
  return new Promise((_, reject) => {
    let minedSince: number | undefined;
    const look = async () => {
      const tx = await getTransaction(client, { hash }).catch(() => undefined);
      // A read that failed says nothing: only a transaction read as in no block restarts the clock.
      if (tx) minedSince = tx.blockNumber === null ? undefined : (minedSince ?? Date.now());
      if (minedSince !== undefined && Date.now() - minedSince >= MINED_UNREAD_AFTER_MS) {
        const receipt = await getTransactionReceipt(client, { hash }).catch(() => undefined);
        if (!receipt) return reject(new WaitForTransactionReceiptTimeoutError({ hash }));
      }
      if (!ended.aborted) timer = setTimeout(look, LOOK_EVERY_MS);
    };
    let timer = setTimeout(look, LOOK_EVERY_MS);
    ended.addEventListener('abort', () => clearTimeout(timer), { once: true });
  });
}

async function watchedWait(client: Client, parameters: WaitForTransactionReceiptParameters) {
  const ended = new AbortController();
  parameters.signal?.addEventListener('abort', () => ended.abort(), { once: true });
  if (parameters.signal?.aborted) ended.abort();
  try {
    return await Promise.race([
      waitForTransactionReceipt(client, { ...parameters, signal: ended.signal }),
      unreadOnceMined(client, parameters.hash, ended.signal),
    ]);
  } finally {
    ended.abort();
  }
}

/**
 * Puts the watch on every client `config` hands out. wagmi's action calls a client's own
 * `waitForTransactionReceipt` when it has one, and a public client built from that client
 * keeps it, so hook waits and direct waits both pass through here.
 */
export function watchReceiptWaits<C extends Pick<Config, 'getClient'>>(config: C): C {
  const getClient = config.getClient;
  const watched = new WeakSet<object>();
  config.getClient = ((parameters) => {
    const client = getClient(parameters);
    if (!watched.has(client)) {
      watched.add(client);
      Object.assign(client, {
        waitForTransactionReceipt: (wait: WaitForTransactionReceiptParameters) => watchedWait(client, wait),
      });
    }
    return client;
  }) as C['getClient'];
  return config;
}
