// My Loans: the wallet's loans (borrowed or lent) and its open offers.
//
// Gondi stores only a hash of each loan, and repaying or claiming must send the whole loan
// back. So the loans come from the offer book's records (lib/gondi/offerBook.ts) and each is
// checked against getLoanHash before any button: an unread or mismatched hash never offers
// one.
import { useState, useEffect, useRef } from 'react';
import { useAccount, useReadContract, useReadContracts, useWriteContract, useWaitForTransactionReceipt, useChainId } from 'wagmi';
import { type Address, type Hex } from 'viem';
import { toast } from 'sonner';
import { CHAIN_ID } from '../../lib/constants';
import { ERC20_ABI } from '../../lib/contracts';
import { GONDI_LOAN_ABI } from '../../lib/gondi/abi.js';
import { GONDI_LOAN_ADDRESS, WETH_ADDRESS, isWholeCollectionOffer, loansPerOffer, sameAddress } from '../../lib/gondi/loanOffer.js';
import { downloadIcs, loanDueIcs } from '../../lib/gondi/calendar';
import { loanEnd, loanFromJson, loanHash, owedAt, type Loan } from '../../lib/gondi/loanMath';
import { nextRepayStep, repayCovered, repayLoanArgs, repayNeeded, repayStepPast } from '../../lib/gondi/repay';
import {
  recordLoanTx,
  useAskBook,
  syncOffer,
  useBookLoans,
  useBookOffers,
  useRefreshBook,
  useSyncClosedLoans,
  type BookLoan,
  type BookOffer,
} from '../../lib/gondi/offerBook';
import { CardArt } from '../ui/CardArt';
import { LoanTimeline } from './LoanTimeline';
import { FinePrint } from '../ui/FinePrint';
import { Tell } from '../ui/Tell';
import { useCountdown } from '../../hooks/useCountdown';
import { readAgain, useReceiptOutcome, useRereadOnReturn, useStepSenders } from '../../hooks/useReceiptOutcome';
import { useClosedLoans } from '../../lib/gondi/leftLoans';
import { useCarriedRows } from '../../hooks/useCarriedRows';
import { surfaceTxError, noteReplacement, RECEIPT_WAIT_TIMEOUT_MS } from '../../lib/txErrors';
import {
  CARD_BG,
  CARD_BORDER,
  FADED,
  LABEL_STYLE,
  LENDING_LIVE,
  WETH_DEPOSIT_ABI,
  bpsToPercent,
  collectionSymbol,
  fmtWeth,
  fmtWethUp,
  formatDue,
  formatDuration,
  nowSeconds,
  shortenAddress,
} from './nftLendingShared';

const ZERO_HASH = `0x${'0'.repeat(64)}` as Hex;

const STATUS_COLORS: Record<string, { bg: string; text: string; border: string }> = {
  active: { bg: 'rgba(16,185,129,0.12)', text: 'text-emerald-400', border: 'border-emerald-500/30' },
  overdue: { bg: 'rgba(234,179,8,0.12)', text: 'text-yellow-400', border: 'border-yellow-500/30' },
  repaid: { bg: 'var(--color-purple-12)', text: 'text-purple-400', border: 'border-purple-500/30' },
  defaulted: { bg: 'rgba(239,68,68,0.12)', text: 'text-red-400', border: 'border-red-500/30' },
  closed: { bg: 'var(--color-purple-12)', text: 'text-purple-400', border: 'border-purple-500/30' },
  moved: { bg: 'var(--color-purple-12)', text: 'text-purple-400', border: 'border-purple-500/30' },
  unknown: { bg: 'rgba(255,255,255,0.05)', text: 'text-white/80', border: 'border-white/20' },
};

/**
 * A held press's label: whose step it waits for. One span, as a button lays its children out
 * in a row; the address keeps its case under the button's capitals.
 */
export function WaitingFor({ step, from }: { step: string; from: string }) {
  return (
    <span>
      Waiting for the {step} from <span className="normal-case">{from}</span>
    </span>
  );
}

/**
 * Under a held press: a wait can outlast a step that is never mined by 30 minutes. A loan's wait
 * also records the loan to My Loans, which a reload stops: the line says how to add it there.
 */
export function HeldNote({ loan = false }: { loan?: boolean }) {
  return loan ? (
    <Tell short="Taking long? A reload undoes nothing on chain" className="mt-1">
      Taking long? Reloading the page stops the wait and undoes nothing on chain. If that loan goes through later, add it in My Loans under &quot;A loan is missing?&quot;.
    </Tell>
  ) : (
    <p className="text-white/70 text-[11px] mt-1">Taking long? Reloading the page stops the wait and undoes nothing.</p>
  );
}

