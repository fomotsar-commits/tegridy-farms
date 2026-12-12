// THE WORDING, PINNED WHERE THE USER READS IT.
//
// automation.test.ts pins the strings. This pins that they reach the screen —
// including on the screen a user is most likely to be looking at when it matters,
// the one with a red row and a big button on it. A constant nobody renders proves
// nothing about what a borrower was told.
//
// The states asserted hardest are the ones that decide whether this feature
// helps or harms:
//
//   unreadable  — the loans could not be read. This must NOT render as "no
//                 positions at risk". A calm screen during an outage is the failure mode.
//   at-risk     — a loan hours from its deadline. The "you execute this yourself"
//                 sentence must be on screen alongside the button, not a tab away.
//   overdue     — Gondi refuses repayment from the deadline second on
//                 (LoanExpiredError), so no signature may be offered past it.

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { toast } from 'sonner';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { parseEther, TransactionReceiptNotFoundError, type Address } from 'viem';
import type { Loan } from '../../lib/gondi/loanMath';
import { noteReplacement } from '../../lib/txErrors';
import {
  buildSnapshot,
  idleSnapshot,
  loadingSnapshot,
  unreadableSnapshot,
  type RawLoanRead,
  type ShieldPositionsSnapshot,
} from '../../lib/shield/positions';

const NOW = Math.floor(Date.now() / 1000);
const BORROWER = '0x1111111111111111111111111111111111111111' as Address;
const LENDER = '0x2222222222222222222222222222222222222222' as Address;
const LENDING = '0x5555555555555555555555555555555555555555' as Address;
const NAKA = '0xd774557b647330C91Bf44cfEAB205095f7E6c367' as Address;
const WETH = '0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2' as Address;

const state = vi.hoisted(() => ({
  snapshot: null as unknown,
  chainId: 1,
  /** useReadContract answers, by functionName. Undefined = the read has not answered. */
  reads: {} as Record<string, bigint | undefined>,
  /** The wallet on screen; the borrower when unset. */
  address: undefined as string | undefined,
  /** The one send: the card that sent it alone sees its hash, as each wagmi hook is its own. */
  send: {
    by: null as object | null,
    hash: undefined as `0x${string}` | undefined,
    /** The wallet's prompt is open; `refused`: it was rejected or failed to send. */
    pending: false,
    refused: false,
    waiting: false,
    confirmed: false,
    unread: false,
    /** The receipt is this transaction's: the step was replaced at its nonce. */
    receiptHash: undefined as `0x${string}` | undefined,
  },
  sends: 0,
  /** What the last press asked the wallet to send. */
  sent: null as Record<string, unknown> | null,
  /** The transactions the book was asked to record, and how often it was read again. */
  recorded: [] as string[],
  bookReads: 0,
  /** The functionName of each read asked for again. */
  refetched: [] as string[],
  /** Every read asked for again fails to come back (TanStack's `isError`). */
  refetchFails: false,
  alerts: {
    rules: [] as unknown[],
    evaluations: [] as unknown[],
    counts: { fired: 0, quiet: 0, cannotEvaluate: 0, off: 0 },
    lastRunAt: null as number | null,
    running: false,
    coverage: 'Rules are evaluated in this browser tab, only while this page is open.',
    storeProblem: null as string | null,
    runNow: vi.fn(),
  },
}));

