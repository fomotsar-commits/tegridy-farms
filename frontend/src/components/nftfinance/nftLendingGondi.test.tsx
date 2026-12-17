// NFT lending on Gondi's v3.2 contracts: what each button actually sends.
//
// The lend tab signs Gondi's offer shape (whole collection by default, one NFT as the
// option) and only after the WETH is held and approved; the borrow tab shows only offers
// the chain still backs and sends the borrower's own token to emitLoan; My Loans offers a
// repay only for a loan whose record matches the contract's stored hash.
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { act, screen, fireEvent, waitFor, within } from '@testing-library/react';
import { CallExecutionError, ExecutionRevertedError, parseEther, TransactionReceiptNotFoundError, UserRejectedRequestError } from 'viem';
import { StrictMode } from 'react';
import { toast } from 'sonner';
import { wagmiMock } from '../../test-utils/wagmi-mocks';
import { __resetUnconfirmedForTests, noteReplacement } from '../../lib/txErrors';
import { renderWithProviders } from '../../test-utils/render';

vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn(), dismiss: vi.fn() } }));
vi.mock('framer-motion', () => {
  // One component for every tag, as the real `m.div` is one: a new one on each read would
  // remount the tab, and empty its form, whenever the section renders again.
  const Div = ({ children, ...props }: { children?: React.ReactNode }) => <div {...props}>{children}</div>;
  const passthrough = new Proxy({}, { get: () => Div });
  return { m: passthrough, motion: passthrough, AnimatePresence: ({ children }: { children?: React.ReactNode }) => <>{children}</> };
});
vi.mock('../../lib/gondi/loanOffer.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../lib/gondi/loanOffer.js')>()),
  GONDI_LOAN_ADDRESS: '0x5555555555555555555555555555555555555555',
}));

import { NFTLendingSection } from './NFTLendingSection';
import { WETH_ADDRESS, ZERO_ADDRESS, wholeCollectionValidators, type LoanOfferJson } from '../../lib/gondi/loanOffer.js';
import { loanHash, loanFromJson, type LoanJson } from '../../lib/gondi/loanMath';

const LOAN = '0x5555555555555555555555555555555555555555';
const WALLET = '0x1111111111111111111111111111111111111111';
const LENDER = '0x4444444444444444444444444444444444444444';
const NAKA = '0xd774557b647330C91Bf44cfEAB205095f7E6c367';
const SIG = `0x${'ab'.repeat(65)}`;
const NOW = Math.floor(Date.now() / 1000);

/**
 * `listedFor`: the wallets the book lists its loans under; every wallet when unset. `byLender`:
 * a lender's offers are its own only. `loansFail`: the book stops answering for loans.
 */
let book: {
  offers: { offer: LoanOfferJson; signature: string; createdAt: string }[];
  loans: unknown[];
  listedFor?: string[];
  byLender?: boolean;
  loansFail?: boolean;
};
/** When set, the book's offers are read only once it settles. */
let offersHeld: Promise<void> | null = null;
/** What a POST does to the book before it answers: nothing, unless a test says so. */
let onPost: (body: Record<string, unknown>) => Response | Promise<Response | void> | void;
const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
  if (init?.method === 'POST') {
    const said = await onPost(JSON.parse(String(init.body)) as Record<string, unknown>);
    return said ?? new Response(JSON.stringify({ ok: true, loans: [] }), { status: 201 });
  }
  if (url.includes('action=loans')) {
    if (book.loansFail) return new Response(JSON.stringify({ error: 'down' }), { status: 503 });
    const wallet = new URLSearchParams(url.split('?')[1]).get('wallet')?.toLowerCase();
    const listed = !book.listedFor || book.listedFor.some((w) => w.toLowerCase() === wallet);
    return new Response(JSON.stringify({ loans: listed ? book.loans : [], live: true }));
  }
  if (offersHeld) await offersHeld;
  const lender = new URLSearchParams(url.split('?')[1]).get('lender')?.toLowerCase();
  const offers = book.byLender && lender ? book.offers.filter((o) => o.offer.lender.toLowerCase() === lender) : book.offers;
  return new Response(JSON.stringify({ offers, count: offers.length, live: true }));
});
vi.stubGlobal('fetch', fetchMock);

function bookOffer(overrides: Partial<LoanOfferJson> = {}): LoanOfferJson {
  return {
    offerId: '99',
    lender: LENDER,
    fee: '0',
    capacity: '0',
    nftCollateralAddress: NAKA,
    nftCollateralTokenId: '0',
    principalAddress: WETH_ADDRESS,
    principalAmount: parseEther('1').toString(),
    aprBps: '1000',
    expirationTime: String(NOW + 86400),
    duration: String(30 * 86400),
    maxSeniorRepayment: '0',
    validators: wholeCollectionValidators(),
    lenderRefinanceDisabled: false,
    borrower: ZERO_ADDRESS,
    ...overrides,
  };
}

function weth(balance: bigint | 'failure', allowance: bigint) {
  if (balance === 'failure') wagmiMock.setReadResult({ functionName: 'balanceOf', address: WETH_ADDRESS, result: undefined, status: 'failure' });
  else wagmiMock.setReadResult({ functionName: 'balanceOf', address: WETH_ADDRESS, result: balance });
  wagmiMock.setReadResult({ functionName: 'allowance', address: WETH_ADDRESS, result: allowance });
}

const OTHER = '0x3333333333333333333333333333333333333333';
/** Under a button held for another wallet's step. */
const RELOAD_LINE = 'Taking long? Reloading the page stops the wait and undoes nothing.';
// A loan's wait also saves the loan to My Loans, which a reload stops.
const LOAN_RELOAD_LINE =
  'Taking long? Reloading the page stops the wait and undoes nothing on chain. If that loan goes through later, add it in My Loans under "A loan is missing?".';
const isOwnerArg = (owner: string) => (args?: readonly unknown[]) => typeof args?.[0] === 'string' && args[0].toLowerCase() === owner.toLowerCase();
const onWeth = (s: { address?: string }) => s.address?.toLowerCase() === WETH_ADDRESS.toLowerCase();
/** Each wallet's own WETH and allowance, as the chain answers them per address. */
function wethOf(owner: string, balance: bigint, allowance: bigint) {
  const isOwner = isOwnerArg(owner);
  wagmiMock.addReadPredicate({ match: (s) => onWeth(s) && s.functionName === 'balanceOf' && isOwner(s.args), result: balance });
  wagmiMock.addReadPredicate({ match: (s) => onWeth(s) && s.functionName === 'allowance' && isOwner(s.args), result: allowance });
}
/**
 * One wallet's read as the page holds it: the app keeps each wallet's reads for 30 s (App.tsx
 * staleTime), so after a step lands its WETH still shows `was` until THAT wallet's read is made
 * again, then `now`. A read made for another wallet changes nothing here.
 */
function heldUntilRead(owner: string, fn: 'balanceOf' | 'allowance', was: bigint, now: bigint) {
  const since = wagmiMock.refetchedWith().length;
  const isOwner = isOwnerArg(owner);
  const readAgain = () => wagmiMock.refetchedWith().slice(since).some((r) => r.functionName === fn && isOwner(r.args));
  const mine = (s: { address?: string; functionName?: string; args?: readonly unknown[] }) => onWeth(s) && s.functionName === fn && isOwner(s.args);
  wagmiMock.addReadPredicate({ match: (s) => mine(s) && !readAgain(), result: was });
  wagmiMock.addReadPredicate({ match: (s) => mine(s) && readAgain(), result: now });
}

/** `owner`'s `fn` reads `was` until a read of it comes back (the returned call), then `now`. */
function oldUntilBack(owner: string, fn: 'balanceOf' | 'allowance', was: bigint, now: bigint) {
  let back = false;
  const isOwner = isOwnerArg(owner);
  const mine = (s: { address?: string; functionName?: string; args?: readonly unknown[] }) => onWeth(s) && s.functionName === fn && isOwner(s.args);
  wagmiMock.addReadPredicate({ match: (s) => mine(s) && !back, result: was });
  wagmiMock.addReadPredicate({ match: (s) => mine(s) && back, result: now });
  return () => {
    back = true;
  };
}

function offerChecks(over: { cancelled?: boolean; used?: bigint; failure?: boolean } = {}) {
  wagmiMock.setReadResult({ functionName: 'isOfferCancelled', address: LOAN, result: over.cancelled ?? false, status: over.failure ? 'failure' : 'success' });
  wagmiMock.setReadResult({ functionName: 'getUsedCapacity', address: LOAN, result: over.used ?? 0n });
}

type EmitArg = {
  borrower: string;
  borrowerOfferSignature: string;
  executionData: {
    tokenId: bigint;
    offerExecution: { amount: bigint; lenderOfferSignature: string; offer: Record<string, unknown> }[];
  } & Record<string, unknown>;
};
type RepayArg = { data: unknown; loan: unknown };

const writes = () => wagmiMock.writeContract().mock.calls.map(([c]) => c as { functionName: string; args?: unknown[]; value?: bigint; address?: string });
const posts = () =>
  fetchMock.mock.calls.filter(([, init]) => init?.method === 'POST').map(([, init]) => JSON.parse(String(init!.body)) as Record<string, unknown>);

beforeEach(() => {
  __resetUnconfirmedForTests();
  wagmiMock.reset();
  wagmiMock.setChainId(1);
  wagmiMock.setAccount({ address: WALLET, isConnected: true });
  wagmiMock.setNativeBalance(parseEther('10'));
  wagmiMock.signTypedData().mockResolvedValue(SIG);
  fetchMock.mockClear();
  book = { offers: [], loans: [] };
  onPost = () => undefined;
  offersHeld = null;
});

function fillLend(amount = '1', apr = '10') {
  fireEvent.change(screen.getByRole('spinbutton', { name: 'Loan amount (WETH)' }), { target: { value: amount } });
  fireEvent.change(screen.getByRole('spinbutton', { name: 'APR (%)' }), { target: { value: apr } });
}

describe('lend: signing Gondi offers', () => {
  it('opens on "Any NFT in the collection" and signs Gondi\'s whole-collection shape, then posts it', async () => {
    weth(parseEther('5'), parseEther('5'));
    renderWithProviders(<NFTLendingSection />);
    expect(screen.getByRole('button', { name: 'Any NFT in the collection' }).getAttribute('aria-pressed')).toBe('true');
    fillLend();
    fireEvent.click(screen.getByRole('button', { name: 'Sign Offer (no gas)' }));

    await waitFor(() => expect(posts()).toHaveLength(1));
    const [typed] = wagmiMock.signTypedData().mock.calls[0]! as [{ domain: Record<string, unknown>; primaryType: string; message: Record<string, unknown> }];
    expect(typed.domain).toEqual({ name: 'GONDI_MULTI_SOURCE_LOAN', version: '3.2', chainId: 1, verifyingContract: LOAN });
    expect(typed.primaryType).toBe('LoanOffer');
    expect(typed.message).toMatchObject({
      lender: WALLET,
      nftCollateralTokenId: 0n,
      validators: [{ validator: ZERO_ADDRESS, arguments: '0x' }],
      principalAddress: WETH_ADDRESS,
      principalAmount: parseEther('1'),
      aprBps: 1000n,
      capacity: 0n,
      fee: 0n,
    });
    const body = posts()[0]!;
    expect(body.action).toBe('loan-offer-create');
    expect(body.signature).toBe(SIG);
    expect((body.offer as LoanOfferJson).nftCollateralTokenId).toBe('0');
    expect(writes()).toEqual([]); // a signature, not a transaction
  });

  it('keeps "One specific NFT" as the option: that token, no validators', async () => {
    weth(parseEther('5'), parseEther('5'));
    renderWithProviders(<NFTLendingSection />);
    fireEvent.click(screen.getByRole('button', { name: 'One specific NFT' }));
    fireEvent.change(screen.getByRole('spinbutton', { name: 'Token ID' }), { target: { value: '1234' } });
    fillLend();
    fireEvent.click(screen.getByRole('button', { name: 'Sign Offer (no gas)' }));
    await waitFor(() => expect(posts()).toHaveLength(1));
    const [typed] = wagmiMock.signTypedData().mock.calls[0]! as [{ message: Record<string, unknown> }];
    expect(typed.message).toMatchObject({ nftCollateralTokenId: 1234n, validators: [] });
  });

  it('funds several loans with capacity = loans × amount', async () => {
    weth(parseEther('5'), parseEther('5'));
    renderWithProviders(<NFTLendingSection />);
    fillLend();
    fireEvent.change(screen.getByRole('spinbutton', { name: 'Loans this offer can fund' }), { target: { value: '3' } });
    fireEvent.click(screen.getByRole('button', { name: 'Sign Offer (no gas)' }));
    await waitFor(() => expect(posts()).toHaveLength(1));
    const [typed] = wagmiMock.signTypedData().mock.calls[0]! as [{ message: Record<string, unknown> }];
    expect(typed.message.capacity).toBe(parseEther('3'));
  });

  it('wraps exactly the shortfall first, then approves exactly the amount', () => {
    weth(parseEther('0.4'), 0n);
    renderWithProviders(<NFTLendingSection />);
    fillLend();
    fireEvent.click(screen.getByRole('button', { name: 'Wrap 0.6000 ETH to WETH' }));
    expect(writes()[0]).toMatchObject({ address: WETH_ADDRESS, functionName: 'deposit', value: parseEther('0.6') });
    expect(wagmiMock.signTypedData()).not.toHaveBeenCalled();
  });

  it('asks for the WETH approval before any signature', () => {
    weth(parseEther('5'), parseEther('0.5'));
    renderWithProviders(<NFTLendingSection />);
    fillLend();
    fireEvent.click(screen.getByRole('button', { name: 'Approve 1.0000 WETH' }));
    expect(writes()[0]).toMatchObject({ address: WETH_ADDRESS, functionName: 'approve', args: [LOAN, parseEther('1')] });
    expect(wagmiMock.signTypedData()).not.toHaveBeenCalled();
  });

  // A request paused before the wallet saw it (offline, say) went to whichever wallet was on
  // screen when it went on, while its notices named the one that pressed. It asks that one.
  it.each([
    ['wrap', parseEther('0.4'), 0n, 'Wrap 0.6000 ETH to WETH'],
    ['approval', parseEther('5'), parseEther('0.5'), 'Approve 1.0000 WETH'],
  ] as const)("the offer form's %s asks the wallet that pressed it, and no other", (_, held, approved, button) => {
    weth(held, approved);
    renderWithProviders(<NFTLendingSection />);
    fillLend();
    fireEvent.click(screen.getByRole('button', { name: button }));
    expect(writes()[0]).toMatchObject({ account: WALLET });
  });

  // Owner, 2026-11-08: "the green button stays faded throughout the whole process". It was a
  // 30% tint at every step, and it unlocked on an amount alone, so the click went to a toast.
  it('stays faded until every box holds a valid value, then turns solid green', () => {
    weth(0n, 0n); // the owner's case: no WETH yet, so the first step is the wrap
    renderWithProviders(<NFTLendingSection />);
    const action = () => screen.getAllByRole('button').find((b) => /^(Wrap|Approve|Sign Offer)/.test(b.textContent ?? '')) as HTMLButtonElement;
    const faded = () => {
      expect(action().disabled).toBe(true);
      expect(action().style.opacity).toBe('0.4');
    };
    faded(); // nothing entered
    fireEvent.change(screen.getByRole('spinbutton', { name: 'Loan amount (WETH)' }), { target: { value: '0.0001' } });
    faded(); // an amount, no APR
    fireEvent.change(screen.getByRole('spinbutton', { name: 'APR (%)' }), { target: { value: '0' } });
    faded(); // an APR of 0 is not an offer
    fireEvent.change(screen.getByRole('spinbutton', { name: 'APR (%)' }), { target: { value: '10' } });
    expect(action().textContent).toBe('Wrap 0.0001 ETH to WETH');
    expect(action().disabled).toBe(false);
    expect(action()).toHaveClass('btn-primary');
    expect(action().style.opacity).toBe('');
    fireEvent.click(screen.getByRole('button', { name: 'One specific NFT' }));
    faded(); // which NFT? not said yet
    fireEvent.change(screen.getByRole('spinbutton', { name: 'Token ID' }), { target: { value: '5' } });
    expect(action().disabled).toBe(false);
  });

  it('skips no step on an unread WETH balance', () => {
    weth('failure', parseEther('5'));
    renderWithProviders(<NFTLendingSection />);
    fillLend();
    const buttons = screen.getAllByRole('button').filter((b) => /Wrap|Approve|Sign Offer/.test(b.textContent ?? ''));
    expect(buttons).toHaveLength(1);
    expect((buttons[0] as HTMLButtonElement).disabled).toBe(true);
  });
});

