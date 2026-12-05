# contracts: the EVM contracts

The Solidity behind memetics.finance on Ethereum, Base, Robinhood Chain and HyperEVM. The whole
project is described in the [root README](../README.md). Which contract is deployed where, and
who owns it, is in [`../docs/CONTRACTS.md`](../docs/CONTRACTS.md); every address is in the
registry, [`../frontend/scripts/addresses.json`](../frontend/scripts/addresses.json).

## Build and test

Foundry 1.7.1, solc 0.8.26 with `via_ir` (see `foundry.toml`). `hyperevm/` is its own Foundry
project, on solc 0.8.29.

```bash
forge build
forge test
```

CI runs the tests in slices (`../.github/contracts-test-slices.json`), plus fuzz and invariant
suites, Slither, and a check that our Uniswap V2 style contracts still match their recorded
difference from upstream (`provenance/`).

## Where things are

```
src/                 our contracts: the DEX (factory, pair, router, TWAP), the fee router,
                     staking and the lock ladder, NFT pools, the launchpad, the airdrop module
src/base/            shared bases: ownership that cannot be renounced, pause, timelock
src/curve/           the EVM bonding curve launcher and its token
src/v4/              the Uniswap V4 fee hook
src/vendor/          code copied unchanged: Uniswap's merkle distributor, Synthetix StakingRewards
hyperevm/            the deploy kit for our Uniswap V3 venue on HyperEVM, and its two contracts
vendor/gondi-v3.2/   Gondi's NFT loan contracts, unchanged, which NFT lending runs on
script/              deploy and ownership scripts, one per contract or step
test/                Foundry tests
monitoring/          read-only monitors of the live contracts
certora/             formal specs
provenance/          the record of what was copied from where
broadcast/           Foundry's record of each deploy that was sent
```

## Things to know before changing anything

- **A deployed contract does not change.** A fix means a new deploy, a new address in the
  registry, and a change to the site. Plan all three together.
- **`src/Toweli.sol` is not the code at the live TOWELI address.** Read
  [`../docs/TOKENOMICS.md`](../docs/TOKENOMICS.md) before relying on it.
- **Not every file here is MIT.** The DEX contracts and the airdrop module are
  GPL-3.0-or-later, Gondi's contracts are mostly AGPL-3.0, and the two contracts in
  `hyperevm/src/` are AGPL-3.0-only. See [`../NOTICE.md`](../NOTICE.md).
- **Sending a deploy, or changing an owner, is the owner's call.** Scripts here dry-run by
  default; nothing is broadcast without the owner's go.
