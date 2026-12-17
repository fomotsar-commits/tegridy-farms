import { describe, expect, it, vi, afterEach } from 'vitest';
import { act, fireEvent, render, renderHook, screen, within } from '@testing-library/react';
import { Transaction, TransactionInstruction, type PublicKey } from '@solana/web3.js';
import { FeeRows, TxFlowView, TxOutcomeCard, TxReview } from './TxFlowView';
import { reviewLines, type ReviewText } from './reviewLines';
import { PRICE_RUN, REVIEW_TTL_MS, SIGN_MARGIN_BLOCKS, useTxFlow } from './useTxFlow';
import { CREATOR, KEY, PLANT_SUMMARY, SIG, buySummary, fakeApi, prepared } from './fakeWriteApi.fixture';
import { lpCreateSummary, lpDepositSummary, lpWithdrawSummary } from '../lp/fakeLpWriteApi.fixture';
import type { Prepared, PreparedTx, TxOutcome, TxSigner, TxSummary, WriteApi, WriteRpc } from './ports';
import { SOL_QUOTE } from '../../../lib/solana/lp/quotes';
import { PRICE_TOLERANCE, RESERVES_MOVED_WARNING, TOO_NEW_WARNING, TOO_QUIET_WARNING, gapCostFraction, noPriceClause } from '../../../lib/solana/lp/poolHealth';
import { TOO_NEW_WHY } from '../../../lib/solana/lp/ownPrice';
import { PLATFORM_TREASURY_VAULT } from '../../../lib/launcher/solana/curve/program';
import { RANGE_COPY } from '../../../lib/launcher/solana/write/range';
import { serializeBody } from '../../../lib/launcher/solana/write/prepare';
import { expectTold, toldWarnings } from '../../../test/tell';

const SOL_1 = 1_000_000_000n;
const MINT_X = KEY(15);

const rpc = {} as WriteRpc;
const signer: TxSigner = { publicKey: CREATOR, signTransaction: async (t) => t };

function outcome(o: TxOutcome) {
  return render(<TxOutcomeCard outcome={o} explorerUrl={'signature' in o && o.signature ? `https://x/${o.signature}` : null} onRecheck={vi.fn()} onReset={vi.fn()} rechecking={false} />);
}

afterEach(() => {
  vi.useRealTimers();
  // A key press forgets the last finger (bringIntoView). fireEvent.click sends no pointerdown and
  // lands at 0,0, so a pointerdown left at 0,0 by one test made the next test's Start over hold
  // its own next click there. On a real screen every tap brings its own pointerdown.
  document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab' }));
});

// ---------------------------------------------------------------------------
// What each outcome SAYS. The one that matters most: sent-but-unconfirmed must
// never read as a failure, or a person presses the button again and pays twice.
// ---------------------------------------------------------------------------

describe('outcome copy', () => {
  it('unknown: says sent and not confirmed, gives the signature and Check again, and never says failed', () => {
    outcome({ status: 'unknown', signature: SIG, message: 'the status read timed out' });
    const text = document.body.textContent ?? '';
    expect(text).toMatch(/Sent, not confirmed yet\. Do not retry until you check\./);
    expect(text).toContain(SIG);
    expect(screen.getByRole('button', { name: 'Check again' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /explorer/i })).toHaveAttribute('href', `https://x/${SIG}`);
    expect(text).not.toMatch(/fail/i);
  });

  it('unknown with no signature: cannot say whether it was sent, and still never says failed', () => {
    outcome({ status: 'unknown', signature: '', message: 'We lost track of this transaction.' });
    const text = document.body.textContent ?? '';
    expect(text).toMatch(/cannot tell whether this was sent/i);
    expect(text).not.toMatch(/fail/i);
    expect(screen.queryByRole('button', { name: 'Check again' })).not.toBeInTheDocument();
  });

  // UXR12: the card's line and the write layer's message said the same thing twice.
  it('expired: did not go through, nothing charged, safe to retry, said ONCE', () => {
    outcome({
      status: 'expired',
      signature: SIG,
      message: 'This did not go through, and it can no longer go through. Nothing was charged. It is safe to try again.',
    });
    const text = screen.getByTestId('tx-outcome').textContent ?? '';
    expect(text).toMatch(/Did not go through\. Nothing was charged: it is safe to try again\./);
    expect(text.match(/Nothing was charged/g)).toHaveLength(1);
    expect(text.match(/safe to try again/g)).toHaveLength(1);
  });

  // R6-3: a refused transaction pays the priority fee too, and the review shows it as
  // its own row. The outcome names both fees and what they came to, once.
  it('reverted: names the program reason and says the network AND priority fee were spent, once', () => {
    render(
      <TxOutcomeCard
        outcome={{ status: 'reverted', signature: SIG, program: 'launch', code: 6007, message: 'The price moved past your limit.' }}
        explorerUrl={null}
        onRecheck={vi.fn()}
        onReset={vi.fn()}
        rechecking={false}
        fees={{ baseLamports: 5_000n, priorityLamports: 12_000n, priorityFeeRead: true, newAccountRentLamports: 0n }}
      />,
    );
    expect(screen.getByText('The price moved past your limit.')).toBeInTheDocument();
    const text = screen.getByTestId('tx-outcome').textContent ?? '';
    // Said after the fact and compared with nothing, so to the lamport: 5,000 + 12,000 lamports.
    expect(text).toMatch(/Nothing moved except the fees: 0\.000017 SOL \(the network fee and the priority fee\)\./);
    expect(text).not.toMatch(/only the network fee|except the network fee\./);
    expect(text.match(/fee/g)?.length).toBe(3);
  });

  // UXR1: "Check again" on a sent-but-unconfirmed transaction said nothing new: what
  // each check found was never shown, or read out.
  it('unknown: what the first watch saw and what each check finds is on screen, in a status line', () => {
    const props = { explorerUrl: `https://x/${SIG}`, onRecheck: vi.fn(), onReset: vi.fn() };
    const view = render(
      <TxOutcomeCard outcome={{ status: 'unknown', signature: SIG, message: 'The network did not confirm it while this page was watching.' }} rechecking={false} {...props} />,
    );
    const line = screen.getByTestId('tx-check-result');
    expect(line).toHaveAttribute('role', 'status');
    expect(line).toHaveTextContent('The network did not confirm it while this page was watching.');
    view.rerender(
      <TxOutcomeCard outcome={{ status: 'unknown', signature: SIG, message: 'The network did not confirm it while this page was watching.' }} rechecking {...props} />,
    );
    expect(line).toHaveTextContent('Checking the network…');
    view.rerender(
      <TxOutcomeCard
        outcome={{ status: 'unknown', signature: SIG, message: 'The network has no record of it yet. It may still be landing.' }}
        rechecking={false}
        checks={1}
        {...props}
      />,
    );
    expect(line).toHaveTextContent('Check 1: The network has no record of it yet. It may still be landing.');
    // The same answer twice still reads as a new answer.
    view.rerender(
      <TxOutcomeCard
        outcome={{ status: 'unknown', signature: SIG, message: 'The network has no record of it yet. It may still be landing.' }}
        rechecking={false}
        checks={2}
        {...props}
      />,
    );
    expect(line).toHaveTextContent('Check 2: The network has no record of it yet.');
    // The alert (what this is, what not to do) is not the status line: it does not change per check.
    expect(screen.getByRole('alert')).not.toHaveTextContent(/Check 2/);
  });

  it('not sent at simulation: says the wallet was never asked, and nothing was charged', () => {
    outcome({ status: 'not-sent', stage: 'simulate', message: 'The curve cannot fill a trade this size.' });
    expect(screen.getByText(/did not ask your wallet to sign/)).toBeInTheDocument();
    expect(screen.getByText('Nothing was charged.')).toBeInTheDocument();
  });

  it('a test run that could not be run is not called a refusal of the transaction', () => {
    outcome({ status: 'not-sent', stage: 'simulate', message: 'Could not run the safety check: HTTP 502', retry: true });
    expect(screen.queryByText(/was refused/)).toBeNull();
    expect(screen.getByText(/could not be run just now/)).toBeInTheDocument();
    expect(screen.getByText(/did not ask your wallet to sign/)).toBeInTheDocument();
  });
});

// ---------------------------------------------------------------------------
// The review: shows the values the prepared transaction carries.
// ---------------------------------------------------------------------------

function flowAt(api = fakeApi()) {
  return renderHook(() => useTxFlow(api, rpc));
}

