/**
 * AUDIT C-05 — Wallet-integrated E2E test foundation.
 *
 * Pattern: inject a mock EIP-1193 provider as window.ethereum BEFORE the app loads.
 * Tests drive the mock from Playwright-land via `page.evaluate`, and the app sees
 * exactly the JSON-RPC shape a real wallet would emit. No Anvil, MetaMask, or other
 * external dependency is required for this baseline; you can replace the mock's
 * in-memory backing with an Anvil fork URL (see ANVIL_BACKEND section at the bottom)
 * once you want true on-chain simulation.
 *
 * What the mock currently handles (enough for the UI happy-path specs):
 *   eth_chainId          — returns configured chainId (default 1)
 *   eth_accounts         — returns [testAccount] after connect(), [] before
 *   eth_requestAccounts  — connects and returns [testAccount]
 *   personal_sign        — returns a canned signature (doesn't really sign)
 *   wallet_switchEthereumChain — updates chainId and emits chainChanged
 *   eth_call / eth_blockNumber / eth_getBalance — returns canned defaults; override
 *     per-test via `walletMock.setReadResponses({...})`
 *
 * What it does NOT handle:
 *   - Real signatures / transactions that the chain needs to accept. Any test that
 *     asserts on-chain state changes must be paired with an Anvil backend.
 *
 * Usage:
 *   import { test } from './fixtures/wallet';
 *   test('connects and shows address', async ({ page, walletMock }) => {
 *     await page.goto('/');
 *     await walletMock.connect();
 *     await page.getByRole('button', { name: /connect/i }).click();
 *     await expect(page.getByText(/hoodhokage|0x/i)).toBeVisible();
 *   });
 */

import { test as base, expect, type Locator, type Page } from '@playwright/test';
import { keccak256, toBytes } from 'viem';
import { HOLD_MS } from '../../src/lib/hold';
import {
  GONDI_LOAN_ADDRESS,
  LOAN_OFFER_TYPES,
  ZERO_ADDRESS,
  gondiDomain,
  offerToMessage,
  wholeCollectionValidators,
  type LoanOfferJson,
} from '../../src/lib/gondi/loanOffer.js';

const DEFAULT_ACCOUNT = '0x71be63f3384f5fb98995898a86b02fb2426c5788'; // Hardhat account #9
const DEFAULT_CHAIN_ID = 1; // Ethereum mainnet

// ANVIL_BACKEND. When ANVIL_RPC_URL is set, unhandled JSON-RPC is forwarded to a
// real anvil node instead of being answered with canned values — which is what
// turns the `test.skip(!onAnvil, …)` specs in stake/swap/liquidity/lending/
// claim-rewards into genuine end-to-end flows. Unset, behaviour is byte-identical
// to before: canned reads, no network.
const ANVIL_RPC_URL = process.env.ANVIL_RPC_URL;

/** Live TOWELI. Mirrors src/lib/constants.ts; the specs gate CTAs on this balance. */
const TOWELI = '0x420698CFdEDdEa6bc78D59bC17798113ad278F9D';
/** TOWELI staking v1 (TegridyStaking). Mirrors src/lib/constants.ts TEGRIDY_STAKING_ADDRESS. */
const TEGRIDY_STAKING = '0xcaDc93E96De58EA554c71ca609974625615E046D';

// ─── NFT-lending fixture constants ───────────────────────────────────────
// NFT lending runs on Gondi's v3.2 loan contract (src/lib/gondi/loanOffer.js
// GONDI_LOAN_ADDRESS), whose offers are signatures kept in the offer book, not
// on-chain deposits. Nakamigos is one of the three collections it allows.
const NAKAMIGOS = '0xd774557b647330C91Bf44cfEAB205095f7E6c367';
const WETH = '0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2';
// The lender signs with a KEY, because a Gondi offer is an EIP-712 signature. NOT an
// anvil or other well-known key: those carry EIP-7702 code on real mainnet, so on a fork
// Gondi checks their signature as a smart wallet's (EIP-1271) and refuses it.
const LENDER_KEY = keccak256(toBytes('tegridy e2e gondi lender'));
const OFFER_PRINCIPAL_WEI = 10n ** 17n; // 0.1 WETH
const OFFER_APR_BPS = 1000n;            // 10%
const OFFER_DURATION_S = 7n * 24n * 60n * 60n;

/** The signed offer seeded for each isolated account, for the spec to post to its book. */
const seededGondiOffers = new Map<string, { offer: LoanOfferJson; signature: `0x${string}`; tokenId: bigint }>();
export function seededGondiOffer(account: string) {
  return seededGondiOffers.get(account.toLowerCase());
}

// EVERY SEEDED LOAN GETS ITS OWN TOKEN, and that is not tidiness — it is the only thing
// stopping this fixture from wrecking a loan another test is mid-way through. All the
// specs share ONE anvil node, so if two of them collateralised the same Nakamigos the
// second `transferFrom` would be impersonating the lending market itself and would pull
// the NFT straight back out of a live loan. The pid term keeps the ranges apart when
// Playwright runs workers in parallel (each worker is its own process); the sequence
// keeps them apart within a worker. 19,000 keeps every id inside the 20k supply.
const COLLATERAL_ID_BASE = 1 + ((process.pid * 137) % 19_000);
let collateralIdSeq = 0;

/**
 * Mint a wallet address no other test on this fork is using.
 *
 * No key exists for it and none is needed: the bridge signs by
 * `anvil_impersonateAccount`, so an address the node has never heard of transacts
 * exactly like a funded EOA. The pid keeps parallel workers apart (each is its own
 * process), the sequence keeps tests within a worker apart, and the 0xe2e prefix makes
 * these obvious in a trace.
 */
let forkAccountSeq = 0;
function deriveForkAccount(): string {
  const tail = process.pid.toString(16).padStart(8, '0') + (forkAccountSeq++).toString(16).padStart(8, '0');
  return `0xe2e${'0'.repeat(40 - 3 - tail.length)}${tail}`;
}

type Rpc = (method: string, params: unknown[]) => Promise<unknown>;

/**
 * Assert a transaction receipt link appeared — one that could not have been on the page
 * before the action.
 *
 * ⚠ EVERY money-path spec used to do this instead:
 *     page.locator('a[href*="etherscan"], a[href*="explorer"]').first()
 * and that is a FALSE GREEN. Measured on /swap with no wallet and no transaction: one
 * such link is already present and visible — the static TOWELI token link
 * (`etherscan.io/token/0x420698…`, "Etherscan ↗"). Several surfaces carry similar
 * standing links.
 *
 * The consequence was worse than a weak assertion. In liquidity.spec.ts it let the spec
 * sail past a supply that never landed and fail four lines later on a missing remove
 * button — pointing the reader at the wrong step entirely. A receipt link points at
 * `/tx/0x<64 hex>`, and nothing static does.
 *
 * Lives here, not copy-pasted per spec, because the original was fixed in swap.spec.ts
 * alone and survived in five other places.
 *
 * ⚠ SECOND FALSE GREEN, closed by `notHash`. A multi-step spec (add → remove, borrow →
 * repay) asserts a receipt after EACH leg, and these surfaces render ONE receipt line
 * that they overwrite in place. So leg two's assertion is satisfied by leg ONE's link,
 * still sitting on the page — the second transaction need never have happened. Pass the
 * hash the previous leg returned and this waits for a link pointing somewhere else.
 *
 * ⚠ THIRD FALSE GREEN, and `notHash` cannot close it: an APPROVAL can leave a receipt too.
 * LiquidityTab rendered its "Confirmed! View on Explorer" line for ANY confirmed write (until
 * 2026-09-16), so the approval `advancePastApproval` sends just before a leg's press left a
 * fresh `/tx/0x…` link on the card, a hash equal to NEITHER leg. Pass `{ hash }` instead — the
 * transaction the click actually sent, from `expectMinedSuccessfully` — and only a link to
 * exactly that transaction satisfies this.
 *
 * Every read is bounded, and existence and freshness are re-asked together on every poll.
 * These surfaces hide the line while a write is pending and CLEAR it 4s after a success
 * (useAddLiquidity: `setTimeout(() => reset(), 4000)`), so a link one assertion saw is
 * routinely gone by the next. This used to end in an unbounded `getAttribute`, and when the
 * link vanished between the checks and that read, it waited out the whole TEST budget:
 * the 3.0m first attempt in CI run 34499281352, which printed "Test timeout of 180000ms
 * exceeded" and none of the messages this function exists to print.
 *
 * Returns the matched hash (lower-case), captured during the passing poll rather than
 * re-read after it — a second read races the same 4s clear.
 */
