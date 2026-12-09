// A create the wallet sent and the chain has not answered holds Create: after Start over,
// after a reload and in another tab. A second create makes a second coin with its own opening buy.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { clearGateAudit } from '../../lib/heat/gateAudit';
import { parseHeatReading } from '../../lib/heat/heatOracle';

const { uploadFile, uploadJson, writeContractAsync, waitForTransactionReceipt, getTransactionReceipt, toastError, fetchHeat, wallet } = vi.hoisted(() => ({
  uploadFile: vi.fn(),
  uploadJson: vi.fn(),
  writeContractAsync: vi.fn(),
  waitForTransactionReceipt: vi.fn(),
  getTransactionReceipt: vi.fn(),
  toastError: vi.fn(),
  fetchHeat: vi.fn(),
  wallet: { address: undefined as string | undefined },
}));

vi.mock('framer-motion', () => {
  const pass = new Proxy({}, { get: () => ({ children, ...p }: { children?: React.ReactNode }) => <div {...p}>{children}</div> });
  return { m: { ...pass, div: ({ children, ...p }: { children?: React.ReactNode }) => <div {...p}>{children}</div> }, motion: pass, AnimatePresence: ({ children }: { children?: React.ReactNode }) => <>{children}</>, LazyMotion: ({ children }: { children?: React.ReactNode }) => <>{children}</>, domAnimation: {} };
});
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: toastError, warning: vi.fn(), info: vi.fn() } }));
vi.mock('../../hooks/useIrysUpload', () => ({ useIrysUpload: () => ({ uploadFile, uploadJson }) }));
vi.mock('wagmi', () => ({
  useAccount: () => ({ address: wallet.address }),
  useWriteContract: () => ({ writeContractAsync, isPending: false }),
  usePublicClient: () => ({ waitForTransactionReceipt, getTransactionReceipt }),
  useReadContract: () => ({ data: undefined }),
}));
vi.mock('../../lib/heat/heatClient', () => ({
  fetchHeat: (...args: unknown[]) => fetchHeat(...args),
  isSupportedHeatAddress: () => true,
  clearHeatCache: () => {},
  HeatUnavailableError: class HeatUnavailableError extends Error {},
}));

import { TransactionReceiptNotFoundError } from 'viem';
import { CurveCreatePanel } from './CurveCreatePanel';

const LAUNCHER = ('0x' + '1'.repeat(40)) as `0x${string}`;
const MAKER = '0x71be63f3384f5fb98995898a86b02fb2426c5788';
const HASH = `0x${'ab'.repeat(32)}`;
const KEY = `tegridy:swap-pending:v1:1:${MAKER}`;
const held = JSON.stringify([{ hash: HASH, nonce: 5, what: 'Create TWLJR with 0.5 ETH', sentAt: Date.now(), other: true }]);
const notes = () => JSON.parse(localStorage.getItem(KEY) ?? '[]') as { hash: string; what: string; other?: boolean }[];

function reading() {
  const now = Math.floor(Date.now() / 1000);
  return parseHeatReading({ address: MAKER, degrees: 195.54, tier: 'Resident', is_cold: false, held_since_unix: now - 400 * 86_400, as_of_unix: now - 3_600, token_count: 1, breakdown: [] });
}
const panel = () => render(<MemoryRouter><CurveCreatePanel launcher={LAUNCHER} chainId={1} /></MemoryRouter>);
function fill() {
  fireEvent.change(screen.getByLabelText(/token name/i), { target: { value: 'Towelie Jr' } });
  fireEvent.change(screen.getByLabelText(/token symbol/i), { target: { value: 'twljr' } });
  fireEvent.change(screen.getByLabelText(/^token image$/i), { target: { files: [new File([new Uint8Array(2048)], 'coin.png', { type: 'image/png' })] } });
}

beforeEach(() => {
  localStorage.clear();
  clearGateAudit();
  wallet.address = MAKER;
  fetchHeat.mockReset().mockImplementation(async () => reading());
  uploadFile.mockReset().mockResolvedValue('imgTx');
  uploadJson.mockReset().mockResolvedValue('metaTx');
  writeContractAsync.mockReset().mockResolvedValue(HASH);
  waitForTransactionReceipt.mockReset().mockRejectedValue(new TransactionReceiptNotFoundError({ hash: HASH as `0x${string}` }));
  getTransactionReceipt.mockReset().mockRejectedValue(new TransactionReceiptNotFoundError({ hash: HASH as `0x${string}` }));
  toastError.mockReset();
});

describe('a curve create the chain has not answered', () => {
  it('is noted at the wallet, and holds Create after Start over', async () => {
    panel();
    fill();
    fireEvent.change(screen.getByLabelText(/opening buy/i), { target: { value: '0.5' } });
    fireEvent.click(screen.getByRole('button', { name: /create launch/i }));
    await screen.findByRole('button', { name: /start over/i });
    expect(notes()).toHaveLength(1);
    expect(notes()[0]).toMatchObject({ hash: HASH, other: true });
    expect(notes()[0]!.what).toBe('Create TWLJR with 0.5 ETH');
    fireEvent.click(screen.getByRole('button', { name: /start over/i }));
    expect(screen.getByRole('button', { name: /waiting for your earlier transaction/i })).toBeDisabled();
    expect(screen.getByRole('status')).toHaveTextContent('Your earlier transaction is not confirmed yet');
  });

  it('holds Create on a fresh page, and a press sends nothing', () => {
    localStorage.setItem(KEY, held);
    panel();
    fill();
    const button = screen.getByRole('button', { name: /waiting for your earlier transaction/i });
    expect(button).toBeDisabled();
    fireEvent.click(button);
    expect(writeContractAsync).not.toHaveBeenCalled();
  });

  it('asks again before the wallet: a note written during the image upload stops the create', async () => {
    uploadFile.mockReset().mockImplementation(async () => {
      localStorage.setItem(KEY, held);
      return 'imgTx';
    });
    panel();
    fill();
    fireEvent.click(screen.getByRole('button', { name: /create launch/i }));
    await waitFor(() => expect(toastError).toHaveBeenCalledWith('Your earlier transaction is not confirmed yet, so this one was not sent.'));
    expect(writeContractAsync).not.toHaveBeenCalled();
  });

  it('is told at the press as well, for a note another tab wrote after the page drew', async () => {
    panel();
    fill();
    localStorage.setItem(KEY, held);
    fireEvent.click(screen.getByRole('button', { name: /create launch/i }));
    await waitFor(() => expect(toastError).toHaveBeenCalled());
    expect(uploadFile, 'the image was signed and uploaded for a create that could not be sent').not.toHaveBeenCalled();
    expect(writeContractAsync).not.toHaveBeenCalled();
  });
});
