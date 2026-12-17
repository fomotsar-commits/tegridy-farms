import { TransactionReceiptNotFoundError, WaitForTransactionReceiptTimeoutError, type Client, type TransactionReceipt, type WaitForTransactionReceiptParameters } from 'viem';
import { getTransaction, getTransactionReceipt, waitForTransactionReceipt } from 'viem/actions';
import type { Config } from 'wagmi';

// A TRANSACTION IN A BLOCK WHOSE RECEIPT NO NODE GIVES IS UNREAD, NOT PENDING. viem 2.58
// keeps polling there, where 2.56.8 threw within seconds, so a screen sat on "Confirming"
// for the wait's whole timeout. Every wait on a wagmi client is raced against this watch.

// Ten seconds lets a node a block behind index the receipt. The warning must follow within
// about twenty: a swap quote older than thirty only refreshes on the next press.
export const MINED_UNREAD_AFTER_MS = 10_000;
const LOOK_EVERY_MS = 5_000;
// One empty answer can be one node of the roster running a block behind the others.
const EMPTY_ANSWERS = 2;

/**
 * Rejects with the timeout's own error, which every surface reads as unread and the query client
 * does not retry, when a mined transaction's receipt keeps being answered empty. A receipt it
 * reads settles a one-confirmation wait (viem would hold it for another block) and ends the watch
 * on a deeper one: after reading a receipt itself, the watch never calls that transaction unread.
 */
function watchMined(client: Client, wait: WaitForTransactionReceiptParameters, ended: AbortSignal): Promise<TransactionReceipt> {
  const { hash, confirmations = 1 } = wait;
  return new Promise((resolve, reject) => {
    let minedSince: number | undefined;
    let empty = 0;
    const look = async () => {
      const tx = await getTransaction(client, { hash }).catch(() => undefined);
      // A read that failed says nothing: only a transaction read as in no block starts over.
      if (tx?.blockNumber === null) {
        minedSince = undefined;
        empty = 0;
      } else if (tx) minedSince ??= Date.now();
      if (minedSince !== undefined) {
        // null: the node answered, and has no receipt. undefined: the read failed.
        const receipt = await getTransactionReceipt(client, { hash }).catch((error: unknown) =>
          error instanceof TransactionReceiptNotFoundError ? null : undefined,
        );
        if (receipt) return confirmations <= 1 ? resolve(receipt) : undefined;
        // Only an empty answer can end the wait: a failed read never does.
        if (receipt === null) {
          empty += 1;
          if (empty >= EMPTY_ANSWERS && Date.now() - minedSince >= MINED_UNREAD_AFTER_MS) {
            return reject(new WaitForTransactionReceiptTimeoutError({ hash }));
          }
        }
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
      watchMined(client, parameters, ended.signal),
    ]);
  } finally {
    // Stops both: viem's polling is cancelled by the signal, the watch by its listener.
    ended.abort();
  }
}

/**
 * wagmi's waitForTransactionReceipt calls the client's own method of that name, and a public
 * client built from it keeps it, so hook waits and direct waits both pass through here.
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