export async function expectTxReceipt(
  page: Page,
  what: string,
  prior?: string | { hash: string },
): Promise<string> {
  const notHash = typeof prior === 'string' ? prior.toLowerCase() : undefined;
  const wantHash = typeof prior === 'object' ? prior.hash.toLowerCase() : undefined;
  const links = page.locator('a[href*="/tx/0x"]');
  let matched = null as string | null;

  const observe = async (): Promise<string> => {
    // Non-blocking by construction: `count` and `isVisible` never wait, and `getAttribute`
    // gets 1s instead of its default, which is unbounded. A miss means "not there this poll".
    const hashes: string[] = [];
    const n = await links.count();
    for (let i = 0; i < n; i++) {
      const link = links.nth(i);
      if (!(await link.isVisible().catch(() => false))) continue;
      const href = await link.getAttribute('href', { timeout: 1_000 }).catch(() => null);
      // A receipt link points at /tx/0x<64 hex>; the static token links these pages carry
      // do not, and must never satisfy this.
      const hash = href ? /0x[0-9a-fA-F]{64}/.exec(href)?.[0]?.toLowerCase() : undefined;
      if (hash) hashes.push(hash);
    }
    const first = hashes[0];
    if (first === undefined) return 'NO VISIBLE RECEIPT LINK ON THE PAGE AT ALL';
    if (wantHash) {
      if (!hashes.includes(wantHash)) return `ONLY RECEIPTS FOR OTHER TRANSACTIONS (${hashes.join(', ')})`;
      matched = wantHash;
      return wantHash;
    }
    if (first === notHash) return `STILL THE PREVIOUS STEP'S RECEIPT (${first})`;
    matched = first;
    return first;
  };

  await expect
    .poll(observe, {
      timeout: 30_000,
      message:
        `${what}: no receipt link ${wantHash ? `to ${wantHash}` : 'for THIS step'} appeared within 30s. ` +
        `The value below is what was on the page at the deadline. "NO VISIBLE RECEIPT LINK…" means ` +
        `nothing rendered: the app never saw a transaction confirm. "ONLY RECEIPTS FOR OTHER…" or ` +
        `"STILL THE PREVIOUS STEP'S…" means a DIFFERENT transaction's link is up — an approval, or ` +
        `the last leg — and it must not stand in for this one.`,
    })
    .toMatch(/^0x[0-9a-f]{64}$/);

  if (!matched) throw new Error(`${what}: the receipt poll passed without capturing a hash.`);
  return matched;
}

/**
 * Every transaction a page has sent to the fork, oldest first. Recorded by the anvil
 * bridge, so it sees a send whether or not the app ever renders anything for it.
 */
const forkSends = new WeakMap<Page, Array<{ hash: string; selector: string }>>();

/** How many transactions this page has sent to the fork so far. Read it BEFORE the click. */
export function forkTxCount(page: Page): number {
  return forkSends.get(page)?.length ?? 0;
}

/** The hash of the `index`-th transaction this page sent to the fork, if it has been sent. */
export function forkTxHash(page: Page, index: number): string | undefined {
  return forkSends.get(page)?.[index]?.hash;
}

/**
 * Assert the first transaction the page sent after `since` MINED SUCCESSFULLY — read off
 * the node, not the DOM — and return its hash.
 *
 * `expectTxReceipt` pins the UI; this pins the chain, and only the chain can tell "it
 * reverted" from "it is slow" from "the app forgot to render it". A reverted transaction
 * renders NO receipt line, so a DOM-only leg reports a revert as something else: a missing
 * link, a stale one, or — when an approval's link satisfied the receipt check — a balance
 * that "never updated" thirty seconds later. The add → remove leg failed in CI in all three
 * of those shapes.
 *
 * Call this first, then `expectTxReceipt(page, what, { hash })` with what it returns.
 */
export async function expectMinedSuccessfully(page: Page, what: string, since: number): Promise<string> {
  let sent: { hash: string; selector: string } | undefined;
  await expect
    .poll(() => {
      sent = forkSends.get(page)?.[since];
      return sent !== undefined;
    }, {
      timeout: 30_000,
      message: `${what}: the app never sent a transaction to the fork — the click did not reach the wallet.`,
    })
    .toBe(true);
  const { hash, selector } = sent as { hash: string; selector: string };

  type MinedReceipt = { status: string; gasUsed: string };
  let receipt = null as MinedReceipt | null;
  await expect
    .poll(async () => {
      receipt = (await anvilRpc('eth_getTransactionReceipt', [hash])) as MinedReceipt | null;
      return receipt !== null;
    }, { timeout: 30_000, message: `${what}: ${hash} was sent but never mined on the fork.` })
    .toBe(true);
  const mined = receipt as MinedReceipt;
  if (mined.status === '0x1') return hash;

  const limit = BigInt(((await anvilRpc('eth_getTransactionByHash', [hash])) as { gas: string }).gas);
  const used = BigInt(mined.gasUsed);
  throw new Error(
    `${what}: the transaction REVERTED on-chain (${hash}, selector ${selector}). ` +
      `Gas limit ${limit}, gas used ${used}. ` +
      (limit - used <= limit / 100n
        ? `It burned essentially its whole limit: that is OUT OF GAS, not bad arguments — see ` +
          `bufferGas in this file for why an unpadded estimate goes short on this fork.`
        : `It did not exhaust its gas, so the contract rejected the arguments (slippage, ` +
          `deadline, allowance); debug_traceTransaction ${hash} names the require that tripped.`) +
      ` The app renders NO receipt for a reverted transaction, so a DOM assertion would have ` +
      `blamed the UI for this.`,
  );
}

/**
 * Walk a self-relabelling `approve → act` CTA to its ACT state, and prove it got there.
 *
 * ⚠ THIS IS THE BUG THAT KEPT THREE ANVIL LEGS RED, and it was never a missing fixture.
 * Every money surface here renders ONE button that renames itself: "Approve TOWELI" while
 * the allowance is short, the real verb ("Stake & Lock for 90 Days", "Add liquidity")
 * once it is not. A spec that clicks that button ONCE, on a cold fork, spends its click
 * on the APPROVAL — and an approval deliberately surfaces no `/tx/0x…` receipt
 * (FarmPage.tsx tags it precisely so no stake receipt is fabricated). The spec then waits
 * out its receipt budget for a transaction it never sent.
 *
 * Measured, not theorised: stake.spec.ts:57 failed at `expectTxReceipt` on attempt 0 and
 * PASSED on retry #1 in 3.6s, both locally and in CI run 32598383834 — because attempt 0
 * left the allowance on the fork, so retry #1 found the CTA already reading "Stake &
 * Lock" and actually staked. The green retry was the accident; the red first attempt was
 * the honest report.
 *
 * What this does NOT do: it does not accept the approve as the action. It requires the
 * CTA to arrive at `actVerb` and be enabled, so the caller's click is always the real
 * transaction. An approval that never confirms fails here, loudly, naming the label it
 * was stuck on.
 */
export async function advancePastApproval(cta: Locator, actVerb: RegExp, what: string): Promise<void> {
  await expect(cta, `${what}: no action CTA rendered on this card at all.`).toBeVisible({ timeout: 20_000 });

  // Bounded, not `while`: the deepest cascade on these surfaces is two approvals (both
  // sides of a pair). A CTA that never leaves the approve state must fail, not spin.
  for (let step = 0; step < 2; step++) {
    const label = ((await cta.textContent()) ?? '').trim();
    if (!/^approve/i.test(label)) break;
    await expect(cta, `${what}: "${label}" rendered but is disabled — the approval cannot be sent.`)
      .toBeEnabled({ timeout: 20_000 });
    await cta.click();
    // An approval surfaces no receipt link by design. What proves it landed on the fork
    // is the allowance refetch relabelling THIS button, so wait that out — through what the
    // pending state renders: "Granting permission…", or on /liquidity "Confirm in wallet…",
    // "Approving…" and "Approved. One moment…".
    await expect(
      cta,
      `${what}: "${label}" never cleared. The approval did not confirm on the fork, so the ` +
        `real action below could never be reached.`,
    ).not.toHaveText(/^(approv(e|ing)|granting permission|confirm in wallet)/i, { timeout: 30_000 });
  }

  await expect(
    cta,
    `${what}: the CTA never reached ${actVerb} — it is showing a state that is neither an ` +
      `approval nor the action, so the precondition this leg needs is genuinely absent.`,
  ).toHaveText(actVerb, { timeout: 20_000 });
  await expect(cta, `${what}: the CTA reached ${actVerb} but stayed disabled.`)
    .toBeEnabled({ timeout: 20_000 });
}

