# Start here: our pools' swap fee, from 1% to 0.5%

Staged {{STAGED}} from commit `{{COMMIT}}`, for {{FOR}}. Nothing in this folder has been sent
anywhere. You are the only one who signs. All times are UTC.

**Propose, approve and execute only on this folder's page. Never in the Squads app or any other
tool.** The page reads the proposal's stored instructions back from the chain and refuses one that
differs by a single byte from the change below. Use ONE tab of the page. Before every press, read
the proposal number on the button and check it is the number you wrote down in step 2.

## What it does

One vault proposal with three instructions. Each sets one fee setting's fee of each swap from 1% to
0.5%, and changes nothing else about it: its split, its owners and every other field stay as they
are. It applies to every pool on each setting and to every position already in them.

| Fee setting | Account | Now | After | LPs keep | The venue (the vault) | The island (Workshop) |
|---|---|---|---|---|---|---|
{{TABLE}}

How money moves after it: a swap through one of our pools pays 0.5% of the trade instead of 1%. Of
that fee, 84% stays with the pool's liquidity providers (0.42% of the trade), 10.4% is the venue's
(0.052%) and 5.6% the island's (0.028%). The venue's and the island's parts collect in each pool;
only the vault can take the venue's out and only the Workshop `{{WORKSHOP}}` the island's. Nobody
pays anything to Raydium. The launch tier (`{{LAUNCH_TIER}}`, 0.25% plus a 0.5% creator fee, no
pools, launches paused) is not touched.

