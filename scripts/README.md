# scripts/

Root tools for CI, releases and operations. Everything here reads; none of it holds a key or
sends a transaction. The site's own tools (the address registry check, the monitors' jobs, the
price keeper) live in [`frontend/scripts/`](../frontend/scripts/).

## Checks CI runs

| Script | What it proves |
|---|---|
| `check-test-slice-coverage.mjs` | Every contract test belongs to one of the slices Contracts CI runs, so no test is silently skipped |
| `check-interface-selectors.mjs` | No Solidity interface declares a function the contract behind it does not have |
| `check-v2-provenance.mjs` | The Uniswap V2 and StakingRewards copies differ from their pinned upstreams only by the recorded diffs ([`contracts/provenance/`](../contracts/provenance/)) |
| `verify-ladder-builds.mjs` | Every EVM ladder pool the site lists runs the fixed `LighthouseLadder` build |
| `verify-program-constants.mjs` | Which public keys are compiled into a Solana program binary |
| `verify-ownership.mjs` | Who owns every privileged role on the EVM contracts, read back from the chain |
| `predeploy-check.mjs` | The working tree is clean and on the right commit before a deploy, because Vercel's CLI deploys the working tree |
| `pull-caller-credit.mjs` | How much swap fee is waiting in `ReferralSplitter`, and the exact command anyone can run to move it on |
| `lib/` | Shared helpers: coverage merging and URL redaction, each with its test |

## Operator tools

| Path | What it is |
|---|---|
| `ci/` | Run the CI gates locally before a push (`local-gates.sh`), a secret scan over a commit range (`gitleaks-range.sh`), and the self-hosted runner's set-up |
| `git-hosting/` | The repository's mirrors and backups: remotes, the GitLab mirror, backup bundles |
| `ops/` | Scheduled jobs on the operator's machine: the encrypted database backup, its restore check, and pulling the backups GitHub holds |
| `monitoring/` | `venueHealth.mjs` and `arbPauseConsumer.mjs`, run by the monitor workflows |
| `oneshot-guard.mjs` | A pre-flight and read-back for setters that can succeed only once |
| `exotic-toweli-fork-rehearsal.mjs` | A fork rehearsal that gates token/TOWELI launches on the Doppler rail |
| `render-og-png.mjs` | Turns `docs/banner.svg` into the link-preview image `frontend/public/og.png` |
| `city-render/` | The Blender scripts that make the `/city` picture ([its README](city-render/README.md)) |
| `diff-addresses.ts` | An older read-only helper that compares deployed addresses with the site's constants |

## Rules

- A script that checks the chain says "could not read" when a read fails. It never reports a
  failed read as a pass.
- Nothing here takes a private key. Deploys, upgrades and Safe transactions are the owner's,
  from the runbooks in [`docs/`](../docs/).
