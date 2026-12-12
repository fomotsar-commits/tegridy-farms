// Which failed sends may drop the "wallet is asking" mark. Every error here is made by viem's or
// wagmi's own send actions (or is wagmi's own class), never typed by hand.
import { ConnectorAccountNotFoundError, ProviderNotFoundError, createConfig, http } from 'wagmi';
import { sendTransaction } from 'wagmi/actions';
import { mainnet } from 'wagmi/chains';
import { describe, expect, it } from 'vitest';
import { nothingWasSent } from './nothingSent';
import { NO_FUNDS, REFUSED, REQUEST_EXPIRED, walletError, type WalletAnswer } from '../../test-utils/walletErrors';

const VIAS = ['writeContract', 'sendTransaction'] as const;

/** Nothing can have left. */
const CERTAIN: [string, WalletAnswer][] = [
  ['the wallet said no', REFUSED],
  ['not enough ETH for the fee', NO_FUNDS],
  ['not enough ETH, as an internal error', { code: -32603, message: 'insufficient funds for intrinsic transaction cost' }],
  ['not enough ETH, inside MetaMask\'s wrapper', { code: -32603, message: 'Internal JSON-RPC error.', data: { code: -32000, message: 'insufficient funds for gas * price + value' } }],
  ['a failed estimate', { code: 3, message: 'execution reverted: UniswapV2Router: INSUFFICIENT_OUTPUT_AMOUNT', data: '0x' }],
  ['a failed estimate, as invalid input', { code: -32000, message: 'execution reverted' }],
  ['a failed estimate, inside MetaMask\'s wrapper', { code: -32603, message: 'Internal JSON-RPC error.', data: { code: 3, message: 'execution reverted' } }],
];

/** The wallet may still send it, or an earlier try of it already has. */
const UNKNOWN: [string, WalletAnswer][] = [
  ['a WalletConnect request that expired', REQUEST_EXPIRED],
  ['an error with no code', { message: 'Request expired. Please try again.' }],
  ['a bare internal error', { code: -32603, message: 'Internal JSON-RPC error.' }],
  ['a timeout inside the wallet', { code: -32603, message: 'request timed out' }],
  ['a provider that lost its connection', { code: 4900, message: 'disconnected' }],
  ['a nonce already used', { code: -32000, message: 'nonce too low' }],
  ['a transaction the node already has', { code: -32000, message: 'already known' }],
];

describe('nothingWasSent', () => {
  it.each(CERTAIN)('%s: certain', async (_n, answer) => {
    for (const via of VIAS) expect(nothingWasSent(await walletError(answer, { via })), via).toBe(true);
  });

  it.each(UNKNOWN)('%s: unknown', async (_n, answer) => {
    for (const via of VIAS) expect(nothingWasSent(await walletError(answer, { via })), via).toBe(false);
  });

  it('a wallet on another chain is never asked', async () => {
    for (const via of VIAS) expect(nothingWasSent(await walletError(REQUEST_EXPIRED, { via, walletChain: '0x2105' })), via).toBe(true);
  });

  it('a connector that is gone is never asked', async () => {
    const config = createConfig({ chains: [mainnet], connectors: [], multiInjectedProviderDiscovery: false, transports: { [mainnet.id]: http('http://127.0.0.1:9') } });
    const gone = await sendTransaction(config, { to: '0x00000000000000000000000000000000000000bb', value: 1n }).catch((e: unknown) => e);
    expect((gone as Error).name).toBe('ConnectorNotConnectedError');
    expect(nothingWasSent(gone)).toBe(true);
    expect(nothingWasSent(new ProviderNotFoundError())).toBe(true);
    expect(nothingWasSent(new ConnectorAccountNotFoundError({ address: '0x00000000000000000000000000000000000000aa', connector: { name: 'x' } as never }))).toBe(true);
  });

  it('anything it cannot read is unknown', () => {
    for (const odd of [undefined, null, 'boom', new Error('boom'), {}]) expect(nothingWasSent(odd), String(odd)).toBe(false);
  });
});
