# Vercel Serverless Function Budget — the 12-function cap NO LONGER APPLIES

> **LIFTED 2026-09-04.** The project moved to **Vercel Pro** (verified on the team billing
> page for `fomotsar-3237's projects`: "Pro Plan · Active", card on file). The 12-function
> Hobby cap this document was written around **is gone**. The paragraph below is kept as
> history because the consolidation it forced is still in the tree and still load-bearing —
> read it as "why the catchall exists", NOT as "why you cannot add a function".
>
> **What changes:** you are no longer one function from a failed deploy. A genuinely
> separate concern may now be its own `api/*.js` route.
>
> **What does NOT change, and why:** do not go back and split `api/aggregator.js` into
> eight per-provider functions. That consolidation is now a *design* choice rather than a
> forced one, and it is a good one — one gate, one origin allowlist, one rate limiter, one
> place where a provider's fee parameter is validated. Splitting it would multiply the
> surface where `partnerFeeBps` semantics can drift apart, which is a correctness problem
> the cap was never the real reason to avoid. Cheap to undo, expensive to get wrong.
>
> **The trap this document was becoming:** a constraint doc that outlives its constraint
> does not go quiet — it keeps being obeyed. This file had already talked one change into
> a catchall branch instead of a route, and would have kept doing so indefinitely. If you
> find a rule here that no longer binds, strike it in place like this rather than deleting
> it, so the next reader learns the shape of the decision and not just its conclusion.

