/**
 * The surfaces that report a receipt INLINE rather than as a toast: a revert
 * reads as reverted, and a receipt nobody could read reads as "we can't tell".
 *
 * wagmi THROWS on a reverted receipt (lib/txErrors.ts), so each of these saw a
 * real revert on `isError`, which none of them read:
 *   - ShieldPositionCard's "reverted" line never rendered: a reverted repay
 *     showed nothing at all.
 *   - Step5_Deploy's revert panel never showed, and an unreadable deploy
 *     re-armed "Deploy Collection" in silence — a second click is a second
 *     collection.
 *   - The bungalow pools' "Last tx" line said "· pending" for good.
 * The errors below are the real viem types wagmi throws.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { CallExecutionError, ExecutionRevertedError, TransactionReceiptNotFoundError, parseEther } from 'viem';

const USER = '0x1111111111111111111111111111111111111111' as const;
const LENDING = '0x2222222222222222222222222222222222222222' as const;
const HASH = `0x${'ab'.repeat(32)}` as const;
const TOKEN = '0x3ec2156d4c0a9cbdab4a016633b7bcf6a8d68ea2' as const;
/** What each line adds for a transaction that is still pending. */
const STILL_PENDING = "If your wallet or the explorer still shows it pending, don't send it again: speed it up or cancel it in your wallet.";

const w = vi.hoisted(() => ({
  chainId: 1,
  receiptError: undefined as unknown,
  /** The wallet replaced the tx: viem RESOLVES with this other tx's success receipt. */
  replacedReason: undefined as 'cancelled' | 'replaced' | 'repriced' | undefined,
  reads: new Map<string, unknown>(),
  /** useReadContract answers, by functionName (the shield card's WETH reads). */
  single: new Map<string, unknown>(),
  /** The functionName of each of those reads that was asked for again. */
  refetched: [] as string[],
  /** When set, those reads come back only once it resolves. */
  refetchHold: undefined as Promise<void> | undefined,
  /** The wallet has not answered yet: no hash, the send is pending. */
  walletPending: false,
  /** Sent, and the receipt wait is still running. */
  waiting: false,
}));

vi.mock('wagmi', async () => {
  const { vi: v } = await import('vitest');
  const idle = { isLoading: false, isSuccess: false, isError: false, error: null, data: undefined };
  return {
    useAccount: () => ({ address: USER, isConnected: true }),
    useChainId: () => w.chainId,
    useSwitchChain: () => ({ switchChain: () => {} }),
    usePublicClient: () => undefined,
    useReadContract: ({ functionName }: { functionName: string }) => ({
      data: w.single.get(functionName),
      refetch: () => {
        w.refetched.push(functionName);
        return w.refetchHold ?? Promise.resolve();
      },
    }),
    useReadContracts: ({ contracts }: { contracts: { functionName: string }[] }) => ({
      data: contracts.map((q) =>
        w.reads.has(q.functionName)
          ? { status: 'success', result: w.reads.get(q.functionName) }
          : { status: 'failure', error: new Error(`unmocked ${q.functionName}`) },
      ),
      isLoading: false,
      refetch: () => Promise.resolve(),
    }),
    useWriteContract: () => ({
      writeContract: v.fn(),
      writeContractAsync: () => Promise.resolve(HASH),
      data: HASH,
      isPending: false,
    }),
    useSendTransaction: () => ({ sendTransaction: v.fn(), data: w.walletPending ? undefined : HASH, isPending: w.walletPending, error: null, reset: v.fn() }),
    useWaitForTransactionReceipt: ({ hash, onReplaced }: { hash?: string; onReplaced?: (r: unknown) => void }) => {
      if (hash && w.replacedReason) {
        onReplaced?.({ reason: w.replacedReason, replacedTransaction: { hash } });
        return {
          isLoading: false, isSuccess: true, isError: false, error: null,
          data: { status: 'success', transactionHash: `0x${'cd'.repeat(32)}`, logs: [], blockNumber: 1n },
        };
      }
      if (hash && w.waiting) return { ...idle, isLoading: true };
      return hash && w.receiptError !== undefined
        ? { isLoading: false, isSuccess: false, isError: true, error: w.receiptError, data: undefined }
        : idle;
    },
  };
});

/** The loan book's read of a transaction the shield card could not read: the loans it touched. */
const recordLoanTx = vi.hoisted(() =>
  vi.fn((_hash: string): Promise<{ loans: { loanId: string; status: string }[] }> => Promise.resolve({ loans: [] })),
);
// A confirmed repayment is recorded and the book read again; the card is rendered without the
// app's query client here.
const refreshBook = vi.hoisted(() => vi.fn());
vi.mock('../lib/gondi/offerBook', async (actual) => ({ ...(await actual<object>()), recordLoanTx, useRefreshBook: () => refreshBook }));

vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() } }));
vi.mock('framer-motion', () => {
  const Div = ({ children, ...props }: { children?: React.ReactNode }) => <div {...props}>{children}</div>;
  const passthrough = new Proxy({}, { get: () => Div });
  return { m: passthrough, motion: passthrough, AnimatePresence: ({ children }: { children?: React.ReactNode }) => <>{children}</> };
});

import { ShieldPositionCard } from './shield/ShieldPositionCard';
import { useStepSenders } from '../hooks/useReceiptOutcome';
import { Step5_Deploy } from './launchpad/wizard/Step5_Deploy';
import { initialState } from './launchpad/wizard/wizardReducer';
import { EvmLighthousePoolLive } from './bungalow/EvmLighthousePoolLive';
import { EvmLadderPoolLive } from './bungalow/EvmLadderPoolLive';
import { buildSnapshot } from '../lib/shield/positions';
import type { Bungalow } from '../lib/bungalows';

const REVERT = () => new CallExecutionError(new ExecutionRevertedError({ message: 'execution reverted' }), {});
const UNREAD = () => new TransactionReceiptNotFoundError({ hash: HASH });
const text = () => document.body.textContent ?? '';

beforeEach(() => {
  w.chainId = 1;
  w.receiptError = undefined;
  w.replacedReason = undefined;
  w.reads = new Map();
  w.single = new Map();
  w.refetched = [];
  w.refetchHold = undefined;
  w.walletPending = false;
  w.waiting = false;
  recordLoanTx.mockReset().mockResolvedValue({ loans: [] });
});

