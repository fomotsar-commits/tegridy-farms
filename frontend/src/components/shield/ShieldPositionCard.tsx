import { useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';
import { useAccount, useChainId, useReadContract, useSendTransaction, useWaitForTransactionReceipt } from 'wagmi';
import { formatEther } from 'viem';
import { CHAIN_ID } from '../../lib/constants';
import { ERC20_ABI } from '../../lib/contracts';
import { WETH_ADDRESS } from '../../lib/gondi/loanOffer.js';
import { recordLoanTx, useRefreshBook } from '../../lib/gondi/offerBook';
import { repayStepPast, type RepayStep } from '../../lib/gondi/repay';
import { getTxUrl } from '../../lib/explorer';
import { shortenAddress } from '../../lib/formatting';
import {
  noteReplacement,
  RECEIPT_WAIT_TIMEOUT_MS,
  receiptOutcome,
  STILL_PENDING_ADVICE,
  surfaceReplacedTx,
  surfaceUnconfirmedTx,
} from '../../lib/txErrors';
import { BAND_LABEL, type ShieldHealthBand } from '../../lib/shield/health';
import { prepareRepay } from '../../lib/shield/preparedAction';
import { SHIELD_COPY } from '../../lib/shield/automation';
import type { ShieldPosition } from '../../lib/shield/positions';
import { readAgain, useRereadOnReturn, useUnreadStep, useWaitEnded, type useStepSenders } from '../../hooks/useReceiptOutcome';
import { CardArt } from '../ui/CardArt';
import { Tell } from '../ui/Tell';

// One position, its health, and the transaction that fixes it.
//
// The button sends a transaction that was built in `prepareRepay` and is shown in
// full before it is signed: target, call, the ETH it sends and the WETH it needs.
// Gondi repays in WETH, so this is up to three steps (wrap, approve, repay), the same
// three My Loans walks; after each confirms, the WETH reads refresh and the next is built.
// A one-click action whose contents the user cannot see is not a convenience, it is a
// request for blind trust, and this is a money path.
//
// When `prepareRepay` refuses, the refusal is what renders. There is no disabled
// button with a tooltip: a greyed-out control invites the user to hunt for the
// unlock, while a sentence saying the repayment window has closed ends the hunt.

const BAND_COLOR: Record<ShieldHealthBand, string> = {
  safe: '#22c55e',
  watch: 'var(--color-towelie)',
  urgent: 'var(--color-kenny)',
  defaulted: '#FF9C9C',
};

const STEP_CONFIRMED: Record<RepayStep, string> = {
  wrap: 'Wrapped. Your wallet now holds the WETH; the next step is the approval.',
  approve: 'Approved. The last step is the repayment itself.',
  repay: 'Repayment confirmed on-chain. The collateral returns to this wallet in the same transaction.',
};

/** What signing each step does, in a few words; the action's own disclosure is one press away. */
const STEP_SHORT: Record<RepayStep, string> = {
  wrap: 'Turns the ETH you are short into WETH. Nothing repaid yet',
  approve: 'Lets the loan contract take the WETH. Nothing repaid yet',
  repay: 'Repays the loan and returns your NFT',
};

/** What sending each step a second time does, for the unread-receipt line. */
const REPEAT_COST: Record<RepayStep, string> = {
  wrap: 'if the wrap landed, wrapping again turns more of your ETH into WETH, which you can unwrap.',
  approve: 'if the approval landed, a second one only costs gas.',
  repay: 'if a repayment landed, a second one reverts and only costs gas.',
};

/** Said to another wallet on screen when the step is answered, naming the wallet that sent it. */
const STEP_WORD: Record<RepayStep, string> = { wrap: 'wrap', approve: 'approval', repay: 'repayment' };
const AWAY_CONFIRMED: Record<RepayStep, (by: string) => string> = {
  wrap: (by) => `ETH wrapped to WETH in wallet ${by}.`,
  approve: (by) => `WETH approved in wallet ${by}.`,
  repay: (by) => `Repayment confirmed on-chain. The collateral is back in wallet ${by}.`,
};
const AWAY_REPEAT: Record<RepayStep, string> = {
  wrap: 'wrapping again turns more ETH into WETH, which can be unwrapped.',
  approve: 'a second approval only costs gas.',
  repay: 'a second repayment reverts and only costs gas.',
};

export function ShieldPositionCard({
  position,
  senders,
  carry,
  kept,
  onRepaid,
}: {
  position: ShieldPosition;
  senders?: ReturnType<typeof useStepSenders>;
  carry?: (key: string, position: ShieldPosition | null) => void;
  /** The page keeps a repayment of this loan that confirmed (ShieldPanel). */
  kept?: boolean;
  onRepaid?: () => void;
}) {
  const { address } = useAccount();
  const chainId = useChainId();
  const { sendTransaction, data: txHash, isPending, error, reset } = useSendTransaction();
  const receipt = useWaitForTransactionReceipt({ hash: txHash, chainId: CHAIN_ID, onReplaced: noteReplacement, timeout: RECEIPT_WAIT_TIMEOUT_MS });
  // AUDIT (receipt-status, 2026-08-24): wagmi's isSuccess only means the receipt
  // was FETCHED. Only receipt.data.status === 'success' is an on-chain success.
  //
  // 2026-09-17: and a revert never reached isSuccess — wagmi THROWS on a reverted
  // receipt, so the "reverted" line below never rendered and a reverted repay
  // showed nothing at all. receiptOutcome splits `isError` into revert vs "could
  // not read it", and each gets its own line.
  //
  // And a receipt is only proof of its OWN transaction: a repay the wallet
  // cancelled resolves with the cancel's success receipt, which printed
  // "Repayment confirmed" over a loan still open (lib/txErrors.ts).
  const { isSuccess: isConfirmed, isReverted, isReceiptUnreadable, isReplaced, replacement } =
    receiptOutcome(receipt, txHash);

  const health = position.health;
  const borrowerWallet = !!address && address.toLowerCase() === position.borrower.toLowerCase();
  const wethReads = { enabled: borrowerWallet && health.repayable };
  const weth = useReadContract({
    address: WETH_ADDRESS,
    abi: ERC20_ABI,
    functionName: 'balanceOf',
    args: address ? [address] : undefined,
    chainId: CHAIN_ID,
    query: wethReads,
  });
  const allowance = useReadContract({
    address: WETH_ADDRESS,
    abi: ERC20_ABI,
    functionName: 'allowance',
    args: address ? [address, position.lendingContract] : undefined,
    chainId: CHAIN_ID,
    query: wethReads,
  });

  const prepared = prepareRepay({
    loanId: position.loanId,
    loan: position.loan,
    lendingContract: position.lendingContract,
    chainId,
    expectedChainId: CHAIN_ID,
    account: address ?? null,
    health,
    nowUnix: Math.floor(Date.now() / 1000),
    wethBalance: typeof weth.data === 'bigint' ? weth.data : null,
    wethAllowance: typeof allowance.data === 'bigint' ? allowance.data : null,
  });

  // Which step was sent, so its confirmation names the right thing after the next is built,
  // and by which wallet: what happens to it is said to another wallet on screen by that name.
  const [sentKind, setSentKind] = useState<RepayStep | null>(null);
  const [sentBy, setSentBy] = useState<string>();
  const sentFrom = sentBy && !(address && address.toLowerCase() === sentBy.toLowerCase()) ? shortenAddress(sentBy) : null;
  // The panel lists the borrower's side only and keeps a card through a switch while its step is
  // out. A card that left is new when it comes back: the wallet that sent a wrap or an approval
  // from it reads its WETH again.
  const card = `${position.lendingContract}-${position.loanId}`;
  const back = useRereadOnReturn(address, readAgain(weth.refetch, allowance.refetch), (w) => senders?.sent(card, w) ?? false);
  const refreshBook = useRefreshBook();
  // A wrap or approval that confirmed changes which step comes next: read again. A repayment closed
  // the loan: the book is told at once, as My Loans does, and the list drops the card once read.
  // The book reads the transaction that mined, a speed-up's included.
  useEffect(() => {
    if (!isConfirmed) return;
    if (sentKind === 'repay') {
      void recordLoanTx(receipt.data?.transactionHash ?? txHash!).catch(() => undefined).finally(refreshBook);
      return;
    }
    void weth.refetch();
    void allowance.refetch();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- fire once per confirmed step
  }, [isConfirmed]);
  // The repayment the book read itself and recorded: that stands as its confirmation.
  const [bookRepaid, setBookRepaid] = useState<string>();
  const repaidUnread = !!txHash && bookRepaid === txHash;
  // An unread step may have landed, so the card reads again before it says so: the WETH for a
  // wrap or an approval; for a repayment the book, which reads that transaction itself. Never
  // the WETH for that: a repayment that landed spent the allowance. A step shown done (a later
  // one is prepared, or the book recorded the repayment) gets no "we can't tell" line.
  const unreadStep = useUnreadStep(
    isReceiptUnreadable,
    txHash,
    () =>
      sentKind === 'repay'
        ? recordLoanTx(txHash!).then(({ loans }) => {
            if (loans.some((l) => l.loanId === String(position.loanId) && l.status === 'repaid')) setBookRepaid(txHash);
          })
        : Promise.allSettled([weth.refetch(), allowance.refetch()]),
    repaidUnread || (sentKind !== null && prepared.ok && repayStepPast(sentKind, prepared.action.kind)),
  );
  const answered = isConfirmed || isReverted || isReplaced;
  // Out until answered: a tab back in front waits for an answered one's receipt again, and that
  // holds nothing, the borrower's button included. The line saying its result could not be read
  // stays until there is one. A repayment that confirmed is not offered again.
  const ended = useWaitEnded(answered || unreadStep === 'unseen' || unreadStep === 'landed', txHash);
  const waits = (receipt.isLoading || unreadStep === 'reading') && !ended;
  const out = isPending || waits;
  const unseenOnce = useWaitEnded(unreadStep === 'unseen', txHash);
  const landedOnce = useWaitEnded(unreadStep === 'landed', txHash);
  const unseen = unseenOnce && !landedOnce && !answered;
  // The panel keeps a repayment that confirmed for the card that comes back after a switch.
  const repaid = (sentKind === 'repay' && (isConfirmed || repaidUnread)) || !!kept;
  useEffect(() => {
    if (repaid) onRepaid?.();
  }, [repaid, onRepaid]);
  // The WETH read back on this wallet did not come back: the step is not known, the read is offered.
  const readFailed = back.unread && !out;
  useEffect(() => {
    carry?.(card, out ? position : null);
  }, [carry, card, out, position]);
  const away = useRef(sentFrom);
  useEffect(() => {
    away.current = sentFrom;
  });
  useEffect(() => {
    const by = away.current;
    if (!by || !sentKind) return;
    if (error) {
      toast.info(`Wallet ${by} did not send the ${STEP_WORD[sentKind]}. Nothing moved.`);
      return;
    }
    if (!txHash) return;
    if (isConfirmed || unreadStep === 'landed') toast.success(AWAY_CONFIRMED[sentKind](by));
    else if (isReverted) toast.error(`The transaction from wallet ${by} reverted on-chain. Nothing was repaid and the loan is unchanged.`);
    else if (unreadStep === 'unseen') surfaceUnconfirmedTx(toast, { hash: txHash, explorerUrl: getTxUrl(CHAIN_ID, txHash), repeatCost: AWAY_REPEAT[sentKind], sender: by });
    else if (isReplaced && replacement) surfaceReplacedTx(toast, { hash: txHash, replacement, explorerUrl: getTxUrl(CHAIN_ID, replacement.hash), sender: by });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once per answer, to the wallet on screen then
  }, [isConfirmed, isReverted, isReplaced, unreadStep, error]);

  const color = BAND_COLOR[health.band];

  // Carried to a wallet that is not the borrower: what it waits on, and nothing to press.
  if (!borrowerWallet) {
    return (
      <li data-dwg="ticket" data-kind="position" className="relative isolate list-none rounded-xl p-4" style={{ background: 'rgba(0,0,0,0.6)', border: `1px solid ${color}` }}>
        <CardArt pageId="shield" idx={0} />
        <p className="text-white text-[13px] font-semibold">Loan #{position.loanId}</p>
        <div className="mt-1 text-white/80 text-[12px] leading-snug" role="status">
          {!sentFrom || !sentKind ? (
            'Not a loan of this wallet.'
          ) : (
            <Tell short={isPending ? `Other wallet has not confirmed the ${STEP_WORD[sentKind]}` : `The ${STEP_WORD[sentKind]} is still on its way`}>
              {isPending
                ? `Wallet ${sentFrom} has not confirmed the ${STEP_WORD[sentKind]} yet. This card stays until it is answered.`
                : `The ${STEP_WORD[sentKind]} from wallet ${sentFrom} is still on its way. This card stays until it is answered.`}
            </Tell>
          )}
        </div>
      </li>
    );
  }

  return (
    <li
      data-dwg="ticket"
      data-kind="position"
      data-band={health.band}
      className="relative isolate list-none rounded-xl p-4"
      style={{ background: 'rgba(0,0,0,0.6)', border: `1px solid ${color}` }}
    >
      <CardArt pageId="shield" idx={0} />
      <div className="flex items-baseline justify-between gap-2">
        <p className="text-white text-[13px] font-semibold">
          Loan #{position.loanId}
          <span className="text-white/50 font-normal"> · {shortenAddress(position.collateralContract)} #{position.tokenId.toString()}</span>
        </p>
        <span className="text-[11px] uppercase tracking-wider shrink-0" style={{ color }}>
          {BAND_LABEL[health.band]}
        </span>
      </div>

      <p className="mt-1 text-white text-[12px]">{health.headline}</p>
      {/* The loss itself stays in view; how the deadline works is one press away. */}
      <div className="mt-1 text-white/70 text-[12px] leading-snug">
        <Tell
          tone={health.band === 'safe' ? 'info' : health.band === 'watch' ? 'warn' : 'bad'}
          short={health.band === 'defaulted' ? 'Too late to repay: the lender can take the NFT' : 'Miss the deadline and you lose the whole NFT'}
        >
          <p>{health.consequence}</p>
          <p className="mt-1">{health.healthFactorDetail}</p>
        </Tell>
      </div>

      <p className="mt-2 text-white/60 text-[11px]">
        Borrowed {formatEther(position.principal)} WETH · owed now {formatEther(position.owedNowWei)} WETH
      </p>

      {prepared.ok ? (
        <div className="mt-3 rounded-lg p-3" data-dwg="prepared" style={{ background: '#0a0a0a', border: '1px solid var(--color-purple-75)' }}>
          <p className="text-white/70 text-[11px]">Prepared transaction</p>
          <dl className="mt-1.5 space-y-0.5 text-[11px]">
            <div className="flex justify-between gap-2">
              <dt className="text-white/45">Call</dt>
              <dd className="text-white/80 text-right break-all">{prepared.action.summary}</dd>
            </div>
            <div className="flex justify-between gap-2">
              <dt className="text-white/45">To</dt>
              <dd className="text-white/80 text-right break-all">{prepared.action.to}</dd>
            </div>
            <div className="flex justify-between gap-2">
              <dt className="text-white/45">WETH needed (owed in 10 min)</dt>
              <dd className="text-white/80 text-right">{formatEther(prepared.action.neededWei)} WETH</dd>
            </div>
            <div className="flex justify-between gap-2">
              <dt className="text-white/45">Sends</dt>
              <dd className="text-white text-right font-semibold">{formatEther(prepared.action.value)} ETH</dd>
            </div>
          </dl>
          <div className="mt-2 text-white/55 text-[11px] leading-snug">
            <Tell short={STEP_SHORT[prepared.action.kind]}>{prepared.action.disclosure}</Tell>
          </div>
          {!repaid && (
          <button
            data-dwg="act"
            type="button"
            disabled={!readFailed && (out || back.rereading)}
            onClick={() => {
              if (readFailed) {
                back.retry();
                return;
              }
              reset();
              setSentKind(prepared.action.kind);
              setSentBy(address);
              if (prepared.action.kind !== 'repay' && address) {
                back.noteSender(address);
                senders?.note(card, address);
              }
              sendTransaction({
                account: address,
                to: prepared.action.to,
                data: prepared.action.data,
                value: prepared.action.value,
                // Mainnet-only loan: pin it, so a wallet parked on Base/Robinhood
                // (both configured chains now) prompts a switch instead of sending
                // to an address with no code there.
                chainId: CHAIN_ID,
              });
            }}
            className="mt-3 w-full px-3 py-2 rounded-lg text-[12px] text-white font-semibold disabled:opacity-40"
            style={{ background: 'var(--color-purple-80)' }}
          >
            {isPending
              ? 'Waiting for your wallet…'
              : waits
                ? 'Waiting for the chain…'
                : back.rereading
                  ? 'Reading your WETH…'
                  : readFailed
                    ? 'Read your WETH again'
                    : SHIELD_COPY.signButton[prepared.action.kind]}
          </button>
          )}
          {error && (
            <p className="mt-2 text-[11px] leading-snug" style={{ color: '#FF9C9C' }} role="alert">
              The wallet rejected or failed to send this transaction. Nothing was repaid.
            </p>
          )}
          {isReverted && (
            <p className="mt-2 text-[11px] leading-snug" style={{ color: '#FF9C9C' }} role="alert">
              The transaction reverted on-chain. Nothing was repaid and the loan is unchanged.
            </p>
          )}
          {unseen && txHash && (
            <p className="mt-2 text-[11px] leading-snug" style={{ color: '#FFD37C' }} role="status">
              The transaction was sent, but its result could not be read, so we can&apos;t tell whether it went
              through.{' '}
              <a href={getTxUrl(CHAIN_ID, txHash)} target="_blank" rel="noopener noreferrer" className="underline">
                Check it on the explorer
              </a>{' '}
              before you send it again: {REPEAT_COST[sentKind ?? 'repay']}{' '}
              {STILL_PENDING_ADVICE}
            </p>
          )}
          {isReplaced && replacement && (
            <p className="mt-2 text-[11px] leading-snug" style={{ color: '#FFD37C' }} role="status">
              {replacement.reason === 'cancelled'
                ? 'The transaction was cancelled in your wallet, so it did not happen. The loan is unchanged.'
                : replacement.reason === 'replaced'
                  ? 'Your wallet replaced the transaction with a different one, so it did not happen as sent.'
                  : 'Another transaction from your wallet confirmed in its place. If you sped it up, it went through; if you cancelled or changed it, it did not.'}{' '}
              <a href={getTxUrl(CHAIN_ID, replacement.hash)} target="_blank" rel="noopener noreferrer" className="underline">
                Check what confirmed
              </a>{' '}
              before you send it again.
            </p>
          )}
          {/* A card that comes back after a switch sent nothing itself: the panel's record says it. */}
          {((isConfirmed || repaidUnread) && sentKind) || repaid ? (
            <p className="mt-2 text-[11px] leading-snug" style={{ color: '#22c55e' }} role="status">
              {STEP_CONFIRMED[(isConfirmed || repaidUnread) && sentKind ? sentKind : 'repay']}
            </p>
          ) : null}
        </div>
      ) : (
        <p className="mt-3 text-[11px] leading-snug" style={{ color: '#FFD37C' }} role="status">
          {prepared.reason}
        </p>
      )}
    </li>
  );
}

export default ShieldPositionCard;