/**
 * The last press of a money button that is HELD (src/components/HoldButton.tsx): a real press on
 * its middle, kept down past the second by the clock, then let go. `click()` is a tap there, and
 * a tap sends nothing.
 */
export async function holdCta(cta: Locator, what: string): Promise<void> {
  await expect(cta, `${what}: the button to hold is off.`).toBeEnabled({ timeout: 20_000 });
  await cta.evaluate((el) => el.scrollIntoView({ block: 'center', behavior: 'instant' }));
  const box = await cta.boundingBox();
  if (!box) throw new Error(`${what}: the button has no box to hold`);
  const { mouse } = cta.page();
  await mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await mouse.down();
  await cta.page().waitForTimeout(HOLD_MS + 200);
  await mouse.up();
}

/**
 * Give `holder` an ERC-20 balance on the fork by writing the balance slot directly.
 *
 * THE SLOT IS DISCOVERED, NOT HARDCODED, and that is the whole point. `balanceOf` is
 * `_balances[holder]` at `keccak256(abi.encode(holder, N))` for some mapping slot N —
 * and N depends on the contract's storage layout. The live TOWELI is NOT this repo's
 * Toweli.sol: it is a generator template ("Towelie", ERC20 + ERC20Burnable +
 * Ownable2Step + Initializable), so N is not the 0 you would get from a textbook
 * OpenZeppelin ERC20, and nothing in this repo pins its layout.
 *
 * A hardcoded slot would not throw. It would write to an unrelated slot, leave
 * balanceOf at 0, and hand the spec back the exact "CTA never enabled" timeout this
 * function exists to remove — a fixture that looks like it ran and did nothing. So we
 * probe: write a sentinel, read balanceOf back through the contract's OWN getter, and
 * keep the slot only if the getter agrees. Self-verifying by construction.
 *
 * Every probe is undone before moving on, so a wrong guess leaves no residue.
 */
async function seedErc20Balance(rpc: Rpc, token: string, holder: string, amount: bigint): Promise<void> {
  const { keccak256, encodeAbiParameters, parseAbiParameters, toHex, pad } = await import('viem');
  const balanceOfCall = `0x70a08231${pad(holder as `0x${string}`, { size: 32 }).slice(2)}`;

  const readBalance = async (): Promise<bigint> => {
    const hex = (await rpc('eth_call', [{ to: token, data: balanceOfCall }, 'latest'])) as string;
    return hex && hex !== '0x' ? BigInt(hex) : 0n;
  };

  const before = await readBalance();
  if (before >= amount) return; // already rich enough — nothing to do

  const sentinel = pad(toHex(amount), { size: 32 });
  for (let slot = 0; slot < 64; slot++) {
    const key = keccak256(
      encodeAbiParameters(parseAbiParameters('address, uint256'), [holder as `0x${string}`, BigInt(slot)]),
    );
    const prior = (await rpc('eth_getStorageAt', [token, key, 'latest'])) as string;
    await rpc('anvil_setStorageAt', [token, key, sentinel]);
    if ((await readBalance()) === amount) return; // the getter agrees — this is the slot
    await rpc('anvil_setStorageAt', [token, key, prior]); // wrong guess, leave no trace
  }

  // FAIL LOUD. Silently continuing hands the spec a timeout whose message blames the
  // product ("CTA never enabled") for a fixture that could not find the slot.
  throw new Error(
    `seedErc20Balance: could not locate the balance slot for ${token} in slots 0-63. ` +
      `The token's storage layout changed, or it proxies balanceOf. Do NOT hardcode a slot ` +
      `to work around this — find out why the probe failed.`,
  );
}

/**
 * Talk to the anvil fork directly from Node (cheatcodes included).
 *
 * Used by specs whose precondition is TIME rather than balance — reward accrual is the
 * only one today. Advancing the clock makes the contract's OWN accrual math produce the
 * rewards, which is the difference between testing the claim path and testing a number
 * we wrote into storage ourselves. Throws if ANVIL_RPC_URL is unset, so a mock-mode run
 * can never silently skip the step and leave the assertion below asserting nothing.
 */
export async function anvilRpc(method: string, params: unknown[] = []): Promise<unknown> {
  if (!ANVIL_RPC_URL) {
    throw new Error(`anvilRpc(${method}) called with ANVIL_RPC_URL unset — this is an Anvil-only path.`);
  }
  const res = await fetch(ANVIL_RPC_URL, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: Date.now(), method, params }),
  });
  if (!res.ok) throw new Error(`anvil ${method}: HTTP ${res.status}`);
  const body = (await res.json()) as { result?: unknown; error?: { message?: string } };
  if (body.error) throw new Error(`anvil ${method}: ${body.error.message ?? JSON.stringify(body.error)}`);
  return body.result;
}

/**
 * The tightest deadline any later router call on this node is signed with: a swap's
 * default five minutes, stamped from the BROWSER's clock (useSwap.ts:152, :534). An add
 * gets thirty (useAddLiquidity.ts:258), so the swap is the budget, not the add.
 */
const SWAP_DEADLINE_S = 300;
/** Clock skew the fork may carry and still leave every later swap a minute to land. */
const MAX_FORK_SKEW_S = SWAP_DEADLINE_S - 60;

/**
 * Move the fork's clock forward and mine, so time-based accrual actually advances.
 *
 * ⚠ THE SKEW IS PERMANENT AND IT ADDS UP. anvil has no way back (evm_revert wedges this
 * node, see FORK ISOLATION below), and every later spec inherits the skew. Once the
 * chain runs more than SWAP_DEADLINE_S ahead of the runner, every swap reverts
 * `UniswapV2Router: EXPIRED` at its first line (~25,000 gas). Measured twice:
 *   - a seven-day jump in claim-rewards.spec took out the liquidity and swap legs
 *     downstream while passing itself;
 *   - 2026-10-27, a 120 s jump that was safe once ran three times, because Playwright
 *     RETRIED the failing claim leg: 360 s, and both swap legs went red on every PR
 *     while the code under test was fine.
 * So this refuses any jump that would take the total past MAX_FORK_SKEW_S, and the
 * leg that asked for it fails with the reason instead of a swap three files later.
 * Prefer staking more over waiting longer.
 */
export async function advanceForkTime(seconds: number): Promise<void> {
  // Mine first: the newest block can be minutes old, and its stamp would understate
  // how far ahead the fork's clock runs NOW.
  await anvilRpc('evm_mine', []);
  const head = (await anvilRpc('eth_getBlockByNumber', ['latest', false])) as { timestamp: string };
  const skew = Number(BigInt(head.timestamp)) - Math.floor(Date.now() / 1000);
  if (skew + seconds > MAX_FORK_SKEW_S) {
    throw new Error(
      `advanceForkTime(${seconds}) refused: the fork clock already runs ${skew}s ahead of this runner, and ` +
        `${skew + seconds}s would make every later swap revert EXPIRED (deadline = browser clock + ` +
        `${SWAP_DEADLINE_S}s). If this is a retry, the first attempt's error is the real one.`,
    );
  }
  await anvilRpc('evm_increaseTime', [seconds]);
  await anvilRpc('evm_mine', []);
}

/**
 * Open a TOWELI staking v1 position for `account` straight on the fork: approve, then
 * stake, each sent by the node under `anvil_impersonateAccount`, each receipt checked.
 *
 * WHY NOT THROUGH THE SITE: v1 is closing (owner, 2026-10-30) and the site takes no new
 * stakes into it, so the specs that claim from or exit a v1 position open it here. Both
 * calls are ones any holder can make; nothing is written into storage.
 */