describe('review', () => {
  it('shows the exact at-most spend, the floor, the fee split, the fees and the test run', async () => {
    const api = fakeApi();
    const { result } = flowAt(api);
    await act(() => result.current.prepare(async () => ({ ok: true, prepared: prepared(buySummary()) })));
    render(<TxFlowView flow={result.current} api={api} cluster="localnet" decimals={6} signer={signer} />);
    expect(screen.getByText('You pay (at most)')).toBeInTheDocument();
    expect(screen.getAllByText('0.1 SOL').length).toBeGreaterThan(0);
    expect(screen.getByText('You receive at least')).toBeInTheDocument();
    expect(screen.getByText('3,000')).toBeInTheDocument(); // minTokensOut 3_000_000_000 at 6 decimals
    expect(screen.getByText("…creator's share")).toBeInTheDocument();
    expectTold(screen.getByTestId('tx-review'), 'Test run passed', /the network ran this exact transaction without sending it/);
    // What the wallet's SOL does is in view; the fee rows are in the drop-down under it.
    expect(screen.getByText('Test run: your SOL changes by')).toBeVisible();
    expect(screen.getByText('You pay (at most)')).toBeVisible();
    expect(screen.getByText('You receive at least')).toBeVisible();
    expect(screen.getByText('One-time account rent')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Sign in wallet' })).not.toBeDisabled();
  });

  // F2: on a buy that fills the curve, "at most" is what the SIGNED instruction lets
  // the program take, never a smaller figure from the quote.
  it('a buy that fills the curve: "at most" is the signed maximum, and the typed amount is named', async () => {
    const api = fakeApi();
    const { result } = flowAt(api);
    const s = buySummary();
    if (s.kind !== 'buy') throw new Error('kind');
    const filling = { ...s, fillsCurve: true, requestedLamports: 1_000_000_000n, maxLamportsIn: 50_000_000n, quote: { ...s.quote, lamportsIn: 40_000_000n, capped: true } };
    await act(() => result.current.prepare(async () => ({ ok: true, prepared: prepared(filling) })));
    render(<TxFlowView flow={result.current} api={api} cluster="localnet" decimals={6} signer={signer} />);
    expect(screen.getByText('You pay (at most)').parentElement).toHaveTextContent('0.05 SOL');
    expect(screen.getByText(/This buy fills the curve/)).toHaveTextContent(/at most 0\.05 SOL of the 1 SOL you entered/);
  });

  it('says so when the priority fee could not be read, instead of showing 0', async () => {
    const api = fakeApi();
    const { result } = flowAt(api);
    const p = prepared(buySummary(), {
      fees: { baseLamports: 5_000n, priorityLamports: 0n, priorityFeeRead: false, newAccountRentLamports: 0n },
    });
    await act(() => result.current.prepare(async () => ({ ok: true, prepared: p })));
    render(<TxFlowView flow={result.current} api={api} cluster="localnet" decimals={6} signer={signer} />);
    expect(screen.getByText('none added')).toBeInTheDocument();
    expect(screen.getByText(/fee level could not be read/)).toBeInTheDocument();
  });

  // F2: the program folds the creator's share into the platform's when the creator's
  // wallet would sit below rent, so the platform's figure is not a ceiling.
  it('shows the fee split as scheduled shares, never the platform share as an "at most"', async () => {
    const api = fakeApi();
    const { result } = flowAt(api);
    await act(() => result.current.prepare(async () => ({ ok: true, prepared: prepared(buySummary()) })));
    render(<TxFlowView flow={result.current} api={api} cluster="localnet" decimals={6} signer={signer} />);
    expect(screen.queryByText(/to the platform \(at most\)/)).not.toBeInTheDocument();
    expect(screen.getByText("…platform's share")).toBeInTheDocument();
    expect(screen.getByText(/that share goes to the platform instead/)).toBeInTheDocument();
  });

  // L3: the create rent line leaves out the token details' rent and fee; it must say so.
  it('create: the rent line says the token details are not in it, and the test run is the whole cost', async () => {
    const api = fakeApi();
    const { result } = flowAt(api);
    const create: TxSummary = {
      kind: 'create', mint: CREATOR, creator: CREATOR, name: 'A', symbol: 'AB', uri: 'https://x', decimals: 6, openingBuy: null,
      platformReserve: null, treasuryAccountRent: 1_488_440n, plant: PLANT_SUMMARY,
    };
    await act(() => result.current.prepare(async () => ({ ok: true, prepared: prepared(create) })));
    render(<TxFlowView flow={result.current} api={api} cluster="localnet" decimals={6} signer={signer} />);
    expect(screen.queryByText('One-time account rent')).not.toBeInTheDocument();
    expect(screen.getByText(/token details account.s rent and the token details program.s own fee are not in that line/)).toBeInTheDocument();
  });

  // Reserve at create (2026-09-26): the review says the reserve is paid in this very
  // transaction, to whom (a multisig only for the known vault), what the treasury's
  // token account costs the creator, and what the test run saw arrive there.
  it('create: the platform reserve paid now, its receiver, the treasury account rent, and the test run', async () => {
    const { PLATFORM_TREASURY_VAULT } = await import('../../../lib/launcher/solana/curve');
    const api = fakeApi();
    const { result } = flowAt(api);
    // A stand-in address: deriving the real one needs PDA maths, which fails under jsdom.
    const treasuryToken = KEY(12);
    const create: TxSummary = {
      kind: 'create', mint: CREATOR, creator: CREATOR, name: 'A', symbol: 'AB', uri: 'https://x', decimals: 6, openingBuy: null,
      platformReserve: { amount: 36_900_000_000_000n, bps: 369n, recipient: PLATFORM_TREASURY_VAULT, treasuryToken },
      treasuryAccountRent: 1_488_440n,
      plant: PLANT_SUMMARY,
    };
    const p = prepared(create, {
      simulated: {
        signerLamportsDelta: -5_000_000n,
        tokenDeltas: [{ mint: CREATOR, account: treasuryToken, delta: 36_900_000_000_000n, role: 'treasury' }],
      },
    });
    await act(() => result.current.prepare(async () => ({ ok: true, prepared: p })));
    render(<TxFlowView flow={result.current} api={api} cluster="localnet" decimals={6} signer={signer} />);
    const row = (label: string) => screen.getByText(label).parentElement!;
    expect(row('Platform reserve, paid in this transaction')).toHaveTextContent('36,900,000 (3.69% of the supply)');
    expect(row('Sent to (platform treasury)')).toHaveTextContent(PLATFORM_TREASURY_VAULT.toBase58());
    expect(row('Into its token account')).toHaveTextContent(treasuryToken.toBase58());
    expect(row('You pay for that token account')).toHaveTextContent('0.00148844 SOL (rent, read from the network just now)');
    expect(screen.getByText(/sent to the platform treasury \(a multisig\)\./)).toHaveTextContent(
      /does not stop the treasury selling those tokens, including while the curve is live/,
    );
    // Not yours: never "your tokens change by".
    expect(row('Test run: the platform treasury receives')).toHaveTextContent('+36,900,000');
    expect(screen.queryByText('Test run: your tokens change by')).not.toBeInTheDocument();
  });

  // The plant (island ruling 2), from the prepared transaction: what it pays, where each
  // half goes, the account it spends from, and what the test run saw move. In $BAYLA's
  // own 6 decimals, whatever the launch token's decimals are.
  it('create: the plant paid in this transaction, after the reserve, and its test run', async () => {
    const api = fakeApi();
    const { result } = flowAt(api);
    const treasuryToken = KEY(12);
    const create: TxSummary = {
      kind: 'create', mint: CREATOR, creator: CREATOR, name: 'A', symbol: 'AB', uri: 'https://x', decimals: 6, openingBuy: null,
      platformReserve: { amount: 36_900_000_000_000n, bps: 369n, recipient: KEY(4), treasuryToken },
      treasuryAccountRent: 1_488_440n,
      plant: PLANT_SUMMARY,
    };
    const p = prepared(create, {
      simulated: {
        signerLamportsDelta: -5_000_000n,
        tokenDeltas: [
          { mint: CREATOR, account: treasuryToken, delta: 36_900_000_000_000n, role: 'treasury' },
          { mint: PLANT_SUMMARY.mint, account: PLANT_SUMMARY.from, delta: -100_000_000_000n },
          { mint: PLANT_SUMMARY.mint, account: PLANT_SUMMARY.workshopAccount, delta: 50_000_000_000n, role: 'workshop' },
        ],
      },
    });
    await act(() => result.current.prepare(async () => ({ ok: true, prepared: p })));
    render(<TxFlowView flow={result.current} api={api} cluster="localnet" decimals={9} signer={signer} />);
    const row = (label: string) => screen.getByText(label).parentElement!;
    const text = (label: string) => row(label).textContent?.replace(/\s+/g, ' ').trim();
    expect(text('Plant, in this transaction')).toBe('Plant, in this transaction100,000 $BAYLA');
    expect(text('Burned')).toBe('Burned50,000 $BAYLA');
    expect(text("To the island's Workshop")).toBe("To the island's Workshop50,000 $BAYLA");
    expect(row('Into its $BAYLA account')).toHaveTextContent(PLANT_SUMMARY.workshopAccount.toBase58());
    expect(row('From your $BAYLA account')).toHaveTextContent(PLANT_SUMMARY.from.toBase58());
    // The addresses are whole, in mono, and wrap on a phone.
    const workshop = screen.getByText(PLANT_SUMMARY.workshopAccount.toBase58());
    expect(workshop).toHaveClass('font-mono', 'break-all');
    // Right after the reserve rows: the reserve's last row comes before the plant's first.
    const reserveRow = row('You pay for that token account');
    expect(reserveRow.compareDocumentPosition(row('Plant, in this transaction')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    // The test run, in plain words for each role.
    expect(text('Test run: your $BAYLA changes by')).toBe('Test run: your $BAYLA changes by-100,000');
    expect(text("Test run: the island's Workshop receives")).toBe("Test run: the island's Workshop receives+50,000 $BAYLA");
    expect(row('Test run: the platform treasury receives')).toHaveTextContent('+36,900,000');
    expect(screen.queryByText('Test run: your tokens change by')).not.toBeInTheDocument();
    const review = document.body.textContent ?? '';
    expect(review).not.toMatch(/island coin|born in \$?BAYLA/i);
    expect(review).not.toContain(String.fromCharCode(0x2014));
  });

  it("create: the launch token's own change keeps its label, and $BAYLA is always read in 6 decimals", () => {
    const create: TxSummary = {
      kind: 'create', mint: MINT_X, creator: CREATOR, name: 'A', symbol: 'AB', uri: 'https://x', decimals: 6, openingBuy: null,
      platformReserve: null, treasuryAccountRent: 0n, plant: PLANT_SUMMARY,
    };
    const p = prepared(create, {
      simulated: {
        signerLamportsDelta: -5_000_000n,
        tokenDeltas: [
          { mint: MINT_X, account: KEY(14), delta: 3_500_000_000n },
          { mint: PLANT_SUMMARY.mint, account: PLANT_SUMMARY.from, delta: -100_000_000_000n },
        ],
      },
    });
    // The launch token's decimals unread: its own change shows in base units, $BAYLA's never does.
    render(<FeeRows prepared={p} decimals={null} />);
    expect(screen.getByText('Test run: your tokens change by').parentElement).toHaveTextContent('+3500000000 (base units)');
    expect(screen.getByText('Test run: your $BAYLA changes by').parentElement).toHaveTextContent(/^Test run: your \$BAYLA changes by-100,000$/);
  });

  // Live, 12-07: Pump.fun's AMM on Jupiter's part opened an account for the wallet. Its
  // deposit is in the rent line's amount, and the line says whose part opened it.
  describe('a split whose aggregator part opens an account', () => {
    const split = (rent: bigint, deposit: bigint) =>
      prepared(
        {
          kind: 'split-swap',
          own: { coin: SOL_QUOTE, paysCoin: true, amountIn: 1_000_000_000n, quoted: { outAmount: 5n } },
          aggregator: { label: 'Jupiter', amountIn: 3_000_000_000n, quotedOut: 9n, minimumAmountOut: 8n, feeBps: 50, via: ['Pump.fun Amm'] },
        } as unknown as TxSummary,
        {
          fees: { baseLamports: 5_000n, priorityLamports: 0n, priorityFeeRead: true, newAccountRentLamports: rent },
          simulated: { signerLamportsDelta: -4_000_000_000n - rent, tokenDeltas: [], opened: [{ account: KEY(40), deposit }] },
        },
      );
    const rentRow = () => screen.getByText(/^One-time deposit/).parentElement;

    it('only theirs: the line names the part that opened it', () => {
      render(<FeeRows prepared={split(1_346_200n, 1_346_200n)} decimals={6} />);
      expect(rentRow()).toHaveTextContent(/^One-time deposit for a new account Jupiter's part opens \(it stays in that account\)0\.0013462 SOL$/);
    });

    it('theirs and a new token account of yours: one line, both named', () => {
      render(<FeeRows prepared={split(2_039_280n + 1_346_200n, 1_346_200n)} decimals={6} />);
      expect(rentRow()).toHaveTextContent(/^One-time deposits for your new token account and for a new account Jupiter's part opens \(each stays in its own account\)0\.00338548 SOL$/);
    });

    it('none opened: the usual line', () => {
      render(<FeeRows prepared={split(2_039_280n, 0n)} decimals={6} />);
      expect(rentRow()).toHaveTextContent(/^One-time deposit for your new token account \(it stays in that account\)/);
    });
  });

  // F3: graduation's rent is paid back inside the same instruction.
  it('migrate: does not call the refunded rent a cost', async () => {
    const api = fakeApi();
    const { result } = flowAt(api);
    const p = prepared(
      { kind: 'migrate', mint: CREATOR, pool: CREATOR },
      { fees: { baseLamports: 5_000n, priorityLamports: 0n, priorityFeeRead: true, newAccountRentLamports: 0n } },
    );
    await act(() => result.current.prepare(async () => ({ ok: true, prepared: p })));
    render(<TxFlowView flow={result.current} api={api} cluster="localnet" decimals={6} signer={signer} />);
    expect(screen.queryByText(/One-time account rent/)).not.toBeInTheDocument();
    expect(screen.getByText(/paid\s+back to you inside the same transaction/)).toBeInTheDocument();
  });

  // UX2: a pool trade shows the fee it pays as an amount.
  it('pool buy: shows the pool fee amount', async () => {
    const api = fakeApi();
    const { result } = flowAt(api);
    const quote = {
      poolAddress: CREATOR.toBase58(), outAmount: 900n, reserveIn: 1n, reserveOut: 1n, priceImpact: 0.01, creatorFeeOnInput: true,
      result: { outputAmount: 900n, tradeFee: 2_500_000n, protocolFee: 300_000n, fundFee: 0n, creatorFee: 0n, newInputVaultAmount: 0n, newOutputVaultAmount: 0n },
    };
    const pool: TxSummary = { kind: 'pool-buy', mint: CREATOR, pool: CREATOR, amountIn: SOL_1, minimumAmountOut: 800n, quote, unwrapsWsol: true };
    await act(() => result.current.prepare(async () => ({ ok: true, prepared: prepared(pool) })));
    render(<TxFlowView flow={result.current} api={api} cluster="localnet" decimals={6} signer={signer} />);
    expect(screen.getByText('Pool fee (inside what you pay)').parentElement).toHaveTextContent('0.0025 SOL');
  });

  // F3: the review showed "0.00%" for an impact it could not compute, and warned at no size.
  it('price impact on the review: "could not compute" when unknown, and a warning when large', async () => {
    const api = fakeApi();
    const { result } = flowAt(api);
    const s = buySummary();
    if (s.kind !== 'buy') throw new Error('kind');
    await act(() => result.current.prepare(async () => ({ ok: true, prepared: prepared({ ...s, priceImpactBps: null }) })));
    const view = render(<TxFlowView flow={result.current} api={api} cluster="localnet" decimals={6} signer={signer} />);
    expect(screen.getByText('Price impact').parentElement).toHaveTextContent('could not compute');
    await act(() => result.current.prepare(async () => ({ ok: true, prepared: prepared({ ...s, priceImpactBps: 1_600n }) })));
    view.rerender(<TxFlowView flow={result.current} api={api} cluster="localnet" decimals={6} signer={signer} />);
    expect(screen.getByText(/This trade moves the price by 16\.00%\. You get far less/)).toBeInTheDocument();
  });

  // F13: the compute-unit count means nothing to a buyer.
  it('the test-run line is plain words, with no compute-unit count', async () => {
    const api = fakeApi();
    const { result } = flowAt(api);
    await act(() => result.current.prepare(async () => ({ ok: true, prepared: prepared(buySummary()) })));
    render(<TxFlowView flow={result.current} api={api} cluster="localnet" decimals={6} signer={signer} />);
    const tell = expectTold(screen.getByTestId('tx-review'), 'Test run passed', /the network ran this exact transaction without sending it/);
    expect(tell).not.toHaveTextContent(/compute|61,234/);
    expect(screen.getByTestId('tx-review')).not.toHaveTextContent(/compute|61,234/);
  });

  it('cannot be signed without a wallet that signs', async () => {
    const api = fakeApi();
    const { result } = flowAt(api);
    await act(() => result.current.prepare(async () => ({ ok: true, prepared: prepared(buySummary()) })));
    render(<TxFlowView flow={result.current} api={api} cluster="localnet" decimals={6} signer={null} />);
    expect(screen.getByRole('button', { name: 'Sign in wallet' })).toBeDisabled();
  });
});

// ---------------------------------------------------------------------------
// Screen readers and keyboard focus (F8/UX4). The flow replaces the panel's form,
// so the Review button that had focus is gone: each step takes focus, and says
// what it is.
// ---------------------------------------------------------------------------

// THE HOLD (the island, answer forty §1; the owner's ruling 11-29): the button that opens the wallet is held for one
// second. On a review that button is Sign in wallet, held only where a flow asks for it (the Buy sheet's own-pool buy).
describe('a review whose Sign is held', () => {
  const holdClock = () => vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'requestAnimationFrame', 'cancelAnimationFrame', 'performance', 'Date'] });

  it('a click sends nothing and says so; held one second, it asks the wallet once, and the review rows light one by one', async () => {
    const api = fakeApi();
    const { result } = flowAt(api);
    await act(() => result.current.prepare(async () => ({ ok: true, prepared: prepared(buySummary()) })));
    const flow = { ...result.current, confirm: vi.fn(async () => true) };
    render(<TxFlowView flow={flow} api={api} cluster="localnet" decimals={6} signer={signer} hold={{ label: 'Hold to buy BAYLA' }} />);
    expect(screen.queryByRole('button', { name: 'Sign in wallet' })).toBeNull();
    const go = screen.getByRole('button', { name: 'Hold to buy BAYLA' });
    // A finger's tap: its press, let go at once, then its click.
    fireEvent.pointerDown(go, { button: 0, pointerId: 1 });
    fireEvent.pointerUp(go, { button: 0, pointerId: 1 });
    fireEvent.click(go);
    expect(flow.confirm).not.toHaveBeenCalled();
    expect(screen.getByTestId('tx-sign-hold-hint')).toHaveTextContent('Nothing was sent.');
    holdClock();
    act(() => void vi.advanceTimersByTime(2_000)); // past the tap: the next press is a hold of its own
    act(() => void fireEvent.pointerDown(go, { button: 0, pointerId: 1 }));
    act(() => void vi.advanceTimersByTime(500));
    expect(screen.getByTestId('tx-review').querySelectorAll('[data-hold-lit]').length).toBeGreaterThan(0);
    act(() => void vi.advanceTimersByTime(520));
    act(() => void fireEvent.pointerUp(go, { button: 0, pointerId: 1 }));
    expect(flow.confirm).toHaveBeenCalledTimes(1);
    expect(flow.confirm).toHaveBeenCalledWith(signer, expect.any(Function));
  });

  it('let go early: the wallet is never asked', async () => {
    const api = fakeApi();
    const { result } = flowAt(api);
    await act(() => result.current.prepare(async () => ({ ok: true, prepared: prepared(buySummary()) })));
    const flow = { ...result.current, confirm: vi.fn(async () => true) };
    render(<TxFlowView flow={flow} api={api} cluster="localnet" decimals={6} signer={signer} hold={{ label: 'Hold to buy BAYLA' }} />);
    holdClock();
    const go = screen.getByRole('button', { name: 'Hold to buy BAYLA' });
    act(() => void fireEvent.pointerDown(go, { button: 0, pointerId: 1 }));
    act(() => void vi.advanceTimersByTime(700));
    act(() => void fireEvent.pointerUp(go, { button: 0, pointerId: 1 }));
    expect(flow.confirm).not.toHaveBeenCalled();
  });

  it('every other review keeps its tapped Sign in wallet', async () => {
    const api = fakeApi();
    const { result } = flowAt(api);
    await act(() => result.current.prepare(async () => ({ ok: true, prepared: prepared(buySummary()) })));
    const flow = { ...result.current, confirm: vi.fn(async () => true) };
    render(<TxFlowView flow={flow} api={api} cluster="localnet" decimals={6} signer={signer} />);
    expect(screen.queryByTestId('tx-sign-hold')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Sign in wallet' }));
    expect(flow.confirm).toHaveBeenCalledTimes(1);
  });
});

describe('announced and focused', () => {
  it('building is a status that takes focus', async () => {
    const api = fakeApi();
    const { result } = flowAt(api);
    let finish: (v: { ok: true; prepared: ReturnType<typeof prepared> }) => void = () => undefined;
    void act(() => {
      void result.current.prepare(() => new Promise((r) => (finish = r)));
    });
    render(<TxFlowView flow={result.current} api={api} cluster="localnet" decimals={6} signer={signer} />);
    const status = screen.getByRole('status');
    expect(status).toHaveTextContent('Building and test-running it…');
    expect(document.activeElement).toBe(status);
    await act(async () => finish({ ok: true, prepared: prepared(buySummary()) }));
  });

  it('the review takes focus on its heading', async () => {
    const api = fakeApi();
    const { result } = flowAt(api);
    await act(() => result.current.prepare(async () => ({ ok: true, prepared: prepared(buySummary()) })));
    render(<TxFlowView flow={result.current} api={api} cluster="localnet" decimals={6} signer={signer} />);
    expect(document.activeElement).toBe(screen.getByRole('heading', { name: 'Review your buy' }));
  });

  it('an outcome that needs attention is an alert and takes focus; done is a status', async () => {
    const api = fakeApi();
    const { result } = flowAt(api);
    await act(() =>
      result.current.prepare(async () => ({ ok: false, outcome: { status: 'not-sent', stage: 'simulate', message: 'x' } })),
    );
    const view = render(<TxFlowView flow={result.current} api={api} cluster="localnet" decimals={6} signer={signer} />);
    const alert = screen.getByRole('alert');
    expect(alert).toHaveTextContent(/Not sent/);
    expect(document.activeElement).toBe(alert);
    view.unmount();
    outcome({ status: 'confirmed', signature: SIG, slot: 1 });
    expect(screen.getByRole('status')).toHaveTextContent(/Done\. The network confirmed it/);
  });
});

// ---------------------------------------------------------------------------
// The machine.
// ---------------------------------------------------------------------------

describe('useTxFlow', () => {
  // Mainnet on 2026-10-03: 219 to 228 slots a minute (getRecentPerformanceSamples) and 114
  // blocks in 30.6 seconds. A blockhash lasts 150 blocks: about 40 seconds, not a minute.
  it('the review clock runs out while the blockhash still has its signing margin', () => {
    const BLOCK_MS = 268;
    const BLOCKHASH_BLOCKS = 150;
    expect(REVIEW_TTL_MS / BLOCK_MS + SIGN_MARGIN_BLOCKS).toBeLessThanOrEqual(BLOCKHASH_BLOCKS);
  });

  it('a review goes stale when its clock runs out and can no longer be signed', async () => {
    vi.useFakeTimers();
    const api = fakeApi();
    const { result } = flowAt(api);
    await act(() => result.current.prepare(async () => ({ ok: true, prepared: prepared(buySummary()) })));
    expect(result.current.state).toMatchObject({ step: 'review', expired: false });
    act(() => {
      vi.advanceTimersByTime(REVIEW_TTL_MS + 1);
    });
    expect(result.current.state).toMatchObject({ step: 'review', expired: true });
    await act(() => result.current.confirm(signer));
    expect(api.submitPrepared).not.toHaveBeenCalled();
  });

  it('sends once, however many times Sign is pressed', async () => {
    let release: (o: TxOutcome) => void = () => undefined;
    const api = fakeApi({
      submitPrepared: vi.fn(() => new Promise<TxOutcome>((r) => (release = r))),
    });
    const { result } = flowAt(api);
    await act(() => result.current.prepare(async () => ({ ok: true, prepared: prepared(buySummary()) })));
    const confirm = result.current.confirm;
    let p1: Promise<unknown> = Promise.resolve();
    act(() => {
      p1 = confirm(signer);
      void confirm(signer);
      void confirm(signer);
    });
    await act(async () => {
      // confirm() reads the block height before it hands anything to the wallet.
      await vi.waitFor(() => expect(api.submitPrepared).toHaveBeenCalled());
      release({ status: 'confirmed', signature: SIG, slot: 1 });
      await p1;
    });
    expect(api.submitPrepared).toHaveBeenCalledTimes(1);
    expect(result.current.state).toMatchObject({ step: 'outcome', outcome: { status: 'confirmed' } });
  });

  it('a submit that throws becomes unknown with no signature, never failed', async () => {
    const api = fakeApi({ submitPrepared: vi.fn(async () => Promise.reject(new Error('socket closed'))) });
    const { result } = flowAt(api);
    await act(() => result.current.prepare(async () => ({ ok: true, prepared: prepared(buySummary()) })));
    await act(() => result.current.confirm(signer));
    expect(result.current.state).toMatchObject({ step: 'outcome', outcome: { status: 'unknown', signature: '' } });
  });

  it('a prepare that throws is not-sent, because nothing was signed', async () => {
    const api = fakeApi();
    const { result } = flowAt(api);
    await act(() => result.current.prepare(async () => Promise.reject(new Error('boom'))));
    expect(result.current.state).toMatchObject({ step: 'outcome', outcome: { status: 'not-sent', stage: 'build' } });
  });

  // F1: a refusal is often "the price moved". The page must read the chain again, or
  // "Get a new quote" re-uses the same stale one.
  it('a refused or throwing prepare tells the page to read the chain again', async () => {
    const api = fakeApi();
    const settled = vi.fn();
    const { result } = renderHook(() => useTxFlow(api, rpc, settled));
    const refusal: TxOutcome = { status: 'not-sent', stage: 'simulate', message: 'The price moved past your limit.' };
    await act(() => result.current.prepare(async () => ({ ok: false, outcome: refusal })));
    expect(settled).toHaveBeenCalledWith(refusal, null);
    await act(() => result.current.prepare(async () => Promise.reject(new Error('boom'))));
    expect(settled).toHaveBeenCalledTimes(2);
    expect(settled.mock.calls[1]![0]).toMatchObject({ status: 'not-sent' });
    expect(settled.mock.calls[1]![1]).toBeNull();
  });

  it('locks while sent-but-unconfirmed, and Check again passes the blockhash window so it can say expired', async () => {
    const api = fakeApi({
      submitPrepared: vi.fn(async () => ({ status: 'unknown' as const, signature: SIG, message: 'slow' })),
      recheckOutcome: vi.fn(async () => ({ status: 'expired' as const, signature: SIG, message: '' })),
    });
    const { result } = flowAt(api);
    await act(() => result.current.prepare(async () => ({ ok: true, prepared: prepared(buySummary()) })));
    await act(() => result.current.confirm(signer));
    expect(result.current.locked).toBe(true);
    await act(() => result.current.recheck());
    expect(api.recheckOutcome).toHaveBeenCalledWith(rpc, SIG, { lastValidBlockHeight: 1234 });
    expect(result.current.state).toMatchObject({ step: 'outcome', outcome: { status: 'expired' } });
    expect(result.current.locked).toBe(false);
  });

  // L4: the review's clock is the blockhash's, which starts while preparing.
  it('the review goes stale counted from when Review was pressed, not from when it appeared', async () => {
    vi.useFakeTimers();
    const api = fakeApi();
    const { result } = flowAt(api);
    await act(() =>
      result.current.prepare(async () => {
        vi.advanceTimersByTime(20_000); // the blockhash read, two test runs and the fee read
        return { ok: true, prepared: prepared(buySummary()) };
      }),
    );
    expect(result.current.state).toMatchObject({ step: 'review', expired: false });
    act(() => {
      vi.advanceTimersByTime(REVIEW_TTL_MS - 20_000 + 1);
    });
    expect(result.current.state).toMatchObject({ step: 'review', expired: true });
  });

  it('never asks the wallet to sign when the blockhash window is nearly over', async () => {
    const api = fakeApi({ submitPrepared: vi.fn(async () => ({ status: 'confirmed' as const, signature: SIG, slot: 1 })) });
    let height = 1234 - 5; // the fixture's lastValidBlockHeight is 1234
    const heightRpc = { getBlockHeight: vi.fn(async () => height) } as unknown as WriteRpc;
    const { result } = renderHook(() => useTxFlow(api, heightRpc));
    await act(() => result.current.prepare(async () => ({ ok: true, prepared: prepared(buySummary()) })));
    await act(() => result.current.confirm(signer));
    expect(api.submitPrepared).not.toHaveBeenCalled();
    expect(result.current.state).toMatchObject({ step: 'review', expired: true });

    height = 1_000; // plenty of window left: it goes to the wallet
    await act(() => result.current.prepare(async () => ({ ok: true, prepared: prepared(buySummary()) })));
    await act(() => result.current.confirm(signer));
    expect(api.submitPrepared).toHaveBeenCalledTimes(1);
  });

  // FS-1: the wait for the network (up to two minutes) had nothing saved and nothing
  // said: a reload in it brought back an open form while the first one could land.
  it('once the signature is known: the page is told BEFORE the wait, the step shows the signature, and leaving asks first', async () => {
    let release: (o: TxOutcome) => void = () => undefined;
    const api = fakeApi({
      submitPrepared: vi.fn((_r, _s, _p, deps) => {
        deps?.onSent?.(SIG, 1234);
        return new Promise<TxOutcome>((r) => (release = r));
      }),
    });
    const sent = vi.fn();
    const settled = vi.fn();
    const { result } = renderHook(() => useTxFlow(api, rpc, settled, sent));
    await act(() => result.current.prepare(async () => ({ ok: true, prepared: prepared(buySummary()) })));
    let done: Promise<unknown> = Promise.resolve();
    await act(async () => {
      done = result.current.confirm(signer);
      await vi.waitFor(() => expect(sent).toHaveBeenCalled());
    });
    expect(sent).toHaveBeenCalledWith(SIG, expect.objectContaining({ lastValidBlockHeight: 1234 }));
    expect(settled).not.toHaveBeenCalled();
    expect(result.current.state).toMatchObject({ step: 'sent', signature: SIG });
    const view = render(<TxFlowView flow={result.current} api={api} cluster="localnet" decimals={6} signer={signer} />);
    const step = screen.getByTestId('tx-sent');
    expect(step).toHaveTextContent(SIG);
    expect(within(step).getByText('Sent. Confirming: up to two minutes.')).toBeVisible();
    // The one thing not to do now is in view, with why under it.
    expectTold(step, 'Do not send it again', /If you leave or reload, this browser keeps a note of it/);
    expect(step).not.toHaveTextContent(/in your wallet/);
    expect(screen.getByRole('link', { name: /explorer/i })).toHaveAttribute('href', `https://explorer.test/tx/${SIG}`);
    expect(document.activeElement).toBe(step);
    // Reloading or closing the tab now asks first.
    const leave = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(leave);
    expect(leave.defaultPrevented).toBe(true);
    await act(async () => {
      release({ status: 'confirmed', signature: SIG, slot: 1 });
      await done;
    });
    view.unmount();
    expect(settled).toHaveBeenCalledWith({ status: 'confirmed', signature: SIG, slot: 1 }, expect.anything(), SIG);
    // Settled: leaving no longer asks.
    const after = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(after);
    expect(after.defaultPrevented).toBe(false);
  });

  it('a submit that throws AFTER the signature was known keeps that signature, so it can still be checked', async () => {
    const api = fakeApi({
      submitPrepared: vi.fn(async (_r, _s, _p, deps) => {
        deps?.onSent?.(SIG, 1234);
        throw new Error('socket closed');
      }),
    });
    const { result } = flowAt(api);
    await act(() => result.current.prepare(async () => ({ ok: true, prepared: prepared(buySummary()) })));
    await act(() => result.current.confirm(signer));
    expect(result.current.state).toMatchObject({ step: 'outcome', outcome: { status: 'unknown', signature: SIG } });
    expect(result.current.locked).toBe(true);
  });

  // UXR2: a stale review switched Sign off under the keyboard; focus fell to the page
  // and a screen reader heard nothing.
  it('a review going stale moves focus to an alert that says so', async () => {
    vi.useFakeTimers();
    const api = fakeApi();
    const { result } = flowAt(api);
    await act(() => result.current.prepare(async () => ({ ok: true, prepared: prepared(buySummary()) })));
    const view = render(<TxFlowView flow={result.current} api={api} cluster="localnet" decimals={6} signer={signer} />);
    screen.getByRole('button', { name: 'Sign in wallet' }).focus();
    act(() => {
      vi.advanceTimersByTime(REVIEW_TTL_MS + 1);
    });
    view.rerender(<TxFlowView flow={result.current} api={api} cluster="localnet" decimals={6} signer={signer} />);
    const alert = screen.getByRole('alert');
    expect(alert).toHaveTextContent(/too old to sign/);
    expect(document.activeElement).toBe(alert);
  });

  it('while the block height is read after Sign, a status line says so', async () => {
    let answer: (h: number) => void = () => undefined;
    const heightRpc = { getBlockHeight: vi.fn(() => new Promise<number>((r) => (answer = r))) } as unknown as WriteRpc;
    const api = fakeApi({ submitPrepared: vi.fn(async () => ({ status: 'confirmed' as const, signature: SIG, slot: 1 })) });
    const { result } = renderHook(() => useTxFlow(api, heightRpc));
    await act(() => result.current.prepare(async () => ({ ok: true, prepared: prepared(buySummary()) })));
    let done: Promise<unknown> = Promise.resolve();
    act(() => {
      done = result.current.confirm(signer);
    });
    render(<TxFlowView flow={result.current} api={api} cluster="localnet" decimals={6} signer={signer} />);
    expect(screen.getByRole('status')).toHaveTextContent('Checking the network before your wallet opens…');
    await act(async () => {
      answer(1_000);
      await done;
    });
  });

  // UXR2: Check again was switched off while checking, dropping focus to the page.
  it('Check again keeps focus while it checks, and does nothing on a second press', async () => {
    let answer: (o: TxOutcome) => void = () => undefined;
    const api = fakeApi({
      submitPrepared: vi.fn(async () => ({ status: 'unknown' as const, signature: SIG, message: 'slow' })),
      recheckOutcome: vi.fn(() => new Promise<TxOutcome>((r) => (answer = r))),
    });
    const { result } = flowAt(api);
    await act(() => result.current.prepare(async () => ({ ok: true, prepared: prepared(buySummary()) })));
    await act(() => result.current.confirm(signer));
    const view = render(<TxFlowView flow={result.current} api={api} cluster="localnet" decimals={6} signer={signer} />);
    const btn = screen.getByRole('button', { name: 'Check again' });
    btn.focus();
    act(() => {
      fireEvent.click(btn);
    });
    view.rerender(<TxFlowView flow={result.current} api={api} cluster="localnet" decimals={6} signer={signer} />);
    const during = screen.getByRole('button', { name: 'Check again' });
    expect(during).not.toBeDisabled();
    expect(during).toHaveAttribute('aria-disabled', 'true');
    expect(document.activeElement).toBe(during);
    expect(screen.getByTestId('tx-check-result')).toHaveTextContent('Checking the network…');
    fireEvent.click(during);
    expect(api.recheckOutcome).toHaveBeenCalledTimes(1);
    await act(async () => {
      answer({ status: 'unknown', signature: SIG, message: 'The network has no record of it yet. It may still be landing.' });
    });
    view.rerender(<TxFlowView flow={result.current} api={api} cluster="localnet" decimals={6} signer={signer} />);
    expect(screen.getByTestId('tx-check-result')).toHaveTextContent('Check 1: The network has no record of it yet.');
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Check again' }));
  });

  it('renders Check again from the outcome and wires it to recheck', async () => {
    const api = fakeApi({
      submitPrepared: vi.fn(async () => ({ status: 'unknown' as const, signature: SIG, message: 'slow' })),
      recheckOutcome: vi.fn(async () => ({ status: 'confirmed' as const, signature: SIG, slot: 9 })),
    });
    const { result, rerender } = flowAt(api);
    await act(() => result.current.prepare(async () => ({ ok: true, prepared: prepared(buySummary()) })));
    await act(() => result.current.confirm(signer));
    const view = render(<TxFlowView flow={result.current} api={api} cluster="localnet" decimals={6} signer={signer} />);
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Check again' }));
    });
    rerender();
    view.rerender(<TxFlowView flow={result.current} api={api} cluster="localnet" decimals={6} signer={signer} />);
    expect(screen.getByText(/Done\. The network confirmed it\./)).toBeInTheDocument();
  });
});

// ---------------------------------------------------------------------------
// A review left open past its blockhash. On a phone the review is two screens and a
// blockhash does not last long enough to read it, so Sign on a stale review builds it
// again on fresh reads: the same review goes to the wallet, a different one is shown first.
// ---------------------------------------------------------------------------

/** One of the transaction's own instructions (never compute budget), with its bytes. */
const ix = (data: number[], account: PublicKey = KEY(51)) =>
  new TransactionInstruction({
    programId: KEY(50),
    keys: [
      { pubkey: CREATOR, isSigner: true, isWritable: true },
      { pubkey: account, isSigner: false, isWritable: true },
    ],
    data: Buffer.from(data),
  });

/** Prepared for `payer` with `ixs` as its body: what sameToSign reads (the payer, the format, the body as prepared). */
function txOf(payer: PublicKey, ...ixs: TransactionInstruction[]): Partial<PreparedTx> {
  const tx = new Transaction();
  tx.feePayer = payer;
  if (ixs.length) tx.add(...ixs);
  return { payer, wire: { version: 'legacy', tx }, check: { body: serializeBody(ixs) } as PreparedTx['check'] };
}

type Buy = Extract<TxSummary, { kind: 'buy' }>;
const buyWith = (over: Partial<Buy>): TxSummary => ({ ...(buySummary() as Buy), ...over });

/** A transaction as prepared a second time: a newer blockhash, and whatever `over` changes. */
const again = (summary: TxSummary = buySummary(), over: Partial<PreparedTx> = {}) =>
  prepared(summary, { blockhash: '2'.repeat(32), lastValidBlockHeight: 5_000, ...over });

/** A build that answers with each prepared transaction in turn. */
function builds(...ps: PreparedTx[]) {
  const build = vi.fn<() => Promise<Prepared>>();
  for (const p of ps) build.mockResolvedValueOnce({ ok: true, prepared: p });
  return build;
}

const confirmedApi = (over: Partial<WriteApi> = {}) =>
  fakeApi({ submitPrepared: vi.fn(async () => ({ status: 'confirmed' as const, signature: SIG, slot: 1 })), ...over });

/** What each call handed the wallet. */
const signed = (api: WriteApi) => vi.mocked(api.submitPrepared).mock.calls.map((c) => c[2]);

/** A buy review's lines, as the view hands them to the flow: enough to tell two apart. */
const lines = (p: PreparedTx): ReviewText => {
  const s = p.summary;
  if (s.kind !== 'buy') throw new Error('kind');
  return {
    lines: [`You pay (at most): ${s.maxLamportsIn}`, `You receive at least: ${s.minTokensOut}`],
    market: [],
    warnings: [],
    fees: [`Priority fee: ${p.fees.priorityLamports}`],
    clock: [],
  };
};

/** Every line of a review, in the order of its groups. */
const allOf = (t: ReviewText) => [...t.lines, ...t.market, ...t.warnings, ...t.fees, ...t.clock];

const pastItsClock = () =>
  act(() => {
    vi.advanceTimersByTime(REVIEW_TTL_MS + 1);
  });

describe('a review left open past its blockhash', () => {
  it('Sign builds it again and, when nothing changed, the wallet gets the FRESH transaction', async () => {
    vi.useFakeTimers();
    const fresh = again();
    const build = builds(prepared(buySummary()), fresh);
    const api = confirmedApi();
    const settled = vi.fn();
    const { result } = renderHook(() => useTxFlow(api, rpc, settled));
    await act(() => result.current.prepare(build, { repeatable: true }));
    pastItsClock();
    // Read past its clock, and nothing is shut: the clock is read at the press.
    expect(result.current.state).toMatchObject({ step: 'review', expired: false, renewable: true });
    await act(() => result.current.confirm(signer, lines));
    expect(build).toHaveBeenCalledTimes(2);
    // The stale transaction never reaches the wallet: the one signed carries the newer blockhash.
    expect(signed(api)).toEqual([fresh]);
    expect(result.current.state).toMatchObject({ step: 'outcome', outcome: { status: 'confirmed' }, prepared: fresh });
    expect(settled).toHaveBeenCalledWith({ status: 'confirmed', signature: SIG, slot: 1 }, fresh, null);
  });

  it.each<[string, PreparedTx, string[], string[]]>([
    [
      'a lower minimum',
      again(buyWith({ minTokensOut: 2_900_000_000n }), txOf(CREATOR, ix([9]))),
      ['You receive at least: 2900000000'],
      ['You receive at least: 3000000000'],
    ],
    [
      'the same instructions under a fee that moved, and no cap it can be held to',
      again(buySummary(), { fees: { baseLamports: 5_000n, priorityLamports: 90_000n, priorityFeeRead: true, newAccountRentLamports: 2_039_280n } }),
      ['Priority fee: 90000'],
      ['Priority fee: 12000'],
    ],
    ['different instructions under a review that reads the same', again(buySummary(), txOf(CREATOR, ix([9]))), [], []],
    ['another wallet paying', again(buySummary(), txOf(KEY(60))), [], []],
  ])('built again with %s: the new review is shown with what reads differently, and nothing is signed unread', async (_what, fresh, now, gone) => {
    vi.useFakeTimers();
    const build = builds(prepared(buySummary()), fresh);
    const api = confirmedApi();
    const { result } = flowAt(api);
    await act(() => result.current.prepare(build, { repeatable: true }));
    pastItsClock();
    await act(() => result.current.confirm(signer, lines));
    expect(api.submitPrepared).not.toHaveBeenCalled();
    expect(result.current.state).toMatchObject({ step: 'review', prepared: fresh, expired: false, renewable: true, replaced: { n: 1, now, gone } });
    // It is a review like any other now: one more press signs it, and only it.
    await act(() => result.current.confirm(signer, lines));
    expect(build).toHaveBeenCalledTimes(2);
    expect(signed(api)).toEqual([fresh]);
  });

  it.each<[string, ((p: PreparedTx) => ReviewText) | undefined]>([
    ['is not given the review lines', undefined],
    [
      'cannot read the review lines',
      () => {
        throw new Error('no document');
      },
    ],
    // Two empty readings agree with each other and say nothing about the review.
    ['reads no lines at all', () => ({ lines: [], market: [], warnings: [], fees: [], clock: [] })],
  ])('a flow that %s never signs a rebuilt transaction unread', async (_what, read) => {
    vi.useFakeTimers();
    const fresh = again();
    const api = confirmedApi();
    const { result } = flowAt(api);
    await act(() => result.current.prepare(builds(prepared(buySummary()), fresh), { repeatable: true }));
    pastItsClock();
    await act(() => result.current.confirm(signer, read));
    expect(api.submitPrepared).not.toHaveBeenCalled();
    expect(result.current.state).toMatchObject({ step: 'review', prepared: fresh, expired: false, replaced: { n: 1, now: [], gone: [] } });
  });

  it.each<[string, () => Promise<Prepared>, Partial<TxOutcome>]>([
    [
      'is refused',
      async () => ({ ok: false, outcome: { status: 'not-sent', stage: 'simulate', message: 'The price moved past your limit.' } }),
      { status: 'not-sent', stage: 'simulate', message: 'The price moved past your limit.' },
    ],
    ['throws', async () => Promise.reject(new Error('boom')), { status: 'not-sent', stage: 'build' }],
  ])('a second build that %s is not-sent: nothing is signed, and the page reads the chain again', async (_what, second, outcome) => {
    vi.useFakeTimers();
    const build = builds(prepared(buySummary())).mockImplementationOnce(second);
    const api = confirmedApi();
    const settled = vi.fn();
    const { result } = renderHook(() => useTxFlow(api, rpc, settled));
    await act(() => result.current.prepare(build, { repeatable: true }));
    pastItsClock();
    await act(() => result.current.confirm(signer, lines));
    expect(api.submitPrepared).not.toHaveBeenCalled();
    expect(result.current.state).toMatchObject({ step: 'outcome', outcome, prepared: null });
    expect(settled).toHaveBeenCalledTimes(1);
    expect(settled.mock.calls[0]).toEqual([expect.objectContaining(outcome), null]);
  });

  // The launch: its build reads the door, asks the wallet for the upload and uploads.
  it('a build not marked repeatable is never run twice: its stale review still cannot be signed', async () => {
    vi.useFakeTimers();
    const build = builds(prepared(buySummary()), again());
    const api = confirmedApi();
    const { result } = flowAt(api);
    await act(() => result.current.prepare(build));
    pastItsClock();
    expect(result.current.state).toMatchObject({ step: 'review', expired: true });
    expect(result.current.state).not.toMatchObject({ renewable: true });
    await act(() => result.current.confirm(signer, lines));
    expect(build).toHaveBeenCalledTimes(1);
    expect(api.submitPrepared).not.toHaveBeenCalled();
  });

  // The fixture's lastValidBlockHeight is 1234; a rebuilt one's is 5,000.
  const nearlyOver = () => ({ getBlockHeight: vi.fn(async () => 1234 - 5) }) as unknown as WriteRpc;

  it('a Sign press that finds the block window nearly over builds it again in the same press', async () => {
    const fresh = again();
    const build = builds(prepared(buySummary()), fresh);
    const api = confirmedApi();
    const heightRpc = nearlyOver();
    const { result } = renderHook(() => useTxFlow(api, heightRpc));
    await act(() => result.current.prepare(build, { repeatable: true }));
    await act(() => result.current.confirm(signer, lines));
    expect(build).toHaveBeenCalledTimes(2);
    expect(signed(api)).toEqual([fresh]);
  });

  it('a rebuilt transaction whose own window is nearly over is not signed, and that press does not build a third', async () => {
    const fresh = again(buySummary(), { lastValidBlockHeight: 1240 });
    const build = builds(prepared(buySummary()), fresh, again());
    const api = confirmedApi();
    const heightRpc = nearlyOver();
    const { result } = renderHook(() => useTxFlow(api, heightRpc));
    await act(() => result.current.prepare(build, { repeatable: true }));
    await act(() => result.current.confirm(signer, lines));
    expect(build).toHaveBeenCalledTimes(2);
    expect(api.submitPrepared).not.toHaveBeenCalled();
    expect(result.current.state).toMatchObject({ step: 'review', prepared: fresh, expired: true, renewable: true });
    expect(result.current.state).not.toHaveProperty('replaced');
  });

  it('a rebuild that outlasts the review clock is not signed', async () => {
    vi.useFakeTimers();
    const fresh = again();
    const build = builds(prepared(buySummary())).mockImplementationOnce(async () => {
      vi.advanceTimersByTime(REVIEW_TTL_MS); // a build that hung on the network
      return { ok: true, prepared: fresh };
    });
    const api = confirmedApi();
    const { result } = flowAt(api);
    await act(() => result.current.prepare(build, { repeatable: true }));
    pastItsClock();
    await act(() => result.current.confirm(signer, lines));
    expect(api.submitPrepared).not.toHaveBeenCalled();
    expect(result.current.state).toMatchObject({ step: 'review', prepared: fresh, expired: true });
  });

  it('Start over while it is built again abandons the press: the wallet is never asked, and the flow is free', async () => {
    vi.useFakeTimers();
    let finish: (r: Prepared) => void = () => undefined;
    const build = builds(prepared(buySummary())).mockImplementationOnce(() => new Promise<Prepared>((r) => (finish = r)));
    const api = confirmedApi();
    const { result } = flowAt(api);
    await act(() => result.current.prepare(build, { repeatable: true }));
    pastItsClock();
    let done: Promise<unknown> = Promise.resolve();
    await act(async () => {
      done = result.current.confirm(signer, lines);
    });
    expect(result.current.state).toMatchObject({ step: 'review', expired: false, renewing: true });
    act(() => result.current.reset());
    expect(result.current.state).toEqual({ step: 'idle' });
    await act(async () => {
      finish({ ok: true, prepared: again() });
      await done;
    });
    expect(api.submitPrepared).not.toHaveBeenCalled();
    expect(result.current.state).toEqual({ step: 'idle' });
    await act(() => result.current.prepare(async () => ({ ok: true, prepared: prepared(buySummary()) })));
    expect(result.current.state).toMatchObject({ step: 'review', expired: false });
  });

  it.each<[string, Prepared]>([
    ['a refusal', { ok: false, outcome: { status: 'not-sent', stage: 'simulate', message: 'The price moved past your limit.' } }],
    ['a review that changed', { ok: true, prepared: again(buyWith({ minTokensOut: 2_900_000_000n }), txOf(CREATOR, ix([9]))) }],
  ])('Start over, then the abandoned build answers with %s: the flow stays closed and the page is told nothing', async (_what, answer) => {
    vi.useFakeTimers();
    let finish: (r: Prepared) => void = () => undefined;
    const build = builds(prepared(buySummary())).mockImplementationOnce(() => new Promise<Prepared>((r) => (finish = r)));
    const api = confirmedApi();
    const settled = vi.fn();
    const { result } = renderHook(() => useTxFlow(api, rpc, settled));
    await act(() => result.current.prepare(build, { repeatable: true }));
    pastItsClock();
    let done: Promise<unknown> = Promise.resolve();
    await act(async () => {
      done = result.current.confirm(signer, lines);
    });
    act(() => result.current.reset());
    await act(async () => {
      finish(answer);
      await done;
    });
    expect(result.current.state).toEqual({ step: 'idle' });
    expect(settled).not.toHaveBeenCalled();
    expect(api.submitPrepared).not.toHaveBeenCalled();
  });

  it('Start over while the rebuilt transaction waits on the block height: the wallet is never asked', async () => {
    vi.useFakeTimers();
    let answer: (h: number) => void = () => undefined;
    const heightRpc = { getBlockHeight: vi.fn(() => new Promise<number>((r) => (answer = r))) } as unknown as WriteRpc;
    const api = confirmedApi();
    const { result } = renderHook(() => useTxFlow(api, heightRpc));
    await act(() => result.current.prepare(builds(prepared(buySummary()), again()), { repeatable: true }));
    pastItsClock();
    let done: Promise<unknown> = Promise.resolve();
    await act(async () => {
      done = result.current.confirm(signer, lines);
    });
    expect(heightRpc.getBlockHeight).toHaveBeenCalledTimes(1);
    act(() => result.current.reset());
    await act(async () => {
      answer(1_000);
      await done;
    });
    expect(api.submitPrepared).not.toHaveBeenCalled();
    expect(result.current.state).toEqual({ step: 'idle' });
  });

  it('leaving the page while it is built again abandons the press: no wallet prompt for a review nobody is reading', async () => {
    vi.useFakeTimers();
    let finish: (r: Prepared) => void = () => undefined;
    const build = builds(prepared(buySummary())).mockImplementationOnce(() => new Promise<Prepared>((r) => (finish = r)));
    const api = confirmedApi();
    const { result, unmount } = flowAt(api);
    await act(() => result.current.prepare(build, { repeatable: true }));
    pastItsClock();
    let done: Promise<unknown> = Promise.resolve();
    await act(async () => {
      done = result.current.confirm(signer, lines);
    });
    unmount();
    await act(async () => {
      finish({ ok: true, prepared: again() });
      await done;
    });
    expect(api.submitPrepared).not.toHaveBeenCalled();
  });

  it('builds again once and sends once, however many times Sign is pressed on a stale review', async () => {
    vi.useFakeTimers();
    const fresh = again();
    const build = builds(prepared(buySummary()), fresh, again());
    const api = confirmedApi();
    const { result } = flowAt(api);
    await act(() => result.current.prepare(build, { repeatable: true }));
    pastItsClock();
    const confirm = result.current.confirm;
    let first: Promise<unknown> = Promise.resolve();
    await act(async () => {
      first = confirm(signer, lines);
      void confirm(signer, lines);
      void confirm(signer, lines);
      await first;
    });
    expect(build).toHaveBeenCalledTimes(2);
    expect(signed(api)).toEqual([fresh]);
  });
});

// The same, through the button a visitor presses and the review they read.
function Flow({ api, build, signWhenReady, at = rpc, who = signer }: { api: WriteApi; build: () => Promise<Prepared>; signWhenReady?: boolean; at?: WriteRpc; who?: TxSigner | null }) {
  const flow = useTxFlow(api, at);
  return (
    <>
      <button type="button" onClick={() => void flow.prepare(build, { repeatable: true })}>
        Review
      </button>
      <TxFlowView flow={flow} api={api} cluster="localnet" decimals={6} signer={who} signWhenReady={signWhenReady} />
    </>
  );
}

// Owner, 2026-11-19: "claiming yield from lps is 3 different clicks just to harvest".
describe('one press (signWhenReady): a claim goes to the wallet once its test run passes', () => {
  const press = async () => {
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Review' }));
    });
  };

  it('opens the wallet with no Sign press, once, and keeps the review on screen beside it', async () => {
    let answer: (o: TxOutcome) => void = () => undefined;
    const api = fakeApi({ submitPrepared: vi.fn(() => new Promise<TxOutcome>((r) => (answer = r))) });
    const first = prepared(buySummary());
    render(<Flow api={api} build={builds(first)} signWhenReady />);
    await press();
    await vi.waitFor(() => expect(api.submitPrepared).toHaveBeenCalledTimes(1));
    expect(signed(api)).toEqual([first]);
    expect(screen.queryByRole('button', { name: 'Sign in wallet' })).toBeNull();
    expect(screen.getByRole('status')).toHaveTextContent('Approve it in your wallet if it matches what is below.');
    expect(screen.getByTestId('tx-review')).toHaveTextContent('Test run passed');
    await act(async () => {
      answer({ status: 'confirmed', signature: SIG, slot: 1 });
    });
    expect(screen.getByText(/Done\. The network confirmed it\./)).toBeInTheDocument();
    expect(api.submitPrepared).toHaveBeenCalledTimes(1);
  });

  it('after Start over, the next press goes to the wallet again by itself', async () => {
    const api = fakeApi({ submitPrepared: vi.fn(async (): Promise<TxOutcome> => ({ status: 'not-sent', stage: 'sign', message: 'User rejected the request.' })) });
    render(<Flow api={api} build={builds(prepared(buySummary()), again())} signWhenReady />);
    await press();
    await vi.waitFor(() => expect(screen.getByTestId('tx-outcome')).toHaveAttribute('data-status', 'not-sent'));
    fireEvent.click(screen.getByRole('button', { name: 'Start over' }));
    await press();
    await vi.waitFor(() => expect(api.submitPrepared).toHaveBeenCalledTimes(2));
  });

  it('without it, nothing reaches the wallet until Sign in wallet is pressed', async () => {
    const api = confirmedApi();
    render(<Flow api={api} build={builds(prepared(buySummary()))} />);
    await press();
    expect(screen.getByRole('button', { name: 'Sign in wallet' })).toBeEnabled();
    expect(api.submitPrepared).not.toHaveBeenCalled();
  });

  it('with no wallet that can sign, it waits and says so', async () => {
    const api = confirmedApi();
    render(<Flow api={api} build={builds(prepared(buySummary()))} signWhenReady who={null} />);
    await press();
    expect(screen.getByText('Connect a wallet that can sign to continue.')).toBeInTheDocument();
    expect(api.submitPrepared).not.toHaveBeenCalled();
  });

  it('a review built again that reads differently is shown and waits for Sign in wallet', async () => {
    // The network is past the first build's blockhash, so the wallet's turn builds it again.
    const late = { getBlockHeight: async () => 1_234 } as unknown as WriteRpc;
    const fresh = again(buyWith({ minTokensOut: 2_900_000_000n }), { lastValidBlockHeight: 1_000_000 });
    const api = confirmedApi();
    render(<Flow api={api} build={builds(prepared(buySummary()), fresh)} signWhenReady at={late} />);
    await press();
    await vi.waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('1 line reads differently now:'));
    expect(api.submitPrepared).not.toHaveBeenCalled();
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Sign in wallet' }));
      await vi.waitFor(() => expect(api.submitPrepared).toHaveBeenCalled());
    });
    expect(signed(api)).toEqual([fresh]);
  });
});

