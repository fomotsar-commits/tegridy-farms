// An invoice is paid once. The buyer's page must not offer the same debt again after the
// payment confirms, after a reload or leaving the page, or beside a tab that already paid it.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import {
  CallExecutionError,
  ExecutionRevertedError,
  TransactionReceiptNotFoundError,
  encodeAbiParameters,
  encodeEventTopics,
  erc20Abi,
  pad,
  type Log,
} from 'viem';

const MERCHANT = '0x1111111111111111111111111111111111111111' as const;
const BUYER = '0x2222222222222222222222222222222222222222' as const;
const WETH = '0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2' as const;
const HASH = `0x${'ab'.repeat(32)}` as const;
const NOW = Math.floor(Date.now() / 1000);

type Receipt = { status: 'success'; logs: Log[]; blockNumber: bigint; transactionHash: string };
/** What the chain says about a hash. Unlisted: still pending. */
type Answer = Receipt | 'reverted' | 'unreadable';

const h = vi.hoisted(() => ({
  answers: new Map<string, unknown>(),
  replaced: new Map<string, string>(),
  balance: 0n as bigint,
  /** The connected account; undefined is no wallet. */
  account: undefined as string | undefined,
  /** What the wallet is asked to send; resolves with the hash. */
  send: vi.fn(),
  waits: [] as { hash?: string; chainId?: number }[],
  /** The balance read asked for again. */
  refetch: vi.fn(),
}));

const publicClient = {
  getCode: () => Promise.resolve('0x60006000'),
  readContract: ({ functionName }: { functionName: string }) => Promise.resolve(functionName === 'symbol' ? 'WETH' : 18),
};

vi.mock('wagmi', async () => {
  const { useState } = await import('react');
  return {
    useAccount: () => ({ address: h.account, isConnected: !!h.account, chain: { id: 1 } }),
    useChainId: () => 1,
    usePublicClient: () => publicClient,
    useReadContract: () => ({ data: h.balance, isLoading: false, isError: false, refetch: h.refetch }),
    useBlock: ({ blockNumber }: { blockNumber?: bigint }) => ({ data: blockNumber ? { timestamp: BigInt(NOW) } : undefined }),
    // As wagmi: the hash is this mount's own state, gone with the component.
    useWriteContract: () => {
      const [data, setData] = useState<string | undefined>(undefined);
      const writeContractAsync = async (args: unknown) => {
        const hash = (await h.send(args)) as string;
        setData(hash);
        return hash;
      };
      return {
        writeContractAsync,
        writeContract: (args: unknown) => void writeContractAsync(args).catch(() => {}),
        data,
        isPending: false,
        reset: () => setData(undefined),
      };
    },
    useWaitForTransactionReceipt: ({ hash, chainId, onReplaced }: { hash?: string; chainId?: number; onReplaced?: (r: unknown) => void }) => {
      h.waits.push({ hash, chainId });
      const reason = hash ? h.replaced.get(hash) : undefined;
      if (hash && reason) onReplaced?.({ reason, replacedTransaction: { hash } });
      const answer = (hash ? h.answers.get(hash) : undefined) as Answer | undefined;
      const read = typeof answer === 'object';
      const error =
        answer === 'reverted' ? new CallExecutionError(new ExecutionRevertedError({ message: 'execution reverted' }), {})
        : answer === 'unreadable' ? new TransactionReceiptNotFoundError({ hash: hash as `0x${string}` })
        : null;
      return { data: read ? answer : undefined, isLoading: !!hash && !answer, isSuccess: read, isError: !!error, error };
    },
  };
});

import type { Invoice } from '../../lib/commerce/invoice';
import type { PaymentLinkState } from '../../hooks/usePaymentLink';
import { CheckoutWidget } from './CheckoutWidget';
import { NO_FUNDS, REFUSED, REQUEST_EXPIRED, walletError } from '../../test-utils/walletErrors';
import { recordSentPayment, sentPaymentKey } from '../../lib/commerce/sentPayments';

function invoice(over: Partial<Invoice> = {}): Invoice {
  return {
    id: 'inv-abc234def567',
    merchant: MERCHANT,
    chainId: 1,
    settleToken: WETH,
    settleSymbol: 'WETH',
    settleDecimals: 18,
    settleAmount: 10n ** 18n,
    memo: 'one towel, delivered',
    expiresAt: NOW + 900,
    createdAt: NOW - 60,
    ...over,
  };
}

function verified(over: Partial<Invoice> = {}): PaymentLinkState {
  return { status: 'verified', invoice: invoice(over), signature: `0x${'cd'.repeat(65)}`, payload: 'PAYLOAD', tx: null };
}

function paid(hash: string = HASH, value: bigint = 10n ** 18n): Receipt {
  const log = {
    address: WETH,
    topics: encodeEventTopics({ abi: erc20Abi, eventName: 'Transfer', args: { from: BUYER, to: MERCHANT } }),
    data: encodeAbiParameters([{ type: 'uint256' }], [value]),
    blockNumber: 21_000_000n,
    blockHash: pad('0x01', { size: 32 }),
    transactionHash: hash,
    transactionIndex: 1,
    logIndex: 0,
    removed: false,
  } as unknown as Log;
  return { status: 'success', logs: [log], blockNumber: 21_000_000n, transactionHash: hash };
}