export async function openToweliStakeOnFork(account: string, amountWei: bigint, lockSeconds: number): Promise<void> {
  const { encodeFunctionData, parseAbi } = await import('viem');
  const abi = parseAbi([
    'function approve(address,uint256) returns (bool)',
    'function stake(uint256,uint256)',
  ]);
  const send = async (to: string, data: string, what: string): Promise<void> => {
    const hash = (await anvilRpc('eth_sendTransaction', [{ from: account, to, data }])) as string;
    for (let i = 0; i < 40; i++) {
      const receipt = (await anvilRpc('eth_getTransactionReceipt', [hash])) as { status?: string } | null;
      if (receipt) {
        if (receipt.status !== '0x1') throw new Error(`openToweliStakeOnFork: ${what} REVERTED on the fork (${hash}).`);
        return;
      }
      await new Promise((r) => setTimeout(r, 100));
    }
    throw new Error(`openToweliStakeOnFork: ${what} never produced a receipt (${hash}).`);
  };
  await anvilRpc('anvil_impersonateAccount', [account]);
  try {
    await send(TOWELI, encodeFunctionData({ abi, functionName: 'approve', args: [TEGRIDY_STAKING as `0x${string}`, amountWei] }), 'approve');
    await send(TEGRIDY_STAKING, encodeFunctionData({ abi, functionName: 'stake', args: [amountWei, BigInt(lockSeconds)] }), 'stake');
  } finally {
    await anvilRpc('anvil_stopImpersonatingAccount', [account]);
  }
}

/**
 * Plant what the NFT-lending borrow leg needs and mainnet does not have: a Nakamigos in
 * the borrower's hands, and a lender with WETH approved to Gondi's loan contract who has
 * signed a whole-collection offer for Nakamigos.
 *
 * NOTHING PRIVILEGED HAPPENS HERE. The only cheatcodes are `anvil_impersonateAccount`
 * (to move one Nakamigos out of its holder's wallet, and to send the lender's own wrap
 * and approve) and `anvil_setBalance` for gas. The offer is signed with the lender's key,
 * as a real lender's wallet signs it, and Gondi's contract checks that signature itself
 * when the borrower takes the offer. Nothing is written to the loan contract.
 *
 * Self-verifying: the NFT transfer and the lender's WETH and allowance are read back, and
 * a miss throws with the reason, because a silent no-op hands the spec a "no offer"
 * timeout that blames the product for a fixture that did nothing.
 */
async function seedGondiOffer(rpc: Rpc, borrower: string): Promise<void> {
  const { encodeFunctionData, parseAbi, decodeAbiParameters, parseAbiParameters } = await import('viem');
  const { privateKeyToAccount } = await import('viem/accounts');
  const tokenId = BigInt(COLLATERAL_ID_BASE + collateralIdSeq++);
  const lender = privateKeyToAccount(LENDER_KEY);

  const erc721 = parseAbi([
    'function ownerOf(uint256) view returns (address)',
    'function transferFrom(address,address,uint256)',
  ]);
  const weth = parseAbi([
    'function deposit() payable',
    'function approve(address,uint256) returns (bool)',
    'function balanceOf(address) view returns (uint256)',
    'function allowance(address,address) view returns (uint256)',
  ]);

  const call = async (to: string, data: string): Promise<`0x${string}`> =>
    (await rpc('eth_call', [{ to, data }, 'latest'])) as `0x${string}`;
  const readUint = async (to: string, data: string): Promise<bigint> => BigInt(await call(to, data));

  const sendFrom = async (from: string, to: string, data: string, value?: bigint): Promise<void> => {
    await rpc('anvil_impersonateAccount', [from]);
    const hash = (await rpc('eth_sendTransaction', [
      { from, to, data, ...(value !== undefined ? { value: `0x${value.toString(16)}` } : {}) },
    ])) as string;
    // Anvil automines, but never assume it: a transaction that reverted still has a
    // receipt, and a fixture that ignores `status` is a fixture that silently no-ops.
    for (let i = 0; i < 40; i++) {
      const receipt = (await rpc('eth_getTransactionReceipt', [hash])) as { status?: string } | null;
      if (receipt) {
        if (receipt.status !== '0x1') {
          throw new Error(`seedGondiOffer: tx to ${to} REVERTED on the fork (${hash}).`);
        }
        await rpc('anvil_stopImpersonatingAccount', [from]);
        return;
      }
      await new Promise((r) => setTimeout(r, 250));
    }
    throw new Error(`seedGondiOffer: tx to ${to} never produced a receipt (${hash}).`);
  };

  const ownerOfToken = async (): Promise<string> => {
    const raw = await call(NAKAMIGOS, encodeFunctionData({ abi: erc721, functionName: 'ownerOf', args: [tokenId] }));
    return (decodeAbiParameters(parseAbiParameters('address'), raw)[0] as string).toLowerCase();
  };

  // 1. Put the collateral in the test account's hands. NEVER PULL COLLATERAL OUT OF A
  // LIVE LOAN: stop with the reason instead; the id scheme above should prevent it.
  const holder = await ownerOfToken();
  if (holder === GONDI_LOAN_ADDRESS.toLowerCase()) {
    throw new Error(
      `seedGondiOffer: Nakamigos #${tokenId} is locked in the loan contract as live collateral. ` +
        `Two seeds collided on one token; do NOT reclaim it — widen COLLATERAL_ID_BASE instead.`,
    );
  }
  if (holder !== borrower.toLowerCase()) {
    await rpc('anvil_setBalance', [holder, '0x8ac7230489e80000']); // 10 ETH for gas
    await sendFrom(
      holder,
      NAKAMIGOS,
      encodeFunctionData({
        abi: erc721,
        functionName: 'transferFrom',
        args: [holder as `0x${string}`, borrower as `0x${string}`, tokenId],
      }),
    );
  }

  // 2. The lender holds WETH and has approved the loan contract: the offer moves no
  // money until a borrower takes it, and then the contract pulls it from this wallet.
  const code = (await rpc('eth_getCode', [lender.address, 'latest'])) as string;
  if (code !== '0x') {
    throw new Error(`seedGondiOffer: the lender key's address has code on this fork (${code.slice(0, 12)}...).`);
  }
  await rpc('anvil_setBalance', [lender.address, '0x21e19e0c9bab2400000']); // 10,000 ETH
  await sendFrom(lender.address, WETH, encodeFunctionData({ abi: weth, functionName: 'deposit' }), 10n ** 18n);
  await sendFrom(
    lender.address,
    WETH,
    encodeFunctionData({ abi: weth, functionName: 'approve', args: [GONDI_LOAN_ADDRESS, 2n ** 255n] }),
  );

  // 3. Sign the offer. Its expiry is read off the FORK's clock, not the runner's.
  const block = (await rpc('eth_getBlockByNumber', ['latest', false])) as { timestamp: string };
  const chainId = Number(await rpc('eth_chainId', []));
  const offer: LoanOfferJson = {
    offerId: (BigInt(Date.now()) * 1000n + tokenId).toString(),
    lender: lender.address,
    fee: '0',
    capacity: '0',
    nftCollateralAddress: NAKAMIGOS,
    nftCollateralTokenId: '0',
    principalAddress: WETH,
    principalAmount: OFFER_PRINCIPAL_WEI.toString(),
    aprBps: OFFER_APR_BPS.toString(),
    expirationTime: (BigInt(block.timestamp) + 86_400n).toString(),
    duration: OFFER_DURATION_S.toString(),
    maxSeniorRepayment: '0',
    validators: wholeCollectionValidators(),
    lenderRefinanceDisabled: false,
    borrower: ZERO_ADDRESS,
  };
  const signature = await lender.signTypedData({
    domain: gondiDomain(GONDI_LOAN_ADDRESS, chainId),
    types: LOAN_OFFER_TYPES as unknown as Record<string, { name: string; type: string }[]>,
    primaryType: 'LoanOffer',
    message: offerToMessage(offer) as unknown as Record<string, unknown>,
  });
  seededGondiOffers.set(borrower.toLowerCase(), { offer, signature, tokenId });

  // 4. Read the halves back through the contracts' own getters.
  const finalHolder = await ownerOfToken();
  if (finalHolder !== borrower.toLowerCase()) {
    throw new Error(`seedGondiOffer: the collateral transfer did not take — Nakamigos #${tokenId} is still held by ${finalHolder}.`);
  }
  const balance = await readUint(WETH, encodeFunctionData({ abi: weth, functionName: 'balanceOf', args: [lender.address] }));
  const allowance = await readUint(
    WETH,
    encodeFunctionData({ abi: weth, functionName: 'allowance', args: [lender.address, GONDI_LOAN_ADDRESS] }),
  );
  if (balance < OFFER_PRINCIPAL_WEI || allowance < OFFER_PRINCIPAL_WEI) {
    throw new Error(`seedGondiOffer: the lender's WETH did not take (balance ${balance}, allowance ${allowance}).`);
  }
}

