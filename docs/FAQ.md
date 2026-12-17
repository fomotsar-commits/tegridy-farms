# FAQ

**Last reconciled against the code, the address registry and the chains: 2026-12-05.**

Short answers. Every rate, address and status here is spelled out in the
[README](../README.md), and the addresses are checked against the chains every day
([`frontend/scripts/addresses.json`](../frontend/scripts/addresses.json)).

> This file has been wrong before. It once described a creator portal, a governance forum,
> weekly referral payouts and airdrops that never existed, and it said nothing was deployed on
> Base ten days after Base went live. Those answers were corrected in place, and this pass
> (2026-12-05) replaced a version that still described four chains, the old lending contract
> and open launchers.

## What am I looking at?

**memetics.finance** is the venue of Jungle Bay Island: one site where you can swap memecoins,
put them in a pool and earn trading fees, and stake them in each community's own room. Its home
is Solana, on pool programs we run ourselves. It also runs on Ethereum, Base, Robinhood Chain,
HyperEVM and Cardano.

The island has eleven bungalows, one per community coin: TOWELI, BAYLA, PEPE, MFER, BNKR, DRB,
BOBO, JBM, SOY, BRAINLET and RIZZ. Each has its own door, art, market and staking pool. One lot
is still open.

`memetic.fun` is not this venue: since 2026-09-20 it serves the Island Lab, a separate project.