// #1301 held a double tap's second tap on the Pools page when a press moved the screen; the
// swap, launcher and Range flows were left out. Cancel, Start over and the outcome's buttons
// take the flow back to its form: the button pressed is gone and the form is drawn where it
// was, so a double tap's second tap pressed what slid under the finger (often Review again).
describe('a double tap on a button that ends the flow presses nothing that appears under it', () => {
  const at = { clientX: 140, clientY: 320 };
  const tap = (el: HTMLElement) => {
    fireEvent.pointerDown(el, { ...at, pointerType: 'touch' });
    fireEvent.click(el, at);
  };

  it('Cancel on the review: the second tap does not open the review again', async () => {
    const build = builds(prepared(buySummary()), again());
    render(<Flow api={confirmedApi()} build={build} />);
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Review' }), { clientX: 10, clientY: 10 });
    });
    expect(build).toHaveBeenCalledTimes(1);
    await act(async () => tap(screen.getByRole('button', { name: 'Cancel' })));
    expect(screen.queryByRole('button', { name: 'Cancel' })).toBeNull();
    await act(async () => tap(screen.getByRole('button', { name: 'Review' })));
    expect(build).toHaveBeenCalledTimes(1);
  });

  it('Start over on an outcome: the second tap does not start the next review', async () => {
    const api = fakeApi({ submitPrepared: vi.fn(async (): Promise<TxOutcome> => ({ status: 'not-sent', stage: 'sign', message: 'User rejected the request.' })) });
    const build = builds(prepared(buySummary()), again());
    render(<Flow api={api} build={build} signWhenReady />);
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Review' }), { clientX: 10, clientY: 10 });
    });
    await vi.waitFor(() => expect(screen.getByTestId('tx-outcome')).toHaveAttribute('data-status', 'not-sent'));
    await act(async () => tap(screen.getByRole('button', { name: 'Start over' })));
    await act(async () => tap(screen.getByRole('button', { name: 'Review' })));
    expect(build).toHaveBeenCalledTimes(1);
  });
});