export interface WalletMock {
  /**
   * Mark the mock as connected; eth_accounts now returns [account].
   *
   * Safe to call BEFORE the first `page.goto`, and that is the form you want
   * for anything that asserts a CONNECTED surface — see the note on
   * `__walletMockConnected` in installWalletMock.
   */
  connect: (account?: string) => Promise<void>;
  /** Mark the mock as disconnected. */
  disconnect: () => Promise<void>;
  /** Switch chain and emit chainChanged. */
  switchChain: (chainId: number) => Promise<void>;
  /** Override eth_call / eth_getBalance responses by method + optional data prefix. */
  setReadResponses: (map: Record<string, string>) => Promise<void>;
  /** Capture all JSON-RPC calls the app has made since mock install. */
  getCalls: () => Promise<Array<{ method: string; params: unknown }>>;
  /**
   * Fund a wallet no other test uses, and return it. Anvil-only.
   *
   * ANY state-changing leg must call this and connect with the address it returns.
   * The shared fork keeps every position, allowance, LP balance and loan a spec
   * creates, so two legs sharing DEFAULT_ACCOUNT contaminate each other — see the
   * block above `export const test` for the measurement and for why evm_revert is
   * not the answer.
   *
   * Pass `nftCollateral` to also place a Nakamigos in the account and have a lender sign
   * a whole-collection Gondi offer for it (`seededGondiOffer(account)` returns it, for the
   * spec to post to its offer book), which is the borrow leg's precondition.
   */
  useIsolatedForkAccount: (opts?: { nftCollateral?: boolean }) => Promise<string>;
}

type Fixtures = { walletMock: WalletMock };

// ─── FORK ISOLATION — CLOSED 2026-08-22, but NOT with evm_snapshot ───────────────
//
// The problem is real and was measured here, batching the five money specs at
// --workers=1: swap's anvil leg and BOTH of stake.spec's connected tests went red
// purely because an earlier spec had already opened a staking position on the shared
// chain. /farm then renders "Your Position" instead of the amount input, so `fill()`
// had nothing to type into. Alone, every one of them passed.
//
// ⚠ DO NOT REACH FOR evm_snapshot/evm_revert. It was tried in 2026-08-12, reverted,
// and tried again here — and the second attempt found the real reason it must not be
// used: on anvil 1.5.1 against a mainnet fork that has been transacted on, `evm_revert`
// WEDGES THE NODE. Measured twice, both times with the node's own log ending on the
// `evm_revert` line: once it stopped listening outright (every later spec then failed
// with ECONNREFUSED at 127.0.0.1:8545) and once it hung until the teardown blew the
// test timeout. Taking the snapshot after seeding, and unloading the page before
// reverting so no traffic was in flight, changed nothing.
//
// So isolation is by ADDRESS instead, which needs no cheatcode at all beyond the
// impersonation the bridge already does: `useIsolatedForkAccount()` hands each
// state-changing leg its own freshly funded account. Two tests cannot collide over a
// position, an allowance, an LP balance or a loan if they never share a wallet. It also
// stays correct under parallel workers, which a shared snapshot stack never could.
//
// DEFAULT_ACCOUNT is left alone by every leg that spends, which is what keeps the
// mock-mode render specs (and heat-gate.spec.ts, which pins that address in its own
// fixture payload) seeing the cold, unspent wallet they were written against.
export const test = base.extend<Fixtures>({
  walletMock: async ({ page }, provide, testInfo) => {
    // Pre-seed the storage flags every spec is written against. The arrival
    // splash and the auto-opening welcome and picker are GONE (answer ten,
    // ruling 1): nothing opens over the page unasked, so the old `tf_loaded`
    // seed that suppressed the splash is gone with it. The flags that remain
    // decide VOICE and copy, not overlays:
    //   - 'tegridy-onboarding-seen' keeps the welcome's first-visit wording out;
    //   - 'tegridy-bungalow' = 'toweli' pins the skin these specs assume.
    await page.addInitScript(() => {
      try {
        localStorage.setItem('tegridy-onboarding-seen', '1');
        localStorage.setItem('tegridy-bungalow', 'toweli');
        // Consent is answered up front. It used to be load-bearing: the ask was
        // a full-width fixed banner that, with the fixed header, sandwiched the
        // page on short viewports so Playwright could not land a click on the
        // launch door's audit toggle. Since wave seven row S it is a footer row
        // in the page's flow and covers nothing. The seed stays so every spec
        // meets the same footer and a synthetic visitor is never opted into
        // telemetry. getConsent() reads 'pending' for anything but exactly
        // 'granted' or 'denied' (src/lib/consent.ts), hence 'denied'.
        localStorage.setItem('tegridy_telemetry_consent', 'denied');
      } catch { /* ignore */ }
    });
    await installWalletMock(page);
    const mock: WalletMock = {
      connect: async (account = DEFAULT_ACCOUNT) => {
        // TWO writes, and both are load-bearing.
        //
        // 1. An init script, so the account survives navigation AND is already
        //    there when wagmi's reconnect() runs on mount. That is the only
        //    window in which the app can end up genuinely connected: reconnect
        //    calls injected.isAuthorized(), which is just `eth_accounts` being
        //    non-empty. Before this existed, every "connected" spec ran against
        //    a wallet the app had never authorized — the surfaces they asserted
        //    on were the DISCONNECTED ones, and the assertions were vacuous.
        // 2. A live evaluate for the already-loaded case, best-effort because
        //    connect() is legitimately called before the first navigation.
        await page.addInitScript(
          ([addr]) => {
            (window as unknown as { __walletMockConnected?: string }).__walletMockConnected = addr;
          },
          [account]
        );
        await page
          .evaluate(
            ([addr]) => (window as unknown as { __walletMock?: { connect: (a: string) => void } }).__walletMock?.connect(addr!),
            [account]
          )
          .catch(() => { /* no document yet — the init script covers the next load */ });
      },
      disconnect: async () => {
        await page.addInitScript(() => {
          (window as unknown as { __walletMockConnected?: string }).__walletMockConnected = undefined;
        });
        await page
          .evaluate(() =>
            (window as unknown as { __walletMock?: { disconnect: () => void } }).__walletMock?.disconnect()
          )
          .catch(() => { /* nothing loaded */ });
      },
      switchChain: async (chainId) => {
        await page.evaluate(
          ([id]) => (window as unknown as { __walletMock: { switchChain: (n: number) => void } }).__walletMock.switchChain(id!),
          [chainId]
        );
      },
      setReadResponses: async (map) => {
        await page.evaluate(
          ([m]) => (window as unknown as { __walletMock: { setReadResponses: (x: Record<string, string>) => void } }).__walletMock.setReadResponses(m!),
          [map]
        );
      },
      getCalls: async () =>
        page.evaluate(() =>
          (window as unknown as { __walletMock: { getCalls: () => Array<{ method: string; params: unknown }> } }).__walletMock.getCalls()
        ),
      useIsolatedForkAccount: async (opts) => {
        if (!ANVIL_RPC_URL) {
          throw new Error(
            `useIsolatedForkAccount() called from "${testInfo.title}" with ANVIL_RPC_URL unset. ` +
              `It is an Anvil-only path — gate the leg on test.skip(!onAnvil, …) first.`,
          );
        }
        const account = deriveForkAccount();
        const rpc: Rpc = (method, params) => anvilRpc(method, params);
        await rpc('anvil_setBalance', [account, '0x21e19e0c9bab2400000']); // 10,000 ETH
        await seedErc20Balance(rpc, TOWELI, account, 1_000_000n * 10n ** 18n);
        if (opts?.nftCollateral) await seedGondiOffer(rpc, account);
        return account;
      },
    };
    await provide(mock);
  },
});

export { expect };

/**
 * FAULT INJECTION: make the app's receipt read fail while the transaction still lands.
 *
 * WHY THIS EXISTS. `useWaitForTransactionReceipt().isError` means "we could not READ
 * the receipt" — the node was down, rate-limited, or had simply not indexed the tx
 * yet. Every hook that surfaced it called it "Transaction failed", which is the
 * house's "unreadable must not read as fine" rule inverted, and the inverted form is
 * the more expensive one: "failed" invites a resend, and a resent add or swap pays
 * twice. Nothing in the suite could reach that branch, because on a healthy fork the
 * receipt always comes back.
 *
 * HOW. Every read the app makes goes out over the RPC hosts in `APP_RPC_HOSTS`,
 * already routed to anvil by `routeAppReadsToAnvil`. This registers a LATER handler
 * on the same patterns that answers `eth_getTransactionReceipt` with a valid
 * JSON-RPC `{result: null}` — the exact shape a node that has not indexed the tx
 * returns, NOT an error — and `route.fallback()`s everything else through to the
 * bridge. viem retries the null, exhausts its budget (~20s) and lands in its error
 * state, which is the branch under test.
 *
 * WHAT STAYS REAL, and this is the whole point of injecting HERE rather than mocking
 * the hook: the transaction itself is submitted through `window.ethereum` →
 * `__tegridyAnvilRpc`, a Node-side fetch that never touches `page.route`. So it is
 * mined, for real, on the fork, while the app is told nothing. `receiptsAskedFor()`
 * hands back the hashes the app asked about so a test can read the REAL receipt off
 * anvil and prove the transaction the user was told about actually succeeded.
 *
 * Call it after any setup legs (approvals) have confirmed — it blinds every receipt
 * read from the moment it is installed, including theirs.
 */