describe('ShieldPositionCard', () => {
  const now = Math.floor(Date.now() / 1000);
  const start = BigInt(now - 86_400);
  // A Gondi loan due in 2 h, as useMyLoans hands it over after the getLoanHash check.
  const position = buildSnapshot(
    [
      {
        loanId: 4,
        venue: 'tegridy-nft-lending',
        lendingContract: LENDING,
        loan: {
          borrower: USER,
          nftCollateralTokenId: 7n,
          nftCollateralAddress: TOKEN,
          principalAddress: '0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2',
          principalAmount: parseEther('1'),
          startTime: start,
          duration: BigInt(86_400 + 7200),
          tranche: [{ loanId: 4n, floor: 0n, principalAmount: parseEther('1'), lender: LENDING, accruedInterest: 0n, startTime: start, aprBps: 1000n }],
          protocolFee: 500n,
          lenderRefinanceDisabled: false,
        },
      },
    ],
    now,
  ).positions[0]!;

  // WETH held and approved, so the card reaches the repayment step, where the receipt lines live.
  beforeEach(() => {
    w.single = new Map<string, unknown>([['balanceOf', parseEther('5')], ['allowance', parseEther('5')]]);
  });

  it("reaches the repayment step, so the lines below are the repay's own", () => {
    render(<ShieldPositionCard position={position} />);
    expect(screen.getByRole('button', { name: 'Review and sign repayment' })).toBeInTheDocument();
  });

  it('a thrown revert shows the "reverted, nothing was repaid" line', () => {
    w.receiptError = REVERT();
    render(<ShieldPositionCard position={position} />);
    expect(screen.getByText(/reverted on-chain\. Nothing was repaid/i)).toBeInTheDocument();
    expect(text()).not.toMatch(/can.?t tell/i);
  });

  it('an unreadable receipt says we cannot tell, with the explorer link — never reverted', async () => {
    w.receiptError = UNREAD();
    render(<ShieldPositionCard position={position} />);
    expect(await screen.findByText(/can.?t tell whether it went\s+through/i)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /check it on the explorer/i }).getAttribute('href')).toContain(HASH);
    expect(text()).toContain(STILL_PENDING);
    expect(text()).not.toMatch(/reverted on-chain/i);
    expect(text()).not.toMatch(/Repayment confirmed/i);
  });

  it('an unread step reads the WETH again, so the card does not offer a step that landed', () => {
    w.receiptError = UNREAD();
    render(<ShieldPositionCard position={position} />);
    expect(w.refetched).toEqual(expect.arrayContaining(['balanceOf', 'allowance']));
  });

  it.each([
    ['wrap', 0n, parseEther('5'), 'Review and sign: wrap ETH to WETH', 'if the wrap landed, wrapping again turns more of your ETH into WETH, which you can unwrap.'],
    ['approval', parseEther('5'), 0n, 'Review and sign: approve WETH', 'if the approval landed, a second one only costs gas.'],
  ])('an unread %s is priced as itself, not as a repayment', async (_, held, approved, button, cost) => {
    w.single = new Map<string, unknown>([['balanceOf', held], ['allowance', approved]]);
    w.receiptError = UNREAD();
    render(<ShieldPositionCard position={position} />);
    fireEvent.click(await screen.findByRole('button', { name: button }));
    expect(text()).toContain(cost);
    expect(text()).not.toContain('if a repayment landed');
  });

  // That read is the card's own proof. Until it is back the button waits and the card says
  // nothing; a step it shows done leaves no "we can't tell" under the next step's button.
  it('while the WETH is read again after an unread step, the button waits and no line shows', async () => {
    w.receiptError = UNREAD();
    render(<ShieldPositionCard position={position} />);
    expect((screen.getByRole('button', { name: 'Waiting for the chain…' }) as HTMLButtonElement).disabled).toBe(true);
    expect(text()).not.toMatch(/can.?t tell/i);
    expect(await screen.findByText(/can.?t tell whether it went\s+through/i)).toBeInTheDocument();
    expect((screen.getByRole('button', { name: 'Review and sign repayment' }) as HTMLButtonElement).disabled).toBe(false);
  });

  it('an unread approval the allowance read shows done leaves no line: the card is on the repayment', async () => {
    w.single = new Map<string, unknown>([['balanceOf', parseEther('5')], ['allowance', 0n]]);
    w.receiptError = UNREAD();
    const view = render(<ShieldPositionCard position={position} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Review and sign: approve WETH' }));
    expect(text()).toContain('if the approval landed');
    w.single.set('allowance', parseEther('5'));
    view.rerender(<ShieldPositionCard position={position} />);
    expect(screen.getByRole('button', { name: 'Review and sign repayment' })).toBeInTheDocument();
    expect(text()).not.toMatch(/can.?t tell/i);
    // Asked for again later (what is owed grew past it), it is a new approval: the old line stays down.
    w.single.set('allowance', 0n);
    view.rerender(<ShieldPositionCard position={position} />);
    expect(screen.getByRole('button', { name: 'Review and sign: approve WETH' })).toBeInTheDocument();
    expect(text()).not.toMatch(/can.?t tell/i);
  });

  it('an unread wrap the WETH read shows done leaves no line either', async () => {
    w.single = new Map<string, unknown>([['balanceOf', 0n], ['allowance', parseEther('5')]]);
    w.receiptError = UNREAD();
    const view = render(<ShieldPositionCard position={position} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Review and sign: wrap ETH to WETH' }));
    expect(text()).toContain('if the wrap landed');
    w.single.set('balanceOf', parseEther('5'));
    view.rerender(<ShieldPositionCard position={position} />);
    expect(screen.getByRole('button', { name: 'Review and sign repayment' })).toBeInTheDocument();
    expect(text()).not.toMatch(/can.?t tell/i);
  });

  // A repayment that landed spent the allowance: read again, the card would offer the approval
  // of a loan already repaid. So an unread repayment asks the book, which reads that
  // transaction itself; one it recorded stands confirmed, as a repayment read here does. The
  // card touches no list (it is rendered here with no query client): the loan leaves in its time.
  const bookSays = (status: string, loanId = '4') => recordLoanTx.mockResolvedValue({ loans: [{ loanId, status }] });
  const unreadRepayment = () => {
    const view = render(<ShieldPositionCard position={position} />);
    fireEvent.click(screen.getByRole('button', { name: 'Review and sign repayment' }));
    w.refetched = [];
    w.receiptError = UNREAD();
    view.rerender(<ShieldPositionCard position={position} />);
  };

  it('an unread repayment asks the book about that transaction, and reads no WETH again', async () => {
    unreadRepayment();
    await waitFor(() => expect(recordLoanTx).toHaveBeenCalledWith(HASH));
    // The book recorded no repayment in it: the line shows, under the repayment's own button.
    expect(await screen.findByText(/can.?t tell whether it went\s+through/i)).toBeInTheDocument();
    expect(text()).toContain('if a repayment landed');
    expect(screen.getByRole('button', { name: 'Review and sign repayment' })).toBeInTheDocument();
    expect(w.refetched).toEqual([]);
  });

  it('while the book is asked about an unread repayment, the button waits and no line shows', async () => {
    let answer!: () => void;
    recordLoanTx.mockReturnValue(new Promise((resolve) => { answer = () => resolve({ loans: [] }); }));
    unreadRepayment();
    const waiting = () => expect((screen.getByRole('button', { name: 'Waiting for the chain…' }) as HTMLButtonElement).disabled).toBe(true);
    waiting();
    await new Promise((resolve) => setTimeout(resolve, 100));
    waiting();
    expect(text()).not.toMatch(/can.?t tell/i);
    answer();
    expect(await screen.findByText(/can.?t tell whether it went\s+through/i)).toBeInTheDocument();
  });

  it('an unread repayment the book recorded reads as confirmed, with no "can\'t tell" line', async () => {
    bookSays('repaid');
    unreadRepayment();
    expect(await screen.findByText(/Repayment confirmed on-chain/)).toBeInTheDocument();
    expect(text()).not.toMatch(/can.?t tell/i);
  });

  it('a confirmation from the book belongs to that transaction: the next send starts clean', async () => {
    bookSays('repaid');
    const view = render(<ShieldPositionCard position={position} />);
    fireEvent.click(screen.getByRole('button', { name: 'Review and sign repayment' }));
    w.receiptError = UNREAD();
    view.rerender(<ShieldPositionCard position={position} />);
    expect(await screen.findByText(/Repayment confirmed on-chain/)).toBeInTheDocument();
    // Sent again: the wallet has not answered yet, so there is no transaction to speak of.
    w.walletPending = true;
    view.rerender(<ShieldPositionCard position={position} />);
    expect(text()).not.toMatch(/Repayment confirmed/);
  });

  it.each([
    ['closed this loan some other way', 'liquidated', '4'],
    ['repaid another loan', 'repaid', '9'],
    ['opened this loan', 'open', '4'],
  ])('a transaction the book says %s is no confirmation of this repayment', async (_, status, loanId) => {
    bookSays(status, loanId);
    unreadRepayment();
    expect(await screen.findByText(/can.?t tell whether it went\s+through/i)).toBeInTheDocument();
    expect(text()).not.toMatch(/Repayment confirmed/);
  });

  it('a book that fails to answer proves nothing: the line shows', async () => {
    recordLoanTx.mockRejectedValue(new Error('The offer book answered 404'));
    unreadRepayment();
    expect(await screen.findByText(/can.?t tell whether it went\s+through/i)).toBeInTheDocument();
  });

  // Once the wallet has answered, the step is on the chain, where a wait can last 30 minutes.
  it('a sent step that waits on the chain says so, and names the wallet only before it is sent', () => {
    w.waiting = true;
    render(<ShieldPositionCard position={position} />);
    expect((screen.getByRole('button', { name: 'Waiting for the chain…' }) as HTMLButtonElement).disabled).toBe(true);
    expect(text()).not.toContain('Waiting for your wallet');
  });

  it('a step the wallet has not answered yet says Waiting for your wallet', () => {
    w.walletPending = true;
    render(<ShieldPositionCard position={position} />);
    expect((screen.getByRole('button', { name: 'Waiting for your wallet…' }) as HTMLButtonElement).disabled).toBe(true);
  });

  // The shield lists the borrower's side only, so its card leaves the screen on any wallet
  // switch and is new when it comes back. The list keeps who sent a step from it: back on
  // screen for that wallet, the card reads its WETH again, and its button waits for that read.
  function Listed({ shown }: { shown: boolean }) {
    const senders = useStepSenders();
    return shown ? <ShieldPositionCard position={position} senders={senders} /> : null;
  }
  it('a card back on screen for the wallet that sent a wrap from it reads the WETH again first', async () => {
    w.single = new Map<string, unknown>([['balanceOf', 0n], ['allowance', parseEther('5')]]);
    const view = render(<Listed shown />);
    expect(w.refetched).toEqual([]);
    fireEvent.click(screen.getByRole('button', { name: 'Review and sign: wrap ETH to WETH' }));
    view.rerender(<Listed shown={false} />);
    let release = () => {};
    w.refetchHold = new Promise<void>((r) => {
      release = r;
    });
    view.rerender(<Listed shown />);
    expect((screen.getByRole('button', { name: 'Reading your WETH…' }) as HTMLButtonElement).disabled).toBe(true);
    expect(w.refetched).toEqual(expect.arrayContaining(['balanceOf', 'allowance']));
    w.single = new Map<string, unknown>([['balanceOf', parseEther('5')], ['allowance', parseEther('5')]]);
    release();
    expect(await screen.findByRole('button', { name: 'Review and sign repayment' })).toBeInTheDocument();
  });

  it('a card new on screen for a wallet that sent nothing from it reads nothing again', () => {
    render(<Listed shown />);
    expect(w.refetched).toEqual([]);
    expect(screen.getByRole('button', { name: 'Review and sign repayment' })).toBeInTheDocument();
  });

  it('a repay the wallet cancelled says it did not happen, never "Repayment confirmed"', () => {
    w.replacedReason = 'cancelled';
    render(<ShieldPositionCard position={position} />);
    expect(screen.getByText(/cancelled in your wallet, so it did not happen/i)).toBeInTheDocument();
    expect(text(), 'a cancel read as the repay').not.toMatch(/Repayment confirmed/i);
  });
});