const page = (link: PaymentLinkState, fetchImpl?: typeof fetch) => (
  <MemoryRouter>
    <CheckoutWidget invoiceId={null} link={link} fetchImpl={fetchImpl} />
  </MemoryRouter>
);
const draw = (link: PaymentLinkState = verified(), fetchImpl?: typeof fetch) => render(page(link, fetchImpl));

const payButton = () => screen.queryByRole('button', { name: /pay the exact amount|waiting for the chain|confirm in your wallet/i });
const release = () => screen.queryByRole('button', { name: /let me pay again/i });

async function press() {
  const button = await screen.findByRole('button', { name: /pay the exact amount/i });
  await act(async () => {
    fireEvent.click(button);
  });
}

/**
 * The browser's Web Locks, shared by every page of the test as by every tab of a browser. `leave`
 * is a tab closing or reloading: its locks go, though its requests were never answered.
 */
function browserLocks() {
  type Cb = (lock: { name: string } | null) => unknown;
  // No queue: a lock is asked for once per invoice, and only held or checked.
  const held = new Map<string, object>();
  const api = {
    /** Runs when a page asks whether a lock is free, before the answer. */
    beforeCheck: undefined as (() => void) | undefined,
    leave: () => held.clear(),
    remove: () => void Reflect.deleteProperty(navigator, 'locks'),
  };
  const request = (name: string, a: { ifAvailable?: boolean } | Cb, b?: Cb) => {
    const opts = typeof a === 'function' ? {} : a;
    const cb = typeof a === 'function' ? a : (b as Cb);
    if (opts.ifAvailable) api.beforeCheck?.();
    if (opts.ifAvailable && held.has(name)) return Promise.resolve(cb(null));
    const mine = {};
    held.set(name, mine);
    return Promise.resolve(cb({ name })).finally(() => {
      if (held.get(name) === mine) held.delete(name);
    });
  };
  const query = () => Promise.resolve({ held: [...held.keys()].map((name) => ({ name })), pending: [] });
  Object.defineProperty(navigator, 'locks', { value: { request, query }, configurable: true });
  return api;
}

/** Sent, then the page is left (or reloaded: the same loss of component state). */
async function payAndLeave(link: PaymentLinkState = verified()) {
  const first = draw(link);
  await press();
  first.unmount();
}

beforeEach(() => {
  localStorage.clear();
  h.answers.clear();
  h.replaced.clear();
  h.waits.length = 0;
  h.balance = 10n ** 18n;
  h.account = BUYER;
  h.send.mockReset();
  h.refetch.mockReset();
  h.send.mockResolvedValue(HASH);
});
afterEach(() => cleanup());

describe('a paid invoice is not offered again', () => {
  it('takes the pay button away once the payment confirms, on the same page', async () => {
    h.answers.set(HASH, paid());
    draw();
    await press();
    expect(await screen.findByText(/Paid\. This transaction sent/)).toBeInTheDocument();
    await screen.findByText(/what you will sign/i);
    expect(payButton()).toBeNull();
    expect(release(), 'a confirmed payment must not be releasable').toBeNull();
    expect(screen.queryByRole('button', { name: /^done$/i })).toBeNull();
  });

  it('still says it is paid after a reload, with no pay button', async () => {
    h.answers.set(HASH, paid());
    await payAndLeave();
    draw();
    expect(await screen.findByText(/Paid\. This transaction sent/)).toBeInTheDocument();
    expect(screen.getByText('Proof of payment')).toBeInTheDocument();
    await screen.findByText(/what you will sign/i);
    expect(payButton()).toBeNull();
  });

  it('does not tell a buyer who paid to go and get more', async () => {
    h.answers.set(HASH, paid());
    await payAndLeave();
    h.balance = 0n;
    draw();
    expect(await screen.findByText(/Paid\. This transaction sent/)).toBeInTheDocument();
    await screen.findByText(/what you will sign/i);
    expect(screen.queryByText(/step 1 happens on the trade surface/i)).toBeNull();
  });

  it('keeps Pay off after a reload while the payment is still pending, on the invoice chain', async () => {
    await payAndLeave();
    h.waits.length = 0;
    draw();
    expect(await screen.findByRole('button', { name: /waiting for the chain/i })).toBeDisabled();
    expect(h.waits).toContainEqual({ hash: HASH, chainId: 1 });
    expect(release()).not.toBeNull();
  });

  it('notes a payment the wallet hands back after the page was left', async () => {
    let answer!: (hash: string) => void;
    h.send.mockReturnValue(new Promise<string>((resolve) => (answer = resolve)));
    const first = draw();
    await press();
    first.unmount();
    await act(async () => answer(HASH));
    draw();
    expect(await screen.findByRole('button', { name: /waiting for the chain/i })).toBeDisabled();
  });

  it('takes the button away when another tab pays', async () => {
    h.answers.set(HASH, paid());
    // The other tab is this same module's storage, written under the same key.
    await payAndLeave();
    const [key, value] = [localStorage.key(0)!, localStorage.getItem(localStorage.key(0)!)!];
    localStorage.clear();
    draw();
    expect(await screen.findByRole('button', { name: /pay the exact amount/i })).toBeInTheDocument();
    act(() => {
      localStorage.setItem(key, value);
      window.dispatchEvent(new StorageEvent('storage', { key }));
    });
    await screen.findByText(/what you will sign/i);
    expect(payButton()).toBeNull();
  });

  it('asks again right before the wallet, so a tab not yet told sends nothing', async () => {
    await payAndLeave();
    const [key, value] = [localStorage.key(0)!, localStorage.getItem(localStorage.key(0)!)!];
    localStorage.clear();
    draw();
    const button = await screen.findByRole('button', { name: /pay the exact amount/i });
    localStorage.setItem(key, value);
    h.send.mockClear();
    await act(async () => {
      fireEvent.click(button);
    });
    expect(h.send).not.toHaveBeenCalled();
  });

  it('offers nothing to pay on a proof link, which another device opens with no note', async () => {
    h.answers.set(HASH, paid());
    draw({ ...verified(), tx: HASH } as PaymentLinkState);
    expect(await screen.findByText(/this is a proof link/i)).toBeInTheDocument();
    // The token read has answered, so a Pay button would be up by now.
    await screen.findByText(/pay in/i);
    await act(async () => {});
    await screen.findByText(/what you will sign/i);
    expect(payButton()).toBeNull();
  });

  it('does not carry one invoice\'s payment to another', async () => {
    h.answers.set(HASH, paid());
    const view = draw();
    await press();
    view.rerender(page(verified({ id: 'inv-zzz999yyy888' })));
    expect(await screen.findByRole('button', { name: /pay the exact amount/i })).toBeEnabled();
    expect(screen.queryByText(/Paid\. This transaction sent/)).toBeNull();
  });
});

