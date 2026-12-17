# fair-price-sim (test only)

Program-level tests of the fair price rule (`programs/cp-swap/src/states/fair_price.rs`). Each
test runs the new cp-swap build and the deployed source's own build (c24947dfb, SBPF v3) side by
side on Agave 4.1's runtime (LiteSVM 0.14, the feature set mainnet has since 2026-12-10), over
every account a swap on BAYLA/SOL and BIG BRAIN/SOL reads, and over their reference pools
(PumpSwap and Raydium AMM v4), as mainnet held them at slot 482,219,461.

- `fixtures/snapshot.mjs` read those accounts (one `getMultipleAccounts` call, read only) into
  `fixtures/accounts/` and `fixtures/manifest.json`. Re-run it only to move the snapshot.
- `src/lib.rs` is the harness; `tests/fair_price.rs` the tests: the rule off is the deployed
  program to the byte; the keeper and pools with no reference swap as today; an aggregator's
  route at a fair price passes untouched; on a stale pool a swap gets the reference price and
  the rest stays in the pool; the limit per window and the depth ceiling; a swap must pass the
  reference its pool names; only the admin sets the rule; and the compute units.
- `tests/sdk_parity.rs`: the Jupiter SDK (`../jupiter-sdk`) quotes, with the rule on, exactly
  what the new build pays through a program (Jupiter's own kit always loads the deployed build,
  so its check runs here): both pools, fair and 10% stale each way; a venue the program has no
  reader for (3, Raydium CPMM in the first draft), refused by both; and the limit, refused by
  both at the same unit.

- `tests/rehearsal.rs` (plan step 3, `#[ignore]`d: it needs the venue programs): the attacker
  plays against the rule with the real outside venues running beside our pool, each swap through
  its own program: PumpSwap (with its fee program, the coin creator's vault and the accounts the
  published IDL leaves out) and Raydium AMM v4. Our pool is made 1%, 3% or 10% stale both ways
  (the reference moved, our pool not); the attacker swaps against us, pushes the reference to
  fake a price, splits into pieces, holds a fake across several windows, and closes every
  position on the outside pool before it counts. Each table prints the best net it found with
  the rule off and on; the coin's creator, who gets PumpSwap's creator fee back, is its own
  column. `FP_FACTOR` (millionths, default 1,000,000) sets the limit's factor.
  `fixtures/venues.mjs` reads the venue accounts (read only) into `fixtures/venues/` and the
  programs' ELFs into `fixtures/venues/programs/` (not committed: run it first).

On this trunk branch the base is trunk's own build without the rule (the sweep pack's
`7c4616cf...`, 652,736 bytes), named with `FP_BASE_SHA256=7c4616cf`.

Its own workspace, so the pool program's pinned workspace and lock never see it.

## Run (WSL Ubuntu)

Windows' App Control blocks freshly built test executables, so run it in WSL:

```bash
FP_BASE_SO=/path/to/cp_swap.ROLLBACK-3bc4fd2c.v3.mainnet.so bash run-wsl.sh             # deployed-source branch
FP_BASE_SO=/path/to/trunk-v3.so FP_BASE_SHA256=7c4616cf bash run-wsl.sh                 # trunk branch
```

`run-wsl.sh` builds cp-swap from this checkout as mainnet takes it (platform-tools v1.54,
`--arch v3`), builds `../tests/cpi-caller` the same way unless `FP_CPI_SO` names a build, then
runs the tests with `--test-threads=1 --nocapture` so the compute units print.

The rehearsal takes the same builds and fixtures (`FP_NEW_SO`, `FP_BASE_SO`, `FP_CPI_SO`,
`FP_FIXTURES`, as `run-wsl.sh` exports them) plus the venues:

```bash
node fixtures/venues.mjs                                         # once: the venues' programs and accounts
cargo test --test rehearsal -- --ignored --nocapture --test-threads=1
FP_FACTOR=500000 cargo test --test rehearsal a_fake_held_across_windows -- --ignored --nocapture
```