describe('borrow: taking an offer', () => {
  async function openBorrow() {
    renderWithProviders(<NFTLendingSection />);
    fireEvent.click(screen.getByRole('tab', { name: 'Borrow' }));
  }

  it('sends the borrower\'s own token with the lender\'s signed offer to emitLoan', async () => {
    book.offers = [{ offer: bookOffer(), signature: SIG, createdAt: '' }];
    weth(parseEther('5'), parseEther('5'));
    offerChecks();
    wagmiMock.setReadResult({ functionName: 'ownerOf', address: NAKA, result: WALLET });
    await openBorrow();
    fireEvent.click(await screen.findByText('NAKA · any NFT'));
    fireEvent.change(screen.getByRole('spinbutton', { name: /Your NAKA to lock/ }), { target: { value: '77' } });
    expect(screen.getByText('You own NAKA #77.')).toBeTruthy();

    // One button. Not approved yet: it approves, and there is no Take Loan to press early.
    expect(screen.queryByRole('button', { name: 'Take Loan' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Approve NFT' })).toHaveClass('btn-primary');
    fireEvent.click(screen.getByRole('button', { name: 'Approve NFT' }));
    expect(writes()[0]).toMatchObject({ address: NAKA, functionName: 'approve', args: [LOAN, 77n] });
    expect(writes()).toHaveLength(1);
  });

  it('an NFT already approved on chain skips straight to Take Loan, and shows the due date', async () => {
    book.offers = [{ offer: bookOffer(), signature: SIG, createdAt: '' }];
    weth(parseEther('5'), parseEther('5'));
    offerChecks();
    wagmiMock.setReadResult({ functionName: 'ownerOf', address: NAKA, result: WALLET });
    wagmiMock.setReadResult({ functionName: 'getApproved', address: NAKA, result: LOAN });
    await openBorrow();
    fireEvent.click(await screen.findByText('NAKA · any NFT'));
    fireEvent.change(screen.getByRole('spinbutton', { name: /Your NAKA to lock/ }), { target: { value: '77' } });
    expect(screen.getByText(/due about/)).toBeTruthy();

    expect(screen.queryByRole('button', { name: 'Approve NFT' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Take Loan' })).toHaveClass('btn-primary');
    expect(screen.getByRole('button', { name: 'Take Loan' }).style.opacity).toBe('');
    fireEvent.click(screen.getByRole('button', { name: 'Take Loan' }));
    const call = writes()[0]!;
    expect(call).toMatchObject({ address: LOAN, functionName: 'emitLoan' });
    const data = (call.args as [EmitArg])[0];
    expect(data.borrower).toBe(WALLET);
    expect(data.borrowerOfferSignature).toBe('0x');
    expect(data.executionData).toMatchObject({ tokenId: 77n, nftCollateralAddress: NAKA, principalReceiver: WALLET, loanId: 0n });
    expect(data.executionData.offerExecution[0]).toMatchObject({ amount: parseEther('1'), lenderOfferSignature: SIG });
    expect(data.executionData.offerExecution[0].offer).toMatchObject({ lender: LENDER, nftCollateralTokenId: 0n, offerId: 99n });
  });

  it('a one-NFT offer sends the lender\'s token, and refuses a borrower who does not hold it', async () => {
    book.offers = [{ offer: bookOffer({ nftCollateralTokenId: '55', validators: [] }), signature: SIG, createdAt: '' }];
    weth(parseEther('5'), parseEther('5'));
    offerChecks();
    wagmiMock.setReadResult({ functionName: 'ownerOf', address: NAKA, result: LENDER });
    await openBorrow();
    fireEvent.click(await screen.findByText('NAKA #55'));
    expect(screen.getByText('NAKA #55 is not in your wallet.')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Take Loan' })).toBeNull();
    expect((screen.getByRole('button', { name: 'Approve NFT' }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByRole('button', { name: 'Approve NFT' }).style.opacity).toBe('0.4');
  });

  it.each([
    ['cancelled or used', () => offerChecks({ cancelled: true })],
    ['no longer funded (allowance gone)', () => { offerChecks(); weth(parseEther('5'), 0n); }],
  ])('hides an offer the chain says is %s', async (_l, setup) => {
    book.offers = [{ offer: bookOffer(), signature: SIG, createdAt: '' }];
    weth(parseEther('5'), parseEther('5'));
    setup();
    await openBorrow();
    expect(await screen.findByText(/No offers yet/)).toBeTruthy();
    expect(screen.queryByText('NAKA · any NFT')).toBeNull();
  });

  it('an offer it could not check on chain is shown, but cannot be taken', async () => {
    book.offers = [{ offer: bookOffer(), signature: SIG, createdAt: '' }];
    weth(parseEther('5'), parseEther('5'));
    offerChecks({ failure: true });
    await openBorrow();
    fireEvent.click(await screen.findByText('NAKA · any NFT'));
    expect(screen.getByText(/Couldn.t check this offer on chain/)).toBeTruthy();
    fireEvent.change(screen.getByRole('spinbutton', { name: /Your NAKA to lock/ }), { target: { value: '77' } });
    expect(screen.queryByRole('button', { name: 'Take Loan' })).toBeNull();
    expect((screen.getByRole('button', { name: 'Approve NFT' }) as HTMLButtonElement).disabled).toBe(true);
  });

  // One approval and one loan at a time per offer. Another wallet's press of the same step
  // waits and says for whom, and a notice about a step names the wallet that sent it to another.
  const SENDER = '0x1111...1111'; // WALLET, as a notice names it
  /** WALLET owns NAKA #77 and presses `button` on it; OTHER owns #78, approved when `approved`. */
  async function pressedOnTheOffer(button: 'Approve NFT' | 'Take Loan') {
    book.offers = [{ offer: bookOffer(), signature: SIG, createdAt: '' }];
    weth(parseEther('5'), parseEther('5'));
    offerChecks();
    wagmiMock.setReadResult({ functionName: 'ownerOf', address: NAKA, result: WALLET });
    wagmiMock.addReadPredicate({ match: (s) => s.functionName === 'ownerOf' && s.args?.[0] === 78n, result: OTHER });
    if (button === 'Take Loan') wagmiMock.setReadResult({ functionName: 'getApproved', address: NAKA, result: LOAN });
    const view = renderWithProviders(<NFTLendingSection />);
    fireEvent.click(screen.getByRole('tab', { name: 'Borrow' }));
    fireEvent.click(await screen.findByText('NAKA · any NFT'));
    const pick = (id: string) => fireEvent.change(screen.getByRole('spinbutton', { name: /Your NAKA to lock/ }), { target: { value: id } });
    pick('77');
    fireEvent.click(screen.getByRole('button', { name: button }));
    const switchTo = (address: string) => {
      wagmiMock.setAccount({ address: address as `0x${string}` });
      view.rerender(<NFTLendingSection />);
    };
    return { pick, switchTo, view };
  }

  it.each([
    ['approval', 'Approve NFT', 'Approving...', `Waiting for the approval from ${SENDER}`],
    ['loan', 'Take Loan', 'Opening loan...', `Waiting for the loan from ${SENDER}`],
  ] as const)("another wallet's %s still confirming holds the same step, and says for whom", async (_, button, waiting, waitsFor) => {
    const { pick, switchTo } = await pressedOnTheOffer(button);
    wagmiMock.setWriteStatus({ hash: `0x${'e'.repeat(64)}`, isConfirming: true });
    switchTo(WALLET);
    expect(await screen.findByRole('button', { name: waiting })).toBeTruthy();
    switchTo(OTHER);
    pick('78');
    expect(screen.getByText('You own NAKA #78.')).toBeTruthy();
    expect(screen.queryByRole('button', { name: waiting })).toBeNull();
    const held = screen.getByRole('button', { name: waitsFor }) as HTMLButtonElement;
    expect(held.disabled).toBe(true);
    fireEvent.click(held);
    expect(writes()).toHaveLength(1);
  });

  it.each([
    ['approval', 'Approve NFT', `NFT approved in wallet ${SENDER}.`, 'NFT approved. Now take the loan.'],
    ['loan', 'Take Loan', `Loan opened. The WETH is in wallet ${SENDER}.`, 'Loan opened. The WETH is in your wallet.'],
  ] as const)('the %s that confirms while another wallet is on screen says whose it was', async (_, button, named, plain) => {
    const { switchTo } = await pressedOnTheOffer(button);
    switchTo(OTHER);
    vi.mocked(toast.success).mockClear();
    wagmiMock.setWriteStatus({ hash: `0x${'f'.repeat(64)}`, isSuccess: true });
    switchTo(OTHER);
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith(named));
    expect(toast.success).not.toHaveBeenCalledWith(plain);
  });

  it.each([
    ['approval', 'Approve NFT', `Approval in wallet ${SENDER} reverted on-chain. The NFT was not approved.`],
    ['loan', 'Take Loan', `The loan from wallet ${SENDER} reverted on-chain. No loan was opened, the NFT did not move and no WETH was paid out.`],
  ] as const)('the %s that reverts while another wallet is on screen says whose it was', async (_, button, named) => {
    const { switchTo } = await pressedOnTheOffer(button);
    switchTo(OTHER);
    vi.mocked(toast.error).mockClear();
    wagmiMock.setWriteStatus({ hash: `0x${'f'.repeat(64)}`, receiptError: new CallExecutionError(new ExecutionRevertedError({ message: 'execution reverted' }), {}) });
    switchTo(OTHER);
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith(named));
  });

  it.each([
    ['approval', 'Approve NFT', /a second approval only costs gas/],
    ['loan', 'Take Loan', /borrowing again opens a second loan/],
  ] as const)('the %s left unread while another wallet is on screen says whose it was', async (_, button, cost) => {
    const hash = `0x${'e'.repeat(64)}` as const;
    const { switchTo } = await pressedOnTheOffer(button);
    switchTo(OTHER);
    vi.mocked(toast.warning).mockClear();
    wagmiMock.setWriteStatus({ hash, receiptError: new TransactionReceiptNotFoundError({ hash }) });
    switchTo(OTHER);
    const warned = () => vi.mocked(toast.warning).mock.calls.map(([, shown]) => (shown as { description: string }).description);
    await waitFor(() => expect(warned().filter((d) => cost.test(d)).at(-1)).toContain(`was sent from wallet ${SENDER}, but`));
  });

  // A wait that ended is over: a tab back in front waits for the same receipt again, and held
  // the other wallet again, after a dropped step until a reload. While held, the button says
  // how to stop waiting.
  it.each([
    ['approval', 'Approve NFT', `Waiting for the approval from ${SENDER}`, RELOAD_LINE],
    ['loan', 'Take Loan', `Waiting for the loan from ${SENDER}`, LOAN_RELOAD_LINE],
  ] as const)("once the wait for another wallet's %s has ended, a tab back in front holds nothing again", async (_, button, waitsFor, line) => {
    const hash = `0x${'e'.repeat(64)}` as const;
    const { pick, switchTo } = await pressedOnTheOffer(button);
    wagmiMock.setWriteStatus({ hash, isConfirming: true });
    switchTo(OTHER);
    pick('78');
    expect((screen.getByRole('button', { name: waitsFor }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByText(line)).toBeTruthy();
    wagmiMock.setWriteStatus({ isConfirming: false, receiptError: new TransactionReceiptNotFoundError({ hash }) });
    switchTo(OTHER);
    await waitFor(() => expect((screen.getByRole('button', { name: button }) as HTMLButtonElement).disabled).toBe(false));
    expect(screen.queryByText(line)).toBeNull();
    // The tab is back in front: the same receipt is waited for again.
    wagmiMock.setWriteStatus({ isConfirming: true, receiptError: undefined });
    switchTo(OTHER);
    expect((screen.getByRole('button', { name: button }) as HTMLButtonElement).disabled).toBe(false);
    expect(screen.queryByRole('button', { name: waitsFor })).toBeNull();
  });

  // The same for the wallet that sent it: its own button waited again after a dropped step.
  it.each([
    ['approval', 'Approve NFT', 'Approving...'],
    ['loan', 'Take Loan', 'Opening loan...'],
  ] as const)('once the wait for its own %s has ended, a tab back in front does not hold the wallet that sent it', async (_, button, waiting) => {
    const hash = `0x${'e'.repeat(64)}` as const;
    const { switchTo } = await pressedOnTheOffer(button);
    wagmiMock.setWriteStatus({ hash, isConfirming: true });
    switchTo(WALLET);
    expect(((await screen.findByRole('button', { name: waiting })) as HTMLButtonElement).disabled).toBe(true);
    wagmiMock.setWriteStatus({ isConfirming: false, receiptError: new TransactionReceiptNotFoundError({ hash }) });
    switchTo(WALLET);
    await waitFor(() => expect((screen.getByRole('button', { name: button }) as HTMLButtonElement).disabled).toBe(false));
    wagmiMock.setWriteStatus({ isConfirming: true, receiptError: undefined });
    switchTo(WALLET);
    expect((screen.getByRole('button', { name: button }) as HTMLButtonElement).disabled).toBe(false);
    expect(screen.queryByRole('button', { name: waiting })).toBeNull();
  });

  // Every step is sent on Ethereum. A wait that followed the wallet's network asked Base about it,
  // and said nothing when it confirmed.
  it.each([
    ['approval', 'Approve NFT', 'NFT approved. Now take the loan.'],
    ['loan', 'Take Loan', 'Loan opened. The WETH is in your wallet.'],
  ] as const)('the %s that confirms on Ethereum while the wallet is on Base is said', async (_, button, said) => {
    wagmiMock.onlyReceiptsOn(1);
    const { switchTo } = await pressedOnTheOffer(button);
    wagmiMock.setChainId(8453);
    vi.mocked(toast.success).mockClear();
    wagmiMock.setWriteStatus({ hash: `0x${'f'.repeat(64)}`, isSuccess: true });
    switchTo(WALLET);
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith(said));
  });

  // The card follows one loan at a time. A loan whose wait ended unread was dropped when the next
  // press took it, and was never saved to My Loans if it opened after: nothing else finds a new
  // loan. It is still watched, and saved with its own NFT's request closed.
  it('a loan whose wait ended unread is still watched after another wallet takes one, and saved to My Loans when it opens', async () => {
    const first = `0x${'e'.repeat(64)}` as const;
    const second = `0x${'c'.repeat(64)}` as const;
    wagmiMock.onlyReceiptsOn(1);
    const { pick, switchTo } = await pressedOnTheOffer('Take Loan');
    wagmiMock.setWriteStatus({ hash: first, isConfirming: true });
    switchTo(OTHER);
    pick('78');
    wagmiMock.setWriteStatus({ isConfirming: false, receiptError: new TransactionReceiptNotFoundError({ hash: first }) });
    switchTo(OTHER);
    await waitFor(() => expect((screen.getByRole('button', { name: 'Take Loan' }) as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(screen.getByRole('button', { name: 'Take Loan' }));
    expect(writes()).toHaveLength(2);
    // The card follows the second loan; the wallet moves to Base; then the first loan opens.
    wagmiMock.setWriteStatus({ hash: second, isConfirming: true, receiptError: undefined });
    wagmiMock.setChainId(8453);
    vi.mocked(toast.success).mockClear();
    wagmiMock.setReceiptFor(first, { isSuccess: true });
    switchTo(OTHER);
    await waitFor(() => expect(posts()).toContainEqual({ action: 'loan-record', txHash: first }));
    expect(toast.success).toHaveBeenCalledWith(`Loan opened. The WETH is in wallet ${SENDER}.`);
    // "We can't tell whether it went through" is false now: that warning comes down.
    expect(vi.mocked(toast.dismiss).mock.calls.map(([id]) => id)).toContain(`unconfirmed-${first}`);
    await waitFor(() => expect(posts()).toContainEqual({ action: 'loan-request-sync', collection: NAKA, tokenId: '77' }));
    expect(posts()).not.toContainEqual(expect.objectContaining({ action: 'loan-request-sync', tokenId: '78' }));
  }, 15_000);

  // The words it points at are the ones on screen in My Loans.
  it('a loan that opens but cannot be saved says where in My Loans to add it', async () => {
    const first = `0x${'e'.repeat(64)}` as const;
    onPost = (body) => (body.action === 'loan-record' ? new Response(JSON.stringify({ error: 'down' }), { status: 503 }) : undefined);
    const { switchTo } = await pressedOnTheOffer('Take Loan');
    wagmiMock.setWriteStatus({ hash: first, isSuccess: true });
    switchTo(WALLET);
    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(
        'Loan opened, but it could not be saved to My Loans. Add it there under "A loan is missing?" with the transaction hash.',
      ),
    );
  });

  // Only a loan with no answer is handed on: one that opened was said and saved already.
  it('a loan that opened is not said or saved again when the next one is taken', async () => {
    const first = `0x${'e'.repeat(64)}` as const;
    const { switchTo } = await pressedOnTheOffer('Take Loan');
    wagmiMock.setReceiptFor(first, { isSuccess: true });
    wagmiMock.setWriteStatus({ hash: first, isSuccess: true });
    switchTo(WALLET);
    const recorded = () => posts().filter((p) => p.action === 'loan-record');
    await waitFor(() => expect(recorded()).toHaveLength(1));
    fireEvent.click(screen.getByRole('button', { name: 'Take Loan' }));
    expect(writes()).toHaveLength(2);
    vi.mocked(toast.success).mockClear();
    wagmiMock.setWriteStatus({ hash: `0x${'c'.repeat(64)}`, isSuccess: false, isConfirming: true });
    switchTo(WALLET);
    await new Promise((r) => setTimeout(r, 100));
    expect(recorded()).toHaveLength(1);
    expect(toast.success).not.toHaveBeenCalled();
  }, 15_000);

  /** WALLET's loan `first` ends unread; OTHER takes #78 from the same offer (`second`, still out). */
  async function leftByTheNextPress() {
    const first = `0x${'e'.repeat(64)}` as const;
    const second = `0x${'c'.repeat(64)}` as const;
    const pressed = await pressedOnTheOffer('Take Loan');
    wagmiMock.setWriteStatus({ hash: first, isConfirming: true });
    pressed.switchTo(OTHER);
    pressed.pick('78');
    wagmiMock.setWriteStatus({ isConfirming: false, receiptError: new TransactionReceiptNotFoundError({ hash: first }) });
    pressed.switchTo(OTHER);
    await waitFor(() => expect((screen.getByRole('button', { name: 'Take Loan' }) as HTMLButtonElement).disabled).toBe(false));
    wagmiMock.setReceiptFor(first, { receiptError: new TransactionReceiptNotFoundError({ hash: first }) });
    fireEvent.click(screen.getByRole('button', { name: 'Take Loan' }));
    expect(writes()).toHaveLength(2);
    wagmiMock.setWriteStatus({ hash: second, isConfirming: true, receiptError: undefined });
    pressed.switchTo(OTHER);
    return { ...pressed, first, second };
  }
  const recordedTx = () => posts().filter((p) => p.action === 'loan-record').map((p) => p.txHash);

  // Every answer of a loan the next press took the slot from is said, with its sender, and its
  // "we couldn't confirm" warning comes down: only an opened one was, and the others went quiet.
  it('a loan the next press took the slot from that reverts says so, naming its wallet, and its warning comes down', async () => {
    const { first, switchTo } = await leftByTheNextPress();
    vi.mocked(toast.error).mockClear();
    vi.mocked(toast.dismiss).mockClear();
    wagmiMock.setReceiptFor(first, { receiptError: new CallExecutionError(new ExecutionRevertedError({ message: 'execution reverted' }), {}) });
    switchTo(OTHER);
    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(`The loan from wallet ${SENDER} reverted on-chain. No loan was opened, the NFT did not move and no WETH was paid out.`),
    );
    expect(vi.mocked(toast.dismiss).mock.calls.map(([id]) => id)).toContain(`unconfirmed-${first}`);
    expect(recordedTx()).toEqual([]);
  }, 15_000);

  it.each([
    ['cancelled', `was cancelled in wallet ${SENDER}:`],
    ['replaced', `Wallet ${SENDER} replaced `],
  ] as const)('a loan the next press took the slot from that is %s says so, naming its wallet, and its warning comes down', async (reason, named) => {
    const { first, switchTo } = await leftByTheNextPress();
    vi.mocked(toast.warning).mockClear();
    vi.mocked(toast.dismiss).mockClear();
    noteReplacement({ reason, replacedTransaction: { hash: first } });
    wagmiMock.setReceiptFor(first, { isSuccess: true, receiptHash: `0x${'7e'.repeat(32)}` });
    switchTo(OTHER);
    const replaced = () =>
      vi.mocked(toast.warning).mock.calls.filter(([, o]) => (o as { id: string }).id === `replaced-${first}`).map(([, o]) => (o as { description: string }).description);
    await waitFor(() => expect(replaced()).toEqual([expect.stringContaining(named)]));
    expect(vi.mocked(toast.dismiss).mock.calls.map(([id]) => id)).toContain(`unconfirmed-${first}`);
    expect(recordedTx()).toEqual([]);
  }, 15_000);

  // The watch outlives the card. Another tab, a filter or the list dropping the offer took the card
  // off screen, and the loan it followed was never saved to My Loans if it opened after.
  it('a loan still out when the visitor opens My Loans is saved when it opens', async () => {
    const first = `0x${'e'.repeat(64)}` as const;
    wagmiMock.pendingPerHook(); // My Loans' own buttons sent nothing
    const { switchTo } = await pressedOnTheOffer('Take Loan');
    wagmiMock.setWriteStatus({ hash: first, isConfirming: true });
    switchTo(WALLET);
    fireEvent.click(screen.getByRole('tab', { name: 'My Loans' }));
    vi.mocked(toast.success).mockClear();
    wagmiMock.setReceiptFor(first, { isSuccess: true });
    switchTo(WALLET);
    await waitFor(() => expect(recordedTx()).toEqual([first]));
    expect(toast.success).toHaveBeenCalledWith('Loan opened. The WETH is in your wallet.');
    await waitFor(() => expect(posts()).toContainEqual({ action: 'loan-request-sync', collection: NAKA, tokenId: '77' }));
  }, 15_000);

  it('a loan the next press took the slot from is still saved when it opens after the visitor opens My Loans', async () => {
    wagmiMock.pendingPerHook(); // My Loans' own buttons sent nothing
    const { first, switchTo } = await leftByTheNextPress();
    fireEvent.click(screen.getByRole('tab', { name: 'My Loans' }));
    vi.mocked(toast.success).mockClear();
    wagmiMock.setReceiptFor(first, { isSuccess: true });
    switchTo(OTHER);
    await waitFor(() => expect(recordedTx()).toEqual([first]));
    expect(toast.success).toHaveBeenCalledWith(`Loan opened. The WETH is in wallet ${SENDER}.`);
  }, 15_000);

  it('a loan the next press took the slot from is still saved when a filter takes its offer off screen', async () => {
    const { first, switchTo } = await leftByTheNextPress();
    book.offers = []; // what the book holds for GNSS Art
    fireEvent.click(screen.getByRole('button', { name: /GNSS Art/ }));
    await waitFor(() => expect(screen.queryByText('NAKA · any NFT')).toBeNull());
    wagmiMock.setReceiptFor(first, { isSuccess: true });
    switchTo(OTHER);
    await waitFor(() => expect(recordedTx()).toEqual([first]));
  }, 15_000);

  // CodeRabbit's order: the second loan opens, the offer is used up and leaves the list, and only
  // then does the first loan's receipt come.
  it("a loan the next press took the slot from is still saved when the next loan's opening takes the offer off the list first", async () => {
    const { first, second, switchTo } = await leftByTheNextPress();
    book.offers = [];
    wagmiMock.setWriteStatus({ hash: second, isConfirming: false, isSuccess: true });
    switchTo(OTHER);
    await waitFor(() => expect(recordedTx()).toEqual([second]));
    await waitFor(() => expect(screen.queryByText('NAKA · any NFT')).toBeNull());
    vi.mocked(toast.success).mockClear();
    wagmiMock.setReceiptFor(first, { isSuccess: true });
    switchTo(OTHER);
    await waitFor(() => expect(recordedTx()).toEqual([second, first]));
    expect(toast.success).toHaveBeenCalledWith(`Loan opened. The WETH is in wallet ${SENDER}.`);
  }, 15_000);

  // Leaving the lending page pauses the watch; it is the same page load, so the loan is read
  // again on return. One that was said and saved is not said or saved again.
  it('a loan still out when the visitor leaves the lending page is saved when they come back', async () => {
    const first = `0x${'e'.repeat(64)}` as const;
    wagmiMock.pendingPerHook(); // only the Borrow card sent anything
    const { switchTo, view } = await pressedOnTheOffer('Take Loan');
    wagmiMock.setWriteStatus({ hash: first, isConfirming: true });
    switchTo(WALLET);
    view.rerender(<div />);
    wagmiMock.setReceiptFor(first, { isSuccess: true });
    view.rerender(<NFTLendingSection />);
    await waitFor(() => expect(recordedTx()).toEqual([first]));
  }, 15_000);

  it('a loan said and saved is not said or saved again when the visitor comes back to the lending page', async () => {
    const { first, switchTo, view } = await leftByTheNextPress();
    wagmiMock.setReceiptFor(first, { isSuccess: true });
    switchTo(OTHER);
    await waitFor(() => expect(recordedTx()).toEqual([first]));
    vi.mocked(toast.success).mockClear();
    view.rerender(<div />);
    view.rerender(<NFTLendingSection />);
    await new Promise((r) => setTimeout(r, 150));
    expect(recordedTx()).toEqual([first]);
    expect(toast.success).not.toHaveBeenCalled();
  }, 15_000);

  // A wait that ends unread off screen is warned as on the card, naming the wallet that sent it.
  it('a loan whose wait ends unread after its card left the screen is warned, naming its wallet', async () => {
    const first = `0x${'e'.repeat(64)}` as const;
    wagmiMock.pendingPerHook(); // My Loans' own buttons sent nothing
    const { switchTo } = await pressedOnTheOffer('Take Loan');
    wagmiMock.setWriteStatus({ hash: first, isConfirming: true });
    switchTo(WALLET);
    fireEvent.click(screen.getByRole('tab', { name: 'My Loans' }));
    vi.mocked(toast.warning).mockClear();
    wagmiMock.setReceiptFor(first, { receiptError: new TransactionReceiptNotFoundError({ hash: first }) });
    switchTo(OTHER);
    const warned = () =>
      vi.mocked(toast.warning).mock.calls.filter(([, o]) => (o as { id: string }).id === `unconfirmed-${first}`).map(([, o]) => (o as { description: string }).description);
    await waitFor(() => expect(warned().at(-1)).toContain(`was sent from wallet ${SENDER}, but`));
    expect(warned().at(-1)).toMatch(/borrowing again opens a second loan/);
  }, 15_000);

  it("a loan's warning the visitor closed is not raised again when the next press takes the slot", async () => {
    const first = `0x${'e'.repeat(64)}` as const;
    const { pick, switchTo } = await pressedOnTheOffer('Take Loan');
    wagmiMock.setWriteStatus({ hash: first, isConfirming: true });
    switchTo(OTHER);
    pick('78');
    wagmiMock.setWriteStatus({ isConfirming: false, receiptError: new TransactionReceiptNotFoundError({ hash: first }) });
    switchTo(OTHER);
    const warnings = () =>
      vi.mocked(toast.warning).mock.calls.filter(([, o]) => (o as { id: string }).id === `unconfirmed-${first}`).map(([, o]) => o as { onDismiss?: () => void });
    await waitFor(() => expect(warnings().length).toBeGreaterThan(0));
    warnings().at(-1)!.onDismiss?.();
    vi.mocked(toast.warning).mockClear();
    wagmiMock.setReceiptFor(first, { receiptError: new TransactionReceiptNotFoundError({ hash: first }) });
    fireEvent.click(screen.getByRole('button', { name: 'Take Loan' }));
    wagmiMock.setWriteStatus({ hash: `0x${'c'.repeat(64)}`, isConfirming: true, receiptError: undefined });
    switchTo(OTHER);
    switchTo(WALLET);
    await new Promise((r) => setTimeout(r, 100));
    expect(warnings()).toEqual([]);
  }, 15_000);

  // A speed-up mines another transaction for the same loan, and the book reads the hash it is
  // given: the sent one is not on chain.
  it('a loan sped up in the wallet is saved under the transaction that mined', async () => {
    const first = `0x${'e'.repeat(64)}` as const;
    const mined = `0x${'9a'.repeat(32)}` as const;
    const { switchTo } = await pressedOnTheOffer('Take Loan');
    noteReplacement({ reason: 'repriced', replacedTransaction: { hash: first } });
    wagmiMock.setWriteStatus({ hash: first, isSuccess: true, receiptHash: mined });
    switchTo(WALLET);
    await waitFor(() => expect(recordedTx()).toEqual([mined]));
  });

  it('a loan the next press took the slot from, sped up in the wallet, is saved under the transaction that mined', async () => {
    const { first, switchTo } = await leftByTheNextPress();
    const mined = `0x${'9b'.repeat(32)}` as const;
    noteReplacement({ reason: 'repriced', replacedTransaction: { hash: first } });
    wagmiMock.setReceiptFor(first, { isSuccess: true, receiptHash: mined });
    switchTo(OTHER);
    await waitFor(() => expect(recordedTx()).toEqual([mined]));
  }, 15_000);

  it.each(['Approve NFT', 'Take Loan'] as const)('%s asks the wallet that pressed it, and no other', async (button) => {
    await pressedOnTheOffer(button);
    expect(writes()[0]).toMatchObject({ account: WALLET });
  });

  /** What takes the offer card off screen and brings it back. */
  const AWAY = [
    [
      'a filter takes its card off screen and back',
      async () => {
        book.offers = []; // what the book holds for GNSS Art
        fireEvent.click(screen.getByRole('button', { name: /GNSS Art/ }));
        await waitFor(() => expect(screen.queryByText('NAKA · any NFT')).toBeNull());
        book.offers = [{ offer: bookOffer(), signature: SIG, createdAt: '' }];
        fireEvent.click(screen.getByRole('button', { name: /Nakamigos/ }));
      },
    ],
    [
      'the visitor opens My Loans and comes back',
      async () => {
        fireEvent.click(screen.getByRole('tab', { name: 'My Loans' }));
        fireEvent.click(screen.getByRole('tab', { name: 'Borrow' }));
      },
    ],
  ] as const;

  // The card is new after a tab or a filter, and it held nothing: another wallet could take a
  // second loan from a one-loan offer while the first was still out.
  it.each(AWAY)("a loan still out holds another wallet's Take Loan on its offer when %s, until its wait ends", async (_, away) => {
    const first = `0x${'e4'.repeat(32)}` as const;
    wagmiMock.pendingPerHook(); // the card that comes back sent nothing
    const { pick, switchTo } = await pressedOnTheOffer('Take Loan');
    wagmiMock.setWriteStatus({ hash: first, isConfirming: true });
    switchTo(WALLET);
    await away();
    // A filter keeps the section's open card open; a tab change closes it.
    const offer = await screen.findByText('NAKA · any NFT');
    if (!screen.queryByRole('spinbutton', { name: /Your NAKA to lock/ })) fireEvent.click(offer);
    switchTo(OTHER);
    pick('78');
    const held = screen.getByRole('button', { name: `Waiting for the loan from ${SENDER}` }) as HTMLButtonElement;
    expect(held.disabled).toBe(true);
    expect(screen.getByText(LOAN_RELOAD_LINE)).toBeTruthy();
    // Its wait ends unread: the offer is free again.
    wagmiMock.setReceiptFor(first, { receiptError: new TransactionReceiptNotFoundError({ hash: first }) });
    switchTo(OTHER);
    await waitFor(() => expect((screen.getByRole('button', { name: 'Take Loan' }) as HTMLButtonElement).disabled).toBe(false));
  }, 15_000);

  // The card had nothing to hand on while the wallet's prompt was open: the loan has no hash
  // until the wallet sends it, and the card that would have followed it was gone by then.
  it('a loan whose wallet prompt is still open when the visitor opens My Loans is saved when it opens', async () => {
    const first = `0x${'e5'.repeat(32)}` as const;
    wagmiMock.pendingPerHook(); // My Loans' own buttons sent nothing
    const wallet = wagmiMock.holdWrite();
    const { switchTo } = await pressedOnTheOffer('Take Loan');
    wagmiMock.setWriteStatus({ isPending: true });
    switchTo(WALLET);
    fireEvent.click(screen.getByRole('tab', { name: 'My Loans' }));
    vi.mocked(toast.success).mockClear();
    wagmiMock.setReceiptFor(first, { isSuccess: true });
    wallet.send(first);
    await waitFor(() => expect(recordedTx()).toEqual([first]));
    expect(toast.success).toHaveBeenCalledWith('Loan opened. The WETH is in your wallet.');
    await waitFor(() => expect(posts()).toContainEqual({ action: 'loan-request-sync', collection: NAKA, tokenId: '77' }));
  }, 15_000);

  // The hold starts at the press: the wallet's prompt was open when the card left, so the card
  // that came back held nothing, and another wallet could take a second loan from the offer.
  it.each(AWAY)("a loan whose wallet prompt is still open holds its offer's Take Loan when %s, for every wallet", async (_, away) => {
    wagmiMock.pendingPerHook(); // the card that comes back sent nothing
    const wallet = wagmiMock.holdWrite();
    const { pick, switchTo } = await pressedOnTheOffer('Take Loan');
    await away();
    const offer = await screen.findByText('NAKA · any NFT');
    if (!screen.queryByRole('spinbutton', { name: /Your NAKA to lock/ })) fireEvent.click(offer);
    pick('77');
    expect((screen.getByRole('button', { name: 'Confirm...' }) as HTMLButtonElement).disabled).toBe(true);
    switchTo(OTHER);
    pick('78');
    const held = screen.getByRole('button', { name: `Waiting for the loan from ${SENDER}` }) as HTMLButtonElement;
    expect(held.disabled).toBe(true);
    fireEvent.click(held);
    expect(writes()).toHaveLength(1);
    // The wallet refuses it: the offer is free again.
    await act(async () => wallet.refuse(new UserRejectedRequestError(new Error('User rejected the request.'))));
    await waitFor(() => expect((screen.getByRole('button', { name: 'Take Loan' }) as HTMLButtonElement).disabled).toBe(false));
  }, 15_000);

  // The wallet sent it while the card was on screen, and the card left before the page drew the
  // send: the card had no hash to hand on, and the loan was never saved to My Loans.
  it('a loan sent while its card was on screen is saved when it opens, though the card left before the send was drawn', async () => {
    const first = `0x${'e7'.repeat(32)}` as const;
    wagmiMock.pendingPerHook();
    const wallet = wagmiMock.holdWrite();
    const { switchTo } = await pressedOnTheOffer('Take Loan');
    await act(async () => wallet.send(first));
    book.offers = []; // what the book holds for GNSS Art
    fireEvent.click(screen.getByRole('button', { name: /GNSS Art/ }));
    await waitFor(() => expect(screen.queryByText('NAKA · any NFT')).toBeNull());
    wagmiMock.setReceiptFor(first, { isSuccess: true });
    switchTo(WALLET);
    await waitFor(() => expect(recordedTx()).toEqual([first]));
  }, 15_000);

  // A loan that opened took room on its offer: the card offered Take Loan again before the book
  // was read back, and a second loan on a full offer only reverts.
  it('a loan that opens holds its offer until the book is read again', async () => {
    const first = `0x${'e8'.repeat(32)}` as const;
    const { switchTo } = await pressedOnTheOffer('Take Loan');
    wagmiMock.setWriteStatus({ hash: first, isConfirming: true });
    switchTo(WALLET);
    expect(await screen.findByRole('button', { name: 'Opening loan...' })).toBeTruthy();
    let release = () => {};
    offersHeld = new Promise<void>((r) => {
      release = r;
    });
    wagmiMock.setWriteStatus({ isConfirming: false, isSuccess: true });
    switchTo(WALLET);
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith('Loan opened. The WETH is in your wallet.'));
    await new Promise((r) => setTimeout(r, 100));
    expect((screen.getByRole('button', { name: 'Opening loan...' }) as HTMLButtonElement).disabled).toBe(true);
    release();
    await waitFor(() => expect((screen.getByRole('button', { name: 'Take Loan' }) as HTMLButtonElement).disabled).toBe(false));
  }, 15_000);

  it('a loan the wallet refuses while its card is on screen is said', async () => {
    const wallet = wagmiMock.holdWrite();
    await pressedOnTheOffer('Take Loan');
    vi.mocked(toast.info).mockClear();
    wallet.refuse(new UserRejectedRequestError(new Error('User rejected the request.')));
    await waitFor(() => expect(toast.info).toHaveBeenCalledWith('Cancelled'));
  });

  // React mounts a card twice in development: the card follows the loan it sent, and the section
  // does not follow it too, which said and saved it twice.
  it('a loan sent while its card is on screen is followed by the card alone', async () => {
    const first = `0x${'e6'.repeat(32)}` as const;
    wagmiMock.pendingPerHook();
    book.offers = [{ offer: bookOffer(), signature: SIG, createdAt: '' }];
    weth(parseEther('5'), parseEther('5'));
    offerChecks();
    wagmiMock.setReadResult({ functionName: 'ownerOf', address: NAKA, result: WALLET });
    wagmiMock.setReadResult({ functionName: 'getApproved', address: NAKA, result: LOAN });
    // A new element each time: React draws nothing again for the same one.
    const page = () => (
      <StrictMode>
        <NFTLendingSection />
      </StrictMode>
    );
    const view = renderWithProviders(page());
    fireEvent.click(screen.getByRole('tab', { name: 'Borrow' }));
    fireEvent.click(await screen.findByText('NAKA · any NFT'));
    fireEvent.change(screen.getByRole('spinbutton', { name: /Your NAKA to lock/ }), { target: { value: '77' } });
    const wallet = wagmiMock.holdWrite();
    fireEvent.click(screen.getByRole('button', { name: 'Take Loan' }));
    wallet.send(first);
    await new Promise((r) => setTimeout(r, 50));
    wagmiMock.setWriteStatus({ hash: first, isSuccess: true });
    view.rerender(page());
    await waitFor(() => expect(recordedTx()).toEqual([first]));
    await new Promise((r) => setTimeout(r, 150));
    expect(recordedTx()).toEqual([first]);
  }, 15_000);

  // One warning per transaction on the page. A tab back in front waits for the receipt again,
  // and a wait begun again, or a second wait for it, raised the warning the visitor closed.
  const unconfirmedOf = (hash: string) =>
    vi.mocked(toast.warning).mock.calls.filter(([, o]) => (o as { id: string }).id === `unconfirmed-${hash}`).map(([, o]) => o as { onDismiss?: () => void });

  it('a loan warning the visitor closed is not raised again when its wait begins again and ends unread', async () => {
    const first = `0x${'e1'.repeat(32)}` as const;
    wagmiMock.pendingPerHook(); // the approval sent nothing
    const { switchTo } = await pressedOnTheOffer('Take Loan');
    wagmiMock.setWriteStatus({ hash: first, receiptError: new TransactionReceiptNotFoundError({ hash: first }) });
    switchTo(WALLET);
    await waitFor(() => expect(unconfirmedOf(first)).toHaveLength(1));
    unconfirmedOf(first)[0]!.onDismiss?.();
    // The tab is back in front: the same receipt is waited for again, and again not read.
    wagmiMock.setWriteStatus({ receiptError: undefined, isConfirming: true });
    switchTo(WALLET);
    wagmiMock.setWriteStatus({ isConfirming: false, receiptError: new TransactionReceiptNotFoundError({ hash: first }) });
    switchTo(WALLET);
    await new Promise((r) => setTimeout(r, 100));
    expect(unconfirmedOf(first)).toHaveLength(1);
  });

  it('a loan warning the visitor closed is not raised again when the next press takes the slot and the wait begins again', async () => {
    const first = `0x${'e2'.repeat(32)}` as const;
    const { pick, switchTo } = await pressedOnTheOffer('Take Loan');
    wagmiMock.setWriteStatus({ hash: first, isConfirming: true });
    switchTo(OTHER);
    pick('78');
    wagmiMock.setWriteStatus({ isConfirming: false, receiptError: new TransactionReceiptNotFoundError({ hash: first }) });
    switchTo(OTHER);
    await waitFor(() => expect(unconfirmedOf(first).length).toBeGreaterThan(0));
    unconfirmedOf(first).at(-1)!.onDismiss?.();
    const raised = unconfirmedOf(first).length;
    wagmiMock.setReceiptFor(first, { isConfirming: true });
    fireEvent.click(screen.getByRole('button', { name: 'Take Loan' }));
    wagmiMock.setWriteStatus({ hash: `0x${'c2'.repeat(32)}`, isConfirming: true, receiptError: undefined });
    switchTo(OTHER);
    wagmiMock.setReceiptFor(first, { receiptError: new TransactionReceiptNotFoundError({ hash: first }) });
    switchTo(OTHER);
    await new Promise((r) => setTimeout(r, 100));
    expect(unconfirmedOf(first)).toHaveLength(raised);
  }, 15_000);

  it('a loan warning raised off screen and closed is not raised again when the visitor comes back to the lending page', async () => {
    const first = `0x${'e3'.repeat(32)}` as const;
    wagmiMock.pendingPerHook(); // My Loans' own buttons sent nothing
    const { switchTo, view } = await pressedOnTheOffer('Take Loan');
    wagmiMock.setWriteStatus({ hash: first, isConfirming: true });
    switchTo(WALLET);
    fireEvent.click(screen.getByRole('tab', { name: 'My Loans' }));
    wagmiMock.setReceiptFor(first, { receiptError: new TransactionReceiptNotFoundError({ hash: first }) });
    switchTo(WALLET);
    await waitFor(() => expect(unconfirmedOf(first)).toHaveLength(1));
    unconfirmedOf(first)[0]!.onDismiss?.();
    view.rerender(<div />);
    view.rerender(<NFTLendingSection />);
    await new Promise((r) => setTimeout(r, 150));
    expect(unconfirmedOf(first)).toHaveLength(1);
  }, 15_000);

  // A request on the NFT a loan locked is over: the NFT the loan was sent with, not the one picked since.
  it("a loan that opens after another wallet picked its own NFT closes the request on the loan's NFT", async () => {
    const { pick, switchTo } = await pressedOnTheOffer('Take Loan');
    wagmiMock.setWriteStatus({ hash: `0x${'e'.repeat(64)}`, isConfirming: true });
    switchTo(OTHER);
    pick('78');
    wagmiMock.setWriteStatus({ isConfirming: false, isSuccess: true });
    switchTo(OTHER);
    await waitFor(() => expect(posts()).toContainEqual({ action: 'loan-request-sync', collection: NAKA, tokenId: '77' }));
    expect(posts()).not.toContainEqual(expect.objectContaining({ action: 'loan-request-sync', tokenId: '78' }));
  });

  it('lists the cheapest rate first', async () => {
    book.offers = [
      { offer: bookOffer({ offerId: '1', aprBps: '2000' }), signature: SIG, createdAt: '' },
      { offer: bookOffer({ offerId: '2', aprBps: '900' }), signature: SIG, createdAt: '' },
      { offer: bookOffer({ offerId: '3', aprBps: '1400' }), signature: SIG, createdAt: '' },
    ];
    weth(parseEther('5'), parseEther('5'));
    offerChecks();
    await openBorrow();
    await screen.findAllByText('NAKA · any NFT');
    const rates = screen.getAllByText(/^\d+\.\d{2}%$/).map((el) => el.textContent);
    expect(rates).toEqual(['9.00%', '14.00%', '20.00%']);
  });
});

describe('lend: what the offer means and where it stands', () => {
  // An unread wrap or approval may have landed: without a fresh read the form offers it again.
  it('an unread wrap or approval reads the WETH again', async () => {
    weth(0n, 0n);
    const sent = `0x${'9'.repeat(64)}` as const;
    wagmiMock.setWriteStatus({ hash: sent, receiptError: new TransactionReceiptNotFoundError({ hash: sent }) });
    renderWithProviders(<NFTLendingSection />);
    await waitFor(() => expect(wagmiMock.refetched()).toEqual(expect.arrayContaining(['balanceOf', 'allowance'])));
  });

  // That read is the form's own proof. A step it shows done is ticked and says nothing: "we
  // can't tell whether it went through" beside the next step's button is false.
  const costs = () => vi.mocked(toast.warning).mock.calls.map(([, shown]) => (shown as { description: string }).description);
  /** The form, filled, with its wrap and its approval sent and both receipts unread. */
  function unreadOnTheForm(held: bigint, approved: bigint, hash: `0x${string}`) {
    // As a visitor does it: the wrap, then the approval, each pressed for the 1 WETH asked.
    // `held` and `approved` are what the reads show once both are sent.
    weth(0n, 0n);
    renderWithProviders(<NFTLendingSection />);
    fillLend();
    fireEvent.click(screen.getByRole('button', { name: /^Wrap .* ETH to WETH$/ }));
    weth(parseEther('1'), 0n);
    fireEvent.change(screen.getByRole('spinbutton', { name: 'APR (%)' }), { target: { value: '12' } });
    fireEvent.click(screen.getByRole('button', { name: /^Approve .* WETH$/ }));
    weth(held, approved);
    vi.mocked(toast.warning).mockClear();
    // The double has one write for the page, so both are unread. It answers on the next render:
    // typing the rate again makes one.
    wagmiMock.setWriteStatus({ hash, receiptError: new TransactionReceiptNotFoundError({ hash }) });
    fireEvent.change(screen.getByRole('spinbutton', { name: 'APR (%)' }), { target: { value: '11' } });
  }

  it('an unread wrap the WETH read shows done draws no warning; the approval still due keeps its own', async () => {
    unreadOnTheForm(parseEther('5'), 0n, `0x${'6'.repeat(64)}`);
    await waitFor(() => expect(costs().some((d) => /a second approval only costs gas/.test(d))).toBe(true));
    expect(costs().some((d) => /wrapping again/.test(d))).toBe(false);
    expect((screen.getByRole('button', { name: /^Approve .* WETH$/ }) as HTMLButtonElement).disabled).toBe(false);
  });

  it('an unread approval the allowance read shows done draws no warning: the form is ready to sign', async () => {
    unreadOnTheForm(parseEther('5'), parseEther('5'), `0x${'5'.repeat(64)}`);
    await waitFor(() => expect((screen.getByRole('button', { name: 'Sign Offer (no gas)' }) as HTMLButtonElement).disabled).toBe(false));
    expect(toast.warning).not.toHaveBeenCalled();
  });

  it('a step the read does not show done still warns, once the read is back', async () => {
    unreadOnTheForm(0n, 0n, `0x${'4'.repeat(64)}`);
    await waitFor(() => expect(costs().some((d) => /wrapping again/.test(d))).toBe(true));
    expect(costs().some((d) => /a second approval only costs gas/.test(d))).toBe(true);
  });

  it('while the WETH is read again after an unread wrap, the button waits and nothing is said yet', async () => {
    const release = wagmiMock.holdRefetches();
    unreadOnTheForm(0n, 0n, `0x${'3'.repeat(64)}`);
    expect((screen.getByRole('button', { name: 'Wrapping...' }) as HTMLButtonElement).disabled).toBe(true);
    expect(toast.warning).not.toHaveBeenCalled();
    release();
    await waitFor(() => expect(costs().some((d) => /wrapping again/.test(d))).toBe(true));
    expect((screen.getByRole('button', { name: /^Wrap .* ETH to WETH$/ }) as HTMLButtonElement).disabled).toBe(false);
  });

  it('while the allowance is read again after an unread approval, the button waits and nothing is said yet', async () => {
    const release = wagmiMock.holdRefetches();
    unreadOnTheForm(parseEther('5'), 0n, `0x${'2'.repeat(64)}`);
    expect((screen.getByRole('button', { name: 'Approving...' }) as HTMLButtonElement).disabled).toBe(true);
    expect(toast.warning).not.toHaveBeenCalled();
    release();
    await waitFor(() => expect(costs().some((d) => /a second approval only costs gas/.test(d))).toBe(true));
    expect((screen.getByRole('button', { name: /^Approve .* WETH$/ }) as HTMLButtonElement).disabled).toBe(false);
  });

  // "Done" is judged against what the step sent had to reach, not the amount typed afterwards.
  // Judged against the box, lowering the amount below what is held made an unread, still
  // pending wrap look landed: its warning came down and the same wrap was offered again.
  const dismissed = () => vi.mocked(toast.dismiss).mock.calls.map(([id]) => id);
  const settle = () => new Promise((r) => setTimeout(r, 100));
  const amountBox = () => screen.getByRole('spinbutton', { name: 'Loan amount (WETH)' });

  it('lowering the amount does not take an unread wrap\'s warning down', async () => {
    const hash = `0x${'7'.repeat(64)}` as const;
    weth(parseEther('0.5'), 0n); // holds 0.5, wants to lend 1: "Wrap 0.5000 ETH to WETH"
    renderWithProviders(<NFTLendingSection />);
    fillLend();
    fireEvent.click(screen.getByRole('button', { name: 'Wrap 0.5000 ETH to WETH' }));
    vi.mocked(toast.warning).mockClear();
    vi.mocked(toast.dismiss).mockClear();
    wagmiMock.setWriteStatus({ hash, receiptError: new TransactionReceiptNotFoundError({ hash }) });
    fireEvent.change(screen.getByRole('spinbutton', { name: 'APR (%)' }), { target: { value: '11' } });
    await waitFor(() => expect(costs().some((d) => /wrapping again/.test(d))).toBe(true));
    // The chain has said nothing new. The lender lowers the amount to what they already hold.
    fireEvent.change(amountBox(), { target: { value: '0.4' } });
    await settle();
    expect(dismissed()).not.toContain(`unconfirmed-${hash}`);
    // Back to 1: the wrap is offered again, and the warning about the first is still up.
    fireEvent.change(amountBox(), { target: { value: '1' } });
    await settle();
    expect(dismissed()).not.toContain(`unconfirmed-${hash}`);
  });

  it('lowering the amount does not take an unread approval\'s warning down', async () => {
    const hash = `0x${'8'.repeat(64)}` as const;
    weth(parseEther('5'), parseEther('0.5')); // 0.5 approved, wants to lend 1: "Approve 1.0000 WETH"
    renderWithProviders(<NFTLendingSection />);
    fillLend();
    fireEvent.click(screen.getByRole('button', { name: 'Approve 1.0000 WETH' }));
    vi.mocked(toast.warning).mockClear();
    vi.mocked(toast.dismiss).mockClear();
    wagmiMock.setWriteStatus({ hash, receiptError: new TransactionReceiptNotFoundError({ hash }) });
    fireEvent.change(screen.getByRole('spinbutton', { name: 'APR (%)' }), { target: { value: '11' } });
    await waitFor(() => expect(costs().some((d) => /a second approval only costs gas/.test(d))).toBe(true));
    fireEvent.change(amountBox(), { target: { value: '0.4' } });
    await settle();
    expect(dismissed()).not.toContain(`unconfirmed-${hash}`);
  });

  it('a wrap the WETH read shows reached its target draws no warning, whatever is typed after', async () => {
    const hash = `0x${'9'.repeat(64)}` as const;
    weth(parseEther('0.5'), 0n);
    renderWithProviders(<NFTLendingSection />);
    fillLend();
    fireEvent.click(screen.getByRole('button', { name: 'Wrap 0.5000 ETH to WETH' }));
    vi.mocked(toast.warning).mockClear();
    weth(parseEther('1'), 0n); // the wrap did land: 1 WETH held, the 1 it was sent to reach
    wagmiMock.setWriteStatus({ hash, receiptError: new TransactionReceiptNotFoundError({ hash }) });
    fireEvent.change(screen.getByRole('spinbutton', { name: 'APR (%)' }), { target: { value: '11' } });
    // The read shows it: the form moves on to the approval, and the wrap says nothing.
    await screen.findByRole('button', { name: /^Approve .* WETH$/ });
    expect(wagmiMock.refetched()).toContain('balanceOf');
    expect(costs().some((d) => /wrapping again/.test(d))).toBe(false);
    fireEvent.change(amountBox(), { target: { value: '2' } }); // asking for more later changes nothing
    await settle();
    expect(costs().some((d) => /wrapping again/.test(d))).toBe(false);
  });

  // A step is proved by the WETH of the wallet that pressed it. The reads follow whichever wallet
  // is connected now, so a lender who switched wallets mid-wait had a wrap or an approval judged
  // by the other wallet's WETH: one already holding enough made the first wallet's unread wrap
  // read as landed, and its warning never showed (second read of #1419, item 1).
  /** An unread receipt answers on the next render; typing the rate makes one. */
  function unreadNow(hash: `0x${string}`) {
    wagmiMock.setWriteStatus({ hash, receiptError: new TransactionReceiptNotFoundError({ hash }) });
    fireEvent.change(screen.getByRole('spinbutton', { name: 'APR (%)' }), { target: { value: '11' } });
  }

  it('an unread wrap is not proved by another wallet\'s WETH: switching wallets mid-wait keeps its warning', async () => {
    const hash = `0x${'a'.repeat(64)}` as const;
    wethOf(WALLET, parseEther('0.5'), 0n); // the lender holds 0.5 and wants to lend 1
    wethOf(OTHER, parseEther('5'), 0n); // the wallet switched to already holds more than 1
    renderWithProviders(<NFTLendingSection />);
    fillLend();
    fireEvent.click(screen.getByRole('button', { name: 'Wrap 0.5000 ETH to WETH' }));
    vi.mocked(toast.warning).mockClear();
    vi.mocked(toast.dismiss).mockClear();
    wagmiMock.setAccount({ address: OTHER });
    unreadNow(hash);
    await waitFor(() => expect(costs().some((d) => /wrapping again/.test(d))).toBe(true));
    expect(dismissed()).not.toContain(`unconfirmed-${hash}`);
  });

  it('an unread approval is not proved by another wallet\'s allowance', async () => {
    const hash = `0x${'b'.repeat(64)}` as const;
    wethOf(WALLET, parseEther('5'), parseEther('0.5')); // 0.5 approved, wants to lend 1
    wethOf(OTHER, parseEther('5'), parseEther('5'));
    renderWithProviders(<NFTLendingSection />);
    fillLend();
    fireEvent.click(screen.getByRole('button', { name: 'Approve 1.0000 WETH' }));
    vi.mocked(toast.warning).mockClear();
    vi.mocked(toast.dismiss).mockClear();
    wagmiMock.setAccount({ address: OTHER });
    unreadNow(hash);
    await waitFor(() => expect(costs().some((d) => /a second approval only costs gas/.test(d))).toBe(true));
    expect(dismissed()).not.toContain(`unconfirmed-${hash}`);
  });

  it('back on the wallet that pressed it, a wrap its own WETH shows done still draws no warning', async () => {
    const hash = `0x${'c'.repeat(64)}` as const;
    wethOf(WALLET, parseEther('0.5'), 0n);
    wethOf(OTHER, 0n, 0n);
    renderWithProviders(<NFTLendingSection />);
    fillLend();
    fireEvent.click(screen.getByRole('button', { name: 'Wrap 0.5000 ETH to WETH' }));
    // A look at another wallet, then back, before the answer: the wrap did land.
    wagmiMock.setAccount({ address: OTHER });
    fireEvent.change(screen.getByRole('spinbutton', { name: 'APR (%)' }), { target: { value: '12' } });
    wagmiMock.setAccount({ address: WALLET });
    wethOf(WALLET, parseEther('1'), 0n);
    vi.mocked(toast.warning).mockClear();
    unreadNow(hash);
    await screen.findByRole('button', { name: /^Approve .* WETH$/ });
    await settle();
    expect(costs().some((d) => /wrapping again/.test(d))).toBe(false);
  });

  // The earlier wallet's step is kept, and judged by that wallet alone. Back on screen, its WETH
  // is read again: the page keeps each wallet's reads for 30 s, so a step that landed while
  // another wallet was on screen was offered to its sender again, with nothing said.
  const touch = (apr: string) => fireEvent.change(screen.getByRole('spinbutton', { name: 'APR (%)' }), { target: { value: apr } });
  const reverted = () => new CallExecutionError(new ExecutionRevertedError({ message: 'execution reverted' }), {});
  const SENDER = '0x1111...1111'; // WALLET, as a notice names it

  it.each([
    ['wrap', parseEther('0.5'), 0n, 'Wrap 0.5000 ETH to WETH', 'balanceOf', 'Approve 1.0000 WETH'],
    ['approval', parseEther('5'), parseEther('0.5'), 'Approve 1.0000 WETH', 'allowance', 'Sign Offer (no gas)'],
  ] as const)('the %s that went through while another wallet was on screen is not offered again to the wallet that sent it', async (_, held, approved, press, fn, next) => {
    const hash = `0x${'d'.repeat(64)}` as const;
    wethOf(WALLET, held, approved);
    wethOf(OTHER, 0n, 0n);
    renderWithProviders(<NFTLendingSection />);
    fillLend();
    fireEvent.click(screen.getByRole('button', { name: press }));
    wagmiMock.setAccount({ address: OTHER });
    touch('12');
    // The step lands and its receipt comes back while the other wallet is on screen.
    heldUntilRead(WALLET, fn, fn === 'balanceOf' ? held : approved, parseEther('1'));
    wagmiMock.setWriteStatus({ hash, isSuccess: true });
    touch('11');
    await waitFor(() => expect(toast.success).toHaveBeenCalled());
    // The form lets the answered wait go (resetWrap, resetApprove).
    wagmiMock.setWriteStatus({ hash: undefined, isSuccess: false });
    touch('12');
    wagmiMock.setAccount({ address: WALLET });
    touch('13');
    expect(await screen.findByRole('button', { name: next })).toBeTruthy();
    expect(screen.queryByRole('button', { name: press })).toBeNull();
  });

  // A wait holds the button only for the wallet that sent it. Another wallet sent nothing, and
  // its button read "Wrapping..." until the first wallet's step was answered. But one wrap and
  // one approval go at a time: its press of the same step would replace the one still out, and
  // every check on it, so that one step waits and says for whom. Any other step is its own.
  it.each([
    ['wrap', parseEther('0.5'), 0n, 'Wrap 0.5000 ETH to WETH', 'Wrapping...', 0n, 0n, `Waiting for the wrap from ${SENDER}`, 'Wrap 1.0000 ETH to WETH'],
    ['approval', parseEther('5'), parseEther('0.5'), 'Approve 1.0000 WETH', 'Approving...', parseEther('5'), 0n, `Waiting for the approval from ${SENDER}`, 'Approve 1.0000 WETH'],
  ] as const)('the %s still confirming for one wallet holds the same step for another, and says for whom', async (_, held, approved, press, waiting, otherHeld, otherApproved, waitsFor, otherStep) => {
    wethOf(WALLET, held, approved);
    wethOf(OTHER, otherHeld, otherApproved);
    renderWithProviders(<NFTLendingSection />);
    fillLend();
    fireEvent.click(screen.getByRole('button', { name: press }));
    wagmiMock.setWriteStatus({ hash: `0x${'e'.repeat(64)}`, isConfirming: true });
    touch('12');
    expect((screen.getByRole('button', { name: waiting }) as HTMLButtonElement).disabled).toBe(true);
    wagmiMock.setAccount({ address: OTHER });
    touch('11');
    expect(screen.queryByRole('button', { name: waiting })).toBeNull();
    const held2 = screen.getByRole('button', { name: waitsFor }) as HTMLButtonElement;
    expect(held2.disabled).toBe(true);
    fireEvent.click(held2);
    expect(writes()).toHaveLength(1);
    // Back on the wallet that sent it, its own wait holds the button again.
    wagmiMock.setAccount({ address: WALLET });
    touch('12');
    await waitFor(() => expect((screen.getByRole('button', { name: waiting }) as HTMLButtonElement).disabled).toBe(true));
    // Once that step is answered, the other wallet's own step is free.
    wagmiMock.setAccount({ address: OTHER });
    wagmiMock.setWriteStatus({ hash: undefined, isConfirming: false });
    touch('13');
    await waitFor(() => expect((screen.getByRole('button', { name: otherStep }) as HTMLButtonElement).disabled).toBe(false));
  }, 15_000);

  it.each([
    ['wrap', parseEther('0.5'), 0n, 'Wrap 0.5000 ETH to WETH', parseEther('5'), 0n, 'Approve 1.0000 WETH'],
    ['approval', parseEther('5'), parseEther('0.5'), 'Approve 1.0000 WETH', 0n, 0n, 'Wrap 1.0000 ETH to WETH'],
  ] as const)("the %s still confirming for one wallet leaves another wallet's other step free", async (_, held, approved, press, otherHeld, otherApproved, otherStep) => {
    wethOf(WALLET, held, approved);
    wethOf(OTHER, otherHeld, otherApproved);
    renderWithProviders(<NFTLendingSection />);
    fillLend();
    fireEvent.click(screen.getByRole('button', { name: press }));
    wagmiMock.setWriteStatus({ hash: `0x${'e'.repeat(64)}`, isConfirming: true });
    touch('12');
    wagmiMock.setAccount({ address: OTHER });
    touch('11');
    const free = screen.getByRole('button', { name: otherStep }) as HTMLButtonElement;
    expect(free.disabled).toBe(false);
    fireEvent.click(free);
    expect(writes()).toHaveLength(2);
  });

  // Back on the wallet that sent a step, the button waits for that wallet's WETH read: the page
  // kept the WETH from before the step landed, and offered the step again.
  it.each([
    ['wrap', parseEther('0.5'), 0n, 'Wrap 0.5000 ETH to WETH', 'balanceOf', 'Approve 1.0000 WETH'],
    ['approval', parseEther('5'), parseEther('0.5'), 'Approve 1.0000 WETH', 'allowance', 'Sign Offer (no gas)'],
  ] as const)('back on the wallet that sent the %s, the button reads "Reading your WETH..." until its read is back', async (_, held, approved, press, fn, next) => {
    wethOf(WALLET, held, approved);
    wethOf(OTHER, 0n, 0n);
    renderWithProviders(<NFTLendingSection />);
    fillLend();
    fireEvent.click(screen.getByRole('button', { name: press }));
    wagmiMock.setAccount({ address: OTHER });
    touch('12');
    heldUntilRead(WALLET, fn, fn === 'balanceOf' ? held : approved, parseEther('1'));
    const release = wagmiMock.holdRefetches(fn);
    wagmiMock.setAccount({ address: WALLET });
    touch('13');
    expect((screen.getByRole('button', { name: 'Reading your WETH...' }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.queryByRole('button', { name: press })).toBeNull();
    release();
    expect(await screen.findByRole('button', { name: next })).toBeTruthy();
  });

  // A read that does not come back, or fails, is not the WETH: the button stopped waiting at six
  // seconds, or at once, and offered the step again from the WETH kept from before it landed.
  it.each(['does not come back', 'fails'] as const)('back on the wallet that sent the wrap, a read that %s offers to read the WETH again, never the wrap', async (how) => {
    wethOf(WALLET, parseEther('0.5'), 0n);
    wethOf(OTHER, 0n, 0n);
    renderWithProviders(<NFTLendingSection />);
    fillLend();
    fireEvent.click(screen.getByRole('button', { name: 'Wrap 0.5000 ETH to WETH' }));
    wagmiMock.setAccount({ address: OTHER });
    touch('12');
    const landed = oldUntilBack(WALLET, 'balanceOf', parseEther('0.5'), parseEther('1'));
    const release = how === 'does not come back' ? wagmiMock.holdRefetches('balanceOf') : () => {};
    wagmiMock.failRefetches(how === 'fails');
    wagmiMock.setAccount({ address: WALLET });
    touch('13');
    const again = await screen.findByRole('button', { name: 'Read your WETH again' }, { timeout: 8_000 });
    expect(screen.queryByRole('button', { name: 'Wrap 0.5000 ETH to WETH' })).toBeNull();
    // This time it comes back.
    wagmiMock.failRefetches(false);
    landed();
    release();
    fireEvent.click(again);
    expect(await screen.findByRole('button', { name: 'Approve 1.0000 WETH' })).toBeTruthy();
    expect(writes()).toHaveLength(1);
  }, 15_000);

  // A warning still up says whose step it was as the wallet on screen changes, in place: one id
  // per transaction, so it never stacks. One the visitor closed stays closed.
  const wrapWarnings = () => costs().filter((d) => /wrapping again/.test(d));
  async function wrapLeftUnread(hash: `0x${string}`) {
    wethOf(WALLET, parseEther('0.5'), 0n);
    wethOf(OTHER, 0n, 0n);
    renderWithProviders(<NFTLendingSection />);
    fillLend();
    fireEvent.click(screen.getByRole('button', { name: 'Wrap 0.5000 ETH to WETH' }));
    vi.mocked(toast.warning).mockClear();
    unreadNow(hash);
    await waitFor(() => expect(wrapWarnings()).toEqual([expect.stringContaining(' was sent, but ')]));
  }

  it('a warning still up names the wallet that sent it once another is on screen, and no longer once it is back', async () => {
    const hash = `0x${'71'.repeat(32)}` as const;
    await wrapLeftUnread(hash);
    wagmiMock.setAccount({ address: OTHER });
    touch('12');
    await waitFor(() => expect(wrapWarnings().at(-1)).toContain(`was sent from wallet ${SENDER}, but`));
    wagmiMock.setAccount({ address: WALLET });
    touch('13');
    await waitFor(() => expect(wrapWarnings().at(-1)).toContain(' was sent, but '));
    const ids = vi.mocked(toast.warning).mock.calls.map(([, shown]) => (shown as { id: string }).id);
    expect(new Set(ids)).toEqual(new Set([`unconfirmed-${hash}`]));
  });

  it('a warning the visitor closed is not raised again by a wallet switch', async () => {
    const hash = `0x${'72'.repeat(32)}` as const;
    await wrapLeftUnread(hash);
    const [, shown] = vi.mocked(toast.warning).mock.calls.find(([, o]) => /wrapping again/.test((o as { description: string }).description))!;
    (shown as { onDismiss?: () => void }).onDismiss?.();
    vi.mocked(toast.warning).mockClear();
    wagmiMock.setAccount({ address: OTHER });
    touch('12');
    await settle();
    expect(wrapWarnings()).toEqual([]);
  });

  // A wait that ended is over: a tab back in front waits for the same receipt again, and held
  // the other wallet again, after a dropped step until a reload. While held, the button says
  // how to stop waiting.
  it.each([
    ['wrap', parseEther('0.5'), 0n, 'Wrap 0.5000 ETH to WETH', 0n, 0n, `Waiting for the wrap from ${SENDER}`, 'Wrap 1.0000 ETH to WETH'],
    ['approval', parseEther('5'), parseEther('0.5'), 'Approve 1.0000 WETH', parseEther('5'), 0n, `Waiting for the approval from ${SENDER}`, 'Approve 1.0000 WETH'],
  ] as const)("once the wait for another wallet's %s has ended, a tab back in front holds nothing again", async (_, held, approved, press, otherHeld, otherApproved, waitsFor, otherStep) => {
    const hash = `0x${'e'.repeat(64)}` as const;
    wethOf(WALLET, held, approved);
    wethOf(OTHER, otherHeld, otherApproved);
    renderWithProviders(<NFTLendingSection />);
    fillLend();
    fireEvent.click(screen.getByRole('button', { name: press }));
    wagmiMock.setWriteStatus({ hash, isConfirming: true });
    wagmiMock.setAccount({ address: OTHER });
    touch('12');
    expect((screen.getByRole('button', { name: waitsFor }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByText(RELOAD_LINE)).toBeTruthy();
    wagmiMock.setWriteStatus({ isConfirming: false, receiptError: new TransactionReceiptNotFoundError({ hash }) });
    touch('11');
    await waitFor(() => expect((screen.getByRole('button', { name: otherStep }) as HTMLButtonElement).disabled).toBe(false));
    expect(screen.queryByText(RELOAD_LINE)).toBeNull();
    // The tab is back in front: the same receipt is waited for again.
    wagmiMock.setWriteStatus({ isConfirming: true, receiptError: undefined });
    touch('13');
    expect((screen.getByRole('button', { name: otherStep }) as HTMLButtonElement).disabled).toBe(false);
    expect(screen.queryByRole('button', { name: waitsFor })).toBeNull();
  });

  // The same for the wallet that sent it: its own button waited again after a dropped step.
  it.each([
    ['wrap', parseEther('0.5'), 0n, 'Wrap 0.5000 ETH to WETH', 'Wrapping...'],
    ['approval', parseEther('5'), parseEther('0.5'), 'Approve 1.0000 WETH', 'Approving...'],
  ] as const)('once the wait for its own %s has ended, a tab back in front does not hold the wallet that sent it', async (_, held, approved, press, waiting) => {
    const hash = `0x${'e'.repeat(64)}` as const;
    wethOf(WALLET, held, approved);
    renderWithProviders(<NFTLendingSection />);
    fillLend();
    fireEvent.click(screen.getByRole('button', { name: press }));
    wagmiMock.setWriteStatus({ hash, isConfirming: true });
    touch('12');
    expect((screen.getByRole('button', { name: waiting }) as HTMLButtonElement).disabled).toBe(true);
    wagmiMock.setWriteStatus({ isConfirming: false, receiptError: new TransactionReceiptNotFoundError({ hash }) });
    touch('11');
    await waitFor(() => expect((screen.getByRole('button', { name: press }) as HTMLButtonElement).disabled).toBe(false));
    wagmiMock.setWriteStatus({ isConfirming: true, receiptError: undefined });
    touch('13');
    expect((screen.getByRole('button', { name: press }) as HTMLButtonElement).disabled).toBe(false);
    expect(screen.queryByRole('button', { name: waiting })).toBeNull();
  });

  // Every step is sent on Ethereum. A wait that followed the wallet's network asked Base about it,
  // and said nothing when it confirmed.
  it.each([
    ['wrap', parseEther('0.5'), 0n, 'Wrap 0.5000 ETH to WETH', 'ETH wrapped to WETH.'],
    ['approval', parseEther('5'), parseEther('0.5'), 'Approve 1.0000 WETH', 'WETH approved. Now sign the offer.'],
  ] as const)('the %s that confirms on Ethereum while the wallet is on Base is said', async (_, held, approved, press, said) => {
    wagmiMock.onlyReceiptsOn(1);
    wethOf(WALLET, held, approved);
    renderWithProviders(<NFTLendingSection />);
    fillLend();
    fireEvent.click(screen.getByRole('button', { name: press }));
    wagmiMock.setChainId(8453);
    vi.mocked(toast.success).mockClear();
    wagmiMock.setWriteStatus({ hash: `0x${'f'.repeat(64)}`, isSuccess: true });
    touch('11');
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith(said));
  });

  // A prompt left open in one wallet holds that wallet's step only.
  it("a wrap one wallet has not answered in its wallet yet leaves another wallet's approval free", () => {
    wagmiMock.pendingPerHook();
    wethOf(WALLET, parseEther('0.5'), 0n);
    wethOf(OTHER, parseEther('5'), 0n);
    renderWithProviders(<NFTLendingSection />);
    fillLend();
    fireEvent.click(screen.getByRole('button', { name: 'Wrap 0.5000 ETH to WETH' }));
    wagmiMock.setWriteStatus({ isPending: true });
    touch('12');
    expect(screen.getByRole('button', { name: 'Confirm in Wallet...' })).toBeTruthy();
    wagmiMock.setAccount({ address: OTHER });
    touch('11');
    expect((screen.getByRole('button', { name: 'Approve 1.0000 WETH' }) as HTMLButtonElement).disabled).toBe(false);
  });

  it("the waiting label keeps the sender's address in its own case under the button's capitals", () => {
    wethOf(WALLET, parseEther('0.5'), 0n);
    wethOf(OTHER, 0n, 0n);
    renderWithProviders(<NFTLendingSection />);
    fillLend();
    fireEvent.click(screen.getByRole('button', { name: 'Wrap 0.5000 ETH to WETH' }));
    wagmiMock.setWriteStatus({ hash: `0x${'e'.repeat(64)}`, isConfirming: true });
    wagmiMock.setAccount({ address: OTHER });
    touch('12');
    const held = screen.getByRole('button', { name: `Waiting for the wrap from ${SENDER}` });
    expect(within(held).getByText(SENDER).className.split(' ')).toContain('normal-case');
  });

  // A wallet that cancels or replaces its step while another is on screen: the notice says whose
  // wallet did it. "Your wallet" there named the wallet on screen, which sent nothing.
  it.each([
    ['cancelled', `was cancelled in wallet ${SENDER}:`],
    ['replaced', `Wallet ${SENDER} replaced `],
  ] as const)('a wrap %s in the wallet that sent it, while another is on screen, names that wallet', async (reason, named) => {
    const hash = `0x${'7a'.repeat(32)}` as const;
    wagmiMock.pendingPerHook();
    wethOf(WALLET, parseEther('0.5'), 0n);
    wethOf(OTHER, 0n, 0n);
    renderWithProviders(<NFTLendingSection />);
    fillLend();
    fireEvent.click(screen.getByRole('button', { name: 'Wrap 0.5000 ETH to WETH' }));
    wagmiMock.setWriteStatus({ hash, isConfirming: true });
    wagmiMock.setAccount({ address: OTHER });
    touch('12');
    vi.mocked(toast.warning).mockClear();
    noteReplacement({ reason, replacedTransaction: { hash } });
    wagmiMock.setWriteStatus({ isConfirming: false, isSuccess: true, receiptHash: `0x${'7b'.repeat(32)}` });
    touch('11');
    const replaced = () => vi.mocked(toast.warning).mock.calls.filter(([, o]) => (o as { id: string }).id === `replaced-${hash}`).map(([, o]) => (o as { description: string }).description);
    await waitFor(() => expect(replaced()).toEqual([expect.stringContaining(named)]));
    expect(replaced()[0]).not.toMatch(/your wallet/i);
  });

  // One raised on the wallet that sent it said "your wallet", and still did once another was on
  // screen. It is re-worded in place, as the unread warning is; one the visitor closed stays closed.
  const replacedOf = (hash: string) =>
    vi.mocked(toast.warning).mock.calls.filter(([, o]) => (o as { id: string }).id === `replaced-${hash}`).map(([, o]) => o as { description: string; onDismiss?: () => void });
  async function wrapCancelledHere(hash: `0x${string}`) {
    wethOf(WALLET, parseEther('0.5'), 0n);
    wethOf(OTHER, 0n, 0n);
    renderWithProviders(<NFTLendingSection />);
    fillLend();
    fireEvent.click(screen.getByRole('button', { name: 'Wrap 0.5000 ETH to WETH' }));
    wagmiMock.setWriteStatus({ hash, isConfirming: true });
    touch('12');
    vi.mocked(toast.warning).mockClear();
    noteReplacement({ reason: 'cancelled', replacedTransaction: { hash } });
    wagmiMock.setWriteStatus({ isConfirming: false, isSuccess: true, receiptHash: `0x${'7d'.repeat(32)}` });
    touch('11');
    await waitFor(() => expect(replacedOf(hash).at(-1)?.description).toContain('was cancelled in your wallet'));
  }

  it('a cancelled notice up on the wallet that sent it names that wallet once another is on screen, and no longer once it is back', async () => {
    const hash = `0x${'7c'.repeat(32)}` as const;
    await wrapCancelledHere(hash);
    wagmiMock.setAccount({ address: OTHER });
    touch('12');
    await waitFor(() => expect(replacedOf(hash).at(-1)?.description).toContain(`was cancelled in wallet ${SENDER}:`));
    wagmiMock.setAccount({ address: WALLET });
    touch('13');
    await waitFor(() => expect(replacedOf(hash).at(-1)?.description).toContain('was cancelled in your wallet'));
  });

  it('a cancelled notice the visitor closed is not raised again by a wallet switch', async () => {
    const hash = `0x${'7e'.repeat(32)}` as const;
    await wrapCancelledHere(hash);
    replacedOf(hash).at(-1)?.onDismiss?.();
    vi.mocked(toast.warning).mockClear();
    wagmiMock.setAccount({ address: OTHER });
    touch('12');
    await settle();
    expect(replacedOf(hash)).toEqual([]);
  });

  // A notice about a step names the wallet that sent it when another is on screen, and asks that
  // one to do nothing: "Now sign the offer" is for the wallet whose WETH was approved.
  it.each([
    ['wrap', parseEther('0.5'), 0n, 'Wrap 0.5000 ETH to WETH', `ETH wrapped to WETH in wallet ${SENDER}.`, 'ETH wrapped to WETH.'],
    ['approval', parseEther('5'), parseEther('0.5'), 'Approve 1.0000 WETH', `WETH approved in wallet ${SENDER}.`, 'WETH approved. Now sign the offer.'],
  ] as const)('the %s that confirms while another wallet is on screen says whose it was', async (_, held, approved, press, named, plain) => {
    wethOf(WALLET, held, approved);
    wethOf(OTHER, 0n, 0n);
    renderWithProviders(<NFTLendingSection />);
    fillLend();
    fireEvent.click(screen.getByRole('button', { name: press }));
    wagmiMock.setAccount({ address: OTHER });
    touch('12');
    vi.mocked(toast.success).mockClear();
    wagmiMock.setWriteStatus({ hash: `0x${'f'.repeat(64)}`, isSuccess: true });
    touch('11');
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith(named));
    expect(toast.success).not.toHaveBeenCalledWith(plain);
  });

  it.each([
    ['wrap', parseEther('0.5'), 0n, 'Wrap 0.5000 ETH to WETH', 'ETH wrapped to WETH.'],
    ['approval', parseEther('5'), parseEther('0.5'), 'Approve 1.0000 WETH', 'WETH approved. Now sign the offer.'],
  ] as const)('the %s that confirms on the wallet that sent it says it plainly', async (_, held, approved, press, plain) => {
    wethOf(WALLET, held, approved);
    renderWithProviders(<NFTLendingSection />);
    fillLend();
    fireEvent.click(screen.getByRole('button', { name: press }));
    vi.mocked(toast.success).mockClear();
    wagmiMock.setWriteStatus({ hash: `0x${'f'.repeat(64)}`, isSuccess: true });
    touch('11');
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith(plain));
  });

  it.each([
    ['wrap', parseEther('0.5'), 0n, 'Wrap 0.5000 ETH to WETH', `Wrapping in wallet ${SENDER} reverted on-chain. No ETH moved.`, 'Wrapping reverted on-chain. No ETH moved.'],
    ['approval', parseEther('5'), parseEther('0.5'), 'Approve 1.0000 WETH', `Approval in wallet ${SENDER} reverted on-chain. Nothing was approved.`, 'Approval reverted on-chain. Nothing was approved.'],
  ] as const)('the %s that reverts while another wallet is on screen says whose it was', async (_, held, approved, press, named, plain) => {
    wethOf(WALLET, held, approved);
    wethOf(OTHER, 0n, 0n);
    renderWithProviders(<NFTLendingSection />);
    fillLend();
    fireEvent.click(screen.getByRole('button', { name: press }));
    wagmiMock.setAccount({ address: OTHER });
    touch('12');
    vi.mocked(toast.error).mockClear();
    wagmiMock.setWriteStatus({ hash: `0x${'f'.repeat(64)}`, receiptError: reverted() });
    touch('11');
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith(named));
    expect(toast.error).not.toHaveBeenCalledWith(plain);
  });

  it.each([
    ['wrap', parseEther('0.5'), 0n, 'Wrap 0.5000 ETH to WETH', /wrapping again/],
    ['approval', parseEther('5'), parseEther('0.5'), 'Approve 1.0000 WETH', /a second approval only costs gas/],
  ] as const)('the %s left unread while another wallet is on screen says whose it was', async (_, held, approved, press, cost) => {
    const hash = `0x${'e'.repeat(64)}` as const;
    wethOf(WALLET, held, approved);
    wethOf(OTHER, 0n, 0n);
    renderWithProviders(<NFTLendingSection />);
    fillLend();
    fireEvent.click(screen.getByRole('button', { name: press }));
    wagmiMock.setAccount({ address: OTHER });
    vi.mocked(toast.warning).mockClear();
    unreadNow(hash);
    await waitFor(() => expect(costs().some((d) => cost.test(d))).toBe(true));
    expect(costs().filter((d) => cost.test(d))).toEqual([expect.stringContaining(`was sent from wallet ${SENDER}, but`)]);
  });

  it('a step left unread on the wallet that sent it names no wallet', async () => {
    unreadOnTheForm(0n, 0n, `0x${'d'.repeat(64)}`);
    await waitFor(() => expect(costs().some((d) => /wrapping again/.test(d))).toBe(true));
    expect(costs().every((d) => / was sent, but /.test(d))).toBe(true);
  });

  it('says what the lender owns if it is not repaid, and that an empty book makes it the first offer', async () => {
    weth(parseEther('5'), parseEther('5'));
    renderWithProviders(<NFTLendingSection />);
    fillLend();
    expect((await screen.findByTestId('lend-default-outcome')).textContent).toBe('Not repaid: you own a JBAC for 1.0000 WETH, and no interest.');
    expect((await screen.findByTestId('lend-rate-rank')).textContent).toBe('No other JBAC offers: yours would be the first.');
  });

  it('ranks the typed rate among other lenders\' offers, lowest first, leaving out the wallet\'s own', async () => {
    book.offers = [
      { offer: bookOffer({ offerId: '1', aprBps: '900' }), signature: SIG, createdAt: '' },
      { offer: bookOffer({ offerId: '2', aprBps: '2000' }), signature: SIG, createdAt: '' },
      { offer: bookOffer({ offerId: '3', aprBps: '100', lender: WALLET }), signature: SIG, createdAt: '' },
    ];
    weth(parseEther('5'), parseEther('5'));
    renderWithProviders(<NFTLendingSection />);
    fillLend('1', '14');
    await waitFor(() =>
      expect(screen.getByTestId('lend-rate-rank').textContent).toBe('Your rate would rank 2 of 3 on JBAC. Borrowers see the lowest first.'),
    );
  });
});

describe('borrow: an empty book gives the borrower something to do', () => {
  it('copies a link that opens the Lend tab on the collection', async () => {
    const writeText = vi.fn(async () => undefined);
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    renderWithProviders(<NFTLendingSection />);
    fireEvent.click(screen.getByRole('tab', { name: 'Borrow' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Copy link for a lender' }));
    expect(writeText).toHaveBeenCalledWith(`${window.location.origin}/nft-finance?lend=JBAC`);
  });

  it('a ?lend=NAKA link opens the Lend tab with Nakamigos picked', async () => {
    window.history.replaceState(null, '', '/nft-finance?lend=NAKA');
    try {
      weth(parseEther('5'), parseEther('5'));
      renderWithProviders(<NFTLendingSection />);
      fillLend();
      expect((await screen.findByTestId('lend-default-outcome')).textContent).toContain('you own a NAKA for 1.0000 WETH');
    } finally {
      window.history.replaceState(null, '', '/');
    }
  });
});

describe('my loans: only a loan the chain confirms gets a button', () => {
  const loanJson: LoanJson = {
    borrower: WALLET,
    nftCollateralTokenId: '77',
    nftCollateralAddress: NAKA,
    principalAddress: WETH_ADDRESS,
    principalAmount: parseEther('1').toString(),
    startTime: String(NOW - 86400),
    duration: String(30 * 86400),
    tranche: [{ loanId: '3', floor: '0', principalAmount: parseEther('1').toString(), lender: LENDER, accruedInterest: '0', startTime: String(NOW - 86400), aprBps: '1000' }],
    protocolFee: '500',
    lenderRefinanceDisabled: false,
  };

  async function openMyLoans(chainHash: string | 'failure', loan: LoanJson = loanJson, held = parseEther('5'), approved = parseEther('5')) {
    book.loans = [{ loanId: '3', loan, status: 'open', emitTx: `0x${'1'.repeat(64)}`, closeTx: null }];
    weth(held, approved);
    if (chainHash === 'failure') wagmiMock.setReadResult({ functionName: 'getLoanHash', address: LOAN, result: undefined, status: 'failure' });
    else wagmiMock.setReadResult({ functionName: 'getLoanHash', address: LOAN, result: chainHash });
    renderWithProviders(<NFTLendingSection />);
    fireEvent.click(screen.getByRole('tab', { name: 'My Loans' }));
    return screen.findByText('Loan #3');
  }

  // Gondi lets another lender take a loan over without the borrower or the site; the old id's
  // hash goes to zero. The book is asked how it closed, so the new loan can be listed.
  it('a loan the chain closed while the book holds it open: My Loans asks the book how', async () => {
    await openMyLoans(`0x${'0'.repeat(64)}`);
    await waitFor(() =>
      expect(
        fetchMock.mock.calls
          .filter(([, init]) => init?.method === 'POST')
          .map(([, init]) => JSON.parse(String(init!.body)) as Record<string, unknown>),
      ).toContainEqual({ action: 'loan-sync', loanId: '3' }),
    );
  });

  it('a loan another lender took over reads "Moved", and says where the new one is', async () => {
    book.loans = [{ loanId: '3', loan: loanJson, status: 'refinanced', emitTx: `0x${'1'.repeat(64)}`, closeTx: `0x${'2'.repeat(64)}` }];
    renderWithProviders(<NFTLendingSection />);
    fireEvent.click(screen.getByRole('tab', { name: 'My Loans' }));
    const card = (await screen.findByText('Loan #3')).closest('div.relative') as HTMLElement;
    expect(within(card).getByText('Moved')).toBeTruthy();
    expect(within(card).getByTestId('loan-moved').textContent).toMatch(/another lender took it over/);
    // The borrower's NFT did not come back: it is locked in the new loan.
    expect(within(card).getByTestId('loan-moved').textContent).toMatch(/Your NFT stays locked in the new loan, listed here with its own deadline\./);
    expect(within(card).getByTestId('loan-moved').textContent).not.toMatch(/paid your WETH back/);
    expect(within(card).queryByRole('button')).toBeNull();
  });

  it('the lender of a loan taken over reads that they were paid back, unless they lend on the new one', async () => {
    const lent: LoanJson = {
      ...loanJson,
      borrower: '0x7777777777777777777777777777777777777777',
      tranche: [{ ...loanJson.tranche[0]!, lender: WALLET }],
    };
    book.loans = [{ loanId: '3', loan: lent, status: 'refinanced', emitTx: `0x${'1'.repeat(64)}`, closeTx: `0x${'2'.repeat(64)}` }];
    renderWithProviders(<NFTLendingSection />);
    fireEvent.click(screen.getByRole('tab', { name: 'My Loans' }));
    const card = (await screen.findByText('Loan #3')).closest('div.relative') as HTMLElement;
    expect(within(card).getByTestId('loan-moved').textContent).toMatch(
      /If you do not lend on the new loan, you were paid your WETH back plus the interest so far, less the venue's share\./,
    );
    expect(within(card).getByTestId('loan-moved').textContent).not.toMatch(/Your NFT stays locked/);
  });

  // Closed on chain, the book not yet told how: the card says what "Closed" can mean.
  it('a loan closed on chain but not yet found says what Closed can mean', async () => {
    const card = (await openMyLoans(`0x${'0'.repeat(64)}`)).closest('div.relative') as HTMLElement;
    expect(within(card).getByText('Closed')).toBeTruthy();
    expect(
      within(card).getByText('Closed on chain: repaid, claimed, or moved to a new loan. If it moved, the new loan shows here once found.'),
    ).toBeTruthy();
  });

  it('a matching hash: repay sends the recorded loan back, whole', async () => {
    const card = (await openMyLoans(loanHash(loanFromJson(loanJson)))).closest('div.relative') as HTMLElement;
    expect(within(card).getByRole('button', { name: 'Repay Loan' })).toHaveClass('btn-primary');
    expect(within(card).getByRole('button', { name: 'Repay Loan' }).style.opacity).toBe('');
    fireEvent.click(within(card).getByRole('button', { name: 'Repay Loan' }));
    const call = writes()[0]!;
    expect(call).toMatchObject({ address: LOAN, functionName: 'repayLoan' });
    const arg = (call.args as [RepayArg])[0];
    expect(arg.data).toEqual({ loanId: 3n, callbackData: '0x', shouldDelegate: false });
    expect(arg.loan).toEqual(loanFromJson(loanJson));
  });

  it.each([
    ['wrap', WALLET, 0n, parseEther('5'), /^Wrap .* ETH to WETH$/, false],
    ['approval', WALLET, parseEther('5'), 0n, /^Approve WETH to repay$/, false],
    ['repayment', WALLET, parseEther('5'), parseEther('5'), /^Repay Loan$/, false],
    ['claim', LENDER, parseEther('5'), parseEther('5'), /^Claim the NFT$/, true],
  ] as const)('the %s asks the wallet that pressed it, and no other', async (_, who, held, approved, button, late) => {
    const start = String(NOW - 31 * 86400);
    const loan: LoanJson = late ? { ...loanJson, startTime: start, tranche: [{ ...loanJson.tranche[0]!, startTime: start }] } : loanJson;
    wagmiMock.setAccount({ address: who });
    const card = (await openMyLoans(loanHash(loanFromJson(loan)), loan, held, approved)).closest('div.relative') as HTMLElement;
    fireEvent.click(await within(card).findByRole('button', { name: button }));
    expect(writes()[0]).toMatchObject({ account: who });
  });

  // An unread step may have landed. The warning prices a repeat of THAT step, and the card
  // reads the WETH again, or its button still offers the step.
  it.each([
    ['wrap', 0n, parseEther('5'), /^Wrap .* ETH to WETH$/, /wrapping again turns more of your ETH into WETH/],
    ['approval', parseEther('5'), 0n, /^Approve WETH to repay$/, /a second approval only costs gas/],
    ['repayment', parseEther('5'), parseEther('5'), /^Repay Loan$/, /sending it again reverts if the loan is already settled/],
  ])('an unread %s is priced as itself, and the WETH is read again', async (_, held, approved, button, cost) => {
    const sent = `0x${'9'.repeat(64)}` as const;
    vi.mocked(toast.warning).mockClear();
    // The double has one write for the page and no state of its own, so the unread receipt is
    // there from the start and the press is what tells the card which step it was.
    wagmiMock.setWriteStatus({ hash: sent, receiptError: new TransactionReceiptNotFoundError({ hash: sent }) });
    const card = (await openMyLoans(loanHash(loanFromJson(loanJson)), loanJson, held, approved)).closest('div.relative') as HTMLElement;
    fireEvent.click(within(card).getByRole('button', { name: button }));
    await waitFor(() => {
      const [, shown] = vi.mocked(toast.warning).mock.lastCall as unknown as [string, { description: string }];
      expect(shown.description).toMatch(cost);
    });
    expect(wagmiMock.refetched()).toEqual(expect.arrayContaining(['balanceOf', 'allowance']));
  });

  // That read is the card's own proof. A step it shows done moves the card on and says nothing:
  // "we can't tell whether it went through" beside the next step's button is false.
  /** The card renders again by itself each second (its countdown), and reads the doubles then. */
  const TICK = { timeout: 3_000 };
  const unreadReceipt = (hash: `0x${string}`) => ({ hash, receiptError: new TransactionReceiptNotFoundError({ hash }) });

  it.each([
    ['wrap', 0n, parseEther('5'), /^Wrap .* ETH to WETH$/, [parseEther('5'), 0n], 'Approve WETH to repay'],
    ['approval', parseEther('5'), 0n, /^Approve WETH to repay$/, [parseEther('5'), parseEther('5')], 'Repay Loan'],
  ] as const)('an unread %s the WETH read shows done draws no warning: the card moves on', async (_, held, approved, button, after, next) => {
    const card = (await openMyLoans(loanHash(loanFromJson(loanJson)), loanJson, held, approved)).closest('div.relative') as HTMLElement;
    fireEvent.click(within(card).getByRole('button', { name: button }));
    vi.mocked(toast.warning).mockClear();
    // The step lands, its receipt cannot be read, and the WETH read after it shows it done.
    weth(after[0], after[1]);
    wagmiMock.setWriteStatus(unreadReceipt(`0x${'8'.repeat(64)}`));
    await waitFor(() => expect((within(card).getByRole('button', { name: next }) as HTMLButtonElement).disabled).toBe(false), TICK);
    expect(toast.warning).not.toHaveBeenCalled();
  });

  it('a warning already up comes down once the chain shows the step done', async () => {
    const sent = `0x${'7'.repeat(64)}` as const;
    vi.mocked(toast.dismiss).mockClear();
    wagmiMock.setWriteStatus(unreadReceipt(sent));
    const card = (await openMyLoans(loanHash(loanFromJson(loanJson)), loanJson, parseEther('5'), 0n)).closest('div.relative') as HTMLElement;
    fireEvent.click(within(card).getByRole('button', { name: 'Approve WETH to repay' }));
    await waitFor(() => {
      const [, shown] = vi.mocked(toast.warning).mock.lastCall as unknown as [string, { description: string }];
      expect(shown.description).toMatch(/a second approval only costs gas/);
    });
    expect(toast.dismiss).not.toHaveBeenCalled();
    weth(parseEther('5'), parseEther('5'));
    await waitFor(() => expect(toast.dismiss).toHaveBeenCalledWith(`unconfirmed-${sent}`), TICK);
  });

  // A loan lists under its borrower and under its lender, so its card stays through a switch
  // between the two once both wallets' loans have been read. A step is kept and judged by the
  // wallet that sent it, as on the offer form (#1448): only its WETH proves it, only its wait
  // holds a button, its WETH is read again when it is back, and a notice names it to the other.
  /** My Loans read as `first`, then as `then`, who is on screen: the card `then` presses on. */
  async function twoWallets(first: string, then: string, loan: LoanJson = loanJson, held = parseEther('5'), approved = parseEther('5')) {
    book.loans = [{ loanId: '3', loan, status: 'open', emitTx: `0x${'1'.repeat(64)}`, closeTx: null }];
    weth(held, approved);
    wagmiMock.setReadResult({ functionName: 'getLoanHash', address: LOAN, result: loanHash(loanFromJson(loan)) });
    wagmiMock.setAccount({ address: first as `0x${string}` });
    const view = renderWithProviders(<NFTLendingSection />);
    fireEvent.click(screen.getByRole('tab', { name: 'My Loans' }));
    await screen.findByText('Loan #3');
    const switchTo = (address: string) => {
      wagmiMock.setAccount({ address: address as `0x${string}` });
      view.rerender(<NFTLendingSection />);
    };
    switchTo(then);
    const side = sameAddr(then, loan.borrower) ? 'Borrower' : 'Lender';
    await screen.findByText(side);
    const card = () => screen.getByText('Loan #3').closest('div.relative') as HTMLElement;
    return { card, switchTo };
  }
  const sameAddr = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
  const askedFor = (action: string, key: string, wallet: string) =>
    fetchMock.mock.calls.some(([url, init]) => init?.method !== 'POST' && String(url).includes(action) && new URLSearchParams(String(url).split('?')[1]).get(key)?.toLowerCase() === wallet.toLowerCase());
  const loansAskedFor = (wallet: string) => askedFor('action=loans', 'wallet', wallet);
  const offersAskedFor = (wallet: string) => askedFor('lender=', 'lender', wallet);
  const warned = () => vi.mocked(toast.warning).mock.calls.map(([, shown]) => (shown as { description: string }).description);
  const BORROWER = '0x1111...1111'; // WALLET, as a notice names it
  const STEPS = [
    ['wrap', 0n, parseEther('5'), /^Wrap .* ETH to WETH$/],
    ['approval', parseEther('5'), 0n, /^Approve WETH to repay$/],
  ] as const;

  it.each([
    [...STEPS[0], /wrapping again turns more of your ETH into WETH/],
    [...STEPS[1], /a second approval only costs gas/],
  ] as const)('an unread %s is not proved by the WETH of the lender switched to', async (_, held, approved, button, cost) => {
    const sent = `0x${'3'.repeat(64)}` as const;
    const { card, switchTo } = await twoWallets(LENDER, WALLET, loanJson, held, approved);
    fireEvent.click(within(card()).getByRole('button', { name: button }));
    // The lender's own WETH covers the repayment. TanStack runs refetch() on a disabled query,
    // and a disabled read shows what its key holds, so the card's read after an unread step
    // reads whichever wallet is on screen, borrower or not. The double answers it.
    wethOf(LENDER, parseEther('5'), parseEther('5'));
    wagmiMock.setAnswerDisabledReads(true);
    switchTo(LENDER);
    vi.mocked(toast.warning).mockClear();
    vi.mocked(toast.dismiss).mockClear();
    wagmiMock.setWriteStatus(unreadReceipt(sent));
    await waitFor(() => expect(warned().some((d) => cost.test(d))).toBe(true), TICK);
    expect(toast.dismiss).not.toHaveBeenCalledWith(`unconfirmed-${sent}`);
  });

  it.each(STEPS)("a borrower's unread %s says whose it was to the lender switched to", async (_, held, approved, button) => {
    const sent = `0x${'9'.repeat(64)}` as const;
    const { card, switchTo } = await twoWallets(LENDER, WALLET, loanJson, held, approved);
    fireEvent.click(within(card()).getByRole('button', { name: button }));
    switchTo(LENDER);
    vi.mocked(toast.warning).mockClear();
    wagmiMock.setWriteStatus(unreadReceipt(sent));
    await waitFor(() => expect(warned()).toEqual([expect.stringContaining(`was sent from wallet ${BORROWER}, but`)]), TICK);
  });

  it("a borrower's unread wrap on the borrower's own screen names no wallet", async () => {
    const sent = `0x${'8'.repeat(64)}` as const;
    const { card } = await twoWallets(WALLET, WALLET, loanJson, 0n, parseEther('5'));
    fireEvent.click(within(card()).getByRole('button', { name: STEPS[0][3] }));
    vi.mocked(toast.warning).mockClear();
    wagmiMock.setWriteStatus(unreadReceipt(sent));
    await waitFor(() => expect(warned()).toEqual([expect.stringMatching(/ was sent, but .*wrapping again/)]), TICK);
  });

  it.each([
    [...STEPS[0], 'balanceOf', 'Repay Loan'],
    [...STEPS[1], 'allowance', 'Repay Loan'],
  ] as const)('the %s that went through while the lender was on screen is not offered again to the borrower', async (_, held, approved, button, fn, next) => {
    const { card, switchTo } = await twoWallets(LENDER, WALLET, loanJson, held, approved);
    fireEvent.click(within(card()).getByRole('button', { name: button }));
    switchTo(LENDER);
    heldUntilRead(WALLET, fn, fn === 'balanceOf' ? held : approved, parseEther('5'));
    vi.mocked(toast.success).mockClear();
    wagmiMock.setWriteStatus({ hash: `0x${'2'.repeat(64)}`, isSuccess: true });
    await waitFor(() => expect(toast.success).toHaveBeenCalled(), TICK);
    // The card lets the answered wait go (tx.reset).
    wagmiMock.setWriteStatus({ hash: undefined, isSuccess: false });
    switchTo(WALLET);
    await waitFor(() => expect(within(card()).getByRole('button', { name: next })).toBeTruthy(), TICK);
    expect(within(card()).queryByRole('button', { name: button })).toBeNull();
  });

  // The card sends one transaction at a time: the lender's claim at the deadline would replace
  // the borrower's step still out, and every check on it. It waits, and says for whom.
  it("a borrower's step still confirming holds the lender's claim at the deadline, and says for whom", async () => {
    const start = Math.floor(Date.now() / 1000) - 30 * 86400 + 6; // due in 6 s
    const soon: LoanJson = { ...loanJson, startTime: String(start), tranche: [{ ...loanJson.tranche[0]!, startTime: String(start) }] };
    const { card, switchTo } = await twoWallets(LENDER, WALLET, soon, 0n, parseEther('5'));
    fireEvent.click(within(card()).getByRole('button', { name: /^Wrap .* ETH to WETH$/ }));
    wagmiMock.setWriteStatus({ hash: `0x${'1'.repeat(64)}`, isConfirming: true });
    await waitFor(() => expect(within(card()).getByRole('button', { name: 'Confirming...' })).toBeTruthy(), TICK);
    switchTo(LENDER);
    const held = await waitFor(() => within(card()).getByRole('button', { name: `Waiting for the wrap from ${BORROWER}` }) as HTMLButtonElement, { timeout: 9_000 });
    expect(held.disabled).toBe(true);
    fireEvent.click(held);
    expect(writes()).toHaveLength(1);
    // Answered, the claim is the lender's own again.
    wagmiMock.setWriteStatus({ hash: undefined, isConfirming: false });
    await waitFor(() => expect((within(card()).getByRole('button', { name: 'Claim the NFT' }) as HTMLButtonElement).disabled).toBe(false), TICK);
  }, 15_000);

  // My Loans lists the loans of the wallet on screen, so a switch to a wallet the loan does not
  // list took the card off the screen, and its wait and its notices with it. While its step is
  // out it stays, says whose step it waits on, and offers nothing to press.
  const STRANGER = '0x6666666666666666666666666666666666666666';
  it.each([
    [...STEPS[0], 'wrap', `ETH wrapped to WETH in wallet ${BORROWER}.`],
    [...STEPS[1], 'approval', `WETH approved in wallet ${BORROWER}.`],
  ] as const)("a borrower's %s still out keeps its card through a switch to a wallet the loan does not list", async (_, held, approved, button, word, named) => {
    book.listedFor = [WALLET, LENDER];
    const { card, switchTo } = await twoWallets(WALLET, WALLET, loanJson, held, approved);
    fireEvent.click(within(card()).getByRole('button', { name: button }));
    wagmiMock.setWriteStatus({ hash: `0x${'2'.repeat(64)}`, isConfirming: true });
    await waitFor(() => expect(within(card()).getByRole('button', { name: 'Confirming...' })).toBeTruthy(), TICK);
    switchTo(STRANGER);
    expect(await screen.findByText(`The ${word} from wallet ${BORROWER} is still on its way. This card stays until it is answered.`)).toBeTruthy();
    expect(within(card()).queryAllByRole('button')).toEqual([]);
    // The stranger's loans are read: "No loans yet." over a card read oddly, so it waits for the card.
    await waitFor(() => expect(loansAskedFor(STRANGER)).toBe(true));
    await new Promise((r) => setTimeout(r, 100));
    expect(screen.queryByText('No loans yet.')).toBeNull();
    vi.mocked(toast.success).mockClear();
    wagmiMock.setWriteStatus({ isConfirming: false, isSuccess: true });
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith(named), TICK);
    // Answered, it leaves with the list it is not on.
    await waitFor(() => expect(screen.queryByText('Loan #3')).toBeNull(), TICK);
    expect(screen.getByText('No loans yet.')).toBeTruthy();
  });

  // The card that comes back is new, and the book and the chain still read the loan open until
  // they are read again: it offered the step that closed it a second time, which only reverts.
  it.each([
    ['repayment', WALLET, 'Repay Loan', `Loan repaid. The NFT is back in wallet ${BORROWER}.`, false],
    ['claim', LENDER, 'Claim the NFT', 'NFT claimed. It is in wallet 0x4444...4444 now.', true],
  ] as const)('a %s that confirmed while a wallet the loan does not list was on screen is not offered again back on its sender', async (_, who, button, said, late) => {
    const start = String(NOW - 31 * 86400);
    const loan: LoanJson = late ? { ...loanJson, startTime: start, tranche: [{ ...loanJson.tranche[0]!, startTime: start }] } : loanJson;
    book.listedFor = [WALLET, LENDER];
    const { card, switchTo } = await twoWallets(who, who, loan);
    fireEvent.click(within(card()).getByRole('button', { name: button }));
    wagmiMock.setWriteStatus({ hash: `0x${'2'.repeat(64)}`, isConfirming: true });
    await waitFor(() => expect(within(card()).getByRole('button', { name: 'Confirming...' })).toBeTruthy(), TICK);
    switchTo(STRANGER);
    vi.mocked(toast.success).mockClear();
    wagmiMock.setWriteStatus({ isConfirming: false, isSuccess: true });
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith(said), TICK);
    await waitFor(() => expect(screen.queryByText('Loan #3')).toBeNull(), TICK);
    // The card let the answered wait go (tx.reset); the book still lists the loan open.
    wagmiMock.setWriteStatus({ hash: undefined, isSuccess: false });
    switchTo(who);
    await screen.findByText('Loan #3');
    await new Promise((r) => setTimeout(r, 100));
    expect(within(card()).queryByRole('button', { name: button })).toBeNull();
  });

  /** The borrower repays loan #3 on its own screen; the book and the chain still read it open. */
  async function repaidOnScreen(card: () => HTMLElement) {
    fireEvent.click(within(card()).getByRole('button', { name: 'Repay Loan' }));
    wagmiMock.setWriteStatus({ hash: `0x${'2'.repeat(64)}`, isConfirming: true });
    await waitFor(() => expect(within(card()).getByRole('button', { name: 'Confirming...' })).toBeTruthy(), TICK);
    wagmiMock.setWriteStatus({ isConfirming: false, isSuccess: true });
    await waitFor(() => expect(within(card()).getByText('Repaid')).toBeTruthy(), TICK);
    // The card let the answered wait go (tx.reset).
    wagmiMock.setWriteStatus({ hash: undefined, isSuccess: false });
  }

  // My Loans is drawn only while its tab is open: what it kept of a closing step went with it, and
  // the book and the chain still read the loan open until they are read again.
  it('a repayment that confirmed is still said when the visitor comes back to My Loans from another tab', async () => {
    const { card } = await twoWallets(WALLET, WALLET);
    await repaidOnScreen(card);
    fireEvent.click(screen.getByRole('tab', { name: 'Borrow' }));
    fireEvent.click(screen.getByRole('tab', { name: 'My Loans' }));
    await screen.findByText('Loan #3');
    await new Promise((r) => setTimeout(r, 100));
    expect(within(card()).queryByRole('button', { name: 'Repay Loan' })).toBeNull();
    expect(within(card()).getByText('Repaid')).toBeTruthy();
  });

  // A receipt is the chain's word when it was read, and a reorg can take its transaction back: a
  // chain read a minute later that still shows the loan open outweighs it.
  it('a repayment that confirmed gives way to a chain read a minute later that still shows the loan open', async () => {
    const { card, switchTo } = await twoWallets(WALLET, WALLET);
    await repaidOnScreen(card);
    const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 61_000);
    try {
      switchTo(WALLET);
      await waitFor(() => expect((within(card()).getByRole('button', { name: 'Repay Loan' }) as HTMLButtonElement).disabled).toBe(false), TICK);
    } finally {
      clock.mockRestore();
    }
  }, 15_000);

  // Kept while its wallet's prompt is open, it said the step was on its way before it was sent.
  it("a borrower's wrap still waiting for its wallet's confirmation says so on the card kept for a wallet the loan does not list", async () => {
    book.listedFor = [WALLET, LENDER];
    const { card, switchTo } = await twoWallets(WALLET, WALLET, loanJson, 0n, parseEther('5'));
    fireEvent.click(within(card()).getByRole('button', { name: STEPS[0][3] }));
    wagmiMock.setWriteStatus({ isPending: true });
    await waitFor(() => expect(within(card()).getByRole('button', { name: 'Confirm in Wallet...' })).toBeTruthy(), TICK);
    switchTo(STRANGER);
    expect(await screen.findByText(`Wallet ${BORROWER} has not confirmed the wrap yet. This card stays until it is answered.`)).toBeTruthy();
    expect(screen.queryByText(/is still on its way/)).toBeNull();
  });

  // A card that left is new when it comes back. If the wallet back on screen sent a step from
  // it, its WETH is read again first: the page kept that wallet's WETH from before the step.
  it.each([
    [...STEPS[0], 'balanceOf'],
    [...STEPS[1], 'allowance'],
  ] as const)('back on the borrower, a card that left reads the WETH again before it offers a step: the %s is not offered twice', async (_, held, approved, button, fn) => {
    book.listedFor = [WALLET, LENDER];
    const { card, switchTo } = await twoWallets(WALLET, WALLET, loanJson, held, approved);
    fireEvent.click(within(card()).getByRole('button', { name: button }));
    switchTo(STRANGER);
    await screen.findByText('No loans yet.');
    expect(screen.queryByText('Loan #3')).toBeNull();
    // The step lands while the card is away.
    heldUntilRead(WALLET, fn, fn === 'balanceOf' ? held : approved, parseEther('5'));
    const release = wagmiMock.holdRefetches(fn);
    switchTo(WALLET);
    const reading = await waitFor(() => within(card()).getByRole('button', { name: 'Reading your WETH...' }) as HTMLButtonElement);
    expect(reading.disabled).toBe(true);
    release();
    await waitFor(() => expect((within(card()).getByRole('button', { name: 'Repay Loan' }) as HTMLButtonElement).disabled).toBe(false), TICK);
    expect(within(card()).queryByRole('button', { name: button })).toBeNull();
  });

  // A read that fails is not the WETH: the card offered the wrap again from the WETH it kept.
  it('back on the borrower, a WETH read that fails offers to read it again, never the wrap', async () => {
    book.listedFor = [WALLET, LENDER];
    const { card, switchTo } = await twoWallets(WALLET, WALLET, loanJson, 0n, parseEther('5'));
    fireEvent.click(within(card()).getByRole('button', { name: /^Wrap .* ETH to WETH$/ }));
    switchTo(STRANGER);
    await screen.findByText('No loans yet.');
    const landed = oldUntilBack(WALLET, 'balanceOf', 0n, parseEther('5'));
    wagmiMock.failRefetches(true);
    switchTo(WALLET);
    const again = await waitFor(() => within(card()).getByRole('button', { name: 'Read your WETH again' }), TICK);
    expect(within(card()).queryByRole('button', { name: /^Wrap / })).toBeNull();
    wagmiMock.failRefetches(false);
    landed();
    fireEvent.click(again);
    await waitFor(() => expect((within(card()).getByRole('button', { name: 'Repay Loan' }) as HTMLButtonElement).disabled).toBe(false), TICK);
    expect(writes()).toHaveLength(1);
  });

  // A card that came back new asks the list on every switch whether the wallet now on screen
  // sent a step from it: the sender, a stranger, the lender, then the sender again.
  it('a card new for the lender reads the WETH again when the borrower who sent a wrap from it is back', async () => {
    book.listedFor = [WALLET, LENDER];
    const { card, switchTo } = await twoWallets(WALLET, WALLET, loanJson, 0n, parseEther('5'));
    fireEvent.click(within(card()).getByRole('button', { name: /^Wrap .* ETH to WETH$/ }));
    switchTo(STRANGER);
    await screen.findByText('No loans yet.');
    // The wrap lands while the card is away; it comes back new, for the lender.
    heldUntilRead(WALLET, 'balanceOf', 0n, parseEther('5'));
    switchTo(LENDER);
    await screen.findByText('Lender');
    const release = wagmiMock.holdRefetches('balanceOf');
    switchTo(WALLET);
    const reading = await waitFor(() => within(card()).getByRole('button', { name: 'Reading your WETH...' }) as HTMLButtonElement);
    expect(reading.disabled).toBe(true);
    release();
    await waitFor(() => expect((within(card()).getByRole('button', { name: 'Repay Loan' }) as HTMLButtonElement).disabled).toBe(false), TICK);
    expect(within(card()).queryByRole('button', { name: /^Wrap / })).toBeNull();
  });

  // A wait that ended is over: a tab back in front waits for the same receipt again, and held the
  // lender's claim again, after a dropped step until a reload. While held, it says how to stop.
  it("once a borrower's step has ended unread, a tab back in front does not hold the lender's claim again", async () => {
    const hash = `0x${'1'.repeat(64)}` as const;
    const start = Math.floor(Date.now() / 1000) - 30 * 86400 + 6; // due in 6 s
    const soon: LoanJson = { ...loanJson, startTime: String(start), tranche: [{ ...loanJson.tranche[0]!, startTime: String(start) }] };
    const { card, switchTo } = await twoWallets(LENDER, WALLET, soon, 0n, parseEther('5'));
    fireEvent.click(within(card()).getByRole('button', { name: /^Wrap .* ETH to WETH$/ }));
    wagmiMock.setWriteStatus({ hash, isConfirming: true });
    switchTo(LENDER);
    await waitFor(() => within(card()).getByRole('button', { name: `Waiting for the wrap from ${BORROWER}` }), { timeout: 9_000 });
    expect(within(card()).getByText(RELOAD_LINE)).toBeTruthy();
    wagmiMock.setWriteStatus({ isConfirming: false, receiptError: new TransactionReceiptNotFoundError({ hash }) });
    switchTo(LENDER);
    await waitFor(() => expect((within(card()).getByRole('button', { name: 'Claim the NFT' }) as HTMLButtonElement).disabled).toBe(false), TICK);
    expect(within(card()).queryByText(RELOAD_LINE)).toBeNull();
    wagmiMock.setWriteStatus({ isConfirming: true, receiptError: undefined });
    switchTo(LENDER);
    expect((within(card()).getByRole('button', { name: 'Claim the NFT' }) as HTMLButtonElement).disabled).toBe(false);
  }, 15_000);

  // The loans read and then the book stopped answering: the cards drawn are the last read, and
  // the line over them says so instead of "Couldn't load".
  it('a book that stops answering after the loans were read says the cards are as last read', async () => {
    book.loans = [{ loanId: '3', loan: loanJson, status: 'open', emitTx: `0x${'1'.repeat(64)}`, closeTx: null }];
    weth(parseEther('5'), parseEther('5'));
    wagmiMock.setReadResult({ functionName: 'getLoanHash', address: LOAN, result: loanHash(loanFromJson(loanJson)) });
    renderWithProviders(<NFTLendingSection />);
    fireEvent.click(screen.getByRole('tab', { name: 'My Loans' }));
    await screen.findByText('Loan #3');
    book.loansFail = true;
    fireEvent.change(screen.getByLabelText('Loan transaction hash'), { target: { value: `0x${'9'.repeat(64)}` } });
    fireEvent.click(screen.getByRole('button', { name: 'Find' }));
    expect(await screen.findByText("Couldn't refresh your loans.")).toBeTruthy();
    expect(screen.getByText('These are as last read.')).toBeTruthy();
    expect(screen.getByText('Loan #3')).toBeTruthy();
    expect(screen.queryByText("Couldn't load your loans.")).toBeNull();
  });

  // My offers lists the wallet on screen's own offers, so a switch took a cancel's row away with
  // its wait. While its cancel is out the row stays, says whose it is and offers nothing; then
  // what happened to it names that wallet.
  it.each([
    ['confirms', () => wagmiMock.setWriteStatus({ isConfirming: false, isSuccess: true }), () => expect(toast.success).toHaveBeenCalledWith(`The offer from wallet ${BORROWER} is cancelled on-chain. Nobody can take it now.`)],
    ['is left unread', () => wagmiMock.setWriteStatus({ isConfirming: false, receiptError: new TransactionReceiptNotFoundError({ hash: `0x${'5'.repeat(64)}` }) }), () => expect(warned().at(-1)).toContain(`was sent from wallet ${BORROWER}, but`)],
  ] as const)('a cancel that %s while another wallet is on screen keeps its row until then, and names the wallet', async (_, answer, said) => {
    book.byLender = true;
    book.offers = [{ offer: bookOffer({ offerId: '5', lender: WALLET }), signature: SIG, createdAt: '' }];
    const view = renderWithProviders(<NFTLendingSection />);
    fireEvent.click(screen.getByRole('tab', { name: 'My Loans' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Cancel' }));
    expect(writes()[0]).toMatchObject({ functionName: 'cancelOffer', args: [5n] });
    expect(writes()[0]).toMatchObject({ account: WALLET });
    wagmiMock.setWriteStatus({ hash: `0x${'5'.repeat(64)}`, isConfirming: true });
    view.rerender(<NFTLendingSection />);
    await screen.findByRole('button', { name: 'Cancelling...' });
    wagmiMock.setAccount({ address: OTHER });
    view.rerender(<NFTLendingSection />);
    expect(await screen.findByText(`The cancel from wallet ${BORROWER} is still on its way. This row stays until it is answered.`)).toBeTruthy();
    expect(screen.queryByRole('button', { name: /^Cancel/ })).toBeNull();
    // The other wallet's offers are read: "None." over a row read oddly, so it waits for the row.
    await waitFor(() => expect(offersAskedFor(OTHER)).toBe(true));
    await new Promise((r) => setTimeout(r, 100));
    expect(screen.queryByText('None. Make one in the Lend tab.')).toBeNull();
    vi.mocked(toast.success).mockClear();
    vi.mocked(toast.warning).mockClear();
    answer();
    view.rerender(<NFTLendingSection />);
    await waitFor(said, TICK);
    await waitFor(() => expect(screen.queryByText(/is still on its way/)).toBeNull(), TICK);
    expect(screen.getByText('None. Make one in the Lend tab.')).toBeTruthy();
  });

  /** The lender's one offer, its Cancel pressed: `again` renders the page with the doubles as set. */
  async function cancelPressed() {
    book.byLender = true;
    book.offers = [{ offer: bookOffer({ offerId: '5', lender: WALLET }), signature: SIG, createdAt: '' }];
    const view = renderWithProviders(<NFTLendingSection />);
    fireEvent.click(screen.getByRole('tab', { name: 'My Loans' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Cancel' }));
    return { again: () => view.rerender(<NFTLendingSection />) };
  }
  const CANCEL_HASH = `0x${'5'.repeat(64)}` as const;
  /** The cancel is sent, its wait ends unread, and the tab comes back to the front. */
  async function cancelEndedThenWoken() {
    const { again } = await cancelPressed();
    wagmiMock.setWriteStatus({ hash: CANCEL_HASH, isConfirming: true });
    again();
    await screen.findByRole('button', { name: 'Cancelling...' });
    wagmiMock.setWriteStatus({ isConfirming: false, receiptError: new TransactionReceiptNotFoundError({ hash: CANCEL_HASH }) });
    again();
    await waitFor(() => expect((screen.getByRole('button', { name: 'Cancel' }) as HTMLButtonElement).disabled).toBe(false));
    wagmiMock.setWriteStatus({ isConfirming: true, receiptError: undefined });
    again();
    return { again };
  }

  // A wait that ended is over, for its own wallet too: its button waited again after a dropped step.
  it('once the wait for its own cancel has ended, a tab back in front does not hold the lender', async () => {
    await cancelEndedThenWoken();
    expect((screen.getByRole('button', { name: 'Cancel' }) as HTMLButtonElement).disabled).toBe(false);
    expect(screen.queryByRole('button', { name: 'Cancelling...' })).toBeNull();
  });

  it('a cancel whose wait ended is not kept for another wallet when the tab waits for its receipt again', async () => {
    const { again } = await cancelEndedThenWoken();
    wagmiMock.setAccount({ address: OTHER });
    again();
    expect(await screen.findByText('None. Make one in the Lend tab.')).toBeTruthy();
    expect(screen.queryByText(/The cancel from wallet/)).toBeNull();
  });

  it("a cancel still waiting for the lender's confirmation says so on the row kept for another wallet", async () => {
    const { again } = await cancelPressed();
    wagmiMock.setWriteStatus({ isPending: true });
    again();
    await screen.findByRole('button', { name: 'Confirm...' });
    wagmiMock.setAccount({ address: OTHER });
    again();
    expect(await screen.findByText(`Wallet ${BORROWER} has not confirmed the cancel yet. This row stays until it is answered.`)).toBeTruthy();
    expect(screen.queryByText(/is still on its way/)).toBeNull();
  });

  // Every step is sent on Ethereum. A wait that followed the wallet's network asked Base about it,
  // and said nothing when it confirmed.
  it('a cancel that confirms on Ethereum while the wallet is on Base is said', async () => {
    wagmiMock.onlyReceiptsOn(1);
    const { again } = await cancelPressed();
    wagmiMock.setChainId(8453);
    vi.mocked(toast.success).mockClear();
    wagmiMock.setWriteStatus({ hash: CANCEL_HASH, isSuccess: true });
    again();
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith('Offer cancelled on-chain. Nobody can take it now.'), TICK);
  });

  it("a borrower's step that confirms on Ethereum while the wallet is on Base is said", async () => {
    wagmiMock.onlyReceiptsOn(1);
    const { card } = await twoWallets(WALLET, WALLET, loanJson, 0n, parseEther('5'));
    fireEvent.click(within(card()).getByRole('button', { name: STEPS[0][3] }));
    wagmiMock.setChainId(8453);
    vi.mocked(toast.success).mockClear();
    wagmiMock.setWriteStatus({ hash: `0x${'2'.repeat(64)}`, isSuccess: true });
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith('ETH wrapped to WETH.'), TICK);
  });

  // The same for a card's own wallet: its button waited again after a dropped step.
  it("once the wait for the borrower's own step has ended, a tab back in front does not hold the borrower", async () => {
    const hash = `0x${'1'.repeat(64)}` as const;
    const { card } = await twoWallets(WALLET, WALLET, loanJson, 0n, parseEther('5'));
    fireEvent.click(within(card()).getByRole('button', { name: STEPS[0][3] }));
    wagmiMock.setWriteStatus({ hash, isConfirming: true });
    await waitFor(() => expect(within(card()).getByRole('button', { name: 'Confirming...' })).toBeTruthy(), TICK);
    wagmiMock.setWriteStatus({ isConfirming: false, receiptError: new TransactionReceiptNotFoundError({ hash }) });
    await waitFor(() => expect((within(card()).getByRole('button', { name: STEPS[0][3] }) as HTMLButtonElement).disabled).toBe(false), TICK);
    wagmiMock.setWriteStatus({ isConfirming: true, receiptError: undefined });
    // The card renders again by itself each second.
    await new Promise((r) => setTimeout(r, 1_200));
    expect((within(card()).getByRole('button', { name: STEPS[0][3] }) as HTMLButtonElement).disabled).toBe(false);
    expect(within(card()).queryByRole('button', { name: 'Confirming...' })).toBeNull();
  }, 10_000);

  // A confirmed repayment or claim closed the loan, yet the card offered the same step again until
  // the book was read back: a second one only reverts. It reads closed at once.
  it.each([
    ['repayment', WALLET, WALLET, false, 'Repay Loan', 'Repaid'],
    ['claim', WALLET, LENDER, true, 'Claim the NFT', 'Claimed'],
  ] as const)('a %s that confirms closes the card at once, before the book answers', async (_, first, then, overdue, button, tag) => {
    const late = String(NOW - 31 * 86400);
    const loan: LoanJson = overdue ? { ...loanJson, startTime: late, tranche: [{ ...loanJson.tranche[0]!, startTime: late }] } : loanJson;
    const { card } = await twoWallets(first, then, loan);
    onPost = () => new Promise(() => {});
    fireEvent.click(within(card()).getByRole('button', { name: button }));
    vi.mocked(toast.success).mockClear();
    wagmiMock.setWriteStatus({ hash: `0x${'2'.repeat(64)}`, isSuccess: true });
    await waitFor(() => expect(toast.success).toHaveBeenCalled(), TICK);
    await waitFor(() => expect(within(card()).getByText(tag)).toBeTruthy(), TICK);
    expect(within(card()).queryByRole('button', { name: button })).toBeNull();
  });

  // The book reads the hash it is given, and a sped-up step's sent one is not on chain.
  it.each([
    ['repayment', WALLET, false, 'Repay Loan'],
    ['claim', LENDER, true, 'Claim the NFT'],
  ] as const)('a %s sped up in the wallet is recorded under the transaction that mined', async (_, then, overdue, button) => {
    const late = String(NOW - 31 * 86400);
    const loan: LoanJson = overdue ? { ...loanJson, startTime: late, tranche: [{ ...loanJson.tranche[0]!, startTime: late }] } : loanJson;
    const { card } = await twoWallets(WALLET, then, loan);
    fireEvent.click(within(card()).getByRole('button', { name: button }));
    const sent = `0x${'2'.repeat(64)}` as const;
    const mined = `0x${'9c'.repeat(32)}` as const;
    noteReplacement({ reason: 'repriced', replacedTransaction: { hash: sent } });
    wagmiMock.setWriteStatus({ hash: sent, isSuccess: true, receiptHash: mined });
    await waitFor(() => expect(posts().filter((p) => p.action === 'loan-record').map((p) => p.txHash)).toEqual([mined]), TICK);
  });

  it.each([
    [...STEPS[0], `ETH wrapped to WETH in wallet ${BORROWER}.`, 'ETH wrapped to WETH.'],
    [...STEPS[1], `WETH approved in wallet ${BORROWER}.`, 'WETH approved. Now repay.'],
    ['repayment', parseEther('5'), parseEther('5'), /^Repay Loan$/, `Loan repaid. The NFT is back in wallet ${BORROWER}.`, 'Loan repaid. Your NFT is back in your wallet.'],
  ] as const)("a borrower's %s that confirms while the lender is on screen says whose it was", async (_, held, approved, button, named, plain) => {
    const { card, switchTo } = await twoWallets(LENDER, WALLET, loanJson, held, approved);
    fireEvent.click(within(card()).getByRole('button', { name: button }));
    switchTo(LENDER);
    vi.mocked(toast.success).mockClear();
    wagmiMock.setWriteStatus({ hash: `0x${'2'.repeat(64)}`, isSuccess: true });
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith(named), TICK);
    expect(toast.success).not.toHaveBeenCalledWith(plain);
  });

  it("a lender's claim that confirms while the borrower is on screen says whose it was", async () => {
    const late = String(NOW - 31 * 86400);
    const overdue: LoanJson = { ...loanJson, startTime: late, tranche: [{ ...loanJson.tranche[0]!, startTime: late }] };
    const { card, switchTo } = await twoWallets(WALLET, LENDER, overdue);
    fireEvent.click(within(card()).getByRole('button', { name: 'Claim the NFT' }));
    switchTo(WALLET);
    vi.mocked(toast.success).mockClear();
    wagmiMock.setWriteStatus({ hash: `0x${'2'.repeat(64)}`, isSuccess: true });
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith('NFT claimed. It is in wallet 0x4444...4444 now.'), TICK);
    expect(toast.success).not.toHaveBeenCalledWith('The NFT is yours: it is in your wallet now.');
  });

  it("a borrower's step that reverts while the lender is on screen says whose it was", async () => {
    const { card, switchTo } = await twoWallets(LENDER, WALLET, loanJson, 0n, parseEther('5'));
    fireEvent.click(within(card()).getByRole('button', { name: /^Wrap .* ETH to WETH$/ }));
    switchTo(LENDER);
    vi.mocked(toast.error).mockClear();
    wagmiMock.setWriteStatus({
      hash: `0x${'2'.repeat(64)}`,
      receiptError: new CallExecutionError(new ExecutionRevertedError({ message: 'execution reverted' }), {}),
    });
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith(`The transaction from wallet ${BORROWER} reverted on-chain. The loan is unchanged.`), TICK);
    expect(toast.error).not.toHaveBeenCalledWith('The transaction reverted on-chain. The loan is unchanged.');
  });

  // A repayment or a claim is proven by how the book says the loan closed, never by "closed"
  // alone: a loan another lender took over reads closed too, and a repayment sent at it reverted.
  const settledCost = () => {
    const [, shown] = vi.mocked(toast.warning).mock.lastCall as unknown as [string, { description: string }];
    expect(shown.description).toMatch(/sending it again reverts if the loan is already settled/);
  };

  // The book reads a transaction from the venue's own nodes, so it is asked about a closing
  // step this browser could not read. Its answer is the proof, and the end of the step: the
  // card does not wait for the list, which is read again behind the answer.
  const recorded = () => posts().filter((p) => p.action === 'loan-record');
  const bookReads = (sent: string, status: 'repaid' | 'liquidated' | 'open', loanId = '3') => (body: Record<string, unknown>) =>
    body.action === 'loan-record' && body.txHash === sent ? new Response(JSON.stringify({ loans: [{ loanId, status }] })) : undefined;
  const bookCannotRead = (body: Record<string, unknown>) =>
    body.action === 'loan-record' ? new Response(JSON.stringify({ error: 'That transaction is not on chain yet' }), { status: 404 }) : undefined;

  it('an unread repayment the book can read ends as a confirmed one does: it is said, and nothing warns', async () => {
    const sent = `0x${'9'.repeat(64)}` as const;
    const card = (await openMyLoans(loanHash(loanFromJson(loanJson)))).closest('div.relative') as HTMLElement;
    fireEvent.click(within(card).getByRole('button', { name: 'Repay Loan' }));
    vi.mocked(toast.warning).mockClear();
    vi.mocked(toast.success).mockClear();
    onPost = bookReads(sent, 'repaid');
    wagmiMock.setWriteStatus(unreadReceipt(sent));
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith('Loan repaid. Your NFT is back in your wallet.'), TICK);
    expect(within(card).getByText('Repaid')).toBeTruthy();
    expect(within(card).queryByRole('button', { name: /Repay|Approve|Wrap/ })).toBeNull();
    expect(toast.warning).not.toHaveBeenCalled();
    // Said once and asked once, however often the card renders after.
    await new Promise((resolve) => setTimeout(resolve, 1_200));
    expect(toast.success).toHaveBeenCalledTimes(1);
    expect(recorded()).toEqual([{ action: 'loan-record', txHash: sent }]);
    expect(toast.warning).not.toHaveBeenCalled();
  });

  it.each([
    ['says it did nothing to this loan', 'repaid', '4'],
    ['says it opened this loan', 'open', '3'],
    ['names another way it closed', 'liquidated', '3'],
  ] as const)('an unread repayment whose transaction the book %s still warns', async (_, status, loanId) => {
    const sent = `0x${'d'.repeat(64)}` as const;
    const card = (await openMyLoans(loanHash(loanFromJson(loanJson)))).closest('div.relative') as HTMLElement;
    fireEvent.click(within(card).getByRole('button', { name: 'Repay Loan' }));
    vi.mocked(toast.warning).mockClear();
    vi.mocked(toast.success).mockClear();
    onPost = bookReads(sent, status, loanId);
    wagmiMock.setWriteStatus(unreadReceipt(sent));
    await waitFor(settledCost, TICK);
    expect(toast.success).not.toHaveBeenCalled();
  });

  it('an unread claim the book can read ends as a confirmed one does too', async () => {
    const sent = `0x${'a'.repeat(64)}` as const;
    const lent: LoanJson = {
      ...loanJson,
      borrower: '0x7777777777777777777777777777777777777777',
      startTime: String(NOW - 40 * 86400),
      tranche: [{ ...loanJson.tranche[0]!, lender: WALLET, startTime: String(NOW - 40 * 86400) }],
    };
    const card = (await openMyLoans(loanHash(loanFromJson(lent)), lent)).closest('div.relative') as HTMLElement;
    fireEvent.click(within(card).getByRole('button', { name: 'Claim the NFT' }));
    vi.mocked(toast.warning).mockClear();
    vi.mocked(toast.success).mockClear();
    onPost = bookReads(sent, 'liquidated');
    const listReads = () => fetchMock.mock.calls.filter(([url, init]) => init?.method !== 'POST' && String(url).includes('action=loans')).length;
    const offerReads = () => fetchMock.mock.calls.filter(([url, init]) => init?.method !== 'POST' && String(url).includes('action=loan-offers')).length;
    const before = [listReads(), offerReads()];
    wagmiMock.setWriteStatus(unreadReceipt(sent));
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith('The NFT is yours: it is in your wallet now.'), TICK);
    expect(within(card).getByText('Claimed')).toBeTruthy();
    expect(toast.warning).not.toHaveBeenCalled();
    // The rest of the page reads the book again: its loans and its offers.
    await waitFor(() => expect([listReads() > before[0]!, offerReads() > before[1]!]).toEqual([true, true]));
  });

  it('an answer that closed nothing leaves the card to the list: it reads Repaid once the list does', async () => {
    const sent = `0x${'e'.repeat(64)}` as const;
    const card = (await openMyLoans(loanHash(loanFromJson(loanJson)))).closest('div.relative') as HTMLElement;
    fireEvent.click(within(card).getByRole('button', { name: 'Repay Loan' }));
    vi.mocked(toast.warning).mockClear();
    onPost = bookReads(sent, 'open');
    wagmiMock.setWriteStatus(unreadReceipt(sent));
    await waitFor(settledCost, TICK);
    // The list learns of the repayment later, and is read again (here through "A loan is missing?").
    book.loans = [{ loanId: '3', loan: loanJson, status: 'repaid', emitTx: `0x${'1'.repeat(64)}`, closeTx: sent }];
    fireEvent.change(screen.getByLabelText('Loan transaction hash'), { target: { value: sent } });
    fireEvent.click(screen.getByRole('button', { name: 'Find', hidden: true }));
    await waitFor(() => expect(within(card).getByText('Repaid')).toBeTruthy());
    expect(toast.dismiss).toHaveBeenCalledWith(`unconfirmed-${sent}`);
  });

  // A repayment that landed spent the allowance: read again, the card would offer the approval
  // of a loan already repaid. So a closing step reads no WETH; the button stays on the step.
  it('an unread repayment the book cannot read either still warns, and reads no WETH again', async () => {
    const sent = `0x${'b'.repeat(64)}` as const;
    const card = (await openMyLoans(loanHash(loanFromJson(loanJson)))).closest('div.relative') as HTMLElement;
    fireEvent.click(within(card).getByRole('button', { name: 'Repay Loan' }));
    vi.mocked(toast.warning).mockClear();
    vi.mocked(toast.success).mockClear();
    onPost = bookCannotRead;
    const before = wagmiMock.refetched().length;
    wagmiMock.setWriteStatus(unreadReceipt(sent));
    await waitFor(settledCost, TICK);
    expect(recorded()).toEqual([{ action: 'loan-record', txHash: sent }]);
    expect(wagmiMock.refetched().slice(before)).toEqual([]);
    expect((within(card).getByRole('button', { name: 'Repay Loan' }) as HTMLButtonElement).disabled).toBe(false);
    expect(toast.success).not.toHaveBeenCalled();
  });

  it('while the book is asked about an unread repayment, the button waits and nothing is said yet', async () => {
    const sent = `0x${'c'.repeat(64)}` as const;
    const card = (await openMyLoans(loanHash(loanFromJson(loanJson)))).closest('div.relative') as HTMLElement;
    fireEvent.click(within(card).getByRole('button', { name: 'Repay Loan' }));
    vi.mocked(toast.warning).mockClear();
    vi.mocked(toast.success).mockClear();
    let answer!: () => void;
    const asked = new Promise<void>((resolve) => { answer = resolve; });
    onPost = async (body) => {
      await asked;
      return bookReads(sent, 'repaid')(body);
    };
    wagmiMock.setWriteStatus(unreadReceipt(sent));
    const waiting = () => expect((within(card).getByRole('button', { name: 'Confirming...' }) as HTMLButtonElement).disabled).toBe(true);
    await waitFor(waiting, TICK);
    await new Promise((resolve) => setTimeout(resolve, 150));
    waiting();
    expect(toast.warning).not.toHaveBeenCalled();
    expect(toast.success).not.toHaveBeenCalled();
    answer();
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith('Loan repaid. Your NFT is back in your wallet.'));
    expect(toast.warning).not.toHaveBeenCalled();
  });

  it('an unread repayment on a loan the book shows repaid draws no warning, and a card that sent nothing says nothing', async () => {
    vi.mocked(toast.warning).mockClear();
    vi.mocked(toast.success).mockClear();
    wagmiMock.setWriteStatus(unreadReceipt(`0x${'6'.repeat(64)}`));
    book.loans = [{ loanId: '3', loan: loanJson, status: 'repaid', emitTx: `0x${'1'.repeat(64)}`, closeTx: `0x${'2'.repeat(64)}` }];
    renderWithProviders(<NFTLendingSection />);
    fireEvent.click(screen.getByRole('tab', { name: 'My Loans' }));
    const card = (await screen.findByText('Loan #3')).closest('div.relative') as HTMLElement;
    expect(within(card).getByText('Repaid')).toBeTruthy();
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(toast.warning).not.toHaveBeenCalled();
    expect(toast.success).not.toHaveBeenCalled();
  });

  it('an unread repayment on a loan that only reads closed still warns: closed is not proof it was repaid', async () => {
    vi.mocked(toast.warning).mockClear();
    wagmiMock.setWriteStatus(unreadReceipt(`0x${'6'.repeat(64)}`));
    const card = (await openMyLoans(`0x${'0'.repeat(64)}`)).closest('div.relative') as HTMLElement;
    expect(within(card).getByText('Closed')).toBeTruthy();
    await waitFor(settledCost);
    expect(toast.dismiss).not.toHaveBeenCalledWith(`unconfirmed-0x${'6'.repeat(64)}`);
  });

  it('an unread claim comes down once the book shows the loan claimed', async () => {
    const sent = `0x${'4'.repeat(64)}` as const;
    const lent: LoanJson = {
      ...loanJson,
      borrower: '0x7777777777777777777777777777777777777777',
      startTime: String(NOW - 40 * 86400),
      tranche: [{ ...loanJson.tranche[0]!, lender: WALLET, startTime: String(NOW - 40 * 86400) }],
    };
    vi.mocked(toast.dismiss).mockClear();
    wagmiMock.setWriteStatus(unreadReceipt(sent));
    const card = (await openMyLoans(loanHash(loanFromJson(lent)), lent)).closest('div.relative') as HTMLElement;
    fireEvent.click(within(card).getByRole('button', { name: 'Claim the NFT' }));
    await waitFor(settledCost);
    expect(toast.dismiss).not.toHaveBeenCalled();
    // The book learns how the loan closed, and is read again (here through "A loan is missing?").
    book.loans = [{ loanId: '3', loan: lent, status: 'liquidated', emitTx: `0x${'1'.repeat(64)}`, closeTx: sent }];
    fireEvent.change(screen.getByLabelText('Loan transaction hash'), { target: { value: sent } });
    fireEvent.click(screen.getByRole('button', { name: 'Find', hidden: true }));
    await waitFor(() => expect(toast.dismiss).toHaveBeenCalledWith(`unconfirmed-${sent}`));
    expect(within(card).getByText('Claimed')).toBeTruthy();
  });

  // The card waits for its own two reads, whoever else on the page reads the same WETH.
  it.each(['balanceOf', 'allowance'])('while its %s read is out after an unread step, the button waits and nothing is said yet', async (read) => {
    const card = (await openMyLoans(loanHash(loanFromJson(loanJson)), loanJson, parseEther('5'), 0n)).closest('div.relative') as HTMLElement;
    fireEvent.click(within(card).getByRole('button', { name: 'Approve WETH to repay' }));
    vi.mocked(toast.warning).mockClear();
    const release = wagmiMock.holdRefetches(read);
    wagmiMock.setWriteStatus(unreadReceipt(`0x${'5'.repeat(64)}`));
    const waiting = () => expect((within(card).getByRole('button', { name: 'Confirming...' }) as HTMLButtonElement).disabled).toBe(true);
    await waitFor(waiting, TICK);
    // Still out a moment later: the wait is on the read, not on one render.
    await new Promise((resolve) => setTimeout(resolve, 150));
    waiting();
    expect(toast.warning).not.toHaveBeenCalled();
    release();
    await waitFor(() => expect((within(card).getByRole('button', { name: 'Approve WETH to repay' }) as HTMLButtonElement).disabled).toBe(false));
    await waitFor(() => expect(toast.warning).toHaveBeenCalled());
  });

  // Once the wallet has answered, the step is on the chain, where a wait can last 30 minutes.
  // "Confirm in Wallet" then sends its owner to a wallet with nothing left to confirm.
  it('a sent step that waits on the chain says Confirming, and asks for the wallet only before it is sent', async () => {
    wagmiMock.setWriteStatus({ hash: `0x${'9'.repeat(64)}`, isConfirming: true });
    const card = (await openMyLoans(loanHash(loanFromJson(loanJson)))).closest('div.relative') as HTMLElement;
    expect((within(card).getByRole('button', { name: 'Confirming...' }) as HTMLButtonElement).disabled).toBe(true);
    expect(within(card).queryByRole('button', { name: /Confirm in Wallet/ })).toBeNull();
  });

  it('a step the wallet has not answered yet says Confirm in Wallet', async () => {
    wagmiMock.setWriteStatus({ isPending: true });
    const card = (await openMyLoans(loanHash(loanFromJson(loanJson)))).closest('div.relative') as HTMLElement;
    expect((within(card).getByRole('button', { name: 'Confirm in Wallet...' }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("a lender's claim that waits on the chain says Confirming too", async () => {
    const late = String(NOW - 31 * 86400);
    const overdue: LoanJson = { ...loanJson, borrower: LENDER, startTime: late, tranche: [{ ...loanJson.tranche[0]!, lender: WALLET, startTime: late }] };
    wagmiMock.setWriteStatus({ hash: `0x${'9'.repeat(64)}`, isConfirming: true });
    const card = (await openMyLoans(loanHash(loanFromJson(overdue)), overdue)).closest('div.relative') as HTMLElement;
    expect((within(card).getByRole('button', { name: 'Confirming...' }) as HTMLButtonElement).disabled).toBe(true);
    expect(within(card).queryByRole('button', { name: /Confirm in Wallet/ })).toBeNull();
  });

  // Gondi's repayLoan reverts with LoanExpiredError from startTime + duration on
  // (MultiSourceLoan._baseLoanChecks): there is no grace period. A Repay button on an
  // overdue loan would only spend the borrower's gas, and tell them the NFT is still saveable.
  it('an overdue loan offers the borrower no repay step, and says repayment is closed', async () => {
    const overdue: LoanJson = { ...loanJson, startTime: String(NOW - 31 * 86400), duration: String(30 * 86400) };
    const card = (await openMyLoans(loanHash(loanFromJson(overdue)), overdue)).closest('div.relative') as HTMLElement;
    expect(within(card).getByText('Overdue')).toBeTruthy();
    expect(within(card).queryByRole('button', { name: /Repay Loan|Wrap .* ETH to WETH|Approve WETH to repay|Reading your WETH/ })).toBeNull();
    expect(within(card).getByText(/no longer accepts repayment/)).toBeTruthy();
    expect(writes()).toEqual([]);
  });

  it.each([
    ['a different hash (the record is stale)', `0x${'9'.repeat(64)}`],
    ['an unread hash', 'failure' as const],
  ])('%s: no repay button', async (_l, h) => {
    const card = (await openMyLoans(h)).closest('div.relative') as HTMLElement;
    expect(within(card).queryByRole('button', { name: /Repay/ })).toBeNull();
    expect(within(card).getByText(/No action until it reads back/)).toBeTruthy();
  });
});