// The hooks are stubbed because they are the RPC boundary; everything below them
// — the health model, the prepared-action builder, the copy — is REAL, so this
// test proves the shipped sentences rather than a mock's.
vi.mock('../../hooks/useShieldPositions', () => ({
  useShieldPositions: () => state.snapshot,
}));
vi.mock('../../hooks/useShieldAlerts', () => ({
  useShieldAlerts: () => state.alerts,
}));
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn(), warning: vi.fn(), info: vi.fn(), dismiss: vi.fn() } }));
vi.mock('../../lib/gondi/offerBook', () => ({
  recordLoanTx: (hash: string) => {
    state.recorded.push(hash);
    return Promise.resolve({ loans: [] });
  },
  useRefreshBook: () => () => {
    state.bookReads += 1;
  },
}));
vi.mock('wagmi', async () => {
  const { useRef } = await import('react');
  return {
    useAccount: () => ({ address: state.address ?? BORROWER }),
    useChainId: () => state.chainId,
    useReadContract: ({ functionName }: { functionName: string }) => ({
      data: state.reads[functionName],
      refetch: () => {
        state.refetched.push(functionName);
        return Promise.resolve({ isError: state.refetchFails });
      },
    }),
    useSendTransaction: () => {
      const me = useRef({}).current;
      const mine = state.send.by === me;
      return {
        sendTransaction: (request: Record<string, unknown>) => {
          state.send.by = me;
          state.sends += 1;
          state.sent = request;
        },
        data: mine ? state.send.hash : undefined,
        isPending: mine && state.send.pending,
        error: mine && state.send.refused ? new Error('rejected') : null,
        reset: () => {},
      };
    },
    // Every step is sent on Ethereum: a wait that asks another chain finds no receipt. With no
    // chain named, wagmi asks the wallet's.
    useWaitForTransactionReceipt: ({ hash, chainId }: { hash?: `0x${string}`; chainId?: number }) =>
      !hash
        ? { isLoading: false, isSuccess: false, isError: false }
        : (chainId ?? state.chainId) !== 1
          ? { isLoading: true, isSuccess: false, isError: false }
          : {
              isLoading: state.send.waiting,
              isSuccess: state.send.confirmed,
              isError: state.send.unread,
              error: state.send.unread ? new TransactionReceiptNotFoundError({ hash }) : null,
              data: state.send.confirmed ? { status: 'success', transactionHash: state.send.receiptHash ?? hash } : undefined,
            },
  };
});

import { ShieldPanel } from './ShieldPanel';
import { SHIELD_COPY } from '../../lib/shield/automation';

/** A 1 WETH loan, 10% APR, due `dueIn` seconds from NOW (negative = overdue). */
function gondiLoan(dueIn = 3 * 3600): Loan {
  const startTime = BigInt(NOW - 86_400);
  return {
    borrower: BORROWER,
    nftCollateralTokenId: 77n,
    nftCollateralAddress: NAKA,
    principalAddress: WETH,
    principalAmount: parseEther('1'),
    startTime,
    duration: BigInt(86_400 + dueIn),
    tranche: [
      { loanId: 4n, floor: 0n, principalAmount: parseEther('1'), lender: LENDER, accruedInterest: 0n, startTime, aprBps: 1000n },
    ],
    protocolFee: 500n,
    lenderRefinanceDisabled: false,
  };
}

function raw(dueIn?: number): RawLoanRead {
  return { loanId: 4, venue: 'tegridy-nft-lending', lendingContract: LENDING, loan: gondiLoan(dueIn) };
}

function mount(snapshot: ShieldPositionsSnapshot) {
  state.snapshot = snapshot;
  // The app's query client: one per page load.
  const client = new QueryClient();
  return render(<ShieldPanel />, { wrapper: ({ children }) => <QueryClientProvider client={client}>{children}</QueryClientProvider> });
}

beforeEach(() => {
  state.chainId = 1;
  state.address = undefined;
  state.send = { by: null, hash: undefined, pending: false, refused: false, waiting: false, confirmed: false, unread: false, receiptHash: undefined };
  state.sends = 0;
  state.sent = null;
  state.recorded = [];
  state.bookReads = 0;
  state.refetched = [];
  state.refetchFails = false;
  vi.mocked(toast.success).mockClear();
  vi.mocked(toast.info).mockClear();
  vi.mocked(toast.warning).mockClear();
  // Enough WETH, approved: the next step is the repayment itself.
  state.reads = { balanceOf: parseEther('5'), allowance: parseEther('5') };
  state.alerts.rules = [];
  state.alerts.evaluations = [];
  state.alerts.storeProblem = null;
});

