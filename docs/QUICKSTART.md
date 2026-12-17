# Quickstart

**Last reconciled against the code and the address registry on 2026-12-05.**

The app is live at **[memetics.finance](https://memetics.finance)**. Pick a path. Each one
says how you earn and what the venue takes; the [README](../README.md#how-money-moves) has
every rate with its basis, and [FAQ.md](FAQ.md) has the short answers.

- [Path 1: Swap](#path-1-swap)
- [Path 2: Earn trading fees from a pool](#path-2-earn-trading-fees-from-a-pool)
- [Path 3: Stake in a room](#path-3-stake-in-a-room)
- [Path 4: Borrow against an NFT, or lend](#path-4-borrow-against-an-nft-or-lend)
- [Path 5: If you staked TOWELI](#path-5-if-you-staked-toweli)
- [Not open yet: launching a token](#not-open-yet-launching-a-token)

**Before any path:**

- **A wallet.** On Solana: Phantom, Solflare, Backpack or Jupiter. On Ethereum, Base, Robinhood
  Chain and HyperEVM: MetaMask, Rabby, Rainbow, Coinbase, Trust, Tangem, Safe or any
  WalletConnect wallet. On Cardano: Eternl, Lace, VESPR, Begin, Typhon, GeroWallet or NuFi.
  Each wallet connects on the chains it supports.
- **A little of the chain's own coin** for network fees: SOL, ETH, HYPE or ADA.
- **Nothing here has been audited by a paid firm.** Size what you put in accordingly.

---

## Path 1: Swap

| Chain | Page | What the venue takes |
|---|---|---|
| Solana | [`/solana`](https://memetics.finance/solana) | Through our own pool: that pool's fee and nothing on top. Through Jupiter: 0.5% of the trade where the route allows a fee, or 0.05% between two of SOL, USDC, USDT and staked SOL |
| Ethereum, Base, Robinhood Chain | [`/swap`](https://memetics.finance/swap) | 0.5% of each swap made through the site's fee router |
| HyperEVM | [`/hyperevm`](https://memetics.finance/hyperevm) | A 0.5% site fee on the swap, plus the venue's cut of the pool's own fee |
| Cardano | [`/cardano`](https://memetics.finance/cardano) | 0.5% of the ADA side on a swap of about 200 ADA or more. A smaller swap pays the venue nothing |

On Solana each trade goes to our own pool when it pays you at least as much as Jupiter, and
through Jupiter otherwise. Limit orders and DCA run through Jupiter; a VWAP order splits one
trade into slices over an hour to a day and keeps the money in your wallet until each slice.

> **Our Solana pools take a swap only when a wallet sends it directly.** A swap that another
> program makes, such as a router or a smart wallet, is refused. Swaps from this site are sent
> directly.

---

## Path 2: Earn trading fees from a pool

- **Pools** ([`/pools`](https://memetics.finance/pools)), on our own Solana pool program. A pool
  opened from the site charges 0.5% of each trade. **0.42% stays in the pool for its liquidity
  providers**, so each pool share redeems for more over time; 0.052% is the venue vault's and
  0.028% is the island Workshop's. You collect when you remove liquidity, or on its own with
  Claim fees, which leaves your deposit in the pool.
- **Range pools** ([`/range-pools`](https://memetics.finance/range-pools)), on our own
  range-pool program. You choose the price range your money works in, and a position earns only
  while the price is inside it. Of each 1% fee, **84% goes to the positions in range**, 10.4% to
  the venue's vault and 5.6% to the island's Workshop.
- **HyperEVM pools** ([`/hyperevm-pools`](https://memetics.finance/hyperevm-pools)), on our own
  copy of Uniswap V3. Liquidity providers earn the pool's fee minus the venue's cut: a quarter
  of the fee on the 0.01% and 0.05% pools, a sixth on the 0.3% and 1% pools.

Anyone can open a new pool on Solana: **0.15 SOL** for a pool and **0.5 SOL** for a range pool,
paid to the venue's vault and not refunded.

A pool's price can move against you. What you take out can be worth less than what you put in,
even after fees.

---

## Path 3: Stake in a room

[`/earn`](https://memetics.finance/earn) lists every pool on the island, and each room has its
own door (for example `/bayla`). Rewards are paid in the pool's own coin, from a reward pot that
someone has to fund. **A pool whose pot is empty pays nothing, and each card says which it is.**
The venue takes nothing from these pools.

| Pool | Chain | Today |
|---|---|---|
| BAYLA lock ladder | Solana | Paying |
| BOBO, SOY, BRAINLET, RIZZ lock ladders | Solana | Open. Each pays only while its pot is funded |
| The first Solana pools, on Streamflow | Solana | Closed to new stakes. Claim and unstake still work |
| PEPE (Ethereum); MFER, BNKR, DRB, JBM (Base) | Ethereum and Base | Deployed and never funded, so they pay nothing. Exits still work |

On a Solana lock ladder you lock for **7 days to 4 years** and your stake counts **0.4× to
4.0×** toward rewards, up to 10,000,000 of the coin a wallet. A lock can be made longer.

> ⚠️ **Leaving a Solana lock ladder early costs the time left on your lock over four years,
> capped at 75%.** That penalty stays in the pool as rewards for everyone else. Read the lock
> you are choosing before you sign.

**Harvest** is one button, on Earn, on each pool's page and on the dashboard: it claims your
staking rewards from every pool, and your pool fees on an island coin's pool.

---

## Path 4: Borrow against an NFT, or lend

[`/nft-finance`](https://memetics.finance/nft-finance), on Ethereum, on Gondi's loan contracts,
unchanged. Jungle Bay, Nakamigos and GNSS collections.

- **To lend:** sign an offer. It costs nothing, and your WETH stays in your wallet until a
  borrower takes the offer. You earn the loan's interest; the venue keeps 5% of that interest.
- **To borrow:** lock an NFT, take an offer, and receive WETH. You pay interest only for the
  days you use. Repay before the due date to get the NFT back.

> ⚠️ **There is no grace period.** The moment a loan from one lender is due and unpaid, that
> lender can take the NFT.

---

## Path 5: If you staked TOWELI

TOWELI staking is closing. The site takes no new stakes on the first staking contract, and its
rewards have stopped. [`/earn/toweli`](https://memetics.finance/earn/toweli) shows what you can
claim. Staking paid TOWELI, never ETH: the venue's swap fee goes to the treasury Safe, not to
stakers ([FAQ.md](FAQ.md#how-are-fees-distributed)).

**Early exit costs a flat 25% of the principal you withdraw**, paid to the treasury. Once your
lock has expired, withdrawing costs nothing.

---

## Not open yet: launching a token

Launching is off on every chain. The launchers are built, and
[`/launch`](https://memetics.finance/launch) shows a countdown until the island opens the door.

---

## Troubleshooting

- **Wallet won't connect?** Refresh, check the wallet is on the chain the page is for, and
  reconnect.
- **A Solana swap was refused?** If it came from a router or a smart wallet, that is the swap
  guard above. Send it from this site with an ordinary wallet.
- **A staking card says its pool pays nothing?** Its reward pot is empty. A pool pays only while
  someone has funded it.
- **Seeing "could not read" instead of a number?** That is deliberate. The app does not show a
  failed read as a confident zero.

## Next steps

- [`/learn`](https://memetics.finance/learn): guides and explainers
- [`/faq`](https://memetics.finance/faq) · [FAQ.md](FAQ.md)
- [`/changelog`](https://memetics.finance/changelog) · [CHANGELOG.md](../CHANGELOG.md)
- [`/security`](https://memetics.finance/security) · [SECURITY.md](../SECURITY.md)
- [`/contracts`](https://memetics.finance/contracts): every address, with its role and status

Questions go to this repository's Issues. Security reports go through
[SECURITY.md](../SECURITY.md), privately.