Why: you asked on 2026-12-15: "we need to be charging 0.5% swap fee for swaps that go through our
pools on solana". The split agreed with the island on 2026-10-19 binds seven days' public notice on
every user-fee change. The notice is this line of CHANGELOG.md on mvp-launch (pull request #1487),
which the site's Changelog tab shows:

> {{NOTICE_LINE}}

<!--NOTICE-->
So the change cannot execute before {{NOTICE_WHEN}}, nor before seven full days after that line
merged, whichever is later. The page holds member B's approval (the one that starts the 48-hour lock)
until that lock would end no sooner than then: after that, the chain itself holds the execute.
<!--/NOTICE-->
<!--WAIVED-->
**You waived that notice for this change** ({{WAIVED_AT}}): "{{WAIVED_WORDS}}". So only the vault's
48-hour lock holds the execute: member B approves now, and the change can execute 48 hours later,
before the date the line above names. The line stays on the Changelog tab as it went public; the
island hears of your decision in the next island block.
<!--/WAIVED-->

Who pays: member A pays about {{MEMBER_A_SOL}} SOL for the proposal's two accounts, plus network
fees; member B and whoever executes pay only network fees. The vault pays nothing.

## Where things stand

| | |
|---|---|
| The range program | `{{RANGE_PROGRAM}}`, last deployed in slot {{RANGE_SLOT}}: byte for byte `{{RANGE_FILE_WIN}}`, sha256 `{{RANGE_SHA}}` ({{RANGE_BYTES}} bytes) |
| The standard-pool program | `{{POOL_PROGRAM}}`, last deployed in slot {{POOL_SLOT}}: byte for byte `{{POOL_FILE_WIN}}`, sha256 `{{POOL_SHA}}` ({{POOL_BYTES}} bytes) |
| If either is upgraded first | the page stops and a session restages this folder. A proposal this folder already made stays good: the new folder finds it |
| Who can change a fee setting | only the vault, `{{VAULT}}`: two approvals, then 48 hours |
| The members | A `{{MEMBER_A}}`, B `{{MEMBER_B}}` |
| The next proposal | #{{NEXT_INDEX}} when this folder was made. The page reads the real number when you propose: write down the one it shows |

## The sittings

| Sitting | When | What happens | Who signs |
|---|---|---|---|
| 1 | now | start the page; member A proposes and approves | member A |
<!--NOTICE-->
| 2 | from {{APPROVE_FROM}} (the page says the exact time) | record the notice; member B approves: the 48 hours start | member B |
| 3 | 48 hours after member B's approval, and not before {{NOTICE_WHEN}} | record the notice; the execute, then the check | either member |
<!--/NOTICE-->
<!--WAIVED-->
| 2 | now, after sitting 1 | member B approves: the 48 hours start | member B |
| 3 | 48 hours after member B's approval (the page says the exact time) | the execute, then the check | either member |
<!--/WAIVED-->

## The steps

Do them in order. If what you see is not what the step says, stop and read "If a step does not go
as written" below.

# SITTING 1: PROPOSE (member A signs)

**Step 1. Start the page.** Leave this window open until the end of the sitting.

```powershell
node "{{PACK}}\proposer\serve.mjs"
```

You should see: `Fee-tier page (MAINNET: real money): http://127.0.0.1:{{PORT}}/   (Ctrl+C to stop)`.
If the port is in use, another copy of this page is still running: stop it (Ctrl+C in its window)
and run this again.

Open **http://127.0.0.1:{{PORT}}/** in the browser that has your member wallets. The bar at the top
says **MAINNET: real money** and the title says **Our pools on Solana: the swap fee, from 1% to 0.5%**.

**Step 2. Member A proposes.** Click **Connect a member wallet** and choose member A
(`{{MEMBER_A}}`). Every line under Checks says `OK`, and the last one says
`no fee proposal yet: #N will be created, with your approval`. **Write down N.**

Click **Sign: create the fee proposal and approve it**. Check your wallet shows member A, then
approve.

You should see: `Done: proposal #N is created and you approved it.` Stop the page (Ctrl+C in its
window).

# SITTING 2: APPROVE (member B signs; it starts the 48 hours)

<!--NOTICE-->
**Step 3. Record the notice.** (Nobody signs.)

```powershell
node "{{PACK}}\scripts\5-record-notice.mjs"
```

You should see `RESULT: the notice is public. The tiers may execute from <TIME>`. That time is no
sooner than {{NOTICE_WHEN}}.
<!--/NOTICE-->
<!--WAIVED-->
**Step 3. Nothing to record.** You waived the notice, so the page does not ask for it.
<!--/WAIVED-->

**Step 4. Member B approves.** Start the page as in step 1. Click **Disconnect / switch wallet**,
switch your wallet to member B (`{{MEMBER_B}}`), and click **Connect a member wallet**.

<!--NOTICE-->
- If the last line says `#N waits for your approval from <TIME>`, it is too early: the lock would end
  before the notice does. Come back after that time and do steps 3 and 4 again.
- Otherwise the last line says
<!--/NOTICE-->
<!--WAIVED-->
- A line says `the owner waived the seven days' notice for this change on ...`, and the last line says
<!--/WAIVED-->
  `#N is this page's proposal, waiting for your approval. Yours is the last one needed: it starts the 48-hour time lock`.

Read the button: **Approve proposal #N**. N must be the number you wrote down. Click it, check your
wallet shows member B, and approve.

You should see: `Done: you approved proposal #N.` Then the page says
`#N has both approvals. The time lock holds it until <TIME> by the network's clock`.
**Write down that time.** Stop the page (Ctrl+C in its window).

# SITTING 3: THE EXECUTE (from the time you wrote down)

<!--NOTICE-->
**Step 5. Record the notice again.** As in step 3: the page wants a check under an hour old.
<!--/NOTICE-->
<!--WAIVED-->
**Step 5. Nothing to record.** As in step 3.
<!--/WAIVED-->

**Step 6. Execute.** Start the page as in step 1 and connect either member. The last lines say
`approved at <TIME>; the time lock was over at <TIME>` and
<!--NOTICE-->
`the fee notice has been public for 7 days, and the date it names ({{NOTICE_WHEN}}) has passed`, and the
<!--/NOTICE-->
<!--WAIVED-->
`the owner waived the seven days' notice for this change on ... : the lock was the only wait`, and the
<!--/WAIVED-->
button reads **EXECUTE proposal #N**. Read N, click it, and approve in your wallet.

Before your wallet opens, the page asks the network to work the execute out without sending it, and
stops unless each of the three fee settings would differ from now only in its fee, set to 0.5%.

You should see: `Done: proposal #N is EXECUTED. Run 8-verify-pool-fee.mjs.`

**Step 7. Check the change.** (Nobody signs.)

```powershell
node "{{PACK}}\scripts\8-verify-pool-fee.mjs"
```

You should see a `PASS` line for each fee setting and
`RESULT: every pool fee setting this proposal changes charges 0.5% now, with the same split and owners, and every other setting is unchanged.`

Tell a session. It then merges the site's update: the address registry's three fee rows (its daily
chain read turns red until they say 0.5%), the pages that state the fee in words, and the price
watcher's agreed rate. The watcher on the server raises a fee alert until it runs that update:
restarting it there is yours.

## If a step does not go as written

- **The page shows a red `STOP` line.** There is no button. Read the line. A proposal made outside
  this page that could change a fee setting is never approved: an Active one is rejected by one
  member in the Squads app, an Approved one cancelled by both (that can only stop it); then the page
  goes on. Proposal #18 is not one of them: leave it as it is.
- **An `OK` line names another proposal that "names a pool program or reads a fee setting".** That
  is another pack's proposal, such as the range program's repair upgrade or its LP reward set-up. It
  does not stop this page: leave it to its own pack, and never reject it because of this page.
- **The range repair upgrade (or any upgrade of either pool program) executes before this change.**
  Then this page stops on its build line. Nothing is wrong: a session rehearses and restages this
  folder against the new build (well under an hour), and the proposal you already made stays good.
- **The button names another number than the one you wrote down.** Do not press it. Ask a session.
- **The page offers "Sign: create the fee proposal" again after step 2.** Your proposal is not live
  any more (rejected or cancelled). Ask a session before proposing again.
- **A line says a program is not the build this folder was made against.** The program was upgraded.
  Nothing is wrong with the chain: a session restages this folder. Do not use this one.
- **A line says the notice was last checked more than an hour ago.** Run the notice step again.
- **A script says `STOPPED: this folder is not as it was staged`.** A file in this folder was changed
  or added. Do not go on: ask a session.
- **A line says `NOT KNOWN` or `UNREAD`.** Something did not answer. That is not a pass and not a
  fault. Check again later.
- **After you sign, the log says `UNKNOWN: sent N times, and its time ran out with no answer`.** The
  page sent your signed transaction through two networks until its blockhash ran out (about 30
  seconds), and no answer came. Nothing landed unless the chain shows it: wait a minute, then click
  **Check again**. If the checks still say the proposal is not there, signing again is safe: an old
  signed copy can never land once its time ran out.
- **The log says `NOT SENT: the transaction's time ran out while your wallet was signing it`.** The
  wallet window stayed open past the transaction's ~30 seconds. Nothing was sent or spent: check
  again, then sign again, and approve in the wallet within a few seconds.
- **Anything else.** Stop, and paste what you see to a session.

## What the rehearsal covered, and what it could not

{{REHEARSAL}}

## What is in this folder

| File | What it is |
|---|---|
| `START-HERE.md` | this paper |
| `{{RANGE_FILE_WIN}}`, `{{POOL_FILE_WIN}}` | the two deployed program files, kept so the page can compare |
| `scripts\5-record-notice.mjs` | steps 3 and 5: reads mvp-launch's history on GitHub, writes `owner-run\notice.json` |
| `scripts\8-verify-pool-fee.mjs` | step 7 |
| `scripts\lib\` | what the scripts and the page share |
| `proposer\` | the local page of steps 1 to 6 (it holds no key; your wallet signs) |
| `config.json` | every pinned value, read from the repo and the chain when this folder was made |
| `SHA256SUMS` | the fingerprint of every file here (the scripts and the page check them before they run) |
| `owner-run\` | the notice record, written by step 3 |