describe('a wallet that is still asking', () => {
  const asking = () => screen.findByRole('button', { name: /confirm in your wallet/i });

  it('is not asked again by a button drawn while it asks: tab away and back', async () => {
    let answer!: (hash: string) => void;
    h.send.mockReturnValue(new Promise<string>((resolve) => (answer = resolve)));
    const first = draw();
    await press();
    first.unmount();
    draw();
    const button = await asking();
    expect(button).toBeDisabled();
    await act(async () => {
      fireEvent.click(button);
    });
    expect(h.send).toHaveBeenCalledTimes(1);
    await act(async () => answer(HASH));
    expect(await screen.findByRole('button', { name: /waiting for the chain/i })).toBeDisabled();
  });

  it('offers Pay on that button once the wallet says no', async () => {
    let refuse!: (e: Error) => void;
    h.send.mockReturnValue(new Promise<string>((_, reject) => (refuse = reject)));
    const first = draw();
    await press();
    first.unmount();
    draw();
    await asking();
    await act(async () => refuse(new Error('User rejected the request.')));
    expect(await screen.findByRole('button', { name: /pay the exact amount/i })).toBeEnabled();
  });
});

describe('a wallet that never answered the page', () => {
  /** A page of its own, as after a reload or in another tab: it shares only the browser's storage. */
  async function freshPage(link: PaymentLinkState = verified()) {
    vi.resetModules();
    const { CheckoutWidget: Fresh } = await import('./CheckoutWidget');
    return render(
      <MemoryRouter>
        <Fresh invoiceId={null} link={link} />
      </MemoryRouter>,
    );
  }

  async function askAndLeave() {
    const first = await freshPage();
    await press();
    first.unmount();
  }

  /** The next send is answered by hand; any after it are never answered. */
  function heldAnswer() {
    const answer = {} as { resolve: (hash: string) => void; reject: (e: Error) => void };
    h.send.mockImplementation(() => new Promise<string>(() => {}));
    h.send.mockImplementationOnce(
      () => new Promise<string>((resolve, reject) => Object.assign(answer, { resolve, reject })),
    );
    return answer;
  }

  const held = () => screen.findByText(/have not seen the answer/i);
  const unclear = () => screen.findByText(/does not say whether the payment was sent/i);
  const toldByStorage = () => act(async () => void window.dispatchEvent(new StorageEvent('storage', { key: null })));
  const clickRelease = async () => {
    await held();
    await act(async () => {
      fireEvent.click(release()!);
    });
  };

  it('holds Pay after a reload while the wallet is still asking, until the buyer says they checked', async () => {
    heldAnswer();
    await askAndLeave();
    await freshPage();
    expect(await held()).toBeInTheDocument();
    // A buyer who finds it in their wallet has paid, and must not be told to pay again.
    expect(screen.getByText(/you have paid: do not pay again/i)).toBeInTheDocument();
    await screen.findByText(/what you will sign/i);
    expect(payButton()).toBeNull();
    await clickRelease();
    expect(await screen.findByRole('button', { name: /pay the exact amount/i })).toBeEnabled();
    expect(screen.queryByText(/have not seen the answer/i)).toBeNull();
  });

  it('sends nothing from a tab that has not been told another one is asking', async () => {
    heldAnswer();
    await askAndLeave();
    const [key, value] = [localStorage.key(0)!, localStorage.getItem(localStorage.key(0)!)!];
    localStorage.clear();
    await freshPage();
    const button = await screen.findByRole('button', { name: /pay the exact amount/i });
    localStorage.setItem(key, value);
    h.send.mockClear();
    await act(async () => {
      fireEvent.click(button);
    });
    expect(h.send).not.toHaveBeenCalled();
  });

  it('offers Pay on the other page once the wallet says no', async () => {
    const answer = heldAnswer();
    await askAndLeave();
    await freshPage();
    await held();
    await act(async () => answer.reject(await walletError(REFUSED)));
    await toldByStorage();
    expect(await screen.findByRole('button', { name: /pay the exact amount/i })).toBeEnabled();
  });

  it('shows the payment on the other page once the wallet hands back its hash', async () => {
    const answer = heldAnswer();
    await askAndLeave();
    await freshPage();
    await held();
    await act(async () => answer.resolve(HASH));
    await toldByStorage();
    expect(await screen.findByRole('button', { name: /waiting for the chain/i })).toBeDisabled();
    expect(screen.queryByText(/have not seen the answer/i)).toBeNull();
  });

  it('holds Pay when the wallet errs without saying whether it sent, also after a reload', async () => {
    h.send.mockRejectedValueOnce(await walletError(REQUEST_EXPIRED));
    const first = await freshPage();
    await press();
    expect(await unclear()).toBeInTheDocument();
    expect(payButton()).toBeNull();
    first.unmount();
    await freshPage();
    expect(await unclear()).toBeInTheDocument();
    await screen.findByText(/what you will sign/i);
    expect(payButton()).toBeNull();
  });

  it.each([
    ['the wallet said no', REFUSED],
    ['there is not enough ETH for the fee', NO_FUNDS],
  ])('offers Pay again, also after a reload, when %s', async (_, wallet) => {
    h.send.mockRejectedValueOnce(await walletError(wallet));
    const first = await freshPage();
    await press();
    expect(await screen.findByRole('button', { name: /pay the exact amount/i })).toBeEnabled();
    first.unmount();
    await freshPage();
    expect(await screen.findByRole('button', { name: /pay the exact amount/i })).toBeEnabled();
    expect(localStorage.length).toBe(0);
  });

  it('keeps the newer ask when an older one is refused late', async () => {
    const answer = heldAnswer();
    await askAndLeave();
    const second = await freshPage();
    await clickRelease();
    await press();
    second.unmount();
    await act(async () => answer.reject(await walletError(REFUSED)));
    await freshPage();
    expect(await held()).toBeInTheDocument();
  });

  it('does not tell a buyer whose wallet may have paid to go and get more', async () => {
    heldAnswer();
    await askAndLeave();
    h.balance = 0n;
    await freshPage();
    await held();
    await screen.findByText(/what you will sign/i);
    expect(screen.queryByText(/step 1 happens on the trade surface/i)).toBeNull();
  });

  it('still says the wallet was asked once the invoice can no longer be signed', async () => {
    heldAnswer();
    await askAndLeave();
    await freshPage(verified({ expiresAt: NOW - 1 }));
    expect(await held()).toBeInTheDocument();
  });

  describe('beside another tab that is still waiting on the wallet', () => {
    let locks: ReturnType<typeof browserLocks>;
    const waitingElsewhere = () => screen.findByText(/the tab where you pressed pay is still waiting for your wallet/i);
    beforeEach(() => {
      locks = browserLocks();
    });
    afterEach(() => locks.remove());

    it('does not let this tab say the wallet was checked, so a second request is never asked', async () => {
      heldAnswer();
      await askAndLeave();
      await freshPage();
      await act(async () => {
        await held();
        fireEvent.click(release()!);
      });
      expect(await waitingElsewhere()).toBeInTheDocument();
      expect(payButton()).toBeNull();
      expect(release()).not.toBeNull();
      expect(localStorage.length).toBe(1);
      expect(h.send).toHaveBeenCalledTimes(1);
    });

    it('lets this tab say it checked once the other tab is closed or reloaded', async () => {
      heldAnswer();
      await askAndLeave();
      locks.leave();
      await freshPage();
      await clickRelease();
      expect(await screen.findByRole('button', { name: /pay the exact amount/i })).toBeEnabled();
      expect(screen.queryByText(/still waiting for your wallet/i)).toBeNull();
    });

    it('does not forget a payment the other tab noted while this tab was asking the browser', async () => {
      heldAnswer();
      await askAndLeave();
      locks.leave();
      await freshPage();
      await held();
      locks.beforeCheck = () => localStorage.setItem(sentPaymentKey(invoice()), HASH);
      await act(async () => {
        fireEvent.click(release()!);
      });
      expect(localStorage.getItem(sentPaymentKey(invoice()))).toBe(HASH);
    });

    it('lets this same tab say it checked once its own wallet has answered with an error', async () => {
      h.send.mockRejectedValueOnce(await walletError(REQUEST_EXPIRED));
      await freshPage();
      await press();
      await unclear();
      await act(async () => {
        fireEvent.click(release()!);
      });
      expect(await screen.findByRole('button', { name: /pay the exact amount/i })).toBeEnabled();
      expect(screen.queryByText(/still waiting for your wallet/i)).toBeNull();
    });

    it('follows the other tab when its wallet says no, and drops the line', async () => {
      const answer = heldAnswer();
      await askAndLeave();
      await freshPage();
      await clickRelease();
      await waitingElsewhere();
      await act(async () => answer.reject(await walletError(REFUSED)));
      await toldByStorage();
      expect(await screen.findByRole('button', { name: /pay the exact amount/i })).toBeEnabled();
      expect(screen.queryByText(/still waiting for your wallet/i)).toBeNull();
    });

    it('follows the other tab when its wallet hands back the hash, and offers no pay again', async () => {
      const answer = heldAnswer();
      await askAndLeave();
      await freshPage();
      await clickRelease();
      await waitingElsewhere();
      await act(async () => answer.resolve(HASH));
      await toldByStorage();
      expect(await screen.findByRole('button', { name: /waiting for the chain/i })).toBeDisabled();
      expect(screen.queryByText(/still waiting for your wallet/i)).toBeNull();
    });

    it('does not forget a payment the other tab noted just before this tab was told', async () => {
      heldAnswer();
      await askAndLeave();
      await freshPage();
      await held();
      // Noted by the other tab, and this page not yet told: the button still draws the old state.
      localStorage.setItem(sentPaymentKey(invoice()), HASH);
      await act(async () => {
        fireEvent.click(release()!);
      });
      expect(localStorage.getItem(sentPaymentKey(invoice()))).toBe(HASH);
      expect(h.send).toHaveBeenCalledTimes(1);
    });

    it('shows the payment the other tab noted when this tab, never told of it, is pressed', async () => {
      heldAnswer();
      await askAndLeave();
      locks.leave();
      await freshPage();
      await held();
      // Every read the page makes on opening has landed: nothing but the press redraws it now.
      await act(() => new Promise((settled) => setTimeout(settled, 200)));
      // The other tab's wallet said yes, and no storage event reaches this page: it was in the
      // browser's page cache, or the event was lost. Its button still draws the old state.
      localStorage.setItem(sentPaymentKey(invoice()), HASH);
      localStorage.removeItem(`${sentPaymentKey(invoice())}:asked`);
      await act(() => new Promise((seen) => setTimeout(seen, 200)));
      expect(screen.queryByText(/have not seen the answer/i)).not.toBeNull();
      await act(async () => {
        fireEvent.click(release()!);
      });
      expect(await screen.findByRole('button', { name: /waiting for the chain/i })).toBeDisabled();
      expect(screen.queryByText(/have not seen the answer/i)).toBeNull();
      expect(localStorage.getItem(sentPaymentKey(invoice()))).toBe(HASH);
      expect(h.send).toHaveBeenCalledTimes(1);
    });

    it('names the tab that waits, and says the way out when the wallet shows no request', async () => {
      heldAnswer();
      await askAndLeave();
      await freshPage();
      await clickRelease();
      const said = (await waitingElsewhere()).closest('[data-still-waiting]');
      expect(said).toHaveTextContent(/approve or refuse the request in your wallet and this page updates by itself/i);
      // The way out, one press away under what the buyer would say: that tab's wallet may never answer.
      expect(said?.querySelector('summary')).toHaveTextContent(/^my wallet shows no request$/i);
      expect(said?.querySelector('details')).toHaveTextContent(
        /if your wallet shows no payment either, close the tab where you pressed pay, then press the button above again/i,
      );
      expect(said?.textContent).not.toMatch(/another tab of this page/i);
      expect(said?.textContent).not.toContain(String.fromCharCode(0x2014)); // law 1: no em dash
    });

    it('drops the line once the other tab is closed, though its wallet never answered', async () => {
      heldAnswer();
      await askAndLeave();
      await freshPage();
      await clickRelease();
      await waitingElsewhere();
      locks.leave();
      await waitFor(() => expect(screen.queryByText(/still waiting for your wallet/i)).toBeNull(), { timeout: 4000 });
      // Nothing was answered, so the page still holds Pay until the buyer says they checked.
      expect(release()).not.toBeNull();
      expect(payButton()).toBeNull();
      expect(h.send).toHaveBeenCalledTimes(1);
    });

    it('brings the line onto the screen at every refused press: a phone\'s bottom bar can cover it', async () => {
      const brought: Element[] = [];
      // jsdom has no scrollIntoView. The page's own helper (lib/bringIntoView.ts) calls it.
      Object.defineProperty(Element.prototype, 'scrollIntoView', {
        configurable: true,
        value(this: Element) {
          brought.push(this);
        },
      });
      try {
        heldAnswer();
        await askAndLeave();
        await freshPage();
        await clickRelease();
        const line = await waitingElsewhere();
        await waitFor(() => expect(brought.some((el) => el.contains(line))).toBe(true));
        // The buyer scrolled away and pressed again: brought back, though nothing new was drawn.
        brought.length = 0;
        await clickRelease();
        await waitFor(() => expect(brought.some((el) => el.contains(line))).toBe(true));
        // The way out opens downwards, under that same bar: opening it brings it onto the screen too.
        const wayOut = line.closest('[data-still-waiting]')!.querySelector('details')!;
        brought.length = 0;
        wayOut.open = true;
        fireEvent(wayOut, new Event('toggle'));
        expect(brought).toContain(wayOut);
      } finally {
        Reflect.deleteProperty(Element.prototype, 'scrollIntoView');
      }
    });

    it('keeps the line for as long as the other tab waits', async () => {
      heldAnswer();
      await askAndLeave();
      await freshPage();
      await clickRelease();
      await waitingElsewhere();
      await act(() => new Promise((seen) => setTimeout(seen, 2300)));
      expect(screen.getByText(/still waiting for your wallet/i)).toBeInTheDocument();
      expect(payButton()).toBeNull();
    });
  });

  describe('Pay beside another tab', () => {
    let locks: ReturnType<typeof browserLocks>;
    beforeEach(() => {
      locks = browserLocks();
    });
    afterEach(() => {
      vi.restoreAllMocks();
      locks.remove();
    });

    const waitingElsewhere = (view: { container: HTMLElement }) =>
      within(view.container).findByText(/the tab where you pressed pay is still waiting for your wallet/i);
    const payOf = (view: { container: HTMLElement }) =>
      within(view.container).findByRole('button', { name: /pay the exact amount/i });

    /** Writes another tab has made and this page cannot see yet, until `land`. */
    function laggingStorage() {
      const real = Storage.prototype.setItem;
      const unseen: Array<() => void> = [];
      const spy = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function (this: Storage, k: string, v: string) {
        unseen.push(() => real.call(this, k, v));
      });
      return {
        land() {
          spy.mockRestore();
          unseen.splice(0).forEach((write) => write());
        },
      };
    }

    it('asks the wallet once when two tabs press Pay before either can see the other', async () => {
      heldAnswer();
      const one = await freshPage();
      const two = await freshPage();
      const [payOne, payTwo] = [await payOf(one), await payOf(two)];
      const storage = laggingStorage();
      await act(async () => {
        fireEvent.click(payOne);
        fireEvent.click(payTwo);
      });
      expect(h.send).toHaveBeenCalledTimes(1);
      // The tab that was refused says why, and is not left looking as if its own wallet was asked.
      expect(await waitingElsewhere(two)).toBeInTheDocument();
      expect(within(two.container).queryByRole('button', { name: /confirm in your wallet/i })).toBeNull();
      storage.land();
      expect(localStorage.length).toBe(1);
    });

    it('asks once in a browser that keeps no notes, and says why the other tab cannot pay', async () => {
      heldAnswer();
      vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
        throw new Error('QuotaExceededError');
      });
      const one = await freshPage();
      const two = await freshPage();
      await act(async () => {
        fireEvent.click(await payOf(one));
      });
      await act(async () => {
        fireEvent.click(await payOf(two));
      });
      expect(h.send).toHaveBeenCalledTimes(1);
      expect(await waitingElsewhere(two)).toBeInTheDocument();
      // That tab closes: its lock goes, the line goes with it, and this tab is not stuck.
      locks.leave();
      await waitFor(() => expect(within(two.container).queryByText(/still waiting for your wallet/i)).toBeNull(), {
        timeout: 4000,
      });
      expect(await payOf(two)).toBeEnabled();
    });

    it('sends nothing when another tab marks its ask in the moment before this one holds the lock', async () => {
      const key = sentPaymentKey(invoice());
      const view = await freshPage();
      const pay = await payOf(view);
      locks.beforeCheck = () => localStorage.setItem(`${key}:asked`, 'another-tab');
      await act(async () => {
        fireEvent.click(pay);
      });
      expect(h.send).not.toHaveBeenCalled();
      expect(localStorage.getItem(`${key}:asked`)).toBe('another-tab');
      expect(await screen.findByText(/have not seen the answer/i)).toBeInTheDocument();
    });

    it('asks the wallet when no other tab holds the lock, and lets the lock go when the wallet answers', async () => {
      const answer = heldAnswer();
      await freshPage();
      await press();
      expect(h.send).toHaveBeenCalledTimes(1);
      expect((await navigator.locks.query()).held).toHaveLength(1);
      await act(async () => answer.resolve(HASH));
      expect((await navigator.locks.query()).held).toHaveLength(0);
    });

    it.each([
      ['rejects the request', () => Promise.reject(new DOMException('denied', 'SecurityError'))],
      ['throws on the request', () => { throw new TypeError('not allowed here'); }],
      [
        'runs the ask and then rejects',
        (name: string, _opts: unknown, ask: (lock: { name: string }) => unknown) => {
          void ask({ name });
          return Promise.reject(new DOMException('gone', 'AbortError'));
        },
      ],
    ])('asks the wallet once, as before, when the browser %s', async (_, request) => {
      Object.defineProperty(navigator, 'locks', {
        value: { request, query: () => Promise.resolve({ held: [], pending: [] }) },
        configurable: true,
      });
      await freshPage();
      await press();
      expect(h.send).toHaveBeenCalledTimes(1);
    });

    it('does not take a second press on this very page for another tab, while the browser is slow to grant the lock', async () => {
      const real = navigator.locks;
      const slow = {
        query: real.query,
        request: (name: string, opts: object, cb: (lock: { name: string } | null) => unknown) =>
          new Promise((resolve) => setTimeout(() => resolve(real.request(name, opts, cb as never)), 30)),
      };
      Object.defineProperty(navigator, 'locks', { value: slow, configurable: true });
      heldAnswer();
      const view = await freshPage();
      const pay = await payOf(view);
      await act(async () => {
        fireEvent.click(pay);
        fireEvent.click(pay);
        await new Promise((granted) => setTimeout(granted, 80));
      });
      expect(h.send).toHaveBeenCalledTimes(1);
      expect(within(view.container).queryByText(/still waiting for your wallet/i)).toBeNull();
    });
  });
});