describe('the stale review on screen', () => {
  const openStale = async (api: WriteApi, build: () => Promise<Prepared>) => {
    vi.useFakeTimers();
    render(<Flow api={api} build={build} />);
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Review' }));
    });
    const sign = screen.getByRole('button', { name: 'Sign in wallet' });
    sign.focus();
    pastItsClock();
    return sign;
  };

  // Island, answer eighteen: a holder on a phone could not get a 1 SOL add signed, because
  // a three-screen review shut 30 seconds after Review. Reading time is never a failure.
  it('read past its clock, nothing on screen changes: Sign stays on, nothing says too old, and focus stays where it is', async () => {
    const sign = await openStale(fakeApi(), builds(prepared(buySummary())));
    expect(sign).toBeEnabled();
    expect(sign).not.toHaveAttribute('aria-disabled');
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent('Sign only if your wallet shows the same.');
    expect(document.body).not.toHaveTextContent(/too old/i);
    expect(document.activeElement).toBe(sign);
    expect(screen.getByRole('button', { name: 'Cancel' })).toBeInTheDocument();
  });

  it('Sign in wallet opens the wallet with the fresh transaction when every line reads the same', async () => {
    const fresh = again();
    const api = confirmedApi();
    const sign = await openStale(api, builds(prepared(buySummary()), fresh));
    await act(async () => {
      fireEvent.click(sign);
      await vi.waitFor(() => expect(api.submitPrepared).toHaveBeenCalled());
    });
    expect(signed(api)).toEqual([fresh]);
    expect(screen.getByText(/Done\. The network confirmed it\./)).toBeInTheDocument();
  });

  it('while it is built again, a status line says so and Sign in wallet keeps focus without acting twice', async () => {
    let finish: (r: Prepared) => void = () => undefined;
    const build = builds(prepared(buySummary())).mockImplementationOnce(() => new Promise<Prepared>((r) => (finish = r)));
    const api = confirmedApi();
    const sign = await openStale(api, build);
    await act(async () => {
      fireEvent.click(sign);
    });
    expect(screen.getByRole('status')).toHaveTextContent(
      'Getting fresh numbers. Your wallet opens unless something you would sign for has changed.',
    );
    expect(sign).not.toBeDisabled();
    expect(sign).toHaveAttribute('aria-disabled', 'true');
    expect(document.activeElement).toBe(sign);
    fireEvent.click(sign);
    expect(build).toHaveBeenCalledTimes(2);
    await act(async () => {
      finish({ ok: true, prepared: again() });
      await vi.waitFor(() => expect(api.submitPrepared).toHaveBeenCalled());
    });
  });

  it('a review that changed lists the lines that read differently beside Sign in wallet, takes focus there, and one more press signs it', async () => {
    const fresh = again(buyWith({ minTokensOut: 2_900_000_000n }), txOf(CREATOR, ix([9])));
    const api = confirmedApi();
    const sign = await openStale(api, builds(prepared(buySummary()), fresh));
    await act(async () => {
      fireEvent.click(sign);
    });
    const alert = screen.getByRole('alert');
    expect(alert).toHaveTextContent('Built again on fresh numbers. 1 line reads differently now:');
    expect(alert).toHaveTextContent('You receive at least: 2,900');
    expect(alert).toHaveTextContent('In place of:');
    expect(alert).toHaveTextContent('You receive at least: 3,000');
    expect(alert).toHaveTextContent('Nothing else changed.');
    expect(alert).not.toHaveTextContent('You pay (at most)');
    expect(document.activeElement).toBe(alert);
    // It sits with the buttons, after the review, so nobody scrolls back up to find it.
    expect(screen.getByTestId('tx-review').compareDocumentPosition(alert) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(api.submitPrepared).not.toHaveBeenCalled();
    // The review above is the new one, and it can be signed.
    expect(screen.getByText('You receive at least').nextElementSibling).toHaveTextContent('2,900');
    const signNew = screen.getByRole('button', { name: 'Sign in wallet' });
    expect(signNew).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Cancel' })).toBeInTheDocument();
    await act(async () => {
      fireEvent.click(signNew);
      await vi.waitFor(() => expect(api.submitPrepared).toHaveBeenCalled());
    });
    expect(signed(api)).toEqual([fresh]);
  });

  // The price can move while a review is read. A deposit built again that now carries a
  // warning it did not carry before must never go straight to the wallet.
  it('a deposit built again with a warning it did not have: the warning is listed as new, and nothing is signed unread', async () => {
    const NEW = 'Its price is 10.0% above the outside price. If you add now, whoever trades it back takes up to about 0.1% of what you add (about $0.11 per $100).';
    const first = lpDepositSummary(KEY(30), KEY(31));
    const fresh = again(lpDepositSummary(KEY(30), KEY(31), { warnings: [NEW] }));
    const api = confirmedApi();
    const sign = await openStale(api, builds(prepared(first), fresh));
    await act(async () => {
      fireEvent.click(sign);
    });
    const alert = screen.getByRole('alert');
    expect(alert).toHaveTextContent('Built again on fresh numbers. 1 line reads differently now:');
    // Whole, not its short line: what is new must be read before the next press.
    expect(within(alert).getByText(NEW)).toBeVisible();
    expect(api.submitPrepared).not.toHaveBeenCalled();
    // The new review has the warning at its head.
    expect(within(screen.getByTestId('tx-review-warnings')).getByText(NEW)).toBeInTheDocument();
  });

  it('different instructions under the same words: says to read it through again, and names no line', async () => {
    const api = confirmedApi();
    const sign = await openStale(api, builds(prepared(buySummary()), again(buySummary(), txOf(CREATOR, ix([9])))));
    await act(async () => {
      fireEvent.click(sign);
    });
    expect(screen.getByRole('alert')).toHaveTextContent(
      /^Built again on fresh numbers, and it may not be the same: read it through again before you sign\.$/,
    );
    expect(api.submitPrepared).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// Island, answer eighteen. A review built again at the press goes to the wallet unless
// something the holder would sign for changed: the transaction's own lines and bytes. A
// market line, or the network's fees, moving never shuts it, and what moved is shown while
// the wallet is open. Kept shut: a warning whose words are new, a price check that ran more
// than PRICE_RUN further off, and fee lines that moved for anything but the fees.
// ---------------------------------------------------------------------------

type Deposit = Extract<TxSummary, { kind: 'lp-deposit' }>;
const deposit = (over: Partial<Deposit> = {}) => lpDepositSummary(KEY(30), KEY(31), over);
const priced = (state: 'agrees' | 'disagrees', diff: number): Deposit['price'] => ({ state, pool: 0.01, reference: 0.01 / (1 + diff), against: 'outside', diff });
/** The builder's warning for a price that is off, with its figures: the gap, and what it costs (poolHealth.ts `gapCostFraction`). */
const offBy = (pct: string) => {
  const cost = gapCostFraction(1 + Number(pct) / 100, 1)! * 100;
  return `Its price is ${pct}% above the outside price. If you add now, whoever trades it back takes up to about ${cost.toPrecision(1)}% of what you add (about $${cost.toFixed(2)} per $100).`;
};
const offDeposit = (diff: number, loss: bigint) =>
  deposit({ price: priced('disagrees', diff), priceGap: { diff, lossQuote: loss }, warnings: [offBy((diff * 100).toFixed(1))] });
/** The cap every real prepare carries (intent.ts refuses a fee above it). */
const capAt = (maxPriorityLamports: bigint) => ({ check: { intent: { maxPriorityLamports } } as unknown as PreparedTx['check'] });
const CAP = capAt(1_000_000n);
/** The review's own lines, as TxFlowView hands them to the flow. */
const viewLines = (p: PreparedTx) => reviewLines(<TxReview prepared={p} decimals={6} display={(s) => s} />);

/** Review, read past its clock, then Sign: what the wallet was handed, and the state after. */
async function pressPastItsClock(first: PreparedTx, fresh: PreparedTx) {
  vi.useFakeTimers();
  const api = confirmedApi();
  const { result } = flowAt(api);
  await act(() => result.current.prepare(builds(first, fresh), { repeatable: true }));
  pastItsClock();
  await act(() => result.current.confirm(signer, viewLines));
  return { api, state: result.current.state };
}

describe('built again at the press: what shuts the wallet and what only moved', () => {
  it('the price check could move the review shut: the page warns at the same gap it lets run', () => {
    expect(PRICE_RUN).toBe(PRICE_TOLERANCE);
  });

  it.each<[string, TxSummary, TxSummary]>([
    ['a price check that moved, agreeing both times', deposit({ price: priced('agrees', 0.004) }), deposit({ price: priced('agrees', 0.009) })],
    ['a price check that crossed from above to below', deposit({ price: priced('agrees', 0.004) }), deposit({ price: priced('agrees', -0.003) })],
    ['a gap, its cost and its warning that moved their figures', offDeposit(0.04, 2_000_000n), offDeposit(0.046, 2_300_000n)],
  ])('%s: the wallet opens with the fresh transaction', async (_what, was, now) => {
    const fresh = again(now, CAP);
    const { api, state } = await pressPastItsClock(prepared(was, CAP), fresh);
    expect(signed(api)).toEqual([fresh]);
    expect(state).toMatchObject({ step: 'outcome', outcome: { status: 'confirmed' } });
  });

  it('a swap whose comparison with Jupiter moved: the wallet opens with the fresh transaction', async () => {
    const config = { address: KEY(42).toBase58(), index: 1, disableCreatePool: false, tradeFeeRate: 10_000n, protocolFeeRate: 160_000n, fundFeeRate: 0n, createPoolFee: 150_000_000n, creatorFeeRate: 0n, protocolOwner: 'a', fundOwner: 'b' };
    const swap = (jupiterOut: bigint): TxSummary => ({
      kind: 'venue-swap', pool: KEY(40), origin: 'standard', config, tokenMint: KEY(41), tokenDecimals: 6, coin: SOL_QUOTE, paysCoin: true,
      amountIn: 100_000_000n, minimumAmountOut: 9_753_945_691n,
      quoted: {
        poolAddress: KEY(40).toBase58(), outAmount: 9_802_960_494n, reserveIn: 1n, reserveOut: 1n, priceImpact: 0.0123, creatorFeeOnInput: true,
        result: { outputAmount: 9_802_960_494n, tradeFee: 1_000_000n, protocolFee: 0n, fundFee: 0n, creatorFee: 0n, newInputVaultAmount: 0n, newOutputVaultAmount: 0n },
      },
      aggregator: { kind: 'quoted', out: jupiterOut, when: 'now' }, unwrapsWsol: true, wsolHeldBefore: 0n, notices: [],
    });
    const fresh = again(swap(9_700_000_000n), CAP);
    const { api } = await pressPastItsClock(prepared(swap(9_705_901_480n), CAP), fresh);
    expect(signed(api)).toEqual([fresh]);
  });

  it("the network's fees moved alone, inside the page's cap: the wallet opens with the fresh transaction", async () => {
    const first = prepared(buySummary(), CAP);
    // 12,000 lamports of priority became 30,000: the SOL the test run moved shifts by exactly that.
    const fresh = again(buySummary(), {
      ...CAP,
      fees: { ...first.fees, priorityLamports: 30_000n },
      simulated: { ...first.simulated, signerLamportsDelta: first.simulated.signerLamportsDelta - 18_000n },
    });
    const { api } = await pressPastItsClock(first, fresh);
    expect(signed(api)).toEqual([fresh]);
  });

  // The fee lines are read at 0.0001 SOL: a priority fee that moved 100 lamports reads as it did,
  // so they hold although the SOL the test run moved, fees aside, shifted 50 lamports.
  it('a priority fee of 12,000 then 12,100 lamports: the fee lines read the same, and the wallet opens', async () => {
    const first = prepared(buySummary(), CAP);
    const fresh = again(buySummary(), {
      ...CAP,
      fees: { ...first.fees, priorityLamports: 12_100n },
      simulated: { ...first.simulated, signerLamportsDelta: first.simulated.signerLamportsDelta - 150n },
    });
    expect(viewLines(fresh).fees).toEqual(viewLines(first).fees);
    const { api } = await pressPastItsClock(first, fresh);
    expect(signed(api)).toEqual([fresh]);
  });

  it.each<[string, Partial<PreparedTx>, bigint]>([
    ['the SOL the test run moved shifted by more than the fees', { simulated: { signerLamportsDelta: -(SOL_1 / 10n) - 36_000n, tokenDeltas: [] } }, 1_000_000n],
    ["the priority fee is above the page's cap", { simulated: { signerLamportsDelta: -(SOL_1 / 10n) - 35_000n, tokenDeltas: [] } }, 20_000n],
  ])('fees that moved where %s: shut, and the fee lines are listed', async (_what, over, cap) => {
    const first = prepared(buySummary(), capAt(cap));
    const fresh = again(buySummary(), { ...capAt(cap), fees: { ...first.fees, priorityLamports: 30_000n }, ...over });
    const { api, state } = await pressPastItsClock(first, fresh);
    expect(api.submitPrepared).not.toHaveBeenCalled();
    expect(state).toMatchObject({ step: 'review', prepared: fresh, replaced: { n: 1 } });
    const now = state.step === 'review' ? (state.replaced?.now ?? []) : [];
    // The SOL test run prints to 0.0001 SOL, so a few thousand lamports leave its row as it was:
    // the check is on the lamports, and the row that reads differently is the priority fee's.
    expect(now).toEqual(['Priority fee: <0.0001 SOL (0.03% of this trade)']);
  });

  it('a price that went off since it was read: the new warning is listed and nothing is signed', async () => {
    const fresh = again(offDeposit(0.034, 1_700_000n), CAP);
    const { api, state } = await pressPastItsClock(prepared(deposit({ price: priced('agrees', 0.01) }), CAP), fresh);
    expect(api.submitPrepared).not.toHaveBeenCalled();
    const now = state.step === 'review' ? (state.replaced?.now ?? []) : [];
    expect(now).toContain(offBy('3.4'));
    // Shut, so every line that reads differently is listed, the rows that moved with it too.
    expect(now.some((l) => l.startsWith('Price check: 3.4% above'))).toBe(true);
  });

  it(`a price that ran more than ${PRICE_RUN * 100}% further off, its warning in the same words: shut, and the rows that moved are listed`, async () => {
    const fresh = again(offDeposit(0.08, 4_000_000n), CAP);
    const { api, state } = await pressPastItsClock(prepared(offDeposit(0.04, 2_000_000n), CAP), fresh);
    expect(api.submitPrepared).not.toHaveBeenCalled();
    const now = state.step === 'review' ? (state.replaced?.now ?? []) : [];
    expect(now.some((l) => l.startsWith('Price check: 8.0% above'))).toBe(true);
    expect(now.some((l) => l.startsWith('Estimated cost of that gap:'))).toBe(true);
  });

  it("one of the transaction's own lines changed beside a market move: nothing is signed, and every line that reads differently is listed", async () => {
    const fresh = again(deposit({ price: priced('agrees', 0.009), max: { quote: 102_000_000n, token: 10_100_000n } }), { ...CAP, ...txOf(CREATOR, ix([9])) });
    const { api, state } = await pressPastItsClock(prepared(deposit({ price: priced('agrees', 0.004) }), CAP), fresh);
    expect(api.submitPrepared).not.toHaveBeenCalled();
    expect(state).toMatchObject({
      step: 'review',
      replaced: {
        n: 1,
        now: [expect.stringMatching(/^At most: 0\.102 SOL/), expect.stringMatching(/^Price check: 0\.9% above/)],
        gone: [expect.stringMatching(/^At most: 0\.101 SOL/), expect.stringMatching(/^Price check: 0\.4% above/)],
      },
    });
  });

  // A range opening: its split line is one of the review's own; its price check runs like a deposit's.
  type RangeOpen = Extract<TxSummary, { kind: 'range-open' }>;
  const STRANGER = KEY(77).toBase58();
  const rangeOpen = (o: { protocol?: number; fund?: number; diff?: number; cost?: string } = {}): RangeOpen => ({
    kind: 'range-open', nftMint: KEY(50), max: { token: 5_000_000n, quote: 1_000_000n }, quoted: { token: 4_950_000n, quote: 990_000n },
    rentLamports: 7_000_000n, unwrapsWsol: true,
    notices: [],
    warnings: o.diff === undefined ? [] : [RANGE_COPY.priceOff(`${Number((Math.abs(o.diff) * 100).toFixed(1))}%`, 'below', o.cost ?? '0.002 SOL')],
    price: o.diff === undefined ? { state: 'agrees', pool: 0.0003, reference: 0.0003, diff: 0 } : { state: 'disagrees', pool: 0.0003, reference: 0.0003 / (1 + o.diff), diff: o.diff, lossQuote: 2_000_000n },
    poolLine: {
      feeCeiling: null,
      pool: KEY(51), tokenMint: KEY(52), tokenDecimals: 6, quote: SOL_QUOTE, tokenIsToken0: true, tradeFeeRate: 10_000, venueShareRate: 160_000,
      protocolFeeRate: o.protocol ?? 104_000, fundFeeRate: o.fund ?? 56_000, owner: PLATFORM_TREASURY_VAULT.toBase58(), fundOwner: STRANGER,
    },
    range: { tickLower: 0, tickUpper: 1200, minPrice: 0.0002, maxPrice: 0.0005, holds: 'both' },
  });

  it('a range tier whose split moved between its wallets (the same 16% in all): shut, and the new split is listed', async () => {
    const fresh = again(rangeOpen({ protocol: 56_000, fund: 104_000 }), CAP);
    const { api, state } = await pressPastItsClock(prepared(rangeOpen(), CAP), fresh);
    expect(api.submitPrepared).not.toHaveBeenCalled();
    expect(state).toMatchObject({ step: 'review', prepared: fresh, replaced: { n: 1 } });
    const now = state.step === 'review' ? (state.replaced?.now ?? []) : [];
    expect(now.some((l) => /5\.6% of each fee .* to the team’s vault/.test(l))).toBe(true);
  });

  it('a range swap whose tier’s split moved between its wallets (the same 16%): shut, never signed unread', async () => {
    const swap = (protocol: number, fund: number): TxSummary => ({
      kind: 'range-swap', poolLine: { ...rangeOpen({ protocol, fund }).poolLine }, paysCoin: true, amountIn: 100_000_000n, minimumAmountOut: 1_000_000n,
      quotedOut: 1_010_000n, bandsCrossed: 1, feeOnInput: true, aggregator: { kind: 'unreachable' }, unwrapsWsol: true, wsolHeldBefore: 0n, notices: [],
    });
    const fresh = again(swap(56_000, 104_000), CAP);
    const { api, state } = await pressPastItsClock(prepared(swap(104_000, 56_000), CAP), fresh);
    expect(api.submitPrepared).not.toHaveBeenCalled();
    expect(state).toMatchObject({ step: 'review', prepared: fresh });
  });

  // A collect of a running reward: the reward owed grows each second, and nothing else moves.
  const collectOf = (paid: bigint, held = 10n ** 12n, mint = KEY(54)): TxSummary => ({
    ...rangeOpen(),
    kind: 'range-remove', position: KEY(53), percent: 0, liquidity: 0n, min: { token: 0n, quote: 0n }, quoted: { token: 0n, quote: 0n },
    fees: { token: 0n, quote: 0n }, unwrapsWsol: true, notices: [],
    rewards: [{ mint, owed: paid, amount: paid < held ? paid : held, decimals: 6, feeOnTransfer: false }],
  }) as TxSummary;

  it('a collect whose running reward grew while it was read signs on the rebuild, and the reward is listed among what moved', async () => {
    const fresh = again(collectOf(52_200_000n), CAP);
    const { api } = await pressPastItsClock(prepared(collectOf(48_200_000n), CAP), fresh);
    expect(signed(api)).toEqual([fresh]);
    vi.useRealTimers();
    vi.useFakeTimers();
    const open = fakeApi({ submitPrepared: vi.fn(() => new Promise<TxOutcome>(() => undefined)) });
    render(<Flow api={open} build={builds(prepared(collectOf(48_200_000n), CAP), again(collectOf(52_200_000n), CAP))} />);
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Review' }));
    });
    pastItsClock();
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Sign in wallet' }));
      await vi.waitFor(() => expect(open.submitPrepared).toHaveBeenCalled());
    });
    const moved = screen.getByTestId('tx-moved');
    expect(moved).toHaveTextContent(`Rewards it pays: 52.2 Unknown token · ${KEY(54).toBase58()}`);
    expect(moved).toHaveTextContent(`Rewards it pays: 48.2 Unknown token · ${KEY(54).toBase58()}`);
  });

  it('a clock line that changed more than its numbers (another coin): shut', async () => {
    const fresh = again(collectOf(48_200_000n, 10n ** 12n, KEY(55)), CAP);
    const { api, state } = await pressPastItsClock(prepared(collectOf(48_200_000n), CAP), fresh);
    expect(api.submitPrepared).not.toHaveBeenCalled();
    expect(state).toMatchObject({ step: 'review', prepared: fresh, replaced: { n: 1 } });
  });

  it('a collect whose reward vault ran short since it was read: shut, and the new line is listed', async () => {
    const fresh = again(collectOf(52_200_000n, 50_000_000n), CAP);
    const { api, state } = await pressPastItsClock(prepared(collectOf(48_200_000n, 50_000_000n), CAP), fresh);
    expect(api.submitPrepared).not.toHaveBeenCalled();
    expect(state).toMatchObject({ step: 'review', prepared: fresh, replaced: { n: 1 } });
    const now = state.step === 'review' ? (state.replaced?.now ?? []) : [];
    expect(now.some((l) => /holds less of this reward than the position is owed, so it pays 50/.test(l))).toBe(true);
  });

  // Only the price gap differs here, over the same bytes: what the gap check alone decides.
  // A real rebuild of an opening always signs a fresh NFT key, so it is always shown again (next test).
  it('the price-gap check alone does not shut a range opening for a small move in the same words', async () => {
    const fresh = again(rangeOpen({ diff: -0.046, cost: '0.0023 SOL' }), CAP);
    const { api } = await pressPastItsClock(prepared(rangeOpen({ diff: -0.04 }), CAP), fresh);
    expect(signed(api)).toEqual([fresh]);
  });

  it('a range opening built again signs a fresh NFT key: never the same bytes, so the review is always shown again', async () => {
    const fresh = again(rangeOpen({ diff: -0.046, cost: '0.0023 SOL' }), { ...CAP, ...txOf(CREATOR, ix([9])) });
    const { api, state } = await pressPastItsClock(prepared(rangeOpen({ diff: -0.04 }), CAP), fresh);
    expect(api.submitPrepared).not.toHaveBeenCalled();
    expect(state).toMatchObject({ step: 'review', prepared: fresh });
  });

  it(`a range opening whose price ran more than ${PRICE_RUN * 100}% further off: shut`, async () => {
    const fresh = again(rangeOpen({ diff: -0.08, cost: '0.004 SOL' }), CAP);
    const { api, state } = await pressPastItsClock(prepared(rangeOpen({ diff: -0.04 }), CAP), fresh);
    expect(api.submitPrepared).not.toHaveBeenCalled();
    expect(state).toMatchObject({ step: 'review', prepared: fresh });
  });

  it('a market move over different instructions: shut, and the page says it cannot call it the same', async () => {
    const fresh = again(deposit({ price: priced('agrees', 0.009) }), { ...CAP, ...txOf(CREATOR, ix([9])) });
    const { api, state } = await pressPastItsClock(prepared(deposit({ price: priced('agrees', 0.004) }), CAP), fresh);
    expect(api.submitPrepared).not.toHaveBeenCalled();
    expect(state).toMatchObject({ step: 'review', replaced: { n: 1, now: [], gone: [] } });
  });

  it('while the wallet is open, what moved is listed under the waiting line', async () => {
    vi.useFakeTimers();
    const api = fakeApi({ submitPrepared: vi.fn(() => new Promise<TxOutcome>(() => undefined)) });
    const first = prepared(deposit({ price: priced('agrees', 0.004) }), CAP);
    const fresh = again(deposit({ price: priced('agrees', 0.009) }), CAP);
    render(<Flow api={api} build={builds(first, fresh)} />);
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Review' }));
    });
    pastItsClock();
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Sign in wallet' }));
      await vi.waitFor(() => expect(api.submitPrepared).toHaveBeenCalled());
    });
    expect(screen.getByRole('status')).toHaveTextContent('Approve it in your wallet.');
    const moved = screen.getByTestId('tx-moved');
    expect(moved).toHaveTextContent('Fresh numbers: only these moved, with the market, the fees or the clock:');
    expect(moved).toHaveTextContent('Price check: 0.9% above the outside price (Jupiter), read just now');
    expect(moved).toHaveTextContent('In place of:');
    expect(moved).toHaveTextContent('Price check: 0.4% above the outside price (Jupiter), read just now');
  });

  it('nothing moved: the waiting line stands alone', async () => {
    vi.useFakeTimers();
    const api = fakeApi({ submitPrepared: vi.fn(() => new Promise<TxOutcome>(() => undefined)) });
    render(<Flow api={api} build={builds(prepared(buySummary(), CAP), again(buySummary(), CAP))} />);
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Review' }));
    });
    pastItsClock();
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Sign in wallet' }));
      await vi.waitFor(() => expect(api.submitPrepared).toHaveBeenCalled());
    });
    expect(screen.queryByTestId('tx-moved')).not.toBeInTheDocument();
  });

  it('a rebuild the network outran says so, and the next press builds it again', async () => {
    vi.useFakeTimers();
    const api = confirmedApi();
    const last = again();
    const build = builds(prepared(buySummary())).mockImplementationOnce(async () => {
      vi.advanceTimersByTime(REVIEW_TTL_MS); // a build that hung on the network
      return { ok: true, prepared: again() };
    });
    build.mockResolvedValueOnce({ ok: true, prepared: last });
    render(<Flow api={api} build={build} />);
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Review' }));
    });
    pastItsClock();
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Sign in wallet' }));
    });
    expect(api.submitPrepared).not.toHaveBeenCalled();
    expect(screen.getByRole('status')).toHaveTextContent(
      'Your wallet did not open: the network moved on. Press again for fresh numbers.',
    );
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Sign in wallet' }));
      await vi.waitFor(() => expect(api.submitPrepared).toHaveBeenCalled());
    });
    expect(signed(api)).toEqual([last]);
  });
});

