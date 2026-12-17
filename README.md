<p align="center">
  <img src="docs/banner.svg" alt="memetics.finance, the venue of Jungle Bay Island" width="100%" />
</p>

# memetics.finance

[![CI](https://github.com/fomotsar-commits/tegridy-farms/actions/workflows/ci.yml/badge.svg?branch=mvp-launch)](https://github.com/fomotsar-commits/tegridy-farms/actions/workflows/ci.yml)
[![Contracts CI](https://github.com/fomotsar-commits/tegridy-farms/actions/workflows/contracts-ci.yml/badge.svg?branch=mvp-launch)](https://github.com/fomotsar-commits/tegridy-farms/actions/workflows/contracts-ci.yml)
[![Solana CI](https://github.com/fomotsar-commits/tegridy-farms/actions/workflows/solana-ci.yml/badge.svg?branch=mvp-launch)](https://github.com/fomotsar-commits/tegridy-farms/actions/workflows/solana-ci.yml)
[![Cardano CI](https://github.com/fomotsar-commits/tegridy-farms/actions/workflows/cardano-ci.yml/badge.svg?branch=mvp-launch)](https://github.com/fomotsar-commits/tegridy-farms/actions/workflows/cardano-ci.yml)
[![CodeQL](https://github.com/fomotsar-commits/tegridy-farms/actions/workflows/codeql.yml/badge.svg?branch=mvp-launch)](https://github.com/fomotsar-commits/tegridy-farms/actions/workflows/codeql.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)

**memetics.finance is the venue of Jungle Bay Island.** It is one site where you can swap
memecoins, put them in a pool and earn trading fees, and stake them in each community's own
room. Its home is Solana, on pool programs we run ourselves. It also runs on Ethereum, Base,
Robinhood Chain, HyperEVM and Cardano.

This repository is all of its code: the website and its API, our Solana programs, the Ethereum,
Base, Robinhood Chain and HyperEVM contracts, the Cardano contracts, and the robots and monitors
that watch them. The repo, the contracts and the TOWELI token keep the project's first name,
**Tegridy Farms**. Same project.

- **Site:** [memetics.finance](https://memetics.finance)
- **Status below:** read from the code and the address registry on 2026-12-05 (UTC). The
  registry's Solana and EVM addresses are checked against the chains every day.
- **Audits:** none by a paid firm yet. Size what you put in accordingly.

**Contents:** [What you can do](#what-you-can-do) · [How money moves](#how-money-moves) ·
[Who holds the keys](#who-holds-the-keys) · [Key addresses](#key-addresses) ·
[What runs where](#what-runs-where) · [For developers](#for-developers) · [License](#license)

---

## What you can do

| What | Where | Today |
|---|---|---|
| **Swap on Solana** | [/solana](https://memetics.finance/solana) | 🟢 Live. Each trade goes to our own pool when it pays at least as much as Jupiter, and through Jupiter otherwise. Limit orders and DCA run through Jupiter. A VWAP order splits a trade into slices over an hour to a day. |
| **Pools on Solana** | [/pools](https://memetics.finance/pools) | 🟢 Live, on our own pool program. BAYLA/SOL, BAYLA/USDC, SOL/USDC and a pool for most island coins: 35 pools at the count of 2026-11-29. Anyone can open a new one. |
| **Range pools on Solana** | [/range-pools](https://memetics.finance/range-pools) | 🟢 Live, on our own range-pool program. You choose the price range your money works in. Anyone can open a pool with their first position. |
| **Stake in a room** | [/earn](https://memetics.finance/earn) and each room's door | 🟢 Live on Solana. Which pools pay right now: see [Staking](#staking). |
| **Harvest** | A card on Earn, on each pool's page and on the dashboard | 🟢 One button claims your staking rewards from every pool, and your pool fees on an island coin's pool. |
| **Visit the rooms** | [memetics.finance](https://memetics.finance) → Island | 🟢 Eleven bungalows, one per community coin: TOWELI, BAYLA, PEPE, MFER, BNKR, DRB, BOBO, JBM, SOY, BRAINLET and RIZZ. Each has its own door, art, market and staking pool. One lot is still open. |
| **See the city** | [/city](https://memetics.finance/city) | 🟢 The island at night. Each bungalow is a building with its pool beside it. Connect a wallet and your staking pay walks from each pool to your door. |
| **Your dashboard** | [/dashboard](https://memetics.finance/dashboard) | 🟢 Your holdings, stakes, pool shares and NFT loans in one place. |
| **Swap and pools on HyperEVM** | [/hyperevm](https://memetics.finance/hyperevm), [/hyperevm-pools](https://memetics.finance/hyperevm-pools) | 🟢 On the site since 2026-11-26, on our own copy of Uniswap V3 (deployed 2026-11-25). The site lists the pools the venue opened, for HYPE, WHYPE, USD₮0 and USDC. Letting anyone open a pool from the site is built and not switched on. |
| **Swap on Cardano** | [/cardano](https://memetics.finance/cardano) | 🟢 Live. A swap places an order on Minswap V2. Our own Cardano pools are built and not deployed. |
| **Swap on Ethereum, Base and Robinhood Chain** | [/swap](https://memetics.finance/swap) | 🟢 Live. Swaps on all three chains. On Ethereum also limit orders through CoW Protocol, and TWAP orders from a Safe wallet. On Base a trade takes whichever of our pools, Uniswap V2 or the coin's own Uniswap V3 pool pays you most after fees. |
| **Borrow against an NFT, or lend** | [/nft-finance](https://memetics.finance/nft-finance) | 🟢 Live on Ethereum since 2026-11-07, on Gondi's loan contracts, unchanged. Jungle Bay, Nakamigos and GNSS collections. |
| **Buy and sell NFTs** | [/nakamigos](https://memetics.finance/nakamigos) | 🟢 Live on Ethereum and Base, through Seaport, OpenSea's own contract. |
| **Check a token or wallet** | [/trust](https://memetics.finance/trust) | 🟢 Token scanner, deployer history, wallet exposure, Pro Terminal, alerts. A check that could not run says so; it never shows as "safe". |
| **Stake TOWELI** | [/earn/toweli](https://memetics.finance/earn/toweli) | ⏸ Closing. The site takes no new stakes on the first staking contract; it pays out what you have earned. |
| **Launch a token** | [/launch](https://memetics.finance/launch) | ⏸ Off on every chain. The launchers are built (on Solana, on mainnet since 2026-09-29), and the page shows a countdown until the island opens the door. |

The site connects Phantom, Solflare, Backpack, Jupiter, MetaMask, Rabby, Rainbow, Coinbase, Trust, Tangem,
Safe and WalletConnect wallets on the chains each supports, and Eternl, Lace, VESPR, Begin,
Typhon, GeroWallet and NuFi on Cardano.

---

## How money moves

Each part below says how **you** earn and how **the venue** earns. Every rate is a share of the
thing named beside it.

### Solana pools: our own venue

Our pool program is a fork of Raydium's constant-product AMM
([`raydium-cp-swap`](https://github.com/raydium-io/raydium-cp-swap), Apache-2.0). The trading
code is Raydium's; the admin keys and names are ours, with a short list of reviewed additions.

- **A pool opened from the site uses the 1% fee tier.** Every swap pays 1% of the trade:
  **0.84% stays in the pool** for its liquidity providers and **0.16% is the venue's take**:
  0.104% for the venue's vault and 0.056% for the island's Workshop (Jungle Bay Island's share,
  agreed 2026-10-18). Both shares wait in the pool until their owner collects them.
- **How liquidity providers earn:** the 0.84% stays in the pool, so each pool share redeems
  for more over time. You collect it when you remove liquidity, or on its own with Claim fees,
  which hands back just the shares the fees added and leaves your deposit in the pool.
- **How the venue earns:** the 0.16% cut, plus **0.15 SOL** paid to the vault by whoever opens
  a new pool.
- **Limits written into the program:** a swap pays at most 4%, and at most a fifth of that fee
  can go to the venue and the island together. Only the island's Workshop can collect the
  island's share.
- **The swap guard is on.** A pool takes a swap only when a wallet sends it directly. It
  refuses a swap another program makes, such as a router or a smart wallet. Swaps from this
  site are sent directly; adding and removing liquidity is not guarded.
- **The price robot trades free.** The venue's own keeper wallet pays no pool fee on its own
  swaps, which keep our pools near the outside price. Those swaps earn liquidity providers,
  the venue and the island nothing. Everyone else pays as above.
- **An emptied pool can be restarted** at Jupiter's price by anyone, in one transaction that
  fails if someone changed the pool first.
- **Launch pools** (where a launched token graduates) use a separate tier: a 0.25% trade fee,
  of which 0.05% of each swap is the venue's take, shared the same way, plus a 0.5% creator
  fee where a pool has it switched on. None exist yet, because nothing has launched.

The site reads the live rates from the chain on [/pools](https://memetics.finance/pools).
Detail: [`TEGRIDY_FORK.md`](solana/tegridy-amm/TEGRIDY_FORK.md).

### Solana range pools

Our range-pool program is a copy of Raydium's concentrated-liquidity AMM
([`raydium-clmm`](https://github.com/raydium-io/raydium-clmm), Apache-2.0) with one reviewed
patch: the addresses and names are ours, and the venue's fee rules and opening fee are in.

- **Every swap pays 1% of the trade.** Of that fee, **84% goes to the positions in range**,
  10.4% to the venue's vault and 5.6% to the island's Workshop.
- **How liquidity providers earn:** a position earns only while the price is inside its range.
  Collect pays its fees and any rewards in one transaction. The venue takes no cut of rewards,
  and no range pool runs a reward yet.
- **How the venue earns:** its 10.4% of each fee, plus **0.5 SOL** paid to the vault by
  whoever opens a new range pool.

Detail: [`solana/tegridy-clmm/README.md`](solana/tegridy-clmm/README.md).

### Solana swap

- **Through Jupiter:** the venue takes **0.5% of the trade**, paid to the venue's vault, where
  the route allows a fee. A swap between two of SOL, USDC, USDT and staked SOL pays 0.05%.
- **Through our own pool:** you pay that pool's fee (above) and nothing on top. A tie on price
  goes to our pool; anything less than a tie goes to Jupiter.
- **Orders:** limit and DCA orders run on Jupiter. A VWAP order keeps the money in your
  wallet; your wallet approves each slice, a Jupiter swap that pays the rate above.

### Staking

Stakers earn rewards in the pool's own token, paid from a reward pot that someone has to fund.
A pool whose pot is empty pays nothing; each card says which it is. The venue takes nothing
from staking, except the TOWELI pool's early-exit penalty, which goes to the treasury.

| Pool | Chain | How it works | Today |
|---|---|---|---|
| **BAYLA lock ladder** | Solana, our own program | Lock 7 days to 4 years for a 0.4× to 4.0× reward weight, up to 10,000,000 a wallet. A lock can be made longer. Leaving early costs the time left on your lock over four years, capped at 75%. That penalty stays in the pool as rewards for everyone else. | 🟢 Paying |
| **BOBO, SOY, BRAINLET, RIZZ lock ladders** | Solana, the same program | The BAYLA ladder's rules. Each pays in its own coin. | 🟢 Open. A pool pays only while its pot is funded. |
| **The first Solana pools** (BAYLA lighthouse, BOBO, SOY, BRAINLET, RIZZ) | Solana, on Streamflow | Fixed locks with no early exit. | ⏸ Closed to new stakes. Claim and unstake still work. |
| **TOWELI** | Ethereum | Locks of 7 days to 4 years, weighted 0.4× to 4.0×; a JBAC NFT adds 0.5×. Leaving early costs 25%, sent to the treasury. | ⏸ Closing: claim only. |
| **PEPE, MFER, BNKR, DRB, JBM** | PEPE on Ethereum, the rest on Base | A lock ladder; a flat 25% early-exit penalty stays in the pool. | ⏸ Deployed and never funded, so they pay nothing. Exits still work. |

### Ethereum

- **TOWELI** is the original token: 1,000,000,000 fixed supply, no mint, ownership renounced.
  Any holder can burn their own. Its home is Ethereum, and it is never on Solana.
- **Swaps through our fee router** pay a 0.5% venue fee on the trade. A 20% referral share
  comes off first (to the trader's referrer, or the treasury if there is none). The other 80%
  is credited back and moves to the treasury Safe on a call anyone can make. Stakers earn
  TOWELI only: no swap fee reaches them.
- **Our pools** charge 0.3% a swap: **0.25% stays with the pool's liquidity providers and
  0.05% goes to the treasury Safe** as LP tokens, on pools where that cut is switched on.
  Opening a pool on the paid factory costs **0.006 ETH**, paid to the treasury Safe. Most
  TOWELI liquidity sits in the Uniswap V2 pool, where Uniswap's LPs keep the fee.
- **NFT loans** run on Gondi's contracts. A lender signs an offer for free and keeps their WETH
  until a borrower takes it. A borrower locks an NFT, gets WETH, and pays interest only for
  the days used. **The lender earns that interest; the venue keeps 5% of it**, paid to the
  treasury Safe. There is no grace period: the moment a loan from one lender is due and unpaid,
  that lender can take the NFT. A loan with several lenders stays locked once overdue until
  the venue's Safe switches auctions on, which it has not yet.
- **The NFT marketplace** settles through Seaport. A seller who lists here pays the venue
  **0.5% of the price**, to that chain's treasury Safe. Buying an OpenSea listing here pays the
  venue nothing.
- **Built and not open:** the Doppler token launcher and our own EVM bonding curve (their
  forms are off), NFT pools (frozen until a redeploy), and the governance contracts (deployed,
  not wired to the app).

### Base and Robinhood Chain

Both run our DEX (factory, router, price oracle, fee router) and our bonding curve, deployed
2026-08-25, plus the paid pool-opening factories of 2026-11-08. Every swap and pool fee there
lands in the treasury Safe, the same address on both chains: the 0.5% on site swaps, one sixth
of the 0.3% pool fee on our pools where that cut is switched on, and 0.006 ETH to open a pool on
the paid factories. On Base the island's coins also trade against their own Uniswap V3 pools
when those pay you more. There is no TOWELI staking on either chain.

### HyperEVM

Our own Uniswap V3 venue on Hyperliquid's EVM: Uniswap's code, unchanged and byte-identical to
Uniswap's own HyperEVM deployment, under our own Safes.

- **How liquidity providers earn:** each pool's fee, minus the venue's cut.
- **How the venue earns:** Uniswap's own fee switch, **a quarter of the pool fee** on the 0.01%
  and 0.05% pools and **a sixth** on the 0.3% and 1% pools, which can only be paid to the
  treasury Safe. A swap made on this site also pays a **0.5% site fee** to the same Safe.
- **Opening a pool:** the site lists the pools the venue opened. A contract that lets anyone
  open one from the site for 0.23 HYPE, paid to the treasury Safe, is written and not deployed.

Detail: [`contracts/hyperevm/README.md`](contracts/hyperevm/README.md).

### Cardano

- **A swap places a Minswap V2 order.** You pay Minswap's own pool fee and batcher fee. On a
  swap of about 200 ADA or more **the venue takes 0.5% of the ADA side**, paid in the same
  transaction to the venue's two-key Cardano treasury. A smaller swap pays the venue nothing.
- **Our own Cardano pools** are a copy of Minswap V2 with two reviewed patches, a timelock that
  holds every admin role, and a batcher. They are built, tested and not deployed.

Detail: [`cardano/README.md`](cardano/README.md) and [`docs/CARDANO_PLAN.md`](docs/CARDANO_PLAN.md).

### Token launchers (built, not open)

- **Solana:** a bonding curve. Each trade on the curve pays **1%: half to the token's creator,
  half to the venue's vault.** When a token is created, **3.69% of its supply** goes to the
  venue's vault. At **25 SOL** the curve graduates into one of our own pools. Two changes come
  before launches open. The launcher's next upgrade adds an **opening fee**: a buy in a token's
  first minute pays 50% of the buy at the first second, falling every second to 1% at 60
  seconds, split the same way; selling never pays it. A settings change after that upgrade
  moves graduation from 25 SOL to about **85 SOL** of buys.
- **Ethereum, Base and Robinhood Chain:** our own EVM bonding curve, and the Doppler launcher
  on Ethereum.
- Today no launch is open on any chain. The forms are off until the island says so.

---

## Who holds the keys

- **Solana: a two-signature Squads vault**,
  [`GRMtSxgseKdesExU1BQ22abEspTXV55UPcLaHCd18osd`](https://solscan.io/account/GRMtSxgseKdesExU1BQ22abEspTXV55UPcLaHCd18osd).
  It can upgrade all four of our programs (the pool program, the range-pool program, the
  launcher and the lock ladder), it sets the fee tiers and the launcher's settings, and it
  controls the ladder pools. Since 2026-10-19 every vault transaction also waits 48 hours
  after its second signature. The venue's Solana fees end up in its accounts, and spending
  any of it needs both signers.
- **Ethereum, Base, Robinhood Chain and HyperEVM: two-signature Safes for the money.** Swap and
  pool fees land in a treasury Safe on each chain. The HyperEVM venue was deployed under the
  Safes from the start. The Gondi loan contracts, the EVM curves and the newer pool factories'
  fee settings are the Safes' too. The older Ethereum contracts (TOWELI staking, the first
  factory and fee router, the referral splitter, governance) and several fee contracts on Base
  and Robinhood Chain are still owned by the deployer wallet; handing them to the Safes is on
  the to-do list ([`docs/TODO_OPERATOR.md`](docs/TODO_OPERATOR.md)).
- **Cardano:** the fee treasury needs both owner keys to spend or to re-point its staking.
  When our own pools deploy, every admin change will wait 48 hours and need both keys.
- **Reviews:** many internal adversarial reviews ([`AUDITS.md`](docs/AUDITS.md)), no paid
  firm. Our changes to Raydium's pool program have had no independent review, and the site
  says so. Report a security issue privately: [`SECURITY.md`](SECURITY.md).

---

## Key addresses

Every address in full, with its role and status, is in
[`frontend/scripts/addresses.json`](frontend/scripts/addresses.json), which CI checks against
Solana and the EVM chains every day. In the app: [memetics.finance/contracts](https://memetics.finance/contracts).
The same address can be a different contract on another chain, so always read an address with
its chain.

**Solana**

| What | Address |
|---|---|
| Pool program (our cp-swap fork) | [`EKS4C6xvV9A5DMWaWtVnFvi7ru78EhqRAoddEMpQ2BtT`](https://solscan.io/account/EKS4C6xvV9A5DMWaWtVnFvi7ru78EhqRAoddEMpQ2BtT) |
| Range-pool program (our CLMM copy) | [`7ghzbbmq59QEbdweSzM1ggpeBH1Q2CyxZg4Tr2x8Aso`](https://solscan.io/account/7ghzbbmq59QEbdweSzM1ggpeBH1Q2CyxZg4Tr2x8Aso) |
| Launch program | [`64WBTeNcrSHfmBpiqymyifW6FUNNLvJcuiqF9rXmz4q2`](https://solscan.io/account/64WBTeNcrSHfmBpiqymyifW6FUNNLvJcuiqF9rXmz4q2) |
| Lock ladder program | [`EJLP5GEJXEyPTdoKbGtp2xJiREJpE4DkHSWbVEs9FfUQ`](https://solscan.io/account/EJLP5GEJXEyPTdoKbGtp2xJiREJpE4DkHSWbVEs9FfUQ) |
| BAYLA lock ladder pool | [`Bq6jovnQhayMjr5RqsezGMxgmF5851mqFAhX6LrsXTXV`](https://solscan.io/account/Bq6jovnQhayMjr5RqsezGMxgmF5851mqFAhX6LrsXTXV) |
| Squads vault (2 of 2, 48-hour wait) | [`GRMtSxgseKdesExU1BQ22abEspTXV55UPcLaHCd18osd`](https://solscan.io/account/GRMtSxgseKdesExU1BQ22abEspTXV55UPcLaHCd18osd) |
| BAYLA | [`7hmVkPXmVagxoptAEpx4jBzZVHwGLdFj6c1y42qxpump`](https://solscan.io/token/7hmVkPXmVagxoptAEpx4jBzZVHwGLdFj6c1y42qxpump) |

**Ethereum**

| What | Address |
|---|---|
| TOWELI | [`0x420698CFdEDdEa6bc78D59bC17798113ad278F9D`](https://etherscan.io/token/0x420698CFdEDdEa6bc78D59bC17798113ad278F9D) |
| TOWELI staking | [`0xcaDc93E96De58EA554c71ca609974625615E046D`](https://etherscan.io/address/0xcaDc93E96De58EA554c71ca609974625615E046D) |
| Our TOWELI/WETH pair | [`0x55875887B43C2E23aE424AF0FC8606Fdb058a481`](https://etherscan.io/address/0x55875887B43C2E23aE424AF0FC8606Fdb058a481) |
| Fee router | [`0x6d5791A660e79175F74C6D639584C98422d5956E`](https://etherscan.io/address/0x6d5791A660e79175F74C6D639584C98422d5956E) |
| Pool-opening factory | [`0xf73C993A1303Fe3612c5F878783CEf63D080834E`](https://etherscan.io/address/0xf73C993A1303Fe3612c5F878783CEf63D080834E) |
| NFT loans (Gondi MultiSourceLoan) | [`0x4f2b53DAE3edCf1B527c53d2C11A28ec5Ac6D630`](https://etherscan.io/address/0x4f2b53DAE3edCf1B527c53d2C11A28ec5Ac6D630) |
| Treasury Safe (2 of 2): swap and pool fees | [`0x7D2620243EdAd69Ec81A53c4A063B07995A4Bd7d`](https://etherscan.io/address/0x7D2620243EdAd69Ec81A53c4A063B07995A4Bd7d) |
| EVM bonding curve | [`0xF4Dfa741aD63B3D95dC3Fc10D311caE507CE34dE`](https://etherscan.io/address/0xF4Dfa741aD63B3D95dC3Fc10D311caE507CE34dE) |

**Base and Robinhood Chain**

| What | Base | Robinhood Chain |
|---|---|---|
| DEX factory | [`0x12a249A027AA7DdF184E824b4bb63ba031A39fEC`](https://basescan.org/address/0x12a249A027AA7DdF184E824b4bb63ba031A39fEC) | `0x4B134C08aAF86B6e2A8E097D1039C4e7638806f3` |
| Pool-opening factory | [`0x09E1B43f90cb6488063BB91310FD40c4339027e6`](https://basescan.org/address/0x09E1B43f90cb6488063BB91310FD40c4339027e6) | `0xB62BaD165997E95C503044787b2Dcc85DC6D83F1` |
| Bonding curve | [`0xa517A1cEfd961c0DDE8155a0Fa870aEE5bb0D060`](https://basescan.org/address/0xa517A1cEfd961c0DDE8155a0Fa870aEE5bb0D060) | `0xA2e7E7Fae91846E4c92af7f4b43b24CDd9aBF4F5` |
| Treasury Safe (2 of 2): swap and pool fees | [`0x796c22ff58F24e4a5d07683d8A5c03Ec54dB38C0`](https://basescan.org/address/0x796c22ff58F24e4a5d07683d8A5c03Ec54dB38C0) | `0x796c22ff58F24e4a5d07683d8A5c03Ec54dB38C0` |

**HyperEVM**

| What | Address |
|---|---|
| Uniswap V3 factory | `0xcaDc93E96De58EA554c71ca609974625615E046D` |
| Position manager | `0xcb03207ae13076F520b8c81Ea4FE6F08F8bC63b2` |
| Universal Router 2.2.0 | `0x8652f9389D1738598E8a732d122440cDA85FAF1A` |
| Fee switch (owns the factory, pays only the treasury Safe) | `0x5f30Aa592fa4dB6AB62373666334E93772c28887` |
| Treasury Safe (2 of 2): site fee and pool cut | `0x796c22ff58F24e4a5d07683d8A5c03Ec54dB38C0` |

**Cardano**

| What | Address |
|---|---|
| Venue treasury (two keys) | `addr1xy6kxswfkhnxfwllzcxkqfumhyjedvkvkvlt3p7mhwxwp3spv7vdp6er80lvtdm32cqvvetu93ams9yrggg5pm5tq3usr47kat` |

---

## What runs where

| Part | What it is | Where it runs |
|---|---|---|
| The site and its API | `frontend/`: a Vite and React app, with 16 serverless functions in `frontend/api` | Vercel. A merge to `mvp-launch` deploys it within minutes. |
| Solana programs | `solana/`: the pool program, the range-pool program, the launcher, the lock ladder | Solana mainnet, upgradable only by the Squads vault |
| EVM contracts | `contracts/`: Foundry. Our DEX, staking, curve and fee contracts, Gondi's loan contracts and the Uniswap V3 kit for HyperEVM | Ethereum, Base, Robinhood Chain, HyperEVM |
| Cardano contracts | `cardano/`: Aiken. The Minswap V2 copy, the role timelock and the batcher | Not deployed |
| Price keeper | `frontend/scripts/price-keeper.mjs`: the robot that trades our Solana pools back toward Jupiter's price. `keeper/` is its watch-only first version, which holds no key. | A server the venue runs |
| Ethereum indexer | `indexer/`: a Ponder app that reads our contracts' events | Railway |
| Solana indexer | `indexer-solana/`: a small Node service written for the retired Meteora launch rail | Built to run beside the Ethereum indexer |
| Telegram bot | `bot/`: alerts in Telegram | Nowhere yet |
| Monitors | `.github/workflows/`: among others, a site check every 30 minutes, the address registry against the chain every day, revenue and volume every hour, an encrypted database backup every week | GitHub Actions |

---

## For developers

Branch from **`mvp-launch`**: it is the default branch and the trunk, and merging to it
deploys the site. Never branch from `main`, an old fork kept only as an archive. Clone outside
OneDrive or any synced folder.

**Tools:** Node 24 (`.nvmrc`), Foundry 1.7.1 with solc 0.8.26 (0.8.29 in
`contracts/hyperevm`), Anchor 0.32.1 for `solana/tegridy-amm` and Anchor 1.0.2 for
`solana/tegridy-clmm`, Aiken 1.0.24-alpha for `cardano/`.

```bash
cd frontend
cp .env.example .env   # set VITE_WALLETCONNECT_PROJECT_ID and an RPC
npm ci --ignore-scripts
npm run dev
```

```bash
cd frontend
npm run lint
npx tsc -b --noEmit    # -b matters: plain tsc checks zero files
npm test               # vitest
npm run build
npx playwright install --with-deps chromium webkit
npx playwright test    # e2e, on a preview of the build
```

```bash
cd contracts
forge build
forge test
```

With no CI host, `bash scripts/ci/local-gates.sh <root|frontend|contracts|solana|all>` runs the
same gates on your machine. The full recipe CI runs is in [`CLAUDE.md`](CLAUDE.md). Setup and
gotchas: [`docs/DEVELOPING.md`](docs/DEVELOPING.md). How to contribute:
[`CONTRIBUTING.md`](CONTRIBUTING.md).

### What a change is held to

- **Tests first.** Every fix is seen failing on the old code before it passes.
- **The address registry.** Every address the site uses is in
  [`frontend/scripts/addresses.json`](frontend/scripts/addresses.json); CI checks it on every
  push, and against Solana and the EVM chains every day.
- **Copied code stays a copy.** `solana/guards` and `cardano/guards` pin each upstream file by
  hash and allow only the reviewed difference.
- **Security scans.** Gitleaks, Slither, CodeQL and an npm advisory gate that blocks on a high
  or critical advisory.
- **Money paths in a real browser.** Playwright runs the site against a forked Ethereum and a
  local Solana validator.
- **Plain words.** Each page has a word budget and an exact count of em dashes, and both only
  come down.
- **A changelog line.** A change a visitor can see adds one plain line to
  [`CHANGELOG.md`](CHANGELOG.md), which the site shows at
  [/changelog](https://memetics.finance/changelog).

A change that touches only docs runs the doc checks alone.

### Repo layout

```
frontend/                the site (Vite + React), its serverless API (frontend/api),
                         its browser tests (frontend/e2e) and ops tools (frontend/scripts)
contracts/               Ethereum, Base and Robinhood Chain contracts (Foundry)
contracts/hyperevm/      the deploy kit for our Uniswap V3 venue on HyperEVM
contracts/vendor/        Gondi's NFT loan contracts, unchanged
solana/tegridy-amm/      our Solana programs: the cp-swap fork, the launcher, the lock ladder
solana/tegridy-clmm/     range pools, a copy of Raydium's CLMM
solana/clmm-deploy/      the owner's deploy pack for range pools
solana/clmm-localnet/    range pools on a local validator, for tests
solana/guards/           checks that the copied Solana programs are still copies
cardano/                 Cardano pools: the Minswap V2 copy, the role timelock, guards
cardano/batcher/         the batcher that would fill Cardano orders
keeper/                  the price keeper's watch-only first version (the live robot is
                         frontend/scripts/price-keeper.mjs)
indexer/                 Ethereum event indexer (Ponder)
indexer-solana/          Solana event indexer
bot/                     Telegram bot, deployed nowhere yet
scripts/                 root ops and CI tools: local gates, mirrors, backups, monitors
docs/                    live docs; docs/audits/ for reviews, docs/archive/ for old plans
.github/                 workflows, monitors, Dependabot and code owners
```

### Read next

| Doc | For |
|---|---|
| [`docs/TODO_OPERATOR.md`](docs/TODO_OPERATOR.md) | The one to-do list: everything left, in order |
| [`CHANGELOG.md`](CHANGELOG.md) | What changed for visitors, one line each |
| [`NOTES.md`](NOTES.md) | Traps we have already fallen into, newest first |
| [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) | How the parts fit together |
| [`docs/CONTRACTS.md`](docs/CONTRACTS.md) | Every EVM contract, by chain |
| [`docs/API.md`](docs/API.md) | The serverless API |
| [`solana/tegridy-amm/TEGRIDY_FORK.md`](solana/tegridy-amm/TEGRIDY_FORK.md) | Our pool program and exactly how it differs from Raydium's |
| [`solana/tegridy-clmm/README.md`](solana/tegridy-clmm/README.md) | Range pools on our own program |
| [`docs/BAYLA_LADDER_GOLIVE_CHECKLIST.md`](docs/BAYLA_LADDER_GOLIVE_CHECKLIST.md) | The lock ladder |
| [`docs/VWAP_PLAN.md`](docs/VWAP_PLAN.md) | VWAP orders |
| [`contracts/hyperevm/README.md`](contracts/hyperevm/README.md) | Our Uniswap V3 venue on HyperEVM |
| [`contracts/vendor/gondi-v3.2/README.md`](contracts/vendor/gondi-v3.2/README.md) | The NFT loan contracts |
| [`docs/POOL_OPENING_FEE_EVM.md`](docs/POOL_OPENING_FEE_EVM.md) | The paid pool factories on Ethereum, Base and Robinhood Chain |
| [`cardano/README.md`](cardano/README.md) · [`docs/CARDANO_PLAN.md`](docs/CARDANO_PLAN.md) | Cardano |
| [`docs/JUNGLE_BAY_ISLAND_PLAN.md`](docs/JUNGLE_BAY_ISLAND_PLAN.md) | The island and its bungalows |
| [`docs/TOKENOMICS.md`](docs/TOKENOMICS.md) | TOWELI and the Ethereum fee flow |
| [`docs/DEPLOY_RUNBOOK.md`](docs/DEPLOY_RUNBOOK.md) · [`docs/GIT_HOSTING.md`](docs/GIT_HOSTING.md) | How the site deploys, and where the code is hosted |
| [`docs/INCIDENT_RESPONSE.md`](docs/INCIDENT_RESPONSE.md) · [`docs/SECURITY_TOOLING.md`](docs/SECURITY_TOOLING.md) | When something goes wrong, and the scanners |
| [`docs/FAQ.md`](docs/FAQ.md) · [`docs/QUICKSTART.md`](docs/QUICKSTART.md) | New to all this |

---

## License

MIT, see [LICENSE](LICENSE), with carve-outs for code that derives from someone else's:

- `solana/tegridy-amm/` and `solana/tegridy-clmm/` are Apache-2.0, because they derive from
  Raydium.
- The airdrop module and our Uniswap V2 style DEX contracts (factory, pair, router and the
  oracle library) are GPL-3.0-or-later, because they derive from Uniswap.
- `cardano/minswap-dex-v2/` is Minswap Labs' code, whose own files name its licence two ways
  (GPL-3.0 and Apache-2.0). Until that is settled, it and `cardano/role-timelock/`, which
  compiles against it, are treated as GPL-3.0.
- `contracts/vendor/gondi-v3.2/` is Gondi's code under its own licences, mostly AGPL-3.0, and
  the two contracts in `contracts/hyperevm/src/` are AGPL-3.0-only.

Details and attributions: [NOTICE.md](NOTICE.md), and the licence files inside each of those
folders.

*Not financial advice. DeFi is risky. Read the code, read [SECURITY.md](SECURITY.md), decide for yourself.*
