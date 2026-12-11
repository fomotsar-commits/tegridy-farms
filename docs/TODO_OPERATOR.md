# The remaining work — everything left, and exactly how to do it

> ### ▶ [**Jump to START HERE**](#-start-here--everything-left-in-the-order-it-should-happen)
>
> The dependency spine, the operator critical path in unblocking order, and the three things an agent
> can finish alone — each written out step by step. Everything below it is the detail behind those. **If you read one section, read
> that one.**

**Written 2026-08-21. Last revised 2026-08-24.** This is the single canonical to-do list.
Everything that could be built without you has been built, tested, and pushed. What follows needs a
key, a credential, a payment, a signature, or a decision — plus a short tail of code work that is
blocked on one of those.

**What changed in the 2026-08-22 revision:** an active address-poisoning warning (read it before you
paste any Solana address); §0.4, the 8.47 SOL released by the program closes and still unreconciled;
Decision 1, whether the Solana own venue restarts at all now that both program ids are permanently
spent; and **"What is running or waiting on me" expanded from three bullets to the real ordered
queue**, with every count re-verified against the tree rather than carried forward. Five things
closed out at the bottom.

**Scope note.** This file is the *curated* list: what unlocks the most, in the order worth doing it.
The exhaustive inventory is [`EVERYTHING_LEFT_2026_08_15.md`](EVERYTHING_LEFT_2026_08_15.md) — 211
items, last reconciled 2026-08-19. Where the two disagree, this file is newer; where this file is
silent, that one is not empty.

**How to read this.** Items are ordered by *unlock per minute you spend*, not by size. Each has
what to run, what you should see, and what a mismatch means. If a "you should see" does not match,
stop and say so — a surprise is information.

---

## ✅ 2026-11-28: community pairing coins, phase 1 (PR #1245): merged and live, nothing for you to do

On 2026-11-28 you chose to merge #1245 without asking the island first ("Skip the island: merge"), so
the island message is no longer needed. It merged on 2026-11-29 at 00:16 UTC (`e4edcc383`) after every
check passed, and Vercel deployed it.

Read live after the deploy (2026-11-29, 00:21 UTC): the total value read every Solana pool (35, none
left out, every island coin over the $5,000 bar). The BAYLA bar read 12,371,842 of ours against
62,844,513 in her pump.fun pool, about 20%. A shared `/pools?priced=<BAYLA's address>` link opened on
"Priced in BAYLA" at phone size, with her whole address, "Every pool", the earn line once and the oldest
pool first.

Your answers stand: taxed-coin pools stay open (your 2026-10-29 ruling, #1053), the $5,000 bar, 120
pool lookups a minute per visitor, and the leak line in the Rates card's closed Details.

**Money leak, live and tiny.** Our SOL/GROYPER pool `9wNsvpuV94Jc8BaSk25SHahzmrDs8DKqgVMm1AjeGVnQ`
holds GROYPER, which takes 3% of every transfer, so collecting the venue's GROYPER-side cut pays 3% to
GROYPER's fee authority `5KXDF6QnqhBj72hDtJNkkpFaQVUfbFXNybMsp3DiK6tD`, which can raise the fee to
100%. On 2026-11-28 that was about 1 cent. New pools of such coins stay open, so a bigger one can appear.

**Later, not now:** phase 2 adds up to three outside coins as pairing coins, each only with its own
ruling from you.

## 🔴 2026-12-10: LP rewards drip every second on range pools, from the LP fund (the range repair first; nothing sent)

On 2026-12-10 you asked for LP rewards to drip the way BAYLA staking does, from a public address
anyone can fund, with you choosing which pool gets them. You picked range pools: the range program
already drips a reward every second to the positions whose range covers the price. Solana's clock
counts whole seconds, so every second is as fine as it goes; BAYLA staking drips the same way.

**How the money moves.** Anyone sends coins to the LP fund, vault 2:
`9bxWHLtNnfXDU6c6yeGfrgrBwh2jWxFe8tpLpVUqBsMk`. You pick a range pool, a coin, an amount and 7 to 90
days. One vault proposal pays the whole round from the LP fund into that pool's own reward account.
From the start hour the pool drips it every second, split by in-range liquidity, and each LP takes
theirs with Collect. The venue takes no cut. While nobody's range covers the price, nothing drips,
and that part goes back to the LP fund after the round. The LP fund has no monthly claim lists any
more; the staker fund keeps them.

**Before the first round: the range repair.** The range program on mainnet is still the build of
2026-11-04, so nobody can start a reward yet. The refreshed pack is
`C:\Users\jimbo\solana-launch-release-2026-09-26\range-pools-fix-upgrade-2026-12` (it replaces the
November pack below). It upgrades the program, makes the operation account with the LP fund named
as its one operator, and switches pool `4J7NdmixFWodSnjGvE6yUrnV5PkP5bdWpbBggvDnKQpr` (SOL/BAYLA)
to the setting the audit asked for. Its `START-HERE.md` is the paper; every proposal waits 48 hours.

> **⛔ STOP: the repair cannot run yet. Send no SOL for it.** Since 2026-12-10 21:33 UTC (slot
> 479,952,000) Solana refuses to install or upgrade a program built in the older format (rule
> SIMD-0500). Every program file we have prepared is in that format: this repair, the fee sweep and
> the ladder's add-and-combine. Programs already live keep running. The range program must first be
> built again in the newer format, checked, and its fingerprint put in the pack. Until then no
> reward round can start.

**Each round (about 15 minutes, plus the 48-hour lock):**

1. Send the coin to the LP fund, and once, 0.01 SOL: each new reward coin on a pool needs about
   0.00077 SOL of rent for its reward account (at the rent of 2026-12-11), paid by the fund. Paste the address from the Rewards
   page and compare every character.
2. `node frontend/scripts/lp-reward-round.mjs status --pool <pool>` shows what the pool drips now.
3. `node frontend/scripts/lp-reward-round.mjs start --pool <pool> --mint <coin> --amount <whole coins> --days <7 to 90> --keypair <member's wallet file>`.
   It only tests, as the LP fund, and prints the round: the amount, a day's drip, the start and end.
   The start is 72 hours out by default (`--from 2026-12-20T13:00:00Z` to choose a whole UTC hour).
   If the coin already drips on that pool, it adds the days at the same speed instead.
4. Tell the island before the proposal opens: LPs will see the round on the range page.
5. The same command with `--broadcast` opens the proposal and prints its number. In the Squads app,
   read back "proposal #N" before every press; both members approve. It can run 48 hours later,
   and must run before the start hour, or the chain refuses it; then open a new one.
6. After the round ends: `node frontend/scripts/lp-reward-round.mjs reclaim --pool <pool> --mint <coin> --keypair <member's wallet file>`,
   then with `--broadcast`, sends what nobody earned back to the LP fund.

**What it refuses, and why.** A round shorter than 7 days or longer than 90 (the program's limits);
a start too soon to clear the lock; a coin that takes a fee on every transfer; a fourth coin on one
pool (a pool holds 3, and a coin's place never frees up); changing a round before it has started
(the program would charge the whole round twice); and any reward someone other than the LP fund
started.

**The 22 BAYLA/SOL LPs** are in the standard pool, which has no drip. To earn a round on the
SOL/BAYLA range pool they open a range position there.

## 🔴 2026-12-09: the public reward funds (four steps once, then one sitting a month; nothing sent)

On 2026-12-09 you asked for the reward pool's address to be public so anyone can fund it with any
coin, for a second public address for LP rewards, and for both to actually reach stakers and LPs.
Your rulings that day are in `REWARD-FUNDS-2026-12-09.md` (OneDrive checkout, not in git).

**What it is.** Two vaults of the team multisig `EVGSnRZFWqjCaWR7z2xKbSXnuddY8upevEQK5HFmj6NK`,
the same two signers and 48-hour lock as the treasury (vault 0):

- Staker fund, vault 1: `DJzJnSdybNQEBmrKJC17zJ4RJ7rHbXoznyrxwrhwDHqk`
- LP fund, vault 2: `9bxWHLtNnfXDU6c6yeGfrgrBwh2jWxFe8tpLpVUqBsMk`

The site's Rewards tab under Earn (/rewards) shows both. Every hour a GitHub job records who holds what in every pool
(table `reward_fund_snapshots`). Each month you build the staker fund's claim lists from the
records and what it holds, and pay them through Jito's claim program, which nobody can change. The
LP fund is paid by range-pool reward rounds instead (the 2026-12-10 section above). Agents never
send any of it.

**Once, before the pull request merges:**

1. From Phantom, send 0.01 SOL to each fund address above. Paste each one from this page and
   compare every character. Until then neither address exists on chain, the registry's daily chain
   read is red on both, and the funds cannot pay SOL out (each must keep 0.00089 SOL).
2. In the Supabase SQL editor, run `frontend/supabase/migrations/035_reward_fund_snapshots.sql`. It
   is safe to run twice.
3. Tell the island. Merging puts the page on Earn's tab strip (your word, 2026-12-09), so BAYLA
   stakers will see the staker fund from that moment.
4. Merge. Then Actions > "Reward Funds Record" > Run workflow, once: it must go green and say
   "recorded". It runs by itself every hour from then on.

**Each month, from the 1st (about 30 minutes, plus the 48-hour lock):**

1. `node frontend/scripts/reward-funds-build.mjs --period YYYY-MM` (last month). It sends nothing:
   it writes the lists under `frontend/public/reward-funds/` and prints every coin, what it pays and
   to how many wallets, or why it waits.
2. `node frontend/scripts/reward-funds-payout.mjs create --period YYYY-MM --keypair <wallet file>`.
   It only tests. Add `--broadcast` to create the lists. The wallet pays about 0.005 SOL a list, kept
   in the list's own accounts, and hands each list to its fund in the same transaction.
3. Commit the month's files and merge them, so the site shows the claims.
4. `... propose --period YYYY-MM --keypair <member's wallet file>`, then with `--broadcast`. It
   prints each proposal's number and what it does. In the Squads app, read back "proposal #N" before
   every press; both members approve; each can run after 48 hours. BAYLA goes in two proposals: run
   step 1 before step 2. If it says BAYLA is NOT proposed, the staking pool's rules would refuse it
   that day; it stays in the fund for next month.
5. `... status --period YYYY-MM` shows each list funded. Then `... confirm --period YYYY-MM`
   (with `--ladder-signature <step 2's transaction>` when BAYLA was paid), and commit the ledger it
   writes. The next month cannot be built until this is done.

A list unclaimed after 182 days can be sent back to its fund by anyone:
`... clawback --period YYYY-MM --keypair <any wallet file>`.

**Still open.** `propose` needs a member's wallet as a key file. If both members sign only in
Phantom or a Ledger, a session can turn the proposals into a pack the way earlier vault batches were
made.

## 🔴 2026-11-28: our two Solana programs' names on Solscan (one sitting, about 10 minutes; the pack is ready, nothing sent)

On 2026-11-27 you asked for our pool swaps to stop showing up with no name on Solscan. On
2026-11-28 you asked for it on this list. Your paper is `START-HERE.md` in
`C:\Users\jimbo\OneDrive\Desktop\tegriddy farms\IDL-PUBLISH-2026-11-27` (on this PC only, not in
git).

**Not done yet (read on mainnet 2026-11-28 07:09 UTC).** Both programs' list spots are still empty,
and the paying wallet holds 0.057 SOL.

**What it is.** Solscan can't read our pool program, so it names our swaps after something else in
the same transaction: "Raydium", pump.fun's "AMM", or the price robot's safety check. The pack
publishes each program's instruction list (its "IDL") at the one address Solscan reads it from: the
pool program `EKS4C6xvV9A5DMWaWtVnFvi7ru78EhqRAoddEMpQ2BtT` as `memetics_amm`, and the launch
program `64WBTeNcrSHfmBpiqymyifW6FUNNLvJcuiqF9rXmz4q2` as `memetics_launch`. Each list is read
back, then handed to the vault `GRMtSxgseKdesExU1BQ22abEspTXV55UPcLaHCd18osd`, which already
controls both programs. No vault proposal and no 48-hour wait. Nothing about swaps, prices, fees or
pools changes: the programs never read these lists.

**Why it is red.** Until it runs, anyone can claim either spot first and then decide what Solscan
shows for our swaps. A simulation on real mainnet state (2026-11-27, nothing sent) showed an outside
arbitrage wallet could do it.

**The SOL.** The BAYLA deployer `Fu7mNAv67sRbKynEp7gpPLaaEGHcE2R5Sq89AMTEtTb6` pays about 0.18 SOL.
About 0.179 SOL of it is rent that stays inside the two list accounts (it comes back only if the
vault ever closes a list); network fees come to under 0.001 SOL. **Send it 0.2 SOL.** No venue,
treasury or pool money is touched.

1. From Phantom, send 0.2 SOL to `Fu7mNAv67sRbKynEp7gpPLaaEGHcE2R5Sq89AMTEtTb6`. Paste it from this
   page, never from a wallet's history, and compare the whole address.
2. Double-click `1-DRYRUN.cmd`. It sends nothing, and must end with `PREFLIGHT PASS`.
3. Double-click `2-SEND.cmd` and type `SEND`. It takes a few minutes and ends with `ALL DONE.`
   Every stop starts with `STOP:` and says what to do; the paper's table covers each one. If it says
   **someone else holds this list's spot**, send nothing more and tell a session.
4. A session reads both lists back from the chain and checks Solscan.
5. Send the note in `SOLSCAN-MESSAGE.md` to Solscan, through the X, Telegram or Discord links on
   solscan.io itself, so their team puts "Memetics AMM" in front of our swaps. 🚨 Anyone in a DM who
   asks for SOL or a "listing fee" for this is a scammer.

**After the fee-sweep upgrade below executes**, the pool list needs one refresh to name
`sweep_fees` and the other new instructions. Because the vault holds the list, that refresh is a
vault proposal.

## 🔴 2026-11-26: the fee sweep, so the venue's fees reach the vault by themselves (two sittings; the pack is ready, nothing sent)

Your word on 2026-11-15: "all funds for the venue land in the treasury". On 2026-11-24 and again
on 2026-11-26 you asked for it on this list. Your paper is `START-HERE.md` in
`C:\Users\jimbo\solana-launch-release-2026-09-26\pool-sweep-fees-upgrade-2026-11`.

**Not done yet (read on mainnet 2026-11-26 03:15 UTC).** The vault's newest proposal is still #35,
the upgrade of 2026-11-17. The pool program has not changed since then (last deploy slot
470,581,826), and its account is still 725,221 bytes, too small for this build.

**What it is.** One vault proposal: upgrade the pool program to `4082fcfb…` (749,000 bytes), the
build of pull requests #1309 (merged 2026-11-21, `c6332412f`) and #1321 (merged 2026-11-27,
`566da5ee7`; your word on 2026-11-26: "Yes, include it"). The program is enlarged by 23,824 bytes
first. Everything #35 installed stays: the swap guard, the fee rules, the price robot's free
swaps. New: anyone may call `sweep_fees`, which moves the venue's share of a pool's fees (10.4% of
each trade fee) to the vault's own accounts, and the island's share (5.6%) to the Workshop's own
accounts. Nobody can point a share anywhere else. The caller pays 5,000 lamports a sweep. About
$14.25 of the venue's and $7.29 of the island's shares were waiting on 2026-11-20. It also carries
#1248's fixes (the keeper can resign, a fee setting can charge at most 1 SOL to open a pool), and
#1321's: a pool's price record can no longer be set by sending coins straight into the pool. The
price a trade gets does not change.

**The SOL.** The paying wallet `CqcVvaMvesrSKrUSbqBqr9mLjKLJuYqhaXg1gXpR41cg` needs 3.931 SOL at
its peak: 0.1210 SOL locked in the program for good (the enlarge), 3.806 SOL parked for the upload
and returned to it when the upgrade executes, and about 0.004 SOL of network fees. It held 3.692 SOL
on 2026-11-26, and that day you chose to send 3.68 SOL of it to the price robot
`9WAugU3g3YECwuEuoPy3NEH5Co475fHATGdjr2dy2Fcz`. After that send, it holds 0.0124: **send the paying
wallet 3.93 SOL** (not the paper's 0.25). Member A `5QHzAqbGk3W8qGRBHCMyWjhLXf8YJcs3yPEh14Ymcwgz` needs
**0.01 SOL**. Step 2's check prints what each still lacks: trust it over these figures.

**Sitting 1, about an hour:** the paper's steps 1 to 13. One `REFUSED` line is expected in step 2,
about your own #30. Do not execute #30 between step 11 and step 14. Never approve or execute any of
it in the Squads app, and read back the proposal number on the page before every press (the next
one is #36 unless another proposal takes it first).

**Sitting 2, 48 hours after member B's approval:** steps 14 to 19. Step 15's first line must name
`4082fcfb`. Step 18 is the site's release the same day: a session opens it, you merge it.

**Only after both sittings AND your merge of pull request #1316** (the daily job's own fix, a
draft): switch the daily sweep on. Send about 0.05 SOL to its gas wallet
`58vdJy9DfMBow7wChdTgAjb1JBNpJFoXy7P33S8gYvJn`, add its key as the GitHub secret
`VENUE_SWEEPER_KEYPAIR`, run the job once by hand without "live" and read its summary with a
session, then set `VENUE_SWEEP_LIVE` to `true`. Until then keep `VENUE_SWEEP_LIVE` off, and make no
change of the venue's owner (`update_amm_config` param 3).

**If draft pull request #1321 merges first**, it changes this build's bytes: the pack must be
remade before Sitting 1.

## 🔴 2026-11-14: the robot's zero fee, sitting 2 (from 2026-11-16 05:14 UTC)

Your word on 2026-11-11: "charge 0 fees for our bot". Sitting 1 is done: on 2026-11-14 you
proposed two vault proposals and both members approved them. Your paper is `START-HERE.md` in
`C:\Users\jimbo\solana-launch-release-2026-09-26\pool-keeper-fee-upgrade-2026-11`.

**The numbers are the other way round from the paper.** Read the number on the page before
every press.
- **#35 upgrades the pool program** to `9f0150e3…` (715,224 bytes, trunk's merge `c24947dfb` of
  pull request #1198). Executable from **2026-11-16 05:13:35 UTC**. The paper calls this #34.
- **#34 names the price robot as keeper on both fee settings** (wallet
  `9WAugU3g3YECwuEuoPy3NEH5Co475fHATGdjr2dy2Fcz`). Executable from **2026-11-16 05:13:59 UTC**.
  The paper calls this #35.

From then on the robot's own swaps in our pools pay no trade fee and no creator fee, so those
trades earn the pools' LPs, the venue and the island nothing. Everyone else pays as before.

**Sitting 2:** the paper's steps 13 to 18, with the numbers above. Execute #35, run step 14's
check, then execute #34 and run step 17's check. Then a session fills in the website release
below and asks you to merge it. (The paper merges the site between the two executes. Merging
after both keeps the site from naming the robot as keeper before #34 has run.) The robot keeps paying until a session switches it to
`KEEPER_FREE_SWAPS=yes`, on your "Yes, go live".

**The website release.** Branch `release/keeper-fee-site`, a draft pull request. It names the
new build everywhere the site and the registry name the pool program, and the lines a visitor
reads about who pays the fees name the robot. It must not merge before #35 executes: the
registry's chain check and `poolProgramUpgradeRecord.test.ts` are red until then, on purpose.
After the execute a session fills the four rows of `MAINNET_RUNBOOK.md` section 4b from
`node frontend/scripts/solana-localnet/read-upgrade-record.mjs`, files the parked changelog
line under that day, and asks you to merge. Once #35 has executed, trunk's own chain check is
red until this merges.

## ⛔ 2026-11-14: the range program's fixes, and the operation account rewards need (REPLACED 2026-12-10: use the refreshed pack above)

This pack is out of date: it expects no range pool and proposal #36, and it names no operator. The
2026-12-10 section's pack replaces it. Kept below for the record.

Nothing has been sent on mainnet. Your paper is `START-HERE.md` in
`C:\Users\jimbo\solana-launch-release-2026-09-26\range-pools-fix-upgrade-2026-11`.

**Why now.** The audit of 2026-11-14 found that mainnet's range program is still the build of
2026-11-04 (`1e896e1e…`). The fixes of 2026-11-03 are on trunk and were never deployed. No range
pool exists yet, so shipping them before the first one opens touches nobody's money. Range rewards
and Collect (#1224) are live on the site, but no reward can run until the vault makes the
operation account, and on today's build that account would let a pool's opener start a reward.

**What it is.** Two vault proposals, signed in one sitting so their 48 hours run together.
- **#36 upgrades the range program** to `d627cf99…` (1,375,384 bytes, smaller than today's, so no
  enlarge). A pool's opener can no longer start a reward, a new pool takes no limit order until the
  vault switches them on, and seven instructions are gone. Opening a pool still pays the vault 0.5 SOL.
- **#37 makes the operation account**, empty: no operator, no listed coin. It is pre-staged: the page
  executes it only after #36. The vault pays its 0.0186 SOL rent itself.

**Rehearsed.** On 2026-11-14 the whole paper ran on a private copy of mainnet: 176 of 176 checks
passed, among them a stranger really starting a reward when the operation account came first (the
hole), and the chain refusing it after the upgrade. `evidence\REPORT.md` in the pack has the details.

**Sitting 1, about 45 minutes:** send 7.00 SOL to the paying wallet
`CqcVvaMvesrSKrUSbqBqr9mLjKLJuYqhaXg1gXpR41cg` (6.99 of it is parked for the upload and comes back
when #36 executes), 0.02 SOL to member A and 0.01 SOL to the vault, then steps 1 to 12 of the paper.
One `REFUSED` line is expected in step 3, about your own #30. Do not execute #30 between step 10 and
step 11.

**Sitting 2, 48 hours after member B's approvals:** steps 13 to 17. Execute #36, run its check,
execute #37, run its check.

**The website needs no release for this.** It reads each pool's status bit by bit and was built
against the new build's source. The one site change, the Risks line about changing a running reward,
is pull request #1242.

**After it: the first reward** is its own vault proposal, once a pool exists. Tell a session the
pool, the coin, the amount and the dates; the vault must hold that coin, and it pays the whole reward
up front. Positions in range share it; the venue takes no cut.

## ✅ 2026-11-10: the pool program upgrade with the swap guard (done: #32 and #33 executed 2026-11-14)

Pull request #1177 merged on 2026-11-10. #32 executed on 2026-11-14 (its record is in
`MAINNET_RUNBOOK.md` section 4b), and on mainnet the guard reads on for both fee settings
(finalized slot 469,212,932). What follows is the plan as it was written. Your paper is
`START-HERE.md` in `C:\Users\jimbo\solana-launch-release-2026-09-26\pool-swap-guard-upgrade-2026-11`.

**What it is.** Two vault proposals, signed in one sitting so their 48 hours run together.
- **#32 upgrades the pool program** to `01fe923b…` (714,776 bytes, smaller than today's, so no
  enlarge). It carries the swap guard, switched off, and the fee rules of 2026-11-03.
- **#33 switches the guard on for both fee settings.** From then on a pool refuses a swap that
  another program calls (error 6015). A wallet's own swap, the site and the price robot are not
  affected. An aggregator, a trading app with its own program and a smart-contract wallet are.

**Before you propose, one thing is for good.** After #32 the island's share of each fee
setting goes to the address it has today, `G2EHPseTXetHbBvvRDs27XQyXfQikXXyxP9uMbsKrbu` (read on
mainnet 2026-11-10 on both fee settings), and the vault can no longer change that address or
collect that share itself. Only another program upgrade could. If the island wants another
address, that change runs before #32 does.

**Sitting 1, about an hour:** send 3.70 SOL to the paying wallet
`CqcVvaMvesrSKrUSbqBqr9mLjKLJuYqhaXg1gXpR41cg`, then steps 1 to 12 of the paper. 3.63 SOL of it
is parked for the upload and comes back when #32 executes. One `REFUSED` line is expected in
step 3, about your own #30. Do not execute #30 between step 10 and step 11.

**Sitting 2, 48 hours after member B's approvals:** steps 13 to 18. Execute #32, run the check,
then the website release named below merges in the same hour, then execute #33 and run its check.

**The website release.** Branch `release/swap-guard-site`. It names the new build everywhere
the site and the registry name the pool program, so it must not merge before #32 executes: the
registry's chain check and `poolProgramUpgradeRecord.test.ts` are red until then, on purpose.
After the execute a session fills the four rows of `MAINNET_RUNBOOK.md` section 4b from
`node frontend/scripts/solana-localnet/read-upgrade-record.mjs`, files the parked changelog
line under that day, and asks you to merge.

**Switching the guard off also takes 48 hours** (the page's step "Switch the swap guard OFF").
A Jupiter listing needs it off for the listed fee settings, or a program change, first.

## 🔴 2026-11-08: Phantom ticket #455104, the version 1 proof (PR #1154 is live)

PR #1154 merged 2026-11-08 14:24 UTC and was live at 14:27 UTC. Every Solana write the site builds
(add or remove liquidity, open a pool, range pools, a swap in our pools) now goes out as a version 1
transaction when the wallet signs that format, with the compute limit, the loaded-account-data
limit and the priority fee written into the message, which is what William asked for. Phantom's
extension signs version 1; MetaMask's Solana side does not and keeps the legacy format. The
island basket's multi-coin buy stays legacy for now.

- ⬜ **One add from Phantom, in production.** Reload memetics.finance first: a tab opened before
  14:27 UTC still runs the old build. Add the smallest amount to the BAYLA pool from Phantom, sign,
  and copy the signature from the outcome card. On 2026-11-08 a signing was reported, but no version 1
  transaction reached the chain (the pool program and wallet
  `6VHowW4pnD4WTGsXhqBp6yxGgC3EExVmYgebSrRNu2tY` read at about 14:50 UTC). So read the card's words:
  "not sent" means nothing went out, and a different Phantom account means a session needs that
  address. Hand the signature to a session to read it back, or run this with it pasted in:

```bash
curl -s https://api.mainnet-beta.solana.com -H 'content-type: application/json' -d '{"jsonrpc":"2.0","id":1,"method":"getTransaction","params":["PASTE_SIGNATURE_HERE",{"encoding":"base64","maxSupportedTransactionVersion":1,"commitment":"confirmed"}]}' | grep -o '"version":[^,}]*'
```

  **You should see** `"version":1`. Anything else, stop and say so.
- ⬜ **Reply to William on ticket #455104** with `https://solscan.io/tx/` plus the signature, and
  one line: the liquidity builder now makes Solana version 1 transactions with the compute and
  loaded-account-data limits in the message, signed with signTransaction and sent by us with
  preflight on.
- ⬜ **Only if Phantom still blocks the connect itself:** William asked for a current screenshot,
  the exact page URL and your Phantom version. Version 1 does not touch that block.

Being done by sessions (nothing from you):

- The new "E2E Solana (local validator)" check (from #1152) is red on `mvp-launch` itself: four
  pool-opening tests still expect the card's words from before #1094 (one pool per pair and fee
  tier). The openings themselves land. A session is fixing the tests on branch
  `claude/ecstatic-dubinsky-502ab3`.
- Not owned yet: trunk's `solana-ci` failed on 2026-11-08 at 09:28 UTC because Anza's installer
  answered "Unknown release: 2.3.0" for the Solana CLI. Check its next run before calling it
  broken; if it repeats, the CLI download needs another route.

---

## 2026-11-08: opening a pool on Ethereum, Base and Robinhood costs 0.006 ETH (deployed; three Safe batches left)

Your ruling: "0.006 eth on all evm", with a new factory and router for coin pools; on 2026-11-07
"Add Base + Robinhood too", with the fee there going to the treasury Safe `0x796c…38C0`. You
deployed all three on 2026-11-08; the addresses are in [`CONTRACTS.md`](CONTRACTS.md) and
[`POOL_OPENING_FEE_EVM.md`](POOL_OPENING_FEE_EVM.md).

- ✅ **How the site swaps the new coin pools** (your word 2026-10-27, "do whats best"): through a
  second SwapFeeRouter bound to the new router, with the same 0.5% to the venue.
- ✅ **Deployed on Ethereum, Base and Robinhood** (2026-11-08, your key; Robinhood by cast replay).
  On Ethereum the treasury Safe `0x7D26…Bd7d` holds the factory's fee setting and is offered the
  SwapFeeRouter (your pick 2026-11-08, over `0xA360`, whose 2 of 3 two delegated signers can meet).
- ⬜ **Each Safe accepts ownership, by 2026-11-22** (one batch per chain, two calls, each with data
  `0x79ba5097` = `acceptOwnership()`):
  - Ethereum, treasury Safe `0x7D26…Bd7d`: `0x15F3fF295DDE3D18CbB2b694E8aE197Be5013Df4` and
    `0x5c109a51B786473DCDE2De41a133d42515f60590`, **plus a third call in the same batch (added
    2026-11-14): NFT lending's auctions on.** The Gondi liquidator
    `0xe61613035B85308F31E068bBC31257524ffE7Fa6` has no minimum bid for WETH, and while it is 0 no
    auction can start, so an overdue loan with several lenders stays stuck. The call sets it to 1,000
    WETH (`setMinBidForCurrency`, data in the sheet). That only caps the floor: each auction's floor
    stays 0.5% of its loan. Step by step, nonce 2 by hand, in repo-root
    `SAFE-2026-11-14-accept-fee-contracts.md`. Once it has run, the site's "auctions are not
    switched on yet" words come out (`frontend/src/lib/faqData.ts`, `towelieKnowledge.ts`,
    `pages/RisksPage.tsx`; `pages/lendingTruths.test.ts` pins them).
  - Base, multisig `0xBC4E…Be5B`: `0xdDFAE1EA323FAbf7cd64f3fde84472eE8f4dD7bd` and
    `0x939744f1719eE7427352EFAe8d17F9F3BdeDCc37`.
  - Robinhood, multisig `0xBC4E…Be5B`: `0x85AB297793e14283b54347C92C6AEFBaa20d1492` and
    `0xe9c38b477573c7f386892E3CE15Ccb38f637e23e`.
- ⬜ **NFT pools (Ethereum):** the NFT pool factory redeploy below now charges 0.006 ETH to open a
  pool too. Nothing extra to run.

---

## 🔴 2026-11-07: Cardano pools, everything left before you can add liquidity (revised 2026-11-14)

Your ask (2026-11-07): what is left before you can add liquidity on Cardano on memetics.finance.
**Today you cannot.** None of our own Cardano pools is deployed, and by your ruling of 2026-10-24
the site never sends liquidity into Minswap's pools (a sixth of their trade fee goes to Minswap).
**The code is merged** (2026-11-14, on your word "merge all thats needed") and switched off: our
copy of Minswap V2 with the 48-hour, two-key lock, the 73 ADA pool opening fee, the batcher that
fills orders, the deploy script (rehearsed in full on preprod), and the LP screens with their Cancel
order. What is left is yours: a lawyer, accounts, signatures and ADA (the audit was done in-house
on 2026-11-25, on your word "audit yourself", step 8). The plan is
[`CARDANO_PLAN.md`](CARDANO_PLAN.md) Part 2.

**The admin-power finding (CertiK MIN-01) is fixed in code, as you ruled.** Every admin role in
the pools' settings is held by the lock: a change runs only 48 hours after it is announced,
within 14 days, and only with both your keys. The deploy script refuses a setting that gives any
role to anyone else. The 2026-11-25 internal audit covered that lock (step 8).

**How the money moves once it is live** (your rulings of 2026-10-24 and 2026-10-25):
- **Opening a pool:** whoever opens it pays 73 ADA, in the same transaction, straight to the
  two-key treasury. Their own deposit all goes into the pool.
- **Trading:** each trade pays 0.3% of what goes in. LPs keep about 0.26% of the trade. The venue
  takes 1333/10000 of the fee (about 0.04% of the trade); it builds up inside each pool and the
  lock pays it out only to the treasury. A new pool starts with the venue's share off (Minswap's
  factory requires it); switching it on is a lock change, live 48 hours after it is announced.
- **Filling orders:** our batcher keeps the batcher fee, 2 ADA, on each order it fills, and pays
  the network fee (about 0.66 ADA for a lone order, less each when orders share a batch). Above
  its float cap of 100 ADA it sweeps the excess to the treasury (your calls, 2026-11-24).

| Step | What | Who |
|---|---|---|
| ✅ 1 | **Railway and the branches.** Done 2026-11-25: the `cardano-batcher` service builds from `mvp-launch` (first build `31ab2c780`: the same key `3e2f5729…` found on its volume, waiting for its settings, nothing funded or signed). GitHub had already deleted the six merged branches when they merged; only `feat/cardano-order-cancel` (#1004) remains, as it should. | a session |
| ✅ 2 | The treasury: two different 24-word phrases, key B on your phone, a two-key spend signed on the phone (2026-11-08). The pools pay into this same treasury. | you |
| ✅ 3 | The lock's two owner keys: mem2 (key A) and mem (key B); the pools' stake goes to the treasury's own stake script (you: "Use your picks", 2026-11-08). | you |
| ⬜ 4 | A lawyer reads Minswap's licence. Its `LICENSE.md` says GPL-3.0; its `aiken.toml` and `plutus.json` say Apache-2.0. Owed before any deploy. The question is written: `cardano-launch-packets\LAWYER-licence-question.md` on this PC. | you |
| ✅ 5 | Code fixes before the audit (2026-11-07). | a session |
| ✅ 6 | The deploy script, and a full preprod rehearsal (2026-11-10): deploy, a pool opened (73 tADA to a stand-in treasury), swaps filled by our batcher, a lock change run after its 48 hours, and the venue's share withdrawn to the treasury only. The mainnet deploy locks up or spends about 194 ADA. | a session |
| ✅ 7 | Merged on 2026-11-14: #988, with #1016, #1008 and #1148 folded into it, as `e400a80e7`; #1068, with #1071 folded into it, as `cc8f25548`. Vercel succeeded on both. The pools stay switched off, so visitors see no change. | you, a session |
| 🟡 8 | **The audit, done in-house** (you, 2026-11-24: "audit yourself", in place of a paid one). 2026-11-25: five independent reviews of the new code (the lock, our two changes to Minswap's code, the batcher, the deploy tools, the site's pool transactions); nothing critical or high. Every confirmed finding is fixed (your rule of 2026-10-13): #1326 (contracts, build proof, deploy tools) and #1327 (batcher, site), merge on your word. The lock keeps needing both owner keys (you, 2026-11-25: "Keep 2-of-2"), so losing either phrase freezes the venue's share in every pool and the batcher list for good: keep both 24-word phrases on paper, apart. The report stays on this PC: `AUDIT-2026-11-25-cardano-pools.md`. | you, a session |
| 🟡 9 | The batcher's home. Done 2026-11-08: the private Railway project `cardano-batcher`, its volume, the batcher's key made on the server, two healthchecks.io checks. Left for you: two-factor on the Railway login, a Demeter account (Ogmios and Kupo, mainnet), a second Koios key used only by the batcher, and the two ping URLs as sealed variables. Needed by the dry runs (step 13). Steps in `cardano/batcher/README.md`. | you |
| ✅ 10 | Batcher fee 2 ADA per order, float cap 100 ADA (you, 2026-11-24). Both are in the deploy's inputs template and records (#1326). | you |
| ⬜ 11 | A dress rehearsal on preprod with your real Eternl on the co-signing page. So far only stand-in wallets have signed there; real Eternl signing for a "required signer" on `http://127.0.0.1` is unproven. | you, with a session |
| ⬜ 12 | After #1326 and #1327 merge, deploy with your Eternl wallets, as #1148's "Mainnet run" says: a fresh Eternl wallet as the deployer, funded with about 200 ADA in three separate payments; you sign on the co-signing page (deployer, then mem2, then mem). The batcher's key goes into the first settings, so no 48-hour wait follows. | you, with a session |
| ⬜ 13 | Fund the batcher (about 5 ADA of collateral and a float of at least 10 ADA). A week of dry runs, signing nothing, with one small order per pool. Then switch it live. | a session, live on your word |
| ⬜ 14 | A session fills in the site's deployment record, and you switch the pools on. A session walks the screens from the home page. | a session, then you |
| ⬜ 15 | Open the first pool (73 ADA to the treasury) and add liquidity. Announce the venue's share; it switches on 48 hours later. Before launch, in Eternl: register the treasury's stake address and set its vote to "Always Abstain", or the pools' staking rewards cannot be withdrawn. | you |

Steps 4, 9 and 11 can all run at once, and only you can start them.

**Cancel order on the live Cardano swap (#1004)** is the one Cardano PR left open. It is the only
piece visitors will see, so it waits for one real cancel that you walk and sign, and then for your
merge word. The live site cannot show the button before the merge, and a Vercel preview cannot
read the chain (the Cardano API answers only the site's own addresses), so a session serves #1004's production
build on this PC, as for the first real swap on 2026-10-24. It costs two network fees, about
0.5 ADA in all; everything else comes back.
1. On Minswap's own site, from the Eternl wallet you swap with (key A did the 2026-10-24 swaps),
   place a V2 limit order: about 5 ADA for a coin, asking for at least twice the coins the market
   gives for 5 ADA now, so it is never filled. Give the session its transaction hash.
2. Open the page the session gives you (`http://127.0.0.1:...`) in Edge, where your Eternl is: menu,
   Swap, Cardano, Connect, Eternl. Paste the console note from #1004's description, with your
   order's three values, so the page follows that order.
3. Under Your orders the order reads "Order placed". Press **Cancel order**. Read back, before you
   sign: "You get back" is all the ADA the order holds less about 0.24 ADA; "Batcher fee" is None;
   "Paid to" is your own whole address, the one Eternl shows as yours; the coin line is your
   order's coin. If any line is wrong, press **Keep the order** and tell the session.
4. **Sign the cancel** in Eternl. Within about a minute the row reads "Returned: you cancelled it".
   The session then reads the cancel from its own bytes: it spends only your order, pays one output
   to you, and needs only your key.

---

## 🔴 2026-11-05: NFT lending on Gondi's loan contract (DEPLOYED 2026-11-07; one database file and three merges from you)

Your ask (2026-11-05): "do everything needed lets get this done" for collection loan offers on NFT Finance.
Everything that can be done without you is done and waiting as drafts: the contracts (#1038), the site (#1039), and
the loan shield with due-date alerts (#1127, built on #1039). **The contracts are deployed on Ethereum (2026-11-07,
step 2); the site goes live when #1039 merges.** The first lending contract,
`0x89BeB6cc0255B7465c01aA38a6f937efd345f14F`, never held an offer or a loan (read 2026-11-05: 0 offers, 0 loans,
0 ETH), so nobody is left behind; the site now lists it as retired.

**How the money moves.** A lender signs an offer of WETH against any NFT in a collection; the site keeps it in its
offer book, and nothing moves until a borrower takes it. The borrower locks the NFT, gets the WETH, and pays it back
plus interest for the days actually used. Lenders earn that interest. The venue takes 5% of the interest (500 basis
points), paid to the treasury Safe `0x7D2620243EdAd69Ec81A53c4A063B07995A4Bd7d` as the interest is paid. **There is no
grace period: from the due second the lender can take the NFT** (a loan funded by several lenders goes to a 3-day
auction instead, once the treasury Safe sets WETH's minimum bid: the third call of its accept-ownership batch;
until then such a loan stays stuck, read 0 on 2026-11-24). The contract is Gondi's v3.2, unchanged.

**Who owns it.** The treasury Safe, your pick on 2026-11-05. Since 2026-11-10 (step 6) it owns all six contracts,
the loan contract and its liquidator included; the deployer wallet owns none of them.

| Step | When (UTC) | What | Who |
|---|---|---|---|
| ✅ 1 | done 2026-11-07 | Funded the deployer `0x14898258122C0740106391E6e8E4F17F3b6d456E`: it held 0.0450 ETH before the deploy. | you |
| ✅ 2 | done 2026-11-07, ~21:43 UTC | Deployed: 14 transactions, all succeeded, 0.000468 ETH paid (10,343,112 gas at 0.043 gwei). Loan contract (MultiSourceLoan) `0x4f2b53DAE3edCf1B527c53d2C11A28ec5Ac6D630` (tx `0xefdc16b817cd6cdcf4a135fafb8968992f4c413d6034cb5bd3ec8c23ea9f3e4f`); liquidator `0xe61613035B85308F31E068bBC31257524ffE7Fa6`; liquidation distributor `0x5a3B60b2a53245462dF2F6791a6A3aA0B6B1f2Df`; currency list `0x5d917E12C1Ac3dBc0c75a6554807ABde0b8FAFC4`; collection list `0x9F9c3F7c4f2a65Bab54BF78a64bb32468F1E4Eb3`; registry `0xc9464734068449EF5284D6BaCbe0371b87070F32`. Record: `contracts/broadcast/DeployGondiLending.s.sol/1/` on #1039. **Do not run the deploy commands below again: a second run deploys a second set.** | you |
| ✅ 3 | done 2026-11-07 | Checked on chain: all six contracts' code equals Gondi's build byte for byte (deploy-time settings masked); the fee is 500 basis points to the treasury Safe; WETH is the only currency; Jungle Bay, Nakamigos and GNSS are the only collections; the registry, both lists and the distributor are owned by the Safe; the Safe is the pending owner of the loan contract and the liquidator. All six show their source on Etherscan. The address is in the site (#1039 `f4dc31d90`), and the borrow-then-repay browser test passed against the real contract on a copy of mainnet. | a session |
| ✅ 4 | done 2026-11-07 | `frontend/supabase/migrations/030_nft_loan_offers.sql` ran in Supabase's SQL editor ("Success. No rows returned"). Checked after: the ledger has its row, both tables have row security on with no policies, the public and signed-in roles have no access, and both shape checks and all three indexes exist. The server role holds every table right (the schema's default grants from 008), not only the three the file grants. Do not run it again (it is safe to, but there is no need). | a session, on your word |
| ⬜ 5 | after steps 3 and 4 | Merge #1038, then #1039, then #1127, each on your word (each merge is a production deploy). After each, a session reads the Vercel status. After #1039 it walks NFT Finance from the home page at phone width, and checks that MetaMask and Rabby show no scam warning on the offer-signing popup. | you, then a session |
| ✅ 6 | done 2026-11-10 | The treasury Safe called `transferOwnership()` on the loan contract `0x4f2b53DAE3edCf1B527c53d2C11A28ec5Ac6D630` and on the liquidator `0xe61613035B85308F31E068bBC31257524ffE7Fa6`, in one batch at Safe nonce 1 (tx `0x2351efd50575d20ed54e39e11d3859d451980cd6be3a74e161e6c230f5c24487`, block 26,384,182), signed by both signers. Read after on two RPCs: `owner()` is the Safe and `pendingOwner()` is zero on both. A stray `pause()` on TegridyNFTPoolFactory sits in the Safe's queue at nonce 2: it cannot execute (that factory's owner is `0xA36053477568Fb5382492F3A5970D35Fe896b7F8`, and it is already paused), so the next real Safe transaction at nonce 2 replaces it. | you, both signers |
| ⬜ 7 | before or after the borrower-requests PR merges, on your word | Run `frontend/supabase/migrations/032_nft_loan_requests.sql` in Supabase's SQL editor, then its three read-only checks at the bottom of the file. It adds one table, `nft_loan_requests`, and touches no other. It holds borrowers' signed loan requests; a request moves no money. Until it runs, the Borrow tab shows no "Ask for a loan" card and the Lend tab shows no requests; everything else on the page works as before. | a session, on your word |

**✅ Step 2 is done (2026-11-07). The commands below are kept as a record. Do not run them again.**

**Before step 2: your keystore must be the deployer.**

```powershell
& "C:\Users\jimbo\.foundry\bin\cast.exe" wallet address --account deployer
```

You should see `0x14898258122C0740106391E6e8E4F17F3b6d456E`. Anything else: stop.

**Step 2, test (sends nothing, asks for no password):**

```powershell
cd C:\Users\jimbo\dev\wt\nft-collection-offers\contracts; $env:MULTISIG="0x7D2620243EdAd69Ec81A53c4A063B07995A4Bd7d"; $env:TREASURY="0x7D2620243EdAd69Ec81A53c4A063B07995A4Bd7d"; $env:WETH="0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2"; & "C:\Users\jimbo\.foundry\bin\forge.exe" script script/DeployGondiLending.s.sol --rpc-url https://ethereum-rpc.publicnode.com --sender 0x14898258122C0740106391E6e8E4F17F3b6d456E --skip test --skip "src/**"
```

You should see `Script ran successfully` and the line `MultiSourceLoan (the loan contract): 0x4f2b53DAE3edCf1B527c53d2C11A28ec5Ac6D630`.
That address holds only while the deployer has sent nothing since 2026-11-05 (its next transaction number was 117);
a different address is fine if it has sent something since, and the one the send prints is the one that counts.

**Step 2, send (asks for your keystore password):**

```powershell
cd C:\Users\jimbo\dev\wt\nft-collection-offers\contracts; $env:MULTISIG="0x7D2620243EdAd69Ec81A53c4A063B07995A4Bd7d"; $env:TREASURY="0x7D2620243EdAd69Ec81A53c4A063B07995A4Bd7d"; $env:WETH="0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2"; & "C:\Users\jimbo\.foundry\bin\forge.exe" script script/DeployGondiLending.s.sol --rpc-url https://ethereum-rpc.publicnode.com --account deployer --sender 0x14898258122C0740106391E6e8E4F17F3b6d456E --skip test --skip "src/**" --broadcast --slow
```

It sends one transaction at a time and prints every address at the end. Give a session that output. Its last lines
say to put the address in `constants.ts`: ignore that, the site reads it from elsewhere (step 3). If the test fails, or
the send stops partway, do not run it again (a second run deploys a second set): tell a session.

**For the next session**
- Branches: #1038 `feat/gondi-lending-contracts`, #1039 `feat/gondi-lending-site` (worktree
  `C:\Users\jimbo\dev\wt\nft-collection-offers`), #1127 `feat/gondi-loan-shield` (based on #1039's branch).
- The address goes in `GONDI_LOAN_ADDRESS` in `frontend/src/lib/gondi/loanOffer.js`. While it is zero, every page
  says lending is not live yet, and three NFT Finance browser tests are red.
- Then add the NFT lending row back to `frontend/src/pages/deployClaimHonesty.test.ts`, and move the CHANGELOG
  lending line (now under 2026-10-28) to the day it ships.
- After the deploy, check on chain: the bytes match Gondi's build (`contracts/vendor/gondi-v3.2/build.mjs`), the protocol fee is 500 basis points
  to `0x7D2620243EdAd69Ec81A53c4A063B07995A4Bd7d`, and `pendingOwner()` on the loan contract and the liquidator is
  that Safe.

---

## ✅ 2026-10-31: the Venue AMM page is live (handoff; nothing for you to do)

Your ask (2026-10-30): bring the Venue AMM page "to cutting edge avantegarde level", make the arbitrage top tier, and put
a Swap beside Add so people can go straight to a pair and swap. Live on memetics.finance/pools since 2026-10-31 18:32 UTC,
walked in Chrome from the home page after the deploy.

**What a visitor gets**
- **An Arbitrage card** under Start here. It lists every pool whose price is far enough from Jupiter's listed price for
  one trade to pay, most profitable first. Each row says what to pay, what comes back, the profit after the pool's fee,
  where the fee goes in dollars, and the price after. Its **Swap** opens the swap page on that exact trade with the
  amount filled in; the swap page quotes it again, against Jupiter and our pool, before anything is sent.
- The card says how old its figures are, reads again every 30 seconds while the tab is in view, keeps the last figures
  and says their age when a read fails, and has Read again. What it could not check is said, never shown as "none".
- **Swap beside Add** on every All pools row and in every pool card, opening the swap page on that pair.
- **Dollars in each pool**, at Jupiter's prices, only when both coins have one.
- The swap page opens a link's coin from the chain when Jupiter does not list it, and waits while it looks the coin up.

**How the money moves (unchanged).** An arbitrage trade pays the pool's fee like any other trade: the LPs' part stays
in the pool, the venue's part goes where the Rates card says, and a creator's fee to the wallet that opened the pool. The
trader's profit comes out of the pool's LPs, because the pool was selling below the market or buying above it. No venue
money goes anywhere new. The one caveat is already on record from #1053: on a token with a transfer fee, the "to the
venue" figure is before the token's own cut.

**Merged:** #1077 (the page, merge `54c435b05`), #1059 (phone row stacking; its line came in with #1077), #1076 and
#1080 (NOTES.md entries). Nothing from this work waits on you.

**Not merged, because each belongs to another session or waits on your ruling:** #1079 (a price keeper that closes
pool gaps against Jupiter; it is the other half of the Arbitrage card), #1078, #1075, #1073, #1060 (a dependabot bump),
#1023 (you said no merge), #1002 and #877 read mergeable. Every merge is a production deploy, so each needs your word.

**For the next session that touches this page**
- The code: `frontend/src/components/solana/lp/ArbitrageBoard.tsx`, `useLivePoolList` in `usePoolList.ts`,
  `useMarketPrices.ts`, and `arbitrage`, `rankArbitrage`, `swapLink` in `frontend/src/lib/solana/lp/poolList.ts`.
- The card prices against Jupiter's listed price (one price read per list, shared for 30 seconds). On a thin coin that
  can differ from the two live quotes a pool card asks for by several points, which the card's small print says.
- The gaps are small because the pools are thin: on 2026-10-31 the best paid about $0.68 on a $70 trade (BAYLA/SOL,
  2.9% cheaper here), and most paid under $0.30.
- The /pools word ceiling is 325 (`frontend/e2e/word-budget.spec.ts`). The count swings about 40 words on whether the
  Rates table loaded before it was taken: set a ceiling from a run where it loaded.
- Type-check as CI does: `npx tsc -b --noEmit --force` from `frontend/`, with no project list. Naming the app and node
  projects skips the test files, and that cost #1077 one red CI run.
- The Anvil fork CI job's claim leg is red on every pull request: that is chain state, not the pull request. The
  reserve was refilled on 2026-11-01 (step 3 below), but the reward rate is now 0, so the fresh position the leg opens
  never earns anything to claim. A fix to `frontend/e2e/claim-rewards.spec.ts` is being written.

## 🔴 2026-10-31: close TOWELI staking v1 and pay everyone what they earned

Your plan (2026-10-30): beta testing is over. Stop the rewards, pay exactly what is owed, give
stakers time to claim, then pause so everyone can take their stake out with no 25% penalty. A new
staking contract follows: no limit on the whole pool, 10,000,000 TOWELI per wallet (#824, a draft).
The site already says "Beta is over" and takes no new stakes (#1066, merged 2026-10-30).

**How the money moves.** Stakers get the TOWELI they earned up to step 2, paid from what you send
in step 3. The venue earns only the 25% early-exit fee, paid to the treasury; after the pause an
exit pays no fee, so the venue takes nothing. **TOWELI sent into the contract can never be taken
back out: send only what is owed.**

Every command signs with your keystore `deployer`, which must be
`0x14898258122C0740106391E6e8E4F17F3b6d456E`, the owner of both contracts. Check it with
`cast wallet address --account deployer`. That wallet held 0.00131 ETH after step 3 (2026-11-01):
enough for step 5 (about 63,000 gas) at that day's gas.

| Step | When (UTC) | What | Who |
|---|---|---|---|
| ✅ 1 | done 2026-10-30 16:31:11 | Asked for a reward rate of 0: `proposeRewardRate(0)` on the admin `0x4B134C08aAF86B6e2A8E097D1039C4e7638806f3`, transaction `0x60bc95261660777031dfbaa16d9a026d8e315ab560e77c72f32f88d5c739ca2d`. | you |
| ✅ 2 | done 2026-11-01 18:10:35 | Stopped the rewards: `executeRewardRateChange()` on the admin, transaction `0x10abe091182eaa97ce45e2ec768d4c85c591e6cc2fea05b2f3928374ba702cc5`. The reward rate reads 0, and what each position had earned did not change. | you |
| ✅ 3 | done 2026-11-01 18:20:23 | Paid exactly what was owed, 3,679,490.941999999791415906 TOWELI (3,579,490.94 earned by 22 positions plus 100,000 owed as IOUs): an approve, then `notifyRewardAmount` on the staking contract `0xcaDc93E96De58EA554c71ca609974625615E046D`, transaction `0xf9a443d83cd8aff8593ab5200cfb0799a067a4bc43043cefa16131a793b5c571`. The contract then held the stakes plus exactly that. Checked on chain right after: every position's claim pays its full amount, and so does the IOU claim (all 100,000 belong to `0xe44ec097a922778a05aeadb8067a28560c3496ea`). | you |
| 4 | from 2026-11-01, about 14 days | Stakers claim. Nothing to do: the site tells them to claim now. | nobody |
| ⬜ 5 | after the claim time, about 2026-11-15 | Pause: `pause()` on the staking contract. Claims stop. Every locked stake can then come out in full with no penalty (`emergencyWithdrawPosition`), but rewards not yet claimed are given up, which is why step 4 comes first. An ended lock keeps its normal exit, which also pays its rewards. | you |

**Step 5 in PowerShell**, only after the claim time. Test, then send:

```powershell
& "C:\Users\jimbo\.foundry\bin\cast.exe" estimate 0xcaDc93E96De58EA554c71ca609974625615E046D "pause()" --from 0x14898258122C0740106391E6e8E4F17F3b6d456E --rpc-url https://ethereum-rpc.publicnode.com
```

```powershell
& "C:\Users\jimbo\.foundry\bin\cast.exe" send 0xcaDc93E96De58EA554c71ca609974625615E046D "pause()" --account deployer --rpc-url https://ethereum-rpc.publicnode.com
```

---

## 🔴 2026-11-04, 02:52 UTC: the pool undo (#24) ran by mistake. The redo is one proposal, with no undo

Read on mainnet 2026-11-04 between 02:51 and 03:20 UTC. This section replaces what the Day 2 section
below says about #22, #24 and the roll-back buffer's return.

**What ran.** On 11-03 #23 (15:50:34), #25 (15:59:25), #26 (15:59:43) and #27 (16:08:01) executed
and every check passed. On 11-04 member A pressed Execute in the Squads app on two more:
- **#24, the pool undo, at 02:52:41 UTC** (transaction
  `4dERffNjSiQZdZUGJMsF6cujCVP7C2zsuSfVdWh9TXUg8kfTnuESD4wAvoQxtmRy7wSjdm2Aid4wQGdVprzgfA5M`). The pool
  program is back on the old build `88b98aa9`. **Anyone can again open a pool on the launch tier and
  skip the venue's 0.15 SOL opening fee** (0 pools there at 03:00 UTC). Swaps and the 19 pools are
  unaffected.
- **#22, the range upgrade, at 02:52:50 UTC** (transaction
  `5Z9mMkJBgyPejHQbWwV6pauJogMxKZrz7wzGghhf8JMQt64PXRNvjLC92LiCm2Zxtrw2UCGDN4DYk8Ndq3dVZLGt`), build
  `1e896e1e`. Opening a range pool now costs 0.5 SOL, paid to the vault. It ran 3 h 33 min before the
  seven-day notice ended (06:25 UTC); 0 range pools exist, so nobody paid it early.
- No SOL went anywhere it shouldn't: both buffers' SOL (7.758 + 3.514) went back to the deploy
  wallet `CqcVvaMvesrSKrUSbqBqr9mLjKLJuYqhaXg1gXpR41cg`, which holds 15.032507881 SOL. The roll-back
  buffer is gone, so its "return" proposal is no longer needed.

The Squads app also made **#28, #29 and #30**, each "set the rent collector to the vault". #30 has both
approvals and can execute from 2026-11-06 02:55:38 UTC. It is harmless, but when it executes every
proposal that does not yet have both approvals goes stale: run it only after the redo below has both.
#28 has one vote and can't run; #29 is rejected.

**The rule from now on (this was the second time: #16 on 10-24 was the same undo).**
- No undo is ever approved in advance. One proposal per change. If a new build breaks, a session
  uploads the old build and you propose the undo then; it waits 48 hours like everything else.
- Never press Execute in the Squads app. If no page is running, ask a session to start one.
- At the end of every sitting a session reads the vault: every approved, not yet executed proposal
  must be one you want to run. Anything else is cancelled that sitting.

**The redo (pool program back to `1e55bcdc`).** The paying wallet already holds enough (3.69 SOL is
parked and comes back at the execute); member A pays 0.0046 SOL for the proposal. Pack:
`C:\Users\jimbo\solana-launch-release-2026-09-26\pool-program-upgrade-2026-10`, folder
`owner-run\round-3-2026-11-04` (the preflight was run into it 03:05 UTC; its two REFUSED lines are
member A's balance for the old four-proposal plan and #30, both covered above).
1. Steps R4 to R8 of `RE-UPGRADE-2026-10-24.md`, with `round-3-2026-11-04` in place of
   `round-2-2026-10-24`: make the buffer key, upload `cp_swap.upgrade-1e55bcdc.mainnet.so`, check
   (`1e55bcdcb10c39ee…fd22`), hand it to the vault, check again.
2. **Skip R9 to R11 (the roll-back upload) and the roll-back step on the page.**
3. Page `proposer\serve.mjs` (http://127.0.0.1:5299/): member A picks **Upgrade the pool program** and
   signs **proposal #31**; member B approves #31 the same night. Write down the time the page names.
   ✅ **Done 2026-11-04:** upload buffer `AnhZDtyYYygWDac4qDdhwZgXYeroWdF7r5atsWvQzFpW` (`1e55bcdc`, checked
   before and after the hand-over), #31 proposed by member A and approved by member B at 04:57:54 UTC
   (transaction `5rTy4es1aHn8XKZ6jxtww7ffYjvUVzj4R4sKbVdLBWzazaKnX8YfRTMKTpDofiZrCvwDh11jYSXf1Mvz2GyiqmVh`).
   **#31 can execute from 2026-11-06 04:57:54 UTC** (Thu 11-05, 9:57 pm MST). Read after the sitting:
   the only approved, unexecuted proposals are #31, #30 (harmless, safe to run now), #18 (its buffer is
   gone, so it can only fail) and #3 (stale, can never run).
4. At that time: **Upgrade the pool program** only, **EXECUTE proposal #31**, then
   `scripts\4-verify-after-upgrade.mjs --before ...\owner-run\round-3-2026-11-04\pools-before-upgrade.mainnet.json`
   must end `RESULT: the upgrade is live and both pools are untouched.`
   ✅ **Done 2026-11-06:** #31 executed at 15:13:03 UTC by member B from the page (slot 466,155,644,
   transaction `2kB7XVijuBYkSMpoCkcBbpNRt8XAu3KnhskUjzwKYjYNvkT6Hk4ajULHWRqN8KdZtgiQ3Kr7wfeCf6Wdze2sxvGK`).
   The check ended `RESULT: the upgrade is live and both pools are untouched.` The upload's 3.684732
   SOL went back to the paying wallet. 0 pools were opened on the launch tier while it was open.
   #30 is now safe to run; #18 and #3 can never run.
5. The same hour: #1107 (it says `1e55bcdc` is live; it must not merge before). Until then the
   registry's `88b98aa9` pin is right again.

---

## 🔴 2026-11-02 from 19:53 UTC: Day 2 of the vault batch (Day 0 is done)

Day 0 ran on 2026-10-31 and every proposal below was read back from mainnet at 19:55 UTC that day.
It replaces the batch plan of 2026-10-29 and the proposal numbers in the sections below, which were
written expecting "#21".

**#21 is already used.** It is the range tier 1 fee change (0.25% to 1%), proposed by member B and
approved by both members on 2026-10-28 at 16:06:32 UTC.
- ✅ **Executed 2026-10-30 at 16:32:37 UTC** by member A (slot 463,353,748, transaction
  `5vJVrJGtqQcZn5og7UZnNKVwjnHR93usn3QZnKkTJr2hWdCUd1kKcj6TGXAafKfQ2CG9UJkCTQUqLYUb8EipGY5U`).
  `8-verify-tier-fee.mjs` passed: tier 1 charges 1%, tier 0 is unchanged. #1044 (the registry
  row) merged the same day.

**Day 0, done 2026-10-31.** You sent 15.1 SOL to the deploy wallet
`CqcVvaMvesrSKrUSbqBqr9mLjKLJuYqhaXg1gXpR41cg`, 2.81 SOL to the ladder deploy wallet
`Fu7mNAv67sRbKynEp7gpPLaaEGHcE2R5Sq89AMTEtTb6` and 0.05 SOL to member A
`5QHzAqbGk3W8qGRBHCMyWjhLXf8YJcs3yPEh14Ymcwgz`; #1047 merged the same hour. You ran the uploads,
a session checked every buffer byte for byte before and after you handed it to the vault, and both
members approved all five proposals. Every spend matched the recount of that day to within 2
lamports.

| # | What it does | Upload buffer (build) | Its SOL goes back | Can execute from (UTC) | On Day 2 |
|---|---|---|---|---|---|
| **#22** | Range upgrade: opening a range pool costs 0.5 SOL, paid to the vault | `6b6JXnMjBsr4zbhMKb4sF3k4fbq91EVoszaGLfHFU2S3` (`1e896e1e`) | 7.758 SOL to the deploy wallet, at the execute | 2026-11-02 19:52:54 | execute, 1st |
| **#23** | Pool re-upgrade | `Dh3uiriV6E7NToAoY8VorXXWVFNEfop9eLkYtphFFCTV` (`1e55bcdc`) | 3.685 SOL to the deploy wallet, at the execute | 2026-11-02 19:50:49 | execute, 2nd |
| **#24** | Pool roll-back, pre-staged | `zFSHSqF5fUBpj2jh28FiW7UxjnbFGUAH73j9nqaPySW` (`88b98aa9`, the build #23 replaces) | 3.514 SOL to the deploy wallet, only through the return below | 2026-11-02 19:51:46 | **never**, unless a session says the pool upgrade is broken |
| **#25** | Ladder upgrade: stakers can extend a running lock, and the vault can raise the per-wallet limit | `G2Ss3jvX9HFSDR1BYecYq4pvXZWSwF2RM79XsfTHj53J` (`1b91609c`) | 2.705 SOL to the ladder deploy wallet, at the execute | 2026-11-02 19:47:33 | execute, 3rd |
| **#26** | Ladder per-wallet limit, 2,000,000 to 10,000,000 BAYLA (it can only ever go up) | none | none | 2026-11-02 19:49:35, and only after #25 | execute, 4th |

**How the money moved.** About 0.18 SOL is spent for good: 0.138 for room in the range and ladder
programs, about 0.019 in upload and network fees, and about 0.022 for the five proposal records,
which stay locked (this multisig has no rent collector set, so none of it comes back). Everything
else is parked in the four buffers and comes back only to the two deploy wallets: the vault pays
nothing and nothing goes anywhere else. After Day 0 the deploy wallet held 0.075 SOL and the ladder
deploy wallet 0.0157. **Leave both there**: each page refuses to execute when the wallet its
buffer's SOL returns to is empty (range and pool for the deploy wallet, #22, #23 and the return
below; ladder for the ladder deploy wallet, #25), and the ladder deploy wallet still signs for the
five Streamflow pools. Member A holds 0.0286 (enough for the return below and the December reload),
member B 0.0049. Range pools are still free to open, and none exists, until #22 executes.

**Day 2, in this order.** A session starts the three pages (`serve.mjs` in each pack's
`proposer` folder: range 5599, pool 5299, ladder 5499), opens each in ONE Chrome tab and reads the
proposal number back to you. **Press only after that read-back.** Either member can execute.
If a page says `UNKNOWN` after you press, do not press again: run that step's check. Each check must
end with the `RESULT` line written under it; if it says `REFUSED`, stop and ask a session before the
next step (in particular, **do not execute #26** unless the check after #25 passed).

1. **#22, range.** Pick "Upgrade the range program", **EXECUTE proposal #22**. Then (nobody signs):

   ```powershell
   node "C:\Users\jimbo\solana-launch-release-2026-09-26\range-pools-open-fee-upgrade-2026-10\scripts\4-verify-after-upgrade.mjs" --buffer 6b6JXnMjBsr4zbhMKb4sF3k4fbq91EVoszaGLfHFU2S3
   ```

   It must end `RESULT: the upgrade is live: opening a range pool now costs 0.5 SOL, paid to the vault.`
   Both fee tiers exist, so its last section simulates a stranger opening a pool, sending nothing:
   the stranger must pay the vault exactly 0.5 SOL. From this moment no range pool opens for free.
2. **#23, pool.** Pick "Upgrade the pool program" only, **EXECUTE proposal #23**. Then:

   ```powershell
   node "C:\Users\jimbo\solana-launch-release-2026-09-26\pool-program-upgrade-2026-10\scripts\4-verify-after-upgrade.mjs" --before "C:\Users\jimbo\solana-launch-release-2026-09-26\pool-program-upgrade-2026-10\owner-run\round-2-2026-10-24\pools-before-upgrade.mainnet.json"
   ```

   It must say `RESULT: the upgrade is live and both pools are untouched.` (the words after it, "Go
   on to the name records", are left from the first round: both name records exist, so there is
   nothing to do there). From then on #24 also shows "Ready to execute". **Leave it.** The same hour a session opens the pull request that
   undoes #991 (the pack's step R15b): the registry's pool data row still pins the old build
   `88b98aa9`, so the daily chain check is red until you merge it.
3. **#25, ladder.** Pick "Upgrade the ladder program", **EXECUTE proposal #25**. Then:

   ```powershell
   node "C:\Users\jimbo\solana-launch-release-2026-09-26\ladder-wallet-cap-upgrade-2026-10\scripts\4-verify-after-upgrade.mjs"
   ```

   It must end `RESULT: the wallet-cap build is live, the pool and the window that runs now are untouched, and a claim works.`

4. **#26, the limit.** Pick "Raise the per-wallet limit to 10,000,000 BAYLA", **EXECUTE proposal
   #26**. Then:

   ```powershell
   node "C:\Users\jimbo\solana-launch-release-2026-09-26\ladder-wallet-cap-upgrade-2026-10\scripts\5-verify-wallet-cap.mjs"
   ```

   It must end `RESULT: the per-wallet limit is 10,000,000 BAYLA, nothing else in the pool moved, and the program keeps the limit raise-only.`
5. **The site, on your word:** #1056 (the "Extend lock" button; it contains #1031, which then
   closes), #1021 (the range card says opening costs 0.5 SOL) and #994 (a pool opened on the site
   names its share at once). All three conflict with trunk today, so a session refreshes each
   first; #1056 and #994 are drafts until then.

Never press old #18: it still shows "Approved" because its failed run didn't change that, and
pressing it only burns a fee. #3 is stale and can never execute.

**After Day 2.**

- **The roll-back buffer's 3.514 SOL.** Once the pool upgrade has proved good (a few days), member
  A proposes "Return a buffer's SOL" on the pool page with `zFSHSqF5fUBpj2jh28FiW7UxjnbFGUAH73j9nqaPySW`
  (**not** "The roll-back"), member B approves, and 48 hours later either member executes it
  (the pack's steps R16 and R17). It costs member A about 0.004 SOL. After that #24 can never
  execute.
- **The SOL back to you.** About 11.5 SOL sits in the deploy wallet and 2.72 in the ladder deploy
  wallet after Day 2, and 3.5 more reaches the deploy wallet after the return. A session reads the
  balances and hands you one transfer command per wallet, signed with that wallet's key file, each
  leaving about 0.01 SOL behind. **Never empty the deploy wallet before the return has executed:**
  the pool page refuses the return while that wallet is empty.
- **The December reload moves to this batch's ladder page.** From the moment #25 executes, the
  reload (approved by 2026-12-21 15:32:16 UTC) is proposed on the wallet-cap pack's page, port
  5499, "Reload the rewards: the next four-year window (December)". The four-year pack's page (port
  5399, "the refill page" of the 2026-10-20 section below) then refuses it: each page reloads only
  on the build it knows.

## 🔴 2026-10-28: range pools open for free until you upgrade the range program (do this first)

**2026-10-31: the upgrade is proposal #22, approved by both members. It executes on Day 2, the
section above.**

**Why it is urgent.** #19 ran on 2026-10-27 and made both range fee tiers, so on the range program
running now anyone can open a range pool without paying. None was open on 2026-10-28. You ruled on
2026-10-25 that opening one costs 0.5 SOL, paid to the venue; the program change is pull request
#1019 (merging it changes nothing on chain). It reaches mainnet only through a vault upgrade, which
waits 48 hours. Pools opened before it stay open; the upgrade charges only new openings.

**How the money moves.**

- Whoever opens a range pool after the upgrade pays 0.5 SOL to the vault
  `GRMtSxgseKdesExU1BQ22abEspTXV55UPcLaHCd18osd`. It is never refunded; the opener earns nothing
  from it.
- On every swap the pool takes 1% of the swap: positions in range share 84% of that fee, the
  vault 10.4%, the island's Workshop 5.6%.
- The upgrade itself: the deploy wallet parks 7.758 SOL in the upload for the 48 hours and gets it
  back when the upgrade runs. About 0.06 SOL is spent for good (0.052 SOL to make the program
  account larger, plus network fees). Member A spends about 0.0046 SOL on the proposal.

**What to send:** the batch table in the 2026-10-29 section above replaces this one. For the range
upgrade alone it would be 7.85 SOL to the deploy wallet and 0.02 SOL to member A.

**Never approve or execute this upgrade in the Squads app.** Only the pack's page reads the
uploaded program back from the chain and refuses a wrong build. On the page, read back the
proposal number it shows (#22 or later, called #N below) before every press. The pack is
`C:\Users\jimbo\solana-launch-release-2026-09-26\range-pools-open-fee-upgrade-2026-10`; its
`START-HERE.md` has the same steps with every "if this goes wrong". Two things in that paper are
out of date since #19 ran: its warnings about #19, and its "after Day 2: the fee tiers" section.
Skip both. Skip its optional roll-back steps (11a to 11e, 13b, 14b) too.

### Day 0 (about 40 minutes)

1. **Send the SOL** in the batch table at the top of this file.
2. **Check the key file is the deploy wallet's.** You should see
   `CqcVvaMvesrSKrUSbqBqr9mLjKLJuYqhaXg1gXpR41cg`; anything else, stop.

   ```powershell
   & "C:\Users\jimbo\.local\share\solana\install\releases\stable-6a8c724a9ed8f093127ef6066e0bcfb074193cc3\solana-release\bin\solana.exe" address -k "C:\Users\jimbo\solana-keys\mainnet\tegridy-launch-deployer.json"
   ```

3. **Run the check before anything is spent** (reads only). It must end
   `RESULT: every line passed`. An `ALARM` that a range fee tier already exists is expected now.

   ```powershell
   node "C:\Users\jimbo\solana-launch-release-2026-09-26\range-pools-open-fee-upgrade-2026-10\scripts\1-preflight.mjs"
   ```

4. **Ask how much room the program needs** (reads only). You should see
   `RESULT: the enlarge will be exactly 10,240 bytes.`

   ```powershell
   node "C:\Users\jimbo\solana-launch-release-2026-09-26\range-pools-open-fee-upgrade-2026-10\scripts\2-check-before-enlarge.mjs"
   ```

5. **Add the room** (the deploy wallet signs; 0.052 SOL for good). One window only; wait for it to
   end with `RESULT: the room is there.` Never type `solana program extend` yourself.

   ```powershell
   node "C:\Users\jimbo\solana-launch-release-2026-09-26\range-pools-open-fee-upgrade-2026-10\scripts\2b-enlarge.mjs" --send --keypair "C:\Users\jimbo\solana-keys\mainnet\tegridy-launch-deployer.json"
   ```

6. **Run step 4 again.** It should now say `REFUSED` with `ALREADY 1,533,021 bytes`: the right answer.
7. **Make the one-time upload key.** The address after `pubkey:` is your BUFFER ADDRESS: copy it.

   ```powershell
   & "C:\Users\jimbo\.local\share\solana\install\releases\stable-6a8c724a9ed8f093127ef6066e0bcfb074193cc3\solana-release\bin\solana-keygen.exe" new --no-bip39-passphrase --outfile "C:\Users\jimbo\solana-launch-release-2026-09-26\range-pools-open-fee-upgrade-2026-10\owner-run\upgrade-buffer-keypair.json"
   ```

8. **Upload** (the deploy wallet signs; parks 7.758 SOL). Several minutes, about 1,500 small
   transactions. If it stops, run the same line again: it carries on and does not pay twice.

   ```powershell
   & "C:\Users\jimbo\.local\share\solana\install\releases\stable-6a8c724a9ed8f093127ef6066e0bcfb074193cc3\solana-release\bin\solana.exe" program write-buffer "C:\Users\jimbo\solana-launch-release-2026-09-26\range-pools-open-fee-upgrade-2026-10\binary-to-deploy\raydium_clmm.open-fee-1e896e1e.mainnet.so" --buffer "C:\Users\jimbo\solana-launch-release-2026-09-26\range-pools-open-fee-upgrade-2026-10\owner-run\upgrade-buffer-keypair.json" --buffer-authority "C:\Users\jimbo\solana-keys\mainnet\tegridy-launch-deployer.json" --keypair "C:\Users\jimbo\solana-keys\mainnet\tegridy-launch-deployer.json" --with-compute-unit-price 10000 --url https://api.mainnet-beta.solana.com
   ```

9. **Check the upload before handing it over** (reads only). You should see sha256
   `1e896e1ec8ebd2b7a8d55c56fdd0ee4e4815a908bde42bc31e965a317ff8d95e` and
   `RESULT: every line passed. This buffer may now be handed to the vault.`

   ```powershell
   node "C:\Users\jimbo\solana-launch-release-2026-09-26\range-pools-open-fee-upgrade-2026-10\scripts\3-verify-buffer.mjs" --buffer <BUFFER ADDRESS> --stage uploaded
   ```

10. **Hand the upload to the vault** (the deploy wallet signs). You should see
    `Authority: GRMtSxgseKdesExU1BQ22abEspTXV55UPcLaHCd18osd`.

    ```powershell
    & "C:\Users\jimbo\.local\share\solana\install\releases\stable-6a8c724a9ed8f093127ef6066e0bcfb074193cc3\solana-release\bin\solana.exe" program set-buffer-authority <BUFFER ADDRESS> --buffer-authority "C:\Users\jimbo\solana-keys\mainnet\tegridy-launch-deployer.json" --new-buffer-authority GRMtSxgseKdesExU1BQ22abEspTXV55UPcLaHCd18osd --keypair "C:\Users\jimbo\solana-keys\mainnet\tegridy-launch-deployer.json" --url https://api.mainnet-beta.solana.com
    ```

11. **Check it again** (reads only). You should see `RESULT: every line passed. This buffer may be proposed.`

    ```powershell
    node "C:\Users\jimbo\solana-launch-release-2026-09-26\range-pools-open-fee-upgrade-2026-10\scripts\3-verify-buffer.mjs" --buffer <BUFFER ADDRESS>
    ```

12. **Start the signing page**, and open **http://127.0.0.1:5599/** in ONE tab of the browser with
    your wallet. It shows a yellow bar, **MAINNET: real money**.

    ```powershell
    node "C:\Users\jimbo\solana-launch-release-2026-09-26\range-pools-open-fee-upgrade-2026-10\proposer\serve.mjs"
    ```

13. **Member A proposes.** Connect member A, pick **Upgrade the range program: opening a range pool
    costs 0.5 SOL**, paste the BUFFER ADDRESS in the first box (leave the second as filled in), click
    **Check these addresses**. Every line green, among them sha256 `1e896e1e…`. Read back the
    number on the button (#N, not #21), then press **Sign proposal #N**. You should see
    `Done: proposal #N is created and you approved it.` **Write down #N.**
14. **Member B approves; this starts the 48 hours.** **Disconnect / switch wallet**, connect member
    B, pick the same item. Read back "#N", press **Approve proposal #N**, then **Check again**.
    **Write down the time it says #N is held until.** Then press Ctrl+C in the page's window.

### Day 2 (at or after the time you wrote down)

15. **Execute.** Start the page again (step 12), connect either member, pick the same item. When it
    says **Ready to execute.**, read back "#N" and press **EXECUTE proposal #N**. You should see
    `Done: proposal #N is EXECUTED.` The 7.758 SOL is back in the deploy wallet. If the page says
    `UNKNOWN`, do not sign again: go to step 16.
16. **Check the result** (reads only). It should end
    `RESULT: the upgrade is live: opening a range pool now costs 0.5 SOL, paid to the vault.` and,
    since the 1% tier exists, show a stranger opening a pool on it paying the vault exactly 0.5 SOL.

    ```powershell
    node "C:\Users\jimbo\solana-launch-release-2026-09-26\range-pools-open-fee-upgrade-2026-10\scripts\4-verify-after-upgrade.mjs" --buffer <BUFFER ADDRESS>
    ```

### After Day 2

- **Merge #1021** (your word): the Range card then says opening a pool costs 0.5 SOL.
- **Open the first pool, BAYLA/SOL on the 1% tier.** Nothing on the site opens a range pool yet;
  a session is building that screen. You decide who opens it, at what starting price (the opener
  sets it), and how much BAYLA and SOL go in.
- **Mark this section done.**

## 🔴 2026-10-24, 17:03 UTC: the pool program was rolled back by mistake; re-upgrade postponed

Read on chain on 2026-10-24 at 17:07 UTC. Newer than the section below.

**What happened.** Proposal #16, the pre-staged roll-back, was executed at 17:03:00 UTC; the one
meant was #18.
- The pool program `EKS4C6xvV9A5DMWaWtVnFvi7ru78EhqRAoddEMpQ2BtT` runs the old build `88b98aa9`
  again (slot 460,927,956). It is still held by the vault.
- Both pools trade, and the pack's check after a roll-back passed.
- **#18 is dead.** It would have returned the roll-back buffer's SOL, but #16 used that buffer up,
  and the buffer's 3.514 SOL went back to the paying wallet. #18 can never execute. Leave it.
- **#20 is untouched.** It renames the two BAYLA pool shares from 2026-10-25 09:07:08 UTC, and it
  does not depend on which pool build runs.

**You postponed the re-upgrade** ("im not tryna lock my sol again tbh"). Its plan is
`C:\Users\jimbo\solana-launch-release-2026-09-26\pool-program-upgrade-2026-10\RE-UPGRADE-2026-10-24.md`.
No enlarge is needed: the program account is still large enough. As written, the plan also
pre-stages a roll-back (your choice on 2026-10-24); decide that again when you do it.

**What stays off until the re-upgrade:**
- **The launch-tier gate. Anyone can open a pool on the launch tier (fee tier 0) the public way,
  which skips the venue's 0.15 SOL opening fee and the 1% public tier (0.16% of each trade to the
  venue there, 0.05% on the launch tier).**
- The share-naming instruction (`create_lp_metadata`): no new pool's share can get a name record,
  so the "name every pool share" work waits. The two BAYLA records already exist.
- The site's wording about the pool program (from #776) says it has both. **Pull request #991**
  (not merged; your word) puts the wording, the address registry and the local test chain back on
  the old build. Until it merges, the site says more than the program does. No page of the site
  calls the missing instruction. On re-upgrade day a session undoes #991 again; the plan's step
  R15b says how.

**Before you do the re-upgrade:** in the 2026-10-29 batch, the table at the top of this file
replaces the two amounts below.
- ⬜ Send the paying wallet `CqcVvaMvesrSKrUSbqBqr9mLjKLJuYqhaXg1gXpR41cg` **3.69 SOL**, or **7.21
  SOL** if you pre-stage a roll-back again. You are moving its 7.281902 SOL to
  `Upmhw8i6RSLXoj4yGzq9ZYLXb4UzZMRm7BSX8BxCdEd` now, so it will be empty. The upload's 3.68 SOL
  comes back when the upgrade executes.
- ⬜ Send member A `5QHzAqbGk3W8qGRBHCMyWjhLXf8YJcs3yPEh14Ymcwgz` **0.02 SOL**. It holds 0.0043,
  and each proposal costs it 0.0046.
- ⬜ Then follow the plan: today's steps, and the execute 48 hours after member B's approval.

**Your decision: unpausing launches (paused until at least 2026-10-26 08:00 UTC).** The re-upgrade
does not have to come first. A graduation opens its pool through the launcher, at the launcher's
own address, and the old build does that just as well. A stranger's pool on the launch tier cannot
take that address. The gap above costs fees whether launches are paused or not.

---

## 🔴 2026-10-24: what is left after upgrade Day 2 (read this first)

Read on chain and on GitHub on 2026-10-24, about 03:30 UTC.

**Done on 2026-10-22 and 23:**

- The Base BRB/WETH pool `0x48A7CADc6b785654Ba6BB620cc2B8352631D08D0` pays the venue its cut
  again: the L2 Safe ran `harvest()` (Safe transaction 5, tx
  `0x49284b556086b0768ac9fa4999fd8d5c62112d215b49ae23116000c59c89e796`). The old NFT pool factory
  `0xbB8E49Ba4e3A85E2B8B70e00208770F429B56F5B` is paused (governance Safe transaction 0).
- Upgrade Day 2: the ladder runs its four-year build (#17), and the pool program is the build
  `1e55bcdc` (#15, executed 08:44:16 UTC, slot 460,379,427). Each pack's step 16 passed, including
  the launch tier refusing a stranger's pool. The three upgrade-day files are in `artifacts\`. Both
  pool shares have their name records, and the rename (#20) is approved by both members.
- Merged: #776, #942, #695 (migration 027 applied first), #956, #926, #932, #940, #943, #963 and
  #967. `JUPITER_API_KEY` is set in Vercel for Production. The island was sent the range-fee date.

**Left, in this order:**

1. ✅ **Done 2026-10-27 03:52:39 UTC: the owner executed #19** (transaction
   `5t4B2D81y5Gvj8uLkEKVZ8L8T3CUW4Akf68X2PWZqi2C4Hy8USUYwtz21hhaNZ2rR4c67aUE8xTfoGYRyXFvFa3v`).
   Both tiers are live, 1% and 0.25%, each with the island split; `6-verify-tiers.mjs` passed the
   same day. The site reads only the 1% tier (`RANGE_POOLS_OPEN` went on with #1011 on 10-25).
   **Until the range program charges the 0.5 SOL opening fee (#1019), anyone may open a range
   pool on either tier for free.** The steps it took, kept for the record:

   ~~**Execute the range fee tiers (#19).**~~ The public notice said no sooner than
   2026-10-23 14:00 UTC. The folder's START-HERE, steps 4 and 5:

   ```bash
   node "C:\Users\jimbo\solana-launch-release-2026-09-26\range-pools-tiers-2026-10\scripts\5-record-notice.mjs"
   ```
   ```bash
   node "C:\Users\jimbo\solana-launch-release-2026-09-26\range-pools-tiers-2026-10\proposer\serve.mjs"
   ```

   Open **http://127.0.0.1:5499/**, connect either member, and press **EXECUTE proposal #19**. You
   should see `Done: proposal #19 is EXECUTED. Run 6-verify-tiers.mjs.` Then:

   ```bash
   node "C:\Users\jimbo\solana-launch-release-2026-09-26\range-pools-tiers-2026-10\scripts\6-verify-tiers.mjs"
   ```

   After that a session opens the one-line pull request that turns `RANGE_POOLS_OPEN` on. Until it
   merges, the Range tab and the range pools in the swap route stay hidden.

2. ✅ **Done 2026-10-27 03:52 UTC: the owner executed #20** (transaction
   `M2KuWgiLRPSCyYbRFCCa63gVsMmSZG1BbLYNGBxfGtZhtNqU9XSNyBDVUh3wXqbnTJA5XNEuQGFJLEHBPLmNzxY`);
   `6-read-names.mjs --expect renamed` passed the same day. A try at #18 a minute later failed
   on chain, as expected (its buffer was closed on 10-24); it cost only the network fee.
   The steps, kept for the record: ~~**Day 4, Sunday 2026-10-25, from 09:07 UTC: the pool pack's step 22.**~~ Start the page, open
   **http://127.0.0.1:5299/**, connect a member and execute **#20** (the rename to "Bayla LP SOL"
   and "Bayla LP USDC"):

   ```bash
   node "C:\Users\jimbo\solana-launch-release-2026-09-26\pool-program-upgrade-2026-10\proposer\serve.mjs"
   ```

   Skip step 22b: #18 can never execute now (see the section above, 17:03 UTC). Then steps 23
   and 24.

3. ⬜ **#968, Every position:** the Solana LP page lists every holder of each of our pools, with the
   connected wallet's rows marked. The owner said "merge 968 when green" on 2026-10-24, and a
   session merges it once every check passes and GitHub reads it `CLEAN`. If it is still open, ask
   a session to bring trunk in again.

4. ⬜ **Decisions:** the keeper bot #844 (fund a small keeper, or close the pull request); the 0.25%
   fee tier proposal (it unblocks #887 and #880, and #877 also needs its 7 days' public notice);
   #824 and #817 wait for their deploys.

5. ⬜ **The BAYLA December refill.** Pick the amount by 2026-11-15 (7,703,866.368 BAYLA is the
   recommendation). The second approval is due by 2026-12-21 15:32:16 UTC, and the execute runs from
   2026-12-23 15:32:16 UTC: the ladder pack's steps R1 to R4.

**How merges work now:** a session merges a pull request only when the owner names it ("merge 968").
A general "merge what you can" is refused as a production deploy.

---

## 2026-10-24: Cardano swap (you: "cardano in every aspect")

The swap is **open** (`CARDANO_SWAP_OPEN = true`), on your word: "Go live without the venue fee
for now, and add it when the treasury exists". Plan and rulings: [`CARDANO_PLAN.md`](CARDANO_PLAN.md).

1. ✅ **The venue's two-key Cardano treasury** is the Eternl Pro multi-sig wallet
   "memetics.finance" (made 2026-10-31), registered in `frontend/src/lib/cardano/venueFee.ts`
   2026-11-07. Spending and staking each need both keys: proven on mainnet 2026-11-07 by a 3 ADA
   send carrying exactly those two signatures (tx `06c0fc16…`). Cardano swaps of about 200 ADA or
   more now pay 0.5% of their ADA side to it (under that no venue fee is charged: a Cardano output
   must hold about 1 ADA). Still yours:
   - ⬜ Confirm the two keys come from **two different 24-word phrases** (the chain cannot show it).
   - ⬜ Move key B to your phone, the two phrases on paper in two places: today both keys sit in
     one Eternl on one PC.
   - ⬜ After the merge, one real swap of at least 200 ADA shows the fee line live.
2. ✅ **Koios key** set as `KOIOS_API_KEY` on Vercel (Production), 2026-10-24.
3. ✅ **Real swaps walked on mainnet**, 2026-10-24, from key A: a buy (25 ADA for 1,580.426944 MIN)
   and a sell (the same MIN for 24.532531 ADA), each filled at exactly the quoted amount.

Next after that: our own Cardano pools (plan Part 2), which ends in an audit you pay for. Every
step left before you can add liquidity is in the 2026-11-07 section at the top of this file.

## 2026-10-24: for later, Jupiter's paid plan (you: "stay on free now")

- ⬜ **Jupiter's Developer plan, $25 a month**, on the "memetics" org that owns
  `JUPITER_API_KEY`. It allows 10 requests a second; the free key allows 1 (developers.jup.ag/pricing,
  read 2026-10-24). Why it matters: on the free key, Buy spaces its five exact quotes one a second,
  so they take at least 5 seconds to firm up. After you upgrade, tell a session: it removes that
  spacing, a small code change. Until then nothing is broken, only slower.

---

## 2026-10-24: Cardano pools, your decisions before the audit

Our copy of Minswap V2 changes one constant (your fee share, below) and is proven to build into
Minswap's mainnet scripts byte for byte everywhere else; the 48-hour, two-key lock that fixes
CertiK's MIN-01 is written and tested. Nothing is deployed. Brief for the auditor, and the detail
behind each item: [`CARDANO_AUDIT_SCOPE.md`](CARDANO_AUDIT_SCOPE.md).

- ✅ **Fees** (you: "0.3% fee, venue under 1/6"): 0.3% per trade; the venue takes 13.33% of it
  (about 0.04% of the trade), LPs the rest. It needed Minswap's floor lowered, one line of their code.
- ✅ **Split** (you: "Quarterly, like EVM"): the whole share goes to the treasury, and the
  30/35/35 (later 10/45/45) is paid from there each quarter.
- ✅ **The treasury** (you: "Two keys, like the vault"): your Eternl multi-sig wallet
  "memetics.finance" (Eternl Pro, made 2026-10-31; not Lace, whose shared wallets are a
  testnet-only beta that Lace 2.x drops), proven on mainnet 2026-11-07. Its payment and stake
  parts each need both keys. The same address goes in the lock's `treasury` and the batcher's
  `sweep`: [`CARDANO_AUDIT_SCOPE.md`](CARDANO_AUDIT_SCOPE.md) section 4 names it whole.
- ⬜ **The licence.** Minswap's files say GPL-3.0 in one place and Apache-2.0 in another. A
  lawyer's read is owed before any deploy.
- ✅ **Who holds the lock's two owner keys** (you: "Use your picks", 2026-11-08): mem2 (key A) and
  mem (key B).
- ✅ **Where the batcher runs** (your ruling of 2026-10-25): a new Railway project, its key made on
  the server and never copied. The project exists since 2026-11-08.
- ⬜ **Which auditor.** The scope is the one-line patch and the pool validator it changes, the
  lock, the deploy parameters and the batcher.

The licence and the auditor are steps 4 and 8 of the 2026-11-07 section at the top, with
everything else left.

---

## ✅ 2026-10-22: two merges only you can press (both done)

A session's merge was refused on 2026-10-22 as a production deploy, after a general "merge". A
second word that names the one PR ("merge 930") has let a merge through before, but not always.
So press these two yourself, or name each one to a session when it is ready. Each takes one
command.

- ✅ **Done 2026-10-22 10:53 UTC** (merge commit `592ad1833`, Vercel deployed it 11:04 UTC).
  **Merge #930** (notes only: 40 added lines in `NOTES.md`, nothing removed, no change a visitor
  sees). Trunk is merged into it. On 2026-10-22 its checks were still running, with none failed.
  When it is done, check it first:

  ```bash
  gh pr view 930 --json mergeStateStatus,headRefOid --jq '"\(.mergeStateStatus) \(.headRefOid)"'
  ```

  **You should see** `CLEAN` and a head that begins `c63cd3d9e`. Then:

  ```bash
  gh pr merge 930 --merge --match-head-commit c63cd3d9ec2aa22e5d73321a20e0ec224aea9583
  ```

  If the head is different, or it says anything but `CLEAN`, do not merge: ask a session to look.
  (#933, the splash art held still under reduced motion, merged 2026-10-22 at 10:36 UTC and is
  live.)

- ✅ **Done 2026-10-23 15:55 UTC** (merge commit `e1ff3b467`, Vercel deployed it 15:59 UTC). Pool
  proposal #15 executed at 08:44:16 UTC in slot 460,379,427; mainnet runs `1e55bcdc…`, and the
  record is in `solana/tegridy-amm/MAINNET_RUNBOOK.md` section 4b. Left from it: tick O-0929-10
  (below) once the explorer's security tab shows the new text.
  **Merge #776 within the hour after the pool upgrade executes on Day 2** (pool proposal #15,
  executable from 2026-10-23 06:20:22 UTC, read on chain 2026-10-22; the ladder's #17 follows at
  06:37:12). Not before: until the execute, everything
  #776 says about mainnet is false. It is a draft, level with trunk at `cdacf9c49`, and keeps
  three checks red on purpose until the execute. The steps are the checklist at the top of its
  description, in order: the pack's check after the upgrade, the four values of the record
  (`read-upgrade-record.mjs`), the changelog line, the copy of the three staged files (then
  `genesis-accounts.mjs` must end `wrote 9 accounts`), trunk merged in again, the checks, and
  only then your merge. A session does every step but the merge: tell one "the pool upgrade
  executed" and give it the minute.

---

## 2026-10-21: the position link's two limits (nothing to do unless wallets report refusals)

A range position NFT's link, `/position/<id>.json`, has two limits, both Vercel env vars:
`POSITION_IP_RPM` (default 60 a minute per caller; an IPv6 caller counts by its /64) and
`POSITION_GLOBAL_RPM` (default 600 a minute, shared by everyone). Two limits remain by design:
about ten callers at the per-caller cap can fill the shared one for a minute (documents the edge
already holds keep serving; a new link gets a 503 and wallets retry), and a big wallet indexer
reading many new positions from one address can get 429s. If either is reported, raise the env
var, or add a Vercel firewall rate rule on `/position/*`.

## 🔴 2026-10-20: the BAYLA ladder's four-year upgrade and the December refill

Newer than every section below. You decided on 2026-10-19: keep the four-year change, with the
upgrade's Day 0 between Mon 2026-11-16 and Mon 2026-11-30. **Day 0 was brought forward and done
on 2026-10-21:** ladder proposal #17, approved by both members at 06:37:12 UTC, can execute from
Fri 2026-10-23 06:37:12 UTC (read on chain 2026-10-22). This section replaces the 2026-10-15
item "BAYLA ladder rewards stop 2026-12-23T15:32Z" [was O-1009-10].

**What the upgrade changes.** One number in the ladder program: how long a refill of the reward
pot is paid out over, 90 days today and 4 years after. The 2,000,000 refill of 2026-09-24 pays
22,678.62 BAYLA a day and stops at **2026-12-23 15:32:16 UTC**; spread over 4 years, the same
amount would pay 1,369.79 a day. Stakes, locks and the early-exit fee do not change.

**How the money moves.** Stakers earn BAYLA from the reward pot, shared every second by weight
(the amount staked times the lock boost: 0.40x for 7 days up to 4.00x for 4 years, fixed when
they stake). The venue earns nothing from the ladder. Early-exit fees go into the reward pot and
pay nobody until a later refill names them. **BAYLA sent into the pot never comes back out, and
the daily rate cannot be lowered for the 4 years.** Your own two 4-year stakes hold 8.8% of the
weight, so about 8.8% of any refill comes back to you.

### Your decisions, by Sun 2026-11-15

**Decided 2026-10-30: keep today's rate, 22,678.62 BAYLA a day, for the full four years, paid by
the island's Workshop.**
- **Refill exactly 33,110,782 BAYLA.** That is today's rate (262,484 raw a second) times the
  ladder's fixed window of 1,460 days (126,144,000 seconds), rounded up to a whole BAYLA; 0.304 of
  it stays unpaid in the pot. The 33,133,461 said on 2026-10-30 counted 1,461 days: it is 22,679.304
  too much, and would raise the rate slightly to 22,694.08 a day.
- **Ask the Workshop for it in writing**: the ask is drafted at
  `C:\Users\jimbo\OneDrive\Desktop\island-handoff\refill-ask-2026-10-30.txt` (corrected to
  33,110,782 on 2026-10-31); you send it. The Workshop held 58,300,000.81 BAYLA on 2026-10-29.
- **This rate is above the 27.64% cap** in the table below: "lock 4 years and leave early" pays
  more than an honest shorter lock. Your call stands; this line is only a reminder.
- Stakers then keep earning at today's rate until about 2030-12-22, if the refill executes on
  12-23. Tell them so, with that date.

The options as they were laid out on 2026-10-20:

- ✅ **The refill amount** (decided above). Read on 2026-10-20 (weight 45,272,392; 50 stakes; 23 wallets). The
  rates are a year's rewards over the amount staked:

  | Refill, exact (BAYLA) | Per day | 4-year lock | 1.00x lock | 7-day lock | Value on 10-20 | Under the 27.64% cap? |
  |---|---|---|---|---|---|---|
  | 1,999,886.976 (the "2M" of last time) | 1,369.79 | 4.4% | 1.1% | 0.44% | about $1,200 | yes, always |
  | **7,703,866.368 (recommended)** | **5,276.62** | **17.0%** | **4.25%** | **1.70%** | **about $4,670** | **yes, even if only today's 4-year lockers stay** |
  | 11,336,687.424 | 7,764.85 | 25.0% | 6.3% | 2.5% | about $6,870 | until about 2028-09-20 |
  | 12,515,250.816 | 8,572.09 | 27.6% | 6.9% | 2.8% | about $7,580 | only at today's exact weight |
  | 33,110,781.696 (today's rate) | 22,678.62 | 73% | 18% | 7.3% | about $20,050 | no |

  The cap is 27.64% a year for a 4-year lock: above it, "lock 4 years and leave early" pays more
  than an honest shorter lock. Why 7.70M: if every staker except today's 4-year lockers left,
  weight would fall to 27,867,557, and 7.70M still stays under the cap. Too big is permanent; too
  small can be topped up, but a top-up must bring at least the daily rate times the days since the
  last refill (1,925,966.592 after one year at 7.70M), so a top-up is cheapest early. Each amount
  above is an exact multiple of the window (126,144,000 raw); any other amount leaves up to 126.144
  BAYLA unpaid in the pot. The smallest refill that pays anything is 5,802.624 BAYLA, not the
  "about 5,700" the pack's R1 says. Values use about $0.0006 a BAYLA; buying that much on the
  market would move the price.
- ✅ **Who pays for it** (decided above: the Workshop). The team's wallets hold about 44,706 BAYLA free (about $27). The
  2,000,000 of 2026-09-24 came from the island's Workshop,
  `G2EHPseTXetHbBvvRDs27XQyXfQikXXyxP9uMbsKrbu`, which held 58,300,000 on 2026-10-20 (135,491,275
  on 2026-09-24). Ask the island in writing, early, for the amount and for its OK that the BAYLA
  passes through the vault's BAYLA account: the split agreement says neither side holds the
  other's coin.
- ⬜ **Tell the stakers, with dates.** At today's rate there is no cut. (Every other amount above
  is a cut from today's 22,678.62 a day; the recommended one is 77% lower.) Early-exit fees after 12-23 sit in the pot until a big
  top-up or the window's end in 2030: say so too.

### The steps, in order (UTC)

| When | What | Who |
|---|---|---|
| ✅ Before Day 0 (done) | Start GitHub's build of the four-year program (below). Send 2.65 SOL to the paying wallet and 0.06 SOL to member A (below). | you |
| ✅ **Day 0, done 2026-10-21** (planned Mon 11-16 to Mon 11-30) | Steps 1 to 14 of `C:\Users\jimbo\solana-launch-release-2026-09-26\ladder-four-year-upgrade-2026-10\START-HERE.md`: upload, hand over, propose, approve. About 40 minutes. Proposal #17. | you, both members |
| **Day 2, Fri 10-23 from 06:37:12** (48 hours after step 14; the page names the minute) | Steps 15 and 16: execute, check. Then merge its pull request, #942 (branch `feat/bayla-ladder-four-year-gated`). | either member |
| ✅ Done 2026-10-20 (due by Fri 12-18) | The refill page is built (the ladder pack's refill step). It must refuse unless the four-year program is live. | a session |
| Fri 12-18 to Sun 12-20 | A session runs the ladder's sweep (anyone may: it moves 35,713.98 BAYLA of emergency-exit fees into the pot). Send the refill BAYLA to the vault's BAYLA account `4HUXwHSie4q52eZiazheRqTHCABQZXJ4Yx3GkdBAwavy`, a tiny test amount first. Member A proposes the refill on the refill page. | you, member A, a session |
| **By Mon 12-21 15:32:16** | Member B's approval, the second one. The 48 hours run from it. | member B |
| **Wed 12-23 15:32:16, or just after** | Execute the refill. Rewards then run to 2030-12-22. Every hour later pays stakers nothing. | either member |

The latest the pack allows: Day 0 by 12-13 15:32:16 (room for one failed round), the upgrade's
second approval by 12-18 15:32:16, its execute by 12-20 15:32:16.

**GitHub's build.** It only builds; it never deploys. Run it from the repo folder:

```powershell
gh workflow run solana-deploy-artifact.yml --repo fomotsar-commits/tegridy-farms --ref feat/bayla-ladder-four-year-gated -f program=bayla-ladder -f cluster=mainnet -f program_id=EJLP5GEJXEyPTdoKbGtp2xJiREJpE4DkHSWbVEs9FfUQ -f deployer=Fu7mNAv67sRbKynEp7gpPLaaEGHcE2R5Sq89AMTEtTb6
```

**You should see** the run's log print sha256
`e0fd775d59b2eed1d356fc341b1c0acdcf6254d3928e24cc46308fbc5654a6bd`, the same as the pack's
`binary-to-deploy` file. Any other value: stop and say so before Day 0.

**The wallets.**

- The paying wallet is the ladder's old deployer, `Fu7mNAv67sRbKynEp7gpPLaaEGHcE2R5Sq89AMTEtTb6`
  (0.18 SOL on 2026-10-20). Send it 2.65 SOL; the 2.62 SOL parked in the upload comes back on Day 2.
- Member A, `5QHzAqbGk3W8qGRBHCMyWjhLXf8YJcs3yPEh14Ymcwgz`, held 0.001 SOL: not enough for one
  proposal. Send it 0.06 SOL: 0.05 covers both upgrade packs, the rest the refill proposal.
- Member B, `6VHowW4pnD4WTGsXhqBp6yxGgC3EExVmYgebSrRNu2tY`, held 0.027 SOL: enough.

### What must never happen

- **The refill executed while the 90-day program is live.** 7.70M would then pay out in about
  three months, at about 276% a year, and the rate could not be lowered. The upgrade executes
  first; the refill page refuses otherwise.
- **An address copied from your wallet's history.** Seven seconds after the Workshop's 2,000,000
  reached you, a look-alike, `G2EHCBHQFRppk9dKMJBfr4xtkf47YMWsoiXWRS9Ltrbu`, sent you dust. Take
  every address from this page or `frontend/scripts/addresses.json`.
- **SOL or BAYLA sent to the vault "to be safe".** Anything in the vault leaves only through a
  proposal and another 48 hours.

### Corrections to the lists below

- **"Name the staking receipt"** (2026-10-15 money list; O-1009-5): done on 2026-10-14 for the old
  Streamflow pool, whose receipt `g8W2HWmS1dKJwHHKDkR1k7SmtTTx7ic97z1ssAZ8NwN` now reads "Bayla
  Staking" / "sBAYLA". The ladder makes no receipt token at all, so there is nothing to name. A
  wallet receipt for the ladder needs a program change, an audit and its own upgrade: later, your
  call.
- **The pool-program upgrade** (O-1009-4): its pack was reworked on 2026-10-19 for the 48-hour
  lock and now prepares a roll-back on Day 0, so the paying wallet
  `CqcVvaMvesrSKrUSbqBqr9mLjKLJuYqhaXg1gXpR41cg` needs 7.40 SOL, not 3.90, and member A needs
  0.02 SOL. Its START-HERE has the steps. The three to-dos below now say so (2026-10-20).
- **Every vault action now waits 48 hours after its second approval** (Squads #14, 2026-10-19),
  an emergency pause too.

---

## 🔴 2026-10-18: the room ladders keep the ladder's law (six broadcasts, your signature)

Owner's word, 2026-10-18: "the staking exit needs to be 75 on solana eth base robinhood", then,
with the island's answer on the split (section 4), "The six room ladders keep the ladder's law":
an early exit costs the time left on the lock over four years, capped at 75%, as the BAYLA ladder
charges it. PR #885 ships `LighthouseLadder.sol` with that schedule (`penaltyFor`, cap
`MAX_EARLY_EXIT_PENALTY_BPS` 7_500, both doors), a deploy gate that refuses a flat rate or another
cap (L-INV-13 to 16), a funding script that refuses the flat builds, and a room card that reads
the pool it shows: a flat 25% on the six live pools, each position's own quote on the new ones,
no copy switch. The six live ladders still charge a flat 25% until you redeploy them: `docs/LADDER_EXIT_75_REDEPLOY.md`, phases A to E, Base first with QR as
the rehearsal, PEPE on Ethereum last, then hand the six addresses to an agent for the repin PR.
TOWELI staking's 75% is the venue's own call, PR #824, unchanged. The BAYLA ladder on Solana already
charges this schedule. The Streamflow rooms have no early exit. Robinhood has no room ladder and no
room coin ("do the same for robinhood too even though we wont be using it right now"): the kit is
prepared, not deployed, and deploys one under the same law with one command the day a room lives
there (`ROBINHOOD_STAKING_TOKEN=... ./script/ladders-75.sh robinhood ...`), the fee-remittance Safe
as notifier; rehearsed on a 4663 fork with WETH standing in.

---

## 🔴 2026-10-18: ship the NFT pool royalty fix (a new factory)

- ⬜ **Pause the old NFT pool factory** `0xbB8E49Ba4e3A85E2B8B70e00208770F429B56F5B` from the Safe
  `0xA36053477568Fb5382492F3A5970D35Fe896b7F8`: one `pause()`, free, and `unpause()` undoes it. Its pool template pays a buy's royalty out of the pool's own
  ETH, so a hostile collection can drain any pool made on it, and the NFT AMM tab lets anyone make
  one today. It has 0 pools, so nothing is lost yet.
- ⬜ **Deploy the new factory** with your key: one transaction, about 0.001 ETH at today's gas.
  It takes 0.25% a swap, your call of 2026-10-18 (the live one takes 0.5%). Then run the fork
  check. Every command and what you should see:
  [`NFT_POOL_FACTORY_REDEPLOY.md`](NFT_POOL_FACTORY_REDEPLOY.md). One call first: who owns it
  (the default is the same Safe as today).

---

## 🔴 2026-10-16: done tonight, and what changed on your list

Newer than the 2026-10-15 section below. That section's lists still stand, except where an item
is ticked here or there.

### Done on 2026-10-16

- ✅ **#841** (02:05 UTC): this list's 2026-10-15 section. **#840** (02:05 UTC): the /scan browser
  test is measured in a window where the page scrolls, and trunk's tests are green again.
  **#822** (04:36 UTC, its own session): the front-end pass, with #808 inside it.
- ✅ **Supabase migrations 024, 025 and 026** (02:51 to 02:52 UTC). Each was pasted from the repo
  after a read-only preflight, and each wrote its row into `public.schema_migrations`:
  - 024: the "Anyone can read" rules on `user_watchlist` and `user_favorites` are gone; the
    "Owner reads" rules stay.
  - 025: the public (anon) key can no longer insert, update or delete on `user_profiles`,
    `user_favorites`, `user_watchlist` and `votes`. Signed-in writes keep all twelve rights.
  - 026: `error_events` exists, with row-level security on, no public access, and only the
    server key able to write and delete.
- ✅ **Migration 023** (02:55 UTC): `prune_revoked_jwts()` can now be called only with the server
  key. Before, the public and signed-in keys could call it and clear revoked sign-ins. Its only
  caller, the sign-out code, already uses the server key.
- ✅ **Error reports are on.** Vercel Production `VITE_ERROR_ENDPOINT=/api/errors`, redeployed and
  read back from the live code (03:04 UTC). The operator check in the 2026-10-02 section answered
  `accepted: 1`. Its one test row clears with the 30-day delete, or remove it now with
  `delete from error_events where message = 'operator check';`.
- ✅ **Vercel build costs cut.** This billing cycle (Oct 3 to Nov 3) stood at $57.04 after 13 days,
  $45.28 of it build time, because every branch push built a preview on an 8-CPU machine. Now:
  Ignored Build Step is **Only build production**, the build machine is **Standard** (4 CPUs,
  8 GB) instead of Elastic, and builds run **one per branch** instead of skipping the queue.
  Speed Insights Plus ($10 a month) stays on, as you chose.

### What changed on your list

- ⬜ **Migration 022** (`native_orders` and `trade_offers`: close public reads) is still not
  applied. Its header asks for your decision first.
- ⬜ **Watch the first live build on the Standard machine** (the #822 deploy). If a build ever runs
  out of memory, set the build machine back to Enhanced in Vercel's Build and Deployment settings.
- **A pull request's "Vercel" check now shows as skipped.** Branches no longer build a preview.
  That is expected, not a failure: GitHub's own Build and E2E jobs still build and test every pull
  request.
- ⬜ **Two bills not looked at yet:** Alchemy and Upstash (Chrome was not signed in to either).
  Both services answer on the live site. Supabase is on the Pro plan; Railway is on its $5 plan
  with $1.78 used this cycle; the domain is paid to 2027-08-02.

---

## 🔴 2026-10-15: what merged today, what to know about money, and your list as it now stands

Where this section and the 2026-10-14 list below disagree, this one is newer. "Your list" here
replaces "Your list" in the 2026-10-14 section; every open item from it is carried below, so
nothing is lost.

### Merged or closed on 2026-10-15

- ✅ **Train #828** (02:50 UTC): #812 (notes and this list), #819 (add liquidity with one coin),
  #820 (the 24h average price on the Solana swap), #821 (a farm that stopped paying takes no new
  stake), #826 (money-review fixes), #793 (a tab left open across a deploy reloads once) and #800
  (the range program, as source only: its deploy is off, see the money list).
- ✅ **#813 and #831** (06:50 UTC, island session): the Solana review stays open while you take
  your time, and a shared link shows Bayla at the door.
- ✅ **Train #832** (13:18 UTC): #830 (a tab sliding under Towelie opens on the first press), #829
  (the token page's attestation line), #818 (the launch fee panels read the full history), #825
  (Pro Terminal on an upright iPad), #814 and #823 (notes).
- ✅ **Train #836** (13:19 UTC): #815 (every Solana pool listed before a token is searched), #833
  (a launch receipt is asked of a second host before it is called unreadable), #834 (the swap fee
  can only ever name the Ethereum treasury Safe on Ethereum) and #835 (bungalow charts stay
  within GeckoTerminal's limit; Irys token pictures show again).
- ✅ **#838** (13:49 UTC, island session): the new bar (Heat, Rooms, Lock, Launch, Swap), the
  drawer and the eight-link footer. It merged before its main test job finished, and trunk's
  browser tests then failed one check on /scan (the test needs the page to scroll; visitors are
  not affected). The island session is fixing the test.
- ✅ **Closed without merging:** #827 (a copy of #826's fix), #730 (replaced by #815), #823 (its
  notes shipped in #832), #660 and #658 (Streamflow's staking library pins web3.js 1.98.4
  exactly, so the bump installs two copies; revisit when Streamflow moves to 1.99).
- ✅ **Done by you:** Vercel Production `VITE_SWAP_FEE_RECIPIENT` is now the Ethereum treasury
  Safe `0x7D2620243EdAd69Ec81A53c4A063B07995A4Bd7d`, redeployed, and read back from the live site.
  This closes the 2026-10-14 item.

### Money: what to know

- 🔴 **New Ethereum launches send the protocol's fee share to the OLD staking payouts, forever.**
  LockerClaimer `0xD2Ac3dC13c6fd09855F0e4a077826983Aa66E6C7` forwards to the old
  RevenueDistributor `0xF993316E2fC079de4358c489A935E01e03E23E17` and cannot be re-pointed. After
  the staking release that money pays only the 16 old positions, while the launch page says it goes
  to "Tegridy stakers". Nothing has gone through it yet, and Ethereum launches are paused. The fix
  is a new LockerClaimer, deployed with or before the staking release. Your decision.
- 🔴 **The old staking contract owes more than it holds:** about 2.79M TOWELI short when read on
  2026-10-14, and it accrues about 71,220 TOWELI a day. TOWELI sent into it can only ever leave as
  staker rewards.
- **Our BAYLA/SOL pool sold BAYLA about 5% below the market** when checked on 2026-10-14, at the
  liquidity providers' expense (yours). Small at that week's volume: 7 swaps, about $118.

### Your list: free, no money (soonest first)

- ✅ **Done 2026-10-16, with 023 too (see the section above).** **Supabase migrations 024, 025 and 026, before 2026-10-16.** Paste them by hand in the SQL
  editor, in that order, in one sitting; never `supabase db push`. [was O-1009-2]
- ⬜ **Migration 027, then #695** (analytics kept 90 days). First run
  `select to_regclass('public.analytics_events');` and `select to_regclass('public.schema_migrations');`
  in the SQL editor: if either is null, say so before going further. Then paste
  `frontend/supabase/migrations/027_analytics_events_retention.sql`. Its first run deletes
  analytics older than 90 days, so export first if you want the old totals. Merging #695 before
  027 turns the hourly Data Retention job red.
- ✅ **Done 2026-10-22 ~02:10 UTC** (first count 02:12 UTC; the home page's volume line is live).
  **Migration 028, after the all-time volume PR merges** (free). Paste
  `frontend/supabase/migrations/028_venue_volume.sql` in the SQL editor (it needs only
  `public.schema_migrations`, not 027). Then Actions > Venue Volume > Run workflow once: the first
  run reads all of history in a few minutes; after that it runs hourly by itself. Until 028 is in,
  the job counts nothing and stays green, and the home page says the volume could not be read.
- ✅ **Done 2026-11-13 10:47 UTC** (on your word, in the SQL editor; checked by query: the rule
  names all seven sources, the ledger has 031, the five rows untouched).
  **Migration 031, BEFORE the "TVL and volume count everything" PR merges** (free). Paste
  `frontend/supabase/migrations/031_venue_volume_nft_sources.sql` in the SQL editor (it needs
  028 only). It lets the volume counter write two more rows: new loans on NFT Lending and sales
  on our own NFT order book. Merged before 031, the home page's volume line reads "could not be
  read" until 031 is in. After the merge, the next five-minute count writes both rows; check
  with `select source, swaps, usd, unpriced, last_error from venue_volume order by source;`.
- ⬜ **Migration 033, BEFORE the "HyperEVM on the site" PR merges** (free). Paste
  `frontend/supabase/migrations/033_venue_volume_hyperevm.sql` in the SQL editor (it needs 031).
  It lets the volume counter write one more row: swaps in our Uniswap V3 pools on HyperEVM.
  Merged before 033, the home page shows no volume figure until 033 is in and the row is
  written. Right after the merge, Actions > Venue Volume > Run workflow once, so the row is
  written at once instead of at the next hourly run; check with
  `select source, swaps, usd, counted_to, last_error from venue_volume order by source;`
  (a `hyperevm` row, 0 swaps until a pool trades).
- ⬜ **HyperEVM: deploy the pool opener** (one transaction, a few cents of HYPE; owner, 2026-11-26:
  anyone opens a pool for 0.23 HYPE, paid to the treasury Safe). In the deploy pack:
  `wsl.exe -e bash /mnt/c/Users/jimbo/hyperevm-deploy-2026-11/9-deploy-opener.sh`, then the
  keystore password. It records the address and reads it back (fee 0.23 HYPE, paid to `0x796c…38C0`).
  Then one small site change puts the address in `frontend/src/lib/chains/hyperEvmDeployment.ts`
  (`poolOpener`), and the open form appears on HyperEVM pools. Until then nothing changes.
- ⬜ **One sitting with real phones** [was O-1009-8], now with #722 (the Solana wallet list on a
  phone): on Android, does Phantom open its app, and does it connect by itself inside Phantom; in
  Trust's own browser, is Trust listed once; does the list fit a small phone. On a 320 by 568
  screen it scrolls about 50px because of the "No wallet was found in this browser" note: fewer
  words there is your call. Also: a Galaxy inside Phantom, adding liquidity from Trust on Android,
  the room doors and `/nb1` on an iPhone.
- ✅ **Merged 2026-10-17 02:22 UTC.** **#837** (points, Venue Score, tiers and competitions removed): you said to merge it when its
  checks are green. It waits for the /scan test fix to clear trunk first.
- ⬜ **GitHub security switches** (Dependency graph, Dependabot alerts, secret scanning, push
  protection) and **branch protection on `mvp-launch`** (none today, and its one ruleset is
  disabled; draft #776 keeps three checks red on purpose until upgrade day). [was O-1009-20, O-1009-7]
- ⬜ **Phantom's review form** for the "could be malicious" warning (pack:
  `phantom-flag-dispute.md`) and **Jupiter's verify form** for BAYLA. If either is filed, say so.
  [was O-1009-6]
- ⬜ **Phantom ticket #455104 (version 1 transactions).** PR #1154 merged 2026-11-08; what is
  left is in the 2026-11-08 section at the top.
- ⬜ **A free Jupiter developer key.** `lite-api.jup.ag` is being retired; another session's #839
  keeps swaps working without one, but a key is the lasting answer. [was O-1009-18]
- ⬜ **Small, whenever:** delete the stale Vercel project `tegridyfarms` (confirm on its Domains tab
  that it is the one behind `tegridyfarms-three`); look at Railway for a Solana indexer service;
  say who holds the key of the old fee wallet `DVGiHe98CzEf7VuCS6YpVDFnp38ubJmKNLt6aMJwAyER`.
  [was O-1009-12, O-1009-21]
- ⏸️ **GitLab's mirror secret** `GITLAB_MIRROR_SSH_KEY` stays parked, as you asked on 2026-10-02.
  On 2026-10-29 you paused the "Mirror to GitLab" job until it is set: it runs only by hand, so
  pushes to `mvp-launch` no longer go red, and the GitLab standby falls behind. To resume: set the
  secret, then `docs/GIT_HOSTING.md` 2C steps 5 and 6.

### Your list: items that cost money

- ⬜ **The staking release** (draft #824, pack
  `C:\Users\jimbo\dev\owner-packs\staking-release-2026-10\START-HERE.md`): the new staking
  contract with a 75% early-exit fee, paying the same rate as the old one
  (824300000000000000 wei a second). Ten contracts, about 24.7M gas: put at least 0.05 ETH in the
  owner wallet first. After the deploy, the pack's step 5 (`node scripts/fill-staking-release.mjs`)
  fills in every address for the site; a session commits it, you approve the merge, and 48 hours
  later the re-point. Both contracts together pay about 142,439 TOWELI a day (about 52M a year);
  you held about 906k on 2026-10-14. Decide the LockerClaimer (money list above) at the same time.
- ⬜ **The NFT launchpad redeploy** (draft #817, pack
  `C:\Users\jimbo\dev\owner-packs\launchpad-v2-redeploy-2026-10\START-HERE.md`): about 7.03M gas;
  the owner wallet held enough on 2026-10-14. Tell a session the new address; it fills #817.
- ⬜ **Name the staking receipt:** about 0.00024 SOL. From
  `C:\Users\jimbo\tegriddy-worktrees\lp-token-identity\frontend`, run
  `node scripts/streamflow-receipt-name.mjs` (signs nothing), then the same with
  `--broadcast --keypair <the pool authority's key file>`. The dry run passed on 2026-10-14.
  [was O-1009-5]
- ✅ **Day 0 done 2026-10-21**: proposals #15 (the upgrade) and #16 (the roll-back) approved by
  both members; #15 can execute from 2026-10-23 06:20:22 UTC. Day 2 is in the 2026-10-22 section
  above. **The pool-program upgrade** (the LP receipt names): 7.40 SOL in the deploy wallet
  `CqcVvaMvesrSKrUSbqBqr9mLjKLJuYqhaXg1gXpR41cg` and 0.02 SOL to member A `5QHzAqbGk3W8qGRBHCMyWjhLXf8YJcs3yPEh14Ymcwgz`
  (about 7.20 comes back: 3.68 on Day 2, 3.51 on Day 4), both multisig members on the pack's own
  page, in three sittings 48 hours apart. Tell a session first: #776 goes out in the hour of
  Day 2's execute. [was O-1009-4]
- ⬜ **The TOWELI staking top-up** you decided on 2026-09-17 (see the money list for the gap).
  Say which wallet; a session re-reads the numbers before and after. [was O-1009-1]
- ➡️ **Moved to the 2026-10-20 section above** (the amount, who pays, and the steps).
  **BAYLA ladder rewards stop 2026-12-23T15:32Z** unless reloaded. Decide the amount and the
  source by mid-November. [was O-1009-10]
- ⬜ **The other Ethereum redeploys** the audit fixes in #799 owe: the referral splitter alone
  (about 3.85M gas), beyond the staking release and the launchpad above.
- ⏸️ **The range program deploy is off**, by your word on 2026-10-14 ("range program: do the
  website-only steps"). #800 is merged as source only; its fee tiers and an outside review wait
  with it.

### Still being done by sessions (nothing needed from you)

- The /scan test fix (the island nav session), island PR 3 (#837) and the next island items.
- #822, the front-end pass (actions first on Pools, fewer words on the remaining pages), by its own
  session.
- #839 (swaps survive Jupiter's free host retiring) and a pools audit, by other sessions.
- Noted, not started: after the staking release, the ops monitors (revenue-watch, revenue-rails,
  caller-credit, verify-ownership, the indexer) must watch both staking contracts; two more
  em-dash counts (/yield, /eth-curve) move with outside reads like the room ones did; about 80
  old working folders are still on disk.

---

## 🔴 2026-10-14: what merged today, what is settled, and your list as it now stands

Where this section and the 2026-10-09 list below disagree, this one is newer. Your list here
replaces "Only you can do these" below; the old ids are kept in brackets so nothing is lost.

### Merged on 2026-10-14

- ✅ **Train #809** (11:03 UTC). It carried eleven pull requests, each now marked merged:
  #797 (a page is at the top before it is drawn), #807 (a section link lands on its section),
  #794 (the offline worker never stores the page under an asset's name), #798 (Pools, Earn and
  their tabs can be dressed in the studio), #803 (fewer words; small print in drop-downs),
  #805 (every swap in our own pool stops on its review; an unchecked Jupiter test run sends
  nothing; the DCA tab refuses Token-2022 coins), #806 (a sent swap holds Buy in every tab; no
  "Swap failed" for a lost answer), #804 (the Solana pool card reads like a pool), #802 (nine
  phone layout faults), #801 (the daily registry check reads who holds our Solana authorities;
  stale lines corrected) and #799 (the four open audit findings fixed in source; the deployed
  contracts still owe a redeploy, see the money list).
- ✅ **#811** (11:05 UTC): your art placements on 102 more surfaces, Pools and Earn included.
- ✅ **#810** (11:09 UTC): the Jungle Bay music nod in the footer, island page and empty History.
- Still open: #800 (range program phase 0; red on "Scan for secrets" with two false positives),
  #793 (a tab left open across a deploy reloads once; its own new test fails on both Safari
  projects), #808 (Earn and Liquidity buttons on a phone, another session's), and #776 (upgrade
  day only: do not merge).

### Settled: your rulings of 2026-10-13, and the calls made for you

Your words, 2026-10-13: always show the review for a swap in our own pool; audit findings are
fixed, never accepted ("we cannot have bad code ever"); fix every bug found; range pools only on
our own program, and no money to Raydium ever; the best VWAP, our own if it saves money; use as
few words as possible, with disclaimers in drop-downs; for the rest, do what is best. The calls
made under "the rest", now settled and being built:

- ✅ **D1:** when a wallet's answer is lost, Buy is held until the transaction's blockhash dies
  (2 minutes at most), with a "Turn Buy back on now" button. Built in #806.
- ✅ **D2:** two unchecked Jupiter test runs in a row offer our own pool's review instead. Built
  in #805.
- ✅ **D3:** the staking boost rounds up.
- ✅ **D5:** the DCA tab's $50 minimum check holds Start until it passes.
- ✅ **D6:** a pending-swap hold ends after 10 minutes at most. Built in #806.
- ✅ **D8:** fewer words wins everywhere, except what stays visible: how you earn and what the
  venue takes, one risk line where money goes in, warnings about an action in progress, and
  "not read" under a dash. Built in #803.
- ✅ **D9:** the range program uses Token-2022 position NFTs only; its keeper is the vault;
  anyone may open a pool; the issuer list is empty; BAYLA's liquidity stays where it is.
  Being built in #800.
- ✅ **D10:** add-with-one-coin swaps half as an ordinary swap, with the swap page's ordinary
  rules and fees, said in one line. This answers O-1009-15 below.
- ✅ **D11:** a farm or pool that no longer pays rewards is not offered for new deposits. It says
  it ended, with the date a read returned, and withdraw and claim keep working.

### Your list: free clicks, no money

- ⬜ **GitHub security switches** (free, about 5 minutes, Settings, Advanced Security). The
  Dependency graph, Dependabot alerts, secret scanning and push protection are all off.
  Dependabot stopped on 2026-09-21 because the graph is off. [was O-1009-20]
- ⬜ **GitHub branch protection** (free, about 10 minutes). `mvp-launch` has none, and its one
  ruleset, "121", is disabled. Draft #776 keeps three checks red on purpose until upgrade day;
  pick the required checks knowing that. [was O-1009-7]
- ⬜ **Vercel: delete the stale `tegridyfarms` project** (free, about 5 minutes). It has no Git
  repository connected; confirm on its Domains tab that it is the one behind
  `tegridyfarms-three` first. [was O-1009-12 and O-1009-21]
- ✅ **Done 2026-10-15 (see the section above).** **Vercel: fix `VITE_SWAP_FEE_RECIPIENT`** (free, a few minutes, then a redeploy). It held the
  Base treasury Safe `0x796c22ff58F24e4a5d07683d8A5c03Ec54dB38C0`, which has no contract on
  Ethereum. Set Production to the Ethereum treasury Safe `0x7D2620243EdAd69Ec81A53c4A063B07995A4Bd7d`.
  Once `fix/swap-fee-recipient-chain-bound` ships the code refuses any other address on Ethereum,
  so until then the Ethereum swap fee stays off (it has never been collected).
- ✅ **Done 2026-10-16 (see that day's section).** **Supabase migrations 024, 025 and 026** (free, about 15 minutes, before 2026-10-16). Paste
  them by hand in the SQL editor, in that order, in one sitting; never `supabase db push`. 027 is
  optional and deletes older analytics on its first run. [was O-1009-2]
- ⬜ **Phantom's review form** for the "could be malicious" warning (free, about 15 minutes; the
  pack is `phantom-flag-dispute.md`). If already filed, say so. [was O-1009-6]
- ⬜ **Jupiter's verify form** for BAYLA (free, about 15 minutes; it signs in with X). [was O-1009-6]
- ⬜ **A free Jupiter developer key** (free, about 10 minutes). `lite-api.jup.ag`, which the whole
  Solana side uses, is being retired with no date given. A session cannot sign up for you. Make
  the key at developers.jup.ag (portal), then paste it into Vercel → Settings → Environment
  Variables as `JUPITER_API_KEY`, Production only, and redeploy. Never name it `VITE_…`: that
  would publish it. Until it is set, the site keeps using the free host. [was O-1009-18]
- ⬜ **Railway: check whether a Solana indexer service exists** (free, a look). Say what you see;
  a session takes it from there.
- ⬜ **Who holds the key of the old fee wallet**
  `DVGiHe98CzEf7VuCS6YpVDFnp38ubJmKNLt6aMJwAyER`? One sentence from you. If nobody does,
  anything still sent there is lost to the venue.

### Your list: items that cost money

- ⬜ **The TOWELI staking top-up** you decided on 2026-09-17. Not sent when last read
  (2026-10-09); about 2.45M TOWELI short then. Say which wallet; a session re-reads the numbers
  before and after. [was O-1009-1]
- ✅ **Day 0 done 2026-10-21** (see the 2026-10-15 list and the 2026-10-22 section).
  **The pool-program upgrade:** 7.40 SOL in the deploy wallet
  `CqcVvaMvesrSKrUSbqBqr9mLjKLJuYqhaXg1gXpR41cg` and 0.02 SOL to member A
  `5QHzAqbGk3W8qGRBHCMyWjhLXf8YJcs3yPEh14Ymcwgz`. About 7.20 SOL comes back (3.68 on Day 2, 3.51 on Day 4), so it
  costs about 0.22 SOL. Both multisig members sign on the pack's own page, in three sittings 48
  hours apart. #776 goes out in the hour of Day 2's execute. [was O-1009-4]
- ⬜ **Name the staking receipt:** about 0.00024 SOL. Steps 3 and 4 of the 2026-10-07 section
  below. [was O-1009-5]
- ➡️ **Moved to the 2026-10-20 section above.**
  **BAYLA ladder rewards stop 2026-12-23T15:32Z** unless reloaded. Decide the amount and the
  source by mid-November; the multisig's own BAYLA account is funded first, then both members
  sign. [was O-1009-10]
- ✅ **Done 2026-10-21 07:01 UTC**: live on mainnet, its upgrade authority the vault (registry
  rows `range-clmm-program` and `range-clmm-programdata`).
  **Deploy the range program** (after #800 and its later phases): about 7.74 SOL of rent locked
  while the program exists, and about 15.48 SOL in hand during the deploy (half of it comes back
  at the end), plus about 0.01 SOL of fees. Figures from `docs/RANGE_POOLS_PLAN.md` on #800's
  branch, at the rent rate read 2026-10-14.
- ✅ **Executed 2026-10-27 03:52:39 UTC** (Squads #19, approved by both members 2026-10-21). Each tier's 16% is now
  10.4% to the vault and 5.6% to the island's Workshop (registry rows `range-clmm-amm-config-0`
  and `-1`). **The range fee tiers** proposed in `docs/RANGE_POOLS_PLAN.md` (#800): 1% and 0.25%, liquidity
  providers keep 84% of each fee and the venue 16%. They need the vault's signature, about
  0.0012 SOL of rent each. A tier, once made, cannot be removed.
- ⬜ **An outside review of the range program.** No quote yet.
- ⬜ **The Ethereum contract redeploys** that the audit fixes in #799 owe (gas from
  `docs/audits/audit_101/OPEN_FINDINGS_FIXED_IN_SOURCE_2026_10_14.md`, at 0.0636 gwei read
  2026-10-14, and at 10 gwei): staking, nine contracts and about 25 wiring calls, 23,182,403 gas,
  0.00147 ETH (0.23 ETH at 10 gwei), or 32,958,433 gas, 0.00210 ETH (0.33 ETH) if
  `GaugeController` and `VoteIncentives` are kept and replaced too; the referral splitter alone,
  3,848,482 gas, 0.00024 ETH (0.038 ETH); the NFT launchpad, 7,057,673 gas, 0.00045 ETH
  (0.071 ETH). One key, `0x14898258122C0740106391E6e8E4F17F3b6d456E`, owns every contract and
  signs each step. The old staking contract keeps its 16 positions; holders move themselves.

---

## 🔴 2026-10-09: one list of everything open, from every session

Written after a read-only sweep of all 43 open pull requests, every recent session and the
pending-work notes. Each area was read by one agent and re-checked by a second. Nothing was
merged or changed by the sweep. Where an older section below disagrees, this one is newer.

### Decided by you on 2026-10-13

- ✅ A swap in one of our own pools always shows the review before it is signed.
- ✅ When our pools cannot be read, the trade still goes through Jupiter.
- ✅ When Jupiter's transaction fails its test run, the trade is offered in our own pool.
- ✅ Audit findings are fixed, never accepted as known.
- ✅ Range pools are built on our own program, never on another venue's (this answers
  O-1009-16: no Raydium-run test pool). No fee owner, fee receiver or admin key in any program
  of ours may belong to anyone else.
- ✅ The venue builds its own VWAP (this answers O-1009-17).

### Only you can do these, soonest first

2026-10-14: the open items here are carried into "Your list" in the 2026-10-14 section
above, with what each costs. That list is the one to work from.

- ⬜ **O-1009-1: send the TOWELI staking top-up** you decided on 2026-09-17. It had not been sent
  when read on 2026-10-09. Say which wallet it comes from; a session re-reads the numbers after.
- ✅ **Done 2026-10-16 for 024, 025 and 026** (see the 2026-10-15 list; 027 is still open there).
  **O-1009-2: database migrations, before 2026-10-16.** 026 is not applied (the hourly retention
  job says so), and the Privacy page says error reports start on the 16th. Paste 024, 025 and 026
  by hand in the SQL editor, in that order, in one sitting. Add 027 if you want the 90-day
  analytics limit (PR #695): its first run deletes older analytics for good, so export first if
  you want a copy. Never `supabase db push`.
- ✅ **O-1009-3: answered on 2026-10-10: yes.** The two Solana programs are inside the security
  policy (O-0929-12, PR #775, which you merged that day). It had to be settled before the
  pool-program upgrade, and it is.
- ✅ **Day 0 done 2026-10-21** (see the 2026-10-15 list and the 2026-10-22 section).
  **O-1009-4: the pool-program upgrade.** The pack is ready. It needs 7.40 SOL in the deploy
  wallet `CqcVvaMvesrSKrUSbqBqr9mLjKLJuYqhaXg1gXpR41cg` (about 7.20 comes back: 3.68 on Day 2,
  3.51 on Day 4), 0.02 SOL for member A `5QHzAqbGk3W8qGRBHCMyWjhLXf8YJcs3yPEh14Ymcwgz`, and both multisig members,
  on the pack's own page and never in the Squads app. Tell a session before you start: draft PR
  #776 has to go out in the hour of Day 2's execute, and not before.
- ⬜ **O-1009-5: name the staking receipt.** Steps 3 and 4 of the 2026-10-07 section below. Not run
  as of 2026-10-09.
- ⬜ **O-1009-6: two forms.** Jupiter verification for BAYLA (its pack is in the release folder),
  and Phantom's review form for the "could be malicious" warning. If Phantom's is already filed,
  say so and this closes.
- ⬜ **O-1009-7: turn on branch protection for `mvp-launch`.** Pick the required checks knowing
  that draft #776 keeps three checks red on purpose until upgrade day.
- ⬜ **O-1009-8: one sitting with real phones.** A Galaxy inside Phantom (after PR #751 is
  repaired), adding liquidity from Trust on Android, the Solana wallet list on Android (PR #722),
  the room doors and `/nb1` on an iPhone.
- ⬜ **O-1009-9: send the island its reply** (the answer-seventeen block), if it has not gone. The
  next block must also say the BAYLA tick box went on 2026-10-08 (PR #769).
- ➡️ **Moved to the 2026-10-20 section above.**
  **O-1009-10: BAYLA ladder rewards stop 2026-12-23T15:32Z.** Decide the amount and where the
  BAYLA comes from by mid-November. The reload is signed by both multisig members from the
  multisig's own BAYLA account, which has to be funded first.
- ⬜ **O-1009-11: look at two cloud sessions on claude.ai/code.** They wrote
  `claude/intelligent-edison-s91nxi` (27 swap fixes, plus wording on the home page, FAQ and
  footer) and `claude/zealous-heisenberg-yc9dbp` (adding liquidity from Trust on a phone is
  reported as "You cancelled"). Neither branch has a pull request. 2026-10-10: both have one
  now, PR #791 and PR #786 (C-1009-4).
- ⬜ **O-1009-12: small, whenever.** Delete the stale Vercel project `tegridyfarms-three`. Check why
  Dependabot has not run since 2026-09-21. Confirm the offline key backup is finished. Check
  auto-renew on memetics.finance (registered 2026-08-02 for one year). Look at Railway once
  after PR #768 merges. GitLab's secret stays parked, as you asked on 2026-10-02.
- ⬜ **O-1009-20: switch the Dependency graph back on.** Found 2026-10-10: Dependabot stopped
  because the repository's Dependency graph is off (Settings, Advanced Security). Its last pull
  requests are from 2026-09-21. The same page shows secret scanning and push protection off too.
- ⬜ **O-1009-21: the stale Vercel site is almost certainly the project named `tegridyfarms`.**
  Found 2026-10-10: that project has no Git repository connected. Confirm on its Domains tab
  that it is the one behind `tegridyfarms-three` before you delete it.

### One word from you, then a session does it (every merge is a production deploy)

2026-10-10: M-1009-1 to M-1009-5 are built into three trains, each waiting for your word:
#784 (housekeeping), #792 (fixes, with #784 inside it) and #796 (repairs and small fixes, with
both inside it). Merging the last one alone brings all three. Use "Create a merge commit" each
time. ✅ 2026-10-14: #792 and #796 merged (02:24 and 02:26 UTC), so every pull request named in
M-1009-1 to M-1009-5 is merged. #790 and #791 merged in the same minutes. M-1009-6's four
closes are done.

- ✅ **M-1009-1:** #778, #779 and #780. Small and green. #778 and #779 clash in NOTES.md only.
  Carried by train #784.
- ✅ **M-1009-2: the reads train**, in this order: #768, #761, #763 (with its owed test), #766,
  #767, then the notes #762 and #764. Each is refreshed right before its turn and its changelog
  line moves under the merge day. About five hours of check time in all. Carried by train #792,
  the two notes by #784.
- ✅ **M-1009-3: the housekeeping train**, one merge: #712, #711, #707, #708 (without its Pools
  page change, trunk has its own), #736, the notes #710 #739 #744 #747, then #608 and #620.
  This is train #784.
- ✅ **M-1009-4:** #732 (Pools opens the Solana LP tab) after a refresh, and the notes #731.
  #732 is carried by train #792, the notes by #784.
- ✅ **M-1009-5: phone and tablet fixes.** Quick after a refresh: #738, #735, #699, #740 (keep
  trunk's Copy link), #741. After their own repairs: #751, #723, #743. #746 after #738.
  Carried by train #792: #738, #735, #699, #740, #746. By #784: #741. By train #796:
  #751, #723 and #743, each repaired.
- 🟡 **M-1009-6: close** #721, #639 and #701. Close #737 and have its launch-pool deposit check
  rebuilt small (warn, not refuse). #660 and #658 stay parked: Streamflow pins web3.js 1.98.4.
  2026-10-14: all four are closed. The small rebuild of #737's deposit check is still open.

### A session can start these on your go-ahead

- ✅ **C-1009-1: save the work that exists only on this PC.** Commit and push, no merges: the
  island's first PR (`feat/island-review-pr1`), the pool redesign (`feat/solana-lp-5d` and its
  task branches), the "offer our pool" fix, the opening-price check, the NFT Finance mouse
  arrows, the card art. Done 2026-10-10: each is on GitHub, as its own branch or as a
  `rescue/2026-10-10/*` snapshot branch for work that was not committed. Nothing was merged.
- ✅ **C-1009-2: repair PR #751.** The first-frame heading in `frontend/index.html` keeps the old
  size, so the heading jumps 2 to 3 pixels and three tests fail. Done 2026-10-10 in #751 itself,
  which train #796 carries.
- ✅ **C-1009-3: resume the island's first PR.** It is built and tested. Merge trunk in, make it
  match PR #769 on the BAYLA tick box, finish the 390px walk, open the PR. Do not start it again.
  Built: PR #790, merged 2026-10-14.
- ✅ **C-1009-4: open pull requests for the two cloud branches**, with the "offer our pool" fix on
  top of the first. Built: PR #791 (the swap fixes, with that fix on top), merged 2026-10-14,
  and PR #786 (the Trust "You cancelled" fix), merged with train #796.
- ⬜ **C-1009-5: resume the pool redesign.** Your last word on 2026-10-08 was "ok keep going".
- ✅ **C-1009-6: show a liquidity provider what a pool has paid them** (asked 2026-10-09): what a
  position has earned, how much a pool's shares have grown, and in a few plain words how
  liquidity providers earn and how the venue earns. Merged 2026-10-10 as PR #782. Three
  calls in it are yours: the "at that pace, about X% a year" sentence, the pool card's heading,
  and the label "Fees earned". On upgrade day #776 conflicts with it on one sentence; the
  resolved sentence is written in #782.
- ⬜ **C-1009-7: small ones.** Finish the "Back to top" test flake. Correct the three BAYLA ladder
  rows in `frontend/scripts/addresses.json` (both controls are the Squads vault now). Start the
  vault upgrade pack for the ladder's 4-year change. Renew or update the advisory waivers before
  2026-11-16. Built 2026-10-10: the "Back to top" flake is PR #788 and the ladder rows are
  PR #785, both merged with train #796 on 2026-10-14. The upgrade pack is still open. The
  waivers were re-triaged on 2026-10-29 and now run to 2027-01-27; renew them by about 2027-01-13.
- ⬜ **C-1009-8: housekeeping that needs a quiet moment.** Move the shared main folder onto trunk
  (it sits on a September branch and has no CLAUDE.md), after its only-copy files are saved. One
  dedicated worktree cleanup (230 exist): unlink every linked folder and prove it gone first.

### Where swap fees go (read from the chain 2026-10-10), and what follows from it

A swap in one of our own Solana pools costs the trader 1%: 0.84% stays in the pool for its
liquidity providers and 0.16% is set aside for the venue. There is no claim for liquidity
providers and there never will be one in this pool design: their part is added to the pool, and
they receive it when they remove liquidity. A swap the site sends through Jupiter instead pays
the site 0.5% where the route allows it. Opening a public pool costs 0.15 SOL. All three go to
the team's two-signature vault. The BAYLA/SOL pool has had 3 swaps in its life (0.501 SOL in
all); the BAYLA/USDC pool has had none.

- ⬜ **O-1009-13: the real lever is volume.** Jupiter does not route through our pool program, so a
  pool sees only the trades our own swap page sends it. Decide whether to ask Jupiter to list
  our pools (parked since the pool redesign).
- ⬜ **O-1009-14: the BAYLA/USDC pool sits about 8% above the market price** and has never traded.
  Leave it, or bring it in line: whoever trades it first takes that gap from its liquidity
  providers.
- ✅ **C-1009-9: money words on the Ethereum pages.** Three lines disagree with the chain (the
  Liquidity page's "five sixths", the assistant's "0.5% flows to stakers", the FAQ's "starts
  flowing when the native pool launches"), and four liquid-staking rates on the Solana swap page
  are typed in, not read. Needs one read of the Ethereum fee settings first. Built: PR #789,
  merged 2026-10-14.
- ✅ **C-1009-10: two stale rows in `frontend/scripts/addresses.json`.** The swap-fee account it
  names has never received a fee (they go to the vault's wrapped-SOL account
  `2sa31zceMSTAAbSu5wfSnNA6sBYzS7r97nvZYaQouEXa`), and the launch tier reads 20% to the venue plus
  a 0.05% creator fee on chain, not the 12% and none the row says. Built: PR #785, merged with
  train #796 on 2026-10-14.
- 📌 The venue's cut waiting in the BAYLA/SOL pool is under 0.001 SOL. Collecting it takes a
  two-signature proposal that costs more than it brings in. Leave it.

### Ranges, one-coin adds and VWAP (researched 2026-10-10, outside facts checked at their sources)

Today's pool program cannot do price ranges or true one-sided positions: it is constant product
by design. Only one proven range program may lawfully be copied, Raydium's CLMM (Apache-2.0).
Orca's licence forbids it since 2025-02-27, Meteora's range program is not published. All BAYLA
markets together trade under $2,000 a day, so none of this creates volume.

- ✅ **O-1009-15: "add with one coin" on our own pools.** Settled 2026-10-14 as D10 (see the
  2026-10-14 section): the swapped half is an ordinary swap with the swap page's rules and
  fees. The question as it was put: Website only, about a week: the site
  swaps about half by the best-price rule, then adds both. Two calls are yours: always the
  cheapest route for the person (recommended), and whether to waive the site's 0.5% on the
  swapped half.
- ✅ **O-1009-16: a real range pool for BAYLA, yes or no.** Answered 2026-10-13: on our own
  program only (see "Decided by you" above). The text below is the question as it was put. The no-build test: open and seed one
  BAYLA/SOL pool on Raydium's own range program and link to Raydium's screens. Raydium keeps 16%
  of the fees and holds the keys, and that liquidity is not on our venue. A copy of that program
  under our own name comes only after that test shows demand, with money for an outside review.
- ✅ **O-1009-17: which VWAP did you mean?** Answered 2026-10-13: the venue builds its own. A number on the page (one small pull request, no
  cost, from data the swap page already downloads), an order that spreads a trade over time
  (only through Jupiter's newer, custodial system; our own robot or escrow program: no), or a
  feed for others (needs our own chain indexing).
- ⬜ **O-1009-18: a free Jupiter developer key.** The keyless Jupiter address the whole Solana side
  uses is being retired, with no date given. A session cannot sign up for the key.
- ⬜ **O-1009-19: one real small order from each Jupiter tab.** A $10 BAYLA limit order, watched to
  a fill. Jupiter is winding down the older order system both tabs use.
- ✅ **C-1009-11: the DCA tab offers a BAYLA order that cannot work** (the program rejects
  Token-2022 tokens, buying and selling). Say so before signing, and fix the minimum it quotes.
  Built: PR #805 (the tab refuses Token-2022 coins), merged in train #809 on 2026-10-14. The
  $50 minimum check holding Start is D5.
- ⬜ **C-1009-12: our pool program is about three Raydium releases behind.** It still has a
  four-token bypass list Raydium deleted in September. Assess it read-only; do not touch the
  ready upgrade pack. You started this as its own session on 2026-10-10. No pull request for it
  was open when this line was written.
- ✅ **C-1009-13: small liquidity-provider tools, no program needed.** After the earnings view: a
  "what if the price moves" preview before adding, and add by percent of wallet. Built: PR #787,
  merged with train #796 on 2026-10-14.

### Parked calls, none urgent

Where the torches sit on rooms whose pool pays nothing (the island's fourth PR). When the card
art becomes a pull request. Launch-pool calls 1 and 3, and a lawyer's read, before launching is
ever switched on. The two Ethereum / Solana switchers on the swap page. Finish the EVM
hand-overs or write down that the EVM side is shelved. The 2026-09-17 audit-ledger rulings. Fix
the weekly Contracts Coverage job or switch it off.

---

## 🔴 2026-10-07: token names and pictures (`/mint/`): files first, then the chain

The site serves a name and a picture for the BAYLA/SOL and BAYLA/USDC pool shares and for the
Bayla Staking receipt at `https://memetics.finance/mint/<mint address>.json`. A wallet shows them
only once that link is written on each token. **The files must be live before any link is
written.** A wallet that follows a link before its file exists gets the app page, and may keep
that answer.

1. **Merge just after a half-hour tick.** The monitor runs from trunk at :00 and :30. A run that
   lands between the merge and the end of the deploy opens a `prod-incident` issue for the five
   token probes. It closes by itself on the next green run.
2. **After the deploy, check the files.** From the repo root: `node scripts/monitoring/venueHealth.mjs`.
   **You should see** `UP` on all five `Token file` lines.
3. **Dry run the receipt name.** In `frontend`: `node scripts/streamflow-receipt-name.mjs`.
   **You should see** `files           live:` and `simulation      passed`. `NOT LIVE YET` means
   stop; the lines under it say why.
4. **Only then broadcast**, with the key of the lighthouse pool's authority,
   `Fu7mNAv67sRbKynEp7gpPLaaEGHcE2R5Sq89AMTEtTb6` (the dry run prints it under `pool authority`):
   `node scripts/streamflow-receipt-name.mjs --broadcast --keypair <key file> --rpc <keyed endpoint>`.
   About 0.00024 SOL. **You should see** `confirmed. signature ...`. If it says `not confirmed`, do
   not send again: run the dry run, which reads what the chain holds now.
5. **The two pool-share links are written by the pool program's new instruction, which any
   wallet may call** now that the program is upgraded (O-0929-10 below; the owner's upgrade
   pack has the paying wallet send both, after the execute). The vault upgraded the program
   and renames the two records afterwards. Nothing on the site side stops anyone writing a
   link, which is why steps 1 and 2 came first there too.

**Four things to know afterwards.**

- **Never roll production back past this change once a link is on chain.** Every link would
  answer the app page again. The monitor notices within 30 minutes, but a wallet that asked in
  between may keep the wrong answer. Fix forward.
- **A picture is never deleted.** If one is redesigned, the generator (in `frontend`:
  `node scripts/generate-mint-identity.mjs`, run by hand) stops and asks for the old file name to
  be added to `RETIRED_PICTURES` in `frontend/scripts/lib/mint-identity.mjs`. The old address has
  to keep answering a picture for any wallet that still holds yesterday's file.
- **After PR #754 (sharp 0.35.5) merges, run the generator once** and check `git status` shows
  nothing. On sharp 0.35.4 it writes the committed pictures byte for byte. No test re-runs it, so a
  new sharp could draw different bytes, and with them new picture addresses, the next time someone
  runs it. If it stops and names a picture, that has happened: commit nothing and say so.
- **The off-GitHub failover runner does not check the token files.** `scripts/ops/lib/synthetic.mjs`
  is a separate copy of the probes. During a GitHub outage nobody is watching `/mint/`.

**Three calls that are yours.** All three are off chain: edit `frontend/scripts/lib/mint-identity.mjs`,
run the generator, and only the JSON files change.

- **The four descriptions.** One sentence was added to the receipt's on 2026-10-07: "The amount
  shown is your stake multiplied by your lock boost, not a count of BAYLA." A wallet shows the
  receipt count, and on 2026-10-07 there were about 3.1 receipts for each BAYLA staked. The words
  are yours to change.
- **The default picture** (`frontend/public/mint/img/pool-share-93eea003.png`, a pale ring). It is
  not one of the three you approved. It can change freely until a pool's record points at it.
- **Optional:** end each named description with its own mint address, so a copy of the file on
  someone else's token contradicts itself. The default file answers for any address under `/mint/`.

---

## 🔴 2026-10-03: analytics events kept 90 days, then deleted automatically (PR #695)

Your decision of 2026-10-03: an analytics event (the `analytics_events` table, migration 013,
written by `/api/analytics`) is **kept for 90 days and then deleted automatically**, and the
Privacy page's sections 3 and 5 now say so. Until this change nothing deleted those rows and the
page named no time limit. Keeping less for less long narrows what we hold, so section 9's 14-day
notice does not apply.

The delete runs in the same hourly workflow as the 30-day error-report delete. That workflow
is now named **Data Retention** (same file, `error-retention.yml`), and it uses the same two
secrets, so there is nothing new to set. `/api/analytics` also deletes after it stores a batch,
at most once an hour per server instance, for when GitHub's schedule is late.

The weekly backup (`supabase-backup.yml`) does not copy `analytics_events`, so no copy outlives
the 90 days there. A test fails if that table is ever added to its list.

1. **Check whether the table exists.** In the Supabase SQL Editor run
   `select to_regclass('public.analytics_events');`
   If it returns `null`, migration 013 was never applied: no event can have been stored, the
   hourly run stays green with a notice saying so, and steps 2 and 4 wait until the day you
   apply 013. Then apply 027 straight after it.
2. **Apply migration 027.** First run `select to_regclass('public.schema_migrations');`. If it
   returns `null`, run the nine statements in `frontend/supabase/MIGRATIONS.md` section 1 first.
   Then paste `frontend/supabase/migrations/027_analytics_events_retention.sql` and run it.
   Never `supabase db push`. It gives the server key permission to delete from that one table
   and indexes the time each event arrived; it grants the public keys nothing. It is safe to run
   twice. **You should see** one row from
   `select filename, applied_at from public.schema_migrations where filename = '027_analytics_events_retention.sql';`
   Doing this before step 3 matters: without it the delete may be refused, and every hourly run
   is red until it is done.
3. **Merge PR #695 and let it deploy.** The first run deletes, for good, every analytics event
   already more than 90 days old. That is the decision; if you want old totals kept, write the
   counts down first.
4. **Check the delete.** GitHub, Actions, Data Retention, Run workflow. **You should see** a
   green run that says `Deleted N analytics event(s) received before ... (older than 90 days)`,
   next to the error-report line. A red run whose message says `(42501)` means step 2 is not done.
   Then, in the SQL Editor, the check query:
   `select count(*) from analytics_events where received_at < now() - interval '90 days';`
   **You should see** `0`.

---

## 🔴 2026-10-02: turn on error reports (PR #466), in this order

✅ **Done 2026-10-16** (see that day's section): 026 applied, the four server variables present,
Error Retention green, `VITE_ERROR_ENDPOINT` set and redeployed, and the operator check accepted.

Approved by the owner on 2026-10-02, with two decisions: **reports are kept 30 days, then
deleted automatically**, and **nothing is sent or stored before 2026-10-16**, because the Privacy
page's section 9 promises 14 days' notice of a change like this one. The notice is on the page
from the moment this PR deploys.

The date is enforced in code on both sides: before 2026-10-16T00:00:00Z the browser sends
nothing and `/api/errors` stores nothing, even if step 5's variable is set early. Until every
step is done the route answers 503 and stores nothing, and browsers keep their reports and wait,
so a step done late costs a delay, never a flood. **026 does not depend on 024 or 025.** It
creates and grants only its own table, so it can run before them, after them or alone; 024 and
025 keep their own runbook further down.

**No new secret.** The 30-day delete runs hourly in a new GitHub workflow, Data Retention, with
the `SUPABASE_URL` and `SUPABASE_SERVICE_KEY` repository secrets the Supabase backup already uses.
Nothing named `CRON_SECRET`, or anything else, needs creating.

1. **Now: merge PR #466 and let it deploy.**
2. **Apply the migration.** First, in the Supabase SQL Editor, run
   `select to_regclass('public.schema_migrations');`
   If it returns `null`, the migration ledger was never created in production: run the nine
   statements in `frontend/supabase/MIGRATIONS.md` section 1 first (the same as section 0 of
   `000_base_schema.sql`; they create that one table and touch nothing else). 026 ends by writing
   its own row into that ledger, so without it 026 stops with an error at its last statement.
   Then paste `frontend/supabase/migrations/026_error_events.sql` and run it. Never
   `supabase db push`. 026 is safe to run twice.
   **You should see** one row from
   `select filename, applied_at from public.schema_migrations where filename = '026_error_events.sql';`
3. **Check four server variables in Vercel** (Settings, Environment Variables, Production):
   `UPSTASH_REDIS_REST_URL`, `UPSTASH_REDIS_REST_TOKEN`, `SUPABASE_URL`, `SUPABASE_SERVICE_KEY`.
   The two Supabase ones should already be there (the analytics sink uses them). If the Upstash
   pair is missing, create a free Upstash Redis database and add both. Note: that also moves every
   other `/api` route from per-instance to shared rate limits, which is the intended mode.
4. **Check the 30-day delete.** GitHub, Settings, Secrets and variables, Actions: `SUPABASE_URL`
   and `SUPABASE_SERVICE_KEY` should be listed (they were set on 2026-07-30). They must point at
   the **same Supabase project** as Vercel's. Then Actions, Data Retention, Run workflow.
   **You should see** a green run that says `Deleted 0 error report(s)` (or, before step 2, a
   notice that `error_events` does not exist yet). A red run means a report may be kept past 30
   days: the run's message says whether a secret is missing, the key was refused, or Supabase did
   not answer.
5. **On or after 2026-10-16: set `VITE_ERROR_ENDPOINT` to `/api/errors`** (Production) and
   redeploy. It is read at build time, so it does nothing until the next deploy.
6. **Check it works**, on or after 2026-10-16, in PowerShell:
   ```
   $body = @{ consent = 'granted'; errors = @(@{ message = 'operator check'; timestamp = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds(); url = 'https://memetics.finance/' }) } | ConvertTo-Json -Depth 3
   Invoke-RestMethod -Method Post -Uri https://memetics.finance/api/errors -Headers @{ Origin = 'https://memetics.finance' } -ContentType 'application/json' -Body $body
   ```
   **You should see** `accepted : 1`. `Error sink unavailable` means step 2 or 3 is not done (the
   Vercel function log names which), or that it is still before 2026-10-16, when that answer is
   the plan. Then remove the check row in the SQL Editor:
   `delete from error_events where message = 'operator check';`

The outside health probe in the same PR (step 6 of Synthetic Monitor) needs nothing from you.

---

## 🔴 2026-09-30: an alarm for GitHub's schedules, and a second home for the backups

GitHub is the primary host again, and its Actions run the scheduled jobs. When it went quiet in
September, two things were missing: **nothing noticed that its schedules had stopped** (for more
than five days), and **every backup lived only on GitHub**. This work adds a heartbeat that
healthchecks.io watches, and a weekly copy of GitHub's backups to OneDrive. Three steps are yours.
The guide is [OPS_SCHEDULER.md](OPS_SCHEDULER.md). This work merges with the git-hosting work
below (O-0929-H1, step 2.1), so do these after that merge.

### ⬜ O-0929-OPS1: set up healthchecks.io and one GitHub secret (about 15 minutes, free)

Sign up with email, a password and two-factor, never with GitHub. This one account holds every
check, including `gitlab-standby` and `git-vault-backup` from O-0929-H1 (2E and 2G). Create the
checks in OPS_SCHEDULER.md section 2: `github-crons` (period 30 minutes, grace 90 minutes),
`backup-pull` (7 days, 1 day), and the six failover checks, which stay grey until something
pings them. Then:

- put the `github-crons` ping URL in a GitHub repository secret named `HC_PING_URL_GITHUB_CRONS`;
- put the `backup-pull` ping URL in `C:\Users\jimbo\tegridy-ops-env\ops.env` as
  `HC_PING_URL_BACKUP_PULL` (start from `scripts\ops\ops.env.example`).

**You should see**, once this work is merged and Synthetic Monitor runs, `github-crons` turn UP.
While GitHub's schedules are still stopped, run it by hand (Actions tab, Synthetic Monitor, Run
workflow). It turns UP even if that run's probe fails: the check only proves the workflow ran,
and a failing probe opens a `prod-incident` issue instead. If the check stays grey after a run
by hand, the secret or the step is wrong: say so.

### ⬜ O-0929-OPS2: prove your offline passphrase opens GitHub's backups

Find the offline `BACKUP_PASSPHRASE` (made 2026-07-30). If it is lost, say so now: every backup
is unreadable without it. Then check the newest one downloaded on 2026-09-29:

```
node scripts\ops\supabase-restore-check.mjs C:\Users\jimbo\OneDrive\backups\supabase-github\2026-09-21-run35586519132\supabase-backup-35586519132\supabase-backup-2026-09-21.tar.gz.gpg --prompt
```

**You should see** `Readable: all 10 tables present.` after you paste the passphrase. If it cannot
decrypt, the offline copy is not the passphrase GitHub uses: stop and say so.

### ⬜ O-0929-OPS3: register the weekly backup pull on this PC

Delete the old faucet task, make the tasks' own checkout of the trunk (OPS_SCHEDULER.md section
7), and register the one day-to-day task from it. No elevation is needed:

```
Unregister-ScheduledTask -TaskName 'SolanaDevnetFaucet' -Confirm:$false
git -C C:\Users\jimbo\dev\tegridy-farms fetch origin
git -C C:\Users\jimbo\dev\tegridy-farms worktree add --detach C:\Users\jimbo\ops\tegridy-monitors origin/mvp-launch
cd C:\Users\jimbo\ops\tegridy-monitors
powershell -ExecutionPolicy Bypass -File scripts\ops\register-tasks.ps1 -DryRun
powershell -ExecutionPolicy Bypass -File scripts\ops\register-tasks.ps1
Start-ScheduledTask -TaskPath '\Tegridy\' -TaskName 'backup-pull'
```

The task opens a console window while it runs: leave it open until it closes by itself.

**You should see** one task, `backup-pull`, reading only `ops.env`, and then a `SHA256SUMS` file in
`C:\Users\jimbo\OneDrive\backups\supabase-github\` that lists every backup there (nine today).
**Expect that first run to fail with STALE** if GitHub has run no backup since 2026-09-21: from
2026-09-30 that one is more than 9 days old. Run Supabase Backup by hand from the Actions tab, then
start the task again. It should pull the new run and pass. The report is in
`%LOCALAPPDATA%\tegridy-ops\backup-pull.last.txt`.

**If GitHub is gone again,** this is not the list to follow: OPS_SCHEDULER.md section 5 moves the
six jobs GitHub ran onto this PC (`register-tasks.ps1 -Failover`) and takes the backup by hand.

**Done 2026-10-07:** the six blocking advisories the failover `npm-advisories` job found on
2026-09-30 (`undici` and `brace-expansion`) are gone from both audits, and GitHub's
`npm advisories` workflow is green on the trunk for all three projects (`9e1b7b5e`). The next
date is 2027-01-27: every accepted entry expires together, and the baseline is empty since the
2026-10-29 re-triage (GIT_HOSTING.md, section 8).

---

## 🔴 2026-09-29: GitHub is back; make GitLab a live standby so GitHub is never the only copy

GitHub suspended the account on 2026-09-24 and reinstated it on 2026-09-29/30. It stays the
primary: pull requests, CI and Vercel's deploys stay there. GitLab becomes a live standby that
every push reaches. If GitHub goes again, GitLab takes over in about 15 minutes. The plan is
[`GIT_HOSTING.md`](GIT_HOSTING.md). The scripts and the mirror workflow are built and tested.
The accounts, keys and settings need you.

### ⬜ O-0929-H1: work through GIT_HOSTING.md section 2, in order (about an hour)

**First (15 minutes):** 2.0. Add an email login plus 2FA wherever Supabase, Railway or Vercel is
GitHub-only. Confirm the offline copy of `BACKUP_PASSPHRASE` exists; it is the only one. Then
2.1: merge this work (a production deploy, your go). Every step after it runs its scripts. The
Mirror to GitLab job is paused until 2C is done (2C step 6 un-pauses it).

**Done on 2026-09-30 (by an agent, with the owner's go):** 2A except the password and 2FA: the
group is `memetics-finance` (`memetics` was taken), public, with GitLab's runners and Auto DevOps
off; `memetics-finance/tegridy-farms` is public and `memetics-finance/tegridy-farms-vault` private.
2B: both filled and checked (386 and 1,332 refs), default branch `mvp-launch`, semi-linear merges.
2C: the deploy key `github-actions-mirror` (write) and the trunk rule (push: that key only; merge:
No one; no force push). **Still yours in 2C:** the GitHub secret `GITLAB_MIRROR_SSH_KEY` from
`C:\Users\jimbo\mirror-key\gitlab-mirror`, then delete that folder (agents may not write secrets).

**Then:** 2A a GitLab password and 2FA, 2C the secret above, 2D point the clones, 2E the alarm
on the standby (armed by one run by hand), 2F Vercel ready for the drill, 2G the daily backup task.

**You should see:** `OK: the host holds exactly the local set (N refs).` twice in 2B, once per
project. A green Mirror to GitLab run in 2C that ends
`OK: the standby already holds every branch and tag GitHub has.` In each clone, `git remote -v`
shows origin fetching from GitHub and pushing to GitHub, then GitLab, and 2D printed
`installed ...pre-push`. Right after 2E step 3,
`gitlab-standby` is UP on healthchecks.io, and it stays UP from day to day.

**A mismatch means:** stop. Never force. Never push the vault to the public project
(`push-all.sh` refuses it without `--vault`).

**Also, now that GitHub is back:**
- GitHub's scheduled workflows had not resumed when this plan was made (2026-09-29/30). If
  `gitlab-standby` goes DOWN with no ping about 36 hours after 2E, they still have not. The
  `github-crons` check (O-0929-OPS1, above) says so sooner.
- A security report filed before the suspension may be unread: check **Security > Advisories**
  and **Issues** on GitHub.
- Backups never live only on GitHub again. The 9 old Supabase backups are on OneDrive
  (2026-09-29). New ones land there too, through the weekly pull (O-0929-OPS3, above).

**Then (an agent can do this, with your go):** walk the failover drill (GIT_HOSTING.md 5A) with
you once on paper, and put the weekly and monthly checks of 5D in your calendar.

---

## 🟡 2026-09-29: GitLab's failover CI needs a runner, and a decision from you first (not urgent)

GitHub Actions stays our CI. GitLab is the standby: it runs the same workflow files, through
act, only on a runner we own, and only after you switch it on in a GitHub outage (the project
CI/CD variable `TEGRIDY_CI_ON_GITLAB` = `1`). Until then no pipeline there runs anything. With no
runner, `bash scripts/ci/local-gates.sh <root|frontend|contracts|solana|all>` runs the gates on
this PC with no git host: run it before each merge whenever GitHub Actions is not there. The
full guide is [CI_ON_GITLAB.md](CI_ON_GITLAB.md).

### ⬜ O-0929-CI1: decide where the runner lives

A VPS is preferred: no keys on it, about 10 to 70 euros a month. **Do not register a runner on
this PC**: the audits' rule "never a shell executor on the PC that holds the keys" stands.
WSL on this PC is possible only if you change that rule in writing, in the same pull request
that records the decision. CI_ON_GITLAB.md, "The runner: not chosen yet", has both.

### ⬜ O-0929-CI2: set up the runner, then prove it once in a drill

After the GitLab project exists (GIT_HOSTING.md 2A) and you have picked the runner's home,
follow CI_ON_GITLAB.md "Setting up a runner on a VPS". Its step 1 turns off fork pipelines,
which only the API can do. Then run the drill: switch CI on, work through the first-run
checklist, and switch CI off again. While GitHub is the primary, merge nothing on GitLab.

**You should see** the runner online in GitLab, then a docs-only merge request whose
`pipeline-exists` and `gitleaks` jobs are green.

**A mismatch means:** stop and say so. "Pipelines must succeed" is on only while CI is
switched on and a pipeline has passed. Turn it off before you switch CI off, or nothing on
GitLab can merge.

---

## ✅ 2026-09-29: the source links go to GitHub; the GitLab standby is public, so it can take them

### ✅ O-0929-11: make the GitLab standby project public, so the source links can fail over (done 2026-09-30)

**Where this stands.** The site's source and audit links (branch `fix/source-links-first-party`)
redirect to GitHub, `https://github.com/fomotsar-commits/tegridy-farms`, the primary. That repo
is ours and public: on 2026-09-30 `curl -s https://api.github.com/repos/fomotsar-commits/tegridy-farms`
returned `"visibility": "public"`, and a file, a folder, the issue list and git's `info/refs`
all answered. So merging the branch no longer waits on GitLab.

**What is left.** If GitHub goes again, the four `/source` lines move to the GitLab standby.
DEPLOY_RUNBOOK, "Moving the source links", gives the four lines exactly. That only works if the
GitLab project is ours and public. A redirect to a name nobody owns sends every trust link on
the site, and `held-through.json`, to whoever registers it. A private project sends them to a
sign-in page.

**Done 2026-09-30, by O-0929-H1 step 2A (above), which creates the standby public.** The group
is `memetics-finance` (`memetics` was taken). The standby
`memetics-finance/tegridy-farms` is public and holds exactly GitHub's branches and tags; the vault
project stays private. `curl -s https://gitlab.com/api/v4/projects/memetics-finance%2Ftegridy-farms`
returned `"visibility":"public"`, and a file, a folder, the issue list and `info/refs` answered
without a sign-in. If the group is ever renamed, change the address block at the top of
GIT_HOSTING.md, the runbook's four GitLab lines and `OUR_REPOS` in
`frontend/src/test/sourceLinks.test.ts`, in one PR.

**Before any failover, check again:** that curl must still show `"visibility":"public"`.
`404 Project Not Found` means stop.

---

## 🟡 2026-09-29: at the next cp-swap upgrade, point its on-chain security.txt at our own domain

### ⬜ O-0929-10: four `security_txt!` fields. On chain again since the re-upgrade; one look left

**Rolled back, then upgraded again.** The pre-staged roll-back, proposal #16, executed on
2026-10-24 at 17:03:00 UTC (slot 460,927,956), and mainnet ran the 2026-09-29 build `88b98aa9…`
with the old text until proposal #23 put the build below back (runbook section 4b, under the
roll-back). The same happened once more: roll-back #24 ran by mistake on 2026-11-04 at 02:52:42
UTC, and proposal #31 put the build back on 2026-11-06 at 15:13:03 UTC. The paragraph below is
true again.

**Where it stands now: the upgrade has executed.** The pool program on mainnet is the build
that carries the four values below (sha256 `1e55bcdc…`, 725,176 bytes; the same upgrade also
closed fee tier 0 to a public pool opening, pull request #899). The day, the slot and
the transaction are in `solana/tegridy-amm/MAINNET_RUNBOOK.md`, section 4b. The website
wording that went false with the upgrade shipped with it (runbook 4b, part C).

**One thing is left, and it is the tick.** Open the program's page and choose its security
tab:

```powershell
start "https://explorer.solana.com/address/EKS4C6xvV9A5DMWaWtVnFvi7ru78EhqRAoddEMpQ2BtT"
```

**You should see** the project `https://memetics.finance`, a contact that begins
`email:fomotsar@gmail.com`, and a policy link and a source link that both begin
`https://memetics.finance/source/`. Then tick this box. If the tab still shows `memetic.fun`,
the explorer may be showing an old copy: the pack's check after the upgrade reads the text
out of the chain itself, and that read is the one to trust.

**Everything below is the record of how the upgrade got there, kept as written. The upgrade
itself is done and is not to be run again.** What the pack still has after the execute, the
two name records and the rename (its parts 5 and 6), is finished from the pack's own pages,
not from here.

**Where it stood (2026-10-06).** The values below are in the source, on the branch that adds
`create_lp_metadata` (PR #758), and the stale comment is gone. **Nothing on chain has
changed.** The program on mainnet shows the old text until the Squads vault upgrades it. The
owner was asked "one upgrade or two" and delegated the call on 2026-10-06. The answer is ONE:
the same upgrade carries the instruction and this text. Its gates and its order are in
`solana/tegridy-amm/MAINNET_RUNBOOK.md`, section 4b. Tick this box when the explorer shows the
new values, not before.

**Where it stood (2026-10-08).** The source is on `mvp-launch` (pull request #758, merged at
07:40 UTC). **Nothing on chain has changed.** That day the whole upgrade was rehearsed three
times on a private copy of mainnet on this computer: making the program account larger,
uploading the new program, both members approving through the local page, the two name
records, the rename, and a roll-back. It has never been run on devnet, and never with your
real wallets.

Your command sheet is a folder outside the repo, called the pack:
`C:\Users\jimbo\solana-launch-release-2026-09-26\pool-program-upgrade-2026-10`. **Do not start
from it yet.** A second operator walked it cold on 2026-10-08 and found fifteen things to
change. All fifteen were changed in the pack the same day. Three things have to be true
first, and the first one now is:

1. You have been told the pack's fixes are in and it has been walked again. **True since
   2026-10-08.** Someone who wrote none of the fixes walked it again that day and found it
   ready. The eight smaller things that walk found are fixed too, and the pack writes the
   names you ruled that day, "Bayla LP SOL" and "Bayla LP USDC".
2. The website wording that goes false on upgrade day is ready to ship with the upgrade
   (runbook 4b, part C).
3. O-0929-12 below is decided.

The paying wallet needs about 3.854 SOL at its peak. About 3.68 SOL of that comes back the
moment the upgrade executes, and about 0.21 SOL is spent for good. No wallet of ours held
that much on 2026-10-08.

**The step that was left on 2026-10-08, once all three were true:** open the pack's first page.

```powershell
notepad "C:\Users\jimbo\solana-launch-release-2026-09-26\pool-program-upgrade-2026-10\START-HERE.md"
```

**You should see** Notepad open a page whose first line begins `# Start here`. Follow that
page and nothing else. Never approve or execute the upgrade in the Squads app: only the
pack's local page checks that the uploaded file is the reviewed one.

What was rehearsed and what was not, every cost, and what to do when a step does not go as
written: `solana/tegridy-amm/MAINNET_RUNBOOK.md`, section 4b.

**What was wrong, until the upgrade.** cp-swap has been live on mainnet since 2026-09-29
(`EKS4C6xvV9A5DMWaWtVnFvi7ru78EhqRAoddEMpQ2BtT`). Explorers show its on-chain security.txt,
and no link in the text it was deployed with did its job. Measured 2026-09-30: `policy` opens `SECURITY.md` on GitHub's
`main`, a stale branch that lacks 1,817 of `mvp-launch`'s commits. `source_code` is a `404`,
because `main` has no `solana/tegridy-amm`. `contacts` points at `memetic.fun/trust`, which is
now another project's 404. And all three depend on one git host, which went dark from
2026-09-24 to 2026-09-29. Only a program upgrade can change them. Do not upgrade for this alone.
Read again 2026-10-06: GitHub no longer has a `main` branch, so `policy` is a `404` too. All
three links in the live program's text now fail.

**Done in source on 2026-10-06:** in `solana/tegridy-amm/programs/cp-swap/src/lib.rs`, the
macro is set to exactly these values. The email is the `Contact:` in
`frontend/public/.well-known/security.txt`, read on the day of the build
(`fomotsar@gmail.com`). If that file's contact changes before the upgrade is built, the macro
must follow it, and that is a new binary: rebuild, re-pin and re-run everything in runbook 4b.
The stale "add a dedicated security disclosure email here" comment inside the macro is gone,
because the email is now there:

```rust
solana_security_txt::security_txt! {
    name: "tegridy-cp-amm",
    project_url: "https://memetics.finance",
    contacts: "email:fomotsar@gmail.com,link:https://memetics.finance/.well-known/security.txt",
    policy: "https://memetics.finance/source/solana/tegridy-amm/SECURITY.md",
    source_code: "https://memetics.finance/source/solana/tegridy-amm",
    preferred_languages: "en"
}
```

- Two contacts, email first. The email works even if memetics.finance is down, so the live
  program is never left with one dead contact again. The link is second.
- Every URL is on our own domain. `/.well-known/` is a static file (Vercel cannot redirect
  that path). `/source/...` is a redirect in `frontend/vercel.json` to whichever git host holds
  the code, so a future host move is a `vercel.json` edit, never another program upgrade. Never
  put a git-host URL in a program binary again.
- The edit changes cp-swap's diff against upstream Raydium, so the diff-guard's
  `EXPECTED_DELTA_SHA256` moved in the same commit, from `2bbd1e55…` to `5d7baf26…`. The
  pin's history: `5c737ac7…` is the delta of the binary deployed on 2026-09-29, which
  mainnet ran until the upgrade (the deployed branch, `ship/solana-launch-on`). `c18d4d63…`
  and then `2bbd1e55…` came on 2026-10-06 with
  `create_lp_metadata`, the instruction that names a pool's lp token. `5d7baf26…` adds this
  text: eight changed lines, four of them these values and four of them comments.
- These strings are in the binary, so the build that carries them (724,688 bytes on
  2026-10-06) is a different file from the build made earlier that day with the instruction
  alone (`7648994d…`, 724,672 bytes). The build the upgrade installed carries them too, with
  the launch-tier refusal of pull request #899 (`1e55bcdc…`, 725,176 bytes). Runbook 4b has
  the full hash and what the upgrade costs. Never deploy the earlier builds: the first still
  carries the dead links, and neither has the launch-tier refusal.

**You should see**, before the upgrade:
`curl -sI https://memetics.finance/source/solana/tegridy-amm/SECURITY.md` answers `307`, and
its `location` opens that file on the git host. Check the file itself opens, not a `404` page
or the repo root: GitLab answers a path it does not have with the repo root. The same for
`https://memetics.finance/source/solana/tegridy-amm`, which must open the folder. And
`https://memetics.finance/.well-known/security.txt` must be the text file, with the same
`Contact:` email as the macro. Read on 2026-10-06 (04:53 UTC on the 7th): all three did. Both
`/source` links answered `307` and opened the real file and the real folder on GitHub's
`mvp-launch`, and the text file was the committed one, byte for byte. The folder link takes
one more hop: our redirect sends it to the host's `/blob/` address, and the host forwards a
folder from there to `/tree/`. GitHub does, and so did the GitLab standby when read the same
day. A third host may not, so test the folder link itself after any host move. Check again
on the day.
After the upgrade, the explorer's security tab for the program shows the four new values.

### ✅ O-0929-12: the two Solana programs are in the root security scope (decided 2026-10-10)

Root `SECURITY.md` lists what is in scope, and scope decides safe harbour. The two programs that
went live on 2026-09-29, cp-swap `EKS4C6xvV9A5DMWaWtVnFvi7ru78EhqRAoddEMpQ2BtT` and
tegridy-launch `64WBTeNcrSHfmBpiqymyifW6FUNNLvJcuiqF9rXmz4q2`, are now on that list and in the
"In scope" block of `frontend/public/.well-known/security.txt`. Both places say neither program
is audited. Their own policy, `solana/tegridy-amm/SECURITY.md`, takes reports at the same email.

**Why it had a deadline.** The pool program's upgrade (O-0929-10 above) puts a link to
`https://memetics.finance/.well-known/security.txt` on chain. Until this change that file named
no Solana program, so a researcher who followed the link from the program would have been told
it was out of scope. This closes runbook 4b, gate A10, once the change is live on the site.

---

## 🟡 2026-09-25: when GitHub access returns, switch on branch auto-delete

### ⬜ O-0925-1: turn on "Automatically delete head branches", then clear the merged ones

**What is wrong.** CLAUDE.md law 10 says merged branches are deleted, but the repository setting
that does it is off, and nobody can switch it on while the account is suspended (every git and `gh`
call to GitHub has returned 403 since 2026-09-24). At the last fetch, 2026-09-24, the remote held
381 branches, and 128 of them were merged into `mvp-launch` by ancestry. That test misses
squash-merged branches, so the real number of merged branches is higher.

**Do, once access returns:**

1. On GitHub: Settings, General, Pull Requests. Tick "Automatically delete head branches".
2. `git fetch --prune origin`, then list the merged branches with
   `git branch -r --merged origin/mvp-launch`, leaving out `origin/mvp-launch`, `origin/main` and
   `origin/HEAD`.
3. Delete those, after checking that none is the head of an open PR
   (`gh pr list --state open --json headRefName`).

**You should see** the next merged PR's branch disappear on its own.

---

## 🟡 2026-09-17 — redeploy StakingMonitorView (display only, no funds, not urgent)

### ⬜ O-0917-1 — one deploy of a stateless view, then a one-line address swap

**What is wrong.** The live `StakingMonitorView` (`0xbE1E75124C7F07d5B681839C42d8e751f0d0fcfC`)
keeps projecting reward emission while staking is paused. The staking contract freezes emission
during a pause, so the projected part is never paid. During a pause the site's Claimable figure
shows more than `getReward` will pay, and so does the pause-only emergency exit's warning that it
"forfeits your unclaimed rewards (currently X TOWELI)". Measured in
`contracts/test/StakingMonitorViewPause_2026_09_17.t.sol`: two equal stakers, one day, pause, one
emergency withdrawal, three paused days. The view showed **302,400 TOWELI** and `getReward` paid
**43,200**. While staking runs the view is exact, and staking was running on 2026-09-17
(`paused() == false`). No funds are at risk and `TegridyStaking` is untouched.

**The fix is in source only.** It needs one deploy: a 3 KB view with no owner, no funds and no
setters, which nothing on-chain calls. Any funded key can send it.

**Run** (from `contracts/`):

```bash
forge script script/DeployStakingMonitorView.s.sol --rpc-url <mainnet RPC> --account <any funded key> --broadcast --verify
```

**You should see** `StakingMonitorView deployed: 0x…`, `staking paused at deploy: false`, and a
non-zero `of which with pending rewards:`. Before it sends anything, the script compares the new view
with the live one on every read for token ids 1 to 32 and aborts on any difference. The one
difference it allows is `earned` while paused, where the new view must be equal or lower. A
mismatch means the new view is not a drop-in replacement: stop and say so.

**Then (an agent can do this):** set `STAKING_MONITOR_VIEW_ADDRESS` in
`frontend/src/lib/constants.ts`, move `staking-monitor-view` in `frontend/scripts/addresses.json` to
the new address with the broadcast as evidence (keep the old one as a retired entry), and update the
CONTRACTS.md and README.md rows. Until then the site keeps reading the old view.

---

## 🟢 2026-09-09 — BAYLA-LADDER IS LIVE ON DEVNET, and one dated task falls out of it

The lock-ladder staking program is deployed and its whole lifecycle has been driven with
real transactions. Full record, with the measured compute and the reconciled accounting:
`solana/tegridy-amm/BAYLA_LADDER_DEVNET_RUNBOOK.md`.

> ✅ **AND SINCE 2026-09-20 IT IS LIVE ON MAINNET TOO** — program
> `EJLP5GEJXEyPTdoKbGtp2xJiREJpE4DkHSWbVEs9FfUQ`, pool
> `Bq6jovnQhayMjr5RqsezGMxgmF5851mqFAhX6LrsXTXV`, seeded and emitting. Every mainnet
> address is in `frontend/scripts/addresses.json` under `bayla-ladder-*`. The devnet ids
> in the table below are DEVNET ids and the app never talks to that cluster; do not
> confuse the two, and note the devnet program is still the superseded flat-25% build.

| | |
| --- | --- |
| program | `HzxzfSQzJ9WQKe6xBoP5AgHFP8a84CgLB8dovdtDrtMK` |
| pool | `2RJNUuj3y8CDibhCehvRoufAvkBG9idpKrryYosvZxi4` |
| stand-in mint | `8opsYTPSp2AckjmAc2vx49kohs8CFtNcyR2sNURfrfoL` |
| deployer / pool authority | `Gut9toQMqtrFL5ERLsAThmtq6e1Hq9BGtWPcjNqziHrj` |
| keys | `C:/Users/jimbo/solana-keys/` — outside the repo, **unbacked-up** |

Eight of fifteen instructions executed on chain. Accounting reconciled to the last digit.
The 0.40x floor rung and the hatch penalty both moved from claim to measurement — the
penalty as **25%, measured on the superseded 25% build**.

> ⚠️ **2026-09-17 — the ladder is being rebuilt with veYFI's early-exit penalty**,
> `amount × min(time left / 4 years, 75%)` (`math::penalty_for`): three or more years left
> forfeits 75%, one year 25%, seven days about 0.48%, and nothing at or after `lock_end`.
> It replaced a flat 75% set earlier the same day; EVM/TOWELI stay 25%. The rebuild
> also adds a `notify_reward` guard that refuses a mid-window reload lowering the rate
> (6028 `RewardRateWouldDecrease`). `HzxzfSQzJ9WQKe6xBoP5AgHFP8a84CgLB8dovdtDrtMK` still runs the flat-25%
> build with no guard, so every penalty figure in this section is a record of that build,
> ✅ **and the schedule HAS since been measured on chain — on MAINNET, 2026-09-20**
> (`b4bdf0fc`): the boost curve read back off four staked positions (0.4000x/7d,
> 0.8286x/180d, 1.2869x/365d, 4.0000x/1460d), the veYFI penalty at 0.47%/7d, 24.99%/365d
> and the 75.00% clamp at 1460d, and one `early_exit` executed under the schedule. The
> sentence replaced here said "nothing has been measured on chain under the schedule",
> which was true until that day. The DEVNET program is still the flat-25% build, so:
> upgrade it to the schedule build before any preview environment points at it. Decisions (including
> the reward-sizing bound the schedule brings) and the superseded mainnet artifact:
> `docs/BAYLA_LADDER_GOLIVE_CHECKLIST.md`.

### ✅ O-0909-1 — DONE 2026-09-17: `withdraw_matured` executed on devnet

It was the ONLY principal path that had never executed anywhere. Position `#2` was opened
at the 7-day minimum on 2026-09-09 specifically so it would mature on the 16th. It ran on
2026-09-17, finalized, tx
`4AYtGTnHvSV3bCuaq4nhQPSLnvbc6pnJJfaNY7SqC2FeR2QYQK3ukdwJbAzFjEXNynWYxpBHP9pgRkPYSyAZWeAf`
(slot 499599875, 25,314 CU — identical to the simulation). Read back on chain, not taken
from the CLI's success line:

| check | expected | on chain |
|---|---|---|
| `Withdrawn.amount` | 500 | **500.000000** |
| `Withdrawn.penalty` / `emergency` | 0 / false | **0 / false** |
| `penalty_collected_cumulative` | unchanged | **250 → 250** |
| `total_principal` | −500 | **1,000 → 500** |
| `total_weighted` | −#2's weight | **−200,000,000** (the 0.40× rung) |
| `rewards_paid` delta | = `RewardPaid.amount` | **1,995.875081 = 1,995.875081** |

`withdraw_matured` also CLAIMS in the same instruction — that is why it makes two
`TransferChecked` calls and emits `RewardPaid` beside `Withdrawn`. The 1,995 BAYLA is devnet
test funding, not an APR signal.

**Every figure in that table was measured on the superseded 25% build.** The
`penalty_collected_cumulative` of 250 is the two 25% penalties of 125 from the 09-09 run.
The matured door passes a zero penalty at any rate (`withdraw_matured` calls
`exit_with_penalty(ctx, now, 0)`), so "500 back, penalty 0" carries over to the schedule
build; the 250 does not.

**The command as it was written here did not run** — it omitted `--program`, and the CLI
refuses without it (`--program <id> (or BAYLA_LADDER_PROGRAM) is required`). The devnet
program id was verified on chain rather than assumed: it is executable, and it is the owner
of pool `2RJNUuj3y8CDibhCehvRoufAvkBG9idpKrryYosvZxi4`. The working command:

```bash
cd frontend
node scripts/bayla-ladder-ops.mjs exit --program HzxzfSQzJ9WQKe6xBoP5AgHFP8a84CgLB8dovdtDrtMK --pool 2RJNUuj3y8CDibhCehvRoufAvkBG9idpKrryYosvZxi4 --nonce 2 --keypair C:/Users/jimbo/solana-keys/devnet-deploy.json
# dry run first; add --broadcast. NO --early: the point is the FREE matured door.
```

⚠️ **Size a top-up and judge solvency from `read`'s `outstanding (LIVE)` line and its I-4
verdict — never from `outstanding (stored)`.** `rewards_emitted` is banked lazily, only when
an instruction runs `checkpoint()`, so the stored figure is stale on a quiet pool. What this
run found, with the CLI as it was before #588 (one "outstanding owed" line, the stored
figure): nobody had touched this pool since 2026-09-09 09:57:24, so `read` reported
**0.019 BAYLA** owed while the true liability was **~4,275 BAYLA** — 7.70 days of un-banked
emission. The dry run's 1,995-BAYLA payout looked like a 100,000× overpay until the pool
account was decoded; it reconciled to within 0.012% of position #2's 46.68% weight share.
The PROGRAM is safe: `notify_reward` calls `checkpoint()` before it computes `outstanding`
and before both solvency `require!`s (in `notify_reward` itself).
#588 replaced that line: `read` now prints `outstanding (stored)` beside
`outstanding (LIVE)` (checkpoint replayed to chain now) and judges I-4 against the live
figure — `invariant I-4 holds: reward vault >= live outstanding` is the only pass, and a
BROKEN or UNVERIFIED I-4 makes `read` exit 1. `notify --preview` prints it as `owed (LIVE)`.
The hand formula `rewards_emitted + reward_rate × (min(now, period_finish) −
last_update_time) − rewards_paid` is a cross-check only: it overstates by the whole
`reward_rate × (min(now, period_finish) − last_update_time)` term while `total_weighted` is
below `min_weight_floor(min_stake)` (an empty pool), because the program burns those
seconds (I-11).

Position `#3` (30-day) matures 2026-10-09 if a second sample is wanted.

### 🔴 O-0909-2 — the devnet upgrade authority is a key Claude generated

`Gut9toQ...` was generated during the 09-09 session so the deploy could proceed. It is
fine for devnet and **must not be carried to mainnet**. The mainnet deployer is a
compile-time constant baked into the binary, so it has to be chosen BEFORE the mainnet
build, not after — see runbook §9.

---

## 🔴 2026-09-12 — CORRECTION: THE CEILING DOES NOT EXIST. DO NOT ACT ON THE SECTION BELOW.

Everything below this line that treats a cumulative `accounted_amount` as a kill switch is
**refuted**, and the incident response it asks for across BOBO / BRAINLET / RIZZ / SOY is a sweep
for a problem that is not there. Nothing below is deleted — it is the record of what was
believed — but do not execute it.

**What was measured on 2026-09-12** (mainnet, simulating the real `claim_rewards` and reading the
destination token account's post-state, so the PAYOUT is measured rather than the call's exit
code):

* **Program-wide, the counter stops nothing.** Of 9,797 classic reward entries carrying a
  non-zero counter, **5,868 are past `u64::MAX`** — and the largest sits **22,000,000x past it**
  with a successful claim on record. `accounted_amount` is written ONLY by a successful claim, so
  the maximum found anywhere is a proven working level. The 42.4% figure below is real; reading it
  as "42.4% are bricked" is not.
* **What actually breaks an entry is a reward-RATE change after it opened.** On pool
  `EFWpSpH9…` the rate changed (600,000/86400s → 7/1s) at **2026-09-01T05:40:01Z**
  (`last_amount_update_ts` = 1788241201). All 18 open positions split PERFECTLY on that instant:
  the **2** created before it revert 6000, all **16** created after it pay — no exceptions either
  way. The two that revert are the two SMALLEST positions (3,000 each) while the 1,000,000 pays
  ~13,700 and rises ~3,037/day, so it was never size either.
* **It cannot recur on this pool.** `update_pool` is one-shot on this program and is spent.

**What it cost while believed.** The card disabled Claim and captioned **"Rewards closed on this
position"** on a position holding ~13,700 claimable BAYLA, printed `0 accrued · 13,700.79
stranded`, and capped a 365-day stake at ~16,712 tokens against a danger that does not exist.
Fixed in **PR #556**: `claimCeilingReached` → `claimBrokenByRateChange`, new
`RewardPoolView.rateChangedAtTs`, and `CLASSIC_ACCOUNTED_CEILING` / `maxSafeStakeRaw` /
`maxSafeStakeAcrossPools` deleted outright rather than re-tuned.

**The operator action that IS owed:** none, on any of the other four pools. If a holder there
reports a claim reverting 6000, read that pool's `last_amount_update_ts` and compare it with the
entry's `created_ts` — that comparison is the whole diagnosis.

> **Why a careful sweep got this wrong, because it will happen again.** The 2026-09-06 sample had
> a GAP in exactly the wrong place: its successes topped out at 78% of `u64::MAX` and its reverts
> started at 265%, so nothing measured the band between and a LOWER BOUND was indistinguishable
> from an exact line. Worse, the two reverting entries were ALSO the two oldest, so "counter" and
> "predates a rate change" fit the same eight points equally well and the first one named won.
> **Check that the sample brackets the boundary, and check whether a second variable explains it
> just as well.**

---

## 🟢 2026-09-06 (LATE) — POST-SHIP SWEEP: what the ceiling fix did not reach

The ceiling fix is on trunk and the section below this one records it. This is the sweep that came
after: **four read-only auditors over the shipped diff, the other pools, and the open queue**, with
every surviving item re-checked at the file and line before it was written here.

Two things it establishes that the fix itself did not:

* **The ceiling is not a BAYLA problem.** Five residents run Solana/Streamflow pools — BAYLA, BOBO,
  BRAINLET, RIZZ, SOY. (⚠️ This paragraph used to quote `bungalows.ts:95` — *"Solana pools are always
  Streamflow"* — as the governing rule. That is no longer true, and the docstring saying it has been
  rewritten: a Solana pool now names its program by which FIELD carries its address, `stakePool` for
  Streamflow and `ladderPool` for the venue's own bayla-ladder. All five still run Streamflow today,
  so the ceiling still reaches all five; the rule that guaranteed it is gone.) PR #445's own
  `math.rs` reports **5,859 of 13,809 reward entries (42.4%)** past the
  ceiling program-wide on 2026-09-06. The shipped UI fix reaches all five automatically (one shared
  component); what has **not** happened for the other four is the incident response.
* **Three things shipped inert or stale**, below. None is a regression — each is something the fix
  built and did not connect, or a fact the fix made untrue elsewhere.

IDs continue the `C-0906-n` / `O-0906-n` series (1 and 2 are taken by the section below).

> **✅ CLOSED by PR #452 (2026-09-06).** All three were re-verified at file:line against trunk
> before being touched — no false positives. `claimablePoolsBefore` is now wired into
> `unstakeAndCloseForfeitingRewards` itself (not left to the caller) and ABORTS rather than
> forfeiting when a pre-close claim fails; a new lib helper `splitAccruedByClaimability` gives
> **both** accrued surfaces the dead half — `BungalowDashboardPanel` gets a "Stranded (cannot
> claim)" row and `LighthousePoolLive`'s header line gets a "· N stranded" clause; and
> `maxBoost`/`rateAtMax` now quote `maxDays`, so the card reads **1.98× at 3 months** instead
> of the self-contradictory "5.00× at 3 months". Every fix mutation-checked, mutation run first.
> The C-0906-4 warning against subtracting on an UNKNOWN verdict was followed: only a POSITIVE
> ceiling verdict strands anything, and an unreadable pending still poisons its total to "—".


### ✅ Settled by this sweep — recorded so nobody re-audits them

- **The stake amount cap is genuinely ENFORCED, not merely displayed.**
  `LighthousePoolLive.tsx:260` computes `safeCapRaw = maxSafeStakeAcrossPools(pool, chosenSecs)` —
  keyed on `chosenSecs`, so it re-derives when the lock picker moves — `:261` sets `overSafeCap`, and
  **`:740` puts `|| overSafeCap` in the Stake button's `disabled`**. `:762` carries the explanation.
- **The EVM lighthouses are structurally out of scope.** PEPE/QR/MFER/BNKR/DRB/JBM all carry
  `poolKind: 'ladder'` (LighthouseLadder / vendored Synthetix). No Streamflow, no u64 reward counter.
- **The 2026-09-06 section's own claims still hold on trunk** — re-run today, not assumed:
  ```bash
  git show origin/mvp-launch:frontend/src/components/bungalow/LighthousePoolLive.tsx \
    | grep -c 'exceedsVault || ceilingHit'                 # 2, and :918 is the rescue gate
  git show origin/mvp-launch:frontend/src/lib/bungalowStaking.ts \
    | grep -c 'ArithmeticError/i.test(msg)'                # 1
  ```

### ✅ C-0906-3 — CLOSED (PR #452) — `claimablePoolsBefore` shipped with NO CALLER, and it arms itself later

The most consequential item here, because it is **latent**: it does nothing today and becomes a
silent, uncompensated loss the day the dynamic reward pool is attached — which is the stated plan.

`unstakeAndCloseForfeitingRewards` **closes every reward entry, not just the broken one**. Its own
docblock says so (`bungalowStaking.ts:1070-1082`):

> *"the moment a second reward pool is attached this stops being 'forfeit the stranded classic
> rewards' and becomes 'forfeit the WORKING dynamic rewards too' … `claimablePoolsBefore` below is
> the fix: it names the pools this rescue can still be paid out of, so the caller claims those FIRST
> and only then closes."*

**There is no such caller.** The helper is defined at `:217`, described at `:1080`, and referenced
nowhere else in the app:

```bash
git grep -n claimablePoolsBefore origin/mvp-launch -- frontend/src
# bungalowStaking.ts:217 (definition), :1080 (its own docblock),
# bungalowStakingCeiling.test.ts (tests only) — no component, no call site
```

Either wire it into the rescue path in `LighthousePoolLive.tsx` (claim the still-live pools, then
close), or stop calling it "the fix" in that docblock. Do it **before** a second reward pool goes
live, not after — after is when it costs someone their working rewards.

### ✅ C-0906-4 — CLOSED (PR #452) — BOTH headline "accrued" totals still count rewards that can never be claimed

The ceiling guard never reached the second live-numbers surface. `BungalowDashboardPanel.tsx` calls
the same `readEntries`, sums `Object.values(e.pendingRaw)` across open entries (`:162-168`), and
renders **"Accrued rewards — N SYMBOL"** (`:302-303`). Its only caveat is an empty vault (`:316`).

```bash
git show origin/mvp-launch:frontend/src/components/bungalow/BungalowDashboardPanel.tsx \
  | grep -c 'ceiling\|ceilingHit\|accountedRaw'          # 0
```

**The pool page has the same defect in its header.** `LighthousePoolLive.tsx:325-331` is a
byte-for-byte twin of that reduce, rendered at `:795` as `{fmt(pendingTotal, decimals)} accrued` —
`pendingTotal` appears in exactly those two places, so nothing qualifies it. It is merely *less*
visible there, because the per-entry "Rewards closed on this position" button sits a few hundred
pixels below it. Fix both, or the dashboard fix leaves a smaller version of the same lie on the page
it links to.

So a holder whose position is dead is told they have rewards accruing. That is this repo's
most-repeated bug class — *a dead or unreadable thing must not render as fine*. Both surfaces already
get the **unreadable** half right (`:165` / `:329` collapse to `null` when any pool is unreadable);
it is only the **dead** half that is missing. `anyClaimCeilingReached` is exported and `accountedRaw`
already rides on the entries both read, so no new RPC is needed.

**Do not try to fix it by subtracting ceilinged pending from the total.** `bungalowStaking.ts`
nulls `pendingRaw` and `accountedRaw` in the SAME catch, so wherever pending is unreadable the
ceiling verdict is unreadable too — and `claimCeilingReached` deliberately returns `false` there,
because an unknown must never render as a verdict. Subtract only entries with a POSITIVE ceiling
verdict, and caveat the rest; treating "unknown" as "fine" is how this bug class starts.

### ✅ C-0906-5 — CLOSED (PR #452) — the card still advertises 5.00× at 365 days, which the venue no longer sells

`OFFERED_LOCK_CEILING_DAYS = 90` clamps the ladder the UI offers, but the headline numbers beside it
were not clamped with it:

```
LighthousePoolLive.tsx:286   rateAtMax = configuredAnnualRate(pool, primaryRp, pool.maxDurationSecs)
LighthousePoolLive.tsx:287   maxBoost  = stakeWeight(pool, pool.maxDurationSecs)
```

Both read `pool.maxDurationSecs` (365 days, 5.00×), and they render at `:426`, `:437` and `:454` as
the advertised range and *"up to 5.00×"*. **No one can select that rung** — `offeredMaxLockDays`
stops at 90 days, where the weight is 1.978×. The venue is quoting a boost and a rate it will not
sell, which is the same failure the ceiling work exists to prevent, pointed the other way. Feed both
through `offeredMaxLockDays(pool) * 86_400` instead.

**Same root cause, one line over:** the vault-dry copy at `:602-603` says *"all six of them pay 0"*.
With the clamp the ladder renders **four** — `lockPresets` filters its candidates to `days <= maxDays`,
so 1 / 7 / 30 / 90 survive and 180 / 365 do not. Count the presets rather than hardcoding a number.

### ⬜ C-0906-6 — two ceiling strings hardcode "BAYLA" in code four other residents render

```
bungalowStaking.ts:902        "Your staked BAYLA is safe and still returns in full when the lock ends…"
LighthousePoolLive.tsx:853    "…Your staked BAYLA is unaffected and returns in full when the lock ends."
```

Both sit in the **shared** Solana staking path, which BOBO/BRAINLET/RIZZ/SOY mount through the same
lazily-loaded `LighthousePoolLive`. A SOY staker who hits the ceiling is told their BAYLA is safe.
`bungalow.symbol` is already in scope at the component site; `writeFailure` needs the symbol threaded
in, or the sentence made ticker-neutral ("your staked tokens").

### ⬜ O-0906-3 — read the other four Solana pools for entries already past the ceiling

The fix stops new bad positions and explains dead ones. It cannot tell you **who is already
affected** — that needs a chain read, and it was never done for anything but BAYLA:

```
BOBO      PkwDYVNxyesAukE9STqRQL9H1pBpXbt1tVbiYVMX96w    (bungalows.ts:344)
SOY       5hgUVCWW4fwM7oq3SQyaj5ucVQFa2dQ4YqQc4JqrGXHj    (:346)
BRAINLET  2qSZBzjpxKzhJWmyaoN5kP3XQxUikH3SQR5suXuQjkZR    (:347)
RIZZ      BZ1rGCD8G5kXyKkXxmNh2Xf92QLz4PUZitzauMEdxd5c    (:354)
```

All four are recorded `"status": "live"` in `frontend/scripts/addresses.json` as pools created
2026-08-30, on the same 1–365d / 1.00×→5.00× ladder BAYLA ran. For each: decode the reward entries,
compare `accountedAmount` against `CLASSIC_ACCOUNTED_CEILING`, and count how many are past it. At
42.4% program-wide, expect some. Then decide what the holders are told — that decision is yours, not
a code change.

### ✅ O-0906-4 — THIS document still prints a paste-ready command for the withdrawn 365-day rung

Done 2026-10-29: the one paste-ready command left (in "What broadcasting needs from YOU") now
reads `--max-days <at most 90>`. The line numbers below are from 2026-09-06.

`docs/TODO_OPERATOR.md:554` gives a copy-paste ceremony invocation ending `--max-days 365`, and
`:790` describes the ladder ramping to that maximum. The venue stopped offering that rung when
`OFFERED_LOCK_CEILING_DAYS = 90` shipped — for the reason in its own docblock: at 365 days and 5.00×
the ceiling caps a position at ~16,712 BAYLA, so the best-paid rung is the one that breaks soonest.

A paste-ready command is more dangerous than stale prose: it gets run. Anyone creating a new
lighthouse pool from this file today builds the exact shape the incident was about. Annotate it with
the 90-day decision, or change the default — and note that `min_duration` / `max_duration` are
**create-only and immutable** on the stake program, so a pool created at 365 days keeps that maximum
for its whole life even though the UI will not offer it.

### ✅ O-0906-5 — PR #445 (`feat/bayla-ladder`) merged (`8bef013c`) — a SEPARATE rail, not a replacement

> **Superseded framing (owner decision 2026-09-17):** the Streamflow BAYLA pool and the
> ladder are separate products. The ladder does not replace the Streamflow rail, and no
> migration is planned; the Streamflow pool keeps running and still needs its own reward
> funding through its last lock. The body below is kept as the record of what was believed
> on 2026-09-06, under the banner above that says not to act on it.

An Anchor program at `solana/tegridy-amm/programs/bayla-ladder/`, **39 checks — 32 pass, 7 skipping,
zero failures**. It matters here because it is the rail that ends this incident class, and **it was
written knowing about it.** Its `math.rs` module docs make the lesson a stated invariant:

> *"A cumulative per-position counter that narrows to a fixed width WILL brick positions at scale …
> Here every cumulative quantity is u128, every operation saturates, and narrowing happens exactly
> ONCE — in `payable`, at the transfer, bounded by what the vault holds."*

It also uses a Synthetix rewards-per-weight accumulator, which is structurally why the DYNAMIC
program lacks the failure mode. **Its own verification gap is worth knowing before you merge it:**
the header records that SBF builds cannot run on this box (Application Control blocks `anchor` and
`cargo build-sbf`), which is why the money math is a dependency-free host-testable module and the
Anchor layer is a thin caller. CI compiles it; nothing here executes it on-chain.

### 📌 Recorded, deliberately not acted on

- **`maxSafeStakeAcrossPools` returning `null` means two different things** — *"no cap applies"*
  (an all-dynamic pool) and *"no cap could be computed"* (every rate unreadable) — and
  `LighthousePoolLive.tsx:261` treats both permissively. For a dynamic pool that is correct; for an
  unreadable rate it lets an unbounded stake through. Benign today, because BAYLA's classic rate is
  readable and the cap is non-null. Worth separating the two if the read path ever gets flakier.
- **The cap has ZERO margin after maturity, by construction.** `maxSafeStakeRaw` answers "the
  largest stake that can survive its OWN lock" — so a position opened at exactly the cap reaches the
  ceiling right about when the lock opens, and a holder who does not claim promptly at maturity can
  still lose the unclaimed remainder while the entry keeps accruing. The cap is a boundary, not a
  buffer, and the UI presents it as a maximum. If that turns out to bite, the cheap answer is to
  quote a fraction of it (say 90%) rather than the exact break point. Not changed today because the
  exact figure is what the arithmetic supports and inventing a margin would make the number a
  judgement call rather than a derivation — but the property should be known before someone stakes
  right at the line.
- **The 2026-09-06 section's `O-0906-2`** (the untracked orphan test file in the OneDrive checkout)
  is still open on purpose: that checkout belongs to another live session, and deleting untracked
  files under a running session is the hazard this repo already has a memory about.

---

## 🟢 2026-09-06 — SESSION CARRY-OVER: the u64 claim ceiling, and a duplicate built beside it

**The BAYLA claim-ceiling fix is ✅ SHIPPED.** [PR #444](https://github.com/fomotsar-commits/tegridy-farms/pull/444)
merged into `mvp-launch` on 2026-09-06 as `1c46d1b7`, with [#447](https://github.com/fomotsar-commits/tegridy-farms/pull/447)
(test hardening) folded in first and [#448](https://github.com/fomotsar-commits/tegridy-farms/pull/448)
(this section) alongside it. It was never lost — only mis-recorded. It is
complete: the library guard, the UI wiring, the ceremony script and the offered-lock ceiling.

This session built a **second, independent implementation of the library half** and committed it to
`claude/youthful-wescoff-6d9f91` — 17 minutes after #444's first commit, without knowing #444
existed. That happened because the session memory recorded the work as *uncommitted on a branch
called `nav-ia-liquidity`*; no such branch exists, the work had been committed to a differently
named branch, and a search for the recorded name found nothing. **Do not merge both.** #444 is the
one to land; the duplicate is strictly smaller.

The duplication is not entirely waste, and the useful part is recorded below: two implementations
derived the cap formula independently, from the same on-chain evidence, and agree exactly — and
mutation-testing the duplicate found three guards that #444 does not pin either.

Item IDs are date-qualified (`C-0906-n` code, `O-0906-n` operator) so they do not collide with the
`O-NEW-n` set in the 2026-09-05 section below.

### ✅ Settled today — do not re-litigate these

- **The cap formula is confirmed twice over.** `u64::MAX × reward_period × 1e9 / (weight ×
  reward_amount × secs)`. Two sessions reached it independently — #444 from the program's own
  transaction logs, this one from the SDK's `RewardEntryAccumulator.getAccountableAmount` — and the
  two functions are line-for-line equivalent, including the `stakeWeightScaled` call and every null
  guard. It also reproduces the recorded `30,501,000 / (weight × days)` rule and the observed 6.1-day
  break of the 1,000,000 BAYLA position. This number is no longer a single-source claim.
- **#444's `maxSafeStakeRaw` is correct on all three axes this session probed.** The three pins in
  C-0906-1 were run against #444's own implementation, in a sandbox copy, and all three pass. They
  are hardening, not a defect report.
- **Error 6000 no longer prints simulation JSON at the user — on #444.** `writeFailure` only
  special-cased 6012, so 6000 fell to the catch-all that renders `msg.slice(0, 140)`: 140 raw
  characters of JSON, which is what a holder saw on their phone. #444's version matches
  `/\b6000\b/ || /ArithmeticError/i`, which is **better** than the duplicate's `/\b6000\b/` alone.

### ✅ O-0906-1 — PR #444 is MERGED; the incident is mitigated in the product

Merged 2026-09-06 as `1c46d1b7` on **30 checks — 18 pass, 12 skipping, zero failures** (above the ~27
real-gate floor). The thing that mattered: the principal-rescue hatch used to be gated
`{!locked && exceedsVault && (`, and `exceedsVault` is false whenever the vault is funded — so for a
position killed by the ceiling the one honest exit **never rendered**, while `Unstake & claim` stayed
enabled and reverted 6000 every time. Trunk now gates it `{!locked && (exceedsVault || ceilingHit) && (`.

Verified on trunk after the merge, not inferred:

```bash
git show origin/mvp-launch:frontend/src/components/bungalow/LighthousePoolLive.tsx \
  | grep -c 'exceedsVault || ceilingHit'      # 2  — rescue gate + exit gate
git show origin/mvp-launch:frontend/src/lib/bungalowStaking.ts \
  | grep -c 'ArithmeticError/i.test(msg)'     # 1  — 6000 no longer prints simulation JSON
```

**What this does NOT do:** it cannot revive an entry already past the ceiling. The counter is
monotonic and `update_pool` is spent until ~2027-09-01. Those positions still exit only through
"forfeit rewards & take principal", at maturity — the fix is that the button now exists and says so.

### ✅ C-0906-1 — the three pins and the two throws MERGED as PR #447, and rode in with #444

Raised as a PR **into `fix/bayla-claim-ceiling`** rather than pushed onto it — that branch is checked
out in another session's worktree and moved twice while this was being written, so it gets a
reviewable diff instead of surprise commits. Merging it into #444 puts it under #444's full
`mvp-launch` gate; on its own, a PR based on a non-trunk branch runs almost no CI, so **do not read
its green as coverage.**

Three guards stayed green while the implementation was deliberately broken. Each mutation was run
against #444's own code and turns exactly one new test red:

| Mutation that survived #444's tests | What it would ship |
|---|---|
| refuse dynamic on the **rate** instead of on `kind` | a dynamic program that ever carries a rate gets a cap invented for it |
| price the cap off `pool.maxWeightScaled` instead of the **lock weight** | quotes **67,779** BAYLA at 90 days instead of **171,330** — 2.5× too tight |
| take the **loosest** cap across pools instead of the tightest | with two funded reward pools, the venue sells a position the faster one kills |

The middle one is the one worth having: every ordering assertion in *"is more permissive for shorter
locks"* still holds under it, because the term alone already makes them hold. Its expected value is
derived independently of the implementation, from `30,500,570 / (weight × days)`.

The same PR makes `maxSafeStakeRaw` **degrade to `null` instead of throwing** — `BigInt('abc')` throws
`SyntaxError`, `BigInt(Math.trunc(NaN))` throws `RangeError`, and this runs on the render path for the
amount field, so a throw takes the panel down rather than dropping one number. Neither input is
reachable from current on-chain data, so that half is hygiene, not a live bug.

### ⬜ C-0906-2 — the ceiling counter is only read for the first 8 OPEN entries

`readEntries` computes `accountedRaw` only for entries passing `accruing`
(open, `.slice(0, 8)` — `bungalowStaking.ts:779` on #444); everything else gets `{}`, which reads as
"not blocked". That is the **correct** degraded-read answer and a **pre-existing bound, not a
regression**: `pendingRaw` has always had the same cap and the existing vault gating already depends
on it. A wallet with 9+ open entries simply gets no ceiling verdict past the eighth. Present on both
branches; recorded once, here.

### ⬜ O-0906-2 — delete the orphaned test file in the OneDrive checkout before pulling

`frontend/src/lib/bungalowStakingCeiling.test.ts` is **untracked** in the OneDrive checkout — the
106-line orphan that survived when its implementation did not, and the thing that made this session
think the work was missing. #444 commits a 148-line superset at the same path. Git will refuse to
overwrite an untracked file on pull:

```bash
rm "frontend/src/lib/bungalowStakingCeiling.test.ts"     # in the OneDrive checkout ONLY
```

### 📌 The duplicate branch — what to do with it

`claude/youthful-wescoff-6d9f91` (`21c5ba1d`, `68afec04`, `fdf2d929`), **not pushed**, tagged
`ceiling-guard-21c5ba1d` and `ceiling-wrapup-fdf2d929`, full suite 573 files / 7919 green. It should
**not** become a PR — it would compete with #444 over the same five exports, and #444's versions are
better (its 6000 matcher catches `ArithmeticError` by name, not just the code).

**Everything worth keeping has already been lifted off it**: the tests and guards into PR #447, this
section into its own PR. Both landed, so nothing else on it needs to survive — the branch is gone and
the tags `ceiling-guard-21c5ba1d` / `ceiling-wrapup-fdf2d929` keep every commit reachable. Its
durable contribution is the independent confirmation of the cap formula, recorded above.

**The process lesson, which is the reusable part:** the session searched for the branch name its
memory recorded, found nothing, and concluded the work was lost. It was one `git branch -a --list
"*claim-ceiling*"` away from the truth. When a memory says work is uncommitted or missing, search by
**topic across all branches and `origin`**, not by the remembered branch name — in a repo with 139
worktrees and parallel sessions, a branch name is the least stable thing about a piece of work.

### 📌 UNVERIFIED — carried forward, not re-measured today

- **The 1,000,000 BAYLA position was recorded as crossing the ceiling on 2026-09-07.** From #444's
  own commit message and the incident write-up; no chain read was made this session. If it has
  crossed, it is a third dead entry and #444 already covers it.
- **When the two dead 3,000 BAYLA entries mature** decides whether the rescue hatch matters now or
  in 2027 — it is `!locked`-gated (`locked = nowSec < opensAt`), so it only ever renders after
  maturity. One on-chain read settles it.

---

## 🟢 2026-09-05 (LATE) — SESSION CARRY-OVER: what is left after the PR sweep

Nineteen PRs merged and the queue emptied. Every status line below was **read from the live
system today**, not carried forward. Where a number is quoted it is a measurement, and the
command that reproduces it is given so it does not have to be trusted.

### ✅ CLOSED today — do not re-open these

- **The six lighthouse ladder pools are FIXED.** Redeployed and repinned (#433). Verified by
  running the guard against trunk, not inferred: **6 of 6 at `6747 bytes / fixed / audited
  constants`, exit 0**, up from `6098 / prefix`. All six still read `replaceable`, so nothing
  had staked into a vulnerable pool before the swap. Deposit freeze lifted. Reproduce:
  ```bash
  node scripts/verify-ladder-builds.mjs     # expect: OK: all 6 ... exit 0
  ```
- **`MAX_FOT_FLOOR_HAIRCUT_BPS = 1000` — DECIDED: KEEP.** This was the one genuinely
  expiring decision (a `constant`, fixed at deploy). Four analysis angles + two adversarial
  reviewers; 5 of 6 said keep, both reviewers returned `mustChangeBeforeDeploy = false`.
  Lowering strands a token permanently — both non-swap exits reject any token that has a WETH
  pair (`withdrawTokenFees` :1683, `sweepTokens` :1838), so its fees have **no exit at all**.
  Raising only widens a corridor that needs owner misconfiguration to open. Opt-in per token,
  default 0, so nothing is worse off at any cap. **This no longer needs your attention.**
- **Migrations 024/025 are cleared to apply** (see the runbook section for the proof). Still
  needs your service-role credential — but the go/no-go is decided, including the silent
  failure mode.

### 🔴 O-NEW-1 — do NOT size key custody against the 10% FoT cap

The cap's NatSpec used to claim it *"bounds what a captured owner can extract."* **It does
not**, and that sentence was corrected in #431 — but if you formed a mental model from it,
correct that too:

`executeResetTWAPSnapshot` (`SwapFeeRouter.sol:1198-1211`) deletes `lastConversionSnapshot[token]`.
`_enforceTWAPMinETHOut` then takes its bootstrap branch (`SwapFeeRouterConvertLib.sol:586-592`) —
owner-only, `effectiveMin = callerMinETHOut`, i.e. **no TWAP floor at all**. A hostile owner
passes `minETHOut = 0` and takes up to **100%**, on the **same** `TWAP_SNAPSHOT_RESET_TIMELOCK`
the haircut uses.

What actually bounds a captured owner is **key custody plus the untimelocked `pause()` /
`guardianPause()`** — not any constant in that contract. Size custody accordingly.

### ⬜ O-NEW-2 — set `vars.BASE_RPC` (5 minutes, makes an alarm trustworthy)

`Address Registry — chain read` reads Base through **public** endpoints: `vars.BASE_RPC`
defaults to empty, falling back to `mainnet.base.org` / `base.drpc.org`. Those serve roughly
**five rapid calls then 429**, and the guard makes seven per pool.

#424 fixed the guard side (outbound pacing + 429-aware backoff, measured 5-of-6 unreadable →
0-of-6). But the daily run is still one throttle away from red-for-the-wrong-reason, and a
guard that cries wolf is one nobody reads by the second week.

```
Repo → Settings → Secrets and variables → Actions → Variables
  BASE_RPC = <keyed Base endpoint>      # ETH_RPC accepts the same treatment
```
Bound through `env:` in the workflow, never spliced into the script. Once set, a red genuinely
means pre-fix bytecode.

### ⬜ O-NEW-3 — the ladder guard's own failure mode, for whoever sees it next

If `verify-ladder-builds.mjs` ever reports `UNREADABLE — transport` again: **suspect pacing
before believing the chain is down.** That is exactly how it failed on 2026-09-05 — five of six
pools "unreadable" while answering a paced client perfectly. The lesson generalises: a
verification tool that is merely noisy is not an annoyance, it is *unavailable at the moment
you depend on it*.

### 📌 Not urgent, and deliberately recorded as such

- **`recoverCallerCredit()` is NOT a blocker.** Read live 2026-09-05: `callerCredit` = 2.4e12
  wei (**~$0.007**), and at 0.048 gwei the pull costs **~1.2x what it recovers**. "80% of fees
  stranded" is true and it is 80% of a cent. The existing section's "do not pull yet" verdict
  stands; `scripts/pull-caller-credit.mjs` reprices it on demand, which is why no figure is
  hard-coded here. Even the before-a-redeploy caveat is bounded: after one, the balance is
  still reachable via the owner-gated `recoverCallerCreditFrom(oldSplitter)`.


## 🟢 2026-09-05 — PRIVILEGED-REGISTRY TYPE FILTERS — newest layer; supersedes everything below

Commit `539ba990` on `claude/sad-hamilton-69698f`, tag `lend-eoa-whitelist-2026-09-05`.
**Committed, NOT pushed, no PR opened.** 13 files, 3038 tests green, 30 new.

A 204-agent adversarial sweep of the staking lending-whitelist fix found the same defect class
repo-wide: **a slot that grants a security relaxation but never checks its entry is actually a
contract** (`code.length == 0` = EOA; `== 23` = the `0xef0100‖addr` EIP-7702 delegation pointer,
which HAS code and is still one private key). Four instances fixed, two left.

### ⬜ REMAINING — an agent can do these alone

- [ ] **`RevenueDistributor` restaking rotation has no type filter on either half.**
      `proposeRestakingChange` (~`:717`) validates only `_restaking != address(0)`;
      `executeRestakingChange` (~`:725`) validates nothing. Every sibling consumer of the same
      interface filters. **LOW** — owner-gated, and the reads are gas-capped `try` calls, so a
      bad entry degrades rather than bricks.
      Fix: copy `MemeBountyBoard.setRestakingContract`'s three lines verbatim
      (`uint256 codeLen = _restaking.code.length; if (codeLen == 0 || codeLen == 23) revert ...`)
      into BOTH halves. Needs a `NotAContract` error added — the contract has none.
- [ ] **`TegridyLending` accepted-collateral wire has no type filter on either half.**
      `TegridyLendingAdmin.proposeAcceptedCollateral` (~`:405`) and
      `TegridyLending.applyAcceptedCollateralChange` (~`:2612`) both zero-check only, while the
      sibling `TegridyNFTLendingAdmin` (~`:149`) carries the full `codeLen > 0 && codeLen != 23`
      gate PLUS an ERC165 preflight. **MEDIUM** but **not deployed** — `TEGRIDY_LENDING_ADDRESS`
      is zeroed in `frontend/src/lib/constants.ts`, so this is pre-deploy hardening with no live
      exposure. Do it before that contract ever ships.

- [ ] **`contracts/foundry.toml:60` records SwapFeeRouter at 21,531 B / 3,045 B headroom — stale.**
      Measured **22,279 B / 2,297 B** on 2026-09-05 with this branch rebased on trunk. Most of the
      drift is TF-015's FoT-haircut state + timelocked setter (already on trunk); ~99 B is the
      admin-rotation type filter in this PR. Not urgent — 2,297 B is comfortable, and TegridyStaking
      is the contract that actually runs tight. Fold the correction into whatever next edits
      `foundry.toml`, because **editing that file busts forge's cache and forces a ~45-minute
      full rebuild**, so it is not worth a commit of its own. Consider giving SwapFeeRouter the
      same ratchet treatment as
      [`Audit_StakingEIP170Size.t.sol`](../contracts/test/Audit_StakingEIP170Size.t.sol) —
      it is the second-tightest contract and, like staking was, is currently guarded only by a
      comment and a CI step that merely warns.

- [ ] **`ReferralSplitter` — the `[L-28]` EOA filter guards the DEAD path; the live one has none.**
      Same shape as the SwapFeeRouter instance fixed in this PR. `setApprovedCaller` (~`:589`)
      carries the filter but reverts `SetupAlreadyComplete` on its first line once
      `completeSetup()` has run — and `recordFee` refuses to do anything until `setupComplete`
      is true. So the filter exists exactly for the window in which the guarded function is
      inert, and is absent for the contract's entire operational life: `proposeApprovedCaller`
      (~`:607`) zero-checks only and `executeApprovedCaller` (~`:619`) checks nothing before
      `approvedCallers[_caller] = true`. The contract's own `[L-28]` comment even notes the
      timelocked path is "ALWAYS available even after `completeSetup` flips". **Verified at
      source 2026-09-05.** **LOW** — `approvedCallers` is the `onlyApproved` credential for
      `recordFee`, which conserves `msg.value`, so this is credential containment, not a theft
      path. Reachable today with no EVM state transition, unlike the propose/execute drift cases.
      Fix: add the filter to `proposeApprovedCaller` AND re-check in `executeApprovedCaller`
      (the two-sided shape this PR adopted). `revokeApprovedCaller` must stay unconditional.
- [ ] **DRY the rule across the admin sister, and cross-link all four sites.** After this PR the
      single rule "reject `code.length` 0 or 23" lives at four sites in three shapes:
      `TegridyStaking._requireContract` (the helper), two inline copies on
      `TegridyStakingAdmin` (`proposeRestakingContract` + the new `proposeLendingContract`), and
      a fourth inline copy in `TegridyStaking.applyRestakingContract` that deliberately reverts
      `ZeroAddress()` instead of `NotAContract()`. No site cross-references the others, so the
      next change to the rule (a second delegation designator, a different heuristic) has four
      places to miss. The admin has **15,669 B** of headroom — no budget excuse, unlike the host.
      Fix: same `_requireContract` helper on the admin, route both propose paths through it, and
      add a one-line cross-reference at each site flagging that `applyRestakingContract` is the
      intentional odd one out (its revert selector must not be unified — changing it is
      caller-visible drift).
- [ ] **Add the reward-attribution regression test for a LEGITIMATE escrow.**
      `isLendingContract` confers six distinct powers; the new suite pins the transfer-guard
      relaxation and leaves the money-bearing one untested: `_isTrackedHolder` gates the
      per-tokenId reward ledger at seven credit sites and is the sole authority for
      `claimUnsettledForTokenId`. The EOA direction is now closed by the type filter, but a
      future edit to `_requireContract` or the `_approved` gate that broke a legitimate escrow's
      attribution path would be caught by nothing — and that path is where escrowed borrowers'
      rewards live. Fix: whitelist `LendEscrow`, drive a shortfall so it is credited **while
      tracked**, then assert `unsettledByTokenIdHolder(tokenId, escrow) > 0` and that
      `claimUnsettledForTokenId` pays that slice. The shortfall plumbing already exists in
      [`StakingLendingWhitelistEOA_2026_09_05.t.sol`](../contracts/test/StakingLendingWhitelistEOA_2026_09_05.t.sol)
      (`_seedUntrackedResidue` and its helpers) — this is the tracked-at-credit-time mirror.
- [ ] **Decide `contracts/certora/`'s status — it is ungated and reads as coverage.**
      `grep -rl certora .github/` returns nothing: no workflow builds or runs the harness, the
      6-rule spec, or the `.conf`. Nobody has checked whether the harness still compiles against
      the edited contract, and the spec contains no lending references at all. Either add a rule
      asserting the invariant this PR creates (any state where `isLendingContract[x]` is true was
      reached through a transition that saw `x.code.length != 0 && != 23`) — exactly what a
      prover is good at and a unit test is not — or put a header in `contracts/certora/README.md`
      recording that it is unmaintained and ungated, so no future reviewer mistakes it for
      verification.

### 🟡 One DECISION, not a task

- [ ] **Whitelisting is also a power exercised *over* an address, and this PR narrows the target
      set to contract holders. Record the call either way.** Every lens framed
      `isLendingContract` as a privilege GRANTED. It is equally a privilege exercised AGAINST:
      `applyLendingContract(victim, true)` immediately zeroes `votingPowerOf(victim)` and
      `aggregateActiveBoostBps(victim)`, bars the victim from `claimUnsettled()`, and bars anyone
      from `claimUnsettledFor(victim)` — with no requirement that the target consent, hold no
      positions, or have any relationship to lending. The timelock and `onlyOwner` bound *who can
      do it*, not *who it can be done to*. Post-fix the reachable targets are exactly the
      addresses WITH code — i.e. multisig, vault and DAO-treasury stakers, the largest governance
      weights. This may be entirely acceptable in a trust model where the same key already holds
      pause and admin replacement, but it was never decided out loud. Pick one:
      **(a)** add a sentence to `applyLendingContract`'s natspec stating the power plainly and
      that it is accepted, or
      **(b)** add `if (_approved && balanceOf(_lending) > 0) revert PendingLendingPositions();`
      so an address already holding positions cannot be conscripted — which also reinforces the
      `[LEND-RESIDUE-DEADLOCK]` fix from the other side.
      (b) is a behaviour change and needs its own mutation-checked test; (a) is a comment. Do not
      leave it implicit a second time.

All of the above were verified at `file:line` by three independent refuters. None is a live exploit —
both are owner-gated. They were kept OUT of `539ba990` deliberately: that diff already spans 6
contracts, and widening a security change further costs more review quality than it buys.
Each is a ~10-line change plus a mutation-checked test; model the test on
[`contracts/test/Audit_AdminRotationEOA_2026_09_05.t.sol`](../contracts/test/Audit_AdminRotationEOA_2026_09_05.t.sol),
which already covers the three fixed instances.

### 🔴 REMAINING — only you can do these

- [x] ~~**Push and open the PR**~~ — **DONE**: [#437](https://github.com/fomotsar-commits/tegridy-farms/pull/437),
      base `mvp-launch`, MERGEABLE. Rebased onto trunk `77b2dec7` first, because trunk had moved
      10+ commits (incl. TF-015 landing in `SwapFeeRouter.sol`, a file this PR also edits) and a
      **conflicting PR runs no CI in this repo while still reading clean**. 38 checks registered,
      0 failures — above the ~27 floor that distinguishes a real run from a starved one.
      **Still needs review + merge.**
- [ ] **Redeploy `TegridyStaking`** — the live contract at `0xcaDc93E9…046D` still runs pre-fix
      bytecode. Tracked in [`WAVE_0_TODO.md`](WAVE_0_TODO.md) §2 with the full rationale.
- [ ] **Before the queued staking↔NFT-lending whitelist**, read `unsettledRewards(addr)` and
      `balanceOf(addr)` on the live staking contract — **both must be 0** or the whitelist
      permanently deadlocks that residue against the DEPLOYED bytecode. Both read 0 on
      2026-09-05, but `kick()` is permissionless and the 48h window is public, so re-read
      immediately before proposing. Full runbook in [`WAVE_0_TODO.md`](WAVE_0_TODO.md) §4.

---

## 🟢 2026-08-30 — ISLAND BUILDOUT (WO-3 dry-runs done) — newest layer; supersedes everything below

Branch `claude/bungalow-buildout` (PR #341). Full plan: [`ISLAND_BUILDOUT_MASTER_PLAN_2026_08_30.md`](ISLAND_BUILDOUT_MASTER_PLAN_2026_08_30.md).

**Decision 1 below (BAYLA duration bonus) is RESOLVED ON-CHAIN — do not re-decide.** The
replacement lighthouse pool `EFWpSpH9rU6jGqpMPpo9VavMdBd64CdodakaJtCXEZ9f` carries the real
ladder (1.00x at 1d → 5.00x at 365d, ~21.9% → ~109.5% APR at the funded rate) and the frontend
is repinned to it. The old flat pool is retired (it still holds the operator's own 1,000 BAYLA
dust-test stake to ~2027-08; nothing can release it).

**WO-3 — Solana lighthouse dry-runs for the three settled Solana residents: DONE, nothing
signed.** All three mints verified ON-CHAIN 2026-08-30 through the ceremony script itself
(it now reads decimals + token program from the chain before planning; `--decimals` is only a
cross-check and the script refuses on mismatch):

| resident | mint | decimals | program | authorities |
|---|---|---|---|---|
| BOBO | `4nV5gNwwP68zUDat26ySChREqVaQaLudfJBkSgEzpump` | 6 | Tokenkeg (classic) | mint+freeze revoked |
| SOY | `8zsZESzrGoYVi1dVH4QNWXJ2EfW4v287aEGNiDvQpump` | 6 | Tokenkeg (classic) | mint+freeze revoked |
| BRAINLET | `4XKGjKaKowFvL5sYwh2AKx72vj9iwC8MNvpL44E9pump` | 6 | Tokenkeg (classic) | mint+freeze revoked |

No Token-2022, no extensions, no transfer hooks — the BAYLA ceremony flow works for all three
unmodified. **What broadcasting needs from YOU (per resident, ~10 min each):** pick the rate
(economics are your call — `--rate` is refused with a default on mainnet), then run the printed
dry-run command with `--keypair … --broadcast`, paste the pool address into the registry
`stakePool` slot, and FUND LAST in public. The shape used in the dry-runs, with the longest lock
cut to what the site offers (`OFFERED_LOCK_CEILING_DAYS = 90`; a pool's longest lock is fixed when
it is created, so never create one at 365, see O-0906-4):
`node scripts/bayla-lighthouse-ceremony.mjs --rate <yours> --mint <mint> --max-days <at most 90>
--max-weight 5 --accept-long-lock`. ⚠️ Do NOT broadcast a pool for a resident whose community
has not asked for one — a stake pool is a promise (locks with NO early exit), not a growth hack.

### ✅ THE LIGHTHOUSE ROLLOUT — 12 of 13 DONE (2026-08-30)

**⚠ THE OLD DEPLOY KIT THAT STOOD HERE HAS BEEN DELETED ON PURPOSE.** It listed
the pre-correction RIZZ / SOY / BRAINLET addresses; re-running it would deploy
pools against TICKER-COLLISION IMPOSTORS — tokens sharing the exact name and
symbol of the real residents. Nine pools already exist; do not re-deploy any of
them. Live addresses: `frontend/scripts/addresses.json` (`lighthouse-*`),
pinned in `bungalows.test.ts`.

**Live pools.** Base (vendored Synthetix StakingRewards; notifier = Base
fee-remittance Safe `0xfc5D…fbf1`; no owner role exists): QR, MFER, BNKR, DRB,
JBM. Solana (Streamflow, 1→365d ladder ramping 1.00x→5.00x): BAYLA, BOBO, SOY,
BRAINLET, RIZZ. Every reward vault is EMPTY and every card says so.

## ✅ ☑ REDEPLOY ALL SIX EVM LADDERS — C1. **CLOSED 2026-09-05 (PR #433). SPEND NO GAS HERE.**

> 🛑 **This section is history. Do not run any command in it.** All six ladders were redeployed
> and the registry repinned on 2026-09-05 (`0984c191`, PR #433). The guard reads **6 of 6 at
> `6747 bytes / fixed / audited constants`, exit 0**, and the "registry vs chain" job is green on
> trunk. Positive ID of the fixed build: `MIN_STAKE()` (`0xcb1c2b5c`) returns `100e18` on all six,
> and the six RETIRED pools **revert** on it — use that selector to tell the builds apart, never a
> deploy log.
>
> The new addresses, taken from the forge broadcast artifacts and never retyped:
> PEPE `0xBE1905de5FCDe60E13a9F1AfA44BEfdE1C5aaA1D` · QR `0x55B72f09d31f43834bf7Eba42f53a419a716F554` ·
> MFER `0xeCB3C54488A2A0dF764444f67B2Df6b8Ad4EaDd6` · BNKR `0xe6abC8AcA0415aFaC426ec1242BB17afABe8Dbcf` ·
> DRB `0x0aCB93fcFD5b1950D94064998017a2601b36D7bB` · JBM `0x3C339692ec7B3b96ad6F8fbEb5F5202164b44465`.
>
> ⚠️ **`npm run verify-ladders` reads the WORKING-TREE registry.** On any branch older than
> `0984c191` it re-reads the six RETIRED pools and prints a full-red FAIL table. That is a stale
> registry, not a live bug — check `git log -1 origin/mvp-launch` before believing it.
>
> **Still open below this banner, and genuinely so:** proving the notifier Safe can execute, and
> funding. Those are NOT closed — see the two ⬜ items further down.

**Why this section existed** (retained so the reasoning survives, not as an instruction):
`docs/LIGHTHOUSE_AUDIT_2026_09_01.md` proved rewards were payable out of other stakers' principal.
The SOURCE was fixed (`LighthouseLadder.sol:350` `withdrawPosition` and `:367` `earlyExit` now call
`_payRewards` before `_close`), and the six then-live pools still carried pre-fix bytecode.
Exposure was zero only while they stayed unstaked — all six read `totalSupply() == 0`, and that was
the whole window. The redeploy closed it before anyone staked.

> ⚠️ **The command that used to sit here named `DeployLighthouseStaking.s.sol`.**
> That is the SUPERSEDED vendored-Synthetix contract whose own header (`:21`,
> `:37`) says "reward payouts spend other stakers' principal" — i.e. following
> the old runbook deployed the C1 bug again. The correct script is
> **`DeployLighthouseLadder.s.sol`**. It deploys ONE pool per invocation from
> three env vars, so this is **six separate gas-spending broadcasts**.
>
> ⚠️ **Never put `--private-key` on a PowerShell command line** — it is written
> verbatim to `ConsoleHost_history.txt`. Use `--interactive`, or a
> `cast wallet` keystore.

**PHASE A — preflight, no gas.** Stop if any step disagrees.

```powershell
cd "C:\Users\jimbo\OneDrive\Desktop\tegriddy farms\contracts"
& "C:\Users\jimbo\.foundry\bin\forge.exe" test --match-path "test/vendor/*Ladder*.t.sol"
cd "C:\Users\jimbo\OneDrive\Desktop\tegriddy farms"
node scripts/verify-ladder-builds.mjs --self-test
node scripts/verify-ladder-builds.mjs
```

Note the path: the script is at **repo-root `scripts/`**, not `frontend/scripts/`
— that is what `.github/workflows/registry-onchain.yml:188` runs.

**What it printed at the time (measured 2026-09-05, BEFORE the redeploy):** PEPE read
`prefix / replaceable`, and **the five Base pools read `UNREADABLE — eth_call
failed (transport)`**, so it reported only "1 of 6 are still inert". That was a
GUARD bug, not a chain fact. It is fixed and merged; the guard now reads **6/6
`fixed`, exit 0** against trunk. The manual cross-check below is kept because the
technique is still the right one whenever a guard reports UNREADABLE:

```powershell
# RETIRED pools: the pre-fix five as measured 2026-09-05. For the live pools, use the
# ladder-* entries in frontend/scripts/addresses.json.
$pools = @{ QR='0xdcc3a95A0921b83326157132B17770f02094c8E3'; MFER='0x7288DbF43D3BDBfC439B6E8a47Aef225D4816273'; BNKR='0xe0A152EBC21891FD47a7Dcd6018cfE3a64363178'; DRB='0xB62BaD165997E95C503044787b2Dcc85DC6D83F1'; JBM='0xA0D43eF39C4940e68b2f81d51E6316a45C136D93' }
foreach ($k in $pools.Keys) {
  $body = @{ jsonrpc='2.0'; id=1; method='eth_call'; params=@(@{ to=$pools[$k]; data='0x18160ddd' }, 'latest') } | ConvertTo-Json -Depth 5 -Compress
  $r = Invoke-RestMethod -Uri 'https://mainnet.base.org' -Method Post -ContentType 'application/json' -Body $body
  "{0,-5} totalSupply = {1}" -f $k, $r.result
}
```

**Every one must be all zeroes.** Measured 2026-09-05: all five returned
`0x000…000`, and PEPE is `replaceable` — so all six are unstaked and this is a
REPLACEMENT, not a migration. **Re-run it immediately before Phase B**, because
the window closes the moment anyone stakes. A non-zero result on any pool means
STOP: that pool now holds someone's principal and needs a migration plan.

**PHASE A2 — dry run each pool (no `--broadcast`, costs nothing).** This
exercises every `_validate` gate, including the decimals assumption:

```powershell
cd "C:\Users\jimbo\OneDrive\Desktop\tegriddy farms\contracts"; $env:EXPECTED_CHAIN_ID='8453'; $env:REWARDS_DISTRIBUTION='0xfc5D5018E557941A3BB7Ff057d1B0c2eCC09fbf1'; $env:STAKING_TOKEN='0x2b5050f01d64fbb3e4ac44dc07f0732bfb5ecadf'; & "C:\Users\jimbo\.foundry\bin\forge.exe" script script/DeployLighthouseLadder.s.sol --rpc-url https://mainnet.base.org
```

**PHASE B — deploy. SPENDS GAS. IRREVERSIBLE.** Each broadcast creates a
permanent address with an **immutable** `rewardsDistribution` — there is no
setter and no undo. Do **QR first** as the cheap rehearsal, then the other four
Base pools, then PEPE on mainnet last. Add `--broadcast --interactive` to the
Phase A2 line, changing only `STAKING_TOKEN`:

| # | Pool | Chain | `STAKING_TOKEN` | replaced `stakePool` (RETIRED 2026-09-05) |
|---|------|-------|-----------------|----------------------|
| 1 | QR   | Base 8453 | `0x2b5050f01d64fbb3e4ac44dc07f0732bfb5ecadf` | `0xdcc3a95A0921b83326157132B17770f02094c8E3` |
| 2 | MFER | Base 8453 | `0xe3086852a4b125803c815a158249ae468a3254ca` | `0x7288DbF43D3BDBfC439B6E8a47Aef225D4816273` |
| 3 | BNKR | Base 8453 | `0x22af33fe49fd1fa80c7149773dde5890d3c76f3b` | `0xe0A152EBC21891FD47a7Dcd6018cfE3a64363178` |
| 4 | DRB  | Base 8453 | `0x3ec2156d4c0a9cbdab4a016633b7bcf6a8d68ea2` | `0xB62BaD165997E95C503044787b2Dcc85DC6D83F1` |
| 5 | JBM  | Base 8453 | `0x3313338fe4bb2a166b81483bfcb2d4a6a1ebba8d` | `0xA0D43eF39C4940e68b2f81d51E6316a45C136D93` |
| 6 | PEPE | Ethereum 1 | `0x6982508145454ce325ddbe47a25d4ec3d2311933` | `0xdC0B34cE782029f30382F42097f6b33F0544329c` |

Base rows use `EXPECTED_CHAIN_ID='8453'`,
`REWARDS_DISTRIBUTION='0xfc5D5018E557941A3BB7Ff057d1B0c2eCC09fbf1'`,
`--rpc-url https://mainnet.base.org`. PEPE uses `EXPECTED_CHAIN_ID='1'`,
`REWARDS_DISTRIBUTION='0x7D2620243EdAd69Ec81A53c4A063B07995A4Bd7d'`,
`--rpc-url https://ethereum-rpc.publicnode.com`.

If `L-INV-11` / `L-INV-12` revert, the build is pre-fix: **abandon that
contract and rebuild — do not repin it.**

**PHASE C — repin, in this order, no gas.** Hand the printed addresses to the
agent; it derives EIP-55 with `getAddress(addr.toLowerCase())`, **never
hand-typed** (a hand-typed checksum silently broke four Base cards on
2026-08-30). Order matters — `bungalows.ts` is what the CI gate parses:

1. `frontend/src/lib/bungalows.ts` — the six `stakePool` values (`:334-340`).
2. `frontend/scripts/addresses.json` — the `ladder-*` address fields; flip the
   superseded entries to `"status": "retired"` with a reason, don't delete them.
3. `frontend/src/lib/bungalows.test.ts:283-289`.
4. **Leave `frontend/src/lib/lighthouseLadder.ts` `C1_UNSAFE_LADDER_POOLS`
   ALONE** — it is keyed by address and self-lifts on repin. Clearing it by hand
   would un-freeze the abandoned pools.

**Why C1 cannot be proven directly on-chain:** the fix is a pure statement
reorder — no selector change, no readable value. But the C1 commit `4164294c` is
an ancestor of the `MIN_STAKE` dust-floor commit `3cba6608`, so an on-chain
`MIN_STAKE() == 100e18` transitively proves the ordering fix is in the deployed
bytecode. That is exactly what `verify-ladder-builds.mjs` gates on, and why
"registry vs chain" in `.github/workflows/registry-onchain.yml` is the check
that closes this out.

Hand the printed address to the agent: it derives the EIP-55 form with
`getAddress(addr.toLowerCase())` — NEVER hand-typed, since a hand-typed
checksum silently broke four Base cards on 2026-08-30 — wires the registry,
and pushes.

**⬜ BEFORE FUNDING ANY BASE POOL — prove the notifier Safe can execute.** All
five Base lighthouses bind `rewardsDistribution` to `0xfc5D…fbf1` PERMANENTLY
(the vendored contract exposes no setter). The registry records that Safe as
never having executed a transaction. Do a throwaway Safe transaction from it
first; if it cannot execute, those five pools can never be funded and would
have to be redeployed with a working notifier.

**⬜ FUND LAST, IN PUBLIC.** EVM: `contracts/script/FundLighthouseStaking.s.sol`
enforces the same-token law (`reward <= balanceOf(pool) - totalSupply()`) in the
broadcast path — but the broadcaster must BE the notifier Safe, so run it with
`--sender` and execute the printed calls through the Safe UI rather than
broadcasting an EOA transaction. Solana: `--fund --pool <addr> --amount <whole>`
on the ceremony script.

**⚠ VERCEL ENV FOOTGUN.** `VITE_BAYLA_STAKE_POOL`, if set in Vercel, OVERRIDES
the hardcoded BAYLA pool. It must be unset or exactly
`EFWpSpH9rU6jGqpMPpo9VavMdBd64CdodakaJtCXEZ9f`. The ceremony script's closing
"set this in Vercel env" line applies to BAYLA ONLY — never point that variable
at another resident's pool; every other pool is hardcoded in the registry.

---

## 🟢 2026-08-29 — SOLANA LP VENUE + BAYLA SURFACES — supersedes everything below

Two sessions' work. Full records: [`SOLANA_LP_VENUE_2026_08_29.md`](SOLANA_LP_VENUE_2026_08_29.md)
and [`BAYLA_STAKING_SWAP_2026_08_28.md`](BAYLA_STAKING_SWAP_2026_08_28.md).

**Baseline after: frontend 446 files / 6,279 tests green, tsc clean, eslint clean, a11y green on
`/pools`, `/solana` and `/swap` across chromium + iPhone + iPad + mobile-chrome.** Still unpushed.

**Landed (do not redo):** the BAYLA lighthouse staking module rebuilt on the TOWELI card pattern
(lock presets as buttons carrying each lock's rate, "paying now 0%" beside "configured 109.5%",
unstake disabled until the lock opens) · the Solana swap ungated and a `ChainSwitch` on both trade
surfaces · the Bayla dashboard reworked · **the whole cp-swap client, own-pool router and `/pools`
surface**, built to the deploy boundary.

### 🔴 THE SOLANA LP VENUE — only you can unblock it, and it is ONE instruction from live

Everything on the client side is written, tested and merged. The venue itself needs six things,
in this order. Detail and the traps are in `SOLANA_LP_VENUE_2026_08_29.md` §3.

1. **Generate a fresh keypair** for cp-swap and put its pubkey in `declare_id!`. The old id
   (`3ZvZXEBr…`) was closed 2026-08-13 and is permanently SPENT — it can never hold a program again.
2. **`admin::ID` must be a signable, system-owned, FUNDED account.** It is resolved at compile
   time, so getting it wrong costs another program upgrade. ⚠️ This is exactly what bricked
   2026-08-08: it was set to the Squads MULTISIG ACCOUNT, which can neither sign a CPI nor pay
   rent, which made `create_amm_config` permanently uncallable. Fund it above AmmConfig rent —
   the audit found it holding 0.001 SOL. ⚖️ Whoever holds it can also freeze any pool
   (graduated, burned-LP pools included), close the migration permission from step 5, turn
   pool creation off (`update_config` param 6, which fails every graduation until it is set
   back), raise `create_pool_fee` high enough to brick every pending graduation, and change
   the trade and creator fees of every pool on the config (params 0 and 7, graduated pools
   included) — decide who holds it on purpose (MAINNET_RUNBOOK §5, "OWNER DECISION").
3. **`create_pool_fee_reveiver::ID` must be a WSOL TOKEN ACCOUNT, not a wallet** — the create path
   deserializes it as `InterfaceAccount<TokenAccount>` and calls `sync_native`. Also compile-time.
   Create the treasury's WSOL ATA **before** the deploy.
4. **Deploy, then run `create_amm_config`** — the two-step that has never once run in this
   program's history. Recommended args (0.25% trade / 12% protocol / 4% fund / 0.15 SOL create /
   0% creator → trader pays 0.25%, LPs keep 0.21%, venue takes 0.04%):
   `create_amm_config(0, 2500, 120000, 40000, 150000000, 0)`
5. **Run `create_permission_pda` for tegridy-launch's migration authority** (`["migauth"]`,
   one per program). Same admin key as step 4. This needs **tegridy-launch deployed and
   initialised first** (MAINNET_RUNBOOK R6/R7, then R7b), so it is not a cp-swap-only step:
   `node scripts/tegridy-launch-operator.mjs create-permission --cp-swap-program <new cp-swap id> --program-id <new tegridy-launch id>`.
   Both flags are required: both defaults are spent 2026-08 ids, and the harness refuses them.
   Detail in MAINNET_RUNBOOK §5c.
   Without it every launch graduation fails `MigrationPermissionMissing` (6021) when the curve
   fills; nothing earlier warns. The pool venue itself works without it; graduation does not.
6. **Publish the new id as `VITE_SOLANA_CPSWAP_PROGRAM`, then REBUILD and redeploy the
   frontend.** `/pools` goes live, the fee sheet starts reading off chain, and the swap starts
   quoting our own pools — no code change. ⚠️ This used to say "no frontend redeploy needed
   beyond the env var", which is wrong: Vite bakes every `VITE_` variable into the bundle at
   BUILD time, so setting it in Vercel does nothing to the site until a new build ships.

Optional but cheap, and it protects the whole thing: **arm branch protection on `mvp-launch`.**
`diff-guard`, which proves the AMM differs from Raydium only by the pinned delta, has **zero required checks**, so it
is advisory today. Unenforced, it is a comment.

### ⬜ REMAINING — an agent can do these alone, AFTER the deploy above

1. ~~**Wire execution against our own pool.**~~ **Built 2026-10-06**, on branch
   `feat/solana-swap-routes-to-own-pool`; it is live once that branch is merged. The swap page
   finds every pool of ours for the pair (the launch pool, the standard address on fee tier 1 and
   on tier 0, and what the pool index names), prices each with its own tier's fee, and lets
   `lib/solana/route.ts` pick: our pool unless Jupiter pays more, a tie stays here. When our pool
   wins, Buy opens a review of a swap in that pool (`write/venueSwap.ts`, kind `venue-swap`), with
   the same test run and Sign in wallet as liquidity. Both venues are quoted again when Buy is
   pressed, and a route that changed is shown, not taken. Before this the page looked only at
   tier 0's standard address, so the owner's BAYLA/SOL pool (tier 1) was never compared, and
   every trade was sent to Jupiter whatever the line said.
2. **The LP forms on `/pools`** — create-pool / deposit / withdraw. Same reason, same unblock.
3. ⚠️ **PICK ONE HOME for cp-swap client code — this is the repo's THIRD "two
   implementations of one thing".** `lib/launcher/solana/curve/program.ts` grew
   cp-swap PDA helpers (`cpAmmConfigPda`, `cpAmmAuthorityPda`, `cpLpMintPda`,
   `cpPoolVaultPda`, `cpObservationPda`) because `migrate_to_amm` has to derive the
   pool it migrates into; `lib/solana/cpswap/program.ts` (2026-08-29) derived them
   again. They are pinned EQUAL by `cpswap/pdaAgreement.test.ts`, so the duplication
   is safe today and any divergence fails loudly — but it should be one home.
   **Recommendation: `lib/solana/cpswap/` wins** (it is the dedicated client, its
   seeds are checked against the Rust source, and it refuses to default to the SPENT
   program id, which the launcher helpers do). Do it AFTER the branch below merges —
   refactoring under an open branch on the same file is how a divergence becomes an
   unreviewable conflict.
4. 🔀 **Review and merge `claude/create-amm-config-builder`** (worktree `C:/tw`,
   commit `c16191e7`, clean, unmerged). A parallel session built the
   `create_amm_config` / `update_amm_config` instruction builders — the one thing
   `/pools` does NOT build (it renders the args for the operator to run by CLI).
   Its `createAmmConfig` discriminator matches the one derived independently here
   byte-for-byte, and it documents the same BE-seed / LE-arg asymmetry. It lands in
   the curve client's `ix.ts`; per item 3 it probably belongs in
   `lib/solana/cpswap/ix.ts` instead.
5. **Move Jupiter routing to the self-hosted swap API.** The routing ENGINE stays (most volume,
   longest track record on Solana; swapping to a smaller aggregator is backwards from rule 0). The
   hosted `lite-api.jup.ag` endpoint is the real dependency — if it rate-limits, our swap dies.
   ⚠️ The aggregator security-history research was interrupted and never finished; if an engine
   change is ever considered, finish that first.

### 🔴 Two decisions on the BAYLA lighthouse pool

1. ✅ **RESOLVED ON-CHAIN 2026-08-30 — see the 08-30 layer at the top.** The ladder pool exists
   (`EFWpSpH9…EZ9f`, 1.00x→5.00x) and the frontend points at it; the flat pool is retired.
   Original text kept for the record:
   **The pool grants NO duration bonus.** `minWeight == maxWeight == 1e9`, so a 365-day lock earns
   exactly what a 1-day lock earns — only the exit date changes. `maxWeight` is set at pool
   CREATION, so a TOWELI-style "lock longer, earn more" curve needs a **new pool and a staker
   migration**. The UI already implements the program's real weight curve and would light up with
   zero code changes. Decide; do not assume either way.
   ✅ **The tool for it already exists:** a parallel session added `--max-weight <x>` to
   `frontend/scripts/bayla-lighthouse-ceremony.mjs` (`d9ab6c92`), which sets the bonus at
   `--max-days` ramping linearly from 1.00x, and prints the resulting LOCK LADDER (weight,
   effective daily rate, simple APR per tier) before anything is signed. It independently
   confirmed the same finding: `maxWeight` is a stake-pool field with **no update
   instruction**, so it is fixed for the life of a pool.
2. **A one-click "top up the reward vault"** is buildable (the reward pool is `permissionless:
   true`, and the SDK ships `fundPool`) and was left out only because Streamflow takes a protocol
   fee on funding that must be read and disclosed first. Say the word.
3. **The vault is still empty**, so the lighthouse pays 0% — unchanged, and the panel says so in
   four places.

---

## 🟢 2026-08-28 (LATE) — CONSOLIDATION SWEEP — newest layer; supersedes everything below

A wrap-up pass over every parallel session. Full record:
[`CONSOLIDATION_2026_08_28.md`](CONSOLIDATION_2026_08_28.md).

**Trunk is now 49 commits ahead of `origin/mvp-launch` and UNPUSHED.**
Ten branches merged, two stranded worktree fixes rescued. Verified before commit:
**frontend 437 files / 6,126 tests green, tsc clean; contracts 81 tests green across the 8 merged
suites.** Nothing here is pushed and nothing is deployed.

**Landed this sweep (do not redo):** NativeBuyRouter first coverage · restaking bonus-insolvency
fix (CONFIRMED HIGH) · nftfi vault seizure-race fix (CONFIRMED) · v4 BoostedLP zero-oracle
`emergencyWithdraw` · v2 forfeit deletion + additive power legs · row 8 TWAP re-anchor + the
V2-provenance CI gate (this carries **PR #335**'s commits) · the 08-28 frontend audit (53 findings,
46 fixed, incl. the `/bayla` infinite-reload) · the components ghost-code guard.

### ⬜ REMAINING — an agent can do these alone

1. **Rebase `prep/island-wave-five`** (1 commit, 25 files — the homepage "arrival inversion").
   Conflicts with the avantgarde audit on `frontend/index.html` + `frontend/vercel.json`; the CSP
   header is the only genuinely contested line. Both changes are wanted.
2. **Reconcile `claude/bungalow-buildout`** (2 commits, 43 files — Base scanner, curve trust strip,
   dead-end funnels) against the Bayla parity work. Conflicts on `lib/bungalows.ts` and
   `ArtStudioPage.tsx`: two divergent implementations of the same bungalow surface. **Pick one** —
   this is the third "two incompatible versions of the same feature" in this repo.
3. **Retire `claude/curve-discovery-grid`** — superseded by trunk's own curve discovery
   (`c8bd1a31` + the origin curve commits). Confirm nothing unique is stranded, then delete.
4. **Prune ~40 April-2026 agent worktrees** that carry dirty trees. They are 4 months and 100+
   commits stale and they poison every future worktree sweep with false positives.
   ⚠️ Remove junctions with `cmd /c rmdir`, **never** `rm -rf` — that has already deleted 961
   vendored-lib files out of the main checkout once.
5. **Un-pin foundry.** `ci/pin-foundry-toolchain` pinned 1.7.1 because the two reentrancy suites
   flipped red under 1.8.0. The actual cause is now fixed on trunk (`a04b8a8a`, non-zero sentinel
   arming). Re-test on 1.8.0 and drop the pin if green.

### 🔴 REMAINING — only you can do these

1. 🔴 **THE SIGNING SESSION — the Base window is OPEN and closes `2026-09-13 18:45:19 UTC`.**
   The "closes Sept 2–3" this line used to carry was the FIRST proposal. It expired, was cancelled,
   and was **re-proposed on 2026-09-05** — so the deadline moved forward, it did not pass. Read the
   corrected 2026-08-28 layer below before you open
   [`SIGNING_SESSION_2026_08_28.md`](SIGNING_SESSION_2026_08_28.md), which still describes the dead
   first attempt.
2. **Decide whether to push.** 48 commits sit local. Nothing reaches prod until you push; prod
   auto-deploys on green trunk, so **pushing this sweep deploys the frontend audit's 46 fixes.**
3. ⚠️ **The LIVE staking over-mint is pinned but NOT fixed** (`StakingRewardOverMint.t.sol` is a
   passing `_KNOWN_DEFECT` characterization — it goes red when the bug is fixed). Reward liability
   inflates ~2× as the pool nears depletion. **Interim, no redeploy: keep the reward pool funded
   ahead of emission — top up, or cut `rewardRate` — BEFORE the reserve depletes (~2026-10-11).**
   That keeps the cap from binding. The real fix is the Synthetix funded-period rebase, a migration
   on a live contract.
4. **US regulatory decisions** + **distribution** — unchanged, see the layer below.
5. **Exclude the repo from OneDrive sync.** Now also implicated in wedged `forge` invocations
   (two builds hung at ~2s CPU and had to be killed this session), not just stale `node_modules`.

---

## 🟢 2026-08-28 STATE — the curve / audit / US-compliance layer

A curve-launchpad + audit + US-compliance session. The launchpad now has a **usable, tested front
door** (token identity, discovery, honest copy) and the fleet closed a real trapped-NFT bug. What's
left needs YOU — a signature, a decision, or counsel — in unlock-per-minute order.

**CLOSED this session — do not redo (all pushed + prod-verified):**
- Curve **token identity** (image/description/socials via Irys, no redeploy) + **discovery** (Live
  Launches grid + permanent `/eth-curve/:token` page + creator claim UI). The launchpad's #1–#3
  competitive gaps. Live on prod (verified in the deployed chunk).
- **17/17 L2 contracts verified** on Base (Etherscan) + Robinhood (Blockscout).
- **v4 BoostedLPStaker**: audit found a REAL trapped-NFT path (oracle ABI-break re-traps under
  0.8.26, both cases); fixed with a zero-external-call `emergencyWithdraw` hatch, mutation-verified.
- **US misleading-claims copy fix** (`cdedbc22`): the curve reserve claim now matches what the code
  enforces ("ecosystem reserve… discretionary, not enforced on-chain"; dropped the "bribes"/"survival"
  over-promise) + a creator-issuer/securities line at the create point. Live.
- **First-creator flow now regression-protected** (`0f1ae62b`): 4 mutation-checked container tests
  pin the upload-before-tx safety ordering, receipt-log parse, and identity-retry path.
- **CORRECTION to the "redeploy on ask" standing item below:** prod **auto-deploys on green trunk**
  now — verified this session on multiple commits (Vercel posted success without the CLI). The
  CLI-redeploy standing item is retired unless a deploy visibly fails.

**WHAT NEEDS YOU — in order:**

1. 🔴 **THE SIGNING SESSION — re-dated 2026-09-09 from chain state. Base closes
   `2026-09-13 18:45:19 UTC`; Robinhood has already lapsed and must be re-armed.**
   Full runbook: [`SIGNING_SESSION_2026_08_28.md`](SIGNING_SESSION_2026_08_28.md) — but note that
   document still describes the FIRST proposal and its dead Sept 2–3 dates.
   - **Part A — Base 8453 is 3 of 4 DONE.** `owner()` is already the Safe `0xBC4E…Be5B` on
     TegridyTWAP, SwapFeeRouter and SwapFeeRouterAdmin. **Only the factory is left**:
     `acceptFeeToSetter()` — selector `0x2dd072a0`, value 0, to `0x12a249A0…9fEC`, from the Safe.
     Simulated read-only from the Safe on 2026-09-09: returns `0x`; from any other caller it reverts
     `NOT_PENDING`. ~43k gas, both owner EOAs funded.
     Window is enforced on chain as `feeToSetterChangeTime` (`1788720319`) + 7 days →
     **opened 2026-09-06 18:45:19 UTC, closes 2026-09-13 18:45:19 UTC.**
   - ⚠️ **The "nonce-0 Safe smoke test" no longer applies to Base.** Safe `0xBC4E…Be5B` reads
     `nonce() = 3`, `getThreshold() = 2` — it has proven it can sign. That hazard is closed here. It
     is NOT closed for the mainnet Safes or for the notifier Safe `0xfc5D…fbf1`, which are still at
     nonce 0.
   - ⚠️ **Queue nothing guardian-related ahead of the accept in the same sitting.**
     `acceptFeeToSetter` force-cancels a `GUARDIAN_CHANGE` queued before it: the guardian work is
     destroyed and its 7-day window burned, while the accept still reports success.
   - 🔴 **Robinhood 4663 has lapsed on all four legs.** `pendingFeeToSetter` is still the Safe but
     `feeToSetterChangeTime` (`1787806926`) + 7 days expired **2026-09-03 05:02 UTC**, and the three
     `acceptOwnership` windows expired **2026-09-09 05:01 UTC**. The slot is still occupied, and
     `proposeFeeToSetter` reverts `CANCEL_EXISTING_FIRST` while it is — so RH is now
     **cancel → re-propose → wait 24h → accept**, from the deployer EOA, not a single signature.
   - `FEE_TO_SETTER_DELAY` is **86400 (24h)**, read from the deployed contract. Anywhere in these
     docs that says 48h is wrong.
   - **Part B — reserve-recipient → Treasury Safe**, one `setLaunchConfig` per chain (mainnet + both
     L2s). **FREE while `launchCount` is 0 on all three (verified); permanently impossible for any
     launch created before it** (recipient is snapshotted per-launch). Do it in the same sitting.
   - Miss the deadline = re-propose + wait; not fatal, but roles stay on the hot deployer EOA.
     Robinhood is the worked example of exactly that, and it lapsed unnoticed because this document
     said it had already closed.

2. 🟡 **US regulatory decisions — counsel + operator.** Copy is now honest (done); "within bounds"
   still needs you. Risk-ranked with cost-to-mitigate: [`US_COMPLIANCE_BRIEF_2026_08_28.md`](US_COMPLIANCE_BRIEF_2026_08_28.md).
   Cheapest-high-impact, no lawyer needed: **geoblock US/sanctioned jurisdictions** (representation-only
   today, no geofence in code) and **form an entity before the first fee dollar** (Terms admit none
   exists). Needs counsel: securities status of the curve tokens + the promoted-earnings model. The
   pump.fun SDNY docket (all-memecoins-are-securities + RICO/"casino") is the roadmap — your model has
   MORE ecosystem features, so more exposure, but zero launches = low target profile today.

3. 🟢 **Distribution — the actual Sept-30 bet.** The product is done; the constraint is one external
   human paying us. Highest-probability path is a NAMED person, not SEO: a BAYLA/island community
   member launching a sister token, or one of hood.fun's ~68 orphaned creators (hood.fun died —
   "for sale" — leaving working tokens with no venue). Outreach is operator work; Claude can build
   the target list + pitch assets on request.

4. ⚙️ **Environment — exclude the repo (or `frontend/node_modules`) from OneDrive sync.** OneDrive
   keeps reverting the checkout's installed deps to a stale cloud snapshot (~20-min half-life),
   breaking local tooling repeatedly. A settings change only you can make; zero effect on prod/CI.

**Still moving (fleet, not you):** v2 forfeit-deletion residuals (dead views + a contradictory doc
comment), NativeBuyRouter test-gaps, and the #336 provenance stack (equivalence independently proven
bit-identical; its operator half — redeploy the SwapFeeRouter stack to actually LAND row 8 — is
tracked in this file's row-8 section).

---

## 🟢 2026-08-25 STATE — this layer supersedes the sections below where they disagree

An 08-24 full scan → same-day fix session → 08-25 go-live + an 8-lane verified sweep moved a lot.
Every claim here is probe- or read-verified today, not carried forward.

**CLOSED — do not redo:**
- ~~§0.1 login change-set~~ — **DONE 08-25, live**: DROPs + 014 + 013 applied; SIWE `?action=nonce`
  → 200 (production's first ever); analytics `accepted:1`. Never run 008 after — rule stands.
- ~~§0.2 redeploy~~ — done 08-25 morning… **and already owed again**: six fix-pushes since (see
  the new standing item below).
- ~~§1.2 birth secret~~ — set + verified (invalid-body probe passes the secret gate → 400).
- ~~§1.3 DBC v2~~ — stays retired. ~~Decision 4 light-scrim~~ — superseded by the 08-23
  light-mode removal. The Slither triage is NOT "unrefuted": `SLITHER_TRIAGE_2026_08_22.md`
  Appendix A IS the refutation pass — 12 verdicts rejected, **8 real pre-deploy contract defects
  to fix; no suppressions until then**.

**NEW STANDING ITEM — redeploy on ask.** Prod deploys are CLI-only and agent-blocked, so after
any fix batch: `npx vercel --prod --yes` from repo root. Right now prod is 6 pushes behind trunk
(incl. the 332KB vendor-solana first-paint unweld and the API timeout/failover batch).

**CLOCK CORRECTION — the top decision is now dated ~Sept 30.** Live reads 08-25:
`rewardsRemaining` = 2,549,296 TOWELI at 71,219/day ⇒ **the staking reward pool runs dry in
~5 weeks** (docs said ~Oct 11; the balance-based figure is an upper bound). Top-up or rate-cut —
one sentence, then it's executable.

**THE ONE-SESSION SWITCHBOARD (§2.1 grew):** migrations **016–021 plus the new 022/023**
(`frontend/supabase/migrations/` — 022 = the recovered native_orders/trade_offers REVOKE with its
preflight inline; 023 = 004 §2 standalone). Order: 017 AFTER 015 (done), rest order-free, never
008 after any of them. Probe-verified today: all six stores answer schema-missing/store-unavailable;
**every env var except `BOT_LINK_SECRET` is already set** — the doc's env worries are stale.

**MULTICHAIN (M.2 gate):** M.1's four role Safes verified live on BOTH chains — but all eight
instances have **nonce()==0: the "proven signers" smoke test has never run** and is the sole
blocker before M.2. Full addresses + warnings now in `frontend/scripts/addresses.json`
(`l2-*-safe`); receipts on trunk; **4663 deploys use `docs/ROBINHOOD_CAST_REPLAY.md`** (forge
cannot broadcast there — the old script headers said otherwise and are fixed).

**CORRECTION to an 08-24 note:** the Whetstone petition is NOT "no longer necessary" in
general — the own-curve rail doesn't need it, but the Doppler/V4 graduate-to-us leg still does
(§ TIER 3 stands). Its merge precondition is now satisfied; re-run the §15 reads before sending.

**Fee rail (pre-deepening precondition):** re-verified unchanged — 2.4e12 wei still parked in
`ReferralSplitter.callerCredit`; permissionless `recoverCallerCredit()` never called. The
registry's false "earned 0 wei" note is corrected.

**Dependabot:** all 8 open PRs (#324–331) rebased onto today's green trunk — merge them when
their checks finish. Two absorbed doc branches still owed a delete:
`git push origin --delete claude/sad-almeida-bde63d todo-update` (agent-blocked).

⛔ **NEW 2026-08-26 — the Robinhood curve launcher is LIVE and its reserve recipient is an EOA.**
`TegridyCurveLauncher` deployed to Robinhood 4663 at **`0xA2e7E7Fae91846E4c92af7f4b43b24CDd9aBF4F5`**
(tx `0x0b18e2dd…d2bc`, block 46343018). Verified on chain 2026-08-26 — owner, pauseGuardian and
treasury are all the correct L2 role Safes, WETH matches, and the FACTORY answers `getPair`, so
graduation is **not** stranded.

**One thing is wrong and it is worth fixing before the first launch:**
`reserveRecipient` = `0x14898258122C0740106391E6e8E4F17F3b6d456E` — **the deployer EOA, not a Safe.**
`reserveBps` is 369, so **3.69% of every launch's 1,000,000,000 supply transfers to that single key
at graduation**, while every other role on the same contract went to a 2-of-2 Safe.

- Fix: `setLaunchConfig(...)` with the same values and a Safe as `reserveRecipient`. It is
  **owner-only**, and the owner is `l2-multisig-safe`.
- **`launchCount()` is 0**, so this currently costs nothing. After the first launch it does.
- Convenient side effect: that transaction is exactly the **"prove the Safe can sign" smoke test**
  the M.2 gate has been waiting on — all eight role-Safe instances still read `nonce() == 0`.

Also noted, same shape as mainnet: the Robinhood factory's `feeToSetter` is still the deployer EOA
(`feeTo` is correctly `l2-fee-remittance-safe`), so the fee-rotation ordering in
`docs/GOLIVE_HANDOFF.md` applies on this chain too — **`executeFeeToChange()` before
`acceptFeeToSetter()`, and the first is the deployer's call, not the Safe's.**

✅ **CLOSED 2026-08-27 on trunk — kept as history, and read the correction at the end of this
block before acting on it.** Both defects below WERE true of trunk when this was written; neither
is true of trunk now. The text is preserved because a later reader will meet the same shapes.

🛑 **NEW 2026-08-26 — two PRE-DEPLOY defects in `StreamingRevenueDistributor`, found by an
adversarial review and confirmed by independent adjudicators.** The contract is deployed nowhere
(no `addresses.json` entry, no `lib/constants.ts` constant), so this is **not live money** — but
both were true of trunk when written and both must be closed before it ships:

1. **A stranger can drive a victim's grace anchor BACKWARDS.** `_observeLockEnd` assigns
   `lastObservedLockEnd` with no `>` guard and is reachable from the permissionless `sync`.
   `StakingRewardLib.afterTokenTransfer` writes `userTokenId[to] = id` unconditionally, and its
   `AlreadyHasPosition` guard only fires when `userTokenId[to] != 0` — exactly 0 for someone who
   just withdrew. So transferring an EXPIRED dust veNFT to a victim (an ERC-721 transfer needs no
   consent) and calling `sync(victim)` slams their claim grace shut and flips them to forfeitable.
   On trunk that is a complete stranger-executed confiscation, because trunk's `sync` forfeits
   directly.
2. **A permissionless `sync` moves value BETWEEN accounts.** An unreadable escrow/restaking read
   collapses to zero, `_updateReward` writes that zero into `effectiveBalanceOf`, and the stream
   re-prices onto whoever stayed mirrored. Measured **22× amplification** via `syncMany` over 50
   victims; the victim has no defence, and it ignores the staking kill switch.

Full account, plus the three regressions that refuted the attempted fix:
[`V2_FORFEIT_ATTEMPT4_REFUTED_2026_08_26.md`](V2_FORFEIT_ATTEMPT4_REFUTED_2026_08_26.md).
⛔ Branch `fix/v2-owner-timelocked-forfeit-v4` is **attempt 4 and is REFUTED — do not merge it.**

**CORRECTION — what actually landed, verified against `origin/mvp-launch` on 2026-09-10.**

- Defect 1 is **gone by deletion, not by a guard**. `afa10262` (merged in `18ac84ec`) deleted the
  forfeit, the 7-day claim deadline, `_observeLockEnd` and `lastObservedLockEnd` outright. Neither
  the function nor the state variable exists in the contract any more (the sole remaining grep hit
  is a historical comment in `getReward` explaining the removal). There is no anchor left to drive
  backwards and no gate left to slam shut. Attempt 5, not attempt 4, is what shipped.
- Defect 2 is **fixed**. `_updateReward` now keeps the last-written mirror on an unreadable read
  and emits `MirrorReadUnavailable`; it no longer writes a stranger-chosen zero. Pinned by
  `test_StrangerSyncDuringAnOutageCannotDivertTheStream` and
  `test_RevertingStakingReadDoesNotBrickAndDoesNotZero`.
- A **third** critical, found during the same review and NOT listed above, also landed:
  `eb541c6a` made the two power legs additive. It shipped with no test — restoring the exact
  pre-fix `_tryEffectivePower` left all 35 tests in the suite green, so a re-break would have been
  silent. Four regression tests now pin it (`test_LiveStakeAndRestakeAreSummedNotShortCircuited`
  and the three beside it); under the pre-fix function they fail. The money form measures it: a
  one-token veNFT gift to a 4,000-weight restaker, followed by one permissionless `sync`, paid the
  1,000-weight attacker **9.9900 ETH of a 10 ETH schedule** against a fair share of ~2 ETH, and
  the victim **0.00999 ETH** against a fair share of ~8 ETH.

⚠️ **Still OPEN, and it is an OWNER decision, not an engineering one.** Once `restakingContract` is
wired, a broken restaking read freezes the mirror of **every** account whose escrow power reads
zero — a set dominated by exited and expired PLAIN stakers who never touched restaking.
`_mirrorPower`'s re-ask does not rescue them; it is gated on `restakingContract == address(0)`. A
frozen mirror keeps its share of the stream, so the cost falls on the other stakers (measured at
~17.6% of entitlement per frozen peer of equal weight). The options are to extend the re-ask to the
wired case or to accept and document the bounded peer cost; both are defensible, and
`V2_FORFEIT_ATTEMPT5_REVIEW_2026_08_27.md` §5.2 is explicit that picking one silently is not. This
is the last thing between the contract and a deploy.

**Five standing rules.**

0. 🏛️ **ETHOS — stand on battle-tested, billion-dollar, never-hacked protocol code.**
   *Operator instruction, 2026-08-26.* Where a mechanism has already been solved by a protocol that
   has held nine or ten figures for years without being drained — OpenZeppelin, Uniswap, Curve,
   Synthetix, Aave, Safe, Solady — **use theirs, unmodified, and inherit their audit history.**
   Novel Solidity is a liability we underwrite ourselves; forked Solidity is a liability someone
   else has already paid millions to have attacked.

   How to apply it, so it is a rule and not a slogan:
   - **New code:** before writing a contract, name the upstream that already does this and say why
     it cannot be used as-is. "Ours is nicer" is not a reason. Gas is rarely a reason.
   - **Forks:** track the upstream version and keep the diff SMALL and WRITTEN DOWN. A fork that has
     drifted far enough that upstream's audits no longer describe it is bespoke code wearing a
     trusted name — the most dangerous category, because it reads as safe.
   - **Existing code:** the audit in
     [`CONTRACT_PROVENANCE_AUDIT_2026_08_26.md`](CONTRACT_PROVENANCE_AUDIT_2026_08_26.md) grades
     every contract against this rule. Work the un-anchored ones down in risk order, live first.
   - **The honest tension:** ~47,000 lines of Solidity across 72 contracts already exist and ~30 are
     live. This rule cannot be applied retroactively by rewriting everything. It governs (a) every
     new contract from today, and (b) the prioritised remediation list in that audit.

**Four standing rules.**
1. Claude never types a secret into a field. Where a step involves a key, you set it. Never paste a
   secret into a chat, including to me.
2. Claude never changes security settings on live infrastructure and never signs anything that
   moves value.
3. ⏸️ **The Safe / custody situation is deferred by your instruction.** It is not on this list, it
   is not a blocker, and no session should reopen it. Facts preserved in
   [`WHAT_I_NEED_FROM_YOU.md`](WHAT_I_NEED_FROM_YOU.md) §0.3.
   *Update 2026-08-22:* the **Squads 2-of-2 is no longer an unknown** — it executed both program
   closes on 2026-08-13, so both member keys are real and usable. That removes the standing risk
   that 8.4 SOL and two programs were locked behind a threshold nobody could reach.
4. 🎣 **Never copy a Solana address out of wallet history or an explorer activity feed.** See the
   poisoning warning immediately below. Take addresses from `frontend/scripts/addresses.json`.

---

# 🎣 READ THIS BEFORE YOU PASTE ANY SOLANA ADDRESS

You are being **address-poisoned**, currently and specifically.

```
Dcj1fGKYXCCyNsovXYtbyoKfDkUb8Hzty3gkoYVYADZ7   <- theirs
Dcjink4RGNUBpRVV4AX8mzxNLpUF2ik5h8Em6usv7kZ7   <- the real deploy authority
```

`Dcj1` versus `Dcji` — a digit one where the letter i belongs. Both are legal base58 and they are
indistinguishable at a glance in a wallet's transaction list. That address sent 1000-lamport dust to
an operator wallet **59 seconds after** a 3.4566 SOL deposit landed there, and again on a separate
day. A second sprayer, `5GHWLcQBAc9vMeZprtVFtqrzstX8SG3oTscNrfsbAdfV`, blasts 1-lamport dust at many
wallets at once.

The dust exists for one reason: to sit in your history looking like an address you already use, so
that a later copy-paste goes to them. It costs them nothing and it only has to work once.

**The rule:** addresses come from `addresses.json`, and `node frontend/scripts/verify-addresses.mjs
--onchain` decodes them. Never from history, never from a screenshot, never from a chat message —
including mine. Compare character-for-character against the registry before any transfer.

---

# TIER 0 — free, minutes each, unlocks the most

## 0.1 ✅ Run the login change-set — **DONE 2026-08-25. Nothing to run here.**

> 🛑 **This was the ⭐ top item on the operator's list and it closed on 2026-08-25.** It is kept
> because Steps 1–3 below are the exact SQL, and the *same* session procedure is what migrations
> 024/025/026 still need — but do not re-run it as written.
>
> **Verified against the running system:** `GET /api/auth/siwe?action=nonce` returns **200** with a
> real nonce and expiry, and `siwe_nonces` answers anon with `42501 permission denied` — the table
> exists and is correctly service-role-only. Migration 014 landed. The same reading is recorded
> ~360 lines below under *"Confirmed CLOSED today"*, and again ~150 lines below.
>
> ⚠️ **Do NOT re-run Step 1's eight DROPs and then re-run migration 008.** 008's
> `ALTER DEFAULT PRIVILEGES` silently re-grants anon INSERT/UPDATE/DELETE — it is how this hole
> re-opens. And never `supabase db push`: filename order runs 014 before 015 and publishes every
> user's rows.
>
> **What IS still owed on this surface:** migrations **024, 025 and 026** (026 needs PR #466
> merged first), applied by hand in that order, in one session, after a frontend deploy. See the
> RLS section below. (2026-10-02: 026 does not depend on 024 or 025 and may go alone; its steps
> are the 2026-10-02 section at the top.)

The original text, for the record: login had never worked in production because `siwe_nonces` did
not exist, so every sign-in 500'd — and until it worked, profiles, DMs, watchlists, votes, push
notifications, alerts, referral claims and real analytics were all dark.

**The procedure — Supabase dashboard → SQL Editor, one session, in this order.**

**Step 1 — the eight DROPs** (this is the security fix; it is a no-op on empty tables):

```sql
BEGIN;
DROP POLICY IF EXISTS "Anyone can delete favorites"   ON public.user_favorites;
DROP POLICY IF EXISTS "Anyone can insert favorites"   ON public.user_favorites;
DROP POLICY IF EXISTS "Anyone can upsert own profile" ON public.user_profiles;
DROP POLICY IF EXISTS "Anyone can update own profile" ON public.user_profiles;
DROP POLICY IF EXISTS "Anyone can delete watchlist"   ON public.user_watchlist;
DROP POLICY IF EXISTS "Anyone can insert watchlist"   ON public.user_watchlist;
DROP POLICY IF EXISTS "Anyone can insert votes"       ON public.votes;
DROP POLICY IF EXISTS "Anyone can update own vote"    ON public.votes;
COMMIT;
```

⛔ Run **Section 1 only** of `015_drop_permissive_policy_overrides.sql`. Section 2 is commented out
deliberately — enabling it blanks the public vote tally until an aggregate view exists.

**Step 2 — verify, both queries.** The first must return **zero rows**:

```sql
select tablename, cmd, policyname from pg_policies
 where schemaname='public' and permissive='PERMISSIVE' and cmd <> 'SELECT'
   and coalesce(qual, with_check)='true'
   and tablename in ('user_favorites','user_profiles','user_watchlist','votes');
```

The second must show the **owner** policies survived — including **both** `votes` twins
(`"Owner can insert votes"` *and* `"Owner can update own vote"`). The votes write is an upsert; with
only one twin, voting writes fail after the drops:

```sql
select tablename, cmd, policyname from pg_policies
 where schemaname='public'
   and tablename in ('user_favorites','user_profiles','user_watchlist','votes')
 order by tablename, cmd;
```

**Step 3 — run `014_siwe_nonces.sql` whole, same session.** It ends with
`NOTIFY pgrst, 'reload schema';` — **do not stop before that line**, or the table exists while the
API keeps insisting it does not.

⛔ **Never run migration 008 after 014.** Its blanket GRANT undoes 014. If you have ever run it,
tell me — repairable, but it has to be known.

**Step 4 — prove the lock bit.** With the **anon** key (not the service key), try an insert into
`user_favorites`. You want it **rejected** with `42501`. A `23502` not-null error instead means the
policy did *not* bite and the write got through — stop and tell me.

**Tell me:** the row count from re-running the full enumeration. **It should be 13** (down from 21).

*Already verified for you:* I ran the enumeration against your live database. All 21 permissive
policies are accounted for — 8 targets, 4 deferred read-side, 9 intentional public/service-role.

---

## 0.2 Redeploy Vercel

**Time:** ~5 minutes including build.

`VITE_*` variables are baked in at **build** time, so setting one without redeploying changes
nothing. Several shipped fixes are waiting on this:
- the CSP fix that currently **browser-blocks Pro Pass collection creation**
- the write-proxy repoint (so writes survive step 0.1)
- the analytics endpoint

**While you are in Settings → Environment Variables, set:**

| Variable | Value | Why |
|---|---|---|
| `VITE_ANALYTICS_ENDPOINT` | `/api/analytics` | Events currently print to the visitor's console and vanish |
| `VAPID_PUBLIC_KEY` / `VAPID_PRIVATE_KEY` | `npx web-push generate-vapid-keys` | Push; nothing can subscribe until 0.1 is done |
| `VITE_VAPID_PUBLIC_KEY` | same public value | The browser needs the public half |
| `VAPID_SUBJECT` | `mailto:` your address | Currently points at a dead domain |

**And confirm two that already exist** (check, do not change): `SUPABASE_SERVICE_KEY` must be
present and the SIWE JWT must carry a `jti` claim — the write proxy fails closed without them, so
every write would 503 the moment login starts working.

Then run `013_analytics_events.sql` and redeploy once more so both halves land.

---

## 0.3 Back up the deployer keystore + password — offline, two locations

**Time:** ~10 minutes. **This is not a custody decision; it is a backup.**

`OwnableNoRenounce` disables renounce and rejects transferring to the zero address. Lose that one
file and **18 mainnet contracts become permanently unownable.** Cheapest item on this page against
the worst tail on it.

**Same trip, same drawer:** `mainnet-deploy-authority.json`. It has **no seed phrase** — generated
`--no-bip39-passphrase --silent`, so the keyfile *is* the backup, and it is the key any Solana
restart deploys from. Verified 2026-08-22: the keys directory is gitignored, no keypair JSON has
ever been committed, and `README-IDENTITIES.md` beside it holds only public pubkeys — no mnemonic,
no secret-key blob. That hygiene is good; it is also why losing the file is unrecoverable.

## 0.4 Account for the 8.47 SOL released by the program closes

**Time:** ~2 minutes, and it is the only unreconciled money on this page.

Closing both Solana programs on 2026-08-13 released **8.467160160 SOL** of ProgramData rent
(4.886289 from cp-swap, 3.580871 from tegridy-launch). The registry records it as *"not recovered to
any address this registry knows"* — the close instruction names a recipient, and whichever address
you gave it is not in `addresses.json`.

This is bookkeeping, not a search: you know where you sent it. Tell me the recipient and I will
either register it with a role and custody, or record deliberately that it left to a personal wallet
that does not belong in a public registry — **do not put a personal trading wallet in
`addresses.json`.** Either answer closes it; silence leaves the largest single number in the Solana
column pointing nowhere.

While you are looking: the old `swap-fee-account` `DVGiHe98CzEf7VuCS6YpVDFnp38ubJmKNLt6aMJwAyER`
holds **17,894,587 lamports (0.0179 SOL)**, read 2026-10-13 at slot 456,674,306, and **its key
exists**: it signed and paid the fee for transactions on 2026-08-29 and 2026-09-21. This
paragraph used to say it held 0.006477 SOL and that its key was not on this machine (a scan of
`.solana-operator`, `tegridy-ops\solana` and `.config\solana` found no match); the balance
moved on 2026-08-29 and 2026-09-21, and those signatures show the key is held somewhere. Say where, so the
registry can name its custody.

## 0.5 🔴 THE TWAP FLOOR CHANGE **EXPIRED** — it is cancel → re-propose → 24h → execute

**Re-read from chain 2026-09-09. This is no longer a 30-second job, and the command that used to
sit here reverts.**

**Measured, with the selectors derived (`cast sig`) rather than recalled:**

| call | from | result |
|---|---|---|
| `pendingMinReserveFloor1(pair)` | — | `1000000000000000000` — the slot is still occupied |
| `minReserveFloor1(pair)` | — | `0` — it was **never executed** |
| `executeAdminMinReserveFloor1(pair)` `0x1b35a8e2` | owner | **reverts `ProposalExpired(bytes32)`** (`0x58f98006`) |
| `proposeAdminMinReserveFloor1(pair,1e18)` `0xbc96263e` | owner | **reverts `ExistingProposalPending(bytes32)`** (`0xe5dba116`) |
| same propose | `0x…dEaD` | reverts `OwnableUnauthorizedAccount` — negative control, the owner gate is real |

Pair `0x55875887B43C2E23aE424AF0FC8606Fdb058a481`, TWAP `0xdFdd6D72539A425dC917F49FB834901105cA98c9`,
owner `0x14898258…456E` (the deployer EOA).

**So the dead proposal BLOCKS its own replacement** — the same cancel-then-propose shape as the
factory's `CANCEL_EXISTING_FIRST`. The sequence is now:

1. `cancelAdminMinReserveFloor1(pair)` — `0x71d65e91`, owner only, frees the slot.
2. `proposeAdminMinReserveFloor1(pair, 1e18)` — `0xbc96263e`. **Starts a fresh 24h timelock.**
3. Wait 24h, then `executeAdminMinReserveFloor1(pair)` — `0x1b35a8e2`.

Steps 1–2 are ~30 seconds and cancellable, so **start them in the same sitting as anything else on
the deployer EOA** and the clock runs in parallel with everything else. Only step 3 has to wait.

The original proposal landed 2026-08-22 18:03:59 UTC in tx
[`0x29cd52c0…6771f`](https://etherscan.io/tx/0x29cd52c0ed433f32a9438ddaadad8afd764cf7979899d6b3be70980864d6771f),
block 25,812,358, opened 2026-08-23 18:03:59 UTC and expired **2026-08-30 18:03:59 UTC** — ten days
before this reading. Nothing broke; the cost was exactly the extra day this section now describes.

```
& "C:\Users\jimbo\.foundry\bin\cast.exe" send 0xdFdd6D72539A425dC917F49FB834901105cA98c9 "executeAdminMinReserveFloor1(address)" 0x55875887B43C2E23aE424AF0FC8606Fdb058a481 --account deployer --rpc-url https://ethereum-rpc.publicnode.com
```

Then the check that actually proves it — this must go from `10000000000000000000` to
`1000000000000000000`:

```
& "C:\Users\jimbo\.foundry\bin\cast.exe" call 0xdFdd6D72539A425dC917F49FB834901105cA98c9 "effectiveMinReserveFloor1(address)(uint256)" 0x55875887B43C2E23aE424AF0FC8606Fdb058a481 --rpc-url https://ethereum-rpc.publicnode.com
```

Changed your mind? `cancelAdminMinReserveFloor1(address)` on the same contract, same signer.

**⚠️ This does NOT turn the oracle on, and nobody should read it as having done so.** Two gates
remain after it lands, both verified on chain 2026-08-22:

- the native pair holds **0.0794 WETH** against the new **1.0** floor, so `consult()` still reverts
  — that is §Tier 3's 1.98 ETH deepen; and
- `observationCount(native pair)` is **0**. `consult()` needs **≥2**, at least 15 minutes apart
  (`MIN_PERIOD`), written by `update(pair)`. That is gas, not capital, but it needs a keeper running
  from then on. Fund the pool and skip the keeper and the oracle still refuses to answer.

What executing buys you is that the 24-hour wait is no longer sitting between you and a working
oracle on the day the pool gets funded. It adds no exposure in the meantime: a 1.0 floor against a
0.0794 pool fails closed exactly as a 10.0 floor does.

⛔ `cast` is **not on PATH** on this box. The leading `&` is PowerShell's call operator and is
required — without it the quoted path is treated as a string and nothing happens. Sign with
`--account deployer` (the encrypted keystore, prompts for its password), never `--interactive`,
which asks you to paste a raw private key.

---

# TIER 1 — one account or one paste, unlocks the largest built-but-dark surface

## 1.1 Host the indexer (~$5–20/month) — the biggest remaining unlock

**Runbook:** [`indexer/DEPLOY.md`](../indexer/DEPLOY.md). **Time:** ~30–45 minutes.

Six finished surfaces currently render "unavailable" for exactly one reason — the indexer runs
nowhere: **the pro terminal, copy-trading, competitions, charting, the portfolio history, and tax
reports.** None of them are broken. They are honest about being unhosted.

1. Railway account → provision Postgres → deploy `indexer/`.
2. Set `PONDER_RPC_URL_1` to an **authenticated** mainnet RPC (your Alchemy key). Public nodes
   rate-limit `eth_getLogs` hard enough that the historical backfill never finishes.
3. ⛔ **Put it behind a proxy with a rate limit. Never expose the raw port.** Ponder ships no auth
   and no rate limiting of its own. This is not optional hardening.
4. In Vercel set `VITE_INDEXER_URL` to the **public proxy origin, no path**, and redeploy.

**Tell me when the URL is live** and I will wire the first consumer pages.

## 1.2 Set `MEMETICS_BIRTH_SECRET`

A **server-side** Vercel variable — never `VITE_`, which would ship it to every browser. Then
redeploy.

It must be the **exact secret seacasa issued**: it is a shared HMAC key, and a self-generated value
fails on their side where you cannot see it. After setting it, launch or replay a birth and read
the answer — it is unambiguous:

| Response | Meaning |
|---|---|
| `200` + `status: enrolled` | The key matches. Done. |
| `422` + `retryable: false` | Wrong or rotated secret — the island rejected the signature. |
| `503 no_secret` | The variable never reached the deployment. Redeploy. |
| `502` | Their socket is down. Says nothing about your key. Retry later. |

## 1.3 ~~Mint DBC config v2~~ → **RETIRED. Zero Meteora.**

**Operator decision 2026-08-23: "no, I want 0 Meteora — we only want launchers that
graduate to US; any other ones should be retired."**

Everything this section used to say is void. Do **not** mint a DBC config v2, do not pick
curve numbers for it, and do not publish `VITE_SOLANA_DBC_CONFIG`. The six measured
constraints that lived here applied to a rail being removed; they are preserved in git
history if the decision is ever revisited.

The Solana rail going forward is **our own** — `tegridy-launch` graduating into our
cp-swap fork — and it is being **redeployed at fresh program ids**. That has its own
document:

▶ **[`SOLANA_RESTART_PLAN_2026_08_23.md`](SOLANA_RESTART_PLAN_2026_08_23.md)** — the
ordered ceremony, the curve recommendation with its arithmetic, and the Meteora delete list.

### ✅ The curve numbers are settled — a flat 100 bps, 50/50 split

You asked me to study the competition and recommend. The answer is **no decay at all**:

| Arrival | The rejected decay design | **Recommended flat** |
|---|---|---|
| 10 s | 19.03% | **1.00%** |
| 60 s | **14.82%** | **1.00%** |
| 5 min | 4.47% | **1.00%** |
| 1 hr | 1.00% | **1.00%** |

`trade_fee_bps = 100`, `creator_fee_share_bps = 5000`. **Creator nets 50 bps, protocol
nets 50 bps.** No code changes — both fields already exist and are snapshotted per launch.

**Added 2026-09-25 — `platform_reserve_bps = 369`**, the owner's "retain the 3.69% the
platform takes at launch". **Changed 2026-09-26 (owner decision, all chains): the reserve is
PAID at launch, not at graduation.** `create_launch` sends 3.69% of each launch's supply to
the treasury (`fee_recipient`'s token account, the Squads vault) in the same instruction,
the creator paying that account's rent; it is never sold on the curve and never put in the
pool, and a launch that never graduates has still paid it. There is no `release-reserve`
step any more. Unlike the two fields above this one IS a program change (a new
`GlobalConfig` field, and `create_launch` taking three more accounts), so it must land
before the first `initialize_global`. That rebuild and its rehearsal are DONE: deploy
`tegridy_launch.mainnet.so` sha256 `a3c41afa…` (470,728 B), rehearsed on those exact bytes
(108 of 108 locally, and on devnet); the earlier escrow build `9b78be02…` is superseded and
must never be deployed. Do not rebuild: see the banner at the top of MAINNET_RUNBOOK and
the go-live checklist it points to. Two
things go with it: pass `initial_virtual_token` scaled by (1 − 3.69%) at init so the
graduation target does not move (`check-config` prints the number; unscaled, every pool
lists ~4.9% above the curve; the program does not reject that, since it is inside its ±5%
band, but `init-global` refuses it unless `--accept-listing-gap` is passed), and the launch
page's terms must disclose the reserve. Details: MAINNET_RUNBOOK §5b.

**Two source facts killed the decay design before any market argument.** `curve.rs:37` sets
`MAX_FEE_BPS = 1_000`, so a 2000 bps opening fee would require **raising a deliberate safety
ceiling in a program holding other people's SOL**. And there is **no time input on the fee
path at all** — zero matches for `Clock::get` / `unix_timestamp` across the program — so any
decay is net-new hot-path money code *plus* an account-layout change, on the exact rail
where a layout change just caused a full client/program desync.

The market agrees: **pump.fun charges a flat 1.25%** with no decay (tiering applies only
after graduation), **LetsBonk a flat 1%**, **flaunch** uses a per-wallet cap instead, and
**Meteora's own newer tool prices by trade size, not time**. **Clanker v4 is the only major
venue still shipping decay, capped at 120 seconds — the rejected proposal used 600.**

At 100 bps our buyer pays **less than pump.fun's 1.25%**, while our creator takes 50 bps
against their 30. ⚠️ Do **not** hand-pick the graduation target: it is pinned by the virtual
reserves through the ±5% continuity band, and `continuity_target()` at `curve.rs:414`
already solves for it.

---

# TIER 2 — switches, all deliberately off

## 2.1 Apply six migrations, in this order

`016_alert_rules` · `017_api_keys` · `018_airdrop_manifests` · `019_referral_codes` ·
`020_telegram_links` · `021_commerce`

All written, none applied. Two things to know:
- Each surface answers **`503 schema-missing` with the migration path attached** until you run its
  file — never a confident empty result. A surface that looks broken is telling you which migration
  is missing.
- `019`, `020` and `021` end with `NOTIFY pgrst, 'reload schema'`. Do not stop before that line.

## 2.2 Deploy the contracts (all written, all deployed nowhere)

Thirteen constants in `frontend/src/lib/constants.ts` are the zero address, and every surface gates
on `isDeployed()`. **Filling in an address is the entire activation step** — no code change.

`AIRDROP_FACTORY` · `VESTING_FACTORY` · `TEGRIDY_LOCK_VAULT` · `LAUNCH_LOCK_VIEW` ·
`POSITION_MARKET` · `LaunchRugEscrow` · `DecayingFeeHook` · the ERC-4626 harvest vault ·
`TEGRIDY_LENDING` (⛔ oracle-gated — see below) · `TEGRIDY_RESTAKING` (⛔ needs external re-audit) ·
`TEGRIDY_PRO_PASS` · and the governance set (`GAUGE_CONTROLLER`, `VOTE_INCENTIVES`,
`COMMUNITY_GRANTS`, `MEME_BOUNTY_BOARD` — these are **already deployed on mainnet**, zeroed here on
purpose because they spend).

**Orderings that cost you something if reversed:**
- ⛔ **`setFeeSink(...)` BEFORE `setFee(...)`** on the escrow and factories. A fee with a zero sink
  is snapshotted as zero, so the reverse order silently ships free escrows until the next one opens.
- ⛔ **The rug escrow ships with openings disabled.** `setOpeningsEnabled(true)` is a separate
  deliberate act.
- ⛔ **The decaying-fee hook's owner is set in the constructor**, because the deploy script mines a
  CREATE2 address over the constructor args. Decide the owner *before* deploying — rotating
  afterwards changes the address and invalidates the mine.
- ⛔ **The decaying-fee hook's pool must be opened by the owner Safe ITSELF**, and steps 1-3 must
  go as ONE MultiSend batch: `configurePool` → `poolManager.initialize` → mint the launch
  position. `DecayingFeeHook._afterInitialize` (`contracts/src/v4/DecayingFeeHook.sol`) compares
  v4's `sender` against `owner()`, and v4 sets `sender` to whoever **called** `initialize`
  (`Hooks.sol:190` encodes `msg.sender`). So `PositionManager.multicall([initializePool, mint])`
  arrives as the *router* and is rejected — and v4-periphery's `PoolInitializer_v4` wraps that
  call in `try/catch`, returning `type(int24).max` on any revert, so **the failure is silent**:
  nothing surfaces, the pool simply is not open, and the `mint` leg then fails against a pool that
  does not exist. Batching also closes a real front-run: `configurePool` publishes the exact
  `PoolKey` in its calldata, so a separate later `initialize` lets whoever gets there first choose
  the opening price and start the decay clock. There is no operator lever to relax the check and
  there is not meant to be — that check is what stops the front-run entirely. It fails CLOSED (no
  pool, no clock, no funds moved), which is the opposite of the pre-fix behaviour. *(Graduation is
  unaffected: `TegridyLiquidityMigrator` carries `TegridyV4Hook`, whose `allowedInitializers`
  grant already covers the migrator.)*
- ⛔ **`TegridyLending` must not deploy before the TWAP is warm.** Origination calls
  `_assertSpotWithinTWAP` against an oracle with zero observations; it would revert on every
  valuation. That needs the pool deepen first.

## 2.3 Two tiny changes with outsized effect

**(a) Add `getcontractcreation` to the Etherscan proxy's `ALLOWED_ACTIONS`**
(`frontend/api/etherscan.js`). Right now a token's deployer cannot be resolved, so **most terminal
rows show UNRATED** — that is the honest state, and this one line is what turns the terminal from
sparse into the product. The deployer-reputation score is the whole differentiator.

**(b) Add an output amount to the indexer's `swap` table** (`indexer/ponder.schema.ts`). The row
records `amountIn` but no output and no price, so **no realised return is computable anywhere** —
not for copy-trading leaders, not for competitions, not for tax cost-basis. It is not caution; the
number does not exist. One column makes all three real.

## 2.4 Fee dials — a flag and a price are two decisions

Nothing charges anything today. Each needs both halves:
- **Swap/trigger/terminal:** `VITE_SWAP_FEE_BPS` + `VITE_SWAP_FEE_RECIPIENT`. The recipient must be
  the treasury Safe of the chain the fee is collected on (Ethereum: `0x7D2620243EdAd69Ec81A53c4A063B07995A4Bd7d`);
  the code refuses any other address there, so a wrong one leaves the fee off rather than misdirected.
- ~~**Heat-tier launch pricing:** `VITE_LAUNCH_TIER_PRICING=on` + a **full five-tier** bps table (all
  five tier words, or it refuses to apply — a partial table would silently price someone at a
  default they never chose)~~ **Struck 2026-09-30:** the island rules "Same price for everyone."
  (2026-09-28). The heat-tier dial and both its env vars are deleted; there is nothing to set.
- **Creator revenue share:** `VITE_CREATOR_FEE_SHARE=on` + `VITE_CREATOR_FEE_SHARE_BPS`

The venue's take is **structurally capped** at today's rate: no configuration can raise it, because
the creator revenue share can only move part of the venue's line to the creator.

## 2.5 Services built and hosted nowhere

Besides the indexer: the **Solana indexing leg** (same host, runs beside Ponder) and the
**Telegram bot** (`bot/DEPLOY.md` — zero npm dependencies on purpose, non-custodial by
construction: its credential can bind a chat and can *never* attach a wallet).

---

# TIER 3 — external, long lead times, start early

| # | Action | Note |
|---|---|---|
| 3.1 | ~~Send the Whetstone petition~~ Closed by retirement, 2026-10-28 | The EVM V4 graduation stack (`TegridyLiquidityMigrator`, `TegridyFeeLocker`, `TegridyBoostedLPStaker`, `TegridyV4SwapRouter`) was deleted from `contracts/`, so there is no migrator to whitelist and nothing to send. The petition, its 4663 rider and the decision record are in `docs/archive/`. The BUSL grant question concerned the migrator code and went with it. |
| 3.2 | **Send the Solana audit RFQ** | Written, never sent. Audit *calendars* are the schedule constraint, not engineering — send before you think you need it. |
| 3.3 | **Send the seacasa wave-three packet** | Written, never handed over. Add the fifth question: **when does the island publish its attestation signing key, and at what route?** Without it the Heat gate stays advisory — anyone reading the Airlock ABI can launch around it. |
| 3.4 | Book the EVM firm audit | Sequenced after any admin-model change so the report is not invalidated. |
| 3.5 | SEAL 911 / Safe Harbor · Immunefi (fix the 404'd link in `AUDITS.md:178` first) · DefiLlama (after the pool deepen) · legal entity + tax scoping | None started; none pending on anyone else. |

---

# Carried over 2026-09-05 — verified against the live systems, not assumed

Four items that belong to nobody's tier yet. Each was checked against the running system today,
so the status lines below are readings, not recollections.

## ✅ Confirmed CLOSED today (do not re-do these)

- **SIWE login WORKS.** `GET /api/auth/siwe?action=nonce` returns **200** with a real nonce and
  expiry; `siwe_nonces` answers anon with `42501 permission denied`, i.e. the table exists and is
  correctly service-role-only. Migration 014 landed. **Authentication is working in production for
  the first time since launch** — the social tier is no longer dark.
- **The RLS write-side hole is shut.** A `pg_policies` census returns **4** permissive-`true` rows
  on the four user tables and **every one is `SELECT`**. All eight write-side `Anyone can …`
  policies are gone, so ownership is enforced on every write path.
- **`main` → Vercel Production is closed** (changed 2026-08-22, re-verified today). The settings
  page reads *"Every commit pushed to the `mvp-launch` branch will create a Production
  Deployment."* A `git push origin main` can no longer overwrite production.

## 1. The last RLS decision — 4 read-side policies, yours to call

These four survive by design (Section 2 of `015_drop_permissive_policy_overrides.sql`, left
commented on purpose). Each makes one user's rows readable by anyone:

| policy | verdict |
|---|---|
| `Anyone can read watchlist` | **Drop it.** A watchlist leaks trading intent — the most sensitive of the four. |
| `Anyone can read favorites` | A behavioural profile. Defensible to keep, worth a thought. |
| `Anyone can read profiles` | Public profiles are a normal product choice. Probably keep. |
| `Anyone can read votes` | Vote *counts* are surely meant to be public — but this exposes **who voted for what, per wallet**. Dropping it blanks the public tally until an aggregate view exists, so do not drop it casually. |

The owner-scoped SELECT twin already exists for each, so dropping one is sufficient — no other
change needed:
```sql
DROP POLICY IF EXISTS "Anyone can read watchlist" ON public.user_watchlist;
```

## 2. 🔴 The Squads guard is a snapshot, not an invariant — and is currently unwired

`frontend/src/lib/launcher/solana/squads.ts` verifies a multisig's `threshold >= 2` (offset 72,
discriminator-guarded — the guard is what makes the hand-rolled offset safe). It **never reads
`config_authority` at offset 40**, which its own layout comment at `:76` names.

⇒ A multisig with a **non-null `config_authority`** can have its threshold lowered to 1 by that
single key **after** the check passes. The check is a correct point-in-time read of a **mutable**
value. The production vault happens to have `config_authority = None`, so the live account is safe
**because of its own configuration, not because the guard verifies it** — point any Squads-gated
constant at a *controlled* multisig and the guarantee evaporates silently.

**Fix (one line, same guarded read):** also assert `config_authority == Pubkey::default()` (32 zero
bytes at offset 40) before returning true.

⚠️ **Second residual:** since the Meteora deletion (`ba871e0e`) this guard has **no caller in
shipped code** — `squads.ts` survived, its callers (`dbcClient.ts`, `feeCustody.ts`,
`submitLaunch.ts`) went with the rail. Re-wiring it for the own-venue work is a live task, not
inherited safety.

## 3. The predeploy gate no longer covers trunk

Now that `mvp-launch` is the Production Branch, **a push to trunk auto-deploys with no local
step**, so `scripts/predeploy-check.mjs` never runs on that path — it only ever gated CLI deploys,
and says so in its own output. That is the correct branch to have wired; the point is that the
guard is no longer in front of the common path. If trunk pushes should be gated, it has to move
into CI.

## 4. 140 git worktrees

`git worktree list` reports **140** entries and `git worktree prune` finds nothing to remove —
they are all real directories on disk, accumulated from months of agent runs. This is already slow
enough to matter: it made a workflow's isolation check refuse outright rather than resolve. Worth a
sweep of the ones whose branches are merged.

---

# Decisions I need one sentence on

1. ~~⭐ **Does the Solana own venue restart at all?**~~ **ANSWERED — restart. Superseded
   2026-08-23 by [`SOLANA_RESTART_PLAN_2026_08_23.md`](SOLANA_RESTART_PLAN_2026_08_23.md)** and
   carried as row 3 of the operator critical path above.

   *Left in place because the reasoning below is still the accurate account of why the ids are
   spent and what a restart costs — but the three options it closes with are stale. Meteora is
   retired (§1.3, "Zero Meteora"), so "stay on Meteora DBC" is no longer on the table, and the
   answer is not open.*

   Both programs were closed on 2026-08-13 and **their program ids are spent** — Solana will not
   redeploy a closed id, so `CpFnacr…zED` and `3ZvZXEBr…PM9y` are gone permanently, along with every
   PDA derived from them. The `global` config PDA still sits on chain holding 0.005923 SOL, orphaned
   and unreachable: its owning program no longer exists.

   Graduation never worked while they were live — `AmmNotConfigured` (6015) was never cleared,
   because `admin::ID` had been set to the Squads *multisig account*, which can neither sign nor
   pay. That was diagnosed and fixed in source (trunk now points it at a system-owned, fundable
   address) but the fix was never deployed, and now cannot be: [#282](https://github.com/fomotsar-commits/tegridy-farms/pull/282)
   is closed for exactly that reason.

   **A restart costs roughly what the first one did:** two fresh program keypairs, new `declare_id!`
   values, **8.46 SOL settled / 13.4 SOL peak float** of rent (at the August rent rate; at mainnet's rate read 2026-10-14, (bytes + 128) x 5,080 lamports, the same builds are about **6.20 SOL settled / 9.77 SOL peak**), and a re-derivation of every PDA the
   fork owns. At SOL $96.94 that is ~$820 settled, ~$1,299 peak — but quote the SOL, not the
   dollars: rent is denominated in lamports and does not move with the price, so only the dollar
   figure ages. Full derivation, re-priced 2026-08-22, in
   [`CAPITAL_REQUIREMENTS_2026_08_15.md`](CAPITAL_REQUIREMENTS_2026_08_15.md).

   Note the shape of it: **8.46 SOL is within 0.01 of the 8.467 SOL that closing the two programs
   released.** It is the same rent coming back out. So this is only a funding ask if that SOL has
   been spent — which is exactly what §0.4 is asking you to confirm.

   The deploy authority is currently empty, so it needs funding either way. Before spending any of
   it, run
   `node scripts/verify-program-constants.mjs --so <artifact> --program cp-swap` against the built
   binary — that check exists because getting `admin::ID` wrong once already cost the whole
   deployment.

   ~~Three honest options: restart · stay on Meteora DBC · park Solana.~~ **Closed 2026-08-23:
   restart, and Meteora is retired outright** — see the restart plan and §1.3. The option list above
   is kept struck through rather than deleted so a reader who remembers being asked can see it was
   answered, not dropped.

2. **The PWA app name.** The manifest description is corrected but the *name* is untouched — the
   app is "Tegridy Farms" at memetic.fun with a Tradermigos marketplace inside it, and installing
   from the marketplace produces an app named after the venue. Renaming an installed app out from
   under someone is not a call to make by inference.
2. **The flagged wing** — perps, the synthetic dollar, the gambling items. Built nothing; each
   conflicts with a written house law and would need that law amended in a commit first.

*Already answered, recorded, and acted on:* graduation venue → **V4 hooked pool** · airdrop
manifests → **hosted** (they went to Supabase, not the indexer: a Ponder table is rebuilt from
chain on every re-index, which would have destroyed every manifest).

---

# ⏰ Clocks that run whether or not you act

| When | What | If missed |
|---|---|---|
| ~~2026-08-30 18:03 UTC~~ **PASSED** | ✅ **TWAP floor proposal EXPIRED** — confirmed on chain 2026-09-09: `executeAdminMinReserveFloor1` reverts `ProposalExpired`. §0.5 is now cancel → re-propose → 24h → execute | Nothing broke. The cost was the extra day, which has now been spent. The dead slot also blocks a re-propose (`ExistingProposalPending`), so the cancel is mandatory |
| **~2026-10-11** | Staking reserve runway ends | **Not an honesty problem — corrected 2026-08-23, see below.** Refill when convenient. |
| **~Aug 2027** | `memetics.finance` renewal (1-year, registered 2026-08-02) | A second production domain lapses while monitoring stays green |
| Standing | `TegridyStaking` has **22 bytes** of EIP-170 headroom; `VoteIncentives` has **99** | The next one-line edit to either makes its redeploy artifact undeployable. The extraction is unbuilt. Do not casually edit those two files. |

---

# What is running or waiting on me

Ordered. Counts re-verified 2026-08-22 against the tree, not carried forward from the sweep — the
long tail lives in [`EVERYTHING_LEFT_2026_08_15.md`](EVERYTHING_LEFT_2026_08_15.md) §"87 items",
which is still broadly right but predates three merges.

**1. 🟡 Get trunk green — two of five checks left.**

**Updated 2026-08-23.** Three of the five red checks are fixed, and one of those turned out never
to have run at all. What is left on trunk:

| Check | State | Where it stands |
|---|---|---|
| `advisories — frontend` / `— indexer` | ✅ **FIXED** (`5565506b`) | Was never an advisory problem. GitHub runs every `run:` block under `bash -e`, and `set -uo pipefail` does not clear errexit, so the unguarded `npm audit --json` ended the step the instant it found anything and **the gate never ran once** since it was armed on 08-18. Running the gate against the real reports: 0 blocking in both projects, every finding already baselined, zero stale suppressions. Nothing was allowlisted to force green. |
| `Static analysis` (Slither) | 🔴 **STILL RED — and it was masking** | See item 8. |
| `E2E Tests` | ✅ **GREEN** (`d2d43bdb`) | **524 passed, 32 skipped, 0 failed** on run 32609788572 — the first green on this job. All four projects, including both WebKit ones. See item **1b**: the service worker was answering every stubbed fetch before `page.route` could, and fixed chrome was parking the click target underneath itself. |
| `E2E Tests (Anvil fork)` | 🟡 **18 passed / 1 failed** (was 4 legs failing) | Fixed and merged (`c6e64cd3`, `deb43a29`). `stake`, `swap` and `claim-rewards` pass clean. The one failure is a REAL broken repay transaction that the old false-green assertion hid — see **①.2**. |
| `Lint, Type Check & Test` | ✅ green (and `Build`) | Went red for ~15 minutes today on my own `no-fallthrough` mistake (`a0c83c42`); see the note at the end of item 8. |

The failures are not the problem. A permanently-red trunk is: once red is the normal state, the
next real regression is indistinguishable from the noise. This repo has already shipped **three**
gates that could not fail — a `tsc --noEmit` over zero files, a chain read behind a flag nothing
passed, and a CI check satisfied by a two-second echo — so that is a demonstrated failure mode here,
not a worry.

## 1a. The Anvil money-path job — DIAGNOSED 2026-08-22. The old diagnosis was wrong.

**Everything this entry used to say has been disproven by measurement. Do not act on it.**
It said *"order-dependent, not unseeded — seeding landed and did not fix it; bisect the pair that
collides, do not add more seeding."* The truth is close to the opposite: **more seeding is exactly
what is needed**, and there is no collision.

**Anvil is healthy. This is NOT an operator item and the RPC needs nothing.** Positive proof, not
absence of errors:
- `[e2e] fork ready at block 25813292` prints only after the harness POSTs `eth_blockNumber` and
  rejects any head below 1,000,000 (`run-e2e-with-anvil.mjs:162-181`) — the guard exists precisely
  because "anvil listens before the fork handshake completes".
- **`swap.spec.ts:72 execute ETH → TOWELI swap and confirm receipt (Anvil only)` PASSES in 1.6s.**
  That is a full write path — `anvil_setBalance`, impersonate, `eth_sendTransaction`, receipt, and a
  matched `/tx/0x[0-9a-f]{64}` link. A dead or rate-limited fork cannot produce it.
- `ANVIL_FORK_URL` is `https://ethereum-rpc.publicnode.com`, hardcoded at `ci.yml:400`. **No secret
  is involved**, and `ANVIL_FORK_BLOCK` is unset, so there is no stale block pin. Both of the usual
  suspects are ruled out by construction.
  > **SUPERSEDED 2026-09-09 — the endpoint half of this paragraph is now false.** publicnode began
  > answering archive requests with HTTP 403 `-32602 "Archive requests require a personal token"`,
  > and an `anvil --fork-url` *is* an archive request, so the fork stopped resolving and the job
  > died before Playwright started — on trunk and on every PR. The line moved to
  > `${{ secrets.ANVIL_FORK_URL || 'https://eth.drpc.org' }}`, so there **is** now an optional
  > secret: set `ANVIL_FORK_URL` to a keyed archive RPC if drpc starts throttling under CI load,
  > and no code change is needed. `ANVIL_FORK_BLOCK` is still unset — that half stands.
  > Verify any replacement by **forking** it, not with a `latest` read: publicnode still answers
  > `latest` and still cannot fork.

**The ~21-second clustering is not a shared hang.** It is a literal `{ timeout: 20_000 }`
copy-pasted into the first blocking assertion of each spec (`claim-rewards:64`, `lending:75`,
`liquidity:79`, `stake:88`). 20s assertion + ~1-2s page load = the observed 20.3 / 21.5 / 22.4s.

**The `reducedMotion` hypothesis is also disproven** — it is correctly under `contextOptions` now,
and independently the fixture pre-seeds `sessionStorage.tf_loaded` to skip the splash
(`wallet.ts:167-171`). **16 of 20 tests finish in 0.9–2.7s.** A 15-19s prologue cannot fit inside a
962 ms test.

## ⚠️ CORRECTED AGAIN 2026-08-22 (late). "Seed the preconditions" was wrong for three of four.

The recipe that stood here — *"the fixture seeds two things and these four tests need more; each
spec's own error message says what to seed"* — was derived from the specs' assertion messages and is
**wrong for three of the four**. An agent then reproduced all four against a live Anvil mainnet fork,
leg by leg. They are **four different bugs**, and missing fork state is the answer to exactly one.

**Three of the four were FALSE GREENS or dead locators on trunk today:**

1. **`liquidity` never added liquidity, and the fork was never short of anything.** Its CTA regex is
   `/(supply|add liquidity|deposit|approve)/i`; this app labels the add submit **"Grow the Crop"**.
   Cold, the only match is *"Approve TOWELI"* — so the spec clicked the **approval**, and
   `expectTxReceipt` was satisfied by the approval's receipt. The remove side then correctly rendered
   nothing, because the account held no LP. **One cause explains all three CI durations**: cold it
   fails at ~6.5 s (CI's unexplained attempt 0), warm the CTA reads "Grow the Crop", the regex
   matches nothing, and the 20 s guard fires — CI's 22.4 s and 21.9 s retries.
2. **`stake` clicks once in a two-step cascade.** `StakingCard` renders ONE self-relabelling button;
   cold, that click is the **approve**, which shows no receipt by design. Its retry-#1 pass was
   attempt 0's allowance surviving on the fork — not a warm cache, as previously recorded here.
3. **`claim-rewards` waits on `/^claim\s+\d/i`, which matches no CTA `/farm` can draw in any state.**
   The only "Claim &lt;n&gt; TOWELI" is the restaking panel's, gated at `FarmPage.tsx:452` on
   `TEGRIDY_RESTAKING_ADDRESS = 0x0`; LP farming says "Claim Rewards" — no digit.
   **Pre-funding reward storage, which both earlier diagnoses recommended and which this document
   told you to do, would not have turned it green.**
4. **`lending` is the one with genuinely missing state** — `offerCount()` is 0 on mainnet, read with
   `cast`. Plus two blockers nobody saw: the spec never expands the offer card (it is a `div`, not a
   button), and it demands a `/tx/0x` receipt from `NFTLendingSection`, which renders **no explorer
   link anywhere** (`grep getTxUrl` → zero hits).

**A completed implementation exists and is NOT merged, deliberately.** Worktree
`.claude/worktrees/wf_2d4792a8-b87-6`. It adds `advancePastApproval` (walks a self-relabelling
approve→act CTA to its ACT state and **refuses to accept the approval as the action**),
`expectTxReceipt` returning its hash plus a `notHash` argument (these surfaces overwrite one receipt
line, so leg two was being satisfied by leg one's link), `seedNftLendingOffer`,
`useIsolatedForkAccount()`, and `advanceForkTime`.

🔴 **It was adversarially verified and came back REFUTED on one leg — do not merge it as-is.**
`lending.spec.ts:134` asserts `repay.toHaveCount(0)` on a button located by accessible name
`/^Repay Loan$/`. `NFTLendingSection.tsx:1138` renders
`{repaying ? 'Confirm in Wallet...' : repayConfirming ? 'Repaying...' : 'Repay Loan'}` — so the name
changes the instant the click sets `repaying`, and the count reaches 0 **whether or not the
repayment ever confirmed**. That is a fresh false green in the fix for a false green.
▶ **Watch contract state, not the button's label.** Then the track is genuinely done; the verifier
found everything else in it sound.

⚠️ Also flagged there: `liquidity.spec.ts:75`'s `panel.locator('button:not([aria-pressed])').last()`
resolves correctly **today but positionally** — appending any button to `LiquidityTab` silently
retargets the spec's submit. Give the cascade button a `data-testid`.

⛔ **DO NOT** fix any of these by loosening an assertion, widening a per-assertion timeout, or adding
a retry. Two of the four were *already* passing on something that was not the thing under test.

### ✅ Result after the merge — and what the two remaining failures actually mean

CI run 32663349825: **18 passed, 1 failed**, down from four failing legs.

| Leg | Now |
|---|---|
| `stake` | ✅ passes clean, 7.5 s, no retry |
| `swap` | ✅ passes clean |
| `claim-rewards` | ✅ passes |
| `liquidity` | 🟡 fails attempt 0 (33.5 s), **passes retry #1** (4.4 s) |
| `lending` | 🔴 fails all attempts |

**Neither remaining failure is a regression — both are the truth becoming visible.**

- **`lending`** fails on the assertion that replaced the false green:
  *"the repay was submitted but the loan never read back as repaid — the repayment did not confirm
  on chain."* The old `toHaveCount(0)` on `/^Repay Loan$/` would have **passed here**, because the
  button's accessible name changes to *"Confirm in Wallet…"* the instant it is clicked. So this leg
  was always broken and the test was reporting otherwise. ▶ Debug the repay transaction itself; the
  spec is now correct.
- **`liquidity`** fails attempt 0 on the `notHash` guard —
  *"the only receipt on the page is still the PREVIOUS step's (0x75475ba0…)"* — which is that guard
  working: without it the add's own receipt link would have satisfied the burn. It passes on a warm
  retry, so this is a **state/ordering issue between the two legs**, not a false green. ▶ Likely the
  allowance or the receipt line not clearing between legs; do **not** "fix" it by dropping `notHash`.

## 1b. The heat-door failures — ✅ DIAGNOSED AND FIXED (`d2d43bdb`)

**And they were never chromium.** Desktop chromium passes heat-gate **5/5 in isolation and 142/142
in a full serial run**. The failures were on the other three projects, from **two independent
causes, neither of them a race and neither order-dependent** — the third hypothesis from item 1 to
fall to measurement today.

**1. The network stubs were never applying.** `webServer` runs `vite preview`, which serves a
**production** build, and `registerAppServiceWorker` enables itself on `import.meta.env.PROD`
(`src/lib/pwa/serviceWorker.ts:125`). So `public/sw.js` takes control of the page mid-test, and once
it does **`page.route()` stops intercepting** — the worker answers the fetch before Playwright sees
it. `heat-gate.spec.ts`'s `/api/aggregator?resource=heat` stub was a no-op, and LaunchGate fell to
its **fail-closed STALE** state.

⚠️ **Correction, because the wrong version of this sent two investigations after a 404 that does not
exist:** an unrouted `/api` call does **not** 404. `vite preview` answers unknown paths with the SPA
fallback, so it returns **`200 text/html`** — `res.ok` passes, then `res.json()` throws on the HTML
and `heatClient.ts` raises `HeatUnavailableError('The instrument returned something unreadable.')`.
Same destination, different road.

> That means `element(s) not found` for `WARM` and `41.20°` was **the honesty gate working
> correctly** — the app refusing to render numbers it did not have, against a fixture that was never
> delivered. The suspicion recorded here yesterday ("the door self-gates when the payload fails its
> schema") was the right instinct pointed at the wrong layer: the payload never arrived at all.

Fixed with `serviceWorkers: 'block'` in `playwright.config.ts`. Not a loosening — it is what makes
the stub real, and the worker keeps its own unit coverage in `src/lib/pwa/serviceWorker.test.ts`.

**2. A layout race, measured.** `openLaunch` waits for the verdict word, but the COLD branch then
mounts `<HeatCard variant="embedded">`, which reads the island itself and **grows when it answers** —
so the audit toggle beneath it is still moving when the test clicks. Sampled at 250 ms on a 412×763
Pixel 5, the toggle travels **316 px** after the verdict renders. Both audit tests now wait on the
card's own content (`/Where the 62\.40° comes from/`) before touching the control. One of them was
only surviving by accident, because its `toHaveAttribute` happens to poll.
⚠️ The jank is real and still ships — a genuine CLS on the COLD door, worth its own item.

**3. The `locator.click` timeout is an app defect, and a WCAG 2.4.11 violation.** Two bars overlay
the scrollport and neither is in flow: `TopNav` is `fixed top-0 z-50` (56 px, every width) and
`BottomNav` is `fixed bottom-0 z-50 sm:hidden` (65 px). Nothing reserved room for them, so every
scroll-into-view the browser performs parks the element **underneath** one of them. Measured at
412 × 763: the audit toggle lands at y=36 under the header on top alignment and y=709 under the nav
on bottom alignment — reachable only by the one alignment nothing picks. Fixed with `scroll-padding`
on the scrollport, which costs no layout. `ConsentBanner` was a third fixed overlay the fixture's
skip list missed; it is seeded `denied`, never `granted`.

✅ **CONFIRMED on run 32609788572: 524 passed, 32 skipped, 0 failed** — the first green this job has
had, across all four projects including both WebKit ones.

▶ **One follow-up worth taking:** `WEBKIT_EXCLUDED_TEST_TITLES` in `playwright.config.ts` excludes
six titles from the WebKit projects for cross-origin `pageerror` noise. **Some of that noise was
very likely the service worker**, which is now blocked — the 32 skips are those exclusions. Re-derive
the list by removing entries one at a time and re-running; every title that now passes is coverage
the matrix gets back for free. `src/test/playwrightDeviceMatrix.test.ts` keeps the list honest, so it
will tell you if you get it wrong.

**2. ✅ The five non-Dependabot PRs are decided AND resolved — nothing is left open.** Every verdict re-derived against trunk rather
than taken from the PR's own claims.

- **`#306`** selector-guard ABI registration — **merged** (`dce626c3`). It un-skipped the contracts
  matrix. Contracts CI had failed on every trunk run since 08-19 and the forge slices `needs:` that
  job, so they reported *skipped*, not *failure* — **every merge in that window landed with zero
  contract test coverage and nothing went red.**
- **`#205`** foundry 1.3.1 → 1.9.1 — **merged** (`6dedcb53`). Its dependabot mute named one release
  condition ("a run where all nine slices are green"); that run exists, on a head rebased onto trunk
  exactly. The mute is now lifted too (`22823be3`) — an ignore whose stated condition has been met
  stops being a decision and becomes a mute nobody owns.
- **`#278`** Heat launch gate — **CLOSED**, superseded on every file. Trunk's gate is *newer*
  (`657c5170`, #286, 08-11 — three days after #278 opened) and this PR's actual purpose is already
  delivered: `assertMayLaunch` is wired into both rails. The one thing not carried over, the
  180-day floor, was removed on purpose per the island spec and is documented twice. No day-count
  floor exists or can be configured: `VITE_HEAT_LAUNCH_FLOOR` is a floor in degrees, and unset it
  is `LAUNCH_FLOOR` (80°, Resident).
- **`#304`** restaking ABI alignment — ✅ **MERGED** (`0d4ec7e4`).
  Real live drift: `TegridyRestaking.sol` declares a **6-field** `RestakeInfo`, trunk's frontend ABI
  declares 5. The four `docs(todo)` commits were dropped (redundant with trunk, and the only files
  that conflicted).
- **`#265`** Solana metadata-URI check — ✅ **MERGED** (`461d8b1e`), with one hunk dropped and one
  finding fixed first. Scope note that changed the verdict: this targets the **live Meteora DBC rail**, not the
  dead own-curve rail, so it is revenue-path work and not dead-rail polish. Tokens are created
  `AUTHORITY_IMMUTABLE`, so the URI is permanent and unfixable after launch.
  - *Dropped:* its `liveConfig.ts` hunk deleted `feeClaimer: 72`. Trunk has since answered that
    question the other way and correctly (`feeClaimer: 40` / `leftoverReceiver: 72`, pinned
    separately), and `feeCustody.ts` reads `feeClaimer` for the custody gate. Taking the hunk would
    have broken it.
  - *Fixed before merge:* a single IPFS gateway 404 would have **blocked legitimate launches** —
    freshly pinned CIDs 404 for minutes while they propagate. It now tries a second gateway and, if
    both miss, warns in amber instead of blocking. `https://` and `ar://` 404s still block, because
    those hosts are authoritative for their own paths.

**3. Sweep the 15 Dependabot PRs.** Hold `#296` (framer-motion 12 → **13**, a major). The rest are
minor/patch and grouped.

**Status 2026-08-22 (late):** all 14 non-major PRs have been sent `@dependabot rebase` onto the
fixed trunk; they will re-run CI on their own. Do not read their previous red as a verdict on the
bumps. `#303` (eslint /
vite tooling) and `#287` (viem / wagmi) were failing `Lint, Type Check & Test` for **my** lint
regression, not for anything in the bump — that is fixed in `a0c83c42` and they need a re-run. The
CodeQL-action bumps (`#268`–`#271`) and `#302` were red on the pre-existing trunk failures, which
are now two-thirds resolved. The eight package bumps (`#289`–`#295`) report `UNKNOWN` mergeable,
which means GitHub has not computed a merge base recently, not that they conflict.

▶ **The order that costs least:** re-run CI on all of them (pushing trunk already retriggers most),
then merge the ones that come back green **one at a time** — each merge moves trunk and Dependabot
rebases the rest, so batching them just means N rounds of CI either way. Leave `#296` alone.

**4–5. ✅ DONE 2026-08-22 (`01b26b86`).** All 53 cleared, `tsconfig.test.json` wired, and the guard
extended to assert coverage rather than spelling. Verified by mutation in both directions: a
deliberate type error in a `.test.ts` now fails `tsc -b`, and unwiring the reference turns the new
guard red. `tsc -b --noEmit` → 0 across all three projects; 6,025 tests green.

Both production bugs were real, and one of them **bears directly on item 1**:

- **`playwright.config.ts` — `reducedMotion` was never applied.** It is a `BrowserContextOptions`
  key, not a top-level `use` key, so it was never forwarded to `newContext()`. The app therefore
  never saw `prefers-reduced-motion: reduce`, and **every e2e test has been sitting through the
  ~15–19 s fullscreen canvas intro** that `AppLoader.shouldSkipAtMount` exists to skip. Now inside
  `contextOptions`, where it applies. ⚠️ **Check this against the E2E failures before bisecting
  anything** — a 15–19 s prologue on every spec is a plausible cause of timeout-shaped flake, and
  it would look exactly like order-dependence when workers contend.
- **`irysClient.ts` ambient-`Window` split** — `tsconfig.test.json` *overrides* `include` rather
  than extending it, so the global declaration file never entered the test program. Fixed at the
  root with a `src/**/*.d.ts` glob rather than the one filename.

And several tests were **passing for the wrong reason**, which is worth knowing before trusting a
green suite: `chains/registry` compared two `as const` literals, so the expression folded at compile
time and the assertion was literally `expect(false).toBe(false)`; the airlock SDK mock was missing a
method the code under test calls, green only because the migrator address is still zero and it would
have died the day that changed; `CurveLaunchPage` fixtures omitted the exact field whose absence
caused the documented silent Borsh offset shift.

*Residual, recorded not hidden:* `tsconfig.test.json` relaxes five flags relative to `src/` —
`noUncheckedIndexedAccess`, `strictFunctionTypes`, `verbatimModuleSyntax` and the two unused checks.
Test files are checked now, but not as strictly. Tightening them is its own piece of work.

**6. ✅ Honesty debt — closed (`514942c5`, `b0484908`).** It was **eight** files, not five. Two were
not on any list and were found by scanning rather than by counting: `geometry.ts` had *not* been
fixed, and `rpc.ts` carried a claim nobody had counted. All eight now say what is true — deployed
08-08, closed 08-13, permanently spent, and graduation never ran once because cp-swap's `AmmConfig`
was never created.

**The part that was a live defect, not a comment.** `readDeployment` reported `deployed` for both
spent ids, and every surface gating on it believed the rail was up for the nine days since the
close. `solana program close` deletes the ProgramData account and leaves the 36-byte program stub
**still executable-flagged**, so `getAccountInfo` — and `readDeployment`, built on it — answers "a
program is here" for an id that can never execute again. This is the one place where "trust the
chain read, not the comment" fails: **the chain read agreed with the wrong comment.**

`readDeployment` now follows the stub's pointer and reads the ProgramData account before saying
`deployed`; any failure in that second read is `unreadable`, never `deployed`. `closed` is its own
variant in `Deployment` and `LaunchPhase` rather than folded into `not-deployed` — a spent id is
not an id you can still deploy to, and adding the variant made the exhaustiveness checks fail at
all four render sites, which is how they were found. The operator script refuses both spent ids from
a literal list, not a chain read, for the same reason.

While in the page: the deployment banner had been telling every visitor *"That id is a placeholder
generated so the program compiles… expected to return nothing today"* for two weeks after the
deploy made it false.

**8. 🔴 NEW — Slither: 362 findings at `fail-on: medium`, and the check was being masked.**

Two separate problems, one now fixed.

**Fixed (`cdd58b06`) — four required checks could be satisfied by a two-second echo.** Measured on
`#205` (head `a4706efb`): two check runs named `Slither / Static analysis` existed at once — the
real 4-minute analysis **FAILED**, a 2-second shim **passed**, and the PR's check list surfaced only
the pass, with the real result absent entirely. `all-tests-pass` was doubled on the same PR and
agreed by luck. A required-status rule on either name would have been satisfied by an echo. **This
is the third instance of this repo's documented failure mode.**

The cause was GitHub's own "skipped but required" recipe: `paths` fires when *any* changed file
matches, `paths-ignore` when *any* does not — they are not complements, so a PR touching both sides
triggered the real workflow **and** its `-not-applicable.yml` companion. The companions carried a
comment arguing the overlap was safe on finish order, and `requiredCheckSynthesis.test.ts` enforced
that pairing and repeated the argument. Nobody had measured it.

The four companions are deleted. Each workflow now triggers on every PR — so exactly one check run
per name can exist — and a `scope` job decides whether the expensive jobs run
(`.github/scripts/diff-scope.mjs`). Every uncertain answer **runs** the real job, including a scope
job that failed outright. `requiredCheckSynthesis.test.ts` is rewritten to enforce the shape that
cannot regress, and its header records what was measured and why the old reasoning was wrong.

*Proven in production on `#265`,* a frontend-only PR: exactly one check run per name, all four
`scope` jobs green, `Static analysis` and `registry vs chain` **SKIPPED**, and `all-tests-pass` /
`all-checks-pass` **SUCCESS** via their out-of-scope step. Under the old arrangement that PR would
have carried two `Static analysis` runs and two `all-tests-pass` runs.

**Still open — but much smaller than 362, and now measured.**

**Only 48 of the 362 findings gate anything.** `fail-on: medium` ignores Low and Informational, and
the split is **5 High / 43 Medium / 200 Low / 114 Informational**. The 48 sit in 16 files:

- **5 High**, all reentrancy, in exactly **two** files — `TegridyFeeExecutorRouter.sol` (3) and
  `vaults/TegridyHarvestVault.sol` (2).
- **43 Medium**, dominated by two FP-prone detectors: `incorrect-equality` (21) and
  `uninitialized-local` (13), plus `unused-return` (6), `divide-before-multiply` (2),
  `reentrancy-no-eth` (1).

✅ **The config question is SETTLED — do not spend time on it.** The TODO previously said to check
whether `contracts/slither.config.json` loads. **It loads and it works.** Proof from the report
itself: **zero** of its 12 excluded detectors (`timestamp`, `dead-code`, `naming-convention`, …)
produced a single finding, and detectors that are *not* on its promoted list (`costly-loop`,
`cyclomatic-complexity`, `missing-inheritance`, `return-bomb`, `unused-state`) *did* fire. That
second half also disproves the feared failure mode recorded in the config's own comment — the
promoted `detectors_to_include` list has **not** gutted the detector set. 20 detectors produced the
362 findings.

⚠️ **A stale claim to fix while you are in there:** `contracts/slither.config.json`'s `_scope` note
lists 15 in-scope contracts and says 12 others "have been moved off this branch". **Every file
producing findings today appears on neither list** (TegridyFeeExecutorRouter, TegridyHarvestVault,
StreamingRevenueDistributor, NftfiBnpl, TegridyFeeLocker, TegridyPositionMarket, LaunchRugEscrow,
AirdropFactory, VestingFactory…). `_scope` is a **comment and enforces nothing** — `filter_paths`
only drops `lib/ node_modules/ test/ script/ out/ cache/ broadcast/`. The note is badly stale and
its FP rationale ("verified across RevenueDistributor / ReferralSplitter / POLAccumulator /
TegridyStaking / TegridyRestaking / TegridyTWAP, 2026-05-31") covers almost none of the files that
actually fire. Rewrite or delete it; do not inherit its conclusions.

🔴 **BOTH PASSES ARE DONE, AND THE ANSWER IS: DO NOT SUPPRESS.** Full write-up with every verdict
and both passes verbatim: [`SLITHER_TRIAGE_2026_08_22.md`](SLITHER_TRIAGE_2026_08_22.md).

Five agents triaged all 48 against the Solidity and returned a clean sweep — **54 FALSE_POSITIVE,
2 REAL_BUT_ACCEPTED, 0 REAL_BUG** — with confident, heavily line-cited reasoning. Three more agents
were then told to **refute** every `FALSE_POSITIVE`, because that is the verdict that makes work
disappear. **They rejected 12 of them**, including *all three* fee-router HIGH reentrancy findings
the first pass had argued down most forcefully.

**That gap is the finding.** Careful agents, reading real code and citing real line numbers, were
still wrong about roughly a fifth of what they cleared. Had the first pass been actioned — and it
was one command away from being actioned — 18 inline suppressions would have landed and taken
`uninitialized-local`, `incorrect-equality` and `unused-return` out of the `fail-on: medium` gate
across **nine contracts**. All three are on `detectors_to_include`, the list the config itself
labels *"Fund-loss detector class… run loud."*

**Eight real defects were found underneath the dismissals.** None is what the detector claimed; each
surfaced while checking whether the detector's claim was false. The three worth naming here:

- **`StreamingRevenueDistributor` (v2)** — `_effectivePower` silently degrades to zero **three ways**,
  one of which is *the default post-deploy state* (`restakingContract` unset). So `isSynced` returns
  **true for every un-registered restaker** — the house's cardinal sin, and exactly what its own natspec
  says it exists to prevent. (ATTRIBUTION FIX 2026-08-27: `_effectivePower`/`isSynced` live in
  `src/v2/StreamingRevenueDistributor.sol`, NOT `RestakingMonitorView` — a re-auditor following the old
  name opened the wrong file.)
- **`NftfiPooledLendingVault.repay`** is **not** revert-on-failure: it clamps and under-applies
  silently at `:386`, and `NftfiBnpl` has no rescue path. A suppression would have made the gate
  blind to it.
- **`TegridyHarvestVault:370/:386`** — a **one-wei donation** floors `swapAmount` to zero and grieves
  `harvest` into `NothingToCompound`. Anyone can do it, for one wei.

**And the tests meant to back the suppressions do not all hold.** The HarvestVault ones rest on
selector-precise reentrancy tests with a disarmed-hook control; the FeeExecutorRouter ones rest on a
bare `vm.expectRevert()` **whose revert is swallowed by `_execSwap` at line 343**.

▶ **THE ORDER OF WORK, and it is not "suppress and move on":**
1. Fix the eight defects, each in its own PR **with a test**. Several are cheap; the
   `RestakingMonitorView` and `NftfiPooledLendingVault` ones are not, and a `CLAIM_GRACE_PERIOD`
   contradiction needs a human decision.
2. **Re-run Slither after the fixes** — the finding set will have moved, and the remaining triage
   belongs against the new report, not this one.
3. For whatever genuinely survives, prefer an **assertion or an initializer** over a comment.
   Reserve `// slither-disable-next-line` (with a reason, at the site) for invariants the code
   truly cannot express.
4. ⛔ **Never** add `reentrancy-balance` or `incorrect-equality` to `detectors_to_exclude`, and
   **never** lower `fail-on` or add `continue-on-error`.

⚠️ Even among the 32 **upheld** verdicts the refutation found reasoning errors — id 38's "no caller
can zero another account's power" is false, id 7's divergence figure is 3× high, id 40 misses a
third writer. Do not lean on an upheld proof without re-reading it.

*Standing context that lowers the stakes and should not lower the care:* **none of these contracts
is deployed.** Nothing here is live risk today; the value is catching a real bug at the cheapest
possible moment, which is before the deploy ceremony.

*One process note, recorded because it cost trunk 15 minutes of red:* I verified `b0484908` with
`tsc -b` and `vitest` and **did not run `npm run lint`**, which is the other third of the
`Lint, Type Check & Test` job. An explanatory comment placed between two empty `case` labels made
`no-fallthrough` read the case above it as a falling-through body. Fixed in `a0c83c42`, and found
by reading why two Dependabot PRs were failing rather than by my own check. **Run all three.**

**7. Repo hygiene — the numbers moved, so here they are fresh.** 122 worktrees · 329 local branches,
**120 of them fully merged** into `mvp-launch` · 12 stashes, nine on `main`, which is not the trunk ·
roughly 27 GB reclaimable, because `.git/worktrees` holds a duplicate submodule clone per worktree.
⛔ Prune with `git worktree remove` **only** — 93 are dirty, and deleting the directories by hand
leaves the metadata behind. This is safe, boring, and worth doing before the count grows again.

**Closed 2026-08-22 (late session), so nobody re-opens them:**

- **The advisory gate had never run** (`5565506b`) — errexit killed the audit step before the gate
  was reached, every run since it was armed. See item 1.
- **Four required checks could be satisfied by an echo** (`cdd58b06`) — the `-not-applicable.yml`
  companions are gone. See item 8.
- **`readDeployment` called a closed program deployed** (`b0484908`) — a live honesty failure, not a
  comment. See item 6.
- **Eight stale "the Solana rail is live" claims** (`514942c5`) — two of them found by scanning
  rather than by list.
- **The foundry-toolchain dependabot mute** (`22823be3`) — its stated release condition was met by
  `#205`.
- **`#278` closed as superseded**, `#304` and `#265` rebased onto trunk and ready to merge. See
  item 2.

**Closed since the previous revision (2026-08-22), so nobody re-opens them:**

- **Registry chain read hardened** — [#280](https://github.com/fomotsar-commits/tegridy-farms/pull/280)
  (`cbc60f15`). Batched to two requests for 58 addresses; three outcomes instead of two, so a
  rate-limited endpoint skips and is counted rather than failing the build; `registry-onchain.yml`
  now fails a **total** skip, closing the "green means nothing was checked" hole one level below its
  existing grep. New **check 5b** covers Solana literals in `launcher/solana/curve/program.ts`,
  which `constants.ts` — being EVM-only — never saw.
  ⚠️ On a real GitHub runner the public endpoints answered all 58 with **0 NOT CHECKED**, so do
  **not** buy keyed RPC endpoints on spec. Watch the `NOT CHECKED` count and act only if it moves.
- **Keyfile hygiene verified** — keys directory gitignored, no keypair JSON ever committed, and the
  identities readme holds no secret material. See §0.3.
- **Squads 2-of-2 proven usable** — it executed both program closes. See standing rule 3.
- **A self-inflicted trap fixed** — `base58Decode` returned **33 bytes** for an all-zero key, so the
  System Program would have been rejected as "NOT A SOLANA ADDRESS": the exact verdict that function
  exists to reserve for a fabricated key. Found by a self-test case, not by a registry entry.
- **The gotchas that were only in my head are now in the repo** —
  [`DEVELOPING.md § Common gotchas`](DEVELOPING.md#common-gotchas). Two of them can destroy work on
  this box: a worktree's `node_modules` may be a **junction**, so `rm -rf` follows it and deletes
  the real tree (`cmd /c rmdir` removes only the link); and PowerShell 5.1 mangles the encoding of
  any non-ASCII file it round-trips, which is every runbook and `addresses.json`. The rest are
  verification discipline — including why "the search did not run" must never be reported as "it is
  not there", which produced two confident wrong claims before it was written down.

**When you finish any Tier 0 or Tier 1 item, tell me and I will wire what it unlocks the same
hour.** Most of the remaining code work is one env var away from being reachable.

---

# 🧭 START HERE — everything left, in the order it should happen

Written 2026-08-22 at the close of the session that landed the eleven commits listed under "Closed
2026-08-22 (late session)". This section is the single entry point; the tiers above are the detail.

**Read this rule first, because it is the one the repo keeps re-learning.** Three gates have shipped
here that could not fail: a `tsc --noEmit` over zero files, a chain read behind a flag nothing
passed, and a CI check satisfied by a two-second echo. Every one of them was *green*. So the
question to ask of any check is never "is it passing" but **"could it fail if the thing it guards
broke?"** Two of the three were found by someone reading *why* something unrelated was red.

## The dependency spine — what actually blocks what

```
  Safe re-home ─────────────► contract deploys ────► lending / gauges / community un-gate
   (Tier 0.1 §0.3, 7 [op])          (Tier 2.2)              (~2,500 lines of finished UI)

  Login change-set ─────────► social layer + push + profiles
   (4 items, strict order)

  DBC config v2 ────────────► first public Solana launch ────► fee-claim ceremony
   (1 [op] session)

  Indexer hosted ($5-20/mo) ► Leaderboard/History/TVL ────► fact sheets, afterlife, Dune
   (1 [op] decision)              (client already written)

  trunk green ──────────────► everything is cheaper, nothing is blocked by it
```

Only the **first** box in each row is blocked on you. Everything to the right of it is written and
dark. That is the whole shape of this project right now: **over-built and under-lit.**

## Order of operations

### ① What an agent can finish alone — three items, all with the work already written

Updated **2026-08-24**. `E2E Tests` is green (524/0). Zero open PRs. Trunk is clean and all five
frontend gates pass: `tsc -b` · `npm run lint` · 5,957 tests · `npm run build` · Playwright.

⚠️ **Run all five before committing.** Trunk went red on 2026-08-22 because a session verified with
`tsc -b` and `vitest` and skipped `npm run lint`, and the break was found two days later by reading
why unrelated Dependabot PRs were failing.

---

#### ①.1 🔴 The v2 distributor — WRITTEN AND GREEN, needs an independent review before merge

**Branch [`wip/v2-timelocked-forfeit-UNREVIEWED`](https://github.com/fomotsar-commits/tegridy-farms/tree/wip/v2-timelocked-forfeit-UNREVIEWED). 40/40 tests pass. DO NOT MERGE YET.**

This is the **third** attempt at this contract. Attempts 1 and 2 each looked exactly this clean and
were each refuted by two independent adversarial passes. Attempt 3 has had **none** — the review
workflow failed on API 529s five times.

**What it does.** It stops trying to make a permissionless confiscation safe and removes the
permissionless confiscation. `sync`/`syncMany` now only update the mirror; they cannot reduce
`rewards`, touch `totalForfeitedToPool`, or cost any account a wei. The forfeit moved behind an
owner timelock (`proposeForfeit` → 48h → `executeForfeit`, plus `cancelForfeit` and a
`pendingForfeit()` view). The refuted `exitedAt` anchor is deleted, and `_claimDeadlineOf` now
returns **UNKNOWN** where no durable anchor exists — the two callers resolve unknown in opposite
directions, both toward the staker.

**There is deliberately NO value cap**, and that decision is the thing most likely to be second-
guessed, so the reasoning is in the source at the `MAX_LIFETIME_FORFEIT_BPS` block. In short: a 1%
cap copied from v1 made the mechanism unusable (its first realistic test hit
`ForfeitCapExceeded(1.75e18, 6.99e16)` — v1's 1% reclaims *dust*), and this contract has **no
owner-side ETH exit at all** — verified across the whole file and every inherited base, exactly one
ETH-moving call exists and it pays `msg.sender` their own reward. So a compromised owner can
**redistribute but not extract**, and eligibility is the real cap: only accounts with positive
evidence of abandonment can ever be touched. Active stakers are unreachable by construction.

▶ **RUN THE SAVED REVIEW.** It is resumable and nothing is cached, so it is a clean run:

```
Workflow({scriptPath: '.../workflows/scripts/refute-timelocked-forfeit-wf_4f0670ec-855.js',
          resumeFromRunId: 'wf_4f0670ec-855'})
```

▶ **The two questions self-review could NOT answer**, and which the pass must:
1. Can a permissionless `sync` shift value **between** accounts through the mirror, without touching
   `rewards`? A mirror write is not obviously harmless — trace `earned()` and `rewardPerTokenStored`.
2. Can the owner forfeit an account whose rewards **arrive during** the 48h window?

✅ **Already verified mechanically** (do not redo): three mutations killed — `_isForfeitable`
returning true, `onlyOwner` dropped from `proposeForfeit`, and the no-anchor case returning
`(true, 0)` (that last is the exact shape attempts 1 and 2 died on, and four tests object to it).
Zero `testFuzz_*` names. Size 12,770 / 24,576 bytes.

⚠️ **Accepted trade-off, asserted by two tests so nobody "fixes" it with a third anchor:** a
fully-exited staker and a former restaker can **never** be forfeited, by anyone including the owner
— the burnt NFT leaves no `lockEnd` and a restaker's `userTokenId` is 0 for life. Their ETH stays
claimable by them forever and never recycles. That is the safe direction: the protocol has no claim
on user funds it cannot prove were abandoned.

---

#### ①.2 🟡 The `lending` repay — a real broken transaction, now visible

`E2E Tests (Anvil fork)` is **18 passed / 1 failed**, down from four failing legs
(`c6e64cd3`, `deb43a29`). `stake`, `swap` and `claim-rewards` pass clean.

**The remaining failure is not a test problem.** `lending.spec.ts` reports *"the repay was submitted
but the loan never read back as repaid — the repayment did not confirm on chain."* That is the
assertion which replaced a false green: the old `toHaveCount(0)` on `/^Repay Loan$/` would have
**passed here**, because the button's accessible name changes to *"Confirm in Wallet…"* the instant
it is clicked. So this leg was always broken and the test was reporting otherwise.

▶ **Debug the repay transaction, not the spec.** The spec is now correct.

Also amber: `liquidity` fails attempt 0 on the `notHash` guard — *"the only receipt on the page is
still the PREVIOUS step's"* — and passes on a warm retry. That guard is working; without it the
add's own receipt link would satisfy the burn. It is a state/ordering issue between the two legs.
⛔ **Do not "fix" it by dropping `notHash`.**

---

#### ①.3 🔴 The eight Slither defects — fix, do not suppress

Unchanged and still the largest open item. Both triage passes are done; the answer is **not** to
suppress. Full account with every verdict and both passes verbatim:
[`SLITHER_TRIAGE_2026_08_22.md`](SLITHER_TRIAGE_2026_08_22.md). The short version, and the ordered
defect list, is in item **8** below.

The three worth naming here, because they are the same defect class as the distributor work above —
a silent zero standing in for an unknown:

1. **`StreamingRevenueDistributor` (v2)** — `_effectivePower` degrades to zero **three ways**, one of
   which is the default post-deploy state, so `isSynced` answers **true for every un-registered
   restaker**. (These live in `src/v2/StreamingRevenueDistributor.sol`, not `RestakingMonitorView`.)
2. **`NftfiPooledLendingVault.repay`** is **not** revert-on-failure: it clamps and under-applies
   silently at `:386`, and `NftfiBnpl` has no rescue path.
3. **`TegridyHarvestVault:370/:386`** — a **one-wei donation** grieves `harvest` into
   `NothingToCompound`.

⛔ Never add `reentrancy-balance` or `incorrect-equality` to `detectors_to_exclude`; never lower
`fail-on` or add `continue-on-error`. And do not trust the FeeExecutorRouter's existing reentrancy
test as cover — its `vm.expectRevert()` is bare and **its revert is swallowed by `_execSwap` at line
343**.

---

#### ①.4 ✅ Dependabot — DONE, nothing open

Fifteen PRs closed, thirteen bumps landed (`e5f78839` for twelve as one verified batch, plus
framer-motion 13 separately in `87690e42` with its own 524-test e2e matrix, plus
`@vitejs/plugin-react` 6.1.0). **Zero open PRs.**

Every one of those PRs had been reporting `Lint, Type Check & Test` red, and **every red was stale**
— runs from 2026-08-22 20:23 failing on a `no-fallthrough` error fixed hours later in `a0c83c42`.
None had re-run. If a batch of Dependabot PRs ever looks uniformly red again, check the run
timestamps before believing it.

### ② The operator critical path — nothing to the right of it moves until you act

Ordered by *what unblocks the most*, not by effort. Each row links to the section that has the
commands, what you should see, and what a mismatch means.

| # | Do this | Time | Unlocks | Detail |
|---|---|---|---|---|
| **0** | 🔴 **Re-arm the TWAP floor change** — the staged one EXPIRED 2026-08-30; verified on chain 2026-09-09 | ~30 sec, then 24h, then ~30 sec | Same unlock as before, but it is now **cancel → re-propose → wait 24h → execute**, because the dead proposal blocks its own replacement. Start steps 1–2 in any deployer-EOA sitting so the clock runs in parallel | §0.5 |
| 1 | **Vercel env session + redeploy** | ~5 min | The CSP fix currently **browser-blocking Pro Pass creation**, the write-proxy repoint, the analytics endpoint | §0.2 |
| 2 | **Login change-set** | ~2 min of SQL | Profiles, DMs, watchlists, votes, push, alerts, referral claims, real analytics — the entire social tier | §0.1 |
| 3 | **Redeploy the Solana own venue** | one ceremony | The only Solana rail — Meteora is retired | [restart plan](SOLANA_RESTART_PLAN_2026_08_23.md) |
| 4 | **Host the indexer** | $5–20/mo | Leaderboard, History, per-pool volume/TVL, treasury feed, timelock queue — client already merged (`088ed89e`) | §1.1 |
| 5 | **`MEMETICS_BIRTH_SECRET`** | one paste | Births signed, tokens enrolled from birth. Prod answers `503 no_secret` today | §1.2 |
| 6 | **Safe re-home** | multi-session | Every contract deploy, and ~2,500 lines of finished community UI behind them | §0.3 / Tier 2.2 |

**Why 1 comes before 2, and it is not a preference.** `VITE_*` variables are baked in at **build**
time. `castVote → proxyWrite` is merged (`c66e6064`) but **not deployed**, so production still serves
the anon-key writer. If you run the 015 §1 DROPs while prod serves the old bundle, writes are refused
with `42501` and the old code returns a bare boolean — **they vanish silently**, which is the exact
failure `c66e6064` exists to prevent. Redeploy first.

**On 2 — the order inside it is a correctness requirement:**
`015 §1 DROPs → 014 whole (same session) → verify 42501 on all four tables + nonce 200 → 016 →
prune_revoked_jwts → 013 + VITE_ANALYTICS_ENDPOINT → redeploy`.
⛔ **Never run 008 after 014** — its blanket GRANT undoes 014. ⛔ **Never run 004 as a unit.**
Expect the permissive-policy count to drop **21 → 13**.

**On 3 — the curve question is closed and the answer is a flat 1.00%.** No decay: the market
abandoned it (pump.fun flat 1.25%, LetsBonk flat 1%), and our own program cannot express it anyway
— there is no time input on the fee path, and a 2000 bps opening fee would need `MAX_FEE_BPS` raised
in a program holding other people's SOL. An honest buyer pays **1.00% at sixty seconds instead of
14.82%**. ✅ The three CODE blockers are closed (`b90d339f` merged the segmented removal, `f14701a1`
cleared the CI guard, the self-referential spent-id list and the stale runbook step).
⚠️ The step that has **never once run** is `create_amm_config` → `update_global`. Its absence is why
`migrate_to_amm` failed `AmmNotConfigured` for the whole life of the old program, so no launch could
ever graduate. **Two signatures, not one.**

**On 6 — ⏸️ the Safe topology decision itself stays deferred by your instruction** and nothing in
this document reopens it (§0.3). Two things sit explicitly *outside* that deferral and are still
worth doing: the **deployer keystore backup** to two offline geographies, and the `guardianPause()`
correction in `INCIDENT_RESPONSE.md` (the runbook tells the guardian to call `pause()`, which
reverts — `onlyOwner`; the real entry is `guardianPause()`, selector `0xd4593872`).

### ③ After ① and ② — the standing backlog

**18 `[code]` items are buildable today**, ~2 h to ~20 h each, ordered cheapest-first with a written
how-to per item — files, approach, trap, verification command — in
[**`CODE_ITEMS_AUDIT_2026_08_22.md`**](CODE_ITEMS_AUDIT_2026_08_22.md).

Point an agent at that document and the queue, not at this file. The top of it: guided first-run
onboarding (2 h) · the rest of the honesty-debt sweep (2.5 h) · extending the ghost-code guard to
components (3 h) · the indexer gaps (3 h) · the keyless scanner API (3 h).

Three of those items sit **behind ②**, and the audit says so per item — most notably the whole
indexer/GraphQL cluster, which is written and dark until ②.4.

### ④ Clocks — these run whether or not you act

| When | What | Days left as of 2026-08-22 |
|---|---|---|
| ~2026-10-11 | Staking reserve runway ends. **Downgraded** — the app already shows this honestly; refill when convenient | ~49 |
| ~Aug 2027 | `memetics.finance` renewal | ~345 |
| Standing | `TegridyStaking` has **22 bytes** of EIP-170 headroom, `VoteIncentives` **99** | — |

**The October date was over-stated here and is now downgraded** (operator decision, 2026-08-23:
*"we always show what is real — if there are no rewards it shows zero, and we will refill; with
volume that becomes a flywheel"*). Verified against the code, and the claim holds at every layer:

- `TegridyStaking` credits what it can and routes the shortfall to `unsettledRewards[holder]` — a
  **real claimable balance**, not a promise — and emits `KickRewardPoolShortfall` when
  `pending > rewardPool`, plus a loud `RewardsForfeitedDuringKick` if even that bucket saturates.
- The UI reads it per user (`useUserPosition.ts:35`) and renders it as a named line with its own
  button: *"Unsettled: … TOWELI"* / **Claim Unsettled** (`StakingCard.tsx:232-237`).
- `usePoolData.ts:44` computes the remaining pool as
  `balanceOf(staking) − totalStaked − totalUnsettledRewards`, so **owed rewards are never counted as
  available**, and clamps to zero rather than showing a negative.
- The runway itself is already on the page — `IncentivesStrip.tsx` surfaces seconds-of-emission-left
  as a humanised countdown, `0` when dry.

So there is **no silent partial payment and no fabricated number** — a dry pool reads as a real zero,
which is the correct behaviour. Refill is a business decision on its own timetable, not a
correctness deadline.

## The plan documents, and which to open when

| Document | What it is | When to open it |
|---|---|---|
| **`TODO_OPERATOR.md`** (this file) | The operative runbook — what to do next, in order | Always start here |
| `YEAR_PLAN_2026_2027.md` | The 12-month checklist. **105 unticked: 44 `[code]`, 44 `[op]`, 4 `[ext]`, 1 `[island]`** | Quarterly planning |
| `BATTLE_PLAN.md` | 9 foundation tracks, 8 waves, per-item build instructions | When you are about to build one of them |
| `TOP_100_BUILDS.md` | Revenue-ranked backlog with comparables | Choosing what is worth building at all |
| `WHAT_I_NEED_FROM_YOU.md` | The operator asks, with §0.3 recording the Safe deferral | Before a signing session |

⚠️ **A convention that matters:** in `YEAR_PLAN`, a ticked box means **merged and tested — NOT
deployed, NOT switched on.** `BATTLE_PLAN` uses the stricter pair (`✅ shipped` vs `🟡 in the tree`).
A box ticked on a half-done item is a lie the next session inherits.

## The `[code]` backlog — audited, and there is a queue

**✅ The audit ran.** Six agents plus a completeness critic checked all 44 unticked `[code]` lines
against source files, tests and git history, treating the plan as a claim rather than as evidence.
Full results, one section per item with a written how-to:
[**`CODE_ITEMS_AUDIT_2026_08_22.md`**](CODE_ITEMS_AUDIT_2026_08_22.md).

| | |
|---|---|
| Audited | **44** items |
| Status | 7 DONE · 27 PARTIAL · 10 NOT_STARTED |
| Buildable **today** | **25** (no keys, no deploy, no third party, no live DB) |
| Blocked on you | 13 |
| Blocked on a third party | 6 |

**Seven were already done and are now ticked** with the commit that proves each — including three
nobody had recorded: the arb-linkage monitor is on a real 15-minute cron and **firing** (six
consecutive successful scheduled runs verified), the EIP-5792 pair and `gateAudit` surface are
**mounted**, and one-click launch-buy shipped in `436c5aad` with the ratchet exemption gone.

**Eighteen more are buildable right now**, ~2 h to ~20 h each, ordered cheapest-first in that
document. The top of the queue: guided first-run onboarding (2 h) · the rest of the honesty-debt
sweep (2.5 h) · extending the ghost-code guard to components (3 h) · the indexer gaps (3 h) · the
keyless scanner API (3 h).

▶ **Point an agent at that document and the queue, not at this file.** Every item there names the
exact files, the approach, the trap, and the verification command.

⚠️ **Three plan lines are stale in a way ticking cannot fix**, and the audit says so per item:
line 40 (`castVote → proxyWrite`) is **merged but not deployed**, and the deploy must precede the
015 §1 DROPs or writes fail silently — which is the exact failure that commit exists to prevent.
Line 39 is mislabeled `[code]`: it needs a live database read. Line 71's "companion workflow"
prescription would **reintroduce** the defect fixed in `cdd58b06`.

---

# 🔴 NEW 2026-08-23 — the v2 distributor can confiscate a staker's ETH, permissionlessly

Found while answering "grace or block?" on the `CLAIM_GRACE_PERIOD` contradiction. The question
turned out to be malformed, and the answer is much worse than either option.

**None of this is deployed.** `StreamingRevenueDistributor` is v2 and unbuilt. v1 is live at
`0xF993316E2fC079de4358c489A935E01e03E23E17` but **holds 0** and has never received a distribution.
So there is no money at risk today — and every item below becomes live the moment the fee rail is
switched on, which is exactly what §"First revenue" is for.

## What is actually wrong

`_lockEndOf` returns `0` on three conditions that mean different things: no position, `positions()`
reverted, `userTokenId()` reverted. Two call sites then read that `0` in opposite directions and
**both hurt the staker** — `:499` forfeits with no grace, `:617` refuses the claim.

But the outage is not the headline. Three findings reorder it:

1. **🔴 CRITICAL — restakers are structurally forfeitable, with no outage at all.**
   `StakingRewardLib.sol:890` zeroes `userTokenId[from]` on every outbound transfer, and
   `TegridyStaking.sol:790` force-returns 0 voting power for the restaking contract. So
   `_lockEndOf(restaker)` is **permanently 0 by construction**. The only thing between a restaker
   and confiscation is `_isRestaked` — one uncapped external call whose catch arm returns `false`.
2. **🔴 CRITICAL — `_effectivePower` is the precondition, not a bystander.** It degrades to 0 on
   three conditions, one of which is **the default shipping state** (`restakingContract` unset,
   armed only by a 48 h timelock). `_updateReward` then *writes* that 0 into `effectiveBalanceOf`,
   which is exactly what makes the "fully exited" early-return fall through. One escrow failure
   cascades through **four** swallowed reads to confiscate an account in perfect standing.
3. **🟠 HIGH — the forfeit is permissionless and the attacker is paid for it.** `sync(address)` and
   `syncMany(address[])` (batch of 100) have no access control — the natspec says "Permissionless by
   design". Forfeited wei goes to `totalForfeitedToPool` and re-streams to **remaining** stakers, so
   a large staker is paid pro-rata for confiscating everyone else's accrual. One call, gas only.

**v1 has the same conflation but does NOT outrank v2**, and this was checked rather than assumed:
v1's only forfeit is owner-timelocked (48 h, 1% lifetime cap, 14-day dust grace), so an escrow
failure there is a **retryable lockout, not confiscation**. Its outage arms are also near
unreachable — `userTokenId`/`positions` are plain public-mapping auto-getters that cannot revert,
and `votingEscrow` is immutable. v1's real exposure is the no-outage path: a staker who unstakes
before claiming has `pendingETH` report **0** on ETH they already earned. Fabricated zero.

**🟡 One more, pointing the other way:** `_isStakingPaused` fails **OPEN** — its catch arm returns
`false`, so an unreadable escrow silently **disarms the kill switch**. Do not let the fix's
tolerance for an unreadable escrow extend to `notifyRewardAmount`, or an outage becomes a window for
scheduling revenue against corrupt data.

## A fix was written and REFUTED — twice, independently

Branch **`wip/lockend-sentinel-REFUTED`** (`fe560b06`). It is good work and worth reading: it copies
the two-value return from `LaunchRugEscrow._readCovenantBps` (existing in-repo pattern, not
invented), gives `_isRestaked` the same treatment, and carries 12 mutations with zero survivors.

**It does not ship.** Both adversarial passes found the same defect, and the second reproduced it in
an isolated sandbox byte-identically. The fix adds `exitedAt[account]` as a grace anchor, stamped
when this contract first *notices* the mirror zero — and **the account chooses that moment**:

- `TegridyStaking.withdraw` is gated on `block.timestamp >= p.lockEnd`, and it burns the NFT. So
  **the only permitted exit is the one that erases the anchor the grace is measured from.** Not an
  edge case — the normal path.
- The account is normally the first to move the mirror, via the `updateReward(msg.sender)` modifier
  on `getReward`.

Result: an account already past `lockEnd + 7 days` can withdraw, manufacture a fresh 7-day window,
and be paid ETH already assigned to `totalForfeitedToPool`. The refutation test is on that branch as
`contracts/test/v2/RefuteAnchorReset.t.sol` and inverts across the commit boundary.

▶ **What a passing fix needs.** The grace anchor must not be selectable or timeable by the account it
protects. Record the anchor from a **staking-side durable value observed while the position still
exists** — store the `lockEnd` *value*, not the observation *time* — so `withdraw` cannot reset it
and a delayed first observation cannot extend it. The open question that remains is what to do when
no observation ever happened before the burn; failing toward the staker there means abandoned
rewards never recycle for un-synced accounts, and that trade-off is a decision, not a detail.

⚠️ **A ninth vacuous-gate instance, found in passing:** every unit slice runs
`--no-match-test "^(invariant_|testFuzz_)"`, so **any test named `testFuzz_*` under `test/v2/`
compiles, is reported as part of the slice, and never executes.** Do not name new tests that way.

---

# 🌿 The `wip/` branches — what is parked on origin and why

Five branches are pushed to origin deliberately. Agent worktrees get cleaned up, and three of these
existed only as untracked files in a temp directory at some point today. **Nothing here is garbage;
each is either work held back for review or evidence of why something does not ship.**

| Branch | State | What to do with it |
|---|---|---|
| **`wip/v2-timelocked-forfeit-UNREVIEWED`** | ✅ 40/40 green, self-reviewed, **NOT independently reviewed** | The live one. Run the saved refutation workflow (see **①.1**), then merge if it survives. This is attempt **3**; the first two looked just as clean. |
| **`wip/lockend-sentinel-REFUTED`** | ❌ Refuted twice | **Read before touching the distributor.** Carries `RefuteAnchorReset.t.sol`, the test that proves its `exitedAt` anchor was resettable by the account it protected. Attempt 3 keeps its two-value `_lockEndOf` / `_isRestaked` — those parts were never refuted. |
| **`wip/lockend-anchor-attempt2-REFUTED`** | ❌ Refuted in design | Attempt 2, the monotone `lockEnd` high-water mark. 1,079 lines including 637 of tests. Refuted because **restakers can never satisfy it** — their `userTokenId` is 0 for life, so no `lockEnd`-derived anchor exists for them. Kept because its test cases may cover ground attempt 3 does not. |
| **`wip/e2e-anvil-money-paths`** | ✅ Merged to trunk (`c6e64cd3`) | Historical. Safe to delete once you are comfortable the merge is settled. |
| **`wip/e2e-heat-door-full`** | ✅ Fully harvested | Its assertions landed in `ef70d013`. Only an `E2E_PORT` parameterisation remains unharvested — a nicety for running the suite on a non-default port. Safe to delete. |

⚠️ **Do not delete the two REFUTED branches without reading them first.** They are the only record of
two designs that looked correct and were not. A fourth attempt that re-invents either one would be
rediscovering a refutation at the cost of another full review cycle.

---

# ⚠️ UNCOMMITTED IN THE WORKING TREE — the bungalows feature

**Not mine, not committed, and deliberately left alone.** Recorded here so it cannot be lost or
mistaken for stray files.

A complete in-progress feature sits in the working tree, timestamped 2026-08-24 00:47:

| Untracked | Modified (committed versions do NOT import it) |
|---|---|
| `src/lib/bungalows.ts` | `src/components/layout/AppLayout.tsx` |
| `src/lib/bungalows.test.ts` | `src/components/layout/Footer.tsx` |
| `src/components/BungalowPicker.tsx` | `src/lib/artConfig.ts` |
| `public/art/bayla/` — **24 pieces, 8.5 MB** | `e2e/fixtures/wallet.ts` |

✅ **TRUNK IS SAFE.** The three integration files are committed WITHOUT the bungalows import, so
`HEAD` builds and a fresh clone works. The feature is self-consistent in the working tree only.

I did not commit it. It is someone else's in-flight work, it touches **art** — which the standing
instruction says never to alter — and committing a mid-flight feature on someone's behalf is not
mine to do. The `wallet.ts` edit is part of it too: it seeds `tegridy-bungalow` so `BungalowPicker`
(a **fourth** full-viewport overlay) does not block e2e specs, following the same pattern the
ConsentBanner fix established.

▶ **To land it:** commit all four modified files together with the four untracked ones and the art
directory, in one change. Splitting them leaves trunk importing a module that does not exist.
▶ **⚠️ Correction to my own reporting:** the "5,957 tests" figure quoted throughout this session was
measured against the working tree, so it **includes `bungalows.test.ts`**. Trunk's own count is
lower. Re-measure from a clean checkout before treating that number as trunk's baseline.

---

# 📌 Session close-out, 2026-08-24

Trunk is clean of MY work — **zero open PRs**, and the five frontend gates pass (`tsc -b` · lint ·
tests · build · Playwright 524/0), with the test-count caveat immediately above.

**Three of five CI checks recovered this session.** `advisories` (the gate had never once executed —
errexit killed the audit step before it ran), `Static analysis`'s masking shim (a 2-second echo was
publishing a pass under the same check name as a failing 4-minute analysis), and **`E2E Tests`, green
for the first time**. Two remain: the Anvil repay (**①.2**) and Slither's eight defects (**①.3**).

**What changed structurally, and is worth not undoing:**
- The Meteora DBC rail is **retired** — 5,307 lines, with the registry record kept, a mutation-checked
  tripwire, and the licence provenance rescued into `NOTICE.md`. §1.3 explains why the EVM rail was
  **not** swept up with it.
- Four `-not-applicable.yml` companion workflows are **gone**. They could publish a pass under the
  same check name as a real failure, and did. The filter lives in a `scope` job now
  (`.github/scripts/diff-scope.mjs`), so exactly one check run per name can exist.
- Light mode is **dropped**, with the contrast suite rewritten as a tripwire rather than deleted.
- The Solana own venue is **ready to redeploy** — three code blockers closed, curve settled at a flat
  100 bps with a 50/50 creator split. See
  [`SOLANA_RESTART_PLAN_2026_08_23.md`](SOLANA_RESTART_PLAN_2026_08_23.md); §1 is history, start at §2.

**The pattern that produced most of the value, recorded because it will recur:** five separate things
this session were *green or passing without checking anything* — the advisory gate, the Slither shim,
`readDeployment`, and two e2e specs passing on an approval receipt rather than the transaction under
test. A sixth was one command from shipping: a Slither triage cleared 54 of 56 findings with careful
line-cited reasoning, and the adversarial pass rejected twelve of them and found eight real defects
underneath. **Ask of any check: could it fail if the thing it guards broke?** Two of the five were
found by reading why something *unrelated* was red.

---

## 2026-08-28 — Row 8's OPERATOR half: the live ConvertLib still runs the old bytecode

The row-8 re-anchor (PR #336) replaced `SwapFeeRouterConvertLib._readCurrentCumulative`'s
hand-derived cumulative-price bridge with a provenance-pinned port of canonical
`UniswapV2OracleLibrary` — **in source**. The DEPLOYED delegatecall library
(`0x96A4Ed675eA203c4b4ae02F8Ad6D4f300Ee97295` on mainnet, plus the Base/RH stack copies)
still executes the old hand-rolled math, which the ROW8 equivalence tests pin as
behaviorally identical (`Audit_SFR_H01.t.sol` — idle-window integral, same-block no-bridge,
uint256 wrap; a fleet critique agent is independently re-proving bit-equivalence as of
2026-08-28). So this is NOT urgent and changes no live behavior — but "row 8 source half
closed" must not be read as done-done while the money path runs old bytecode.

**Operator item (bundle with the NEXT planned SwapFeeRouter-stack deploy, do not deploy for
this alone):**
1. Redeploy `SwapFeeRouterConvertLib` + relink/redeploy the SwapFeeRouter stack on all
   three chains (mainnet / Base 8453 / Robinhood 4663).
2. Re-run the ownership + pending-role ceremonies for the fresh addresses (2-of-2 Safe —
   same shape as the M.2 ceremony; prove-it-signs first, as always).
3. Update `frontend/scripts/addresses.json` + chains/registry + re-verify sources on the
   three explorers (the Standard-JSON method from the 08-27 L2 verification is recorded in
   project_2026_08_20_multichain memory / docs).
4. Only then may docs/CONTRACT_PROVENANCE_AUDIT_2026_08_26.md row 8 drop its "live bytecode
   unchanged" caveat.


---

## Two things waiting on a human, 2026-09-04

Both are blocked on credentials or a signature, not on code. Everything else from the audit
remediation is merged.

### 1. Apply migrations 024 and 025

Both are on trunk and neither has been applied. `025` is the one that matters: it takes the anon
role's INSERT/UPDATE/DELETE away from `user_profiles`, `user_favorites`, `user_watchlist` and
`votes`. Until it lands, RLS is the *only* thing between the published anon key and every user's
rows — and `008`'s `ALTER DEFAULT PRIVILEGES` silently re-grants those verbs every time someone
re-runs it to clear a 42501 (audit TF-056).

⛔ **Do not use `supabase db push`.** It applies files in filename order, and filename order here
runs `014` before `015`, which by 015's own analysis publishes every user's favourites, watchlist,
profile and votes to anyone holding the anon key. `supabase/MIGRATIONS.md` says this outright.
These go into the Supabase SQL editor by hand, in this order.

**The ordering precondition for 024 is already satisfied.** 024 requires the frontend read to move
off the anon key first, or every user silently gets zero rows. That shipped — both tables now read
through `proxyRead()` and the proxy allowlist admits them. Verified on trunk 2026-09-04.

**Why neither migration can break the proxy — the structural reason, not a grep (2026-09-05).**
The "zero anon writers" check above is a text search, which can only ever say *nothing matched
today*. The stronger guarantee is that the proxy does not use the `anon` role at all:

- `api/auth/siwe.js:312-316` mints the SIWE JWT with **`role: "authenticated"`** (and
  `aud: "authenticated"`).
- `api/supabase-proxy.js:293-294` sends that JWT as `Authorization: Bearer`, with the anon key
  only as `apikey`. In PostgREST the **JWT's `role` claim** picks the database role — the apikey
  does not. So every proxied read and write executes as `authenticated`.
- 025 revokes verbs `FROM anon`. It therefore cannot touch the proxy's write path, whatever a
  grep does or does not find later.

And the failure mode that would be SILENT — 024 dropping the last SELECT policy, so every user
sees an empty list rather than an error — does not apply either. 024 drops only the two
`Anyone can read …` policies; the owner-scoped twins survive and match on the same claim the JWT
carries:

```sql
-- 004_security_hardening.sql:156-165, still current
CREATE POLICY "Owner reads favorites" ON public.user_favorites FOR SELECT USING (
  lower(wallet) = lower(current_setting('request.jwt.claims', true)::json->>'wallet')
);
```

The JWT carries `wallet`, so an owner keeps reading their own rows and `anon` reads none. That is
the whole intent of 024, and it holds by construction rather than by inspection.

1. Run each file's ⛔ PREFLIGHT block. They were rewritten on 2026-09-04 because the originals
   could not fail: 024 read an HTTP status code (PostgREST answers an RLS-**denied** select with
   `200` and `[]`, not 403) and both 024 and 025 grepped a built bundle for a URL supabase-js
   assembles by concatenation. The replacements distinguish the cases and say which outcomes are
   inconclusive.
   - The 025 write-side check is already answered: **zero anon writers**, verified 2026-09-04. The
     only textual match is a comment at `userdata.js:466` describing an `.upsert()` already removed.
2. Paste `024_personal_tables_read_lockdown.sql`, then `025_user_tables_anon_write_lockdown.sql`.
   Both are idempotent — `DROP ... IF EXISTS`, ledger insert `ON CONFLICT DO NOTHING`.
3. Confirm both rows landed:
   ```sql
   select filename, applied_at, note from public.schema_migrations
    where filename in ('024_personal_tables_read_lockdown.sql',
                       '025_user_tables_anon_write_lockdown.sql')
    order by filename;
   ```
4. ⛔ **Never re-run `008` after this.** It re-grants what 025 revokes.

### 2. `recoverCallerCredit()` — and WHEN, which is the whole point

`ReferralSplitter.callerCredit[SwapFeeRouter]` holds the non-referral 80% of every ETH swap fee.
It is not locked: anyone may pull it with the permissionless `SwapFeeRouter.recoverCallerCredit()`,
which folds it into `accumulatedETHFees`.

```
node scripts/pull-caller-credit.mjs          # reads the chain, prices the pull, prints the command
```

That prints the exact `cast send ... "recoverCallerCredit()" --rpc-url <rpc> --ledger`, plus an
Etherscan write-tab URL for a wallet without Foundry. **Sign it from hardware.** No signing key
belongs in CI, which is the repo's most consistently held ops rule and why nothing automates this.

⛔ **Do not pull yet.** It is still negative EV — the gas costs more than the credit recovers. As of
2026-09-04 the alert distinguishes those two states properly: `stranded_worth_pulling` is now a
first-class output key and a fingerprint fact, and the workflow raises a distinct `::error::PULL NOW`
only when the pull actually pays for itself. Wait for that. Nothing pays a staker until cumulative
front-door fees reach ~1.25 ETH anyway, roughly 417 ETH of routed volume at 0.3%.

⛔ **But do pull it BEFORE any SwapFeeRouter redeploy, not after.** `callerCredit` is keyed to the
router address. Once a new router is live, the old balance is reachable only through the
owner-gated `recoverCallerCreditFrom(oldSplitter)`. The standing note "wire it before deepening" is
really *before redeploying*. This matters because TF-010 and TF-015 both land on a router redeploy.

## What is left after the 2026-09-04 audit sweep

The sweep closed TF-011, TF-012, TF-016, TF-043 and (in this change) TF-010 + TF-015. Nothing below
is a known-exploitable hole in a live contract. It is the honest remainder: decisions, deploy-gated
work, and things worth watching.

### ⛔ Blocked on you — nobody else can do these

| | What | Why it cannot be automated |
| - | - | - |
| **O1** | **Apply migrations 024 then 025** by hand in the Supabase SQL editor. Runbook above. | Needs the service-role credential. Never `supabase db push` — filename order runs 014 before 015 and publishes every user's rows. |
| **O2** | **Call `recoverCallerCredit()`** — but only when the alert flips, and **before any router redeploy**. | It moves protocol funds and must be signed from hardware. No signing key belongs in CI. |

**O2 has become time-ordered, which it was not before.** TF-010 and TF-015 land on a
`SwapFeeRouter` redeploy. `ReferralSplitter.callerCredit` is keyed to the **router address**, so once
a new router is live the old balance is reachable only through the owner-gated
`recoverCallerCreditFrom`. Pull first, redeploy second.

### ❓ Decisions only you can make

- **D1 - TF-015 is FIXED (2026-09-05), and it is OPT-IN PER TOKEN.**
  `convertTokenFeesToETHFoT` now sizes its TWAP floor on what the PAIR RECEIVES rather than on the
  gross balance, via a governance-set `fotFloorHaircutBps[token]` applied to the swap INPUT. Because
  `twapMin` is exactly linear in `amountIn`, that scales the floor identically and composes with
  TWAP_SAFETY_BPS for free - and `_enforceTWAPMinETHOut` is untouched, so the non-FoT path and both
  owner-only early returns are byte-identical.
  **Default is 0 for every token, and 0 is an exact identity** - so nothing changes until you opt a
  specific token in. An FoT token with no haircut configured is still stranded, deliberately: a
  global default would loosen the floor for every token routed through this PERMISSIONLESS entry
  point, including plain ERC20s.
  It took three attempts. The first two were withdrawn - one measured a pair `balanceOf` delta
  (SFR-H-01 reopened, on a permissionless function, and the delta does not exist yet at floor-sizing
  time), and one passed its own tests only because the rig's floor came out at half spot. Both
  failure modes are now pinned by tests: `test_RIG_enforcedFloorMatchesSpot` and mutation M9
  (`floorAmountIn` -> `swapAmount`, the pre-fix source) which reds the fix test.

- **D2 - ✅ DECIDED 2026-09-05: `MAX_FOT_FLOOR_HAIRCUT_BPS = 1000` (10%) STAYS. Nothing is owed
  here.** The full reasoning is at the top of this file under *"`MAX_FOT_FLOOR_HAIRCUT_BPS = 1000`
  — DECIDED: KEEP"*: four analysis angles and two adversarial reviewers, 5 of 6 said keep, and both
  reviewers returned `mustChangeBeforeDeploy = false`. **Do not re-open this at the ceremony.**

  > ⚠️ This entry carried a `⏳ TIME-SENSITIVE` marker until 2026-09-09, four days after the
  > decision closed and three lines above P1 — so an operator reading down to decide whether to
  > proceed met a settled decision presented as an open one, at exactly the wrong moment. The
  > decision was recorded once, at :384, and never propagated here. If you add a dated marker
  > anywhere in this file, grep the whole file for the same subject before you leave it.

  Retained below as reference, not as a question. This is a `constant`: trivial to change before the
  router deploy, impossible after - raising it is another redeploy of both the library and the
  router. It covers the real fee-on-transfer population (2-10%) with no headroom for the ~15% tail;
  supporting a token with a transfer fee above 10% would need that redeploy.
  The lever itself: `fotFloorHaircutBps` lets a patient compromised owner loosen the sandwich floor
  on any token routed through the FoT entry point, including a plain ERC20. Bounded at 10%, behind
  the same 7-day timelock as `proposeResetTWAPSnapshot` (the only other floor-relaxing lever here),
  and strictly weaker than that route, which removes the floor entirely on the same delay. There is
  no `cancel` by design: re-proposing overwrites and always restarts the full delay, and an
  un-executed proposal is inert because `execute` is `onlyOwner`.

- **D3 - the owner's bootstrap conversion still has no ETH floor but the one they type.** The owner
  conjunct in `_enforceMinETHValue` preserves today's behaviour exactly; it does not worsen it.
  Flooring the bootstrap too would red six audit-pinned tests and could permanently strand a token
  whose first pile is genuinely small. Separate change-set if you want it.

### 🚀 Deploy-gated — correct in source, not yet on chain

- **P1 — `SwapFeeRouter` + `SwapFeeRouterConvertLib` redeploy** carries TF-010 and TF-015. The
  library is **link-time delegatecall**, its address baked into the router bytecode at two offsets,
  so both must be redeployed together. `SwapFeeRouterAdmin` is forced too (its constructor takes the
  router address). Before the ceremony:
  - `forge inspect src/SwapFeeRouter.sol:SwapFeeRouter storage-layout` and confirm
    `accumulatedTokenFees` has not moved — **seven** existing tests hardcode its slot for `vm.store`.
  - `forge build --sizes` against EIP-170. **Measured 2026-09-05, WITH TF-010 and TF-015 both
    applied:** SwapFeeRouter **22,180 B** (2,396 B under the 24,576 ceiling),
    SwapFeeRouterConvertLib 6,965 B, SwapFeeRouterAdmin 15,552 B. The two fixes together cost
    649 B, against the 800-900 B the design estimated. The 21,531 B figure this line used to
    quote was the PRE-change baseline and would have understated the router by 649 B at the
    ceremony.
  - `MIN_TOKEN_FEE_FOR_CONVERSION()` **disappears from the ABI.** Nothing on- or off-chain was found
    to read it — re-check any dashboard before you deploy.
  - Do O2 first (see above).
- **P2 — `POLAccumulator` redeploy** carries TF-011's fee-netting. Live and not upgradeable.
- **P3 — first deploy of `LaunchRugEscrow`** carries TF-012's two fixes.
- **P4 — first deploy of `DecayingFeeHook`** is constrained by TF-016: the owner Safe must open the
  pool itself, and steps 1-3 must go as ONE MultiSend batch. See the TF-016 bullet above.

### 👀 Worth watching, not blocking

- **W1 — Slither now analyses `contracts/src/lib/`** for the first time. `filter_paths` was
  unanchored and silently excluded all nine files there; anchoring it took findings 323 → 345 and
  Medium 3 → 4. The gate is `fail-on: medium`. When a red appears on a branch touching that
  directory, **diff the findings against a trunk run before believing it is yours.**
- **W2 — TF-010 lowers the permissionless conversion bar** from "1 whole token" to ">= 1e14 wei of
  value (~$0.30)". More conversions will happen, so more sandwich *opportunities* exist — each still
  TWAP-floored and rate-limited by the 1h cooldown. This is the point of the finding, but it is a
  real change to keeper economics; watch the first weeks after P1.
- **W3 — `convertTokenFeesToETHFoT` has coverage now, and so does the RIG.** Seventeen tests:
  the guards a permissionless caller meets (WETH/zero-token, both deadline bounds, empty pile,
  per-token cooldown, owner-only multi-hop), the FoT shrink property, the TF-010 gate, the TF-015
  default-off strand, the TF-015 fix itself, its non-leakage into the non-FoT path, its timelocked
  setter, and `test_RIG_enforcedFloorMatchesSpot`.
  **That last one guards every other floor assertion in the file** — reverse the two lines in
  `_bootstrapPriced` and it fails with `floor is half spot`. Do not delete it; the whole TF-015
  test set was vacuous for exactly that reason.
- **W4 — the 640-790px viewport dead band** still has no reachable Connect control and no nav
  fallback. Unrelated to this sweep; still open.