export async function blindReceiptReads(page: Page): Promise<{ receiptsAskedFor: () => string[] }> {
  const asked: string[] = [];
  for (const pattern of APP_RPC_HOSTS) {
    await page.route(pattern, async (route) => {
      const body = route.request().postData() ?? '';
      let parsed: unknown;
      try { parsed = JSON.parse(body); } catch { await route.fallback(); return; }
      const calls = Array.isArray(parsed) ? parsed : [parsed];
      const isReceiptRead = calls.some(
        (c) => (c as { method?: string })?.method === 'eth_getTransactionReceipt',
      );
      if (!isReceiptRead) { await route.fallback(); return; }
      for (const c of calls) {
        const h = (c as { params?: unknown[] })?.params?.[0];
        if (typeof h === 'string' && !asked.includes(h)) asked.push(h);
      }
      // A VALID RESPONSE, not an abort. An aborted request makes viem's `fallback`
      // transport rotate to the other host and can surface as a transport error —
      // a different failure mode. `{result: null}` is what an honest, merely
      // un-indexed node says, and it is the one the app mishandles.
      const answer = (c: unknown) => ({
        jsonrpc: '2.0',
        id: (c as { id?: unknown })?.id ?? null,
        result: null,
      });
      await route.fulfill({
        status: 200,
        headers: {
          'access-control-allow-origin': '*',
          'access-control-allow-headers': '*',
          'access-control-allow-methods': 'POST,OPTIONS',
          'content-type': 'application/json',
        },
        body: JSON.stringify(Array.isArray(parsed) ? calls.map(answer) : answer(parsed)),
      });
    });
  }
  return { receiptsAskedFor: () => [...asked] };
}

/**
 * Record every toast this page renders from now on, whether or not it is still on
 * screen when you look.
 *
 * ⚠ THIS IS NOT OPTIONAL INSTRUMENTATION — a plain locator assertion CANNOT SEE the
 * bug. Sonner's default duration is 4s and the effects under test call `reset()` on
 * the same 4s timer, so "Transaction failed" appears about two seconds after the
 * click and is gone long before an end-of-window `expect(...).toHaveCount(0)` runs.
 * Measured: the first pre-fix run of this suite reported "no toast of any kind
 * matched" and listed only a stale approval toast — the defect had come and gone
 * inside the wait. A MutationObserver keeps the transcript; a locator only ever
 * samples the present.
 */
export async function recordToasts(page: Page): Promise<{ seen: () => string[] }> {
  const seen: string[] = [];
  await page.exposeFunction('__tegridyToastSeen', (text: string) => {
    const t = text.trim();
    if (t && !seen.includes(t)) seen.push(t);
  });
  await page.evaluate(() => {
    const w = window as unknown as { __tegridyToastSeen: (t: string) => void };
    // Sonner mounts the <li> first and fills it a tick later, so sample EVERY toast
    // currently in the DOM on every mutation rather than reading added nodes once.
    const sample = () => {
      for (const el of Array.from(document.querySelectorAll('[data-sonner-toast]'))) {
        w.__tegridyToastSeen(el.textContent ?? '');
      }
    };
    sample();
    new MutationObserver(sample).observe(document.body, {
      childList: true, subtree: true, characterData: true,
    });
  });
  return { seen: () => [...seen] };
}

const UNCONFIRMED = /(couldn.?t|could not|cannot|unable to) confirm/i;

/** Poll a toast transcript until `match` appears, then keep listening for trailers. */
async function awaitToast(
  page: Page,
  recorder: { seen: () => string[] },
  match: (t: string) => boolean,
): Promise<{ seen: string[]; transcript: string }> {
  const deadline = Date.now() + 90_000;
  while (Date.now() < deadline && !recorder.seen().some(match)) {
    await page.waitForTimeout(200);
  }
  // Keep listening a little longer: a hook that raises the right toast AND a wrong one
  // still has the bug, and the second may trail the first.
  await page.waitForTimeout(3_000);
  const seen = recorder.seen();
  return { seen, transcript: seen.length ? seen.join('  ||  ') : '(no toast was rendered at all)' };
}

/**
 * The toast a hook must raise when the receipt read failed: honest about not knowing,
 * carrying the hash and somewhere to check it, and explicit that a resend costs twice.
 *
 * Asserted as behaviour, not as a fixed string: it must NOT be the settled-failure
 * claim, it must NOT claim the transaction may have succeeded (a real revert whose
 * receipt read also failed lands in this branch too), it MUST say the outcome is
 * unknown, and it MUST offer the explorer. `recorder` must be installed BEFORE the
 * action.
 */
export async function expectUnconfirmedToast(
  page: Page,
  recorder: { seen: () => string[] },
  what: string,
): Promise<void> {
  const { seen, transcript } = await awaitToast(page, recorder, (t) => UNCONFIRMED.test(t));

  const honest = seen.filter((t) => UNCONFIRMED.test(t));
  expect(
    honest.length,
    `${what}: nothing ever said the transaction could not be CONFIRMED. An unreadable ` +
      `receipt is a terminal state; silence about it is its own defect. Toasts seen: ${transcript}`,
  ).toBeGreaterThan(0);

  const text = honest[0];
  expect(
    text,
    `${what}: the toast does not say the outcome is unknown, so it still reads as a ` +
      `verdict. Text was: ${text}`,
  ).toMatch(/can.?t tell whether it went through/i);
  expect(
    text,
    `${what}: the toast guesses the transaction SUCCEEDED. A real revert whose receipt read ` +
      `also failed lands in this branch too, and that guess is false for it. Text was: ${text}`,
  ).not.toMatch(/succeeded/i);
  expect(
    text,
    `${what}: the toast does not warn what a resend costs — that warning is the entire ` +
      `reason this branch is not allowed to say "failed". Text was: ${text}`,
  ).toMatch(/before you send it again/i);
  expect(
    text,
    `${what}: the toast does not carry the transaction hash, so the user cannot tell ` +
      `WHICH transaction to go and check. Text was: ${text}`,
  ).toMatch(/0x[0-9a-fA-F]{6,}/);
  expect(
    text,
    `${what}: no explorer link. "We could not read it" is only actionable if the user is ` +
      `handed the place where they CAN read it. Text was: ${text}`,
  ).toMatch(/explorer/i);

  // THE INVERTED CLAIM MUST NEVER HAVE BEEN MADE. This is the assertion that fails on
  // pre-fix code, where the branch fired a bare `toast.error('Transaction failed')`.
  expect(
    seen.filter((t) => /^Transaction failed/i.test(t) || /reverted/i.test(t)),
    `${what}: the app called a transaction that was mined SUCCESSFULLY a failure. That ` +
      `is an instruction to resend, and a resend pays twice. Toasts seen: ${transcript}`,
  ).toEqual([]);
}

/**
 * The toast a hook must raise for a transaction that genuinely REVERTED on-chain: it
 * says so, and it does not borrow the unconfirmed copy.
 *
 * wagmi THROWS on a reverted receipt, so a revert arrives on the same `isError` flag as
 * an unreadable receipt. Telling this user "we can't tell whether it went through" is
 * false (we read the receipt) and sends them to the explorer for an answer the app
 * already had. Pre-fix trunk said "Transaction failed"; the first port of the
 * unreadable fix said it "may well have succeeded". Both fail here.
 */
