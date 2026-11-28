# memetics.finance: canonical contract index

**Four chains as of 2026-09-04**, not one. This index covers **Ethereum Mainnet (chainId 1)**
in full; the Base 8453, Robinhood 4663 and Solana surfaces are indexed below under
[Other chains](#other-chains). All EVM addresses are EIP-55 checksummed. Etherscan links use
`https://etherscan.io/address/...`.

> **[`frontend/scripts/addresses.json`](../frontend/scripts/addresses.json) is the registry of
> record** — **130 entries** across the four chains (Ethereum 75, Solana 24, Base 20,
> Robinhood 11), live and retired alike, each in full and checked by
> `verify-addresses.mjs` in CI on every push (structural decode, no truncation, no
> duplicates, a denylist, and drift against `constants.ts`). Where this document and that
> file disagree, **the registry is right** and this file is stale. It also keeps *retired*
> addresses marked as retired rather than deleting them, which is how you tell "superseded"
> from "never existed".

**Verified 2026-08-06** against `contracts/broadcast/<Script>.s.sol/1/run-latest.json` and a live
`cast code` / `cast call` read of every row marked Live. The previous revision of this file was
generated from `constants.ts` on **2026-04-17** and had not been refreshed through either the
**2026-06-06 relaunch (`DeployMVP`)** or the **2026-07-16 gated batch** — every core address in it
was superseded. Pre-relaunch addresses are listed under [Superseded deployments](#superseded-deployments)
so an old reference can be traced, never mixed into the live set.

> ⚠️ **Operator warning.** Several superseded contracts still have bytecode on mainnet, so nothing
> on-chain stops you from wiring one. `VoteIncentives.setGaugeController` in particular is a
> **one-shot** setter (`if (gaugeController != address(0)) revert GaugeControllerAlreadySet();`)
> whose only check is that the target has code. Pointing it at the Wave-0 GaugeController
> `0xb93264aB…` — whose `pairToGauge(address)` **reverts** — permanently bricks bribe deposits with
> no recovery path. Copy addresses from the Live tables below, never from an older doc or commit.

> **`address(0)` in `frontend/src/lib/constants.ts` is a UI gate, not a deployment fact.**
> `GAUGE_CONTROLLER_ADDRESS`, `VOTE_INCENTIVES_ADDRESS`, `COMMUNITY_GRANTS_ADDRESS` and
> `MEME_BOUNTY_BOARD_ADDRESS` are all zeroed in `constants.ts` to keep the surfaces hidden in the
> app, yet the contracts below **are deployed, unpaused and owned**. Do not read a zero there as
> "not deployed"; read it as "not surfaced".

---

## Core Token + Staking

| Contract | Address | Source | Status |
|---|---|---|---|
| **TOWELI** — ERC20 governance/reward token, 1B minted once, no mint path. | [`0x420698CFdEDdEa6bc78D59bC17798113ad278F9D`](https://etherscan.io/address/0x420698CFdEDdEa6bc78D59bC17798113ad278F9D) | ⚠️ **not this repo's source** — see the note below | Live |
| **TegridyStaking** — veTOWELI lockup (7d–4y), 0.4x–4.0x boost, flat 25% early-exit penalty paid to the treasury, +0.5x JBAC bonus. | [`0xcaDc93E96De58EA554c71ca609974625615E046D`](https://etherscan.io/address/0xcaDc93E96De58EA554c71ca609974625615E046D) | `contracts/src/TegridyStaking.sol` | Live (relaunch 2026-06-06, `DeployMVP`) — `paused() == false`, `treasury() == 0x7D26…Bd7d` |
| **TegridyStakingAdmin** — EIP-170 admin sister of the staking vault. | [`0x4B134C08aAF86B6e2A8E097D1039C4e7638806f3`](https://etherscan.io/address/0x4B134C08aAF86B6e2A8E097D1039C4e7638806f3) | `contracts/src/TegridyStakingAdmin.sol` | Live (relaunch 2026-06-06) |
| **TegridyStakingJbacVault** — JBAC custody sister for the staking boost. | [`0x28317bF362d43B40fcECebF2390C43dB558c3F14`](https://etherscan.io/address/0x28317bF362d43B40fcECebF2390C43dB558c3F14) | `contracts/src/TegridyStakingJbacVault.sol` | Live (relaunch 2026-06-06) |
| **StakingMonitorView** — Read-only view sister (EIP-170 split). | [`0xbE1E75124C7F07d5B681839C42d8e751f0d0fcfC`](https://etherscan.io/address/0xbE1E75124C7F07d5B681839C42d8e751f0d0fcfC) | `contracts/src/StakingMonitorView.sol` | Live (relaunch 2026-06-06). ⚠️ Deployed before the 2026-09-17 pause fix: while staking is paused, its `earned` keeps adding emission that `getReward` never pays. Redeploy pending ([TODO_OPERATOR O-0917-1](TODO_OPERATOR.md)) |

> 🔴 **The live TOWELI is not this repo's `Toweli.sol`.** Selector scan of `cast code` plus live
> `cast call`, 2026-08-12. The deployed contract names itself **`Towelie`** (symbol `Toweli`) and is a
> token-generator template, not the OZ-based source in `contracts/src/`. What is actually there:
> `burn(uint256)` ✅, `burnFrom(address,uint256)` ✅, Ownable2Step — `owner()`, `pendingOwner()`,
> `transferOwnership`, `acceptOwnership`, `renounceOwnership` — ✅ with `owner()` currently `0x0`
> (renounced). What is **absent**: `permit(...)`, `DOMAIN_SEPARATOR()`, `nonces(address)` (all three
> revert), and `mint(address,uint256)`. So the token is **not EIP-2612**, and it **is** burnable by any
> holder. `contracts/src/Toweli.sol` documents intended behaviour and is what a fresh deploy would
> produce; it is not what is at `0x420698…78F9D`. Verify against Etherscan's Contract tab, never
> against the repo file. Anything that reads a permit signature or assumes a fixed float off this
> address is wrong.

**Legacy staking vaults — WITHDRAW-ONLY.** Both still hold user positions and are **unpaused**
(read back 2026-08-06), so they accept deposits. Never route stake/approve traffic to them; the app
surfaces them through `<LegacyStakingExit />` for affected wallets only.

| Address | Status |
|---|---|
| [`0x044A925839ac3CEC0bccC93d00230f39FFbeEe44`](https://etherscan.io/address/0x044A925839ac3CEC0bccC93d00230f39FFbeEe44) | Legacy, withdraw-only (`constants.ts` `LEGACY_STAKING_ADDRESSES`) |
| [`0x626644523d34B84818df602c991B4a06789C4819`](https://etherscan.io/address/0x626644523d34B84818df602c991B4a06789C4819) | Legacy, withdraw-only — **was previously documented here as the canonical vault** |

---

## Native DEX

| Contract | Address | Source | Status |
|---|---|---|---|
| **TegridyFactory** — Uniswap V2-compatible pair factory for TOWELI markets. | [`0xa24C7287eC56A7DEFDc70033803451240e267a52`](https://etherscan.io/address/0xa24C7287eC56A7DEFDc70033803451240e267a52) | `contracts/src/TegridyFactory.sol` | Live (relaunch 2026-06-06) |
| **TegridyRouter** — Swap/add/remove liquidity router with fee-on-transfer support. | [`0xE9F83A07b071748E795d2489651d5310fA098Db8`](https://etherscan.io/address/0xE9F83A07b071748E795d2489651d5310fA098Db8) | `contracts/src/TegridyRouter.sol` | Live (relaunch 2026-06-06) |
| **TegridyLP (TOWELI/WETH pair)** — Native DEX LP token. | [`0x55875887B43C2E23aE424AF0FC8606Fdb058a481`](https://etherscan.io/address/0x55875887B43C2E23aE424AF0FC8606Fdb058a481) | `contracts/src/TegridyPair.sol` | Live — read back: `token0()` = TOWELI, `token1()` = WETH, `factory()` = `0xa24C…7a52` |
| **SwapFeeRouter**: the venue's 0.5% on site swaps; pays it to the treasury Safe. | [`0x6d5791A660e79175F74C6D639584C98422d5956E`](https://etherscan.io/address/0x6d5791A660e79175F74C6D639584C98422d5956E) | `contracts/src/SwapFeeRouter.sol` | Live (relaunch 2026-06-06): `feeBps() == 50`; `revenueDistributor()` is the treasury Safe `0x7D2620243EdAd69Ec81A53c4A063B07995A4Bd7d`. See the revenue note below. |
| **SwapFeeRouterAdmin** — EIP-170 admin sister of the fee router. | [`0xa517A1cEfd961c0DDE8155a0Fa870aEE5bb0D060`](https://etherscan.io/address/0xa517A1cEfd961c0DDE8155a0Fa870aEE5bb0D060) | `contracts/src/SwapFeeRouterAdmin.sol` | Live (relaunch 2026-06-06) |
| **POLAccumulator** — Protocol-owned-liquidity sink; buys TOWELI and LPs it. | [`0x2A5f65f4C74b1e49e77aE9A57e20fBDb0cED11D2`](https://etherscan.io/address/0x2A5f65f4C74b1e49e77aE9A57e20fBDb0cED11D2) | `contracts/src/POLAccumulator.sol` | Deployed 2026-06-06 but **not wired** — `SwapFeeRouter.polAccumulator()` reads `0x0…0`, so no fee value can reach it today. |
| **TegridyTWAP** — Time-weighted average price oracle over native pairs. | [`0xdFdd6D72539A425dC917F49FB834901105cA98c9`](https://etherscan.io/address/0xdFdd6D72539A425dC917F49FB834901105cA98c9) | `contracts/src/TegridyTWAP.sol` | Live (relaunch 2026-06-06) — needs 4× `update()` bootstrap after LP seed (audit H-18) |
| **TegridyFeeHook** — Per-pair dynamic fee hook; address ends `0x0044` encoding `AFTER_SWAP`+`AFTER_SWAP_RETURNS_DELTA` V4 permissions. | [`0xB6cfeaCf243E218B0ef32B26E1dA1e13a2670044`](https://etherscan.io/address/0xB6cfeaCf243E218B0ef32B26E1dA1e13a2670044) | not in this repo (source removed after deploy, in 10e1dcc0) | On chain since 2026-04-18 — **owner stranded**: `owner()` reads `0x4e59b448…` (the Arachnid CREATE2 proxy), so every admin function is unreachable. |
| **TegridyLPFarming** — Boosted LP farming rewards vault. | [`0x1171268AE5B69791c47Fd589b7825932c957e149`](https://etherscan.io/address/0x1171268AE5B69791c47Fd589b7825932c957e149) | `contracts/src/TegridyLPFarming.sol` | Live (2026-06-08, `DeployTegridyLPFarming`) — `stakingToken()` = `0x5587…a481`, `rewardToken()` = TOWELI, `MAX_BOOST_BPS_CEILING() == 45000` |
| **TegridyFactory (opening fee)** — new coin pools open here for 0.006 ETH, paid to the treasury Safe in the same transaction (owner ruling 2026-10-25). | [`0xf73C993A1303Fe3612c5F878783CEf63D080834E`](https://etherscan.io/address/0xf73C993A1303Fe3612c5F878783CEf63D080834E) | `contracts/src/TegridyFactory.sol` | Live (2026-11-08, `DeployPoolOpeningFeeAMM`) — `POOL_OPENING_FEE() == 6e15`, `feeTo()` = `feeToSetter()` = treasury Safe `0x7D26…Bd7d`, `guardian()` = pause-guardian Safe `0xCDCA…F354` |
| **TegridyRouter (opening fee)** — bound to the factory above; pays the opening fee out of `msg.value` when an add opens a pool. | [`0xf7F2bc4e7F3Abc0208f0dECc90bF828Bf2deFe22`](https://etherscan.io/address/0xf7F2bc4e7F3Abc0208f0dECc90bF828Bf2deFe22) | `contracts/src/TegridyRouter.sol` | Live (2026-11-08) |
| **SwapFeeRouter (opening-fee pools)**: the venue's 0.5% on site swaps through pools on the factory above. | [`0x15F3fF295DDE3D18CbB2b694E8aE197Be5013Df4`](https://etherscan.io/address/0x15F3fF295DDE3D18CbB2b694E8aE197Be5013Df4) | `contracts/src/SwapFeeRouter.sol` | Live (2026-11-08): `feeBps() == 50`, same treasury, payee (the treasury Safe), ReferralSplitter and pause guardian as the one above; offered to the treasury Safe (accept by 2026-11-22) |
| **SwapFeeRouterAdmin (opening-fee pools)** | [`0x5c109a51B786473DCDE2De41a133d42515f60590`](https://etherscan.io/address/0x5c109a51B786473DCDE2De41a133d42515f60590) | `contracts/src/SwapFeeRouterAdmin.sol` | Live (2026-11-08) — still the deployer's: the offer to the treasury Safe lapsed unaccepted on 2026-11-22 (read 2026-11-28) |

---

## Revenue

| Contract | Address | Source | Status |
|---|---|---|---|
| **RevenueDistributor**: the stakers' payout contract. It pays what it receives pro-rata to veTOWELI stakers. No swap fee reaches it (owner ruling 2026-11-15); LockerClaimer below still names it. | [`0xF993316E2fC079de4358c489A935E01e03E23E17`](https://etherscan.io/address/0xF993316E2fC079de4358c489A935E01e03E23E17) | `contracts/src/RevenueDistributor.sol` | Live (relaunch 2026-06-06) |
| **ReferralSplitter**: sits between `SwapFeeRouter` and the treasury Safe: takes the referral share off the top, credits the remainder back. | [`0x6B3442dAcB62d40BA39fCe9b3CDa350FEa6f7e4c`](https://etherscan.io/address/0x6B3442dAcB62d40BA39fCe9b3CDa350FEa6f7e4c) | `contracts/src/ReferralSplitter.sol` | Live (relaunch 2026-06-06): `referralFeeBps() == 2000`, `MAX_REFERRAL_FEE() == 3000`. The router's 80% waits here until anyone calls `recoverCallerCredit()`. |
| **LockerClaimer** — Permissionless `claim(tokenId)` puller for the Doppler fee locker; forwards the ETH leg to RevenueDistributor, ERC20 leg to Treasury. | [`0xD2Ac3dC13c6fd09855F0e4a077826983Aa66E6C7`](https://etherscan.io/address/0xD2Ac3dC13c6fd09855F0e4a077826983Aa66E6C7) | `contracts/src/LockerClaimer.sol` | Live (2026-08-01) — no admin surface; destinations immutable |

---

## Governance

Deployed **2026-07-16**. Every row below was read back on 2026-08-06: bytecode present,
`paused() == false`, `owner() == 0x14898258122C0740106391E6e8E4F17F3b6d456E` (an EOA — it has no
code, so it is not a Safe).

| Contract | Address | Source | Status |
|---|---|---|---|
| **GaugeController** — veTOWELI-weighted gauge voting for emissions allocation. | [`0x6c79522D47Cf6d1051Cb474E81d9b6f3996c1054`](https://etherscan.io/address/0x6c79522D47Cf6d1051Cb474E81d9b6f3996c1054) | _source left the repo 2026-10-27; read the verified source on Etherscan_ | Live — `gaugeCount() == 0` (no gauge registered yet); `pairToGauge(address)` answers normally |
| **VoteIncentives** — Bribes market for gauge voters. | [`0x6e1dCB7EBD16E09edb574F414aDc664B2A5E21AF`](https://etherscan.io/address/0x6e1dCB7EBD16E09edb574F414aDc664B2A5E21AF) | _source left the repo 2026-10-27; read the verified source on Etherscan_ | Live — `gaugeController()` is still `0x0…0`. **`setGaugeController` is one-shot: the only correct argument is `0x6c79522D…1054`.** |
| **VoteIncentivesAdmin** — EIP-170 admin sister of VoteIncentives. | [`0xf87Ec231BA7FA3975619309bc16C698B2ea3B300`](https://etherscan.io/address/0xf87Ec231BA7FA3975619309bc16C698B2ea3B300) | _source left the repo 2026-10-27; read the verified source on Etherscan_ | Live — wired via `setVoteIncentivesAdmin` in the same broadcast |
| **CommunityGrants** — Grant disbursement with milestone gating. | [`0xeBC3aaf48297b8ccFa8272D9E68c1545eb9CD471`](https://etherscan.io/address/0xeBC3aaf48297b8ccFa8272D9E68c1545eb9CD471) | _source left the repo 2026-10-27; read the verified source on Etherscan_ | Live |
| **MemeBountyBoard** — On-chain bounties for meme submissions, voted by veTOWELI. | [`0x6D2C6EC29D97fe8b6D1471091DEEE36baf69d890`](https://etherscan.io/address/0x6D2C6EC29D97fe8b6D1471091DEEE36baf69d890) | _source left the repo 2026-10-27; read the verified source on Etherscan_ | Live — `bountyCount() == 0` |

---

## NFT Finance

| Contract | Address | Source | Status |
|---|---|---|---|
| **TegridyNFTLending** — NFT-backed peer-to-pool loans against JBAC/Gold and approved collections. | [`0x89BeB6cc0255B7465c01aA38a6f937efd345f14F`](https://etherscan.io/address/0x89BeB6cc0255B7465c01aA38a6f937efd345f14F) | `contracts/src/TegridyNFTLending.sol` | Live (2026-07-16) — `paused() == false` |
| **TegridyNFTLendingAdmin** — EIP-170 admin sister. | [`0x693787831e9C36A98afeDaD39F8728491f580a9C`](https://etherscan.io/address/0x693787831e9C36A98afeDaD39F8728491f580a9C) | `contracts/src/TegridyNFTLendingAdmin.sol` | Live (2026-07-16) |
| **TegridyNFTPoolFactory** — Deploys isolated NFT lending pools per collection. | [`0xbB8E49Ba4e3A85E2B8B70e00208770F429B56F5B`](https://etherscan.io/address/0xbB8E49Ba4e3A85E2B8B70e00208770F429B56F5B) | `contracts/src/TegridyNFTPoolFactory.sol` | Live (2026-07-16) — `owner()` = `0xA360…b7F8` (differs from the rest of the batch) |
| **TegridyTokenURIReader** — Fallback tokenURI resolver for non-standard ERC721s. | [`0x5cfEe751eAf274F68b05267012b85a867dfCd326`](https://etherscan.io/address/0x5cfEe751eAf274F68b05267012b85a867dfCd326) | `contracts/src/TegridyTokenURIReader.sol` | Live (relaunch 2026-06-06) |
| **TegridyLaunchpadV2** — Click-deploy factory for V2 drops. | [`0xa6149B4d05138A4073902A0Ca0345c2d0E470dF7`](https://etherscan.io/address/0xa6149B4d05138A4073902A0Ca0345c2d0E470dF7) | `contracts/src/TegridyLaunchpadV2.sol` | Live (2026-07-16) — `paused() == false` |
| **TegridyDropV2** — Per-drop ERC721 template with `contractURI` (ERC-7572). | _per-drop clones_ | `contracts/src/TegridyDropV2.sol` | Template deployed with the V2 factory; clones minted per collection |

---

## Premium / Access

| Contract | Address | Source | Status |
|---|---|---|---|
| **PremiumAccess** — Subscription gate for premium features. | [`0x9DC2675B2017687dD9768C63D15f0aD5194Fa3f5`](https://etherscan.io/address/0x9DC2675B2017687dD9768C63D15f0aD5194Fa3f5) | `contracts/src/PremiumAccess.sol` | Live (2026-07-16) — `paused() == false`; this is the address `constants.ts` wires |

---

## External Dependencies

| Contract | Address | Purpose | Status |
|---|---|---|---|
| **WETH9** | [`0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2`](https://etherscan.io/address/0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2) | Canonical wrapped ETH. | Live (external) |
| **Uniswap V2 Factory** | [`0x5C69bEe701ef814a2B6a3EDD4B1652CB9cc5aA6f`](https://etherscan.io/address/0x5C69bEe701ef814a2B6a3EDD4B1652CB9cc5aA6f) | Fallback AMM factory. | Live (external) |
| **Uniswap V2 Router02** | [`0x7a250d5630B4cF539739dF2C5dAcb4c659F2488D`](https://etherscan.io/address/0x7a250d5630B4cF539739dF2C5dAcb4c659F2488D) | External routing fallback. | Live (external) |
| **TOWELI/WETH Uniswap V2 LP** | [`0x6682Ac593513cc0A6c25D0F3588e8fA4FF81104D`](https://etherscan.io/address/0x6682Ac593513cc0A6c25D0F3588e8fA4FF81104D) | External LP token (GeckoTerminal pair). | Live (external) |
| **Chainlink ETH/USD Feed** | [`0x5f4eC3Df9cbd43714FE2740f5E3616155c5b8419`](https://etherscan.io/address/0x5f4eC3Df9cbd43714FE2740f5E3616155c5b8419) | USD pricing for lending/LTV. | Live (external) |
| **JBAC NFT** | [`0xd37264c71e9af940e49795F0d3a8336afAaFDdA9`](https://etherscan.io/address/0xd37264c71e9af940e49795F0d3a8336afAaFDdA9) | Jungle Bay Ape Club — grants +0.5x staking bonus. | Live (external) |
| **JBAY Gold Card** | [`0x6Aa03F42c5366E2664c887eb2e90844CA00B92F3`](https://etherscan.io/address/0x6Aa03F42c5366E2664c887eb2e90844CA00B92F3) | Premium access pass. | Live (external) |
| **Treasury (Safe)** | [`0x7D2620243EdAd69Ec81A53c4A063B07995A4Bd7d`](https://etherscan.io/address/0x7D2620243EdAd69Ec81A53c4A063B07995A4Bd7d) | Protocol treasury. Read back 2026-08-06: `getThreshold() == 2` over 2 owners. It is the address `SwapFeeRouter.treasury()` and `TegridyStaking.treasury()` both return. | Live |

---

## Superseded deployments

Listed only so an old reference can be traced. **Every one of these still has bytecode on
mainnet** — presence of code proves nothing about whether an address is current.

| Contract | Superseded address | Replaced by |
|---|---|---|
| GaugeController (Wave 0) | `0xb93264aB0AF377F7C0485E64406bE9a9b1df0Fdb` — `pairToGauge(address)` **reverts**; wiring it into `VoteIncentives.setGaugeController` bricks the bribe market permanently | `0x6c79522D47Cf6d1051Cb474E81d9b6f3996c1054` |
| GaugeController (pre-commit-reveal) | `0xb6E4CFCb83D846af159b9c653240426841AEB414` — deprecated | `0x6c79522D47Cf6d1051Cb474E81d9b6f3996c1054` |
| VoteIncentives | `0x417F44aee21Cc709262e71A7fdF6028cc17eCf1A` — deprecated | `0x6e1dCB7EBD16E09edb574F414aDc664B2A5E21AF` |
| CommunityGrants | `0x8f1Ba1eC97a932EE1332BA0f366BC6aDf60B3032` — deprecated | `0xeBC3aaf48297b8ccFa8272D9E68c1545eb9CD471` |
| MemeBountyBoard | `0x3457C2210be35bA7AF6F382a76247Ecd782BF0C9` — deprecated | `0x6D2C6EC29D97fe8b6D1471091DEEE36baf69d890` |
| PremiumAccess (V1) | `0xaA16dF3dC66c7A6aD7db153711329955519422Ad` — deprecated | `0x9DC2675B2017687dD9768C63D15f0aD5194Fa3f5` |
| TegridyStaking | `0x626644523d34B84818df602c991B4a06789C4819` — legacy, withdraw-only (unpaused) | `0xcaDc93E96De58EA554c71ca609974625615E046D` |
| TegridyRestaking | `0xfba4D340759Ae4c36DfFC6C773D171bf7BDCaEe4` — retired with the relaunch | _not redeployed_ |
| TegridyFactory | `0x8B786163aA3beb97822d480a0c306DfD6dEbdCB6` — deprecated | `0xa24C7287eC56A7DEFDc70033803451240e267a52` |
| TegridyRouter | `0xCBCF6AcC4697cA3a7D7658Cd2051606a09c9863F` — deprecated | `0xE9F83A07b071748E795d2489651d5310fA098Db8` |
| TegridyLP pair | `0xeD01d5f52EBE97360133bdeF77305ee24d5f26f6` — deprecated | `0x55875887B43C2E23aE424AF0FC8606Fdb058a481` |
| SwapFeeRouter | `0xea13Cd47a37cC5B59675bfd52BFc8ff8691937A0` — deprecated | `0x6d5791A660e79175F74C6D639584C98422d5956E` |
| RevenueDistributor | `0x332aaE555b1164eA45c2291fD7eDfa97aAA264D8` — deprecated | `0xF993316E2fC079de4358c489A935E01e03E23E17` |
| POLAccumulator | `0x17215f0dfA5E97c33c025E0560eeddffaD87B7Ca` — deprecated | `0x2A5f65f4C74b1e49e77aE9A57e20fBDb0cED11D2` |
| ReferralSplitter | `0xd3d46C0d25Ef1F4EAdb58b9218AA23Ed4c2f2c16` — deprecated | `0x6B3442dAcB62d40BA39fCe9b3CDa350FEa6f7e4c` |
| TegridyTWAP | `0xddbe4cd58faf4b0b93e4e03a2493327ee3bb4995` — deprecated | `0xdFdd6D72539A425dC917F49FB834901105cA98c9` |
| TegridyTokenURIReader | `0xfec9aea42ea966c9382eeb03f63a784579841eb2` — deprecated | `0x5cfEe751eAf274F68b05267012b85a867dfCd326` |
| TegridyLPFarming | `0xa5AB522C99F86dEd9F429766872101c75517D77c` (pre-C-01) and `0xa7EF711Be3662B9557634502032F98944eC69ec1` (Wave 0) — both deprecated | `0x1171268AE5B69791c47Fd589b7825932c957e149` |
| TegridyNFTLending | `0x05409880aDFEa888F2c93568B8D88c7b4aAdB139` — deprecated | `0x89BeB6cc0255B7465c01aA38a6f937efd345f14F` |
| TegridyNFTPoolFactory | `0x1C0e1771943fbB299f4E19daD0fAA4Fa4e6c04f0` — deprecated | `0xbB8E49Ba4e3A85E2B8B70e00208770F429B56F5B` |
| TegridyLending | `0xd471e5675EaDbD8C192A5dA2fF44372D5713367f` — retired with the relaunch | _not redeployed_ |
| Treasury | `0xE9B7aB8e367bE5AC0e0c865136f1907bd73df53e` — an EOA carrying an EIP-7702 delegation designator (`code == 0xef0100…`), and one of the two owners of the live Safe. Never the treasury itself. | `0x7D2620243EdAd69Ec81A53c4A063B07995A4Bd7d` |

See [docs/MIGRATION_HISTORY.md](MIGRATION_HISTORY.md) for why each migration happened and
[docs/DEPRECATED_CONTRACTS.md](DEPRECATED_CONTRACTS.md) for orphaned bytecode that was never
part of the protocol.

---

## Other chains

Added 2026-09-04. This file described itself as Ethereum-only for ten days after the L2 legs
went live.

### Base 8453 — deployed 2026-08-25
Full MVP + curve stack, every slot read back on-chain before wiring. Explorer: BaseScan.

| Contract | Address |
|---|---|
| TegridyFactory | `0x12a249A027AA7DdF184E824b4bb63ba031A39fEC` |
| TegridyRouter | `0x4B134C08aAF86B6e2A8E097D1039C4e7638806f3` |
| TegridyTWAP | `0xB021651dACaD5dabf83ef587297E093DfA0c95Ec` |
| SwapFeeRouter | `0xa24C7287eC56A7DEFDc70033803451240e267a52` |
| SwapFeeRouterAdmin | `0xcb03207ae13076F520b8c81Ea4FE6F08F8bC63b2` |
| TegridyCurveLauncher | `0xa517A1cEfd961c0DDE8155a0Fa870aEE5bb0D060` |
| FEE_REMITTANCE Safe (no longer a fee sink: every fee router and factory pays the treasury Safe below) | `0xfc5D5018E557941A3BB7Ff057d1B0c2eCC09fbf1` |
| Treasury Safe | `0x796c22ff58F24e4a5d07683d8A5c03Ec54dB38C0` |
| TegridyFactory (0.006 ETH to open a pool, to the treasury Safe; 2026-11-08) | `0x09E1B43f90cb6488063BB91310FD40c4339027e6` |
| TegridyRouter (opening fee) | `0x7D7DA5d6335efdCdd510C439cB7948b31562847f` |
| SwapFeeRouter (opening-fee pools) | `0xdDFAE1EA323FAbf7cd64f3fde84472eE8f4dD7bd` |
| SwapFeeRouterAdmin (opening-fee pools) | `0x939744f1719eE7427352EFAe8d17F9F3BdeDCc37` |

### Robinhood Chain 4663 — deployed 2026-08-25
Arbitrum Orbit L2, ETH gas, Blockscout explorer.

| Contract | Address |
|---|---|
| AttestedSequencerUptimeFeed | `0x12a249A027AA7DdF184E824b4bb63ba031A39fEC` |
| TegridyFactory | `0x4B134C08aAF86B6e2A8E097D1039C4e7638806f3` |
| TegridyRouter | `0xB021651dACaD5dabf83ef587297E093DfA0c95Ec` |
| TegridyTWAP | `0xa24C7287eC56A7DEFDc70033803451240e267a52` |
| SwapFeeRouter | `0xE9F83A07b071748E795d2489651d5310fA098Db8` |
| SwapFeeRouterAdmin | `0xdFdd6D72539A425dC917F49FB834901105cA98c9` |
| TegridyCurveLauncher | `0xA2e7E7Fae91846E4c92af7f4b43b24CDd9aBF4F5` |
| Treasury Safe (every swap and pool fee) | `0x796c22ff58F24e4a5d07683d8A5c03Ec54dB38C0`, the same as Base (CREATE2, both chains) |
| TegridyFactory (0.006 ETH to open a pool, to the treasury Safe; 2026-11-08) | `0xB62BaD165997E95C503044787b2Dcc85DC6D83F1` |
| TegridyRouter (opening fee) | `0xA0D43eF39C4940e68b2f81d51E6316a45C136D93` |
| SwapFeeRouter (opening-fee pools) | `0x85AB297793e14283b54347C92C6AEFBaa20d1492` |
| SwapFeeRouterAdmin (opening-fee pools) | `0xe9c38b477573c7f386892E3CE15Ccb38f637e23e` |

**The `AttestedSequencerUptimeFeed` had to deploy first.** Chainlink publishes no uptime feed
for 4663, and `SequencerCheck` reverts off-mainnet on a zero feed — so the deploy scripts
structurally refuse to ship the contracts without one.

> ⚠️ **Neither L2 pays staker yield.** Every swap and pool fee on Base and Robinhood lands in the
> L2 treasury Safe `0x796c22ff58F24e4a5d07683d8A5c03Ec54dB38C0`. There is no TOWELI on either chain
> and there never will be. Ownership is only partly with the L2 multisig Safe
> `0xBC4E8abe4b0F16FC65c5bCADd018b3C44c47Be5B` (2 of 2, read 2026-11-28). On Base it owns the old
> fee router and its admin, the curve and the TWAP, sets both factories' fee address, and has
> executed at its threshold (`nonce() == 10`). On Robinhood it owns the curve and sets the opening
> factory's fee address, and has never executed (`nonce() == 0`). Every other fee contract on
> either chain is still controlled by the deployer, with the multisig named as the one to take over.

### HyperEVM 999 — deployed 2026-11-25
Our own Uniswap V3 venue: Uniswap's code unchanged, deployed with Uniswap's own HyperEVM kit
(`contracts/hyperevm/`, record `contracts/hyperevm/deployments/999.json`). Read back the same day:
every contract byte-identical to Uniswap's own HyperEVM deployment. HYPE gas, explorer
hyperevmscan.io. Not the TegridyFactory venue of Base and Robinhood.

| Contract | Address |
|---|---|
| UniswapV3Factory (fee tiers 0.01%, 0.05%, 0.3%, 1%) | `0xcaDc93E96De58EA554c71ca609974625615E046D` |
| NonfungiblePositionManager | `0xcb03207ae13076F520b8c81Ea4FE6F08F8bC63b2` |
| QuoterV2 | `0x4B134C08aAF86B6e2A8E097D1039C4e7638806f3` |
| UniversalRouter 2.2.0 | `0x8652f9389D1738598E8a732d122440cDA85FAF1A` |
| V3OpenFeeAdapter (owns the factory; the pool cut goes only to the treasury Safe) | `0x5f30Aa592fa4dB6AB62373666334E93772c28887` |
| TickLens | `0xB021651dACaD5dabf83ef587297E093DfA0c95Ec` |
| Position NFT descriptor (proxy / implementation / ProxyAdmin) | `0xE9F83A07b071748E795d2489651d5310fA098Db8` / `0xa24C7287eC56A7DEFDc70033803451240e267a52` / `0x885d37970e17bF28AFe79B1Bff7401799D641E78` |
| UnsupportedProtocol (Universal Router stand-in) | `0x06D2C296F84Df77aFaAC0bDF26dD63A6B91b9a8e` |
| HyperEVMFeeAdapterDeployer (one-shot, spent) | `0xF01574122A97281444369020e5D314CD99Cc8781` |
| Treasury Safe (same address as Base; site fee + pool cut) | `0x796c22ff58F24e4a5d07683d8A5c03Ec54dB38C0` |
| Admin Safe (same address as Base's multisig; adapter owner + fee setter, ProxyAdmin owner) | `0xBC4E8abe4b0F16FC65c5bCADd018b3C44c47Be5B` |

**How the money moves.** Liquidity providers keep each pool's fee minus the venue's cut, which
is Uniswap's own schedule: **1/4 of the pool fee** on the 0.01% and 0.05% pools, **1/6** on the
0.3% and 1% pools, set per pool through the adapter and paid only to the treasury Safe. A swap
made on this site also pays the **0.5% site fee** to the treasury Safe (Universal Router
`PAY_PORTION`). There is no pool-opening fee on this venue. Several of these addresses are
other contracts on Base or Robinhood (same deployer, same nonce): read the chain before reading
the address.

### Bungalow lighthouses — `LighthouseLadder`, redeployed 2026-09-05

| Bungalow | Chain | Pool |
|---|---|---|
| PEPE | Ethereum | `0xBE1905de5FCDe60E13a9F1AfA44BEfdE1C5aaA1D` |
| QR | Base | `0x55B72f09d31f43834bf7Eba42f53a419a716F554` |
| MFER | Base | `0xeCB3C54488A2A0dF764444f67B2Df6b8Ad4EaDd6` |
| BNKR | Base | `0xe6abC8AcA0415aFaC426ec1242BB17afABe8Dbcf` |
| DRB | Base | `0x0aCB93fcFD5b1950D94064998017a2601b36D7bB` |
| JBM | Base | `0x3C339692ec7B3b96ad6F8fbEb5F5202164b44465` |

These six charge a flat 25% early exit. Owner, 2026-10-18: the room ladders keep the ladder's law
(an early exit costs the time left on the lock over four years, capped at 75%, as the BAYLA ladder
charges it), so they are replaced by that build when the owner deploys it
(`docs/LADDER_EXIT_75_REDEPLOY.md`); this table is repinned when that lands. These are the pools the app uses (`frontend/src/lib/bungalows.ts`, and the `ladder-*` entries
in `frontend/scripts/addresses.json`). They replaced the first six ladders, deployed
2026-08-30, whose build let a reward payout spend other stakers' principal (C1 in
`docs/LIGHTHOUSE_AUDIT_2026_09_01.md`). Those six were **retired 2026-09-05 (PR #433), before
anyone staked**. Do not stake in or fund them:

| Bungalow | Chain | Retired pool |
|---|---|---|
| PEPE | Ethereum | `0xdC0B34cE782029f30382F42097f6b33F0544329c` |
| QR | Base | `0xdcc3a95A0921b83326157132B17770f02094c8E3` |
| MFER | Base | `0x7288DbF43D3BDBfC439B6E8a47Aef225D4816273` |
| BNKR | Base | `0xe0A152EBC21891FD47a7Dcd6018cfE3a64363178` |
| DRB | Base | `0xB62BaD165997E95C503044787b2Dcc85DC6D83F1` |
| JBM | Base | `0xA0D43eF39C4940e68b2f81d51E6316a45C136D93` |

PEPE's pool was first deployed as a vendored Synthetix `StakingRewards` at
`0xA43F3F1C4171A8C9A1Be4dc6EAA9a16AB94f6c32`, then **retired the same day — never funded,
never staked** — and replaced by the first PEPE ladder. The registry keeps it, marked retired,
so the address change has a reason attached to it.

### Solana

Five Streamflow staking pools (BAYLA `EFWpSpH9rU6jGqpMPpo9VavMdBd64CdodakaJtCXEZ9f`, plus
BOBO, SOY, BRAINLET and RIZZ — full addresses in the registry), and a Jupiter-routed swap
that custodies nothing.

**Our own two Solana programs are gone.** `tegridy-launch`
(`CpFnacrACftonjeQ4hJBkja3PkrwvFSRFzBEk9oKhzED`) and the cp-swap fork
(`3ZvZXEBr21Kz7JeWFCeKv8Hyy8AzHqCSXNjif8QHPM9y`) were deployed 2026-08-08 and **closed
2026-08-13**. Their *ProgramData* accounts — the separate `6vV7DqMy…` and `6TnZb1GT…` —
return `null` at 0 lamports on two independent RPCs. Those are four distinct addresses and
the difference matters: `solana program close` leaves the program stub in place **still
executable-flagged**, so a naive `getAccountInfo` on the program id looks healthy. **Check
ProgramData, not the program account.** The ids are spent; a restart needs fresh keypairs, a
new `declare_id!`, and re-derivation of every PDA.

## Notes

- `frontend/src/lib/constants.ts` is the wiring the app actually uses, and this file must be updated
  in the same commit as any change to it — but note the four zeroed governance/community constants
  above: for those, the broadcast artefacts plus an on-chain read are the source of truth.
- The broadcast JSON committed to this branch is **stale for the 2026-07-16 batch** — the refreshed
  `run-latest.json` files exist only in the operator's working checkout. Verify with `cast code`
  before acting on any address, in this file or any other.
- **Where the swap fee goes.** `SwapFeeRouter._recordReferralFee` forwards the whole fee to
  `ReferralSplitter` at swap time. The splitter keeps `referralFeeBps` (2000) for the referrer or, with
  no qualified referrer, for the treasury, and credits the other 80% back as `callerCredit`, which moves
  on a permissionless `SwapFeeRouter.recoverCallerCredit()` call. The router pays it out on
  `distributeFeesToStakers()` to its `revenueDistributor` address, which is the treasury Safe (owner
  ruling 2026-11-15) despite the names. The splitter is not removable: `proposeReferralFee` rejects `0`
  and `applyReferralSplitter(address(0))` reverts `ReferralFeeNonZero()` while the share is above zero.
  Quote the mechanism; a wei figure is stale after the next swap.
- The regression guard for this file lives at `frontend/src/lib/docsAddressTruth.test.ts`.

*Last verified: 2026-08-06 (broadcast + on-chain read-back). The fee payees, the Base and Robinhood ownership note and the opening-fee admin row re-read 2026-11-28.*
