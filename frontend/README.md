# frontend: the site and its API

The memetics.finance website and the serverless API behind it. The whole project is described
in the [root README](../README.md); this page is for someone about to change the site.

## What it is built with

- **Vite 8, React 19 and TypeScript**, with Tailwind 4 and React Router 7.
- **wagmi and viem** for Ethereum, Base, Robinhood Chain and HyperEVM.
- **@solana/web3.js and the Solana wallet adapter** for Solana.
- **A CIP-30 connector of our own** for Cardano wallets.
- **Vitest** for unit tests and **Playwright** for browser tests.
- **Vercel** for hosting. Everything under `api/` is a Vercel serverless function.

## Run it

Node 24 (see `../.nvmrc`).

```bash
cp .env.example .env   # set VITE_WALLETCONNECT_PROJECT_ID and an RPC
npm ci --ignore-scripts
npm run dev
```

## Check a change the way CI does

```bash
npm run lint
npx tsc -b --noEmit    # -b matters: plain tsc checks zero files
npm test               # vitest
npm run build
npx playwright install --with-deps chromium webkit
npx playwright test    # browser tests, on a preview of the build
```

Two more browser suites run on their own:

- `npm run e2e` starts a fork of Ethereum with anvil and walks the money paths against it.
- `npm run e2e:solana` runs the Solana pages against a local validator loaded with our own
  programs. It needs Linux or WSL.

## Where things are

```
src/pages/        one file per page; the routes are in src/App.tsx
src/components/   shared parts of pages
src/lib/          everything that is not a component: chains, fees, quotes, wallets, copy
src/hooks/        React hooks
src/nakamigos/    the NFT marketplace
api/              serverless functions (the budget and the list: api/SERVERLESS_BUDGET.md)
e2e/              browser tests CI runs on every change
e2e-solana/       browser tests against a local Solana validator
e2e-prod/         a read-only sweep of the live site, run by hand
scripts/          the address registry (addresses.json), its chain check, and ops tools
supabase/         database migrations and the restore runbook
public/           static files, art included
```

## Rules a change is held to

- **Every address lives in one place.** `scripts/addresses.json` is the registry, checked
  against the chains every day. The site reads addresses from `src/lib/constants.ts` and the
  chain files under `src/lib/`, never from a string typed into a component.
- **A change a visitor can see adds one plain line to `../CHANGELOG.md`**, or the pull request
  says "No changelog:" and why.
- **Words are budgeted.** Each page has a word ceiling and an exact count of em dashes
  (`e2e/word-budget.spec.ts`, `e2e/em-dash-zero.spec.ts`). Both only come down.
- **Install with `--ignore-scripts`**, and add no npm lifecycle hook (`pre*` or `post*`): CI
  refuses them.
- **A production build checks the Solana fee settings** and stops if the fee owner is not the
  venue's vault (`solanaFeeGuardPlugin.ts`).

## Deploy

A merge to `mvp-launch` deploys this folder to production on Vercel within minutes. Deploying
any other way needs the owner's go: see [`../docs/DEPLOY_RUNBOOK.md`](../docs/DEPLOY_RUNBOOK.md).