export async function expectRevertToast(
  page: Page,
  recorder: { seen: () => string[] },
  what: string,
): Promise<void> {
  const REVERTED = /reverted/i;
  const { seen, transcript } = await awaitToast(
    page, recorder, (t) => REVERTED.test(t) || UNCONFIRMED.test(t) || /^Transaction failed/i.test(t),
  );
  expect(
    seen.filter((t) => REVERTED.test(t)).length,
    `${what}: nothing said the transaction REVERTED, though the node's receipt says it did. ` +
      `Toasts seen: ${transcript}`,
  ).toBeGreaterThan(0);
  expect(
    seen.filter((t) => UNCONFIRMED.test(t) || /succeeded|went through/i.test(t)),
    `${what}: a transaction the app read as reverted was reported as unconfirmed or possibly ` +
      `successful. Toasts seen: ${transcript}`,
  ).toEqual([]);
  expect(
    seen.filter((t) => /^Transaction failed/i.test(t)),
    `${what}: the bare "Transaction failed" is the pre-fix copy. Toasts seen: ${transcript}`,
  ).toEqual([]);
}

/**
 * FAULT INJECTION: make the NEXT transaction this page sends revert on-chain, for real.
 *
 * Sets the gas limit of the next `eth_sendTransaction` the bridge relays to `gas`, in
 * place of the buffered estimate. Pick a value above the intrinsic cost (so the node
 * accepts it) and below what the call needs (so it runs out mid-execution): the result
 * is a mined receipt with status 0x0, which is exactly what wagmi sees for any other
 * revert. It is also a revert wagmi's own replay reproduces, because the replay reuses
 * the transaction's gas. One-shot: the send after it is untouched.
 */
export function starveNextSend(page: Page, gas: bigint): void {
  starvedSends.set(page, gas);
}
const starvedSends = new WeakMap<Page, bigint>();

/**
 * Installed BEFORE the app bundle evaluates. Anything inside must be self-contained
 * because Playwright serializes the function body across the page boundary.
 */
async function installWalletMock(page: Page): Promise<void> {
  // Must be exposed BEFORE the init script runs, and it survives navigation.
  if (ANVIL_RPC_URL) await installAnvilBridge(page, ANVIL_RPC_URL);
  await page.addInitScript(
    ([account, chainId, anvilEnabled]) => {
      type Listener = (...args: unknown[]) => void;
      const listeners: Record<string, Set<Listener>> = {};
      const calls: Array<{ method: string; params: unknown }> = [];
      let connectedAccounts: string[] = [];
      let currentChainId = chainId as number;
      const reads: Record<string, string> = {
        eth_blockNumber: '0x1234567',
        eth_getBalance: '0xde0b6b3a7640000', // 1 ETH
      };

      function emit(event: string, ...args: unknown[]): void {
        listeners[event]?.forEach((cb) => cb(...args));
      }

      // Read LAZILY, never at install time. `connect()` seeds
      // `__walletMockConnected` with its own addInitScript, which necessarily
      // runs AFTER this one on every document; by the time the app asks for
      // accounts both have run, so the ordering resolves itself. Reading it
      // eagerly here would always see undefined.
      function accountsNow(): string[] {
        if (connectedAccounts.length) return connectedAccounts;
        const seeded = (window as unknown as { __walletMockConnected?: string }).__walletMockConnected;
        if (seeded) connectedAccounts = [seeded];
        return connectedAccounts;
      }

      const provider = {
        isMetaMask: false,
        isTegridyTestMock: true,
        async request(args: { method: string; params?: unknown }) {
          calls.push({ method: args.method, params: args.params });
          switch (args.method) {
            case 'eth_chainId':
              return `0x${currentChainId.toString(16)}`;
            case 'eth_accounts':
              return accountsNow();
            case 'eth_requestAccounts': {
              connectedAccounts = [account as string];
              emit('accountsChanged', connectedAccounts);
              return connectedAccounts;
            }
            case 'wallet_requestPermissions':
              // RainbowKit / wagmi's injected connector asks for this before
              // eth_requestAccounts on some paths; returning null makes it fall
              // through to eth_requestAccounts rather than throwing.
              return null;
            case 'personal_sign':
              return '0x' + '00'.repeat(64) + '1b';
            case 'wallet_switchEthereumChain': {
              const chainHex = (args.params as Array<{ chainId: string }>)[0]?.chainId;
              if (chainHex) {
                currentChainId = parseInt(chainHex, 16);
                emit('chainChanged', chainHex);
              }
              return null;
            }
            default: {
              // ANVIL_BACKEND step 2 — forward anything we do not emulate to the
              // real node. Reached by eth_call, eth_estimateGas, eth_getBalance,
              // eth_blockNumber, eth_getTransactionReceipt, eth_sendTransaction…
              // i.e. everything a state-changing flow actually needs.
              const bridge = (
                window as unknown as {
                  __tegridyAnvilRpc?: (m: string, p: unknown[]) => Promise<unknown>;
                }
              ).__tegridyAnvilRpc;
              if (anvilEnabled && typeof bridge === 'function') {
                return await bridge(args.method, (args.params as unknown[]) ?? []);
              }
              const override = reads[args.method];
              if (override !== undefined) return override;
              return null;
            }
          }
        },
        on(event: string, cb: Listener) {
          (listeners[event] ||= new Set()).add(cb);
        },
        removeListener(event: string, cb: Listener) {
          listeners[event]?.delete(cb);
        },
      };

      (window as unknown as { ethereum: typeof provider }).ethereum = provider;

      // EIP-6963 announcement. Setting window.ethereum alone is NOT enough for
      // this app: it builds its wagmi config through RainbowKit's
      // getDefaultConfig, and wagmi's `multiInjectedProviderDiscovery` is what
      // turns a browser wallet into a connector there. Without an announcement
      // the app never so much as calls `eth_accounts` on the mock — verified:
      // `__walletMock.getCalls()` came back EMPTY after a full page load, which
      // is what made every "connected" assertion in the money-path specs an
      // assertion about the DISCONNECTED surface.
      const providerInfo = {
        uuid: '11111111-2222-3333-4444-555555555555',
        name: 'Tegridy E2E Mock',
        // 1x1 transparent PNG — RainbowKit requires a data URI here.
        icon: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=',
        rdns: 'farms.tegridy.e2emock',
      };
      const announce = () => {
        window.dispatchEvent(
          new CustomEvent('eip6963:announceProvider', {
            detail: Object.freeze({ info: providerInfo, provider }),
          }),
        );
      };
      window.addEventListener('eip6963:requestProvider', announce);
      announce();
      (window as unknown as { __walletMock: Record<string, unknown> }).__walletMock = {
        connect: (addr: string) => {
          connectedAccounts = [addr];
          emit('accountsChanged', connectedAccounts);
        },
        disconnect: () => {
          connectedAccounts = [];
          // Clear the seed too, or `accountsNow()` re-authorizes the account on
          // the very next `eth_accounts` and the disconnect silently undoes
          // itself. The fixture's addInitScript only affects the NEXT document.
          (window as unknown as { __walletMockConnected?: string }).__walletMockConnected = undefined;
          emit('accountsChanged', []);
        },
        switchChain: (id: number) => {
          currentChainId = id;
          emit('chainChanged', `0x${id.toString(16)}`);
        },
        setReadResponses: (map: Record<string, string>) => {
          Object.assign(reads, map);
        },
        getCalls: () => calls,
      };
    },
    [DEFAULT_ACCOUNT, DEFAULT_CHAIN_ID, !!ANVIL_RPC_URL] as [string, number, boolean]
  );
}

/**
 * ANVIL_BACKEND steps 2-4. Forwards JSON-RPC from the page's injected provider to
 * a real anvil node.
 *
 * The forwarding deliberately happens HERE, in Node, not in the page:
 *   * no CORS — the page never talks to 127.0.0.1 directly
 *   * anvil's `anvil_*` cheatcodes are reachable, which is what lets us send
 *     transactions with NO PRIVATE KEY anywhere in the test suite
 */
/**
 * The app's READ path never touches the wallet.
 *
 * wagmi answers useBalance / useReadContract through the `transports` in
 * src/lib/wagmi.ts — three public mainnet RPCs — and only sends WRITES through
 * the connector. So pointing the wallet at a fork moves the transactions and
 * leaves every balance, allowance and quote reading real mainnet, where the
 * test account holds nothing. `anvil_setBalance` funds an account the app then
 * never asks about, and every CTA stays disabled behind "insufficient balance".
 *
 * Redirecting those hosts at the browser is the whole fix, and it keeps the fix
 * in the test: no VITE_ override to add to src/, nothing that can leak into a
 * production build. Unset ANVIL_RPC_URL and not a single route is installed.
 */
const APP_RPC_HOSTS = [
  'https://ethereum-rpc.publicnode.com/**',
  'https://eth.drpc.org/**',
  'https://eth.merkle.io/**',
];