describe('Tell the merchant names who paid', () => {
  const SENDER = '0x3333333333333333333333333333333333333333' as const;

  it.each([
    ['another account is connected', '0x4444444444444444444444444444444444444444'],
    ['no wallet is connected', undefined],
  ])('sends the account the payment came from when %s', async (_, account) => {
    h.answers.set(HASH, { ...paid(), from: SENDER });
    await payAndLeave();
    h.account = account;
    const store = vi.fn().mockResolvedValue(new Response(JSON.stringify({ verification: 'client-reported' }), { status: 201 }));
    draw(verified(), store as unknown as typeof fetch);
    const tell = await screen.findByRole('button', { name: /tell the merchant/i });
    await act(async () => {
      fireEvent.click(tell);
    });
    expect(store).toHaveBeenCalledTimes(1);
    expect(JSON.parse(store.mock.calls[0]![1].body)).toMatchObject({ txHash: HASH, payer: SENDER });
  });
});

describe('Pay comes back when no money moved, or the buyer says so', () => {
  it('offers Pay again after a revert, also after a reload', async () => {
    h.answers.set(HASH, 'reverted');
    await payAndLeave();
    draw();
    expect(await screen.findByRole('button', { name: /pay the exact amount/i })).toBeEnabled();
    expect(screen.getByText(/reverted on chain/i)).toBeInTheDocument();
  });

  it('offers Pay again after the buyer cancelled the transaction in the wallet', async () => {
    h.replaced.set(HASH, 'cancelled');
    h.answers.set(HASH, { status: 'success', logs: [], blockNumber: 21_000_000n, transactionHash: `0x${'cc'.repeat(32)}` });
    await payAndLeave();
    draw();
    expect(await screen.findByRole('button', { name: /pay the exact amount/i })).toBeEnabled();
  });

  it('remembers the hash that MINED after a speed-up', async () => {
    const SPED = `0x${'5e'.repeat(32)}`;
    h.replaced.set(HASH, 'repriced');
    h.answers.set(HASH, paid(SPED));
    h.answers.set(SPED, paid(SPED));
    await payAndLeave();
    draw();
    expect(await screen.findByText('Proof of payment')).toBeInTheDocument();
    cleanup();
    h.replaced.clear();
    h.answers.delete(HASH);
    draw();
    expect(await screen.findByText('Proof of payment')).toBeInTheDocument();
    await screen.findByText(/what you will sign/i);
    expect(payButton()).toBeNull();
  });

  it('holds Pay when the receipt cannot be read, until the buyer says they checked', async () => {
    h.answers.set(HASH, 'unreadable');
    await payAndLeave();
    draw();
    expect(await screen.findByText(/can.?t tell whether\s+the merchant was paid/i)).toBeInTheDocument();
    await screen.findByText(/what you will sign/i);
    expect(payButton()).toBeNull();
    await act(async () => {
      fireEvent.click(release()!);
    });
    expect(await screen.findByRole('button', { name: /pay the exact amount/i })).toBeEnabled();
  });

  it('holds Pay when the merchant got less than the invoice, until the buyer says so', async () => {
    h.answers.set(HASH, paid(HASH, 10n ** 18n - 1n));
    await payAndLeave();
    draw();
    expect(await screen.findByText(/Not paid\. This transaction did not send/)).toBeInTheDocument();
    await screen.findByText(/what you will sign/i);
    expect(payButton()).toBeNull();
    expect(release()).not.toBeNull();
  });
});

