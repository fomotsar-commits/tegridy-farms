// Did a failed send certainly not leave? Only then may a page drop its "wallet is asking" mark:
// a request that timed out can still be sent by the wallet. Certain: the wallet said no, it was
// never asked (wrong network, no connector), or the node refused it before taking it (not enough
// ETH, failed estimate). Anything else is unknown. viem calls any -32603 from a contract write
// "reverted", so that wrapper proves nothing.
import { ExecutionRevertedError, InsufficientFundsError } from 'viem';
import { isUserRejection } from '../txErrors';

/** Thrown by viem or wagmi before the wallet is asked to send. */
const NEVER_ASKED = new Set([
  'AccountNotFoundError',
  'ChainMismatchError',
  'ChainNotConfiguredError',
  'ChainNotFoundError',
  'ConnectorAccountNotFoundError',
  'ConnectorChainMismatchError',
  'ConnectorNotConnectedError',
  'ConnectorUnavailableReconnectingError',
  'ProviderNotFoundError',
]);
/** viem's names for a node that would not take the transaction. */
const REFUSED_BY_NODE = new Set(['ExecutionRevertedError', 'InsufficientFundsError']);

const refusalWords = (said: unknown): boolean => {
  if (typeof said !== 'string') return false;
  const m = said.toLowerCase();
  return ExecutionRevertedError.nodeMessage.test(m) || InsufficientFundsError.nodeMessage.test(m);
};

export function nothingWasSent(error: unknown): boolean {
  if (isUserRejection(error)) return true;
  let current: unknown = error;
  for (let depth = 0; depth < 8 && current && typeof current === 'object'; depth++) {
    const e = current as { name?: string; data?: { message?: unknown; originalError?: { message?: unknown } }; cause?: unknown };
    if (e.name && (NEVER_ASKED.has(e.name) || REFUSED_BY_NODE.has(e.name))) return true;
    // MetaMask hands the node's own refusal inside an "internal error".
    if (refusalWords(e.data?.message) || refusalWords(e.data?.originalError?.message)) return true;
    current = e.cause;
  }
  return false;
}