describe('Step5_Deploy', () => {
  const deploy = () => render(<Step5_Deploy state={initialState} dispatch={vi.fn()} onBack={vi.fn()} />);

  it('a thrown revert shows the revert panel', () => {
    w.receiptError = REVERT();
    deploy();
    expect(screen.getByText(/Deploy transaction reverted on-chain — no collection was created/)).toBeInTheDocument();
    expect(text()).not.toMatch(/can.?t tell/i);
  });

  it('an unreadable receipt warns that a second deploy is a second collection — never reverted', () => {
    w.receiptError = UNREAD();
    deploy();
    expect(screen.getByText(/can.?t tell whether the collection\s+was created/i)).toBeInTheDocument();
    expect(text()).toMatch(/a second deploy creates a second collection/i);
    expect(text()).toContain(STILL_PENDING);
    expect(text()).not.toMatch(/reverted on-chain/i);
  });

  it('a deploy the wallet cancelled says no collection was created, and never "Deployed"', () => {
    w.replacedReason = 'cancelled';
    deploy();
    expect(screen.getByText(/cancelled in your wallet: an empty transaction confirmed in its place, so no collection was created/i)).toBeInTheDocument();
    expect(text(), 'a cancel read as the deploy, and locked the button').not.toMatch(/Deployed ✓/);
  });
});

