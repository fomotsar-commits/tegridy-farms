// The errors a page really receives: a wallet's raw answer, wrapped by viem on the way out.
// Built through viem's own send actions, so a test cannot hold a shape the library never makes.
import { createWalletClient, custom } from 'viem';
import { mainnet } from 'viem/chains';

export type WalletAnswer = { code?: number; message: string; data?: unknown };

/** A WalletConnect request that ran out of time. The wallet can still send it. */
export const REQUEST_EXPIRED: WalletAnswer = { code: -32000, message: 'Request expired. Please try again.' };
export const REFUSED: WalletAnswer = { code: 4001, message: 'User rejected the request.' };
export const NO_FUNDS: WalletAnswer = { code: -32000, message: 'insufficient funds for gas * price + value: have 0 want 100' };

const ABI = [{ type: 'function', name: 'swapExactETHForTokens', stateMutability: 'payable', inputs: [{ name: 'a', type: 'uint256' }], outputs: [] }] as const;
const FROM = '0x00000000000000000000000000000000000000aa';
const TO = '0x00000000000000000000000000000000000000bb';

/** What the page is handed when the wallet answers the send with `answer`, or sits on `walletChain`. */
export async function walletError(
  answer: WalletAnswer,
  { via = 'writeContract', walletChain = '0x1' }: { via?: 'writeContract' | 'sendTransaction'; walletChain?: string } = {},
): Promise<Error> {
  const provider = {
    request: async ({ method }: { method: string }) => {
      if (method === 'eth_chainId') return walletChain;
      // viem asks again by this name after some errors; wallets do not have it.
      if (method === 'wallet_sendTransaction') throw Object.assign(new Error('Method not found'), { code: -32601 });
      throw Object.assign(new Error(answer.message), answer);
    },
  };
  const client = createWalletClient({ account: FROM, chain: mainnet, transport: custom(provider, { retryCount: 0 }) });
  try {
    if (via === 'writeContract') await client.writeContract({ address: TO, abi: ABI, functionName: 'swapExactETHForTokens', args: [1n], value: 1n });
    else await client.sendTransaction({ to: TO, value: 1n });
  } catch (e) {
    return e as Error;
  }
  throw new Error('the wallet answered, but nothing was thrown');
}