describe('an invoice that lapses while the page is open', () => {
  const clockNow = () => Math.floor(Date.now() / 1000);

  it('takes Pay away at the moment the invoice lapses', async () => {
    const now = clockNow();
    draw(verified({ createdAt: now - 60, expiresAt: now + 2 }));
    expect(await screen.findByRole('button', { name: /pay the exact amount/i })).toBeEnabled();
    await waitFor(() => expect(payButton()).toBeNull(), { timeout: 5000 });
    expect(screen.getByText(/this invoice has expired/i)).toBeInTheDocument();
  }, 10_000);

  it('does not ask the wallet when Pay is pressed after the invoice lapsed', async () => {
    const now = clockNow();
    draw(verified({ createdAt: now - 60, expiresAt: now + 600 }));
    const button = await screen.findByRole('button', { name: /pay the exact amount/i });
    // The page was asleep: the clock is past the invoice and no timer has run yet.
    const clock = vi.spyOn(Date, 'now').mockReturnValue((now + 601) * 1000);
    try {
      await act(async () => {
        fireEvent.click(button);
      });
      expect(h.send).not.toHaveBeenCalled();
      expect(await screen.findByText(/this invoice has expired/i)).toBeInTheDocument();
    } finally {
      clock.mockRestore();
    }
  });

  it('counts the time left down, not the figure the page opened with', async () => {
    const now = clockNow();
    draw(verified({ createdAt: now - 60, expiresAt: now + 100 }));
    await screen.findByRole('button', { name: /pay the exact amount/i });
    const row = () => screen.getByText(/invoice expires in/i).parentElement!.textContent;
    const first = row();
    await waitFor(() => expect(row()).not.toBe(first), { timeout: 4000 });
  }, 10_000);
});