describe('the review, sorted by what can move each line', () => {
  it('a deposit: the price rows are market lines, its warnings are warnings, the fee rows and the SOL test run are fee lines', () => {
    const got = viewLines(prepared(offDeposit(0.04, 2_000_000n)));
    expect(got.market).toEqual(['Price check: 4.0% above the outside price (Jupiter), read just now. That is off by more than 3%.', 'Estimated cost of that gap: up to about 0.002 SOL of what you put in']);
    expect(got.warnings).toEqual([offBy('4.0')]);
    expect(got.fees).toEqual(['Test run: your SOL changes by: -0.1 SOL', 'Network fee: <0.0001 SOL', 'Priority fee: <0.0001 SOL (0.01% of this trade)']);
    expect(got.lines.some((l) => /^(Price check|Estimated cost|Network fee|Priority fee|Test run: your SOL)/.test(l))).toBe(false);
    expect(got.lines).toContain('At most: 0.101 SOL and 10.1 tokens');
  });

  it('a network fee and a priority fee are paid: from 0.0001 SOL up they read rounded up, 250,000 lamports as 0.0003 SOL', () => {
    const p = prepared(buySummary(), { fees: { baseLamports: 105_000n, priorityLamports: 250_000n, priorityFeeRead: true, newAccountRentLamports: 2_039_280n } });
    expect(viewLines(p).fees.filter((l) => /^(Network|Priority) fee:/.test(l))).toEqual(['Network fee: 0.0002 SOL', 'Priority fee: 0.0003 SOL (0.25% of this trade)']);
  });

  it('a fee that could not be read: its notice is a fee line', () => {
    const p = prepared(buySummary(), { fees: { baseLamports: 5_000n, priorityLamports: 0n, priorityFeeRead: false, newAccountRentLamports: 0n } });
    expect(viewLines(p).fees).toContain('The current fee level could not be read, so no priority fee is added. It may take longer to land.');
  });

  it('a mark this page does not know is a line of the transaction’s own', () => {
    const got = reviewLines(
      <div>
        <p data-review-line="toString">kept</p>
        <p data-review-line="market">moved</p>
      </div>,
    );
    expect(got).toEqual({ lines: ['kept'], market: ['moved'], warnings: [], fees: [], clock: [] });
  });
});