describe('the automation claim is on screen before anything else', () => {
  it.each([
    ['idle', () => idleSnapshot()],
    ['loading', () => loadingSnapshot()],
    ['unreadable', () => unreadableSnapshot()],
    ['empty', () => buildSnapshot([], NOW)],
    ['at risk', () => buildSnapshot([raw()], NOW)],
  ])('in the %s state it says execution is the user’s', (_name, make) => {
    mount(make() as ShieldPositionsSnapshot);
    expect(screen.getAllByText(/You repay it yourself/i).length).toBeGreaterThan(0);
    expect(screen.getAllByText(/Not automated/i).length).toBeGreaterThan(0);
  });

  it('states that monitoring stops with the tab', () => {
    mount(buildSnapshot([raw()], NOW));
    expect(screen.getByText(/Close the tab and nothing is being read/i)).toBeTruthy();
  });

  it('states that an alert does not repay anything', () => {
    mount(buildSnapshot([raw()], NOW));
    expect(screen.getByText(/It does not repay anything/i)).toBeTruthy();
  });

  // Gondi can move a loan to another lender's new offer (refinanceFromLoanExecutionData); this
  // site does not build that, so the panel says the smaller moves are missing HERE.
  it('states that no partial repay or top-up exists, and that moving the loan is not built here', () => {
    mount(buildSnapshot([raw()], NOW));
    expect(screen.getByText(/no partial repayment and no collateral top-up/i)).toBeTruthy();
    expect(screen.getByText(/this site does not build that/i)).toBeTruthy();
  });

  it('renders the sentence alongside the signing button, not on another screen', () => {
    mount(buildSnapshot([raw()], NOW));
    expect(screen.getByRole('button', { name: /Review and sign repayment/i })).toBeTruthy();
    expect(screen.getAllByText(/You repay it yourself/i).length).toBeGreaterThanOrEqual(2);
  });
});

describe('an outage never renders as calm', () => {
  it('says the loans could not be read', () => {
    mount(unreadableSnapshot());
    expect(screen.getByText(/failed read, not an absence of debt/i)).toBeTruthy();
  });

  it('does not render the "no open borrow" line during an outage', () => {
    mount(unreadableSnapshot());
    expect(screen.queryByText(/no open borrow on the venue/i)).toBeNull();
  });

  it('renders the "no open borrow" line only when the read succeeded and found none', () => {
    mount(buildSnapshot([], NOW));
    expect(screen.getByText(/no open borrow on the venue/i)).toBeTruthy();
  });
});

describe('the prepared transaction is shown before it is signed', () => {
  it('names the call, the target and the WETH the repayment needs', () => {
    mount(buildSnapshot([raw()], NOW));
    expect(screen.getByText(`repayLoan(4) on ${LENDING}`)).toBeTruthy();
    expect(screen.getByText(LENDING)).toBeTruthy();
    expect(screen.getByText(/WETH needed \(owed in 10 min\)/i)).toBeTruthy();
    // Repaid in WETH, pulled by the contract: the call itself sends no ETH.
    expect(screen.getByText('0 ETH')).toBeTruthy();
  });

  it('shows the deadline and what is owed now, in WETH', () => {
    mount(buildSnapshot([raw()], NOW));
    expect(screen.getByText(/Deadline imminent — 3h 0m left/)).toBeTruthy();
    expect(screen.getByText(/Borrowed 1 WETH · owed now 1\.\d+ WETH/)).toBeTruthy();
  });

  it('a wallet short of WETH is offered the wrap first, for exactly the shortfall', () => {
    state.reads = { balanceOf: 0n, allowance: 0n };
    mount(buildSnapshot([raw()], NOW));
    expect(screen.getByRole('button', { name: 'Review and sign: wrap ETH to WETH' })).toBeTruthy();
    expect(screen.getByText(/^deposit\(\) on WETH/)).toBeTruthy();
    // With no WETH held, the shortfall is everything the repayment needs, and the wrap
    // sends exactly that: the "Sends" ETH equals the "WETH needed".
    const row = (label: RegExp) => screen.getByText(label).nextElementSibling?.textContent ?? '';
    const needed = row(/WETH needed/).replace(' WETH', '');
    expect(row(/^Sends$/)).toBe(`${needed} ETH`);
    expect(Number(needed)).toBeGreaterThan(1);
    expect(screen.queryByRole('button', { name: /Review and sign repayment/i })).toBeNull();
  });

  it('a wallet holding the WETH but not approving it is offered the approval', () => {
    state.reads = { balanceOf: parseEther('5'), allowance: 0n };
    mount(buildSnapshot([raw()], NOW));
    expect(screen.getByRole('button', { name: 'Review and sign: approve WETH' })).toBeTruthy();
    expect(screen.getByText(`approve(${LENDING}) on WETH ${WETH}`)).toBeTruthy();
  });

  it('an unread WETH balance prepares nothing, rather than guessing the step', () => {
    state.reads = { balanceOf: undefined, allowance: parseEther('5') };
    mount(buildSnapshot([raw()], NOW));
    expect(screen.getByText(/WETH balance or approval could not be read/i)).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Review and sign/i })).toBeNull();
  });

  // Gondi's repayLoan reverts with LoanExpiredError from startTime + duration on. A
  // button here would spend gas on a repayment the contract refuses.
  it('an overdue loan says repayment is no longer accepted, and offers no signature', () => {
    mount(buildSnapshot([raw(-600)], NOW));
    // The badge and the headline.
    expect(screen.getAllByText('Repayment window closed')).toHaveLength(2);
    expect(screen.getByText(/no longer accepts repayment/i)).toBeTruthy();
    // prepareRepay's refusal, in place of the button.
    expect(screen.getByText(/The deadline has passed, so the loan contract refuses repayment/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Review and sign/i })).toBeNull();
  });

  it('never claims a health factor for these loans, and says there is no grace period', () => {
    mount(buildSnapshot([raw()], NOW));
    expect(screen.getByText(/This loan has no health factor/i)).toBeTruthy();
    expect(screen.getByText(/There is no grace period either/i)).toBeTruthy();
  });
});

