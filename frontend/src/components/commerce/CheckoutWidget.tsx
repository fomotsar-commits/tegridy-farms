import { useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import { Link } from 'react-router-dom';
import {
  useAccount,
  useBlock,
  useChainId,
  useReadContract,
  useWaitForTransactionReceipt,
  useWriteContract,
} from 'wagmi';
import { ERC20_ABI } from '../../lib/contracts';
import { DEFAULT_TOKENS, type TokenInfo } from '../../lib/tokenList';
import { SUPPORTED_CHAIN_ID } from '../../lib/aggregator';
import { formatScaled } from '../../lib/tax/csv';
import { CopyButton } from '../ui/CopyButton';
import { useCheckoutInvoice } from '../../hooks/useCheckoutInvoice';
import { useCheckoutQuote } from '../../hooks/useCheckoutQuote';
import { useSettleTokenCheck } from '../../hooks/useSettleTokenCheck';
import type { PaymentLinkState } from '../../hooks/usePaymentLink';
import { recordSettlement } from '../../lib/commerce/store';
import { canSign, type SettlementAttestation } from '../../lib/commerce/settlement';
import { invoiceLifecycle } from '../../lib/commerce/invoice';
import { judgeReceipt } from '../../lib/commerce/receiptProof';
import { paymentLinkUrl } from '../../lib/commerce/paymentLink';
import {
  anotherTabIsAsking,
  askLockIsHeld,
  askUnderLock,
  clearAsk,
  forgetSentPayment,
  isAsking,
  markAsked,
  markAskUnclear,
  readAsk,
  readSentPayment,
  recordSentPayment,
  rereadSentPayments,
  sentPaymentKey,
  setAsking,
  subscribeSentPayments,
} from '../../lib/commerce/sentPayments';
import { bringIntoView } from '../../lib/bringIntoView';
import { nothingWasSent } from '../../lib/evm/nothingSent';
import { noteReplacement, RECEIPT_WAIT_TIMEOUT_MS, receiptOutcome, shortHash, STILL_PENDING_ADVICE } from '../../lib/txErrors';
import { getTxUrl } from '../../lib/explorer';
import { SettlementDisclosure } from './SettlementDisclosure';
import { ProofOfPaymentPanel } from './ProofOfPaymentPanel';
import { CardArt } from '../ui/CardArt';
import { FinePrint } from '../ui/FinePrint';
import { Tell } from '../ui/Tell';

// The buyer's side of a payment link.
//
// ─── TWO WAYS AN INVOICE ARRIVES, AND THEY ARE NOT THE SAME CLAIM ───────────
//
//   /checkout#i=…      a document the MERCHANT SIGNED. It is verified against
//                      their address in this browser before a figure is
//                      rendered as a debt. No server, no account, no migration.
//   /checkout?invoice= an id the invoice STORE resolves. Requires 021_commerce
//                      and Supabase env; unchanged, and it self-activates when
//                      an operator applies them.
//
// `attestation` carries which one it was all the way into buildSettlementPlan,
// which refuses outright on `unverified`.
//
// ─── WHAT THIS WIDGET SIGNS, AND WHAT IT ONLY DESCRIBES ─────────────────────
//
// It signs ONE transaction: the exact transfer of the invoiced amount to the
// merchant. That is the leg that moves the merchant's money and it is the leg
// whose figure must be exact, so it is the leg this surface takes
// responsibility for.
//
// It does NOT execute the swap. lib/aggregator.ts is quote-only on this
// deployment (useSwap.ts routes an "aggregator" selection through the venue's
// own on-chain pool, not through the aggregator's calldata), so a checkout that
// swapped for you would be filling at a price other than the one on screen. The
// swap leg is therefore a sized, priced instruction the buyer carries to the
// trade surface, and the widget says so in as many words. Every refusal from
// buildSettlementPlan still applies first — if no route can cover the merchant's
// exact amount, nobody is sent anywhere.
//
// ─── THREE READS THAT ARE NOT ALLOWED TO COLLAPSE ───────────────────────────
//
//   the signature   verified / forged / unverifiable  (usePaymentLink)
//   the token       matches / no-code / mismatch / unread  (useSettleTokenCheck)
//   the balance     read / short / unread  (below, from useReadContract's flags)
//
// The last one is the oldest bug on this surface: `settleBalance` was read
// without an error branch, so `undefined` — an RPC that did not answer — was
// treated as a short balance and the buyer was sent to the trade page to acquire
// tokens they may already have held. A balance that was not read is not a
// balance of zero.
//
// ─── THE RECEIPT IS NOW JUDGED, NOT ANNOUNCED ───────────────────────────────
//
// The old copy said "The transfer confirmed on chain" from `receipt.status`
// alone. The receipt in hand already carries `logs`, so judgeReceipt reads them:
// a fee-on-transfer token that delivered less than the invoice is REFUTED with
// both figures named, at zero extra RPC. The store post below is unchanged and
// is still `client-reported` — a browser's claim, which is a different sentence.
//
// FEWER WORDS (owner, 2026-10-13). Every refusal, failed read and transaction
// state still says itself on the face, shorter. The why behind each (what a
// signature does and does not prove, why this page does not swap, how a proof
// link works) sits in a FinePrint at the bottom of its card.

export interface CheckoutWidgetProps {
  /** From `?invoice=`. Null on the signed-link path. */
  invoiceId: string | null;
  /** From `#i=`. The signed document, already decoded and verified (or not). */
  link: PaymentLinkState;
  /** Injection seam for tests; production uses global fetch. */
  fetchImpl?: typeof fetch;
}

type PostState = { kind: 'idle' } | { kind: 'sent'; detail: string } | { kind: 'failed'; detail: string };

const PAY_AGAIN = 'I checked my wallet, let me pay again';

const CARD = 'rounded-xl border border-white/15 bg-white/[0.02] p-4';
const AMBER_CARD = 'rounded-xl border border-amber-400/30 bg-amber-400/[0.06] p-4';
const ROSE_CARD = 'rounded-xl border border-rose-400/30 bg-rose-400/[0.06] p-4';

export function CheckoutWidget({ invoiceId, link, fetchImpl }: CheckoutWidgetProps) {
  const { address } = useAccount();
  const chainId = useChainId();
  const [payTokenAddress, setPayTokenAddress] = useState<string>(DEFAULT_TOKENS[1]?.address ?? '');
  const [posted, setPosted] = useState<PostState>({ kind: 'idle' });

  // The store path is asked about only when a `?invoice=` id is present; on the
  // fragment path this parks in `idle` and asks nothing of any server.
  const invoiceState = useCheckoutInvoice({ invoiceId, fetchImpl });

  const signedInvoice = link.status === 'verified' ? link.invoice : null;
  const invoice = signedInvoice ?? invoiceState.invoice;
  const attestation: SettlementAttestation = signedInvoice ? 'merchant-signed' : 'store-published';

  const tokenCheck = useSettleTokenCheck(invoice, invoice !== null);

  // On any chain the meta-aggregator does not serve, the ONLY payable asset is
  // the settlement asset itself — offering a route-priced list there would put a
  // dozen tokens in front of a buyer that the router was never asked about, and
  // then blame "the routers" for the silence.
  const routesQuotedHere = invoice === null || invoice.chainId === SUPPORTED_CHAIN_ID;
  const payTokenOptions: TokenInfo[] = useMemo(() => {
    if (invoice && !routesQuotedHere) {
      return [
        {
          address: invoice.settleToken,
          symbol: invoice.settleSymbol,
          name: invoice.settleSymbol,
          decimals: invoice.settleDecimals,
          logoURI: '',
        },
      ];
    }
    return DEFAULT_TOKENS.filter((t) => !t.isNative);
  }, [invoice, routesQuotedHere]);

  // Falls back to the first OFFERED option rather than to a remembered address
  // that is not in the list — a select whose value is not among its options
  // renders blank and prices something nobody chose.
  const payToken =
    payTokenOptions.find((t) => t.address.toLowerCase() === payTokenAddress.toLowerCase()) ??
    payTokenOptions[0] ??
    null;

  const quote = useCheckoutQuote({
    invoice,
    buyer: address ?? null,
    payToken: (payToken?.address as `0x${string}`) ?? null,
    paySymbol: payToken?.symbol ?? '',
    payDecimals: payToken?.decimals ?? 18,
    connectedChainId: chainId ?? null,
    attestation,
    settleTokenOnChain: tokenCheck.verdict ?? 'unread',
    enabled: invoice !== null && payToken !== null && tokenCheck.status === 'done',
  });

  const {
    data: settleBalance,
    isLoading: balanceLoading,
    isError: balanceFailed,
    refetch: refetchBalance,
  } = useReadContract({
    address: invoice?.settleToken,
    abi: ERC20_ABI,
    functionName: 'balanceOf',
    args: [address ?? '0x0000000000000000000000000000000000000000'],
    chainId: invoice?.chainId,
    query: { enabled: Boolean(invoice && address) },
  });

  // The payment noted for this invoice (lib/commerce/sentPayments.ts) is judged here after a
  // reload, from another tab, and when the wallet answered after the page was left.
  const sentKey = invoice ? sentPaymentKey(invoice) : null;
  const noted = useSyncExternalStore(subscribeSentPayments, () => (sentKey ? readSentPayment(sentKey) : null), () => null);
  const asked = useSyncExternalStore(subscribeSentPayments, () => (sentKey ? isAsking(sentKey) : false), () => false);
  const askMark = useSyncExternalStore(subscribeSentPayments, () => (sentKey ? readAsk(sentKey) : null), () => null);
  const [pressedKey, setPressedKey] = useState<string | null>(null);
  // The ask whose release was refused because another tab still waits on it (its mark, or '').
  const [stillAskingFor, setStillAskingFor] = useState<string | null>(null);
  const waitsElsewhere = stillAskingFor !== null && stillAskingFor === (askMark ?? '');
  // That tab writes nothing when it is closed or reloaded: only its lock goes, so the lock is watched.
  useEffect(() => {
    if (!sentKey || !waitsElsewhere) return;
    let shown = true;
    const watch = setInterval(() => {
      void askLockIsHeld(sentKey).then((held) => {
        if (shown && !held) setStillAskingFor(null);
      });
    }, 1000);
    return () => {
      shown = false;
      clearInterval(watch);
    };
  }, [sentKey, waitsElsewhere]);
  // The refusal is drawn under the button that was pressed, where a phone's bottom bar can cover
  // it and the press would look dead. Each refused press brings it onto the screen.
  const [refused, setRefused] = useState<{ button: HTMLElement } | null>(null);
  useEffect(() => {
    const line = refused?.button.nextElementSibling;
    if (line?.hasAttribute('data-still-waiting')) bringIntoView(line, { block: 'nearest' });
  }, [refused]);

  const { writeContractAsync, data: txHash, isPending, reset } = useWriteContract();
  // wagmi's own hash belongs to the invoice it was pressed on, never to another one drawn here.
  const hash = noted ?? (pressedKey === null || pressedKey === sentKey ? txHash : undefined);
  const receiptQuery = useWaitForTransactionReceipt({
    hash,
    chainId: invoice?.chainId,
    onReplaced: noteReplacement,
    timeout: RECEIPT_WAIT_TIMEOUT_MS,
  });
  const { data: receipt, isLoading: isConfirming, isSuccess: isReceiptFetched } = receiptQuery;
  // AUDIT (receipt-status, 2026-08-24): wagmi's `isSuccess` only means the receipt
  // was FETCHED. Only `receipt.status === 'success'` is a real success, and since
  // 2026-09-02 not even that is enough: judgeReceipt reads the logs.
  //
  // 2026-09-17: and a revert never arrives as a receipt at all — wagmi THROWS on
  // a reverted receipt, so judgeReceipt's "this transaction reverted" verdict
  // never rendered. A reverted transfer, and one whose receipt could not be read,
  // both left the panel empty with "Pay the exact amount" re-armed: for the
  // second, an invitation to pay twice. receiptOutcome tells them apart.
  //
  // And a receipt is only proof of its OWN transaction. When the wallet replaces
  // the payment at its nonce, the wait resolves with the REPLACEMENT's receipt
  // (lib/txErrors.ts): a cancel's is a success with no logs, and judging it here
  // judged the cancel. A speed-up's is the payment itself, but under a new hash,
  // and the proof link and the merchant's record were both bound to the hash
  // that never mined. `paidHash` is the one that did.
  const outcome = receiptOutcome(receiptQuery, hash);
  const { isReverted, isReceiptUnreadable, isReplaced } = outcome;
  const replacementHash = outcome.replacement?.hash;
  const replacementReason = outcome.replacement?.reason;
  const paidHash = replacementReason === 'repriced' ? replacementHash : hash;
  // A speed-up is the same payment under a new hash, and the old one never mines.
  useEffect(() => {
    if (sentKey && replacementReason === 'repriced' && replacementHash) recordSentPayment(sentKey, replacementHash);
  }, [sentKey, replacementReason, replacementHash]);
  // 'You hold the token' is said from a balance read, and a payment that lands or reverts changes it.
  useEffect(() => {
    if (isReceiptFetched || isReverted) void refetchBalance();
  }, [isReceiptFetched, isReverted, refetchBalance]);
  // No money moved on a revert or a cancel. Anything else sent may have paid, so Pay stays off.
  const noMoneyMoved = isReverted || replacementReason === 'cancelled';
  const spent = hash !== undefined && !noMoneyMoved;
  const waiting = isPending || asked || (hash !== undefined && isConfirming);
  const { data: block } = useBlock({
    blockNumber: receipt?.blockNumber,
    chainId: invoice?.chainId,
    query: { enabled: receipt?.blockNumber !== undefined && invoice !== null },
  });

  const verdict = useMemo(
    () =>
      invoice && receipt && !isReplaced
        ? judgeReceipt(
            invoice,
            { status: receipt.status, logs: receipt.logs },
            block ? { timestamp: block.timestamp } : null,
          )
        : invoice && isReverted
          // wagmi read this receipt, saw `reverted`, and threw instead of
          // returning it. The status is all a revert verdict reads.
          ? judgeReceipt(invoice, { status: 'reverted', logs: [] }, null)
          : null,
    [invoice, receipt, block, isReverted, isReplaced],
  );
  // The exact transfer is in the receipt and only its block is older than the invoice: the
  // merchant has the money and the proof is what is refused. Never an offer to pay again.
  const paidBeforeDate =
    invoice !== null &&
    !!receipt &&
    !isReplaced &&
    verdict?.verification === 'chain-refuted' &&
    judgeReceipt(invoice, { status: receipt.status, logs: receipt.logs }, null).verification === 'chain-confirmed';

  // Three states, not two. `undefined` from a read that has not answered is not
  // a balance and must never be compared against the invoice.
  const balance: { kind: 'reading' } | { kind: 'unread' } | { kind: 'read'; value: bigint } | { kind: 'none' } =
    !invoice || !address
      ? { kind: 'none' }
      : balanceLoading
        ? { kind: 'reading' }
        : typeof settleBalance === 'bigint'
          ? { kind: 'read', value: settleBalance }
          : balanceFailed || settleBalance === undefined
            ? { kind: 'unread' }
            : { kind: 'unread' };

  const holdsEnough = invoice !== null && balance.kind === 'read' && balance.value >= invoice.settleAmount;
  const knownShort = invoice !== null && balance.kind === 'read' && balance.value < invoice.settleAmount;

  function payNow(button: HTMLElement) {
    if (!invoice || !address || !sentKey || isAsking(sentKey) || readAsk(sentKey) !== null) return;
    // The plan's clock is from when it was built: a page that slept can be pressed after the invoice lapsed.
    if (invoiceLifecycle(invoice, Math.floor(Date.now() / 1000)) !== 'open') return quote.refresh();
    // Whether storage lets this debt be asked for now: another tab may have paid since this button was drawn.
    const mayAsk = () => {
      const out = readSentPayment(sentKey);
      return readAsk(sentKey) === null && (out === null || (out === hash && noMoneyMoved));
    };
    if (!mayAsk()) return;
    // Taken here and now, so a second press on this page never reaches the lock as another tab's.
    setAsking(sentKey, true);
    askUnderLock(
      sentKey,
      () => {
        // Only the page holding the lock is between its check and its mark: look once more.
        if (!mayAsk()) {
          setAsking(sentKey, false);
          return Promise.resolve();
        }
        letGo();
        setPressedKey(sentKey);
        const ask = markAsked(sentKey);
        // Noted from the promise, which still answers when the page has been left.
        return writeContractAsync({
          address: invoice.settleToken,
          abi: ERC20_ABI,
          functionName: 'transfer',
          // The INVOICE amount. Never a balance, never a quote output.
          args: [invoice.merchant, invoice.settleAmount],
          chainId: invoice.chainId,
        })
          .then(
            (sentHash) => {
              recordSentPayment(sentKey, sentHash);
              clearAsk(sentKey, ask);
            },
            (e) => (nothingWasSent(e) ? clearAsk(sentKey, ask) : markAskUnclear(sentKey, ask)),
          )
          .finally(() => setAsking(sentKey, false));
      },
      () => {
        // Another page is asking its wallet for this invoice: this one asks nothing and says so.
        setAsking(sentKey, false);
        setRefused({ button });
        setStillAskingFor(readAsk(sentKey) ?? '');
      },
    );
  }

  /** Stop judging the payment that was out. */
  function letGo() {
    if (sentKey) forgetSentPayment(sentKey);
    reset();
    setPosted({ kind: 'idle' });
  }

  /** The buyer pressed "I checked my wallet": not while a tab of this page still waits on the wallet. */
  async function checkedWallet(button: HTMLElement) {
    if (!sentKey) return;
    // Another tab may have answered before this page was told: it shows what is gone, so it lets
    // nothing go and draws what storage holds now. A page may never be told (the browser's page cache).
    const stale = () => readSentPayment(sentKey) !== noted || readAsk(sentKey) !== askMark;
    const waitingTab = await anotherTabIsAsking(sentKey);
    if (stale()) return rereadSentPayments();
    if (waitingTab) {
      setRefused({ button });
      return setStillAskingFor(readAsk(sentKey) ?? '');
    }
    setStillAskingFor(null);
    letGo();
  }

  async function reportPayment() {
    // Who sent it, from the receipt: after a reload another account, or none, may be connected.
    const payer = receipt?.from ?? address;
    if (!invoice || !payer || !paidHash) return;
    try {
      const res = await recordSettlement({ invoiceId: invoice.id, txHash: paidHash, payer }, { fetchImpl });
      setPosted({
        kind: 'sent',
        detail:
          `The merchant's store recorded this as "${res.verification}". That row is a claim the store wrote ` +
          'down; the proof link below is read from the chain and needs no store at all.',
      });
    } catch (err) {
      setPosted({
        kind: 'failed',
        detail:
          (err as Error)?.message ??
          'The record could not be written. Your transaction is unaffected — keep the hash and send the proof link.',
      });
    }
  }

  // ─── Nothing to pay ───────────────────────────────────────────────────────

  if (link.status === 'none' && !invoiceId) {
    return (
      <section className={`relative isolate ${CARD}`}>
        <CardArt pageId="checkout" idx={2} />
        <h2 className="text-sm font-semibold text-white">No invoice</h2>
        <p className="mt-2 text-[13px] leading-relaxed text-white/70">
          Open the payment link your merchant gave you.
        </p>
        <FinePrint className="mt-1">
          <p>
            A payment link looks like <code className="text-white/85">/checkout#i=…</code> (signed by the
            merchant, verified here) or <code className="text-white/85">/checkout?invoice=…</code> (a short link
            the merchant published). Nothing is claimed here about any invoice.
          </p>
        </FinePrint>
      </section>
    );
  }

  // ─── The link itself ──────────────────────────────────────────────────────

  if (link.status === 'unreadable') {
    return (
      <section className={`relative isolate ${CARD}`}>
        <CardArt pageId="checkout" idx={2} />
        <h2 className="text-sm font-semibold text-white">This is not a payment link this build can read</h2>
        <p className="mt-2 text-[13px] leading-relaxed text-white/75">{link.detail}</p>
        <FinePrint className="mt-1">
          <p>
            Nothing here is a statement about any merchant. A chat app that truncates long links, or a newer
            version of this format, both land here.
          </p>
        </FinePrint>
      </section>
    );
  }

  if (link.status === 'verifying') {
    return (
      <section className={`relative isolate ${CARD}`} aria-busy="true">
        <CardArt pageId="checkout" idx={2} />
        <p className="text-[13px] text-white/70">Checking the merchant signature…</p>
      </section>
    );
  }

  if (link.status === 'forged') {
    return (
      <section className={`relative isolate ${ROSE_CARD}`}>
        <CardArt pageId="checkout" idx={2} />
        <h2 className="text-sm font-semibold text-white">This link does not verify</h2>
        <p className="mt-2 break-all text-[13px] leading-relaxed text-white/85">
          The signature does not verify against {link.merchant}. Nothing is offered to pay.
        </p>
        <FinePrint className="mt-1">
          <p>Either the link was edited after it was signed, or it was never signed by that wallet.</p>
        </FinePrint>
      </section>
    );
  }

  if (link.status === 'unverifiable') {
    return (
      <section className={`relative isolate ${AMBER_CARD}`}>
        <CardArt pageId="checkout" idx={2} />
        <h2 className="text-sm font-semibold text-white">The merchant signature could not be checked</h2>
        <p className="mt-2 text-[13px] leading-relaxed text-white/85">{link.detail}.</p>
        <div className="mt-1 text-[12px] text-white/70">
          <Tell short="Our connection, not a fake link">This is about this browser's connection, not the link. Do not conclude it is fake.</Tell>
        </div>
        <button type="button" onClick={link.retry} className="btn-secondary mt-3 min-h-11 px-4 py-1.5 text-[12px]">
          Try again
        </button>
      </section>
    );
  }

  // ─── The store path, unchanged ────────────────────────────────────────────

  if (link.status === 'none') {
    if (invoiceState.status === 'loading' || invoiceState.status === 'idle') {
      return (
        <section className={`relative isolate ${CARD}`} aria-busy="true">
          <CardArt pageId="checkout" idx={2} />
          <p className="text-[13px] text-white/70">Reading the invoice…</p>
        </section>
      );
    }
    if (invoiceState.status !== 'found' || !invoice) {
      // The two failures are kept apart in the copy, because a buyer told "this
      // invoice does not exist" when the truth is "we could not ask" concludes
      // they were phished.
      const missing = invoiceState.status === 'missing';
      return (
        <section className={`relative isolate ${missing ? CARD : AMBER_CARD}`}>
          <CardArt pageId="checkout" idx={2} />
          <h2 className="text-sm font-semibold text-white">
            {missing ? 'No invoice is published under that id' : 'The invoice could not be read'}
          </h2>
          <p className="mt-2 text-[13px] leading-relaxed text-white/75">{invoiceState.detail}</p>
          {!missing ? (
            <div className="mt-2 text-[12px] leading-relaxed text-white/60">
              <Tell short="Our side, not a fake link">This is about this deployment, not your merchant's invoice. Do not conclude the link is fake.</Tell>
            </div>
          ) : null}
          <button
            type="button"
            onClick={invoiceState.reload}
            className="btn-secondary mt-3 min-h-11 px-4 py-1.5 text-[12px]"
          >
            Try again
          </button>
          {invoiceState.operatorStep ? (
            <FinePrint summary="For the operator" className="mt-1">
              <p>Operator: {invoiceState.operatorStep}</p>
            </FinePrint>
          ) : null}
        </section>
      );
    }
  }

  if (!invoice) return null;

  const due = `${formatScaled(invoice.settleAmount, invoice.settleDecimals)} ${invoice.settleSymbol}`;
  // A proof link carries a payment's hash: it is for checking, and offers nothing to pay.
  const proofLink = link.status === 'verified' && link.tx !== null;
  const canPay = tokenCheck.verdict === 'matches' && !!quote.plan && canSign(quote.plan) && !proofLink;
  // The wallet was asked and no page is waiting for it now: held until the buyer says they checked.
  const unanswered = askMark !== null && !asked && !spent && !proofLink;
  // The button stays, disabled, while a payment is being answered, and goes once one is out.
  const offerPay = canPay && !unanswered && (waiting || !spent);
  // Drawn right under the button that was refused, Pay or "I checked my wallet".
  const stillWaiting = (
    <div role="status" data-still-waiting className="mt-2">
      <p className="text-[12px] leading-relaxed text-amber-200/90">
        The tab where you pressed Pay is still waiting for your wallet. Approve or refuse the request in your wallet and
        this page updates by itself.
      </p>
      <FinePrint
        summary="My wallet shows no request"
        onToggle={(e) => {
          if (e.currentTarget.open) bringIntoView(e.currentTarget, { block: 'nearest' });
        }}
      >
        <p>
          If your wallet shows no payment either, close the tab where you pressed Pay, then press the button above again.
        </p>
      </FinePrint>
    </div>
  );
  const release = (label: string) => (
    <>
      <button
        type="button"
        onClick={(e) => void checkedWallet(e.currentTarget)}
        className="btn-secondary mt-2 min-h-11 px-4 py-1.5 text-[12px]"
      >
        {label}
      </button>
      {waitsElsewhere ? stillWaiting : null}
    </>
  );

  return (
    <div className="space-y-4">
      {signedInvoice ? (
        <section className={`relative isolate ${CARD}`}>
          <CardArt pageId="checkout" idx={3} />
          <h2 className="text-sm font-semibold text-white">Signed by the merchant</h2>
          <p className="mt-2 break-all text-[13px] leading-relaxed text-white/85">
            Signed by {signedInvoice.merchant} on chain {signedInvoice.chainId}.
          </p>
          <p className="mt-2 text-[13px] leading-relaxed text-amber-200/90">
            Compare the address with the one your merchant gave you.
          </p>
          <FinePrint summary="What a signature proves" className="mt-1">
            <p>
              The signature proves nothing in this link changed since that wallet signed it. It does not prove the
              wallet belongs to who you think. The note below is the merchant's own words; nothing here vouches for
              what it says.
            </p>
          </FinePrint>
        </section>
      ) : null}

      <section className={`relative isolate ${CARD}`}>
        <CardArt pageId="checkout" idx={4} />
        <h2 className="text-sm font-semibold text-white">Invoice {invoice.id}</h2>
        <p className="mt-2 text-[12px] text-white/60">
          Due: {due} on chain {invoice.chainId}
        </p>
        {invoice.memo ? (
          <>
            <p className="mt-3 text-[11px] uppercase tracking-wide text-white/55">
              Merchant's note — signed, not checked
            </p>
            <p className="mt-1 text-[13px] text-white/75">{invoice.memo}</p>
          </>
        ) : null}

        <label htmlFor="checkout-pay-token" className="mt-4 block text-[11px] uppercase tracking-wide text-white/55">
          Pay in
          <select
            id="checkout-pay-token"
            value={payToken?.address ?? ''}
            onChange={(e) => setPayTokenAddress(e.target.value)}
            className="mt-1 block min-h-11 rounded-md border border-white/20 bg-black/40 px-2 py-1 text-xs text-white"
          >
            {payTokenOptions.map((t) => (
              <option key={t.address} value={t.address}>
                {t.symbol}
              </option>
            ))}
          </select>
        </label>
        {!routesQuotedHere ? (
          <div className="mt-2 text-[12px] leading-relaxed text-white/60">
            <Tell short="Routes quoted on Ethereum only">
              Routes are quoted on Ethereum only in this build; on chain {invoice.chainId} this checkout accepts
              the settlement asset directly.
            </Tell>
          </div>
        ) : null}
      </section>

      {/* ── The signed token, re-read from the chain ───────────────────── */}

      {tokenCheck.status === 'reading' || tokenCheck.status === 'idle' ? (
        <section className={`relative isolate ${CARD}`} aria-busy="true">
          <CardArt pageId="checkout" idx={5} />
          <p className="text-[13px] text-white/70">
            Reading the settlement token from chain {invoice.chainId}…
          </p>
        </section>
      ) : null}

      {tokenCheck.verdict === 'unread' ? (
        <section className={`relative isolate ${AMBER_CARD}`}>
          <CardArt pageId="checkout" idx={5} />
          <h2 className="text-sm font-semibold text-white">The settlement token could not be read</h2>
          <div className="mt-2 text-[13px] leading-relaxed text-white/85 break-all">
            <Tell tone="warn" short="Our connection, not the invoice">
              Nothing answered on chain {invoice.chainId} for {invoice.settleToken}. This is about this browser's
              connection, not the invoice.
            </Tell>
          </div>
          <button
            type="button"
            onClick={tokenCheck.retry}
            className="btn-secondary mt-3 min-h-11 px-4 py-1.5 text-[12px]"
          >
            Try again
          </button>
        </section>
      ) : null}

      {tokenCheck.verdict === 'no-code' ? (
        <section className={`relative isolate ${ROSE_CARD}`}>
          <CardArt pageId="checkout" idx={5} />
          <h2 className="text-sm font-semibold text-white">There is no contract at that address</h2>
          <div className="mt-2 break-all text-[13px] leading-relaxed text-white/85">
            <Tell tone="bad" short="No contract there: nothing to sign">
              Chain {invoice.chainId} has no code at {invoice.settleToken}, so nothing could be paid to it.
              Nothing is offered to sign.
            </Tell>
          </div>
        </section>
      ) : null}

      {tokenCheck.verdict === 'mismatch' ? (
        <section className={`relative isolate ${ROSE_CARD}`}>
          <CardArt pageId="checkout" idx={5} />
          <h2 className="text-sm font-semibold text-white">That address is not the token this invoice names</h2>
          <div className="mt-2 break-all text-[13px] leading-relaxed text-white/85">
            <Tell tone="bad" short={`Not the ${invoice.settleSymbol} signed for: nothing to sign`}>
              The contract at {invoice.settleToken} reports a different symbol or a different decimal count than
              the {invoice.settleSymbol} ({invoice.settleDecimals} decimals) the invoice was signed for. Nothing
              is offered to sign.
            </Tell>
          </div>
        </section>
      ) : null}

      {/* ── The plan ───────────────────────────────────────────────────── */}

      {tokenCheck.verdict === 'matches' ? (
        <>
          {quote.status === 'quoting' ? (
            <section className={`relative isolate ${CARD}`} aria-busy="true">
              <CardArt pageId="checkout" idx={6} />
              <p className="text-[13px] text-white/70">Pricing this payment…</p>
            </section>
          ) : quote.plan ? (
            <SettlementDisclosure plan={quote.plan} onRefreshQuote={quote.refresh} />
          ) : null}

          {quote.detail ? <p className="text-[12px] leading-relaxed text-amber-200/85">{quote.detail}</p> : null}
        </>
      ) : null}

      {proofLink ? (
        <div className="text-[13px] leading-relaxed text-white/75">
          <Tell short="Proof link: nothing to pay here">
            This is a proof link, so nothing is offered to pay here. To pay, open the invoice link the merchant sent.
          </Tell>
        </div>
      ) : null}

      {/* ── Pay, and what became of the payment ────────────────────────── */}

      {canPay || hash !== undefined || unanswered ? (
        <section className={`relative isolate ${CARD}`}>
          <CardArt pageId="checkout" idx={7} />
          {offerPay && balance.kind === 'reading' ? (
            <p className="text-[13px] text-white/70" aria-busy="true">
              Reading your {invoice.settleSymbol} balance…
            </p>
          ) : null}

          {offerPay && balance.kind === 'unread' ? (
            <>
              <div className="text-[13px] leading-relaxed text-white/85">
                <Tell tone="warn" short={`${invoice.settleSymbol} balance not read`}>
                  Your {invoice.settleSymbol} balance on chain {invoice.chainId} could not be read. That is the
                  RPC, not your wallet.
                </Tell>
              </div>
              <button
                type="button"
                onClick={() => void refetchBalance()}
                className="btn-secondary mt-3 min-h-11 px-4 py-1.5 text-[12px]"
              >
                Try again
              </button>
            </>
          ) : null}

          {offerPay && holdsEnough ? (
            <>
              <p className="text-[13px] leading-relaxed text-white/75">
                You hold the {invoice.settleSymbol}. This signs one transfer of exactly {due} to the merchant.
              </p>
              <button
                type="button"
                onClick={(e) => payNow(e.currentTarget)}
                disabled={waiting}
                className="btn-primary mt-3 min-h-11 px-5 py-2 text-[13px]"
              >
                {isPending || asked
                  ? 'Confirm in your wallet…'
                  : waiting
                    ? 'Waiting for the chain…'
                    : 'Pay the exact amount'}
              </button>
              {waitsElsewhere && !spent ? stillWaiting : null}
            </>
          ) : null}

          {canPay && !spent && !unanswered && knownShort ? (
            <>
              <p className="text-[13px] font-medium text-white">Step 1 happens on the trade surface</p>
              <p className="mt-2 text-[13px] leading-relaxed text-white/75">
                Get {due} on{' '}
                <Link to="/swap" className="underline">
                  the trade page
                </Link>
                , then sign the exact transfer here.
              </p>
              <FinePrint summary="Why no swap here" className="mt-1">
                <p>
                  This checkout does not swap for you. The routers it compares are quote-only on this
                  deployment, so a swap signed here would fill at a price other than the one shown above.
                </p>
              </FinePrint>
            </>
          ) : null}

          {unanswered ? (
            <div className="rounded-lg border border-amber-400/30 bg-amber-400/[0.06] p-3">
              <p role="status" className="text-[13px] leading-relaxed text-white/85">
                {askMark.endsWith('!')
                  ? 'Your wallet answered with an error that does not say whether the payment was sent, so it may still go through.'
                  : 'We asked your wallet to confirm this payment and have not seen the answer, so we cannot tell whether it was sent.'}
              </p>
              <p className="mt-2 text-[13px] leading-relaxed text-white/75">
                Paying again could send {due} a second time. If your wallet is still asking, answer it there first. If
                it shows the payment went through, you have paid: do not pay again, and send your merchant the
                transaction from your wallet.
              </p>
              {release(PAY_AGAIN)}
            </div>
          ) : null}

          {hash !== undefined && isConfirming && hash !== txHash ? (
            <div className="mt-4 rounded-lg border border-amber-400/30 bg-amber-400/[0.06] p-3">
              <p className="text-[13px] leading-relaxed text-white/85">
                {shortHash(hash)} was sent from this browser and is not answered yet.
              </p>
              <div className="mt-2 text-[13px] leading-relaxed text-white/75">
                <Tell tone="warn" short={`Paying again would send ${due} a second time`}>{STILL_PENDING_ADVICE}</Tell>
              </div>
              <a
                href={getTxUrl(invoice.chainId, hash)}
                target="_blank"
                rel="noopener noreferrer"
                className="btn-secondary mt-3 inline-flex min-h-11 items-center px-4 py-1.5 text-[12px]"
              >
                Check on the explorer
              </a>
              <div>{release(PAY_AGAIN)}</div>
            </div>
          ) : null}

          {(isReceiptFetched || isReverted) && paidHash && verdict ? (
            <div
              className={`mt-4 rounded-lg border p-3 ${
                verdict.verification === 'chain-confirmed'
                  ? 'border-emerald-400/25 bg-emerald-400/[0.06]'
                  : paidBeforeDate
                    ? 'border-amber-400/30 bg-amber-400/[0.06]'
                    : 'border-rose-400/30 bg-rose-400/[0.06]'
              }`}
            >
              <p className="text-[13px] leading-relaxed text-white/85">
                {verdict.verification === 'chain-confirmed'
                  ? `Paid. This transaction sent ${due} to the merchant.`
                  : paidBeforeDate
                    ? `This transaction sent ${due} to the merchant, in a block dated before this invoice, so its proof link would not verify. Do not pay again: send the merchant the hash below.`
                    : `Not paid. This transaction did not send ${due} to the merchant.`}
              </p>
              {verdict.verification === 'chain-refuted' && !paidBeforeDate ? (
                <p className="mt-2 text-[13px] leading-relaxed text-white/75">{verdict.detail}</p>
              ) : null}
              <p className="mt-2 text-[12px] leading-relaxed text-white/60">
                {receipt?.blockNumber !== undefined ? `As of block ${receipt.blockNumber.toString()}` : 'As of the receipt'}
                {verdict.verification !== 'chain-confirmed'
                  ? ''
                  : verdict.minedAt !== null
                    ? ` (chain time ${new Date(verdict.minedAt * 1000).toISOString()})`
                    : ', block time not read'}
                .
              </p>
              <p className="mt-2 break-all font-mono text-[11px] text-white/60">{paidHash}</p>

              {verdict.verification === 'chain-confirmed' && link.status === 'verified' ? (
                <div className="mt-3">
                  <p className="text-[12px] font-medium text-white/85">Proof of payment</p>
                  <p className="mt-1 text-[12px] leading-relaxed text-white/70">
                    Send this to the merchant, and keep the hash.
                  </p>
                  <code className="mt-2 block break-all rounded bg-black/40 px-2 py-1 text-[11px] text-white/85">
                    {paymentLinkUrl(link.payload, paidHash)}
                  </code>
                  <CopyButton
                    text={paymentLinkUrl(link.payload, paidHash)}
                    display="Copy the proof link"
                    className="btn-secondary mt-2 min-h-11 px-4 py-1.5 text-[12px]"
                  />
                  <FinePrint summary="How proof works" className="mt-1">
                    <p>
                      Anyone who opens it reads the receipt from the chain — it needs no account and no
                      server. Keep the hash: it is the only proof that binds.
                    </p>
                  </FinePrint>
                </div>
              ) : null}

              {verdict.verification === 'chain-confirmed' ? (
                posted.kind === 'idle' ? (
                  <button
                    type="button"
                    onClick={reportPayment}
                    className="btn-secondary mt-3 min-h-11 px-4 py-1.5 text-[12px]"
                  >
                    Tell the merchant
                  </button>
                ) : (
                  <div
                    className={`mt-3 text-[12px] leading-relaxed ${posted.kind === 'sent' ? 'text-white/70' : 'text-amber-200/85'}`}
                  >
                    <Tell tone={posted.kind === 'sent' ? 'info' : 'warn'} short={posted.kind === 'sent' ? 'The merchant’s store recorded it' : 'Not recorded: your payment is unaffected'}>
                      {posted.detail}
                    </Tell>
                  </div>
                )
              ) : null}

              {/* A payment the merchant has is not let go: this invoice is paid. */}
              {verdict.verification === 'chain-confirmed' || paidBeforeDate ? null : (
                <div>{release(noMoneyMoved ? 'Done' : PAY_AGAIN)}</div>
              )}
            </div>
          ) : null}

          {isReceiptUnreadable && hash ? (
            <div className="mt-4 rounded-lg border border-amber-400/30 bg-amber-400/[0.06] p-3">
              <div className="text-[13px] leading-relaxed text-white/85">
                <Tell tone="warn" short={`${shortHash(hash)} sent: result not read`}>
                  {shortHash(hash)} was sent, but its result could not be read, so we can&apos;t tell whether
                  the merchant was paid.
                </Tell>
              </div>
              <div className="mt-2 text-[13px] leading-relaxed text-white/75">
                <Tell tone="warn" short={`Paying again may send ${due} twice`}>
                  Check it on the explorer before you pay again: if it landed, paying again sends {due} a
                  second time. {STILL_PENDING_ADVICE}
                </Tell>
              </div>
              <p className="mt-2 break-all font-mono text-[11px] text-white/60">{hash}</p>
              <a
                href={getTxUrl(invoice.chainId, hash)}
                target="_blank"
                rel="noopener noreferrer"
                className="btn-secondary mt-3 inline-flex min-h-11 items-center px-4 py-1.5 text-[12px]"
              >
                Check on the explorer
              </a>
              <div>{release(PAY_AGAIN)}</div>
            </div>
          ) : null}

          {isReplaced && replacementHash && hash ? (
            <div className="mt-4 rounded-lg border border-amber-400/30 bg-amber-400/[0.06] p-3">
              <div className="text-[13px] leading-relaxed text-white/85">
                <Tell
                  tone="warn"
                  short={replacementReason === 'cancelled' ? 'Your wallet cancelled it: merchant not paid' : replacementReason === 'replaced' ? 'Your wallet swapped it out: not paid as sent' : 'Another transaction took its place'}
                >
                {replacementReason === 'cancelled'
                  ? `${shortHash(hash)} was cancelled in your wallet: an empty transaction confirmed in its place, so this payment did not happen and the merchant was not paid by it.`
                  : replacementReason === 'replaced'
                    ? `Your wallet replaced ${shortHash(hash)} with a different transaction, which confirmed in its place, so this payment did not happen as sent.`
                    : `Another transaction from your wallet confirmed in place of ${shortHash(hash)}. If you sped it up, the merchant may have been paid under the new hash; if you cancelled or changed it, they were not.`}
                </Tell>
              </div>
              <p className="mt-2 text-[13px] leading-relaxed text-white/75">
                Check what confirmed on the explorer before you pay again.
              </p>
              <p className="mt-2 break-all font-mono text-[11px] text-white/60">{replacementHash}</p>
              <a
                href={getTxUrl(invoice.chainId, replacementHash)}
                target="_blank"
                rel="noopener noreferrer"
                className="btn-secondary mt-3 inline-flex min-h-11 items-center px-4 py-1.5 text-[12px]"
              >
                Check on the explorer
              </a>
              <div>{release(noMoneyMoved ? 'Done' : PAY_AGAIN)}</div>
            </div>
          ) : null}
        </section>
      ) : null}

      {/* A proof link the buyer re-opened: the hash was signed by somebody else's
          browser, so nothing here is in hand and the panel reads it fresh. */}
      {link.status === 'verified' && link.tx ? (
        <ProofOfPaymentPanel invoice={invoice} txHash={link.tx} />
      ) : null}
    </div>
  );
}

export default CheckoutWidget;