// What the flow compares is what a visitor reads: every piece of text on the review is
// in one of its lines, for every kind, so nothing on screen can change unseen. A folded
// line's few words are the one thing beside them: they stand for the whole sentence under
// them, which is a line, and never carry a figure that sentence does not.
describe('the review as lines', () => {
  it('a row is "label: value"; the heading and each notice are lines of their own', () => {
    const got = reviewLines(<TxReview prepared={prepared(buySummary())} decimals={6} display={(s) => s} />);
    expect(got.lines[0]).toBe('Review your buy');
    expect(got.lines).toContain('You pay (at most): 0.1 SOL');
    expect(got.lines).toContain('You receive at least: 3,000');
    expect(got.lines).toContain('Test run passed: the network ran this exact transaction without sending it.');
  });

  const create: TxSummary = {
    kind: 'create', mint: MINT_X, creator: CREATOR, name: 'A', symbol: 'AB', uri: 'https://x', decimals: 6, openingBuy: null,
    platformReserve: { amount: 36_900_000_000_000n, bps: 369n, recipient: KEY(4), treasuryToken: KEY(12) },
    treasuryAccountRent: 1_488_440n, plant: PLANT_SUMMARY,
  };
  const withWarnings = { tokenWarnings: [{ code: 'mint-authority' as const, text: 'Its creator can still mint more.' }], notices: ['An approved spender can move tokens.'] };
  // What the builder says must be read before signing: a price that is off, and its cost.
  const SAID = ['Its price is 10.0% above the outside price.', 'At these amounts, a move back to the outside price would take up to about 0.002 SOL of what you put in. That is an estimate.'];
  const offPrice = {
    ...withWarnings,
    warnings: SAID,
    priceGap: { diff: 0.1, lossQuote: 2_000_000n },
    price: { state: 'disagrees' as const, pool: 0.011, reference: 0.01, against: 'outside' as const, diff: 0.1 },
  };

  it.each<[string, TxSummary]>([
    ['buy', buySummary()],
    ['buy that fills the curve', buyWith({ fillsCurve: true, requestedLamports: SOL_1, priceImpactBps: 1_600n })],
    ['create', create],
    ['migrate', { kind: 'migrate', mint: CREATOR, pool: KEY(40) }],
    ['lp-deposit', lpDepositSummary(KEY(30), KEY(31), withWarnings)],
    ['lp-deposit with warnings', lpDepositSummary(KEY(30), KEY(31), offPrice)],
    ['lp-withdraw', lpWithdrawSummary(KEY(30), KEY(31), KEY(32), { all: true, notices: ['Swaps on this pool are switched off.'] })],
    ['lp-create', lpCreateSummary(KEY(30), KEY(31), { ...withWarnings, origin: 'other' })],
    ['lp-create with warnings', lpCreateSummary(KEY(30), KEY(31), { ...offPrice, origin: 'other' })],
  ])('%s: no text on the review is outside its lines, but the short name of one that is', (_kind, summary) => {
    const p = prepared(summary, {
      simulated: { signerLamportsDelta: -SOL_1, tokenDeltas: [{ mint: KEY(20), account: KEY(21), delta: 2_500_000n, role: 'token' }] },
    });
    const review = <TxReview prepared={p} decimals={6} display={(s) => s} />;
    const got = allOf(reviewLines(review));
    render(review);
    const walker = document.createTreeWalker(screen.getByTestId('tx-review'), NodeFilter.SHOW_TEXT);
    const texts: string[] = [];
    const shorts: Element[] = [];
    const drawers: string[] = [];
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      if (!n.textContent?.trim()) continue;
      const summaryOf = n.parentElement!.closest('summary');
      const short = n.parentElement!.closest('.tell-short');
      if (short && summaryOf) shorts.push(short);
      else if (summaryOf) drawers.push(n.textContent);
      else texts.push(n.textContent);
    }
    expect(texts.length).toBeGreaterThan(8);
    for (const t of texts) expect(got.some((l) => l.includes(t)), t).toBe(true);
    const squash = (s: string | null | undefined) => (s ?? '').replace(/\s+/g, ' ').trim();
    expect(shorts.length).toBeGreaterThan(0);
    for (const s of shorts) {
      const whole = squash(s.closest('.tell')!.querySelector('.tell-full')!.textContent);
      expect(got.some((l) => squash(l) === whole), whole).toBe(true);
      for (const figure of s.textContent!.match(/\d[\d.,]*%?/g) ?? []) expect(whole).toContain(figure);
    }
    // A drop-down's own name says what is in it, and nothing of this transaction.
    for (const d of drawers) expect(['Every detail', 'Fees and the test run']).toContain(d);
    expect(got.every((l) => l.trim() !== '')).toBe(true);
  });

  // The warnings are part of what is compared when a review is built again: a warning whose
  // words are new shuts the wallet; one whose figure moved is shown while it opens, never silent.
  it.each<[string, TxSummary]>([
    ['lp-deposit', lpDepositSummary(KEY(30), KEY(31), offPrice)],
    ['lp-create', lpCreateSummary(KEY(30), KEY(31), offPrice)],
  ])('%s: each warning is a line of its own, right under the heading, and the cost is a row', (_kind, summary) => {
    const got = reviewLines(<TxReview prepared={prepared(summary)} decimals={6} display={(s) => s} />);
    expect(got.warnings).toEqual(SAID);
    expect(got.market).toContain('Estimated cost of that gap: up to about 0.002 SOL of what you put in');
  });
});

// D27: one transaction can move three different tokens. Each test-run line is named
// for what it is and printed in that token's own decimals, never the page's.
describe('test-run lines, by what each account is', () => {
  it('a wrapped-SOL change prints in 9 decimals while the token has 6; a pool-share change is labelled "your pool shares"', async () => {
    const api = fakeApi();
    const { result } = flowAt(api);
    const p = prepared(buySummary(), {
      simulated: {
        signerLamportsDelta: -SOL_1,
        tokenDeltas: [
          { mint: KEY(20), account: KEY(21), delta: 2_500_000n, role: 'token' },
          { mint: KEY(22), account: KEY(23), delta: 1_500_000_000n, role: 'wsol', decimals: 9 },
          { mint: KEY(24), account: KEY(25), delta: -3_000_000_000n, role: 'lp', decimals: 9 },
        ],
      },
    });
    await act(() => result.current.prepare(async () => ({ ok: true, prepared: p })));
    render(<TxFlowView flow={result.current} api={api} cluster="localnet" decimals={6} signer={signer} />);
    const value = (label: string) => screen.getByText(label).nextElementSibling?.textContent;
    expect(value('Test run: your tokens change by')).toBe('+2.5');
    expect(value('Test run: your wrapped SOL changes by')).toBe('+1.5');
    expect(value('Test run: your pool shares change by')).toBe('-3');
  });

  it('a change with no role is still "your tokens", in the page’s decimals', async () => {
    const api = fakeApi();
    const { result } = flowAt(api);
    const p = prepared(buySummary(), {
      simulated: { signerLamportsDelta: -SOL_1, tokenDeltas: [{ mint: KEY(20), account: KEY(21), delta: 2_500_000n }] },
    });
    await act(() => result.current.prepare(async () => ({ ok: true, prepared: p })));
    render(<TxFlowView flow={result.current} api={api} cluster="localnet" decimals={6} signer={signer} />);
    expect(screen.getByText('Test run: your tokens change by').nextElementSibling?.textContent).toBe('+2.5');
  });
});