describe('venues this page cannot read are named', () => {
  it('says an external position is not being watched', () => {
    mount(buildSnapshot([raw()], NOW));
    expect(screen.getByText(/Not covered by this page/i)).toBeTruthy();
    expect(screen.getByText('Aave v3')).toBeTruthy();
    expect(screen.getByText('Morpho Blue')).toBeTruthy();
  });

  it('says the absence of a row means nothing was asked', () => {
    mount(buildSnapshot([raw()], NOW));
    expect(screen.getByText(/means nothing was asked/i)).toBeTruthy();
  });
});

describe('having no alert rule is stated, not implied by an absent section', () => {
  it('says nothing will notify you when a position is at risk and no rule exists', () => {
    mount(buildSnapshot([raw()], NOW));
    expect(screen.getByText(/Nothing will notify you/i)).toBeTruthy();
  });

  it('drops that line once a rule exists', () => {
    state.alerts.rules = [{ id: 'r1' }];
    mount(buildSnapshot([raw()], NOW));
    expect(screen.queryByText(/Nothing will notify you/i)).toBeNull();
  });

  it('frames a rule-store failure for this surface instead of orphaning the operator sentence', () => {
    state.alerts.storeProblem = 'The alert_rules table has not been created.';
    mount(buildSnapshot([raw()], NOW));
    expect(screen.getByText(/Deadline alerts cannot be read or created right now/i)).toBeTruthy();
  });
});

describe('alert gaps are shown as gaps', () => {
  it('renders a cannot-evaluate verdict rather than dropping it', () => {
    state.alerts.rules = [{ id: 'r1' }];
    state.alerts.evaluations = [
      {
        ruleId: 'r1',
        kind: 'loan-deadline',
        verdict: 'cannot-evaluate',
        events: [],
        detail: 'The shield has not finished reading this wallet’s loans, so no deadline was judged.',
        evaluatedAt: NOW,
      },
    ];
    mount(buildSnapshot([raw()], NOW));
    expect(screen.getByText(/so no deadline was judged/i)).toBeTruthy();
  });

  it('carries the engine’s coverage sentence wherever verdicts are shown', () => {
    state.alerts.rules = [{ id: 'r1' }];
    mount(buildSnapshot([raw()], NOW));
    expect(screen.getByText(/only while this page is open/i)).toBeTruthy();
  });
});

// useShieldPositions does not stop at the wallet's chain, so these rows render for a
// wallet on Base or Robinhood Chain. Repaying still needs mainnet, and what keeps the
// signature off this screen there is prepareRepay's chain check, which
// ShieldPositionCard feeds the wallet's chain.
describe('a borrower whose wallet is on another chain', () => {
  it.each([8453, 4663])('on chain %i sees the loan but is offered no signature', (chainId) => {
    // Mainnet first: the same row offers the signature, so its absence below means something.
    const { unmount } = mount(buildSnapshot([raw()], NOW));
    expect(screen.getByRole('button', { name: /Review and sign repayment/i })).toBeTruthy();
    unmount();

    state.chainId = chainId;
    mount(buildSnapshot([raw()], NOW));
    expect(screen.getByText(/Borrowed 1 WETH/)).toBeTruthy();
    expect(screen.getByText(/a repayment built for another chain would not reach it/i)).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Review and sign/i })).toBeNull();
  });
});