Tegridy Farms was the project's first name. The repository, the Vercel project and the Solidity
contracts (`TegridyStaking`, `TegridyRouter` and the rest) still carry it, because a deployed
contract keeps its name; the venue does not use it. TOWELI's classic surface lives behind its
own door at [`/toweli`](https://memetics.finance/toweli).

## What is TOWELI?

The project's original token: 1,000,000,000 fixed supply, no mint, ownership renounced. Any
holder can burn their own, so one billion is the ceiling, not a constant. Its home is Ethereum,
and it is never on Solana.

TOWELI staking is closing: the site takes no new stakes on the first staking contract and pays
out what you have earned. Every other staking pool on the island pays in that pool's own coin,
not in TOWELI.

## How do I get it?

Swap for it at [`/swap`](https://memetics.finance/swap), or on the Uniswap V2 pool, where most
TOWELI liquidity sits.

**What will not get you any:** there has never been an airdrop, and no grant has ever been
paid. Referral rewards pay in **ETH**, not TOWELI.

## Is it audited?

**Not by a paid firm.** No professional review has been commissioned or completed.

Internal adversarial reviews are continuous, and the list is [`AUDITS.md`](AUDITS.md). Our
changes to Raydium's pool program have had no independent review, and the site says so. Treat
every chain here as an **unaudited deployment** and size what you put in accordingly. To report
a security issue privately, see [`SECURITY.md`](../SECURITY.md).

## How are fees distributed?

Swap and pool fees go to the treasury, not to stakers (owner ruling 2026-11-15). TOWELI staking paid TOWELI only, and it is closing: no new stakes, and its rewards have stopped.

How the venue earns on Ethereum, Base and Robinhood Chain, and where each part lands:

- **Swap fee:** 0.5% of each swap made through the site's own fee router (`SwapFeeRouter`). On
  Ethereum a 20% referral share comes off first, to the trader's referrer or, when there is none,
  to the treasury. It cannot be turned off. The rest goes to the chain's treasury Safe.
- **Pool cut:** one sixth of the 0.3% pool fee (0.05% of the volume) on our own pools where it is
  switched on, minted to the treasury Safe as LP tokens.
- **Opening fee:** 0.006 ETH to open a pool on the paid factories, paid straight to the treasury
  Safe.

| Chain | Treasury Safe |
|---|---|
| Ethereum | `0x7D2620243EdAd69Ec81A53c4A063B07995A4Bd7d` |
| Base and Robinhood Chain | `0x796c22ff58F24e4a5d07683d8A5c03Ec54dB38C0` |

The swap fee does not move by itself. On Ethereum the 80% after the referral share waits in
`ReferralSplitter` until anyone calls `recoverCallerCredit()`. On every chain it then waits in the
router until anyone calls `distributeFeesToStakers()`, which, despite its name, pays the treasury
Safe. None of the swap fee reaches the stakers' payout contract `RevenueDistributor`
`0xF993316E2fC079de4358c489A935E01e03E23E17` (the launch rail's LockerClaimer still pays it)
or the fee-remittance Safe `0xfc5D5018E557941A3BB7Ff057d1B0c2eCC09fbf1`.

On the other chains, in one line each (the README's
[How money moves](../README.md#how-money-moves) has the detail):

| Where | What a trade pays | Who earns it |
|---|---|---|
| A Solana pool opened from the site | 0.5% of the trade | 0.42% stays in the pool for its liquidity providers, 0.052% is the venue vault's, 0.028% is the island Workshop's |
| A Solana range pool | 0.5% of the trade | Of that fee: 84% to the positions in range, 10.4% to the venue's vault, 5.6% to the island's Workshop |
| A Solana swap routed through Jupiter | 0.5% of the trade, where the route allows a fee (0.05% between two of SOL, USDC, USDT and staked SOL) | The venue's vault |
| A HyperEVM pool | The pool's own fee: 0.01%, 0.05%, 0.3% or 1% of the trade | Its liquidity providers, minus the venue's cut: a quarter of the fee on the 0.01% and 0.05% pools, a sixth on the 0.3% and 1% pools. A swap made on this site also pays a 0.5% site fee. Both go to the treasury Safe |
| A Cardano swap | Minswap's own pool and batcher fees, plus 0.5% of the ADA side on a swap of about 200 ADA or more | That 0.5% goes to the venue's two-key Cardano treasury |

Opening a pool costs 0.15 SOL on Solana and 0.5 SOL for a range pool, paid to the venue's vault.

**The protocol burns nothing**, but the live token *can* be burned: `burn(uint256)` and
`burnFrom(address,uint256)` are both in the deployed bytecode, so any holder may destroy their own
TOWELI.

See [TOKENOMICS.md](TOKENOMICS.md) for the router's split levers.

## What's the boost?

A lock ladder: lock for 7 days to 4 years and your stake counts **0.4× to 4.0×** toward
rewards. Longer locks count more. On TOWELI a JBAC NFT adds **0.5×** (ceiling 4.5×).

The Solana lock ladders (BAYLA, BOBO, SOY, BRAINLET, RIZZ) and the five EVM `LighthouseLadder`
pools (PEPE, MFER, BNKR, DRB, JBM) use the same ladder. On Solana a wallet can lock up to
10,000,000 of a coin.

## Can I stake a bungalow token?

It depends on the room. Each card on [`/earn`](https://memetics.finance/earn) says whether its
pool is paying. A pool pays only while someone has funded its reward pot, and rewards are paid
in the pool's own coin.

| Pool | Chain | Today |
|---|---|---|
| BAYLA lock ladder | Solana, our own program | Paying |
| BOBO, SOY, BRAINLET, RIZZ lock ladders | Solana, the same program | Open. Each pays only while its pot is funded |
| The first Solana pools (BAYLA lighthouse, BOBO, SOY, BRAINLET, RIZZ) | Solana, on Streamflow | Closed to new stakes. Claim and unstake still work |
| PEPE | Ethereum | Deployed and never funded, so it pays nothing. Exits still work |
| MFER, BNKR, DRB, JBM | Base | The same: never funded |
| TOWELI | Ethereum | Closing: claim only |

## What happens if I unstake early?

On TOWELI staking: a **flat 25% penalty on the principal you withdraw**, transferred in full to
the protocol treasury. It does not shrink as your lock matures and it is **not** recycled to the
stakers who stayed (`EARLY_WITHDRAWAL_PENALTY_BPS = 2500`). If your lock has already expired,
use `withdraw()`: that path charges nothing.

Also worth knowing: **Auto-Max Lock is not reversible.** Enabling it sets your lock end to
four years from that instant, and disabling it does not restore your original duration.

## What about leaving a room's pool early?

Each kind of pool has its own rule, and the card says it before you sign.

- **Solana lock ladders:** leaving early costs the time left on your lock over four years,
  capped at 75%. That penalty stays in the pool as rewards for everyone else. A lock can be
  made longer.
- **The first Solana pools, on Streamflow:** there is no early exit at all. They are closed to
  new stakes; claiming, and unstaking once the term ends, still work.
- **The EVM ladder pools:** a flat 25% early-exit penalty, which stays in the pool.

## How do NFT loans work?

At [`/nft-finance`](https://memetics.finance/nft-finance), on Ethereum, on Gondi's loan
contracts, unchanged (live since 2026-11-07). Jungle Bay, Nakamigos and GNSS collections.

- A lender signs an offer for free and keeps their WETH until a borrower takes it.
- A borrower locks an NFT, gets WETH, and pays interest only for the days used.
- **The lender earns that interest; the venue keeps 5% of it**, paid to the treasury Safe.
- **There is no grace period.** The moment a loan from one lender is due and unpaid, that lender
  can take the NFT. A loan with several lenders stays locked once overdue until the venue's Safe
  switches auctions on, which it has not yet.

## Which chains is this on?

Six, and they do different jobs:

| Chain | What runs there | Where the venue's fees land |
|---|---|---|
| **Solana** | Swap, pools, range pools and the lock-ladder staking pools, on our own programs | The venue's two-signature vault; the island's share goes to its Workshop |
| **Ethereum** | Swap and orders, our pools, NFT loans, the NFT marketplace, TOWELI staking (closing) | The treasury Safe `0x7D2620243EdAd69Ec81A53c4A063B07995A4Bd7d` |
| **Base 8453** | Swap, our pools, the NFT marketplace, four ladder pools | The L2 treasury Safe `0x796c22ff58F24e4a5d07683d8A5c03Ec54dB38C0` |
| **Robinhood Chain 4663** | Swap and our pools | The same L2 treasury Safe |
| **HyperEVM 999** | Swap and pools on our own copy of Uniswap V3 (deployed 2026-11-25) | The venue's treasury Safe on HyperEVM |
| **Cardano** | Swap, as an order on Minswap V2 | The venue's two-key Cardano treasury |

Launching a token is off on every chain.

## Who controls the keys?

- **Solana:** a two-signature Squads vault,
  `GRMtSxgseKdesExU1BQ22abEspTXV55UPcLaHCd18osd`. It can upgrade all four of our programs, it
  sets the fee tiers, and since 2026-10-19 every vault transaction waits 48 hours after its
  second signature.
- **Ethereum, Base, Robinhood Chain and HyperEVM:** two-signature Safes hold the money. Swap
  and pool fees land in a treasury Safe on each chain, and the Gondi loan contracts, the EVM
  curves, the newer pool factories' fee settings and the whole HyperEVM venue are the Safes'.
- **Still to hand over:** the older Ethereum contracts (TOWELI staking, the first factory and
  fee router, the referral splitter, governance) and several fee contracts on Base and
  Robinhood Chain are owned by the deployer wallet. Handing them to the Safes is tracked in
  [`TODO_OPERATOR.md`](TODO_OPERATOR.md).
- **Cardano:** the fee treasury needs both owner keys to spend.

## How do I refer someone?

Referrals exist on Ethereum only: 20% of the 0.5% swap fee goes to the trader's referrer. Read
this before you share a link:

**If your staking power is below `MIN_REFERRAL_STAKE_POWER` (1,000 TOWELI of voting power), you
earn nothing.**
Your referee's share goes to the treasury in full, they pay exactly the same fee either way, and
nothing on chain tells you it happened: `getReferralInfo` reports the same zeroes it would
report for someone with no referrals at all. There is also a **7-day minimum referral age**. The
site no longer takes new TOWELI stakes, so a wallet with no stake cannot get there through the
site.

Rewards accrue in **ETH** and are claimed from `pendingETH(address)` when there is something to
claim.

## How do I become a creator?

Not yet. **Launching is off on every chain.** The launchers are built (on Solana, on mainnet
since 2026-09-29), and [`/launch`](https://memetics.finance/launch) shows a countdown until the
island opens the door. There is no creator portal and no application process.

## What's the grant program?

**There isn't one.** No grant has ever been paid. The grants contract's source left the
repository on 2026-10-27 with twenty other unused contracts, and there is no governance forum to
apply through.

## Is there a mobile app?

No. The web app is responsive and targeted at iPhone 14+ and iPad. No work on a native app has
started.