async function routeAppReadsToAnvil(page: Page, rpcUrl: string): Promise<void> {
  const cors = {
    'access-control-allow-origin': '*',
    'access-control-allow-headers': '*',
    'access-control-allow-methods': 'POST,OPTIONS',
  };
  for (const pattern of APP_RPC_HOSTS) {
    await page.route(pattern, async (route) => {
      const request = route.request();
      if (request.method() === 'OPTIONS') {
        await route.fulfill({ status: 204, headers: cors, body: '' });
        return;
      }
      try {
        const upstream = await fetch(rpcUrl, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: request.postData() ?? '',
        });
        await route.fulfill({
          status: upstream.status,
          headers: { ...cors, 'content-type': 'application/json' },
          body: await upstream.text(),
        });
      } catch (e) {
        // Fail the request rather than letting it fall through to real
        // mainnet — a silent fallback would make the fork invisible and the
        // assertions meaningless again.
        await route.abort('failed');
        throw e;
      }
    });
  }
}

/** Headroom over anvil's estimate, as a percentage — the padding a wallet adds before signing. */
const GAS_BUFFER_PCT = 50n;

/**
 * Pad an unsigned transaction's gas the way a wallet does before it signs.
 *
 * ⚠ THIS WAS THE `full add → remove cycle` FLAKE. The app never sets `gas` — for a JSON-RPC
 * account wagmi and viem leave it to the wallet — and this bridge used to forward that gap
 * to anvil, which filled it with its own `eth_estimateGas`: exact to the gas, no margin.
 *
 * An exact estimate is only as good as the block it was taken against, and on this pair
 * the block's TIMESTAMP changes the cost. TegridyPair._update writes both cumulative prices
 * only when `block.timestamp` has moved since the pair's last update (TegridyPair.sol:519).
 * Anvil lets consecutive blocks share a second, so a transaction estimated in the SAME
 * second as the pair's last update is priced without those two SSTOREs — and if it then
 * lands in the next second it needs them. Measured on a mainnet fork with every block
 * timestamp pinned by hand (automine off), identical calldata and state:
 *
 *     removeLiquidityETH estimated at T, limit 207_033, mined at T   -> used 163_888, success
 *     removeLiquidityETH estimated at T, limit 207_033, mined at T+1 -> used 206_923, REVERTED
 *     removeLiquidityETH estimated at T, limit 310_549, mined at T+1 -> used 172_080, success
 *
 * `pair.burn` alone costs 101_958 at T and 112_199 at T+1; the +10_241 is exactly those two
 * writes. addLiquidityETH is exposed the same way (limit 185_552 against a real need of
 * 195_793) whenever it lands the second after something else touched the pair.
 *
 * If estimation FAILS, the transaction goes through untouched. Anvil does NOT reject it —
 * it mines it at the block gas limit and it reverts on-chain, exactly as before this
 * existed — and `expectMinedSuccessfully` is what names that revert.
 */
async function bufferGas(rpc: Rpc, tx: Record<string, unknown>): Promise<void> {
  try {
    const estimate = BigInt((await rpc('eth_estimateGas', [tx])) as string);
    tx.gas = `0x${((estimate * (100n + GAS_BUFFER_PCT)) / 100n).toString(16)}`;
  } catch {
    // Leave `gas` unset: see above.
  }
}

async function installAnvilBridge(page: Page, rpcUrl: string): Promise<void> {
  let nextId = 1;

  await routeAppReadsToAnvil(page, rpcUrl);

  async function rpc(method: string, params: unknown[]): Promise<unknown> {
    const res = await fetch(rpcUrl, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: nextId++, method, params }),
    });
    if (!res.ok) throw new Error(`anvil ${method}: HTTP ${res.status}`);
    const body = (await res.json()) as { result?: unknown; error?: { message?: string } };
    if (body.error) throw new Error(`anvil ${method}: ${body.error.message ?? JSON.stringify(body.error)}`);
    return body.result;
  }

  // ANVIL_BACKEND step 3 — CORRECTED. The original TODO said DEFAULT_ACCOUNT is
  // "one of Anvil's pre-funded accounts", which is true for a FRESH anvil chain
  // and FALSE when forking: a fork inherits mainnet state, and account #9 holds
  // 0 ETH on mainnet. Verified — eth_getBalance returned 0x0 on a live fork.
  // So fund it explicitly. anvil_setBalance needs no key and no faucet.
  await rpc('anvil_setBalance', [DEFAULT_ACCOUNT, '0x21e19e0c9bab2400000']); // 10,000 ETH

  // ANVIL_BACKEND step 5 — ERC-20 balance. ETH alone is not enough.
  //
  // Four money-path specs failed on a live fork with their own named messages —
  // "stake CTA never enabled — the fork account holds no TOWELI", and the same for
  // liquidity's paired side. A mainnet fork inherits mainnet state, and the test
  // account holds no TOWELI there, so every CTA that gates on a token balance stays
  // disabled and the leg times out. That is a MISSING FIXTURE, not a product defect,
  // and it is what kept these specs skipped for months.
  await seedErc20Balance(rpc, TOWELI, DEFAULT_ACCOUNT, 1_000_000n * 10n ** 18n);

  // ANVIL_BACKEND step 6 — PROTOCOL state, not just balances, lives in
  // `walletMock.useIsolatedForkAccount()` rather than here. It is per-leg, not per-test:
  // the NFT-lending precondition costs two on-chain transactions and moves a real NFT,
  // and only one spec needs it. Seeding it for all ~20 tests in the fork job would be
  // 40 pointless transactions of protocol churn.

  await page.exposeFunction(
    '__tegridyAnvilRpc',
    async (method: string, params: unknown[] = []): Promise<unknown> => {
      // ANVIL_BACKEND step 4 — sign without a key. `anvil_impersonateAccount`
      // makes the node accept eth_sendTransaction from an address it holds no
      // key for, so DEFAULT_ACCOUNT (anvil/hardhat account #9, pre-funded on a
      // fresh fork) can transact and NO private key is ever handled by the
      // fixture, the specs, or CI.
      if (method === 'eth_sendTransaction') {
        const tx = params?.[0] as Record<string, unknown> | undefined;
        if (typeof tx?.from === 'string') await rpc('anvil_impersonateAccount', [tx.from]);
        const starved = starvedSends.get(page);
        if (tx && starved !== undefined) {
          // starveNextSend: a deliberate on-chain revert. One-shot.
          starvedSends.delete(page);
          tx.gas = `0x${starved.toString(16)}`;
        } else if (tx && tx.gas === undefined) await bufferGas(rpc, tx);
        const hash = (await rpc(method, params)) as string;
        // Recorded so a spec can read this transaction's fate straight off the node — see
        // `expectMinedSuccessfully`. The bridge is the one place that sees every send,
        // whatever the app does with it afterwards.
        const log = forkSends.get(page) ?? [];
        log.push({ hash, selector: String(tx?.data ?? '').slice(0, 10) });
        forkSends.set(page, log);
        return hash;
      }
      return rpc(method, params);
    },
  );

}

// ─── ANVIL_BACKEND — IMPLEMENTED 2026-07-30 ──────────────────────────────
// This used to be a 4-step TODO. All four are now done, above:
//   1. Run anvil forking mainnet. Verified working against a KEYLESS RPC
//      (https://ethereum-rpc.publicnode.com) — no paid archive provider needed:
//        anvil --fork-url https://ethereum-rpc.publicnode.com --port 8545
//      Sanity check that the fork sees real state — TOWELI totalSupply via
//      eth_call returns 0x033b2e3c9fd0803ce8000000 (1e9 * 1e18).
//   2. Unhandled requests forward to anvil — see the `default:` case above.
//   3. DEFAULT_ACCOUNT is funded via `anvil_setBalance` at bridge-install time.
//      NOTE the original TODO was WRONG here: it said account #9 is "pre-funded",
//      which holds for a FRESH anvil chain but not for a FORK — a fork inherits
//      mainnet state, where that address has 0 ETH. Confirmed on a live fork
//      (eth_getBalance -> 0x0), hence the explicit top-up.
//   4. eth_sendTransaction is signed by the node via `anvil_impersonateAccount`,
//      so NO private key exists anywhere in this suite.
//
// To run the state-changing specs:
//   ANVIL_RPC_URL=http://127.0.0.1:8545 npx playwright test e2e/stake.spec.ts …
// With ANVIL_RPC_URL unset every one of those specs still skips exactly as
// before, and mock-mode behaviour is unchanged.