// The panel lists the borrower's loans only, so a switch to any other wallet took the card off the
// screen, and the wait for its step with it: back on the borrower the step was offered again.
describe('a step on its way through a wallet switch', () => {
  const STRANGER = '0x6666666666666666666666666666666666666666';
  const SENDER = '0x1111...1111'; // the borrower, shortened as everywhere on the site
  const HASH = `0x${'ab'.repeat(32)}` as const;
  /** The borrower presses the wrap, and it is sent: the chain has not answered. */
  function wrapSent() {
    state.reads = { balanceOf: 0n, allowance: 0n };
    const view = mount(buildSnapshot([raw()], NOW));
    fireEvent.click(screen.getByRole('button', { name: SHIELD_COPY.signButton.wrap }));
    state.send.hash = HASH;
    state.send.waiting = true;
    view.rerender(<ShieldPanel />);
    expect(screen.getByRole('button', { name: 'Waiting for the chain…' })).toBeTruthy();
    // The next wallet's loans load first, as they do on the page.
    const switchTo = (address: string | undefined) => {
      state.address = address;
      state.snapshot = loadingSnapshot();
      view.rerender(<ShieldPanel />);
      state.snapshot = buildSnapshot(address === STRANGER ? [] : [raw()], NOW);
      view.rerender(<ShieldPanel />);
    };
    return { view, switchTo };
  }

  it('the card stays, says whose wrap it waits on and offers nothing; back on the borrower the wrap is not offered again', () => {
    const { switchTo } = wrapSent();
    switchTo(STRANGER);
    expect(screen.getByText(`The wrap from wallet ${SENDER} is still on its way. This card stays until it is answered.`)).toBeTruthy();
    expect(screen.queryAllByRole('button', { name: /Review and sign/ })).toEqual([]);
    // "No open borrow … nothing is being watched" over a card that is watched read oddly.
    expect(screen.queryByText(SHIELD_COPY.noPositions)).toBeNull();
    switchTo(undefined);
    expect((screen.getByRole('button', { name: 'Waiting for the chain…' }) as HTMLButtonElement).disabled).toBe(true);
    expect(state.sends).toBe(1);
  });

  it('a wrap that lands while another wallet is on screen says whose it was; the card that comes back reads the WETH again', () => {
    const { view, switchTo } = wrapSent();
    switchTo(STRANGER);
    state.send.waiting = false;
    state.send.confirmed = true;
    view.rerender(<ShieldPanel />);
    expect(toast.success).toHaveBeenCalledWith(`ETH wrapped to WETH in wallet ${SENDER}.`);
    expect(screen.queryByText(/is still on its way/)).toBeNull();
    // Back on the borrower the card is a new one: the panel tells it who sent a step from it.
    state.refetched = [];
    switchTo(undefined);
    expect(state.refetched).toContain('balanceOf');
  });

  // The WETH on screen is from before the wrap: a read that did not come back proves nothing.
  it('back on the borrower, a WETH read that fails offers to read it again, never the wrap', async () => {
    const { view, switchTo } = wrapSent();
    switchTo(STRANGER);
    state.send.waiting = false;
    state.send.confirmed = true;
    view.rerender(<ShieldPanel />);
    state.refetchFails = true;
    switchTo(undefined);
    const again = await screen.findByRole('button', { name: 'Read your WETH again' });
    expect(screen.queryByRole('button', { name: SHIELD_COPY.signButton.wrap })).toBeNull();
    state.refetchFails = false;
    state.refetched = [];
    fireEvent.click(again);
    expect(state.refetched).toContain('balanceOf');
    expect(state.sends).toBe(1);
  });

  // A tab back in front waits for a receipt that was never read again, for up to 30 minutes. That
  // wait is over: the card is not kept for it.
  it('a wrap whose wait ended unread is not kept on screen when the tab waits for its receipt again', async () => {
    const { view, switchTo } = wrapSent();
    state.send.waiting = false;
    state.send.unread = true;
    view.rerender(<ShieldPanel />);
    expect(await screen.findByText(/its result could not be read/)).toBeTruthy();
    state.send.unread = false;
    state.send.waiting = true;
    view.rerender(<ShieldPanel />);
    switchTo(STRANGER);
    expect(screen.queryByText(/is still on its way/)).toBeNull();
  });

  // The same for the borrower: its own button waited again after a dropped step, and the line
  // that says the result could not be read stays until there is one.
  it('once the wait for its own wrap has ended, a tab back in front does not hold the borrower, and the unread line stays', async () => {
    const { view } = wrapSent();
    state.send.waiting = false;
    state.send.unread = true;
    view.rerender(<ShieldPanel />);
    expect(await screen.findByText(/its result could not be read/)).toBeTruthy();
    state.send.unread = false;
    state.send.waiting = true;
    view.rerender(<ShieldPanel />);
    expect((screen.getByRole('button', { name: SHIELD_COPY.signButton.wrap }) as HTMLButtonElement).disabled).toBe(false);
    expect(screen.queryByRole('button', { name: 'Waiting for the chain…' })).toBeNull();
    expect(screen.getByText(/its result could not be read/)).toBeTruthy();
  });

  // Every step is sent on Ethereum. The wait followed the wallet's network: moved to Base, it asked
  // Base about a mainnet wrap and never said it landed.
  it('a wrap that confirms on Ethereum while the wallet moved to Base says whose it was', () => {
    const { view, switchTo } = wrapSent();
    switchTo(STRANGER);
    state.chainId = 8453;
    state.send.waiting = false;
    state.send.confirmed = true;
    view.rerender(<ShieldPanel />);
    expect(toast.success).toHaveBeenCalledWith(`ETH wrapped to WETH in wallet ${SENDER}.`);
  });

  it('a wrap cancelled in its wallet while another wallet is on screen names that wallet', () => {
    const { view, switchTo } = wrapSent();
    switchTo(STRANGER);
    noteReplacement({ reason: 'cancelled', replacedTransaction: { hash: HASH } });
    state.send.waiting = false;
    state.send.confirmed = true;
    state.send.receiptHash = `0x${'cd'.repeat(32)}`;
    view.rerender(<ShieldPanel />);
    const [title, shown] = vi.mocked(toast.warning).mock.lastCall as unknown as [string, { description: string }];
    expect(title).toBe('Transaction cancelled');
    expect(shown.description).toContain(`was cancelled in wallet ${SENDER}:`);
  });

  // Kept while its wallet's prompt is open, it said the wrap was on its way before it was sent; and
  // a prompt refused there took the card away with nothing said.
  it("a wrap still waiting for its wallet's confirmation says so, and one refused there is said", () => {
    state.reads = { balanceOf: 0n, allowance: 0n };
    const view = mount(buildSnapshot([raw()], NOW));
    fireEvent.click(screen.getByRole('button', { name: SHIELD_COPY.signButton.wrap }));
    state.send.pending = true;
    view.rerender(<ShieldPanel />);
    expect(screen.getByRole('button', { name: 'Waiting for your wallet…' })).toBeTruthy();
    state.address = STRANGER;
    state.snapshot = buildSnapshot([], NOW);
    view.rerender(<ShieldPanel />);
    expect(screen.getByText(`Wallet ${SENDER} has not confirmed the wrap yet. This card stays until it is answered.`)).toBeTruthy();
    expect(screen.queryByText(/is still on its way/)).toBeNull();
    state.send.pending = false;
    state.send.refused = true;
    view.rerender(<ShieldPanel />);
    expect(toast.info).toHaveBeenCalledWith(`Wallet ${SENDER} did not send the wrap. Nothing moved.`);
    expect(screen.queryByText(/has not confirmed/)).toBeNull();
  });

  // A confirmed repayment offered "Review and sign repayment" again until the loans were read
  // again, up to a minute, and a second one only reverts. The book is told at once, as on My Loans.
  it('a repayment that confirms is recorded at once, and is not offered again', async () => {
    const view = mount(buildSnapshot([raw()], NOW));
    fireEvent.click(screen.getByRole('button', { name: SHIELD_COPY.signButton.repay }));
    state.send.hash = HASH;
    state.send.waiting = true;
    view.rerender(<ShieldPanel />);
    state.send.waiting = false;
    state.send.confirmed = true;
    view.rerender(<ShieldPanel />);
    expect(screen.getByText(/Repayment confirmed on-chain/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: SHIELD_COPY.signButton.repay })).toBeNull();
    expect(state.recorded).toEqual([HASH]);
    await waitFor(() => expect(state.bookReads).toBe(1));
    expect(state.sends).toBe(1);
  });

  // A request paused before the wallet saw it (offline, say) went to whichever wallet was on
  // screen when it went on, while its notices named the one that pressed. It asks that one.
  it('a step asks the wallet that pressed it, and no other', () => {
    mount(buildSnapshot([raw()], NOW));
    fireEvent.click(screen.getByRole('button', { name: SHIELD_COPY.signButton.repay }));
    expect(state.sent).toMatchObject({ account: BORROWER });
  });

  // The card that comes back is new, and the loans still read open until they are read again: it
  // offered "Review and sign repayment" a second time, which only reverts. It says it is done.
  it('a repayment that confirmed while another wallet was on screen is not offered again back on the borrower', () => {
    const view = mount(buildSnapshot([raw()], NOW));
    fireEvent.click(screen.getByRole('button', { name: SHIELD_COPY.signButton.repay }));
    state.send.hash = HASH;
    state.send.waiting = true;
    view.rerender(<ShieldPanel />);
    const switchTo = (address: string | undefined) => {
      state.address = address;
      state.snapshot = buildSnapshot(address === STRANGER ? [] : [raw()], NOW);
      view.rerender(<ShieldPanel />);
    };
    switchTo(STRANGER);
    state.send.waiting = false;
    state.send.confirmed = true;
    view.rerender(<ShieldPanel />);
    expect(toast.success).toHaveBeenCalledWith(`Repayment confirmed on-chain. The collateral is back in wallet ${SENDER}.`);
    expect(screen.queryByText('Loan #4')).toBeNull();
    switchTo(undefined);
    expect(screen.getByText(/Loan #4/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: SHIELD_COPY.signButton.repay })).toBeNull();
    expect(screen.getByText('Repayment confirmed on-chain. The collateral returns to this wallet in the same transaction.')).toBeTruthy();
    expect(state.sends).toBe(1);
  });

  // A receipt is the chain's word when it was read, and a reorg can take its transaction back: a
  // read of the loans a minute later that still lists the loan outweighs the kept repayment.
  it('a repayment kept for a card that comes back gives way to a read a minute later that still lists the loan', () => {
    const view = mount(buildSnapshot([raw()], NOW));
    fireEvent.click(screen.getByRole('button', { name: SHIELD_COPY.signButton.repay }));
    state.send.hash = HASH;
    state.send.waiting = true;
    view.rerender(<ShieldPanel />);
    const switchTo = (address: string | undefined) => {
      state.address = address;
      state.snapshot = buildSnapshot(address === STRANGER ? [] : [raw()], NOW);
      view.rerender(<ShieldPanel />);
    };
    switchTo(STRANGER);
    state.send.waiting = false;
    state.send.confirmed = true;
    view.rerender(<ShieldPanel />);
    switchTo(undefined);
    expect(screen.queryByRole('button', { name: SHIELD_COPY.signButton.repay })).toBeNull();
    const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 61_000);
    try {
      state.snapshot = { ...buildSnapshot([raw()], NOW), readAt: Date.now() };
      view.rerender(<ShieldPanel />);
      expect(screen.getByRole('button', { name: SHIELD_COPY.signButton.repay })).toBeTruthy();
    } finally {
      clock.mockRestore();
    }
  });

  // The book reads the hash it is given: after a speed-up, the sent one is not on chain.
  it('a repayment sped up in the wallet is recorded under the transaction that mined', () => {
    const mined = `0x${'9d'.repeat(32)}` as const;
    const view = mount(buildSnapshot([raw()], NOW));
    fireEvent.click(screen.getByRole('button', { name: SHIELD_COPY.signButton.repay }));
    noteReplacement({ reason: 'repriced', replacedTransaction: { hash: HASH } });
    state.send.hash = HASH;
    state.send.confirmed = true;
    state.send.receiptHash = mined;
    view.rerender(<ShieldPanel />);
    expect(screen.getByText(/Repayment confirmed on-chain/)).toBeTruthy();
    expect(state.recorded).toEqual([mined]);
  });
});