export function MyLoansTab() {
  const { address, isConnected } = useAccount();
  const loans = useBookLoans(LENDING_LIVE ? address : undefined);
  const offers = useBookOffers({ lender: address, enabled: LENDING_LIVE && !!address });
  // Open loans first, soonest deadline on top; settled ones after, newest first.
  const rows = [...(loans.data?.loans ?? [])].sort((a, b) => {
    if ((a.status === 'open') !== (b.status === 'open')) return a.status === 'open' ? -1 : 1;
    const ea = loanEnd(loanFromJson(a.loan));
    const eb = loanEnd(loanFromJson(b.loan));
    if (ea === eb) return 0;
    return a.status === 'open' ? (ea < eb ? -1 : 1) : ea > eb ? -1 : 1;
  });
  const openRows = rows.filter((r) => r.status === 'open');
  // A card with a step still out stays through a switch to a wallet the loan does not list,
  // after this wallet's own cards; and which wallet sent a step from which card outlives both.
  const { shown, carry } = useCarriedRows(rows, (r) => r.loanId);
  const openShown = shown.filter((r) => r.status === 'open');
  const senders = useStepSenders();

  const hashes = useReadContracts({
    contracts: openShown.map((r) => ({
      address: GONDI_LOAN_ADDRESS,
      abi: GONDI_LOAN_ABI,
      functionName: 'getLoanHash',
      args: [BigInt(r.loanId)],
      chainId: CHAIN_ID,
    }) as const),
    query: { enabled: LENDING_LIVE && openShown.length > 0, refetchInterval: 30_000 },
  });
  // Closed on chain but open in the book (repaid elsewhere, claimed, taken over): ask how.
  useSyncClosedLoans(openShown, hashes.data);

  if (!isConnected || !address) {
    return <Notice title="Connect your wallet to view your loans." />;
  }

  return (
    <div className="space-y-6">
      {loans.isLoading ? (
        <div className="text-center py-12 text-white/70 text-[13px]">Loading loans...</div>
      ) : loans.isError && rows.length > 0 ? (
        <Notice title="Couldn't refresh your loans." line="These are as last read." />
      ) : loans.isError ? (
        <Notice title="Couldn't load your loans." line="The offer book did not answer. Your loans are safe on chain; try again in a moment." />
      ) : shown.length === 0 ? (
        <Notice title="No loans yet." line="Take an offer in the Borrow tab, or make one in the Lend tab." />
      ) : (
        <LoanTotals rows={openRows} hashes={hashes.data?.slice(0, openRows.length)} wallet={address} />
      )}
      {/* Its own slot, so a carried card is the same card while the next wallet's list loads. */}
      {/* FX: the tickets arrive one after another as they scroll in (styles/fx.css), and each takes
          the pointer's light over its art, under its words (fx-nft-finance.css). */}
      {shown.length > 0 && (
        <div className="fx-stagger grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3" data-dwg="loans-grid">
          {shown.map((row) => {
            const i = openShown.indexOf(row);
            const read = i >= 0 ? hashes.data?.[i] : undefined;
            const chainHash = read?.status === 'success' ? (read.result as Hex) : read?.status === 'failure' || (i >= 0 && hashes.isError) ? 'unread' : undefined;
            return <LoanCard key={row.loanId} row={row} chainHash={chainHash} chainReadAt={hashes.dataUpdatedAt} userAddress={address} carry={carry} senders={senders} />;
          })}
        </div>
      )}

      <MyOffers rows={offers.data?.offers ?? []} loading={offers.isLoading} failed={offers.isError} />
      <FindLoan />
    </div>
  );
}

function Notice({ title, line }: { title: string; line?: string }) {
  return (
    <div className="relative isolate rounded-xl p-8 text-center" data-dwg="plate" style={{ background: CARD_BG, border: `1px solid ${CARD_BORDER}` }} data-fx-surface="" data-fx-nft-finance-lit="">
      <CardArt pageId="nft-finance" idx={19} />
      <p className="text-white/70 text-[13px]">{title}</p>
      {line && <p className="text-white/70 text-[11px] mt-1">{line}</p>}
    </div>
  );
}

/* ─── Totals ────────────────────────────────────────────────────── */
// What the wallet owes and is owed right now, and the next deadline. Only loans whose hash
// read back and matched are counted; if any open loan is unread, no total is shown at all:
// a total that silently leaves a loan out reads as a smaller debt.
function LoanTotals({
  rows,
  hashes,
  wallet,
}: {
  rows: BookLoan[];
  hashes: readonly { status: 'success' | 'failure'; result?: unknown }[] | undefined;
  wallet: Address;
}) {
  if (rows.length === 0) return null;
  const now = nowSeconds();
  let owe = 0n;
  let owed = 0n;
  let nextDue: bigint | null = null;
  let live = 0;
  let unread = false;
  rows.forEach((row, i) => {
    const read = hashes?.[i];
    if (!read || read.status !== 'success') {
      unread = true;
      return;
    }
    const loan = loanFromJson(row.loan);
    if ((read.result as Hex) === ZERO_HASH) return; // closed since the record
    if (String(read.result).toLowerCase() !== loanHash(loan).toLowerCase()) {
      unread = true;
      return;
    }
    const end = loanEnd(loan);
    const at = owedAt(loan, now < end ? now : end);
    if (sameAddress(loan.borrower, wallet)) owe += at.total;
    else owed += at.toLenders;
    if (now < end && (nextDue === null || end < nextDue)) nextDue = end;
    live += 1;
  });
  if (!unread && live === 0) return null;
  const tiles = unread
    ? [{ label: 'Totals', value: 'Unavailable' }]
    : [
        ...(owe > 0n ? [{ label: 'You owe now', value: `${fmtWethUp(owe)} WETH` }] : []),
        ...(owed > 0n ? [{ label: 'Owed to you now', value: `${fmtWeth(owed)} WETH` }] : []),
        ...(nextDue !== null ? [{ label: 'Next due', value: formatDue(nextDue) }] : []),
      ];
  return (
    <div
      data-dwg="totals"
      data-testid="loan-totals"
      data-fx-surface=""
      data-fx-nft-finance-lit=""
      className="relative isolate rounded-xl p-3 flex flex-wrap gap-x-8 gap-y-2"
      style={{ background: CARD_BG, border: `1px solid ${CARD_BORDER}` }}
    >
      <CardArt pageId="nft-finance" idx={19} />
      {tiles.map((t) => (
        <div key={t.label}>
          <p className="text-white/70 text-[11px] uppercase tracking-wider" style={LABEL_STYLE}>{t.label}</p>
          <p className="text-white text-[15px] font-semibold" style={LABEL_STYLE}>{t.value}</p>
        </div>
      ))}
    </div>
  );
}