**HISTORICAL — the constraint as it stood until 2026-09-04.** The Vercel project
(`tegridy-farms`, fomotsar-3237's projects) was on the
**Hobby plan**, which allows **at most 12 Serverless Functions per deployment**. Exceeding it
fails the deploy with:

> Build Failed — No more than 12 Serverless Functions can be added to a Deployment on the Hobby plan.

The *build* succeeds (vite/tsc compile fine); only the *deploy* step trips the cap. So a code-clean
PR can still show a Vercel `Error` purely from function count.

## Current state (counted in the tree, 2026-12-11): 18 functions

Vercel counts each top-level handler under `frontend/api/` (NOT `_lib/`, `__tests__/`, or
`_`-prefixed files). There is no cap any more (see the banner). This list is kept so that a new
route is a decision someone wrote down: `commerce-surface-parity` and `alerts-surface-parity`
fail when the tree has a function this list does not name. Add a new route here in the same
change. The 18:

1. `api/alchemy.js`
2. `api/etherscan.js`
3. `api/opensea.js`
4. `api/orderbook.js`
5. `api/supabase-proxy.js`
6. `api/analytics.js`
7. `api/solrpc.js`
8. `api/auth/me.js`
9. `api/auth/siwe.js`
10. `api/v1/index.js`
11. `api/aggregator.js`  ← **the catchall**
12. `api/launch-upload.js` (the Solana launch picture and details pin, daa77d3a)
13. `api/errors.js` (the client error-report sink, #466; stores nothing before 2026-10-16)
14. `api/cardano.js` (the Cardano chain reader: named Koios reads only, the key server-side, 2026-10-24)
15. `api/venue-volume-count.js` (the all-time volume count every five minutes, Vercel cron only; its own function for its 120-second limit, 2026-10-25)
16. `api/outside-prices.js` (every listed pool's outside price, answered from the stored list; it prices nothing itself since 2026-12-10, island answer twenty-four, 2026-11-01)
17. `api/outside-prices-run.js` (the paced Jupiter loop that fills that list every three to four minutes, Vercel cron only, one run at a time; its own function for its 90-second limit, 2026-12-10)
18. `api/vault-queue.js` (what the team's Solana vault has queued, decoded with its countdown, and who holds the four Solana programs: read once for everyone and kept at the edge, roadmap item 20, 2026-12-07. Its own function, not a `?resource=` branch, so the swap catchall's file is left alone)

## The catchall is load-bearing — do not split it

The 8 swap aggregators (odos, cow, lifi, kyber, openocean, paraswap, swapapi, jupiter) ALL route
through the single `api/aggregator.js` function via `vercel.json` rewrites
(`/api/odos/* → /api/aggregator?provider=odos&p=*`, etc.). This was commit `9c2b0db`
("consolidate 7 aggregator proxies → 1 catchall (Hobby plan 12-fn limit)"). Splitting it back into
per-provider functions would be 11 → 18 and break the deploy. **Keep it consolidated.**

## Before adding ANY new `api/*.js` route

> **STRUCK 2026-10-02.** The cap below was lifted on 2026-09-04 (see the banner). Today the
> rule is only: add the route to the current-state list above in the same change. The rule as
> it stood:

Count stays ≤ 12. At 11 today, you have room for exactly 1 more standalone route. Past that, either:
- consolidate (route multiple paths through one `[...catchall].js` handler + a `vercel.json` rewrite), or
- upgrade to Vercel Pro (removes the cap — a billing decision).

## `?resource=` branches on the catchall — zero function cost

Small, low-traffic first-party resources live on the catchall behind a `?resource=` branch
and a LAZY dynamic import, so the swap hot path never loads them and the function count is
unchanged. Each branch MUST sit above the `const provider` line in `api/aggregator.js` — a
`?resource=` call carries no provider, so a branch placed after it never runs and falls
into the 404.

| `?resource=` | Module | What it is |
|---|---|---|
| `launcher-outcomes` | `_lib/launcher-outcomes.js` | LaunchExplorer market + chain stats |
| `launch-radar` | `_lib/launch-radar.js` | Market-wide GeckoTerminal `new_pools` |
| `pool-market` | `_lib/pool-market.js` | ONE pool's market facts for the bungalow strip. Exists for its `s-maxage`, not for the proxying — the browser read the same keyless host directly before, and a proxy without the cache header would be WORSE (one origin IP instead of each visitor's own budget). Do not remove the header |
| `gecko-read` | `_lib/gecko-read.js` | `pool-market`'s sibling for the SEVEN read shapes the browser still issued to api.geckoterminal.com directly — trades, candles, `pools/multi`, the two list views, a token's pools, the display price. Exists for the same `s-maxage`: 46 of 64 prod routes logged a failed GeckoTerminal read, and it was the keyless per-IP RATE LIMIT, not CORS. A bare proxy would be WORSE (one egress IP instead of each visitor's own budget) — do not remove the header. Unlike `pool-market` it forwards 404 and 429 VERBATIM, because three readers branch on those exact codes |
| `launch-cohort` | `_lib/launch-cohort.js` | Airlock `Create` enumeration |
| `curve-birth` | `_lib/evm-birth.js` | ONE Memetics Curve launch's birth transaction (its `LaunchCreated` log), from keyless Blockscout on Ethereum and Base and the Robinhood RPC in 10,000,000-block windows. A HINT only: the browser reads that receipt and checks every log before it shows the maker's create-buy |
| `doppler-birth` | `_lib/evm-birth.js` | ONE Doppler token's birth transaction (its own first mint, a `Transfer` from the zero address) from keyless `eth.blockscout.com`, for the maker's allocation and lock on `/launch/:token`. Same hint rule |
| `eas-attested` | `_lib/eas-attested.js` | ONE token's EAS `Attested` logs under the Fact Sheet disclosure schema (the only schema it accepts), from keyless `eth.blockscout.com`, for the attestation line on `/launch/:token`. Same hint rule: the browser re-reads each uid with `getAttestation` |
| `heat` | `_lib/heat.js` | Jungle Bay Island held-time oracle (CORS-forced, not an optimisation) |
| `torches` | `_lib/torches.js` | Jungle Bay Island's torches, season, fire total and flame count in one call, for each room's torch line and the home's strip. CORS-forced like `heat`; forwards only the fields those surfaces paint, and an unread part is null, never a zero |
| `births` | `_lib/births.js` | HMAC-signed birth notify to the island's enrollment socket |
| `record` | `_lib/record.js` | A token's birth certificate as JSON, derived from chain on read |
| `alerts` | `_lib/alerts.js` | Per-wallet alert-rule CRUD under RLS (the user's own SIWE JWT is forwarded to PostgREST) |
| `referrals` | `_lib/referrals.js` | Short-code store for `/?r=code` referral links: one code in, at most one wallet out |
| `commerce` | `_lib/commerce.js` | Merchant invoice store + settlement record behind `/checkout`: one id in, one invoice out. OPTIONAL short-link enrichment only — the signed `#i=` payment link is verified in the buyer's browser and needs none of it, so this resource is not on the path that moves money |
| `pools` | `_lib/pool-index.js` | The Solana pool index behind `/api/pools` (a rewrite): filtered `getProgramAccounts` scans of the cp-swap program, one per pairing coin (SOL, USDC and the island's five coins: seven for an ordinary token) for a token and one for an LP mint, cached 30 s, ADDRESSES ONLY. The browser reads and checks every address itself, so this can at worst leave a pool out; it exists so `/api/solrpc` never has to allow a program scan |
| `bot-link` | `_lib/botLink.js` | Telegram chat ↔ wallet binding: the bot's only server surface, and the reason it never holds a key |
| `venue-volume` | `_lib/venueVolume.js` | The home page's all-time volume: the `venue_volume` rows (migration 028) that `.github/workflows/venue-volume.yml` adds to every hour, summed. Exists for its `s-maxage`: the edge answers, so a visitor costs nothing. Says "unread" for a source never counted and "behind" for a late or failing one, never a partial sum as current |

> **`airdrop` REMOVED 2026-10-30.** The hosted airdrop claim-list store (`_lib/airdrop.js`)
> served only the `/airdrop` page, which #1043 removed after #1041 deleted `AirdropFactory`.
> Its branch, its module and the browser's tree builder (`src/lib/merkle/`) are gone; git
> keeps them. Its two Supabase tables, `airdrop_manifests` and `airdrop_manifest_entries`
> (migration 018), are now read and written by nothing. They were not dropped. Its rule
> still stands for any store that comes back: a recipient list is a wallet-targeting
> database, so no endpoint returns one.

`alerts` is CRUD only and cannot ever be the evaluator: a serverless function runs only
when something calls it, so nothing here can watch a rule while the user's tab is shut.
Rules are evaluated in the browser, and the response's `delivery` block says so — do not
"fix" this by adding a cron that pretends to be the F9 worker.

`referrals` is the first resource here whose ABSENT capability is the point. It has no
endpoint that returns more than one row: the single public read is service-role with a
pinned `code=eq.<one code>&limit=1` filter, shape-pinned by
`api/__tests__/referrals-surface-parity.test.js`. A wider read would be a downloadable
list of every referrer's wallet, a wallet-targeting database. It is also NOT the
referral ledger: earnings, referee counts and claimable balances are ReferralSplitter's
on-chain state and are never mirrored into the table. Note that this resource being
entirely absent degrades to a WORKING feature rather than a broken one — `/?ref=0x…`
links resolve in the browser with no server, and the share surface mints those by default.

`bot-link` is the second resource here whose ABSENT capability is the design. It has no
endpoint that binds a chat to a wallet on the bot's say-so: the bot's HMAC credential can
mint a pending code, read ONE chat's state, and destroy a binding, and the only path that
attaches a wallet is a browser call carrying that wallet's own SIWE cookie. It also has no
endpoint that returns a second row and no field, in either direction, that carries key
material — `api/__tests__/bot-noncustodial.test.js` pins that across this file, the bot
service and migration 020. The bot process itself is NOT hosted on Vercel and must not be:
it is a long-running poller, the wrong shape for a function, and there is no twelfth slot
for it. See `bot/DEPLOY.md`.

`commerce` is the third resource here whose ABSENT capabilities are the design. It is
**not custodial and structurally cannot become so**: no key is held, derived or accepted
anywhere on the checkout path, and both legs of a payment are signed by the buyer in their
own wallet with the merchant as the direct recipient. It is **not an oracle** — a settlement
row is written `verification: "client-reported"` from a hardcoded literal, never from the
request body, because nothing in that file reads a receipt and nothing that has not read one
may write a word that means it did. It is **not a directory**: the single public read is
service-role with a pinned `id=eq.<one id>&limit=1` filter and an explicit column list (which
excludes `webhook_url`), shape-pinned by `api/__tests__/commerce-surface-parity.test.js`, for
the same reason `referrals` has no referrer roster — a
listable invoice table is a downloadable ledger of who sells what to whom for how much.

Its webhook is ONE inline POST inside the settle request, HMAC-signed, `redirect: "manual"`,
3s timeout, response read to a 4 KB cap and discarded. `retries: "none"` is the policy, not a
placeholder: same constraint as `alerts` above — a serverless function runs only when
something calls it, so there is nothing here to schedule a second attempt. Do not "fix" this
with a cron that pretends to be a delivery queue. Without `COMMERCE_WEBHOOK_SECRET` no
callback is attempted at all, because an unsigned webhook is one anybody could forge and a
forged one tells a merchant a payment landed that did not.

`births` is server-side for the same reason `heat` is not an optimisation: it holds the
shared signing secret, and a signature the browser could produce is one anybody could
produce.

`record` is reached through a **rewrite**, not by callers naming `?resource=`:
`/record/:chain/:ca.json` is the stable URL the island stores at enrollment. That rewrite
is load-bearing — the SPA fallback `/((?!api/).*)` only excludes `api/…`, so without it
`/record/…` answers **200 with the app shell**, forever, and a health check on `res.ok`
would call it healthy.

## Known offenders / watch-list
- **PR #25** (stale 72-file UX push) adds `api/indexer.js` → would be the 12th function, spending the
  last slot exactly. It no longer leaves headroom behind it, which is another reason that PR needs a
  rebuild rather than a blind merge.
- **Dependabot preview deploys** occasionally show Vercel `Error` from build-cache replaying an
  older (larger) function set — transient, does not affect production. (This line said
  "production `main`" until 2026-09-10; the Vercel Production Branch was repointed to
  `mvp-launch` — see [`docs/DEPLOY_RUNBOOK.md`](../../docs/DEPLOY_RUNBOOK.md). A preview
  build's cache still cannot reach whatever branch production is on, so the conclusion is
  unchanged.)