describe('bungalow pools: the "Last tx" line', () => {
  const E18 = 10n ** 18n;
  const future = BigInt(now() + 30 * 86_400);
  function now() {
    return Math.floor(Date.now() / 1000);
  }
  const base = (stakePool: string) =>
    ({
      id: 'drb',
      name: 'DRB',
      symbol: 'DRB',
      chain: 'base',
      address: TOKEN,
      stakePool,
      status: 'SETTLED',
      tagline: 'x',
      thumb: '/art/x.jpg',
      live: false,
    }) as unknown as Bungalow & { stakePool: string };

  beforeEach(() => {
    w.chainId = 8453;
    w.reads = new Map<string, unknown>([
      ['totalSupply', 200n * E18],
      ['totalBoosted', 200n * E18],
      ['rewardSurplus', 60n * E18],
      ['balanceOf', 260n * E18],
      ['rewardRate', 1_000n],
      ['periodFinish', future],
      ['rewardsDuration', BigInt(60 * 86_400)],
      ['decimals', 18],
      ['earned', 5n * E18],
      ['allowance', 0n],
      ['positionsOf', []],
      ['stakingToken', TOKEN],
    ]);
  });

  const POOLS = [
    { name: 'EvmLighthousePoolLive', mount: () => render(<EvmLighthousePoolLive bungalow={base('0x00000000000000000000000000000000000c0FfE')} />), claim: /^claim/i },
    { name: 'EvmLadderPoolLive', mount: () => render(<EvmLadderPoolLive bungalow={base('0x00000000000000000000000000000000000dEcAf')} />), claim: /claim rewards/i },
  ];

  for (const p of POOLS) {
    it(`${p.name}: a thrown revert reads REVERTED, not pending`, async () => {
      w.receiptError = REVERT();
      p.mount();
      fireEvent.click(screen.getByRole('button', { name: p.claim }));
      expect(await screen.findByText(/REVERTED on-chain/)).toBeInTheDocument();
      expect(text()).not.toMatch(/· pending/);
    });

    it(`${p.name}: an unreadable receipt reads "can't tell", not pending and not reverted`, async () => {
      w.receiptError = UNREAD();
      p.mount();
      fireEvent.click(screen.getByRole('button', { name: p.claim }));
      expect(await screen.findByText(/can.?t tell whether it went through/i)).toBeInTheDocument();
      expect(text()).toContain(STILL_PENDING);
      expect(text()).not.toMatch(/· pending/);
      expect(text()).not.toMatch(/REVERTED/);
    });

    it(`${p.name}: a tx the wallet cancelled reads cancelled, not confirmed`, async () => {
      w.replacedReason = 'cancelled';
      p.mount();
      fireEvent.click(screen.getByRole('button', { name: p.claim }));
      expect(await screen.findByText(/cancelled in your wallet, so it did not happen/i)).toBeInTheDocument();
      expect(text(), 'a cancel read as the claim').not.toMatch(/· confirmed/);
    });
  }
});