/* ─── Loan Card ─────────────────────────────────────────────────── */
type LoanView = 'active' | 'overdue' | 'repaid' | 'defaulted' | 'closed' | 'moved' | 'unknown';

/**
 * The view that proves a closing step landed: the book names how the loan closed. A loan that
 * only reads closed proves nothing: one another lender took over reads closed too, and a
 * repayment sent at it reverted.
 */
const CLOSING_PROOF: Record<'repay' | 'claim', LoanView> = { repay: 'repaid', claim: 'defaulted' };

type LoanStep = 'wrap' | 'approve' | 'repay' | 'claim';
const STEP_WORD: Record<LoanStep, string> = { wrap: 'wrap', approve: 'approval', repay: 'repayment', claim: 'claim' };
const SETTLED_COST = 'sending it again reverts if the loan is already settled.';
/** What sending each step a second time does, for the unread-receipt warning. */
const REPEAT_COST: Record<LoanStep, string> = {
  wrap: 'wrapping again turns more of your ETH into WETH, which you can unwrap.',
  approve: 'a second approval only costs gas.',
  repay: SETTLED_COST,
  claim: SETTLED_COST,
};

function LoanCard({ row, chainHash, chainReadAt, userAddress, carry, senders }: {
  row: BookLoan;
  chainHash: Hex | 'unread' | undefined;
  /** When the chain read behind `chainHash` came back. */
  chainReadAt: number;
  userAddress: Address;
  carry: (loanId: string, row: BookLoan | null) => void;
  senders: ReturnType<typeof useStepSenders>;
}) {
  const chainId = useChainId();
  const refreshBook = useRefreshBook();
  const askBook = useAskBook();
  const loan: Loan = loanFromJson(row.loan);
  const lender = loan.tranche[0]!.lender;
  const isBorrower = sameAddress(loan.borrower, userAddress);
  const isLender = sameAddress(lender, userAddress);
  const end = loanEnd(loan);
  const countdown = useCountdown(end);

  // How this card's closing step ended, ahead of the book it rewrites: kept for the page load,
  // for the card that comes back after a switch or a tab, until a chain read a minute after it
  // still shows the loan open (lib/gondi/leftLoans).
  const closed = useClosedLoans();
  const setClosedAs = (how: BookLoan['status'] | undefined) => {
    if (how) closed.note(GONDI_LOAN_ADDRESS, row.loanId, how);
  };
  const stillOpen = typeof chainHash === 'string' && chainHash.toLowerCase() === loanHash(loan).toLowerCase();
  const status = closed.how(GONDI_LOAN_ADDRESS, row.loanId, stillOpen ? chainReadAt : undefined) ?? row.status;
  // The record says open; the chain decides. Same hash: open. Zero: closed since the
  // record (repaid, claimed or refinanced). Anything else or no read: no button.
  let view: LoanView;
  if (status === 'repaid') view = 'repaid';
  else if (status === 'liquidated') view = 'defaulted';
  else if (status === 'refinanced') view = 'moved';
  else if (chainHash === undefined || chainHash === 'unread') view = 'unknown';
  else if (chainHash === ZERO_HASH) view = 'closed';
  else if (chainHash.toLowerCase() !== loanHash(loan).toLowerCase()) view = 'unknown';
  else view = countdown.isExpired ? 'overdue' : 'active';
  const colors = STATUS_COLORS[view]!;
  const open = view === 'active' || view === 'overdue';

  const { data: wethBalance, refetch: refetchWeth } = useReadContract({
    address: WETH_ADDRESS,
    abi: ERC20_ABI,
    functionName: 'balanceOf',
    args: [userAddress],
    chainId: CHAIN_ID,
    query: { enabled: isBorrower && view === 'active' },
  });
  const { data: allowance, refetch: refetchAllowance } = useReadContract({
    address: WETH_ADDRESS,
    abi: ERC20_ABI,
    functionName: 'allowance',
    args: [userAddress, GONDI_LOAN_ADDRESS],
    chainId: CHAIN_ID,
    query: { enabled: isBorrower && view === 'active' },
  });

  // Ticks with the countdown, so the figure moves as interest accrues.
  const now = nowSeconds();
  const owedNow = owedAt(loan, now);
  // Written from your side: what a borrower pays is rounded up, what a lender is owed is cut.
  const fmtSide = isBorrower ? fmtWethUp : fmtWeth;
  // Wrap what is short, approve, repay: the same steps the loan shield builds (lib/gondi/repay.ts).
  const owedPadded = repayNeeded(loan, now);
  const next = typeof wethBalance === 'bigint' && typeof allowance === 'bigint' ? nextRepayStep(wethBalance, allowance, owedPadded, repayCovered(loan, now)) : null;
  const repayStep = next?.step ?? null;
  const wethShort = next?.wethShort ?? null;

  const tx = useWriteContract();
  const txQuery = useWaitForTransactionReceipt({ hash: tx.data, chainId: CHAIN_ID, onReplaced: noteReplacement, timeout: RECEIPT_WAIT_TIMEOUT_MS });
  // The last step sent: the unread warning prices a repeat of that step.
  const [sent, setSent] = useState<LoanStep>('repay');
  const closing = sent === 'repay' || sent === 'claim';
  // And the wallet that sent it. The card stays through a switch while its step is out: only
  // the sender's WETH proves its wrap or approval, and a notice names it to another wallet.
  const [sentBy, setSentBy] = useState<Address>();
  const sentHere = !!sentBy && sameAddress(sentBy, userAddress);
  const sentFrom = sentBy && !sentHere ? shortenAddress(sentBy) : null;
  const back = useRereadOnReturn(userAddress, readAgain(refetchWeth, refetchAllowance), (w) => senders.sent(row.loanId, w));
  // An unread step may have landed, so the card reads again before it warns: the WETH for a
  // wrap or an approval, the book (which reads that transaction itself) for a repayment or a
  // claim. Never the WETH for those: a repayment that landed spent the allowance. A step then
  // shown done (a later one due, or the book names how the loan closed) draws no warning.
  const { isSuccess: txOk, isReverted: txReverted, isRereading: txRereading, isReceiptUnreadable: txUnread, waitEnded: txEnded } = useReceiptOutcome(txQuery, {
    hash: tx.data,
    chainId: CHAIN_ID,
    repeatCost: REPEAT_COST[sent],
    reread: () => (closing ? askBook(tx.data!, row.loanId).then(setClosedAs) : Promise.allSettled([refetchWeth(), refetchAllowance()])),
    landed: closing ? view === CLOSING_PROOF[sent] : sentHere && repayStepPast(sent, repayStep),
    sender: sentFrom,
  });
  // A closing step the book shows done ends as a confirmed one does.
  const closedUnread = txUnread && closing && view === CLOSING_PROOF[sent];
  // Which step the one transaction hook is carrying, for its confirmation toast. A ref: it
  // is read once, when that transaction settles.
  const pending = useRef<LoanStep | null>(null);

  useEffect(() => {
    const step = pending.current;
    if (!(txOk || closedUnread) || !tx.data || !step) return;
    if (step === 'wrap') {
      toast.success(sentFrom ? `ETH wrapped to WETH in wallet ${sentFrom}.` : 'ETH wrapped to WETH.');
      void refetchWeth();
    } else if (step === 'approve') {
      toast.success(sentFrom ? `WETH approved in wallet ${sentFrom}.` : 'WETH approved. Now repay.');
      void refetchAllowance();
    } else {
      // A repayment returns the NFT to the borrower who sent it; a claim sends it to the lender who did.
      toast.success(
        step === 'repay'
          ? sentFrom ? `Loan repaid. The NFT is back in wallet ${sentFrom}.` : 'Loan repaid. Your NFT is back in your wallet.'
          : sentFrom ? `NFT claimed. It is in wallet ${sentFrom} now.` : 'The NFT is yours: it is in your wallet now.',
      );
      // It closed the loan: the card says so now, not once the book is read back. The book reads
      // the transaction that mined, a speed-up's included. An unread one the book shows done is in
      // the book already.
      if (txOk) {
        setClosedAs(step === 'repay' ? 'repaid' : 'liquidated');
        void recordLoanTx(txQuery.data?.transactionHash ?? tx.data).catch(() => undefined).finally(refreshBook);
      }
    }
    pending.current = null;
    tx.reset();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- fire once per confirmed tx
  }, [txOk, closedUnread]);
  useEffect(() => {
    if (txReverted) {
      toast.error(sentFrom ? `The transaction from wallet ${sentFrom} reverted on-chain. The loan is unchanged.` : 'The transaction reverted on-chain. The loan is unchanged.');
      pending.current = null;
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once per reverted tx, not again on a wallet switch
  }, [txReverted]);

  const preflight = () => {
    if (chainId !== CHAIN_ID) { toast.error('Please switch to Ethereum Mainnet'); return false; }
    if (!LENDING_LIVE) { toast.error('NFT lending is not live yet'); return false; }
    return true;
  };
  const onError = (component: string) => ({
    onError: (err: Error) => {
      pending.current = null;
      surfaceTxError(err, toast, { component });
    },
  });

  const handleRepayStep = () => {
    if (!preflight() || !repayStep) return;
    pending.current = repayStep;
    setSent(repayStep);
    setSentBy(userAddress);
    if (repayStep !== 'repay') {
      back.noteSender(userAddress);
      senders.note(row.loanId, userAddress);
    }
    if (repayStep === 'wrap') {
      tx.writeContract({ account: userAddress, chainId: CHAIN_ID, address: WETH_ADDRESS, abi: WETH_DEPOSIT_ABI, functionName: 'deposit', value: wethShort! }, onError('NFTLendingLoans.wrap'));
    } else if (repayStep === 'approve') {
      tx.writeContract({ account: userAddress, chainId: CHAIN_ID, address: WETH_ADDRESS, abi: ERC20_ABI, functionName: 'approve', args: [GONDI_LOAN_ADDRESS, owedPadded] }, onError('NFTLendingLoans.approve'));
    } else {
      tx.writeContract(
        {
          account: userAddress,
          chainId: CHAIN_ID,
          address: GONDI_LOAN_ADDRESS,
          abi: GONDI_LOAN_ABI,
          functionName: 'repayLoan',
          args: repayLoanArgs(BigInt(row.loanId), loan),
        },
        onError('NFTLendingLoans.repay'),
      );
    }
  };

  const handleClaim = () => {
    if (!preflight()) return;
    pending.current = 'claim';
    setSent('claim');
    setSentBy(userAddress);
    tx.writeContract(
      { account: userAddress, chainId: CHAIN_ID, address: GONDI_LOAN_ADDRESS, abi: GONDI_LOAN_ABI, functionName: 'liquidateLoan', args: [BigInt(row.loanId), loan] },
      onError('NFTLendingLoans.claim'),
    );
  };

  const handleCalendar = () => {
    const nft = `${collectionSymbol(loan.nftCollateralAddress)} #${loan.nftCollateralTokenId.toString()}`;
    const ok = downloadIcs(
      `loan-${row.loanId}-due.ics`,
      loanDueIcs({
        loanId: row.loanId,
        title: `Repay loan #${row.loanId} or lose ${nft}`,
        // Gondi refuses repayment AT the deadline second (_baseLoanChecks: end <= now), and a claim is open from it.
        description: `Loan #${row.loanId}: repay about ${fmtWethUp(owedAt(loan, end).total, 6)} WETH before this event ends. From then, the loan cannot be repaid and the lender can take ${nft}.`,
        dueSeconds: Number(end),
        nowSeconds: Number(nowSeconds()),
      }),
    );
    if (!ok) toast.error(`Could not build the calendar file. The loan is due ${formatDue(end)}.`);
  };

  // Out until answered: a tab back in front waits for an answered one's receipt again, and that
  // holds nothing, its sender's button included.
  const waits = (txQuery.isLoading || txRereading) && !txEnded;
  const out = tx.isPending || waits;
  useEffect(() => {
    carry(row.loanId, out ? row : null);
  }, [carry, out, row]);
  const waitsHere = !sentFrom && waits;
  // One transaction at a time per card: another wallet's press would replace the one still out,
  // and every check on it, so any step waits and says for whom.
  const heldFor = sentFrom && out ? sentFrom : null;
  const busy = tx.isPending || waitsHere || !!heldFor || back.rereading;
  // The WETH read back on this wallet did not come back: the step is not known, the read is offered.
  const readFailed = back.unread && !busy;
  // Once it is sent the wallet has nothing left to confirm: the wait is on the chain.
  const busyLabel = heldFor
    ? <WaitingFor step={STEP_WORD[sent]} from={heldFor} />
    : tx.isPending ? 'Confirm in Wallet...' : waitsHere ? 'Confirming...' : 'Reading your WETH...';
  const deadlineStr = (() => {
    if (!open) return '--';
    if (countdown.isExpired) return 'Expired';
    const r = countdown.secondsRemaining;
    const days = Math.floor(r / 86400);
    const hrs = Math.floor((r % 86400) / 3600);
    if (days > 0) return `${days}d ${hrs}h`;
    const mins = Math.floor((r % 3600) / 60);
    return `${hrs}h ${String(mins).padStart(2, '0')}m ${String(r % 60).padStart(2, '0')}s`;
  })();
  const label: Record<LoanView, string> = { active: 'Active', overdue: 'Overdue', repaid: 'Repaid', defaulted: 'Claimed', closed: 'Closed', moved: 'Moved', unknown: 'Checking' };

  // Carried to a wallet that is no party to the loan: what it waits on, and nothing to press.
  if (!isBorrower && !isLender) {
    return (
      <div className="relative isolate rounded-xl p-3 md:p-5 space-y-3" data-dwg="ticket" data-kind="loan" style={{ background: CARD_BG, border: `1px solid ${CARD_BORDER}` }}>
        <CardArt pageId="nft-finance" idx={20} />
        <span data-dwg="no" className="text-white/70 text-[11px] font-mono">Loan #{row.loanId}</span>
        <div className="text-white/80 text-[11px]" role="status">
          {!sentFrom ? (
            'Not a loan of this wallet.'
          ) : (
            <Tell short={tx.isPending ? `Other wallet has not confirmed the ${STEP_WORD[sent]}` : `The ${STEP_WORD[sent]} is still on its way`}>
              {tx.isPending
                ? `Wallet ${sentFrom} has not confirmed the ${STEP_WORD[sent]} yet. This card stays until it is answered.`
                : `The ${STEP_WORD[sent]} from wallet ${sentFrom} is still on its way. This card stays until it is answered.`}
            </Tell>
          )}
        </div>
      </div>
    );
  }

  return (
    <div className="relative isolate rounded-xl p-3 md:p-5 space-y-3" data-dwg="ticket" data-kind="loan" style={{ background: CARD_BG, border: `1px solid ${CARD_BORDER}` }} data-fx-surface="" data-fx-nft-finance-lit="">
      <CardArt pageId="nft-finance" idx={20} />
      <div className="flex items-center justify-between">
        <span data-dwg="no" className="text-white/70 text-[11px] font-mono">Loan #{row.loanId}</span>
        <div className="flex items-center gap-2">
          <span data-dwg="tag" className={`text-[11px] px-2 py-0.5 rounded-full border ${colors.text} ${colors.border}`} style={{ background: colors.bg }}>
            {label[view]}
          </span>
          <span data-dwg="tag" className={`text-[11px] px-2 py-0.5 rounded-full border ${isBorrower ? 'text-blue-400 border-blue-500/30 bg-blue-500/10' : 'text-amber-400 border-amber-500/30 bg-amber-500/10'}`}>
            {isBorrower ? 'Borrower' : 'Lender'}
          </span>
        </div>
      </div>

      <div data-dwg="sum">
        <p className="text-white text-xl font-semibold">{(isBorrower ? fmtWethUp : fmtWeth)(loan.principalAmount)} WETH</p>
        <p className="text-white/70 text-[11px]">Loan amount</p>
      </div>
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-2" data-dwg="perf">
        <div>
          <p className="text-emerald-400 text-[13px] font-medium">{bpsToPercent(Number(loan.tranche[0]!.aprBps))}%</p>
          <p className="text-white/70 text-[11px]">APR</p>
        </div>
        <div>
          <p className="text-purple-400 text-[13px] font-medium">{collectionSymbol(loan.nftCollateralAddress)}</p>
          <p className="text-white/70 text-[11px]">Collection</p>
        </div>
        <div>
          <p className="text-white/70 text-[13px] font-mono">#{loan.nftCollateralTokenId.toString()}</p>
          <p className="text-white/70 text-[11px]">Token</p>
        </div>
      </div>

      {view === 'unknown' && (
        <p className="text-yellow-300 text-[11px]">Checking this loan on chain. No action until it reads back.</p>
      )}
      {/* A takeover (refinanceFull) or a change of terms gives the loan a new number. */}
      {view === 'moved' && (
        <div className="text-white/80 text-[11px]" data-testid="loan-moved">
          <Tell short={isBorrower ? 'Moved to a new loan: your NFT stays locked' : 'Moved: paid back with interest, unless you lent again'}>
            Moved to a new loan: another lender took it over, or its terms changed.{' '}
            {isBorrower
              ? 'Your NFT stays locked in the new loan, listed here with its own deadline.'
              : "If you do not lend on the new loan, you were paid your WETH back plus the interest so far, less the venue's share."}
          </Tell>
        </div>
      )}
      {view === 'closed' && (
        <Tell short="Closed on chain">
          Closed on chain: repaid, claimed, or moved to a new loan. If it moved, the new loan shows here once found.
        </Tell>
      )}

      {open && (
        <div
          data-dwg="clock"
          className="rounded-lg p-2 text-center"
          style={{
            background: view === 'overdue' ? 'rgba(234,179,8,0.08)' : 'var(--color-purple-08)',
            border: `1px solid ${view === 'overdue' ? 'rgba(234,179,8,0.2)' : 'var(--color-purple-15)'}`,
          }}
        >
          <p className={`text-[11px] ${view === 'overdue' ? 'text-yellow-400' : 'text-white/70'}`}>{view === 'overdue' ? 'OVERDUE' : 'Time Remaining'}</p>
          <p className={`text-[13px] font-semibold ${view === 'overdue' ? 'text-yellow-400' : 'text-white'}`}>{deadlineStr}</p>
          <p className="text-white/70 text-[11px]">Due {formatDue(end)}</p>
        </div>
      )}

      {view === 'active' && (
        <LoanTimeline
          side={isBorrower ? 'borrower' : 'lender'}
          start={Number(loan.startTime)}
          duration={Number(loan.duration)}
          now={Number(now)}
          nft={`${collectionSymbol(loan.nftCollateralAddress)} #${loan.nftCollateralTokenId.toString()}`}
          costAt={(at) => owedAt(loan, BigInt(at))}
        />
      )}

      {open && (
        <div className="rounded-lg p-2 text-center" data-dwg="owed" style={{ background: 'rgba(16,185,129,0.06)', border: '1px solid rgba(16,185,129,0.15)' }}>
          <p className="text-white/70 text-[11px]">{isBorrower ? 'To repay now' : 'Owed to you now'}</p>
          <p className="text-emerald-400 text-[13px] font-semibold">
            {(isBorrower ? fmtWethUp : fmtWeth)(isBorrower ? owedNow.total : owedNow.toLenders, 6)} WETH
          </p>
          <FinePrint summary="Where it goes">
            {/* Interest carried over from the loan this one replaced already paid the venue's cut at that move (Gondi
                _processOldTranche), so the cut shown is of the interest since then: the figure and its words agree. */}
            <p>
              {fmtSide(loan.principalAmount, 6)} WETH back to the lender, plus {fmtSide(owedNow.interest, 6)} WETH interest so far
              {owedNow.carried > 0n ? `, ${fmtSide(owedNow.carried, 6)} WETH of it carried over when the loan moved` : ''}. The venue keeps{' '}
              {bpsToPercent(Number(loan.protocolFee))}% of the interest{owedNow.carried > 0n ? ' since then' : ''} ({fmtWethUp(owedNow.toVenue, 6)} WETH)
              {owedNow.carried > 0n ? ', and took its share of the carried part at the move' : ''}; the lender gets the rest.
            </p>
          </FinePrint>
        </div>
      )}

      {/* Gondi refuses repayment from the deadline second on (LoanExpiredError in
          MultiSourceLoan._baseLoanChecks), so an overdue loan offers no Repay button. */}
      {isBorrower && view === 'overdue' && (
        <Tell tone="warn" short="Past due: repay refused, the lender can claim the NFT">
          The deadline has passed, so the loan contract no longer accepts repayment. The lender can claim the NFT at any moment.
        </Tell>
      )}
      {isBorrower && view === 'active' && (
        <button
          data-dwg="act"
          onClick={readFailed ? back.retry : handleRepayStep}
          disabled={!readFailed && (busy || repayStep === null)}
          className="btn-primary w-full min-h-[44px] rounded-xl transition-all disabled:cursor-not-allowed"
          style={!readFailed && (busy || repayStep === null) ? FADED : undefined}
        >
          {readFailed
            ? 'Read your WETH again'
            : busy
            ? busyLabel
            : repayStep === 'wrap'
            ? `Wrap ${fmtWethUp(wethShort!)} ETH to WETH`
            : repayStep === 'approve'
            ? 'Approve WETH to repay'
            : repayStep === 'repay'
            ? 'Repay Loan'
            : 'Reading your WETH...'}
        </button>
      )}
      {isBorrower && view === 'active' && (
        <>
          <button
            data-dwg="quiet"
            type="button"
            onClick={handleCalendar}
            className="w-full min-h-[44px] rounded-xl text-[13px] font-medium text-white transition-all"
            style={{ background: 'var(--color-purple-20)', border: '1px solid var(--color-purple-30)' }}
          >
            Add due date to calendar
          </button>
          <FinePrint summary="About reminders">
            <p>
              The site cannot message you. The calendar file reminds you a week, three days, a day and two hours before the
              deadline, from your own calendar. From the deadline on, the loan can no longer be repaid.
            </p>
          </FinePrint>
        </>
      )}

      {isLender && view === 'overdue' && (
        <button
          data-dwg="quiet"
          onClick={handleClaim}
          disabled={busy}
          className="w-full min-h-[44px] rounded-xl text-[13px] font-semibold text-white transition-all disabled:opacity-40 disabled:cursor-not-allowed"
          style={{ background: 'rgba(239,68,68,0.15)', border: '1px solid rgba(239,68,68,0.3)' }}
        >
          {busy ? busyLabel : 'Claim the NFT'}
        </button>
      )}
      {isLender && view === 'overdue' && heldFor && <HeldNote />}
    </div>
  );
}

/* ─── My open offers ────────────────────────────────────────────── */
const offerKey = (r: BookOffer) => `${r.offer.lender.toLowerCase()}-${r.offer.offerId}`;

function MyOffers({ rows, loading, failed }: { rows: BookOffer[]; loading: boolean; failed: boolean }) {
  // The wallet on screen's own offers. A row whose cancel is out stays through a switch, as a loan card does.
  const { shown, carry } = useCarriedRows(rows, offerKey);
  if (loading && shown.length === 0) return null;
  return (
    <div className="space-y-2" data-dwg="offers">
      <p className="text-white/90 text-[11px] uppercase tracking-wider" style={LABEL_STYLE}>Your open offers</p>
      {loading ? null : failed ? (
        <p className="text-white/70 text-[12px]">Couldn&apos;t load your offers right now.</p>
      ) : shown.length === 0 ? (
        <p className="text-white/70 text-[12px]">None. Make one in the Lend tab.</p>
      ) : null}
      {shown.length > 0 && (
        <div className="fx-stagger grid grid-cols-1 sm:grid-cols-2 gap-2">
          {shown.map((r) => (
            <MyOfferRow key={offerKey(r)} row={r} carry={carry} />
          ))}
        </div>
      )}
    </div>
  );
}

function MyOfferRow({ row, carry }: { row: BookOffer; carry: (key: string, row: BookOffer | null) => void }) {
  const { address } = useAccount();
  const chainId = useChainId();
  const refreshBook = useRefreshBook();
  const o = row.offer;
  const cancel = useWriteContract();
  const cancelQuery = useWaitForTransactionReceipt({ hash: cancel.data, chainId: CHAIN_ID, onReplaced: noteReplacement, timeout: RECEIPT_WAIT_TIMEOUT_MS });
  // The wallet that sent the cancel: a notice about it names that wallet to another one.
  const [sentBy, setSentBy] = useState<Address>();
  const sentFrom = sentBy && !(address && sameAddress(sentBy, address)) ? shortenAddress(sentBy) : null;
  const { isSuccess: cancelled, isReverted, waitEnded } = useReceiptOutcome(cancelQuery, {
    hash: cancel.data,
    chainId: CHAIN_ID,
    repeatCost: 'cancelling again only costs gas.',
    sender: sentFrom,
  });
  useEffect(() => {
    if (!cancelled) return;
    toast.success(sentFrom ? `The offer from wallet ${sentFrom} is cancelled on-chain. Nobody can take it now.` : 'Offer cancelled on-chain. Nobody can take it now.');
    void syncOffer(o.lender, o.offerId).catch(() => undefined).finally(refreshBook);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- fire once per confirmed tx
  }, [cancelled]);
  useEffect(() => {
    if (isReverted) toast.error(sentFrom ? `Cancelling in wallet ${sentFrom} reverted on-chain. The offer is still open.` : 'Cancelling reverted on-chain. The offer is still open.');
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once per reverted cancel, not again on a wallet switch
  }, [isReverted]);
  // Out until answered: a tab back in front waits for an answered one's receipt again, and that
  // holds nothing, the lender's button included.
  const out = cancel.isPending || (cancelQuery.isLoading && !waitEnded);
  useEffect(() => {
    carry(offerKey(row), out ? row : null);
  }, [carry, out, row]);

  const handleCancel = () => {
    if (chainId !== CHAIN_ID) { toast.error('Please switch to Ethereum Mainnet'); return; }
    setSentBy(address);
    cancel.writeContract(
      { account: address, chainId: CHAIN_ID, address: GONDI_LOAN_ADDRESS, abi: GONDI_LOAN_ABI, functionName: 'cancelOffer', args: [BigInt(o.offerId)] },
      { onError: (err) => surfaceTxError(err, toast, { component: 'NFTLendingLoans.cancelOffer' }) },
    );
  };
  const symbol = collectionSymbol(o.nftCollateralAddress);
  // How much of a reusable offer borrowers have already taken. A single-loan offer has
  // capacity 0 and leaves the book once used, so it has no count to show.
  const reusable = BigInt(o.capacity) !== 0n;
  const usedRead = useReadContract({
    address: GONDI_LOAN_ADDRESS,
    abi: GONDI_LOAN_ABI,
    functionName: 'getUsedCapacity',
    args: [o.lender, BigInt(o.offerId)],
    chainId: CHAIN_ID,
    query: { enabled: LENDING_LIVE && reusable },
  });
  const taken =
    reusable && typeof usedRead.data === 'bigint'
      ? `${(usedRead.data / BigInt(o.principalAmount)).toString()} of ${loansPerOffer(o).toString()} taken · `
      : '';
  // Carried to a wallet that is not its lender: what it waits on, and nothing to press.
  if (!(address && sameAddress(o.lender, address))) {
    return (
      <div className="rounded-xl p-3" data-dwg="offer-row" style={{ background: CARD_BG, border: `1px solid ${CARD_BORDER}` }}>
        <p className="text-white text-[13px] font-semibold">
          {fmtWethUp(BigInt(o.principalAmount))} WETH · {bpsToPercent(Number(o.aprBps))}% · {formatDuration(Number(o.duration))}
        </p>
        <div className="text-white/80 text-[11px]" role="status">
          {!sentFrom ? (
            'Not an offer of this wallet.'
          ) : (
            <Tell short={cancel.isPending ? 'Other wallet has not confirmed the cancel' : 'The cancel is still on its way'}>
              {cancel.isPending
                ? `Wallet ${sentFrom} has not confirmed the cancel yet. This row stays until it is answered.`
                : `The cancel from wallet ${sentFrom} is still on its way. This row stays until it is answered.`}
            </Tell>
          )}
        </div>
      </div>
    );
  }
  return (
    <div className="rounded-xl p-3 flex items-center justify-between gap-3" data-dwg="offer-row" style={{ background: CARD_BG, border: `1px solid ${CARD_BORDER}` }}>
      <div className="min-w-0">
        <p className="text-white text-[13px] font-semibold">
          {fmtWethUp(BigInt(o.principalAmount))} WETH · {bpsToPercent(Number(o.aprBps))}% · {formatDuration(Number(o.duration))}
        </p>
        <p className="text-white/70 text-[11px] truncate">{isWholeCollectionOffer(o) ? `${symbol} · any NFT` : `${symbol} #${o.nftCollateralTokenId}`}</p>
        <p className="text-white/70 text-[11px] truncate">{taken}open until {formatDue(BigInt(o.expirationTime))}</p>
      </div>
      <button
        data-dwg="quiet"
        onClick={handleCancel}
        disabled={out || !LENDING_LIVE}
        className="min-h-[44px] px-3 rounded-xl text-[12px] font-medium text-white disabled:opacity-40"
        style={{ background: 'rgba(239,68,68,0.15)', border: '1px solid rgba(239,68,68,0.3)' }}
      >
        {cancel.isPending ? 'Confirm...' : out ? 'Cancelling...' : 'Cancel'}
      </button>
    </div>
  );
}

/* ─── Find a loan by its transaction ────────────────────────────── */
function FindLoan() {
  const refreshBook = useRefreshBook();
  const [hash, setHash] = useState('');
  const [busy, setBusy] = useState(false);
  const valid = /^0x[0-9a-fA-F]{64}$/.test(hash.trim());
  const handleFind = async () => {
    setBusy(true);
    try {
      const out = await recordLoanTx(hash.trim() as Hex);
      toast.success(`Found ${out.loans.length === 1 ? 'a loan' : `${out.loans.length} loans`} in that transaction.`);
      setHash('');
      refreshBook();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Could not read that transaction');
    } finally {
      setBusy(false);
    }
  };
  return (
    <FinePrint summary="A loan is missing?">
      <div className="space-y-2">
        <p>Paste the transaction that opened it. The site reads the loan from the chain and adds it here.</p>
        <div className="flex gap-2">
          <input
            value={hash}
            onChange={(e) => setHash(e.target.value)}
            placeholder="0x... transaction hash"
            aria-label="Loan transaction hash"
            className="dwg-field flex-1 min-w-0 min-h-[44px] rounded-xl px-3 text-white text-[12px] font-mono bg-transparent outline-none"
            style={{ background: CARD_BG, border: `1px solid ${CARD_BORDER}` }}
          />
          <button
            data-dwg="quiet"
            onClick={() => void handleFind()}
            disabled={!valid || busy || !LENDING_LIVE}
            className="min-h-[44px] px-3 rounded-xl text-[12px] font-medium text-white disabled:opacity-40"
            style={{ background: 'var(--color-purple-20)', border: '1px solid var(--color-purple-30)' }}
          >
            {busy ? 'Reading...' : 'Find'}
          </button>
        </div>
      </div>
    </FinePrint>
  );
}