// D27: the 44px tap-target rule in index.css applies only below 768px, so an iPad
// (820px) got short buttons. Every button here carries the minimum itself.
describe('every button is at least 44px tall at every width', () => {
  const MIN_44 = /(^|\s)min-h-\[44px\](\s|$)/;
  const allTall = () => {
    const buttons = screen.getAllByRole('button');
    expect(buttons.length).toBeGreaterThan(0);
    for (const b of buttons) expect(b.className, b.textContent ?? '').toMatch(MIN_44);
  };

  it('Sign and Cancel are at least 44px tall at 820px (class assertion)', async () => {
    const api = fakeApi();
    const { result } = flowAt(api);
    await act(() => result.current.prepare(async () => ({ ok: true, prepared: prepared(buySummary()) })));
    render(<TxFlowView flow={result.current} api={api} cluster="localnet" decimals={6} signer={signer} />);
    expect(screen.getByRole('button', { name: 'Sign in wallet' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Cancel' })).toBeInTheDocument();
    allTall();
  });

  it('every outcome card button, in every state', () => {
    const states: TxOutcome[] = [
      { status: 'confirmed', signature: SIG, slot: 9 },
      { status: 'reverted', signature: SIG, program: 'cp-swap', code: 6005, message: 'moved' },
      { status: 'expired', signature: SIG, message: 'gone' },
      { status: 'unknown', signature: SIG, message: 'slow' },
      { status: 'unknown', signature: '', message: 'lost' },
      { status: 'not-sent', stage: 'build', message: 'no' },
    ];
    for (const o of states) {
      const view = outcome(o);
      allTall();
      view.unmount();
    }
  });
});

// Spec 4.5: adding and removing liquidity. Every row comes from the prepared
// transaction's summary (the maxima and minima were decoded from its bytes), so each
// value below is one the summary carries and no form could have supplied.
describe('liquidity reviews', () => {
  const config = {
    address: KEY(6).toBase58(), index: 1, disableCreatePool: false, tradeFeeRate: 2_500n, protocolFeeRate: 120_000n,
    fundFeeRate: 0n, createPoolFee: 0n, creatorFeeRate: 0n, protocolOwner: KEY(7).toBase58(), fundOwner: KEY(7).toBase58(),
  };
  const deposit = (over: Partial<Extract<TxSummary, { kind: 'lp-deposit' }>> = {}): TxSummary => ({
    kind: 'lp-deposit', pool: KEY(30), origin: 'standard', config, enableCreatorFee: false, tokenMint: KEY(31), tokenDecimals: 6, quote: SOL_QUOTE, quoteIsToken0: true,
    lpAmount: 123_456_789_012n, lpDecimals: 9,
    quoted: { quote: 2_000_000_000n, token: 5_000_000n }, max: { quote: 2_020_000_001n, token: 5_050_001n },
    limitedByBalance: 'none', sharePct: { before: 0, after: 12.5 },
    price: { state: 'agrees', pool: 1, reference: 1, against: 'outside', diff: -0.012 },
    tokenWarnings: [{ code: 'mint-authority', text: 'Its creator can still mint more.' }],
    unwrapsWsol: true, wsolHeldBefore: 0n, notices: ['An approved spender can move tokens.'], warnings: [], priceGap: null, ...over,
  });
  const withdraw = (over: Partial<Extract<TxSummary, { kind: 'lp-withdraw' }>> = {}): TxSummary => ({
    kind: 'lp-withdraw', pool: KEY(30), origin: 'launch-pool', config: null, tokenMint: KEY(31), tokenDecimals: 6, quote: SOL_QUOTE, quoteIsToken0: true,
    lpAccount: KEY(32), lpAmount: 250_000_000n, lpDecimals: 9, heldBefore: 1_000_000_000n, all: false, keep: 750_000_000n,
    quoted: { quote: 1_000_000_000n, token: 3_000_000n }, min: { quote: 990_000_001n, token: 2_970_001n },
    tokenAccount: KEY(33), tokenAccountRent: 2_074_080n, quoteAccount: null, unwrapsWsol: false, notices: ['Swaps on this pool are switched off.'], ...over,
  });
  const value = (label: string) => screen.getByText(label).nextElementSibling?.textContent;
  const review = async (summary: TxSummary) => {
    const api = fakeApi();
    const { result } = flowAt(api);
    await act(() => result.current.prepare(async () => ({ ok: true, prepared: prepared(summary) })));
    render(<TxFlowView flow={result.current} api={api} cluster="localnet" decimals={6} signer={signer} />);
  };

  it('adding: every row, from the prepared summary, bounds to the last digit', async () => {
    await review(deposit());
    expect(screen.getByRole('heading', { name: 'Review: add liquidity' })).toBeInTheDocument();
    expect(value('Pool')).toBe(KEY(30).toBase58());
    expect(value('Pool kind')).toBe('Standard address for fee tier 1');
    expect(value('Token (mint)')).toBe(KEY(31).toBase58());
    expect(value('Fee tier')).toBe('Tier 1: traders pay 0.25% a trade; LPs keep 0.220% of each trade, the venue 0.030%');
    expect(value('You put in about')).toBe('2 SOL and 5 tokens');
    expect(value('At most')).toBe('2.020000001 SOL and 5.050001 tokens');
    expect(value('You get')).toBe('123.456789012 pool shares, exactly');
    expect(value('Your share of the pool')).toBe('none → 12.50%');
    expect(value('Price check')).toBe('1.2% below the outside price (Jupiter), read just now');
    expect(value('Pool fee to add')).toBe('none');
    // How LPs earn and what the venue keeps is in view, with the amounts and the price; the rest is under "Every detail".
    expect(value('Each trade pays')).toBe('LPs 0.22%, the venue 0.03%');
    for (const label of ['Token (mint)', 'You put in about', 'At most', 'You get', 'Your share of the pool', 'Price check', 'Each trade pays']) expect(screen.getByText(label)).toBeVisible();
    const more = screen.getByTestId('tx-review-more');
    for (const label of ['Pool', 'Pool kind', 'Fee tier', 'Pool fee to add']) expect(more).toContainElement(screen.getByText(label));
    expectTold(screen.getByTestId('tx-review'), 'Creator can mint more', 'Its creator can still mint more.');
    expect(screen.getByText('An approved spender can move tokens.')).toBeVisible();
    expect(screen.getByText(/closed at the end, so anything not used comes back as plain SOL/)).toBeInTheDocument();
  });

  it('adding: a balance-limited side, an own-average price, a launch pool, unread fees and kept wrapped SOL', async () => {
    await review(
      deposit({
        limitedByBalance: 'token', origin: 'launch-pool', config: null,
        price: { state: 'agrees', pool: 1, reference: 1, against: 'own-average', diff: 0.021 },
        unwrapsWsol: false, wsolHeldBefore: 500_000_000n, tokenWarnings: [], notices: [],
      }),
    );
    expect(value('At most')).toBe('2.020000001 SOL and 5.050001 tokens (all the tokens you have)');
    expect(value('Pool kind')).toBe('Launch pool: opened by the launch program at graduation');
    expect(value('Fee tier')).toBe('not read');
    expect(value('Price check')).toBe('2.1% from its own average over the last 30 minutes');
    expect(screen.getByText(/You already hold 0\.5 wrapped SOL\. None of it is spent\. Up to 0\.020000001 SOL/)).toBeInTheDocument();
    // Nothing to warn of: no line in the warning tone, and fees that were not read are never shown as a share of 0.
    expect(screen.getByTestId('tx-review').querySelector('.tell[data-tone="warn"]')).toBeNull();
    // Fee settings that were not read are said, not left out: how the venue earns stays in view.
    expect(screen.getByText('Each trade pays').nextElementSibling).toHaveTextContent('not read');
  });

  it('adding to a launch pool nobody has traded yet', async () => {
    await review(deposit({ origin: 'launch-pool', price: { state: 'no-trades-yet', pool: 1 } }));
    expect(value('Price check')).toBe('nobody has traded since the launch program opened it');
  });

  // Owner ruling 2026-10-07: a brand-new launch pool (no route, under 24 minutes of trading)
  // takes a deposit, with a warning. The review says the warning first, and its price row
  // says the price was checked against nothing and why. It never reads as a check that passed.
  it('adding to a launch pool that has traded for under 24 minutes: the warning first, and the row says it was checked against nothing', async () => {
    await review(deposit({ origin: 'launch-pool', price: { state: 'too-new', pool: 1, historySecs: 120n }, warnings: [TOO_NEW_WARNING] }));
    expect(value('Price check')).toBe('not checked against anything: this pool has traded for under 24 minutes and Jupiter has no price for this token');
    expect(value('Price check')).toBe(`not checked against anything: ${TOO_NEW_WHY}`);
    const box = screen.getByTestId('tx-review-warnings');
    expect(toldWarnings(box)).toEqual([
      'This pool has traded for under 24 minutes and Jupiter has no price for this token, so its price was checked against nothing. If someone has just pushed it, a deposit now pays for that.',
    ]);
    expect(screen.getByRole('heading', { name: 'Review: add liquidity' })).toHaveAttribute('aria-describedby', box.id);
    // Nothing to compare with, so no gap and no cost row. A warning is not a stop: Sign is on.
    expect(screen.queryByText('Estimated cost of that gap')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Sign in wallet' })).toBeEnabled();
  });

  // M-1009-6: a launch pool whose price may have moved without a trade takes a deposit, with
  // a warning; the price row says what it was not checked against, never a check that passed.
  it.each([
    [
      { state: 'reserves-moved' as const, pool: 1 },
      'not checked against anything: nobody has traded in this pool, yet it holds more than its shares account for, and Jupiter has no price for this token',
      RESERVES_MOVED_WARNING,
    ],
    [
      { state: 'too-quiet' as const, pool: 1, reference: 1.01, diff: -0.0099 },
      'not checked against anything: this pool has had long gaps between trades over the last half hour, and Jupiter has no price for this token',
      TOO_QUIET_WARNING,
    ],
  ])('adding to a launch pool whose price may have moved without a trade (%o): the warning, and the row says it was checked against nothing', async (price, row, warning) => {
    await review(deposit({ origin: 'launch-pool', price, warnings: [warning] }));
    expect(value('Price check')).toBe(row);
    const box = screen.getByTestId('tx-review-warnings');
    expect(toldWarnings(box)).toEqual([warning]);
    expect(screen.queryByText('Estimated cost of that gap')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Sign in wallet' })).toBeEnabled();
  });

  // Owner ruling 2026-10-04 ("any token"): a deposit is built for a pool whose price is off,
  // or has no market price, or whose token copies a name or can be frozen. The builder puts
  // what must be read on the summary (`warnings`), and the review says every sentence of it
  // FIRST: before the rows, and so well above the Sign button.
  const GAP = 'Its price is 10.0% above the outside price. If you add now, whoever trades it back takes up to about 0.1% of what you add (about $0.11 per $100).';
  const COST = 'At these amounts, a move back to the outside price would take up to about 0.0045 SOL of what you put in. That is an estimate.';
  const COPY = 'It calls itself by a well-known token’s name but has a different mint, so it is not that token. If the copy turns out to be worth nothing, so is your share of this pool.';
  const off = (over: Partial<Extract<TxSummary, { kind: 'lp-deposit' }>> = {}) =>
    deposit({
      price: { state: 'disagrees', pool: 1.1, reference: 1, against: 'outside', diff: 0.1 },
      warnings: [COPY, GAP, COST],
      priceGap: { diff: 0.1, lossQuote: 4_500_000n },
      ...over,
    });

  it('adding with warnings: each is said first, its few words in view in the warning colour and the whole of it one press away', async () => {
    await review(off());
    const box = screen.getByTestId('tx-review-warnings');
    expect(toldWarnings(box)).toEqual([COPY, GAP, COST]);
    expectTold(box, 'Copies a well-known name', COPY);
    expectTold(box, 'Price 10.0% above market', GAP);
    expectTold(box, 'Could lose up to about 0.0045 SOL', COST);
    // First on the review: before its first row, and before the Sign button.
    const heading = screen.getByRole('heading', { name: 'Review: add liquidity' });
    expect(heading.nextElementSibling).toBe(box);
    const after = (el: Element) => box.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING;
    expect(after(screen.getByText('Pool'))).toBeTruthy();
    expect(after(screen.getByRole('button', { name: 'Sign in wallet' }))).toBeTruthy();
    // A screen reader lands on the heading: the warnings are what it is described by.
    expect(heading).toHaveAttribute('aria-describedby', box.id);
    // The token's own warnings keep their place, further down.
    expect(after(screen.getByText('Creator can mint more'))).toBeTruthy();
    // A warning is not a stop: Sign is on.
    expect(screen.getByRole('button', { name: 'Sign in wallet' })).toBeEnabled();
  });

  it('adding with warnings: the price row does not read as a check that passed, and the cost has its own row', async () => {
    await review(off());
    expect(value('Price check')).toBe('10.0% above the outside price (Jupiter), read just now. That is off by more than 3%.');
    expect(value('Estimated cost of that gap')).toBe('up to about 0.0045 SOL of what you put in');
    // The words follow the rule (poolHealth.ts): more than 3% apart is what "off" means.
    expect(PRICE_TOLERANCE).toBe(0.03);
  });

  it('adding below a launch pool’s own average: the row says which way, and that it is off', async () => {
    await review(off({ origin: 'launch-pool', price: { state: 'disagrees', pool: 0.8, reference: 1, against: 'own-average', diff: -0.2 }, priceGap: { diff: -0.2, lossQuote: 1n } }));
    expect(value('Price check')).toBe('20.0% below its own average over the last 30 minutes. That is off by more than 3%.');
    expect(value('Estimated cost of that gap')).toBe('up to about 0.000000001 SOL of what you put in');
  });

  it('a cost that could not be worked out is said as that, never as 0', async () => {
    const UNKNOWN = 'What a move back to the outside price would cost you at these amounts could not be worked out.';
    await review(off({ warnings: [GAP, UNKNOWN], priceGap: { diff: 0.1, lossQuote: null } }));
    expect(value('Estimated cost of that gap')).toBe('could not be worked out');
    expect(within(screen.getByTestId('tx-review-warnings')).getByText(UNKNOWN)).toBeInTheDocument();
    // No figure is put in its place anywhere on the review. (The gap's own warning says its
    // cost as a share of what goes in, which needs no amounts: that is not this figure, and
    // only that warning is taken out before looking.)
    expect(screen.getByTestId('tx-review').textContent!.split(GAP).join('')).not.toMatch(/up to about/);
  });

  it('adding to a pool with no market price: the row says it was checked against nothing', async () => {
    const NONE = 'Jupiter has no market price for this token, so this pool’s price was not checked against anything.';
    await review(deposit({ price: { state: 'no-market', of: 'token', pool: 1, detail: 'Jupiter has no route for this token' }, warnings: [NONE] }));
    expect(value('Price check')).toBe('not checked against anything: Jupiter has no market price for this token');
    // The same words as every other screen (poolHealth.ts `noPriceClause`).
    expect(value('Price check')).toBe(`not checked against anything: ${noPriceClause('token', SOL_QUOTE)}`);
    expect(within(screen.getByTestId('tx-review-warnings')).getByText(NONE)).toBeInTheDocument();
    // Nothing to compare with, so no gap and no cost row.
    expect(screen.queryByText('Estimated cost of that gap')).not.toBeInTheDocument();
  });

  it('with nothing to warn of, the review has no warnings box and its heading is described by nothing', async () => {
    await review(deposit());
    expect(screen.queryByTestId('tx-review-warnings')).not.toBeInTheDocument();
    expect(screen.queryByText('Estimated cost of that gap')).not.toBeInTheDocument();
    const heading = screen.getByRole('heading', { name: 'Review: add liquidity' });
    expect(heading).not.toHaveAttribute('aria-describedby');
    // The first thing under the heading is the first row, as before.
    expect(heading.nextElementSibling).toHaveTextContent(`Token (mint)${KEY(31).toBase58()}`);
  });

  // Taking liquidity out is never held up: a removal carries no warnings, and gets no box.
  it('removing: no warnings box, whatever the pool or its token is like', async () => {
    await review(withdraw());
    expect(screen.queryByTestId('tx-review-warnings')).not.toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Review: remove liquidity' })).not.toHaveAttribute('aria-describedby');
    expect(screen.queryByText('Estimated cost of that gap')).not.toBeInTheDocument();
  });

  it('removing: every row, from the prepared summary', async () => {
    await review(withdraw());
    expect(screen.getByRole('heading', { name: 'Review: remove liquidity' })).toBeInTheDocument();
    expect(value('Pool kind')).toBe('Launch pool: opened by the launch program at graduation');
    expect(value('Pool shares you give back')).toBe('0.25 (25.00% of yours)');
    expect(value('You get about')).toBe('1 SOL and 3 tokens');
    expect(value('You get at least')).toBe('0.990000001 SOL and 2.970001 tokens');
    expect(value('You keep')).toBe('0.75 pool shares');
    expect(value('The tokens arrive in')).toBe(`${KEY(33).toBase58()} (opened for you; its deposit of 0.00207408 SOL stays in that account)`);
    expect(value('The SOL arrives')).toBe('as wrapped SOL in the account you already hold');
    expect(value('Pool fee to take out')).toBe('none');
    expect(screen.getByText('Swaps on this pool are switched off.')).toBeInTheDocument();
    expect(screen.queryByText('This is all of your share in this pool.')).not.toBeInTheDocument();
  });

  it('removing all of it: nothing kept, an existing token account, plain SOL', async () => {
    await review(withdraw({ lpAmount: 1_000_000_000n, all: true, keep: 0n, tokenAccountRent: 0n, quoteAccount: null, unwrapsWsol: true, origin: 'other' }));
    expect(value('Pool kind')).toBe('Its own address');
    expect(value('Pool shares you give back')).toBe('1 (100.00% of yours)');
    expect(screen.getByText('This is all of your share in this pool.')).toBeInTheDocument();
    expect(value('You keep')).toBe('none in this pool');
    expect(value('The tokens arrive in')).toBe(KEY(33).toBase58());
    expect(value('The SOL arrives')).toBe('as plain SOL');
  });

  it('a new token account’s rent is called a deposit that stays in the account, for both kinds', async () => {
    await review(withdraw());
    expect(screen.getByText('One-time deposit for your new token account (it stays in that account)')).toBeInTheDocument();
    expect(screen.queryByText('One-time account rent')).not.toBeInTheDocument();
  });

  it('the priority fee is measured against the SOL side of the liquidity change', async () => {
    // 12,000 lamports of priority (the fixture) against 100,000 lamports quoted.
    await review(deposit({ quoted: { quote: 100_000n, token: 5_000_000n } }));
    expect(value('Priority fee')).toMatch(/\(12\.00% of this trade\)$/);
  });
});

describe('liquidity outcomes', () => {
  it('unknown is never "failed" for either kind; taking liquidity out again has its own warning', () => {
    for (const kind of ['lp-deposit', 'lp-withdraw'] as const) {
      const view = render(
        <TxOutcomeCard outcome={{ status: 'unknown', signature: SIG, message: 'slow' }} explorerUrl={null} onRecheck={vi.fn()} onReset={vi.fn()} rechecking={false} kind={kind} />,
      );
      const text = document.body.textContent ?? '';
      expect(text).not.toMatch(/fail/i);
      expect(text).toMatch(/Sent, not confirmed yet\. Do not retry until you check\./);
      if (kind === 'lp-withdraw') {
        expect(text).toContain(
          'It may still land. Taking liquidity out again now could take out more than you meant. Check again, or look it up on the explorer.',
        );
      } else {
        expect(text).toContain('It may still land. Sending again could make you pay twice. Check again, or look it up on the explorer.');
      }
      view.unmount();
    }
  });

  it('the flow tells the outcome card what was sent, so a withdrawal left unknown gets its warning', async () => {
    const api = fakeApi({ submitPrepared: vi.fn(async () => ({ status: 'unknown' as const, signature: SIG, message: 'slow' })) });
    const { result } = flowAt(api);
    const summary: TxSummary = {
      kind: 'lp-withdraw', pool: KEY(30), origin: 'standard', config: null, tokenMint: KEY(31), tokenDecimals: 6, quote: SOL_QUOTE, quoteIsToken0: true,
      lpAccount: KEY(32), lpAmount: 1n, lpDecimals: 9, heldBefore: 1n, all: true, keep: 0n, quoted: { quote: 1n, token: 1n },
      min: { quote: 1n, token: 1n }, tokenAccount: KEY(33), tokenAccountRent: 0n, quoteAccount: null, unwrapsWsol: true, notices: [],
    };
    await act(() => result.current.prepare(async () => ({ ok: true, prepared: prepared(summary) })));
    await act(() => result.current.confirm(signer));
    render(<TxFlowView flow={result.current} api={api} cluster="localnet" decimals={6} signer={signer} />);
    expect(document.body.textContent).toContain('Taking liquidity out again now could take out more than you meant.');
    expect(document.body.textContent).not.toMatch(/fail/i);
  });
});

// Opening a pool (spec 4.4). Every row comes from the prepared transaction, never from
// what the panel was typed into; the fee account's test-run line and the rent line are
// said for an opening; and an opening left unknown warns about a second pool.
describe('opening a pool: the review', () => {
  const config = {
    address: KEY(6).toBase58(), index: 1, disableCreatePool: false, tradeFeeRate: 10_000n, protocolFeeRate: 160_000n,
    fundFeeRate: 0n, createPoolFee: 150_000_000n, creatorFeeRate: 0n, protocolOwner: KEY(7).toBase58(), fundOwner: KEY(7).toBase58(),
  };
  const create = (over: Partial<Extract<TxSummary, { kind: 'lp-create' }>> = {}): TxSummary => ({
    kind: 'lp-create', pool: KEY(40), origin: 'standard', config, tokenMint: KEY(41), tokenDecimals: 6, quote: SOL_QUOTE, quoteIsToken0: true,
    put: { quote: 1_000_000_000n, token: 5_000_000n },
    supply: 70_710_678n, lpAmount: 70_710_578n, lpDecimals: 9,
    locked: { quote: 1_414n, token: 7n },
    createFee: 150_000_000n, feeReceiver: KEY(8),
    rents: { neverRefunded: 40_000_000n, lpAccount: 2_039_280n },
    nameRecord: { rent: 3_733_800n, metaplexFee: 10_000_000n },
    price: { state: 'agrees', pool: 0.2, reference: 0.195, against: 'outside', diff: 0.2 / 0.195 - 1 },
    tokenWarnings: [{ code: 'mint-authority', text: 'Its creator can still mint more.' }],
    unwrapsWsol: true, wsolHeldBefore: 0n, notices: ['A spender is approved on your token account.'], warnings: [], priceGap: null, ...over,
  });
  const value = (label: string) => screen.getByText(label).nextElementSibling?.textContent;
  const review = async (summary: TxSummary, over: Partial<PreparedTx> = {}) => {
    const api = fakeApi();
    const { result } = flowAt(api);
    await act(() => result.current.prepare(async () => ({ ok: true, prepared: prepared(summary, over) })));
    render(<TxFlowView flow={result.current} api={api} cluster="localnet" decimals={6} signer={signer} />);
  };

  it('every row, from the prepared summary', async () => {
    await review(create());
    expect(screen.getByRole('heading', { name: 'Review: open a pool' })).toBeInTheDocument();
    expect(value('Pool')).toBe(KEY(40).toBase58());
    expect(value('Pool kind')).toBe('Standard address for fee tier 1');
    expect(value('Token (mint)')).toBe(KEY(41).toBase58());
    expect(value('Fee tier')).toMatch(/^Tier 1: traders pay 1% a trade; LPs keep \d+\.\d{3}% of each trade, the venue \d+\.\d{3}%$/);
    expect(value('You put in')).toBe('1 SOL and 5 tokens');
    expect(value('Opening price')).toBe('1 token = 0.2 SOL, 2.6% above the market');
    expect(value('Market price')).toBe('0.195 SOL (Jupiter, read just now)');
    expect(value('Opens for trading')).toBe('At once (one second after it lands)');
    expect(value('Fee to open the pool')).toBe("0.15 SOL, to the team's vault, not refundable");
    expect(value("Fee account of the team's vault")).toBe(KEY(8).toBase58());
    expect(value('Account deposits that never come back')).toBe('0.04 SOL');
    // How the money moves: what the opener pays and never gets back, and whose fee part of it is.
    expect(value('Name record of the pool share')).toBe("0.0137338 SOL, never returned (0.01 SOL is Metaplex's fee)");
    expect(value('Your pool-share account')).toBe('0.00203928 SOL, back if you close it later');
    expect(value('You get')).toBe('0.070710578 pool shares');
    expect(value('Locked in the pool forever')).toMatch(/^0\.0000001 pool shares, worth about .+ SOL and .+ tokens$/);
    expect(value('Your share of the pool')).toBe('100.00%');
    // In view: what goes in, the price, what opening costs in all and how the pool pays; the parts of that cost are under "Every detail".
    expect(value('Costs to open')).toBe('0.2058 SOL, not refundable');
    expect(value('Each trade pays')).toMatch(/^LPs [\d.]+%, the venue [\d.]+%$/);
    for (const label of ['You put in', 'Opening price', 'Costs to open', 'Your share of the pool', 'Each trade pays']) expect(screen.getByText(label)).toBeVisible();
    const more = screen.getByTestId('tx-review-more');
    for (const label of ['Token (mint)', 'Pool', 'Market price', 'Fee to open the pool', 'Account deposits that never come back', 'Name record of the pool share', 'Locked in the pool forever']) expect(more).toContainElement(screen.getByText(label));
    expectTold(
      screen.getByTestId('tx-review'),
      'Creator can mint more',
      'Its creator can still mint more. Whoever holds that mint authority can make new tokens at any time and sell them into your pool for its SOL.',
    );
    expect(screen.getByText('A spender is approved on your token account.')).toBeVisible();
    // Wrapped SOL is named only when the wallet already holds some (the next test).
    expect(screen.queryByText(/wrapped SOL/)).not.toBeInTheDocument();
    expect(screen.queryByText(/needs a second signature/)).not.toBeInTheDocument();
  });

  it('a pool at its own address says so, and names the second signature', async () => {
    await review(create({ origin: 'other', tokenWarnings: [], notices: [], unwrapsWsol: false, wsolHeldBefore: 500_000_000n }));
    expect(value('Pool kind')).toBe('Its own address: the standard address is taken, so this pool gets a new address made in this browser');
    expect(
      screen.getByText(/Your wallet will show that this transaction needs a second signature\. That is the new pool's own address: this page signs it after you, then forgets the key\./),
    ).toBeInTheDocument();
    expect(screen.getByText('Your wallet will show a second signature')).toBeVisible();
    expect(screen.getByText('You already hold 0.5 wrapped SOL. None of it is spent.')).toBeInTheDocument();
    expect(Array.from(screen.getByTestId('tx-review').querySelectorAll('.tell[data-tone="warn"] .tell-short')).map((t) => t.textContent)).toEqual(['Your wallet will show a second signature']);
  });

  it("the deposit line says only the share account's comes back, and the fee account's line names the vault", async () => {
    await review(create(), {
      simulated: {
        signerLamportsDelta: -1_192_039_280n,
        tokenDeltas: [{ mint: KEY(9), account: KEY(8), delta: 150_000_000n, role: 'treasury', decimals: 9 }],
      },
    });
    expect(screen.getByText("One-time deposits (only your share account's comes back)")).toBeInTheDocument();
    expect(screen.queryByText('One-time account rent')).not.toBeInTheDocument();
    expect(value("Test run: the team's vault gains, in SOL (the fee, plus any already there)")).toBe('+0.15');
    expect(screen.queryByText('Test run: the platform treasury receives')).not.toBeInTheDocument();
  });

  it('the priority fee is measured against the SOL put in', async () => {
    // 12,000 lamports of priority (the fixture) against 100,000 lamports put in.
    await review(create({ put: { quote: 100_000n, token: 5_000_000n } }));
    expect(value('Priority fee')).toMatch(/\(12\.00% of this trade\)$/);
  });

  // Owner ruling 2026-10-04: a pool may open at a price that is off the market, or with no
  // market price at all. Neither is a check that passed, and the review says which it is.
  it('an opening price that is off the market: the warnings first, the row says it is off, and the cost has its own row', async () => {
    const OFF = 'Your opening price is 50.0% above the market price (Jupiter). The first trades would move it to the market price, at your cost.';
    const COST = 'At these amounts, a move back to the market price would take up to about 0.0334 SOL of what you put in. That is an estimate.';
    await review(
      create({
        price: { state: 'disagrees', pool: 0.3, reference: 0.2, against: 'outside', diff: 0.5 },
        warnings: [OFF, COST],
        priceGap: { diff: 0.5, lossQuote: 33_400_000n },
      }),
    );
    const box = screen.getByTestId('tx-review-warnings');
    expect(toldWarnings(box)).toEqual([OFF, COST]);
    expectTold(box, 'Opening 50.0% above market', OFF);
    const heading = screen.getByRole('heading', { name: 'Review: open a pool' });
    expect(heading.nextElementSibling).toBe(box);
    expect(heading).toHaveAttribute('aria-describedby', box.id);
    expect(box.compareDocumentPosition(screen.getByRole('button', { name: 'Sign in wallet' })) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(value('Opening price')).toBe('1 token = 0.3 SOL, 50.0% above the market. That is off by more than 3%.');
    expect(value('Market price')).toBe('0.2 SOL (Jupiter, read just now)');
    expect(value('Estimated cost of that gap')).toBe('up to about 0.0334 SOL of what you put in');
    expect(screen.getByRole('button', { name: 'Sign in wallet' })).toBeEnabled();
  });

  it('an opening with no market price: the opening price is still said, and that nothing checks it', async () => {
    const ALONE = 'Jupiter has no market price for this token, so there is nothing to compare your opening price with.';
    await review(create({ price: { state: 'no-market', of: 'token', pool: 0.2, detail: 'Jupiter has no route for this token' }, warnings: [ALONE] }));
    expect(value('Opening price')).toBe('1 token = 0.2 SOL. No market price: you set it');
    expect(screen.queryByText('Market price')).not.toBeInTheDocument();
    expect(within(screen.getByTestId('tx-review-warnings')).getByText(ALONE)).toBeInTheDocument();
    expect(screen.queryByText('Estimated cost of that gap')).not.toBeInTheDocument();
  });

  it('an opening cost that could not be worked out is said as that, never as 0', async () => {
    await review(create({ price: { state: 'disagrees', pool: 0.3, reference: 0.2, against: 'outside', diff: 0.5 }, warnings: ['x'], priceGap: { diff: 0.5, lossQuote: null } }));
    expect(value('Estimated cost of that gap')).toBe('could not be worked out');
  });

  it('with nothing to warn of, an opening has no warnings box and no cost row', async () => {
    await review(create());
    expect(screen.queryByTestId('tx-review-warnings')).not.toBeInTheDocument();
    expect(screen.queryByText('Estimated cost of that gap')).not.toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Review: open a pool' })).not.toHaveAttribute('aria-describedby');
  });
});

describe('opening a pool: the outcome', () => {
  it('unknown warns about a second pool and a second fee, and never says failed', () => {
    render(
      <TxOutcomeCard outcome={{ status: 'unknown', signature: SIG, message: 'slow' }} explorerUrl={null} onRecheck={vi.fn()} onReset={vi.fn()} rechecking={false} kind="lp-create" />,
    );
    const text = document.body.textContent ?? '';
    expect(text).toContain(
      'It may still land. Opening a pool again now could open a second pool and pay the fee to open twice. Check again, or look it up on the explorer.',
    );
    expect(text).not.toContain('Sending again could make you pay twice.');
    expect(text).not.toMatch(/fail/i);
  });
});

// B review person-5: on the review a person reads before signing, a sentence breaks only
// between words; only an address row (Pool, Token) may break anywhere.
describe('opening a pool: the review wraps sentences between words', () => {
  it('every prose row is mono={false}; the address rows stay mono', async () => {
    const config = {
      address: KEY(6).toBase58(), index: 1, disableCreatePool: false, tradeFeeRate: 10_000n, protocolFeeRate: 160_000n,
      fundFeeRate: 0n, createPoolFee: 150_000_000n, creatorFeeRate: 0n, protocolOwner: KEY(7).toBase58(), fundOwner: KEY(7).toBase58(),
    };
    const summary: TxSummary = {
      kind: 'lp-create', pool: KEY(40), origin: 'standard', config, tokenMint: KEY(41), tokenDecimals: 6, quote: SOL_QUOTE, quoteIsToken0: true,
      put: { quote: 1_000_000_000n, token: 5_000_000n }, supply: 70_710_678n, lpAmount: 70_710_578n, lpDecimals: 9,
      locked: { quote: 1_414n, token: 7n }, createFee: 150_000_000n, feeReceiver: KEY(8),
      rents: { neverRefunded: 40_000_000n, lpAccount: 2_039_280n },
      nameRecord: { rent: 3_733_800n, metaplexFee: 10_000_000n },
      price: { state: 'agrees', pool: 0.2, reference: 0.195, against: 'outside', diff: 0.2 / 0.195 - 1 },
      tokenWarnings: [], unwrapsWsol: true, wsolHeldBefore: 0n, notices: [], warnings: [], priceGap: null,
    };
    const api = fakeApi();
    const { result } = renderHook(() => useTxFlow(api, rpc));
    await act(() => result.current.prepare(async () => ({ ok: true, prepared: prepared(summary) })));
    render(<TxFlowView flow={result.current} api={api} cluster="localnet" decimals={6} signer={signer} />);
    const valueOf = (label: string) => screen.getByText(label).nextElementSibling as HTMLElement;
    for (const label of [
      'You put in',
      'Fee to open the pool',
      'Account deposits that never come back',
      'Name record of the pool share',
      'Your pool-share account',
      'You get',
      'Locked in the pool forever',
      'Your share of the pool',
    ]) {
      expect(valueOf(label).className, label).not.toMatch(/break-all/);
    }
    for (const label of ['Pool', 'Token (mint)']) expect(valueOf(label).className, label).toMatch(/break-all/);
  });
});

// HOLD THE FLOOR: a held Sign starts a pour under the thumb. A press that ends with the wallet never asked (the
// review built again and reading differently, or too old to sign) must settle it, as a press let go early does.
describe('a held Sign that never reached the wallet', () => {
  it('confirm says so: false for a review built again that reads differently, true once one is signed', async () => {
    vi.useFakeTimers();
    const api = confirmedApi();
    const { result } = flowAt(api);
    await act(() => result.current.prepare(builds(prepared(buySummary()), again(buyWith({ minTokensOut: 2_900_000_000n }), txOf(CREATOR, ix([9])))), { repeatable: true }));
    pastItsClock();
    let reached: boolean | undefined;
    await act(async () => {
      reached = await result.current.confirm(signer, lines);
    });
    expect(api.submitPrepared).not.toHaveBeenCalled();
    expect(reached).toBe(false);
    await act(async () => {
      reached = await result.current.confirm(signer, lines);
    });
    expect(api.submitPrepared).toHaveBeenCalledTimes(1);
    expect(reached).toBe(true);
  });

  it('an earlier press that ends late (Start over during its rebuild) never settles the press after it', async () => {
    const api = fakeApi();
    const { result } = flowAt(api);
    await act(() => result.current.prepare(async () => ({ ok: true, prepared: prepared(buySummary()) })));
    const answers: ((reached: boolean) => void)[] = [];
    const confirm = vi.fn(() => new Promise<boolean>((r) => answers.push(r)));
    const reviewing = { ...result.current, confirm };
    const idle = { ...result.current, state: { step: 'idle' as const }, confirm };
    const onPress = vi.fn();
    const view = (flow: typeof reviewing) => <TxFlowView flow={flow} api={api} cluster="localnet" decimals={6} signer={signer} hold={{ label: 'Hold the floor', onPress }} />;
    const { rerender } = render(view(reviewing));
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'requestAnimationFrame', 'cancelAnimationFrame', 'performance', 'Date'] });
    const press = () => {
      const go = screen.getByRole('button', { name: 'Hold the floor' });
      act(() => void fireEvent.pointerDown(go, { button: 0, pointerId: 1 }));
      act(() => void vi.advanceTimersByTime(1_020));
      act(() => void fireEvent.pointerUp(go, { button: 0, pointerId: 1 }));
    };
    press();
    // Start over: the review goes, and a new one comes while the first press's rebuild is still out.
    rerender(view(idle));
    rerender(view(reviewing));
    act(() => void vi.advanceTimersByTime(2_000));
    press();
    expect(confirm).toHaveBeenCalledTimes(2);
    onPress.mockClear();
    await act(async () => {
      answers[0]!(false);
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(onPress).not.toHaveBeenCalled();
    await act(async () => {
      answers[1]!(false);
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(onPress.mock.calls.map((c) => c[0])).toEqual(['abort']);
  });

  it('a press still being held when the earlier one ends late is not settled by it', async () => {
    const api = fakeApi();
    const { result } = flowAt(api);
    await act(() => result.current.prepare(async () => ({ ok: true, prepared: prepared(buySummary()) })));
    const answers: ((reached: boolean) => void)[] = [];
    const confirm = vi.fn(() => new Promise<boolean>((r) => answers.push(r)));
    const reviewing = { ...result.current, confirm };
    const idle = { ...result.current, state: { step: 'idle' as const }, confirm };
    const onPress = vi.fn();
    const view = (flow: typeof reviewing) => <TxFlowView flow={flow} api={api} cluster="localnet" decimals={6} signer={signer} hold={{ label: 'Hold the floor', onPress }} />;
    const { rerender } = render(view(reviewing));
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'requestAnimationFrame', 'cancelAnimationFrame', 'performance', 'Date'] });
    let go = screen.getByRole('button', { name: 'Hold the floor' });
    act(() => void fireEvent.pointerDown(go, { button: 0, pointerId: 1 }));
    act(() => void vi.advanceTimersByTime(1_020));
    act(() => void fireEvent.pointerUp(go, { button: 0, pointerId: 1 }));
    rerender(view(idle));
    rerender(view(reviewing));
    act(() => void vi.advanceTimersByTime(2_000));
    // The next press has begun, and is still held, when the first one's rebuild comes back. As it begins, the first
    // press, still unanswered, is settled: the new press pours its own.
    go = screen.getByRole('button', { name: 'Hold the floor' });
    onPress.mockClear();
    act(() => void fireEvent.pointerDown(go, { button: 0, pointerId: 1 }));
    act(() => void vi.advanceTimersByTime(300));
    expect(onPress.mock.calls.map((c) => c[0])).toEqual(['abort', 'begin']);
    onPress.mockClear();
    await act(async () => {
      answers[0]!(false);
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(onPress).not.toHaveBeenCalled();
  });

  it('a held review that leaves the screen before its press is answered settles that press as it goes, and says nothing after', async () => {
    const api = fakeApi();
    const { result } = flowAt(api);
    await act(() => result.current.prepare(async () => ({ ok: true, prepared: prepared(buySummary()) })));
    let answer: (reached: boolean) => void = () => undefined;
    const flow = { ...result.current, confirm: vi.fn(() => new Promise<boolean>((r) => (answer = r))) };
    const onPress = vi.fn();
    const { unmount } = render(<TxFlowView flow={flow} api={api} cluster="localnet" decimals={6} signer={signer} hold={{ label: 'Hold the floor', onPress }} />);
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'requestAnimationFrame', 'cancelAnimationFrame', 'performance', 'Date'] });
    const go = screen.getByRole('button', { name: 'Hold the floor' });
    act(() => void fireEvent.pointerDown(go, { button: 0, pointerId: 1 }));
    act(() => void vi.advanceTimersByTime(1_020));
    act(() => void fireEvent.pointerUp(go, { button: 0, pointerId: 1 }));
    onPress.mockClear();
    unmount();
    expect(onPress.mock.calls.map((c) => c[0])).toEqual(['abort']);
    await act(async () => {
      answer(false);
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(onPress).toHaveBeenCalledTimes(1);
  });

  it.each<[string, boolean, string[]]>([
    ['never reached the wallet: the press is said ended with nothing sent', false, ['begin', 'sent', 'abort']],
    ['reached the wallet: nothing more is said', true, ['begin', 'sent']],
  ])('a held Sign that %s', async (_what, reached, said) => {
    const api = fakeApi();
    const { result } = flowAt(api);
    await act(() => result.current.prepare(async () => ({ ok: true, prepared: prepared(buySummary()) })));
    const flow = { ...result.current, confirm: vi.fn(async () => reached) };
    const onPress = vi.fn();
    render(<TxFlowView flow={flow} api={api} cluster="localnet" decimals={6} signer={signer} hold={{ label: 'Hold the floor', onPress }} />);
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'requestAnimationFrame', 'cancelAnimationFrame', 'performance', 'Date'] });
    const go = screen.getByRole('button', { name: 'Hold the floor' });
    act(() => void fireEvent.pointerDown(go, { button: 0, pointerId: 1 }));
    act(() => void vi.advanceTimersByTime(1_020));
    act(() => void fireEvent.pointerUp(go, { button: 0, pointerId: 1 }));
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(flow.confirm).toHaveBeenCalledTimes(1);
    expect(onPress.mock.calls.map((c) => c[0])).toEqual(said);
  });
});