// A receipt mined before the invoice's own date is refused as older than the invoice, so a
// payment sent while the merchant's clock is still ahead of the chain's cannot be proved.
describe('an invoice dated ahead of this device', () => {
  const clockNow = () => Math.floor(Date.now() / 1000);

  it('does not offer Pay while the invoice is dated ahead', async () => {
    const now = clockNow();
    draw(verified({ createdAt: now + 120, expiresAt: now + 900 }));
    expect(await screen.findByText(/dated ahead of this device/i)).toBeInTheDocument();
    expect(payButton()).toBeNull();
    expect(h.send).not.toHaveBeenCalled();
  });

  it('offers Pay by itself once the clocks agree', async () => {
    const now = clockNow();
    // Thirteen seconds old: still inside the wait that lets the chain's clock pass the invoice's.
    draw(verified({ createdAt: now - 13, expiresAt: now + 900 }));
    expect(await screen.findByText(/dated ahead of this device/i)).toBeInTheDocument();
    expect(payButton()).toBeNull();
    expect(await screen.findByRole('button', { name: /pay the exact amount/i }, { timeout: 6000 })).toBeEnabled();
    expect(screen.queryByText(/dated ahead of this device/i)).toBeNull();
  }, 12_000);
});

// The line under a payment is read by the buyer: the merchant's sentence ('the transfer to you',
// 'Do not release anything against this') says the wrong thing to the one who paid.
describe('the result is said to the buyer', () => {
  it('says Paid, and who was paid', async () => {
    h.answers.set(HASH, paid());
    draw();
    await press();
    expect(await screen.findByText('Paid. This transaction sent 1.000000000000000000 WETH to the merchant.')).toBeInTheDocument();
    expect(document.body.textContent).not.toMatch(/transfer to you/i);
  });

  it('says Not paid when the transaction reverted, without the merchant\'s warning', async () => {
    h.answers.set(HASH, 'reverted');
    draw();
    await press();
    expect(await screen.findByText('Not paid. This transaction did not send 1.000000000000000000 WETH to the merchant.')).toBeInTheDocument();
    const text = document.body.textContent ?? '';
    expect(text).not.toMatch(/transfer to you|do not release/i);
    expect(text, 'a revert has no block to date: nothing was left unread').not.toMatch(/block time not read/i);
  });

  it('does not offer a second payment when the money arrived in a block dated before the invoice', async () => {
    // The merchant's clock was ahead: the exact transfer is in the receipt, the block is older than the invoice.
    const link = verified({ createdAt: NOW + 100, expiresAt: NOW + 900 });
    if (link.status !== 'verified') throw new Error('fixture');
    recordSentPayment(sentPaymentKey(link.invoice), HASH);
    h.answers.set(HASH, paid());
    draw(link);
    expect(await screen.findByText(/sent 1\.0+ WETH to the merchant, in a block dated before this invoice/i)).toBeInTheDocument();
    expect(screen.getByText(/do not pay again/i)).toBeInTheDocument();
    expect(release(), 'the merchant has the money: paying again pays twice').toBeNull();
    expect(payButton()).toBeNull();
    expect(document.body.textContent).not.toMatch(/spent twice|transfer to you/i);
  });
});

// 'You hold the WETH' is said from a balance read. A payment that lands or reverts changes it.
describe('what the wallet holds is read again after a payment is answered', () => {
  it('reads the balance again when the payment reverts', async () => {
    h.answers.set(HASH, 'reverted');
    draw();
    await screen.findByRole('button', { name: /pay the exact amount/i });
    expect(h.refetch).not.toHaveBeenCalled();
    await press();
    await screen.findByText(/reverted on chain/i);
    expect(h.refetch).toHaveBeenCalled();
  });

  it('reads the balance again when the payment lands', async () => {
    h.answers.set(HASH, paid());
    draw();
    await press();
    await screen.findByText(/^Paid\. This transaction sent/);
    expect(h.refetch).toHaveBeenCalled();
  });
});
