# solana/

The venue's Solana programs, and the tools that deploy and check them. Four programs run on
mainnet. The two-signature Squads vault `GRMtSxgseKdesExU1BQ22abEspTXV55UPcLaHCd18osd` is the
upgrade authority of all four, and every vault transaction waits 48 hours after its second
signature.

| Program | Mainnet id | Source | What it is |
|---|---|---|---|
| Pool program | `EKS4C6xvV9A5DMWaWtVnFvi7ru78EhqRAoddEMpQ2BtT` | `tegridy-amm/programs/cp-swap/` | A fork of Raydium's constant-product AMM. Every change from upstream is in [`tegridy-amm/TEGRIDY_FORK.md`](tegridy-amm/TEGRIDY_FORK.md) |
| Range-pool program | `7ghzbbmq59QEbdweSzM1ggpeBH1Q2CyxZg4Tr2x8Aso` | `tegridy-clmm/` | A copy of Raydium's concentrated-liquidity AMM with one reviewed patch: [`tegridy-clmm/README.md`](tegridy-clmm/README.md) |
| Launch program | `64WBTeNcrSHfmBpiqymyifW6FUNNLvJcuiqF9rXmz4q2` | `tegridy-amm/programs/tegridy-launch/` | Our own bonding curve. On mainnet, with launching switched off |
| Lock ladder program | `EJLP5GEJXEyPTdoKbGtp2xJiREJpE4DkHSWbVEs9FfUQ` | `tegridy-amm/programs/bayla-ladder/` | The staking lock ladder the island's Solana pools run on |

How money moves through each of them is in the root
[README](../README.md#how-money-moves). None of the four has been audited by a paid firm.

## Folders

| Folder | What is in it |
|---|---|
| `tegridy-amm/` | An Anchor 0.32.1 workspace (Solana 2.3.0): the pool program, the launcher and the lock ladder, their tests, the Jupiter adapter (`jupiter-sdk/`), the DefiLlama adapter (`defillama/`), the published interface files (`idl/`) and the runbooks (`MAINNET_RUNBOOK.md`, `BAYLA_LADDER_MAINNET_RUNBOOK.md`) |
| `tegridy-clmm/` | The range-pool program, an Anchor 1.0.2 workspace (Solana 3.1.10), with its own vendored `uint` crate so the build fetches nothing from Raydium |
| `clmm-deploy/` | The owner's deploy pack for the range-pool program. The owner signs every step; nothing in it signs or sends by itself |
| `clmm-localnet/` | The range-pool program on a local validator: the test suites and their results ([`clmm-localnet/RESULTS.md`](clmm-localnet/RESULTS.md)) |
| `guards/` | The checks that the two copied programs are still copies: `provenance.mjs` holds each file against upstream plus exactly the reviewed patch, and `key-guard.mjs` allows only the keys named in `allowed-keys.json` |

## What a change here is held to

- **A change to a program's source changes its bytes.** It reaches mainnet only through an
  upgrade the Squads vault signs, 48 hours after the second signature. Merging a pull request
  upgrades nothing.
- **The copies stay copies.** `.github/workflows/solana-ci.yml` runs the guards above on every
  change, builds each program, and prints the sha256 a deploy must match.
- **A `Cargo.lock` bump is a source change.** It changes program bytes, so it belongs with a
  planned upgrade, not in a routine dependency merge.
- **Keys never enter the repo.** Deploys and upgrades are the owner's, from the runbooks.
